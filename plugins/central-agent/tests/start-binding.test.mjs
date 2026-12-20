/**
 * L1：开始实施的 canonical 冻结绑定、比较与输入验证（不接线入口）。
 *
 * 边界说明（task-49 / lead 补充）：
 * - canonical baseline 字段为 `{ repoRoot, branch, headCommit, dirty }`；
 * - live git.inspect 的真实字段是 `{ root, branch, headCommit, dirty }`，只能经
 *   `startBaselineFromInspect()` 这一显式边界转换；
 * - 持久 task.baseline 的真实字段是 `{ repoPath, repoBranch, headCommit, dirty }`，只能经
 *   `startBaselineFromPersisted()` 显式转换；两个适配器互不接受对方字段名，也没有别名兜底。
 * - approval source 只冻结严格可信字段，不克隆整个 source 对象。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { actionBindingDigest, canonicalPlanBinding, planContentDigest } from '../src/approval.js'
import {
  START_BINDING_KIND,
  START_BINDING_INVALID,
  canonicalStartBinding,
  normalizeStartBinding,
  normalizeExpectedStartBinding,
  startBaselineFromInspect,
  startBaselineFromPersisted,
  startBindingMatches,
} from '../src/start-binding.js'

const SHA = 'a'.repeat(64)
const HEAD = 'b'.repeat(40)

function makeTask(overrides = {}) {
  return {
    id: 'task-1',
    kind: 'single',
    status: 'approved',
    activeApprovalId: 'approval-1',
    workspace: { path: 'F:/repo' },
    plan: {
      version: 'plan-1',
      sequence: 1,
      reportId: 'report-1',
      summary: '分析摘要',
      findings: [],
      evidence: [],
      updatedAt: '2026-11-18T00:00:00Z',
    },
    ...overrides,
  }
}

const DEFAULT_SOURCE = Object.freeze({
  kind: 'user-action',
  actionId: 'action-secret-should-not-be-frozen',
  actor: 'local-client',
  consumption: 'capability',
  consumedAt: '2026-11-18T00:00:01Z',
  bindingDigest: null,
  hubSessionId: 'hub-session-1',
})

/** 用真实 plan canonical + actionBindingDigest 计算批准时的 source.bindingDigest。 */
function plannedApprovalDigest(task, approval) {
  return actionBindingDigest(canonicalPlanBinding(task, {
    workspaces: approval.workspaces,
    scopeSummary: approval.scopeSummary,
  }))
}

function makeApprovalFor(task, overrides = {}) {
  const approval = {
    id: 'approval-1',
    taskId: 'task-1',
    planVersion: 'plan-1',
    workspaces: ['F:/repo'],
    subtaskIds: [],
    scopeSummary: '只修改 src/index.js',
    grantedBy: { kind: 'user-action', actionId: 'action-secret-should-not-be-frozen', actor: 'local-client' },
    grantedAt: '2026-11-18T00:00:01Z',
    ...overrides,
  }
  const source = { ...DEFAULT_SOURCE, ...(overrides.source ?? {}) }
  // 未显式给出 digest 时按“批准时任务/范围”计算；显式给出（含畸形）则保留给用例断言。
  if (source.bindingDigest === null) {
    source.bindingDigest = plannedApprovalDigest(task, approval)
  }
  return { ...approval, source }
}

function makeApproval(overrides = {}) {
  return makeApprovalFor(makeTask(), overrides)
}

function inspectBaseline(overrides = {}) {
  return {
    isGit: true,
    root: 'F:/repo',
    branch: 'main',
    headCommit: HEAD,
    dirty: false,
    changes: [],
    ...overrides,
  }
}

function persistedBaseline(overrides = {}) {
  return {
    repoPath: 'F:/repo',
    repoBranch: 'main',
    headCommit: HEAD,
    dirty: false,
    pending: false,
    policy: 'head-only',
    ...overrides,
  }
}

