/**
 * 接缝：get_task 截断封套的任务状态证据投影（task-evidence）。
 *
 * 证明：投影只读取真实 getTask 视图字段；显式 null 保留；缺失/非法类型进入 unavailable
 * 而不是伪造成 false/null；超长身份不被截成看似有效；attempts 最多 8 条且 total/truncated
 * 明确；投影总大小 <= 3000 字符。
 *
 * 该模块不读 store、不做授权、不复制报告/批准正文或 actionId。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  HUB_TASK_EVIDENCE,
  TASK_EVIDENCE_SCHEMA,
  compactTaskEvidence,
  normalizeTaskEvidence,
  projectTaskEvidence,
} from '../src/task-evidence.js'

const AT = '2026-11-19T10:00:00.000Z'

/** 递归断言：证据里不得出现空对象（数组可以为空，但对象不行）。 */
function assertNoEmptyObjects(value, path = '$') {
  if (value === null || typeof value !== 'object') return
  if (!Array.isArray(value) && Object.keys(value).length === 0) {
    assert.fail(`不得留下空对象：${path}`)
  }
  for (const [key, item] of Object.entries(value)) assertNoEmptyObjects(item, `${path}.${key}`)
}

function attempt(over = {}) {
  return {
    id: 'attempt-analysis',
    kind: 'analysis',
    phase: null,
    status: 'completed',
    startedAt: AT,
    endedAt: AT,
    ...over,
  }
}

function view(over = {}) {
  return {
    id: 'task-729a53de29b4',
    status: 'approved',
    plan: { version: 'plan-1' },
    approval: {
      id: 'approval-c05122e32e81',
      taskId: 'task-729a53de29b4',
      subtaskIds: [],
      planVersion: 'plan-1',
      workspaces: ['F:/ws'],
      scopeSummary: 'SECRET-SCOPE',
      grantedBy: { kind: 'user', actionId: 'SECRET-ACTION' },
      source: { kind: 'user', actionId: 'SECRET-ACTION' },
      grantedAt: AT,
    },
    activeApprovalId: 'approval-c05122e32e81',
    worktree: null,
    implementation: null,
    attempts: [attempt()],
    stop: null,
    updatedAt: AT,
    ...over,
  }
}

test('投影真实任务视图字段：null 保留、不复制 scopeSummary/actionId、总大小 <= 3000', () => {
  const evidence = projectTaskEvidence(view())

  assert.equal(evidence.schema, TASK_EVIDENCE_SCHEMA)
  assert.equal(evidence.truncated, true, '超限证据不是完整视图')
  assert.equal(evidence.id, 'task-729a53de29b4')
  assert.equal(evidence.status, 'approved')
  assert.equal(evidence.planVersion, 'plan-1')
  assert.equal(evidence.activeApprovalId, 'approval-c05122e32e81')
  assert.deepEqual(evidence.approval, {
    id: 'approval-c05122e32e81',
    planVersion: 'plan-1',
    grantedAt: AT,
    workspaces: { total: 1, truncated: false, items: ['F:/ws'] },
  })
  assert.equal(evidence.worktree, null, '显式无 worktree 必须保留 null')
  assert.equal(evidence.implementation, null, '显式无 implementation 必须保留 null')
  assert.equal(evidence.stop, null)
  assert.equal(evidence.updatedAt, AT)
  assert.deepEqual(evidence.attempts, {
    total: 1,
    truncated: false,
    items: [{ id: 'attempt-analysis', kind: 'analysis', phase: null, status: 'completed', startedAt: AT, endedAt: AT }],
  })
  assert.equal(evidence.unavailable, undefined, '全部字段有效时不应有 unavailable')

  const text = JSON.stringify(evidence)
  assert.ok(text.length <= 3000, `投影不得超过 3000 字符：${text.length}`)
  assert.ok(!text.includes('SECRET-SCOPE'), '不得复制批准范围正文')
  assert.ok(!text.includes('SECRET-ACTION'), '不得复制 actionId/授权凭证')
})

