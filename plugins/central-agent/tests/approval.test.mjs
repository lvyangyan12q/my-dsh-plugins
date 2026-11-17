/**
 * 接缝：批准校验纯函数 `assertApprovalUsable`。
 * 服务在 `startImplementation` 前调用它；这里直接覆盖版本过期、伪造来源、
 * 跨工作区与范围扩大四类拒绝，避免只靠服务层 happy path 推断。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APPROVAL_KIND, assertApprovalUsable, recordPlan } from '../src/approval.js'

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