function makeBinding() {
  const task = makeTask()
  const approval = makeApprovalFor(task)
  const baseline = startBaselineFromInspect(inspectBaseline())
  return { task, approval, baseline, binding: canonicalStartBinding(task, { approval, baseline }) }
}

test('baseline 只有显式转换边界：inspect/persisted 字段名不互相兜底', () => {
  assert.deepEqual(startBaselineFromInspect(inspectBaseline()), {
    repoRoot: 'F:/repo',
    branch: 'main',
    headCommit: HEAD,
    dirty: false,
  })
  assert.deepEqual(startBaselineFromPersisted(persistedBaseline()), {
    repoRoot: 'F:/repo',
    branch: 'main',
    headCommit: HEAD,
    dirty: false,
  })

  assert.throws(() => startBaselineFromInspect({ repoRoot: 'F:/repo', branch: 'main', headCommit: HEAD, dirty: false }), /inspect|persisted|baseline/i)
  assert.throws(() => startBaselineFromInspect({ repoPath: 'F:/repo', repoBranch: 'main', headCommit: HEAD, dirty: false }), /inspect|persisted|baseline/i)
  assert.throws(() => startBaselineFromPersisted({ root: 'F:/repo', branch: 'main', headCommit: HEAD, dirty: false }), /inspect|persisted|baseline/i)
  assert.throws(() => startBaselineFromPersisted({ repoRoot: 'F:/repo', branch: 'main', headCommit: HEAD, dirty: false }), /inspect|persisted|baseline/i)

  assert.throws(() => startBaselineFromInspect({ root: '', branch: 'main', headCommit: HEAD, dirty: false }), /inspect|persisted|baseline/i)
  assert.throws(() => startBaselineFromInspect({ root: 'F:/repo', branch: '', headCommit: HEAD, dirty: false }), /inspect|persisted|baseline/i)
  assert.throws(() => startBaselineFromInspect({ root: 'F:/repo', branch: 'main', headCommit: '', dirty: false }), /inspect|persisted|baseline/i)
  assert.throws(() => startBaselineFromInspect({ root: 'F:/repo', branch: 'main', headCommit: HEAD, dirty: 'no' }), /inspect|persisted|baseline/i)
})

test('canonicalStartBinding 复用真实 task/approval 字段并只冻结严格可信 source 字段', () => {
  const { task, approval, baseline, binding } = makeBinding()
  assert.equal(binding.kind, START_BINDING_KIND)
  assert.equal(binding.taskId, 'task-1')
  assert.equal(binding.approvalId, 'approval-1')
  assert.equal(binding.planVersion, 'plan-1')
  assert.equal(binding.planDigest, planContentDigest(task))
  assert.deepEqual(binding.workspaces, ['F:/repo'])
  assert.deepEqual(binding.subtaskIds, [])
  assert.equal(binding.scopeSummary, '只修改 src/index.js')
  assert.deepEqual(binding.baseline, baseline)
  assert.deepEqual(binding.approvalSource, {
    kind: 'user-action',
    consumption: 'capability',
    bindingDigest: plannedApprovalDigest(task, approval),
    hubSessionId: 'hub-session-1',
    actor: 'local-client',
    consumedAt: '2026-11-18T00:00:01Z',
  })
  assert.equal(Object.hasOwn(binding.approvalSource, 'actionId'), false)
  assert.equal(task.plan.version, 'plan-1')
  assert.equal(approval.source.actionId, 'action-secret-should-not-be-frozen')
})

test('canonicalStartBinding 单工作区保持 canonical 集合；集合排序去重在 expected 形状验证', () => {
  const task = makeTask()
  const approval = makeApprovalFor(task, { workspaces: ['F:/repo', 'F:/repo'] })
  const binding = canonicalStartBinding(task, { approval, baseline: startBaselineFromInspect(inspectBaseline()) })
  assert.deepEqual(binding.workspaces, ['F:/repo'])
  assert.deepEqual(binding.subtaskIds, [])
  assert.equal(startBindingMatches(binding, { ...binding, baseline: { ...binding.baseline, headCommit: 'c'.repeat(40) } }), false)

  // expected 形状可以承载跨工作区集合；排序/去重由 normalizeStartBinding 负责。
  const expected = normalizeExpectedStartBinding({
    ...binding,
    workspaces: ['F:/repo-b', 'F:/repo', 'F:/repo'],
    subtaskIds: ['sub-b', 'sub-a', 'sub-b'],
  })
  assert.deepEqual(expected.workspaces, ['F:/repo', 'F:/repo-b'])
  assert.deepEqual(expected.subtaskIds, ['sub-a', 'sub-b'])
})