test('类型严格：缺失/非法进入 unavailable，不把缺失当 false/null；显式空数组仍可证据化', () => {
  const nulls = projectTaskEvidence(view({ plan: null, approval: null, worktree: null, implementation: null, stop: null }))
  assert.equal(nulls.planVersion, null, 'plan:null 表示没有方案，保留 null')
  assert.equal(nulls.approval, null)
  assert.equal(nulls.worktree, null)
  assert.equal(nulls.implementation, null)
  assert.equal(nulls.stop, null)
  assert.equal(nulls.unavailable, undefined)

  const invalid = projectTaskEvidence({
    id: 123,
    status: {},
    plan: 'x',
    approval: false,
    worktree: 'x',
    implementation: 0,
    attempts: null,
    stop: false,
    activeApprovalId: 5,
    updatedAt: 7,
  })
  for (const key of ['id', 'status', 'planVersion', 'approval', 'worktree', 'implementation', 'attempts', 'stop', 'activeApprovalId', 'updatedAt']) {
    assert.equal(Object.prototype.hasOwnProperty.call(invalid, key), false, `${key} 非法时不得输出`)
  }
  assert.deepEqual(
    [...invalid.unavailable].sort(),
    ['activeApprovalId', 'approval', 'attempts', 'id', 'implementation', 'plan', 'status', 'stop', 'updatedAt', 'worktree'],
  )
  assert.ok(!JSON.stringify(invalid).includes('false'), '不得伪造 false')

  const emptyAttempts = projectTaskEvidence(view({ attempts: [] }))
  assert.deepEqual(emptyAttempts.attempts, { total: 0, truncated: false, items: [] })
})

test('超长身份不截成看似有效：id/approval.id/attempt.id 标 unavailable，worktree.path 省略', () => {
  const longId = 'x'.repeat(200)
  const evidence = projectTaskEvidence({
    id: longId,
    status: 'approved',
    approval: { id: longId, planVersion: 'plan-1' },
    worktree: { path: 'p'.repeat(300), branch: 'central-agent/task-1' },
    attempts: [attempt({ id: longId }), attempt({ id: 'attempt-ok' })],
  })

  assert.equal(Object.prototype.hasOwnProperty.call(evidence, 'id'), false)
  assert.ok(evidence.unavailable.includes('id'))
  assert.equal(Object.prototype.hasOwnProperty.call(evidence, 'approval'), false)
  assert.ok(evidence.unavailable.includes('approval.id'))
  assert.equal(evidence.worktree.branch, 'central-agent/task-1')
  assert.equal(Object.prototype.hasOwnProperty.call(evidence.worktree, 'path'), false)
  assert.ok(evidence.unavailable.includes('worktree.path'))
  assert.equal(evidence.attempts.total, 2)
  assert.equal(evidence.attempts.truncated, true, '跳过非法 id 的条目后数组不完整')
  assert.deepEqual(evidence.attempts.items.map((item) => item.id), ['attempt-ok'])
  assert.ok(!JSON.stringify(evidence).includes(longId.slice(0, 40)), '不得输出被截断的长身份前缀')
})

test('attempts 最多 8 条且 total/truncated 明确', () => {
  const many = Array.from({ length: 10 }, (_, index) => attempt({ id: `attempt-${index}` }))
  const evidence = projectTaskEvidence(view({ attempts: many }))

  assert.equal(evidence.attempts.total, 10)
  assert.equal(evidence.attempts.truncated, true)
  assert.deepEqual(
    evidence.attempts.items.map((item) => item.id),
    many.slice(0, 8).map((item) => item.id),
  )
})

