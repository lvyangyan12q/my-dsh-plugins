/**
 * 接缝：批准校验纯函数 `assertApprovalUsable`。
 * 服务在 `startImplementation` 前调用它；这里直接覆盖版本过期、伪造来源、
 * 跨工作区与范围扩大四类拒绝，避免只靠服务层 happy path 推断。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  APPROVAL_KIND,
  actionBindingDigest,
  assertApprovalUsable,
  bindingMatches,
  canonicalPlanBinding,
  consumeUserActionSource,
  recordPlan,
} from '../src/approval.js'

function makeTask(overrides = {}) {
  const task = { id: 'task-1', workspace: { path: 'C:/repo', isGit: true }, reportIds: [], plan: null }
  return { ...task, ...overrides }
}

function makeApproval(overrides = {}) {
  return {
    id: 'approval-1',
    taskId: 'task-1',
    planVersion: 'plan-1',
    workspaces: ['C:/repo'],
    scopeSummary: '只改 src/index.js',
    source: { kind: 'user-action', actionId: 'user-action-1', actor: 'user:test' },
    grantedBy: { kind: 'user-action', actionId: 'user-action-1', actor: 'user:test' },
    grantedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function throwsCode(fn, code, status) {
  return assert.throws(fn, (error) => {
    assert.equal(error.code, code)
    if (status !== undefined) assert.equal(error.status, status)
    return true
  })
}

test('任务没有批准时拒绝（approval-required）', () => {
  throwsCode(() => assertApprovalUsable(null, { currentPlanVersion: 'plan-1' }), 'approval-required', 409)
})

test('计划版本推进后旧批准过期（approval-expired）', () => {
  throwsCode(
    () => assertApprovalUsable(makeApproval(), { currentPlanVersion: 'plan-2', workspace: 'C:/repo' }),
    'approval-expired',
    409,
  )
})

test('请求的方案版本与批准不符时拒绝', () => {
  throwsCode(
    () => assertApprovalUsable(makeApproval(), { currentPlanVersion: 'plan-1', planVersion: 'plan-2' }),
    'approval-plan-version-mismatch',
    409,
  )
})

test('批准来源不是可信用户动作时拒绝（伪造）', () => {
  throwsCode(
    () => assertApprovalUsable(makeApproval({ source: { kind: 'model', actionId: 'claimed' } })),
    'approval-source-untrusted',
    403,
  )
  throwsCode(
    () => assertApprovalUsable(makeApproval({ source: { kind: APPROVAL_KIND } })),
    'approval-source-untrusted',
    403,
  )
})

test('请求工作区不在批准集合内时拒绝', () => {
  throwsCode(
    () => assertApprovalUsable(makeApproval(), { workspace: 'C:/other-repo' }),
    'approval-workspace-out-of-scope',
    403,
  )
})

test('范围摘要扩大时拒绝', () => {
  throwsCode(
    () => assertApprovalUsable(makeApproval(), { scopeSummary: '只改 src/index.js，并重构整个仓库' }),
    'approval-scope-expanded',
    403,
  )
})

test('未变化时批准可用；recordPlan 版本单调递增', () => {
  const approval = makeApproval()
  assert.equal(assertApprovalUsable(approval, { currentPlanVersion: 'plan-1', workspace: 'C:/repo' }), approval)

  const task = makeTask()
  recordPlan(task, { id: 'report-1', summary: 'a', findings: [], evidence: [] }, '2026-01-01T00:00:01.000Z')
  assert.equal(task.plan.version, 'plan-1')
  recordPlan(task, { id: 'report-2', summary: 'b', findings: [], evidence: [] }, '2026-01-01T00:00:02.000Z')
  assert.equal(task.plan.version, 'plan-2')
  assert.equal(task.plan.reportId, 'report-2')
  // plan-1 的批准在 plan-2 上过期。
  throwsCode(() => assertApprovalUsable(approval, { currentPlanVersion: task.plan.version }), 'approval-expired')
})

// ---------------------------------------------------------------- 方案批准绑定与单次消费（task-6）

const SCOPE = '只改 src/index.js 的入口装配'

function planTask(overrides = {}) {
  return {
    id: 'task-1',
    kind: 'single',
    workspace: { path: 'C:/repo', isGit: true },
    plan: {
      version: 'plan-1',
      sequence: 1,
      reportId: 'report-1',
      summary: '方案 v1',
      findings: ['f1'],
      evidence: [{ id: 'e1', kind: 'git-diff' }],
    },
    ...overrides,
  }
}

function planBinding(task = planTask(), options = {}) {
  return canonicalPlanBinding(task, { workspaces: ['C:/repo'], scopeSummary: SCOPE, ...options })
}

function rejectsWithCode(promise, code, reason = undefined) {
  return assert.rejects(promise, (error) => {
    assert.equal(error.code, code)
    if (reason !== undefined) assert.equal(error.details?.reason, reason)
    return true
  })
}

test('canonicalPlanBinding 冻结 kind/task/版本/内容摘要/精确工作区/范围摘要', () => {
  const binding = planBinding()
  assert.equal(binding.kind, APPROVAL_KIND)
  assert.equal(binding.taskId, 'task-1')
  assert.equal(binding.planVersion, 'plan-1')
  assert.match(binding.planDigest, /^[0-9a-f]{64}$/)
  assert.deepEqual(binding.workspaces, ['C:/repo'])
  assert.deepEqual(binding.subtaskIds, [])
  assert.equal(binding.scopeSummary, SCOPE)
})

test('canonicalPlanBinding 的 planDigest 对内容稳定、内容变化即变化', () => {
  const first = planBinding().planDigest
  assert.equal(planBinding().planDigest, first, '同一方案内容必须得到同一摘要')
  const changed = planTask({
    plan: { ...planTask().plan, summary: '方案 v1 被改写' },
  })
  assert.notEqual(planBinding(changed).planDigest, first, '方案内容变化必须改变摘要')
  const advanced = planTask({ plan: { ...planTask().plan, version: 'plan-2', sequence: 2 } })
  assert.notEqual(planBinding(advanced).planDigest, first, '版本推进必须改变摘要')
})

test('canonicalPlanBinding 的 scopeSummary 与既有规范化一致（超长截断）', () => {
  const binding = planBinding(undefined, { scopeSummary: 'x'.repeat(2500) })
  assert.equal(binding.scopeSummary.length, 2001)
  assert.ok(binding.scopeSummary.endsWith('…'))
  assert.throws(() => canonicalPlanBinding(planTask(), { workspaces: ['C:/repo'], scopeSummary: '   ' }), /范围摘要/)
})

test('canonicalPlanBinding 在没有方案版本时拒绝（plan-not-ready）', () => {
  assert.throws(() => planBinding(planTask({ plan: null })), (error) => {
    assert.equal(error.code, 'plan-not-ready')
    return true
  })
})

test('bindingMatches 要求冻结集合精确相等：顺序无关，但不得子集/超集', () => {
  const base = planBinding()
  assert.equal(bindingMatches(base, { ...base }), true)
  assert.equal(
    bindingMatches({ ...base, workspaces: ['C:/a', 'C:/b'] }, { ...base, workspaces: ['C:/b', 'C:/a'] }),
    true,
    '集合语义：同一集合不同顺序视为相等',
  )
  assert.equal(
    bindingMatches({ ...base, workspaces: ['C:/a', 'C:/b'] }, { ...base, workspaces: ['C:/a'] }),
    false,
    '确认后收窄（子集）不得视为同一绑定',
  )
  assert.equal(
    bindingMatches({ ...base, workspaces: ['C:/a'] }, { ...base, workspaces: ['C:/a', 'C:/b'] }),
    false,
    '扩大集合不得视为同一绑定',
  )
  assert.equal(
    bindingMatches({ ...base, subtaskIds: ['s1', 's2'] }, { ...base, subtaskIds: ['s2', 's1'] }),
    true,
  )
  assert.equal(bindingMatches({ ...base, subtaskIds: ['s1'] }, { ...base, subtaskIds: ['s1', 's2'] }), false)
})

test('bindingMatches 任一冻结字段变化都不匹配', () => {
  const base = planBinding()
  for (const patch of [
    { taskId: 'task-2' },
    { kind: 'acceptance' },
    { planVersion: 'plan-2' },
    { planDigest: '0'.repeat(64) },
    { scopeSummary: `${SCOPE}，并重构整个仓库` },
  ]) {
    assert.equal(bindingMatches(base, { ...base, ...patch }), false, `字段变化必须失配：${JSON.stringify(patch)}`)
  }
})

test('actionBindingDigest 稳定且随绑定变化', () => {
  const base = planBinding()
  assert.equal(actionBindingDigest(base), actionBindingDigest({ ...base }))
  assert.notEqual(actionBindingDigest(base), actionBindingDigest({ ...base, scopeSummary: '另一个范围' }))
  assert.match(actionBindingDigest(base), /^[0-9a-f]{64}$/)
})

test('consumeUserActionSource：能力端口返回冻结绑定，来源标记单次消费', async () => {
  const binding = planBinding()
  const calls = []
  let consumed = false
  const resolver = {
    capabilities: {
      kinds: ['plan-approval'],
      async consume(request) {
        calls.push(request)
        if (consumed) return { ok: false, reason: 'already-consumed' }
        consumed = true
        return { ok: true, actor: 'user:test', binding, consumedAt: '2026-01-01T00:00:00.000Z' }
      },
    },
  }
  const source = await consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding, resolver })
  assert.equal(source.kind, 'user-action')
  assert.equal(source.actionId, 'action-1')
  assert.equal(source.actor, 'user:test')
  assert.equal(source.consumption, 'capability')
  assert.equal(source.consumedAt, '2026-01-01T00:00:00.000Z')
  assert.equal(source.bindingDigest, actionBindingDigest(binding))
  assert.deepEqual(source.binding, binding)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].binding, binding)
  assert.equal(calls[0].kind, 'plan-approval')

  await rejectsWithCode(
    consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding, resolver }),
    'approval-action-consumed',
    'already-consumed',
  )
})

test('consumeUserActionSource：宿主冻结绑定与本次请求不一致时拒绝（scope/version 篡改）', async () => {
  const frozen = planBinding()
  const tampered = { ...frozen, scopeSummary: '用户没同意过的更大范围' }
  const resolver = {
    capabilities: { async consume() { return { ok: true, actor: 'user:test', binding: frozen } } },
  }
  await rejectsWithCode(
    consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding: tampered, resolver }),
    'approval-source-untrusted',
    'binding-mismatch',
  )
})

test('consumeUserActionSource：能力成功但未返回冻结绑定时 fail closed', async () => {
  const resolver = { capabilities: { async consume() { return { ok: true, actor: 'user:test' } } } }
  await rejectsWithCode(
    consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding: planBinding(), resolver }),
    'approval-source-untrusted',
    'binding-required',
  )
})

test('consumeUserActionSource：能力声明的 kind 白名单不含本次类型时拒绝', async () => {
  const resolver = {
    capabilities: { kinds: ['acceptance'], async consume() { return { ok: true, binding: planBinding() } } },
  }
  await rejectsWithCode(
    consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding: planBinding(), resolver }),
    'approval-source-untrusted',
    'kind-unsupported',
  )
})

test('consumeUserActionSource：缺 actionId、缺能力端口均 fail closed', async () => {
  await rejectsWithCode(
    consumeUserActionSource({ actionId: '', taskId: 'task-1', binding: planBinding(), resolver: null }),
    'approval-source-untrusted',
    'action-id-missing',
  )
  await rejectsWithCode(
    consumeUserActionSource({
      actionId: 'action-1',
      taskId: 'task-1',
      binding: planBinding(),
      resolver: { async resolve() { return { ok: true } } },
    }),
    'approval-source-untrusted',
    'resolver-capability-missing',
  )
})

test('consumeUserActionSource：能力拒绝时透出 reason（未授权/过期/未知动作）', async () => {
  for (const reason of ['expired', 'not-trusted', 'unknown-action', 'task-mismatch']) {
    const resolver = { capabilities: { async consume() { return { ok: false, reason } } } }
    await rejectsWithCode(
      consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding: planBinding(), resolver }),
      'approval-source-untrusted',
      reason,
    )
  }
})

test('consumeUserActionSource：显式测试用 legacy resolver 仍可用，绑定取请求候选值', async () => {
  const binding = planBinding()
  const calls = []
  const resolver = {
    legacyTestOnly: true,
    async resolve(request) {
      calls.push(request)
      return { ok: true, actor: 'user:test' }
    },
  }
  const source = await consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding, resolver })
  assert.equal(source.consumption, 'legacy')
  assert.equal(source.consumedAt, null)
  assert.equal(source.bindingDigest, actionBindingDigest(binding))
  assert.deepEqual(calls, [{ actionId: 'action-1', taskId: 'task-1', kind: 'plan-approval' }])
})

test('canonicalPlanBinding 只冻结业务字段，不包含 hub 归属（归属由可信能力单独携带）', () => {
  const binding = planBinding()
  assert.equal('hubSessionId' in binding, false, '业务绑定不得混入可信归属字段')
  assert.equal(actionBindingDigest(binding), actionBindingDigest(planBinding()))
})

test('consumeUserActionSource：归属由能力单独返回，进入 source.hubSessionId 而不是 binding', async () => {
  const binding = planBinding()
  const resolver = {
    async consume() {
      return { ok: true, actor: 'user:test', binding, consumedAt: '2026-01-01T00:00:00.000Z', hubSessionId: 'hub-A' }
    },
  }
  const source = await consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding, resolver })
  assert.equal(source.hubSessionId, 'hub-A')
  assert.equal('hubSessionId' in source.binding, false, '返回的冻结业务绑定不含归属')
  assert.equal(source.bindingDigest, actionBindingDigest(binding), '摘要只覆盖业务绑定')
})

test('consumeUserActionSource：能力未返回归属时归一为 null（由业务按精确相等决定是否拒绝）', async () => {
  const binding = planBinding()
  const resolver = { async consume() { return { ok: true, actor: 'user:test', binding } } }
  const source = await consumeUserActionSource({ actionId: 'action-1', taskId: 'task-1', binding, resolver })
  assert.equal(source.hubSessionId, null)
})

test('bindingMatches 只比较业务字段：外部额外携带的可信归属不参与业务绑定相等', () => {
  const base = planBinding()
  assert.equal(bindingMatches(base, { ...base, hubSessionId: 'hub-A' }), true)
})