test('canonicalStartBinding 拒绝过期批准、非可信来源与跨工作区任务', () => {
  const task = makeTask()
  const baseline = startBaselineFromInspect(inspectBaseline())

  const staleTask = makeTask({ plan: { ...makeTask().plan, version: 'plan-2', sequence: 2 } })
  assert.throws(() => canonicalStartBinding(staleTask, { approval: makeApproval(), baseline }), (error) => {
    assert.equal(error.code, 'implementation/approval-expired')
    return true
  })

  const mismatchOwner = makeTask({ activeApprovalId: 'approval-2' })
  assert.throws(() => canonicalStartBinding(mismatchOwner, { approval: makeApproval(), baseline }), (error) => {
    assert.equal(error.code, START_BINDING_INVALID)
    assert.match(error.message, /approval/i)
    return true
  })

  assert.throws(
    () => canonicalStartBinding(task, { approval: makeApproval({ source: { ...makeApproval().source, kind: 'model' } }), baseline }),
    (error) => error.code === START_BINDING_INVALID,
  )
  assert.throws(
    () => canonicalStartBinding(task, { approval: makeApproval({ source: { ...makeApproval().source, consumption: 'legacy' } }), baseline }),
    (error) => error.code === START_BINDING_INVALID,
  )
  assert.throws(
    () => canonicalStartBinding(task, { approval: makeApproval({ source: { ...makeApproval().source, bindingDigest: 'not-hex' } }), baseline }),
    (error) => error.code === START_BINDING_INVALID,
  )
  assert.throws(
    () => canonicalStartBinding(makeTask({ kind: 'cross-workspace' }), { approval: makeApproval(), baseline }),
    (error) => error.code === 'cross-workspace-start-unsupported',
  )
  assert.throws(
    () => canonicalStartBinding(task, { approval: makeApproval(), baseline: { ...baseline, dirty: true } }),
    (error) => error.code === 'implementation/baseline-confirmation-required',
  )
})

test('normalizeExpectedStartBinding：undefined 走 legacy；显式 null/畸形 fail closed', () => {
  assert.equal(normalizeExpectedStartBinding(undefined), undefined)
  assert.throws(() => normalizeExpectedStartBinding(null), (error) => error.code === START_BINDING_INVALID)
  assert.throws(() => normalizeExpectedStartBinding('x'), (error) => error.code === START_BINDING_INVALID)
  assert.throws(() => normalizeExpectedStartBinding({}), (error) => error.code === START_BINDING_INVALID)

  const { binding } = makeBinding()
  const reordered = {
    ...binding,
    workspaces: [...binding.workspaces].reverse(),
    subtaskIds: [...binding.subtaskIds].reverse(),
  }
  assert.deepEqual(normalizeExpectedStartBinding(reordered), binding)
  assert.throws(
    () => normalizeExpectedStartBinding({ ...binding, unknownField: true }),
    (error) => error.code === START_BINDING_INVALID,
  )
  assert.throws(
    () => normalizeExpectedStartBinding({ ...binding, baseline: { ...binding.baseline, repoRoot: '' } }),
    (error) => error.code === START_BINDING_INVALID,
  )
  assert.throws(
    () => normalizeExpectedStartBinding({ ...binding, baseline: { root: 'F:/repo', branch: 'main', headCommit: HEAD, dirty: false } }),
    (error) => error.code === START_BINDING_INVALID,
  )
  assert.throws(
    () => normalizeExpectedStartBinding({ ...binding, approvalSource: { ...binding.approvalSource, kind: 'model' } }),
    (error) => error.code === START_BINDING_INVALID,
  )
})