test('投影总大小有上界：超预算时按固定顺序省略并保留 total/truncated 与核心事实', () => {
  const long = (size) => 'x'.repeat(size)
  const worst = projectTaskEvidence({
    id: long(80),
    status: long(40),
    plan: { version: long(80) },
    approval: {
      id: long(80),
      planVersion: long(80),
      grantedAt: long(40),
      workspaces: [long(240), long(240), long(240), long(240)],
    },
    activeApprovalId: long(80),
    implementation: { attemptId: long(80), status: long(40), sandboxMode: long(40), startedAt: long(40) },
    worktree: { path: long(240), branch: long(200), baseCommit: long(64), created: true, reused: false, dirtyAtStart: true },
    attempts: Array.from({ length: 8 }, (_, index) => attempt({
      id: `attempt-${index}${long(68)}`,
      kind: long(40),
      status: long(40),
      phase: long(40),
      startedAt: long(40),
      endedAt: long(40),
    })),
    stop: { status: 'stopped', stopEpoch: 1, fence: true },
    updatedAt: long(40),
  })

  const text = JSON.stringify(worst)
  assert.ok(text.length <= 3000, `投影总大小必须 <= 3000：${text.length}`)
  assert.equal(worst.id, long(80), '核心身份必须保留')
  assert.equal(worst.status, long(40))
  assert.equal(worst.approval.id, long(80), '批准身份必须保留')
  assert.equal(worst.attempts.total, 8)
  assert.equal(worst.attempts.truncated, true, '超预算省略 attempts 条目后必须标 truncated')
  assert.ok(worst.attempts.items.length < 8)
  assert.ok((worst.unavailable ?? []).length <= 16)

  const tighter = compactTaskEvidence(worst, 1200)
  assert.ok(JSON.stringify(tighter).length <= 1200)
  assert.equal(tighter.id, long(80))
})

test('真实视图 nullable 契约：attempt.endedAt / implementation.* / stop.* 为 null 时保留 null，不标 unavailable', () => {
  const evidence = projectTaskEvidence(view({
    implementation: { attemptId: 'attempt-impl', status: null, sandboxMode: null, startedAt: null },
    attempts: [attempt({ endedAt: null, status: 'running' })],
    stop: { status: null, stopEpoch: null, fence: true },
  }))

  assert.deepEqual(evidence.implementation, {
    attemptId: 'attempt-impl',
    status: null,
    sandboxMode: null,
    startedAt: null,
  })
  assert.equal(evidence.attempts.items[0].endedAt, null, '运行中 attempt 的 endedAt:null 是真实事实')
  assert.equal(evidence.stop.status, null)
  assert.equal(evidence.stop.stopEpoch, null)
  assert.equal(evidence.stop.fence, true)
  assert.equal(evidence.unavailable, undefined, '真实 nullable 字段为 null 不应被标 unavailable')
})

test('紧预算保留显式 null：worktree/implementation/approval/stop 不得被预算收缩删除', () => {
  const full = projectTaskEvidence(view({
    approval: null,
    implementation: null,
    worktree: null,
    stop: null,
    attempts: [attempt()],
  }))
  const tight = compactTaskEvidence(full, 700)

  assert.ok(JSON.stringify(tight).length <= 700)
  assert.equal(tight.worktree, null, '显式 worktree:null 必须保留')
  assert.equal(tight.implementation, null, '显式 implementation:null 必须保留')
  assert.equal(tight.approval, null, '显式 approval:null 必须保留')
  assert.equal(tight.stop, null, '显式 stop:null 必须保留')
  assertNoEmptyObjects(tight)
  if (!Object.prototype.hasOwnProperty.call(tight, 'updatedAt')) {
    assert.ok((tight.unavailable ?? []).includes('updatedAt'), '预算删除 updatedAt 必须记 unavailable')
  }
  if (tight.unavailable !== undefined) {
    assert.ok(Array.isArray(tight.unavailable))
    assert.ok(tight.unavailable.length <= 16)
  }
})

test('紧预算省略必须有标记：删 worktree 可选字段/stop/updatedAt 时记 unavailable，不留下空对象', () => {
  const long = (size) => 'x'.repeat(size)
  const evidence = {
    schema: TASK_EVIDENCE_SCHEMA,
    truncated: true,
    id: 'task-1',
    status: 'approved',
    planVersion: 'plan-1',
    approval: {
      id: 'approval-1',
      planVersion: 'plan-1',
      grantedAt: AT,
      workspaces: { total: 4, truncated: false, items: [long(240), long(240), long(240), long(240)] },
    },
    activeApprovalId: 'approval-1',
    implementation: { attemptId: 'attempt-impl', status: 'running', sandboxMode: 'workspace-write', startedAt: AT },
    worktree: { path: 'F:/wt', branch: 'central-agent/task-1', baseCommit: long(40), created: true, reused: false, dirtyAtStart: true },
    attempts: {
      total: 8,
      truncated: false,
      items: Array.from({ length: 8 }, (_, index) => ({
        id: `attempt-${index}${long(68)}`,
        kind: 'implementation',
        status: 'completed',
        phase: null,
        startedAt: AT,
        endedAt: AT,
      })),
    },
    stop: { status: 'stopped', stopEpoch: 1, fence: true },
    updatedAt: AT,
    unavailable: [],
  }

  const tight = compactTaskEvidence(evidence, 900)
  assert.ok(JSON.stringify(tight).length <= 900, `紧预算必须 <= 900：${JSON.stringify(tight).length}`)
  assertNoEmptyObjects(tight)

  for (const key of ['created', 'reused', 'dirtyAtStart', 'baseCommit']) {
    if (!(key in (tight.worktree ?? {}))) {
      assert.ok(tight.unavailable.includes(`worktree.${key}`), `省略 worktree.${key} 必须记 unavailable`)
    }
  }
  if (!Object.prototype.hasOwnProperty.call(tight, 'stop') && evidence.stop !== null) {
    assert.ok(tight.unavailable.includes('stop'), '省略 stop 必须记 unavailable')
  }
  if (!Object.prototype.hasOwnProperty.call(tight, 'updatedAt')) {
    assert.ok(tight.unavailable.includes('updatedAt'), '省略 updatedAt 必须记 unavailable')
  }
  if (tight.worktree !== null && typeof tight.worktree === 'object' && !Array.isArray(tight.worktree)
    && !Object.prototype.hasOwnProperty.call(tight.worktree, 'path')) {
    assert.ok(tight.unavailable.includes('worktree.path'), '省略 worktree.path 必须记 unavailable')
  }
})

test('预算收缩不得留下空容器：worktree 可选字段全删后整键省略并标 unavailable', () => {
  const long = (size) => 'x'.repeat(size)
  const evidence = {
    schema: TASK_EVIDENCE_SCHEMA,
    truncated: true,
    id: 'task-1',
    status: 'approved',
    worktree: { created: true, reused: false, dirtyAtStart: true },
    unavailable: Array.from({ length: 9 }, (_, index) => `${long(60)}${index}`),
  }
  const tight = compactTaskEvidence(evidence, 700)

  assert.ok(JSON.stringify(tight).length <= 700)
  assert.equal(Object.prototype.hasOwnProperty.call(tight, 'worktree'), false, '不得留下空对象 worktree:{}')
  assert.ok(tight.unavailable.includes('worktree'), '整键省略必须记 unavailable')
  assertNoEmptyObjects(tight)
})

test('dropFields 保留嵌套 null：预算收缩不得删除嵌套 nullable 事实', () => {
  const long = (size) => 'x'.repeat(size)
  const evidence = {
    schema: TASK_EVIDENCE_SCHEMA,
    truncated: true,
    id: long(80),
    status: long(40),
    approval: {
      id: 'approval-1',
      planVersion: 'plan-1',
      grantedAt: AT,
      workspaces: { total: 4, truncated: false, items: [long(240), long(240), long(240), long(240)] },
    },
    worktree: { path: long(240), branch: long(200), created: null },
    unavailable: [],
  }
  const tight = compactTaskEvidence(evidence, 700)

  assert.ok(JSON.stringify(tight).length <= 700)
  assert.ok(Object.prototype.hasOwnProperty.call(tight, 'worktree'), '含 nullable 的容器不得被删成空')
  assert.equal(tight.worktree.created, null, '嵌套显式 null 必须保留，不得因预算删除')
  assertNoEmptyObjects(tight)
})