test('startBindingMatches：精确比较并让 baseline 每个字段参与（集合顺序无关）', () => {
  const { binding } = makeBinding()
  assert.equal(startBindingMatches(binding, normalizeStartBinding(binding)), true)
  assert.equal(
    startBindingMatches(binding, { ...binding, workspaces: [...binding.workspaces, 'F:/repo', 'F:/other'].slice(0, 2).reverse() }),
    true,
  )

  const mutations = [
    { kind: 'plan-approval' },
    { taskId: 'task-2' },
    { approvalId: 'approval-2' },
    { planVersion: 'plan-2' },
    { planDigest: 'f'.repeat(64) },
    { scopeSummary: '扩大范围' },
    { workspaces: ['F:/repo', 'F:/other'] },
    { subtaskIds: ['sub-a'] },
    { baseline: { ...binding.baseline, repoRoot: 'F:/other' } },
    { baseline: { ...binding.baseline, branch: 'dev' } },
    { baseline: { ...binding.baseline, headCommit: 'c'.repeat(40) } },
    { baseline: { ...binding.baseline, dirty: true } },
    { approvalSource: { ...binding.approvalSource, hubSessionId: 'hub-session-2' } },
    { approvalSource: { ...binding.approvalSource, consumption: 'legacy' } },
    { approvalSource: { ...binding.approvalSource, bindingDigest: 'd'.repeat(64) } },
    { approvalSource: { ...binding.approvalSource, actor: null } },
  ]
  for (const mutation of mutations) {
    assert.equal(startBindingMatches(binding, { ...binding, ...mutation }), false, JSON.stringify(mutation))
  }
  assert.equal(startBindingMatches(null, binding), false)
  assert.equal(startBindingMatches(binding, { ...binding, extra: true }), false)
})

test('startBindingMatches 不把可伪造的别名形状当等价', () => {
  const { binding } = makeBinding()
  assert.equal(startBindingMatches(binding, { ...binding, baseline: persistedBaseline() }), false)
  assert.equal(startBindingMatches(binding, { ...binding, baseline: { root: 'F:/repo', branch: 'main', headCommit: HEAD, dirty: false } }), false)
})
test('normalizeStartBinding 拒绝空 workspaces 与畸形 planDigest（严格输入校验）', () => {
  const { binding } = makeBinding()
  assert.equal(normalizeExpectedStartBinding(binding).planDigest, binding.planDigest)
  assert.throws(
    () => normalizeExpectedStartBinding({ ...binding, workspaces: [] }),
    (error) => error.code === START_BINDING_INVALID,
  )
  assert.throws(
    () => normalizeExpectedStartBinding({ ...binding, planDigest: 'not-a-sha256' }),
    (error) => error.code === START_BINDING_INVALID,
  )
})
// ---------------------------------------------------------------- 主审 round2：旧批准不得被同版内容/范围漂移升级

test('批准后同版本 plan summary/findings/evidence 漂移拒绝（不只 summary 特例）', () => {
  const task = makeTask()
  const approval = makeApprovalFor(task)
  const baseline = startBaselineFromInspect(inspectBaseline())
  assert.ok(canonicalStartBinding(task, { approval, baseline }))

  const drifts = [
    { name: 'summary', plan: { ...task.plan, summary: '批准后改写摘要' } },
    { name: 'findings', plan: { ...task.plan, findings: ['批准后追加 finding'] } },
    { name: 'evidence', plan: { ...task.plan, evidence: [{ path: 'src/index.js', lineStart: 1, lineEnd: 2 }] } },
  ]
  for (const drift of drifts) {
    const driftedTask = { ...task, plan: drift.plan }
    assert.throws(
      () => canonicalStartBinding(driftedTask, { approval, baseline }),
      (error) => {
        assert.equal(error.code, 'implementation/approval-expired', `${drift.name} 漂移必须拒绝`)
        assert.equal(error.details.reason, 'approval-digest-mismatch', `${drift.name} 漂移必须是摘要不一致`)
        return true
      },
    )
  }
})