test('整容器省略含 nullable 值时按容器记 unavailable（不静默删除嵌套事实）', () => {
  const long = (size) => 'x'.repeat(size)
  const evidence = {
    schema: TASK_EVIDENCE_SCHEMA,
    truncated: true,
    id: long(80),
    status: long(40),
    planVersion: long(80),
    activeApprovalId: long(80),
    approval: { id: long(80), planVersion: long(80), grantedAt: long(40) },
    implementation: { attemptId: long(80), status: long(40), sandboxMode: long(40), startedAt: long(40) },
    worktree: { created: null, reused: null },
    attempts: { total: 0, truncated: false, items: [] },
    stop: { status: 'stopped', stopEpoch: 1, fence: true },
    updatedAt: long(40),
    unavailable: Array.from({ length: 9 }, (_, index) => `${long(60)}${index}`),
  }
  const tight = compactTaskEvidence(evidence, 700)

  assert.ok(JSON.stringify(tight).length <= 700)
  assert.equal(Object.prototype.hasOwnProperty.call(tight, 'worktree'), false, '整容器省略')
  assert.ok(tight.unavailable.includes('worktree'), '整容器省略必须记 unavailable')
  assertNoEmptyObjects(tight)
})

test('endedAt 缺失/非法/超长仍标 unavailable，不补 null', () => {
  for (const endedAt of [undefined, 123, 'x'.repeat(41)]) {
    const evidence = projectTaskEvidence({
      id: 'task-1',
      status: 'running',
      attempts: [{ id: 'attempt-1', kind: 'analysis', status: 'dispatching', phase: null, startedAt: AT, endedAt }],
    })
    assert.equal(
      Object.prototype.hasOwnProperty.call(evidence.attempts.items[0], 'endedAt'),
      false,
      `endedAt=${String(endedAt)} 不得输出`,
    )
    assert.ok(evidence.unavailable.includes('attempts[].endedAt'))
  }
})

test('预算层契约（非真实可达）：1200 预算省略必须记录 unavailable，且不得留下空对象', () => {
  const long = (size) => 'x'.repeat(size)
  const ev = {
    schema: TASK_EVIDENCE_SCHEMA,
    truncated: true,
    id: long(80),
    status: long(40),
    planVersion: long(80),
    activeApprovalId: long(80),
    approval: {
      id: long(80),
      planVersion: long(80),
      grantedAt: long(40),
      workspaces: { total: 0, truncated: false, items: [] },
    },
    implementation: { attemptId: long(80), status: long(40), sandboxMode: long(40), startedAt: long(40) },
    worktree: { created: true, reused: false, dirtyAtStart: true, baseCommit: long(64) },
    attempts: { total: 8, truncated: true, items: [] },
    stop: { status: 'stopped', stopEpoch: 3, fence: true },
    updatedAt: long(40),
    unavailable: Array.from({ length: 16 }, (_, index) => `attempts[].field${index}`),
  }

  const out = compactTaskEvidence(ev, 1200)
  assert.ok(JSON.stringify(out).length <= 1200)
  assert.ok(
    !Object.prototype.hasOwnProperty.call(out, 'worktree') || Object.keys(out.worktree).length > 0,
    '不得留下空对象 worktree:{}',
  )
  const marked = new Set(out.unavailable ?? [])
  for (const path of [
    'stop', 'updatedAt', 'activeApprovalId',
    'worktree.created', 'worktree.reused', 'worktree.dirtyAtStart', 'worktree.baseCommit',
  ]) {
    assert.ok(marked.has(path), `预算删除必须记 unavailable：${path}`)
  }
  assert.notDeepEqual(out.unavailable, ev.unavailable, '删除后 unavailable 不得原样不变')
})