test('批准后 approval.workspaces/scopeSummary 变更导致原摘要不一致拒绝', () => {
  const task = makeTask()
  const approval = makeApprovalFor(task)
  const baseline = startBaselineFromInspect(inspectBaseline())
  assert.ok(canonicalStartBinding(task, { approval, baseline }))

  // 工作区集合被改写为批准范围外：plan canonical 已无法复现，必须 fail closed。
  const workspaceDrift = { ...approval, workspaces: ['F:/outside-repo'] }
  assert.throws(
    () => canonicalStartBinding(task, { approval: workspaceDrift, baseline }),
    (error) => error.code === 'implementation/approval-expired',
  )

  // 范围摘要被改写：同版本批准的范围摘要与 source.bindingDigest 不再一致。
  const scopeDrift = { ...approval, scopeSummary: '批准后扩大范围' }
  assert.throws(
    () => canonicalStartBinding(task, { approval: scopeDrift, baseline }),
    (error) => {
      assert.equal(error.code, 'implementation/approval-expired')
      assert.equal(error.details.reason, 'approval-digest-mismatch')
      return true
    },
  )
})

test('single-workspace approval.subtaskIds 非空必须拒绝（不允许注入子任务绕摘要校验）', () => {
  const task = makeTask()
  // digest 按 canonicalPlanBinding 计算（单工作区恒 subtaskIds:[]），因此摘要本身是“匹配”的；
  // 必须由显式 single-workspace 规则拒绝。
  const approval = makeApprovalFor(task, { subtaskIds: ['sub-a'] })
  const baseline = startBaselineFromInspect(inspectBaseline())
  assert.throws(
    () => canonicalStartBinding(task, { approval, baseline }),
    (error) => {
      assert.equal(error.code, 'implementation/approval-expired')
      assert.equal(error.details.reason, 'single-workspace-subtask-ids')
      return true
    },
  )
})

test('source.actor/consumedAt 非法类型拒绝；null 缺省仍合法', () => {
  const task = makeTask()
  const baseline = startBaselineFromInspect(inspectBaseline())
  for (const field of ['actor', 'consumedAt']) {
    for (const bad of [123, {}, [], '', '   ', true]) {
      const approval = makeApprovalFor(task, { source: { [field]: bad } })
      assert.throws(
        () => canonicalStartBinding(task, { approval, baseline }),
        (error) => error.code === START_BINDING_INVALID,
        `${field}=${JSON.stringify(bad)} 必须拒绝而不是归 null`,
      )
    }
  }
  const legal = canonicalStartBinding(task, {
    approval: makeApprovalFor(task, { source: { actor: null, consumedAt: null } }),
    baseline,
  })
  assert.equal(legal.approvalSource.actor, null)
  assert.equal(legal.approvalSource.consumedAt, null)
})

test('expectedStartBinding 缺 subtaskIds 必须拒绝；canonical 仅对 legacy 批准取缺省', () => {
  const { task, approval, baseline, binding } = makeBinding()
  const { subtaskIds: _omitted, ...withoutSubtaskIds } = binding
  assert.throws(
    () => normalizeExpectedStartBinding(withoutSubtaskIds),
    (error) => error.code === START_BINDING_INVALID,
  )
  assert.throws(
    () => normalizeStartBinding({ ...binding, subtaskIds: undefined }),
    (error) => error.code === START_BINDING_INVALID,
  )

  // legacy 批准记录没有 subtaskIds：canonical 生成可单独取 []（该批准本身没有子任务范围）。
  const { subtaskIds: _legacyOmitted, ...legacyApproval } = makeApprovalFor(task)
  const legacyBinding = canonicalStartBinding(task, { approval: legacyApproval, baseline })
  assert.deepEqual(legacyBinding.subtaskIds, [])
  assert.ok(startBindingMatches(binding, legacyBinding))
})