test('预算层契约（非真实可达）：显式 null 保留，非 null 删除必须可查', () => {
  const long = (size) => 'x'.repeat(size)
  const ev = {
    schema: TASK_EVIDENCE_SCHEMA,
    truncated: true,
    id: long(80),
    status: long(40),
    planVersion: long(80),
    approval: {
      id: long(80),
      planVersion: long(80),
      grantedAt: long(40),
      workspaces: { total: 0, truncated: false, items: [] },
    },
    activeApprovalId: null,
    implementation: null,
    worktree: { path: long(240), branch: long(200) },
    attempts: { total: 0, truncated: false, items: [] },
    stop: null,
    updatedAt: AT,
    unavailable: Array.from({ length: 8 }, (_, index) => `worktree.field${index}`),
  }

  const out = compactTaskEvidence(ev, 1200)
  assert.ok(JSON.stringify(out).length <= 1200)
  for (const key of ['stop', 'activeApprovalId', 'implementation']) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(out, key) && out[key] === null,
      `显式 null 必须保留：${key}`,
    )
  }
  if (Object.prototype.hasOwnProperty.call(out, 'worktree')) {
    assert.ok(isObject(out.worktree) && Object.keys(out.worktree).length > 0, 'worktree 不得为空对象')
  } else {
    const marked = new Set(out.unavailable ?? [])
    assert.ok(marked.has('worktree') || marked.has('worktree.path') || marked.has('worktree.branch'), '省略 worktree 必须记 unavailable')
  }
  if (!Object.prototype.hasOwnProperty.call(out, 'updatedAt')) {
    assert.ok((out.unavailable ?? []).includes('updatedAt'), '删除 updatedAt 必须记 unavailable')
  }
  assertNoEmptyObjects(out)
})

test('畸形证据输入在合法预算下不抛错；非法/过小预算抛 RangeError', () => {
  for (const input of [
    { approval: { workspaces: {} } },
    { attempts: { items: null } },
    { worktree: [] },
    { approval: 'x' },
  ]) {
    assert.doesNotThrow(() => compactTaskEvidence(input, 700))
  }
  for (const bad of [0, 5, 150, 699, -1, 1.5, '700', null]) {
    assert.throws(
      () => compactTaskEvidence({ schema: TASK_EVIDENCE_SCHEMA, truncated: true }, bad),
      RangeError,
      `非法/过小预算必须 RangeError：${String(bad)}`,
    )
  }
  assert.doesNotThrow(() => compactTaskEvidence({ schema: TASK_EVIDENCE_SCHEMA, truncated: true }, 700))
})

test('normalize 不伪造 total：负数/total<原始 items.length 时省略 wrapper 并标 unavailable', () => {
  const base = { schema: TASK_EVIDENCE_SCHEMA, truncated: true, id: 'task-1', status: 'approved' }

  const negAttempts = normalizeTaskEvidence({ ...base, attempts: { total: -1, truncated: false, items: [{ id: 'a1' }] } })
  assert.equal(Object.prototype.hasOwnProperty.call(negAttempts, 'attempts'), false)
  assert.ok(negAttempts.unavailable.includes('attempts'))

  const shortAttempts = normalizeTaskEvidence({ ...base, attempts: { total: 1, truncated: false, items: [{ id: 'a1' }, { id: 'a2' }] } })
  assert.equal(Object.prototype.hasOwnProperty.call(shortAttempts, 'attempts'), false)
  assert.ok(shortAttempts.unavailable.includes('attempts'))

  const negWorkspaces = normalizeTaskEvidence({
    ...base,
    approval: { id: 'ap-1', planVersion: 'plan-1', grantedAt: AT, workspaces: { total: -1, truncated: false, items: ['F:/a'] } },
  })
  assert.equal(Object.prototype.hasOwnProperty.call(negWorkspaces.approval, 'workspaces'), false)
  assert.ok(negWorkspaces.unavailable.includes('approval.workspaces'))

  const shortWorkspaces = normalizeTaskEvidence({
    ...base,
    approval: { id: 'ap-1', planVersion: 'plan-1', grantedAt: AT, workspaces: { total: 1, truncated: false, items: ['F:/a', 'F:/b'] } },
  })
  assert.equal(Object.prototype.hasOwnProperty.call(shortWorkspaces.approval, 'workspaces'), false)
  assert.ok(shortWorkspaces.unavailable.includes('approval.workspaces'))

  // 合法 total 但裁剪/过滤 items → truncated true，total 不伪造。
  const cropped = normalizeTaskEvidence({ ...base, attempts: { total: 3, truncated: false, items: [{ id: 'a1' }] } })
  assert.equal(cropped.attempts.total, 3)
  assert.equal(cropped.attempts.truncated, true)

  const filtered = normalizeTaskEvidence({
    ...base,
    approval: { id: 'ap-1', planVersion: 'plan-1', grantedAt: AT, workspaces: { total: 2, truncated: false, items: ['F:/a', 123] } },
  })
  assert.equal(filtered.approval.workspaces.total, 2)
  assert.equal(filtered.approval.workspaces.truncated, true)
  assert.deepEqual(filtered.approval.workspaces.items, ['F:/a'])
})

test('compact clone 失败但 normalize 成功时仍按调用 maxChars 再压', () => {
  const long = (size) => 'x'.repeat(size)
  const source = {
    schema: TASK_EVIDENCE_SCHEMA,
    truncated: true,
    id: long(80),
    status: long(40),
    attempts: {
      total: 8,
      truncated: false,
      items: Array.from({ length: 8 }, (_, index) => ({
        id: `attempt-${index}${long(68)}`,
        kind: long(40),
        status: long(40),
        startedAt: AT,
      })),
    },
    uncloneable: () => {},
  }
  const out = compactTaskEvidence(source, 700)
  assert.ok(JSON.stringify(out).length <= 700, `clone 失败路径仍必须 <= 调用预算：${JSON.stringify(out).length}`)
  assert.equal(out.id, long(80))
})

test('normalize 缺失容器标 unavailable；unavailable 扫描最多 64 项并标 unavailableTruncated', () => {
  const base = { schema: TASK_EVIDENCE_SCHEMA, truncated: true, id: 'task-1', status: 'approved' }
  const missing = normalizeTaskEvidence(base)
  for (const key of ['approval', 'implementation', 'worktree', 'attempts', 'stop']) {
    assert.ok(missing.unavailable.includes(key), `缺失容器必须标 unavailable：${key}`)
  }

  const items = new Array(1000).fill('x')
  const proxy = new Proxy(items, {
    get(target, prop, receiver) {
      if (prop === 'length') return 1000
      if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= 64) throw new Error('scan-too-far')
      return Reflect.get(target, prop, receiver)
    },
  })
  const normalized = normalizeTaskEvidence({ ...base, unavailable: proxy })
  assert.ok(normalized, 'unavailable 扫描必须限制在 64 项内，不得抛错/返回 null')
  assert.equal(normalized.unavailableTruncated, true)
  assert.ok(normalized.unavailable.length <= 16)
})

test('非对象输入返回 null；symbol 是进程内非字符串键', () => {
  assert.equal(projectTaskEvidence(null), null)
  assert.equal(projectTaskEvidence(undefined), null)
  assert.equal(projectTaskEvidence([]), null)
  assert.equal(projectTaskEvidence('x'), null)
  assert.equal(typeof HUB_TASK_EVIDENCE, 'symbol')
})
