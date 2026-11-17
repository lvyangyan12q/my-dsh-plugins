/**
 * 接缝：中枢应用边界 submit / getTask / onSessionTurnEnd / approvePlan —— 跨工作区总任务（票 19）。
 *
 * 观察点：
 * - 一次提交多个工作区 → 总任务 + 每工作区子任务，各自独立只读分析会话；
 * - 子任务报告只把摘要、接口约定、依赖与证据引用交给协调层，完整转录不进中枢；
 * - 子任务全部有结论后汇总统一方案（工作区修改范围、依赖顺序、验收条件），并登记方案版本；
 * - 单个子任务失败/阻断不阻塞其他子任务，总任务不因此判完成；
 * - 批准绑定统一方案覆盖的工作区集合，范围外工作区需要重新批准；
 * - 总任务视图可查询子任务状态、方案版本、覆盖工作区与待决策项。
 * 单工作区提交的既有行为不变，由既有测试继续覆盖。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { assertApprovalUsable } from '../src/approval.js'
import {
  analysisReportText,
  createHarness,
  createTempDir,
  promptText,
  reviewVerdictText,
} from './helpers.mjs'

const TRANSCRIPT_MARKER = '子任务完整转录-MARKER-不得进入中枢'

/** 子任务分析报告：在标准分析报告之上声明接口约定、依赖、修改范围与验收条件。 */
function subtaskReportText(overrides = {}) {
  const report = {
    kind: 'analysis',
    summary: '本工作区需要暴露 HTTP 客户端封装，并复用共享类型。',
    findings: ['现有入口位于 src/index.js。'],
    evidence: [{ path: 'src/index.js', lineStart: 1, lineEnd: 20 }],
    interfaces: [{ name: 'ApiClient', description: '对外暴露 fetch 封装' }],
    dependsOn: [],
    modifications: ['src/client.js'],
    acceptance: ['ApiClient 类型检查通过'],
    ...overrides,
  }
  return ['分析完成。', '```json', JSON.stringify(report), '```', TRANSCRIPT_MARKER].join('\n')
}

/** 多工作区提交并返回 { h, task, workspaces }。 */
async function submitCrossWorkspace(t, { count = 2, description = '前后端协作：统一接口约定' } = {}) {
  const h = createHarness(t)
  const workspaces = [h.workspace]
  for (let index = 1; index < count; index += 1) workspaces.push(createTempDir(t, `ca-extra-${index}-`))
  const result = await h.service.submit({ workspaces, description })
  assert.equal(result.outcome, 'dispatched')
  return { h, task: result.task, workspaces }
}

/** 按子任务顺序逐个回报分析结果，返回最后一次回报后的任务视图。 */
async function reportAllSubtasks(h, task, makeText = () => subtaskReportText()) {
  let latest = task
  for (const subtask of task.subtasks) {
    const result = await h.service.onSessionTurnEnd(subtask.sessionId, {
      requestId: subtask.requestId,
      reason: { kind: 'completed' },
      finalText: makeText(subtask),
    })
    latest = result.task ?? (await h.service.getTask(task.id))
  }
  return latest
}

test('全部子任务派发失败时总任务进入待处理，不伪造统一方案', async (t) => {
  const h = createHarness(t)
  const other = createTempDir(t)
  h.gateway.behavior.createThrows = new Error('宿主完全不可用')

  const result = await h.service.submit({
    workspaces: [h.workspace, other],
    description: '两个工作区协作',
  })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'all-subtasks-failed')
  assert.equal(result.task.unifiedPlan, null, '没有结论就不生成方案')
  assert.equal(result.task.plan, null)
  assert.ok(result.task.subtasks.every((item) => item.status === 'failed'))
  assert.equal(h.gateway.calls.prompt.length, 0)
})

test('并发回报最后两个子任务时统一方案只登记一个版本', async (t) => {
  const { h, task } = await submitCrossWorkspace(t)
  const [first, second] = task.subtasks

  const results = await Promise.all([
    h.service.onSessionTurnEnd(first.sessionId, {
      requestId: first.requestId,
      reason: { kind: 'completed' },
      finalText: subtaskReportText(),
    }),
    h.service.onSessionTurnEnd(second.sessionId, {
      requestId: second.requestId,
      reason: { kind: 'completed' },
      finalText: subtaskReportText(),
    }),
  ])
  assert.ok(results.some((item) => item.outcome === 'plan_ready'))

  const view = await h.service.getTask(task.id)
  assert.equal(view.status, 'plan_ready')
  assert.equal(view.plan.version, 'plan-1', '并发回报不重复登记方案版本')
  assert.equal(view.unifiedPlan.sequence, 1)
  const state = await h.store.read()
  assert.equal(Object.values(state.tasks).length, 1)
})

test('停止总任务会取消各子任务会话；停止后的迟到子任务报告只进历史', async (t) => {
  const { h, task } = await submitCrossWorkspace(t)
  const [first, second] = task.subtasks

  const stopped = await h.service.stopTask(task.id, { reason: '用户停止跨工作区分析' })
  assert.ok(['stopped', 'stopping'].includes(stopped.outcome))
  assert.deepEqual(
    h.gateway.calls.cancel.map((call) => call.sessionId).sort(),
    [first.sessionId, second.sessionId].sort(),
    '停止时取消每个子任务的分析会话',
  )

  const late = await h.service.onSessionTurnEnd(first.sessionId, {
    requestId: first.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText(),
  })
  assert.equal(late.outcome, 'ignored')
  assert.equal(late.reason, 'stopped')
  const after = await h.service.getTask(task.id)
  assert.ok(['stopping', 'stopped', 'stop_failed'].includes(after.status), `迟到报告不恢复任务（status=${after.status}）`)
  assert.equal(after.unifiedPlan, null)
  const state = await h.store.read()
  assert.ok(
    state.history.some((item) =>
      ['late-report-after-stop', 'late-subtask-report-after-stop'].includes(item.kind),
    ),
    '迟到子任务报告只进历史',
  )
})

// ---------------------------------------------------------------- 查询与恢复

test('总任务视图、侧栏摘要与恢复包可查询子任务状态、方案版本、覆盖工作区与待决策项', async (t) => {
  const { h, task, workspaces } = await submitCrossWorkspace(t)
  const planned = await reportAllSubtasks(h, task)

  const view = await h.service.getTask(planned.id)
  assert.equal(view.kind, 'cross-workspace')
  assert.equal(view.plan.version, 'plan-1')
  assert.equal(view.unifiedPlan.version, 'plan-1')
  assert.deepEqual([...view.workspaces].sort(), [...workspaces].sort())
  assert.equal(view.subtasks.length, 2)
  assert.ok(view.subtasks.every((item) => item.status === 'reported'))
  assert.deepEqual(view.pendingDecisions, [])

  const listed = (await h.service.listTasks())[0]
  assert.equal(listed.kind, 'cross-workspace')
  assert.equal(listed.workspaceCount, 2)
  assert.equal(listed.subtaskCount, 2)
  assert.deepEqual(listed.subtaskStatusCounts, { reported: 2 })
  assert.equal(listed.planVersion, 'plan-1')
  assert.equal(listed.unifiedPlanStatus, 'complete')

  // 恢复包：总任务以「统一方案待批准」进入待决策项，而不是未知状态。
  const pkg = await h.service.recoveryPackage()
  const index = pkg.tasks.find((item) => item.taskId === planned.id)
  assert.equal(index.status, 'plan_ready')
  assert.equal(index.phase, 'decision')
  assert.equal(index.planVersion, 'plan-1')
  assert.equal(index.workspaceCount, 2)
  assert.equal(index.integrity.ok, true, '总任务缺少单一 workspace 不应记为记录缺口')
  const decision = pkg.pendingDecisions.find((item) => item.taskId === planned.id)
  assert.ok(decision)
  assert.ok(decision.kinds.includes('plan-approval'))
  assert.deepEqual(decision.actions, ['approve-plan'])
  const result = pkg.undeliveredResults.find((item) => item.taskId === planned.id)
  assert.ok(result)
  assert.match(result.summary, /跨工作区统一方案/)
  assert.equal(result.planVersion, 'plan-1')
})

test('不完整的统一方案在恢复包里如实呈现为待决策，不宣称可批准', async (t) => {
  const h = createHarness(t)
  const other = createTempDir(t)
  const originalCreate = h.gateway.createSession.bind(h.gateway)
  h.gateway.createSession = async (request) => {
    if (request.cwd === other) throw new Error('宿主会话不可用')
    return originalCreate(request)
  }
  const submitted = await h.service.submit({ workspaces: [h.workspace, other], description: '两个工作区协作' })
  const running = submitted.task.subtasks.find((item) => item.workspace.path === h.workspace)
  await h.service.onSessionTurnEnd(running.sessionId, {
    requestId: running.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText(),
  })

  const pkg = await h.service.recoveryPackage()
  const index = pkg.tasks.find((item) => item.taskId === submitted.task.id)
  assert.equal(index.status, 'plan_incomplete')
  assert.equal(index.phase, 'decision')
  const decision = pkg.pendingDecisions.find((item) => item.taskId === submitted.task.id)
  assert.ok(decision.kinds.includes('plan-incomplete'))
  assert.deepEqual(decision.actions, [])
})

test('批准统一方案时按总任务绑定覆盖的工作区集合与子任务，且不创建 worktree', async (t) => {
  const { h, task, workspaces } = await submitCrossWorkspace(t)
  const planned = await reportAllSubtasks(h, task)
  assert.equal(planned.status, 'plan_ready')
  const createsBefore = h.gateway.calls.create.length
  h.userActionResolver.register('cross-workspace-action-1', { taskId: planned.id })

  const approved = await h.service.approvePlan(planned.id, {
    planVersion: planned.plan.version,
    scopeSummary: '统一方案：两个工作区按依赖顺序修改',
    actionId: 'cross-workspace-action-1',
  })

  assert.equal(approved.outcome, 'approved')
  assert.equal(approved.task.status, 'approved')
  assert.equal(approved.task.approval.planVersion, 'plan-1')
  assert.deepEqual([...approved.task.approval.workspaces].sort(), [...workspaces].sort())
  assert.deepEqual(
    [...approved.task.approval.subtaskIds].sort(),
    planned.subtasks.map((item) => item.id).sort(),
  )
  // 批准阶段不触碰 git、不创建实施会话、不产生 worktree。
  assert.equal(h.gateway.calls.create.length, createsBefore)
  assert.equal(h.git.operations().length, 0)
  assert.equal(approved.task.worktree, null)
  assert.equal(approved.task.implementation, null)

  // 重启后批准仍可读，且范围就是统一方案覆盖集合。
  const stored = await h.service.getTask(planned.id)
  assert.equal(stored.status, 'approved')
  assert.deepEqual([...stored.approval.workspaces].sort(), [...workspaces].sort())
})

test('统一方案范围外的工作区需要重新批准，批准集合不能自动扩大', async (t) => {
  const { h, task, workspaces } = await submitCrossWorkspace(t)
  const planned = await reportAllSubtasks(h, task)
  const outside = createTempDir(t)
  h.userActionResolver.register('cross-workspace-action-2', { taskId: planned.id })

  await assert.rejects(
    h.service.approvePlan(planned.id, {
      planVersion: planned.plan.version,
      scopeSummary: '统一方案范围',
      workspaces: [...workspaces, outside],
      actionId: 'cross-workspace-action-2',
    }),
    (error) => {
      assert.equal(error.code, 'approval-workspace-out-of-scope')
      assert.equal(error.status, 403)
      assert.deepEqual(error.details.workspaces, [outside])
      return true
    },
  )
  assert.equal((await h.service.getTask(planned.id)).status, 'plan_ready', '拒绝后不记录批准')

  // 批准统一方案校验复用于批准纯函数：集合外工作区一律拒绝。
  const approval = {
    planVersion: 'plan-1',
    workspaces: [...workspaces],
    scopeSummary: '统一方案范围',
    source: { kind: 'user-action', actionId: 'action' },
    grantedBy: { kind: 'user-action', actionId: 'action' },
  }
  assert.equal(
    assertApprovalUsable(approval, { currentPlanVersion: 'plan-1', workspace: workspaces[0] }).planVersion,
    'plan-1',
  )
  assert.throws(
    () => assertApprovalUsable(approval, { currentPlanVersion: 'plan-1', workspace: outside }),
    (error) => {
      assert.equal(error.code, 'approval-workspace-out-of-scope')
      return true
    },
  )
})

test('统一方案尚未生成时拒绝批准', async (t) => {
  const { h, task } = await submitCrossWorkspace(t)
  h.userActionResolver.register('cross-workspace-action-3', { taskId: task.id })

  await assert.rejects(
    h.service.approvePlan(task.id, {
      planVersion: 'plan-1',
      scopeSummary: '范围',
      actionId: 'cross-workspace-action-3',
    }),
    (error) => {
      assert.equal(error.code, 'task-not-approvable')
      assert.equal(error.status, 409)
      return true
    },
  )
})

test('方案不完整（子任务失败）时拒绝批准，需用户先决定', async (t) => {
  const h = createHarness(t)
  const other = createTempDir(t)
  const originalCreate = h.gateway.createSession.bind(h.gateway)
  h.gateway.createSession = async (request) => {
    if (request.cwd === other) throw new Error('宿主会话不可用')
    return originalCreate(request)
  }
  const submitted = await h.service.submit({ workspaces: [h.workspace, other], description: '两个工作区协作' })
  const running = submitted.task.subtasks.find((item) => item.workspace.path === h.workspace)
  const partial = await h.service.onSessionTurnEnd(running.sessionId, {
    requestId: running.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText(),
  })
  assert.equal(partial.outcome, 'plan_incomplete')
  h.userActionResolver.register('cross-workspace-action-4', { taskId: submitted.task.id })

  await assert.rejects(
    h.service.approvePlan(submitted.task.id, {
      planVersion: partial.task.plan.version,
      scopeSummary: '范围',
      actionId: 'cross-workspace-action-4',
    }),
    (error) => {
      assert.equal(error.code, 'plan-incomplete')
      assert.equal(error.status, 409)
      return true
    },
  )
  assert.equal((await h.service.getTask(submitted.task.id)).status, 'plan_incomplete')
})

test('跨工作区实施由票 20 接管：统一批准后按子任务创建 worktree 与受限实施会话，未审查通过不得验收', async (t) => {
  const { h, task } = await submitCrossWorkspace(t)
  const planned = await reportAllSubtasks(h, task)
  assert.equal(planned.status, 'plan_ready')
  h.userActionResolver.register('cross-workspace-action-5', { taskId: planned.id })
  const approved = await h.service.approvePlan(planned.id, {
    planVersion: planned.plan.version,
    scopeSummary: '范围',
    actionId: 'cross-workspace-action-5',
  })
  assert.equal(approved.outcome, 'approved')
  const createsBefore = h.gateway.calls.create.length

  // 票 20：显式「开始修改」为每个已批准子任务创建独立 worktree 与实施会话。
  const started = await h.service.startImplementation(planned.id, {
    planVersion: planned.plan.version,
    baselinePolicy: 'head-only',
  })
  assert.equal(started.outcome, 'implementation_started')
  assert.equal(started.task.status, 'implementing')
  assert.equal(h.git.calls.filter((call) => call.op === 'ensureWorktree').length, 2)
  assert.equal(h.gateway.calls.create.length, createsBefore + 2, '每个子任务一个实施会话')
  assert.ok(
    h.gateway.calls.create.slice(createsBefore).every((call) => call.sandboxMode === 'workspace-write'),
  )
  // 缺少各子任务独立审查与联调证据时不得验收（不再按单任务验收口径判完成）。
  await assert.rejects(h.service.acceptResult(planned.id), (error) => {
    assert.equal(error.code, 'task-not-reviewable')
    assert.equal(error.status, 409)
    return true
  })
})

test('单个子任务派发失败不阻塞其他子任务，总任务不因此判完成', async (t) => {
  const h = createHarness(t)
  const other = createTempDir(t)
  const originalCreate = h.gateway.createSession.bind(h.gateway)
  h.gateway.createSession = async (request) => {
    if (request.cwd === other) throw new Error('宿主会话不可用')
    return originalCreate(request)
  }

  const result = await h.service.submit({
    workspaces: [h.workspace, other],
    description: '两个工作区协作',
  })

  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.task.status, 'analysis_running', '其余子任务继续运行，不整体判失败')
  const running = result.task.subtasks.find((item) => item.workspace.path === h.workspace)
  const failed = result.task.subtasks.find((item) => item.workspace.path === other)
  assert.equal(running.status, 'analysis_running')
  assert.equal(failed.status, 'failed')
  assert.equal(failed.failure.code, 'subtask-session-create-failed')
  assert.equal(failed.sessionId, null)
  assert.equal(h.gateway.calls.prompt.length, 1, '只为成功派发的子任务投递分析请求')

  // 其余子任务照常报告；全部终态后方案汇总，但总任务标为不完整，不能判完成。
  const finished = await h.service.onSessionTurnEnd(running.sessionId, {
    requestId: running.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText(),
  })
  assert.equal(finished.outcome, 'plan_incomplete')
  assert.equal(finished.task.status, 'plan_incomplete')
  assert.equal(finished.task.unifiedPlan.status, 'incomplete')
  assert.equal(finished.task.unifiedPlan.complete, false)
  assert.notEqual(finished.task.status, 'completed')
  assert.deepEqual(
    finished.task.pendingDecisions.map((item) => item.kind),
    ['subtask-failed'],
  )
  assert.equal(finished.task.pendingDecisions[0].workspace, other)
  assert.equal(finished.task.pendingDecisions[0].code, 'subtask-session-create-failed')
  const planFailed = finished.task.unifiedPlan.subtasks.find((item) => item.workspace === other)
  assert.equal(planFailed.status, 'failed')
  assert.equal(planFailed.summary, null)
  assert.equal(finished.task.unifiedPlan.dependencyOrder.length, 2, '依赖顺序仍按子任务列出')
})

test('子任务报告无法解析或只读违例时该子任务阻断，其他子任务继续并进入待决策', async (t) => {
  const { h, task } = await submitCrossWorkspace(t, { count: 3 })
  const [unstructured, violation, healthy] = task.subtasks

  const first = await h.service.onSessionTurnEnd(unstructured.sessionId, {
    requestId: unstructured.requestId,
    reason: { kind: 'completed' },
    finalText: '分析做完了，但没有给出结构化结论。',
  })
  assert.equal(first.outcome, 'subtask_failed')
  assert.equal(first.task.status, 'analysis_running', '其他子任务仍在运行')

  const second = await h.service.onSessionTurnEnd(violation.sessionId, {
    requestId: violation.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText({ writes: true, changedFiles: ['src/created.js'] }),
  })
  assert.equal(second.outcome, 'subtask_blocked')
  const violationView = second.task.subtasks.find((item) => item.id === violation.id)
  assert.equal(violationView.status, 'blocked')
  assert.equal(violationView.failure.code, 'read-only-violation')

  const last = await h.service.onSessionTurnEnd(healthy.sessionId, {
    requestId: healthy.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText(),
  })
  assert.equal(last.outcome, 'plan_incomplete')
  assert.equal(last.task.status, 'plan_incomplete')
  assert.equal(last.task.unifiedPlan.status, 'blocked', '存在只读违例阻断项')
  assert.deepEqual(
    last.task.pendingDecisions.map((item) => item.kind).sort(),
    ['subtask-blocked', 'subtask-failed'],
  )
  // 失败/阻断的子任务没有伪造报告。
  assert.equal(last.task.unifiedPlan.subtasks.find((item) => item.subtaskId === unstructured.id).reportId, null)
  assert.equal(last.task.unifiedPlan.subtasks.find((item) => item.subtaskId === violation.id).reportId, null)
})

test('依赖不在统一方案覆盖范围内时方案阻断并等待决策，不自动纳入新工作区', async (t) => {
  const { h, task, workspaces } = await submitCrossWorkspace(t)
  const [first, second] = task.subtasks
  const outside = createTempDir(t)

  await h.service.onSessionTurnEnd(first.sessionId, {
    requestId: first.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText(),
  })
  const result = await h.service.onSessionTurnEnd(second.sessionId, {
    requestId: second.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText({ dependsOn: [outside] }),
  })

  assert.equal(result.outcome, 'plan_incomplete')
  assert.equal(result.task.status, 'plan_incomplete')
  assert.equal(result.task.unifiedPlan.status, 'blocked')
  assert.deepEqual([...result.task.workspaces].sort(), [...workspaces].sort(), '不自动纳入范围外工作区')
  assert.equal(result.task.unifiedPlan.dependencies.length, 0)
  const decision = result.task.pendingDecisions.find((item) => item.kind === 'dependency-out-of-scope')
  assert.ok(decision, '范围外依赖进入待决策项')
  assert.equal(decision.dependency, outside)
  assert.ok(result.task.unifiedPlan.gaps.some((gap) => gap.code === 'dependency-out-of-scope'))
  assert.notEqual(result.task.status, 'completed')
})

test('子任务依赖成环时方案阻断，不猜测依赖顺序', async (t) => {
  const { h, task, workspaces } = await submitCrossWorkspace(t)
  const [first, second] = task.subtasks

  await h.service.onSessionTurnEnd(first.sessionId, {
    requestId: first.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText({ dependsOn: [workspaces[1]] }),
  })
  const result = await h.service.onSessionTurnEnd(second.sessionId, {
    requestId: second.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText({ dependsOn: [workspaces[0]] }),
  })

  assert.equal(result.outcome, 'plan_incomplete')
  assert.equal(result.task.unifiedPlan.status, 'blocked')
  assert.deepEqual(result.task.unifiedPlan.dependencyOrder, [])
  assert.ok(result.task.unifiedPlan.gaps.some((gap) => gap.code === 'dependency-cycle'))
  assert.ok(result.task.pendingDecisions.some((item) => item.kind === 'dependency-cycle'))
})

test('子任务报告只交摘要、接口约定与证据引用，全部有结论后汇总统一方案', async (t) => {
  const { h, task, workspaces } = await submitCrossWorkspace(t)
  const [first, second] = task.subtasks

  // 第一个子任务先完成：总任务仍在等待其余子任务，不提前生成方案。
  const afterFirst = await h.service.onSessionTurnEnd(first.sessionId, {
    requestId: first.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText({
      summary: '本工作区提供共享类型包。',
      interfaces: [{ name: 'SharedTypes', description: '共享类型包' }],
      modifications: ['packages/shared/src/types.ts'],
      acceptance: ['共享类型包可被前端引用'],
    }),
  })
  assert.equal(afterFirst.outcome, 'subtask_report_recorded')
  assert.equal(afterFirst.task.status, 'analysis_running')
  assert.equal(afterFirst.task.unifiedPlan, null)
  const firstView = afterFirst.task.subtasks.find((item) => item.id === first.id)
  assert.equal(firstView.status, 'reported')
  assert.equal(firstView.summary, '本工作区提供共享类型包。')
  assert.deepEqual(firstView.modifications, ['packages/shared/src/types.ts'])

  // 第二个子任务声明依赖第一个工作区：依赖关系进入统一方案。
  const afterSecond = await h.service.onSessionTurnEnd(second.sessionId, {
    requestId: second.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText({
      summary: '前端按共享类型封装 API 客户端。',
      interfaces: [{ name: 'ApiClient', description: 'fetch 封装' }],
      dependsOn: [workspaces[0]],
      modifications: ['src/client.js'],
      acceptance: ['前端构建通过', 'ApiClient 与 SharedTypes 一致'],
    }),
  })
  assert.equal(afterSecond.outcome, 'plan_ready')
  const view = afterSecond.task
  assert.equal(view.status, 'plan_ready')
  assert.equal(view.plan.version, 'plan-1')
  assert.equal(view.unifiedPlan.version, 'plan-1')
  assert.equal(view.unifiedPlan.status, 'complete')
  assert.equal(view.unifiedPlan.complete, true)
  assert.deepEqual([...view.unifiedPlan.workspaces].sort(), [...workspaces].sort())

  // 每工作区修改范围与验收条件都在统一方案里。
  const planFirst = view.unifiedPlan.subtasks.find((item) => item.subtaskId === first.id)
  const planSecond = view.unifiedPlan.subtasks.find((item) => item.subtaskId === second.id)
  assert.deepEqual(planFirst.modifications, ['packages/shared/src/types.ts'])
  assert.deepEqual(planFirst.acceptance, ['共享类型包可被前端引用'])
  assert.deepEqual(planSecond.modifications, ['src/client.js'])
  assert.deepEqual(planSecond.acceptance, ['前端构建通过', 'ApiClient 与 SharedTypes 一致'])

  // 依赖顺序：前端依赖共享类型工作区。
  assert.deepEqual(view.unifiedPlan.dependencies, [
    { from: second.id, to: first.id, reason: workspaces[0] },
  ])
  assert.deepEqual(view.unifiedPlan.dependencyOrder, [first.id, second.id])

  // 接口约定经协调层汇总（子任务之间不共享会话转录）。
  assert.deepEqual(
    view.unifiedPlan.interfaces.map((item) => item.name).sort(),
    ['ApiClient', 'SharedTypes'],
  )
  assert.deepEqual(
    view.unifiedPlan.interfaces.map((item) => item.subtaskId).sort(),
    [first.id, second.id].sort(),
  )

  // 统一方案只引用子任务报告的摘要与证据引用，不复制完整转录。
  const refs = view.unifiedPlan.evidenceRefs
  assert.equal(refs.length, 2)
  for (const ref of refs) {
    assert.ok(ref.subtaskId)
    assert.ok(ref.reportId)
    assert.equal(ref.path, 'src/index.js')
  }
  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes(TRANSCRIPT_MARKER), '完整转录不得写入中枢存储')
  assert.ok(!JSON.stringify(view).includes(TRANSCRIPT_MARKER))
  assert.equal(view.reports.length, 0, '总任务不保存子任务报告副本')
})

test('多工作区提交形成总任务与每工作区子任务，并各自建立独立只读分析会话', async (t) => {
  const { h, task, workspaces } = await submitCrossWorkspace(t)

  assert.equal(task.kind, 'cross-workspace')
  assert.equal(task.status, 'analysis_running')
  assert.equal(task.readOnly, true)
  assert.equal(task.workspace, null, '总任务没有单一工作区，覆盖集合在 workspaces 上')
  assert.deepEqual([...task.workspaces].sort(), [...workspaces].sort())
  assert.equal(task.subtasks.length, 2)

  // 每个子任务绑定自己的工作区与尝试，会话身份以宿主返回值为准。
  for (const subtask of task.subtasks) {
    assert.equal(subtask.status, 'analysis_running')
    assert.ok(workspaces.includes(subtask.workspace.path))
    assert.ok(subtask.attemptId)
    assert.ok(subtask.sessionId.startsWith('host-'))
    assert.ok(subtask.requestId.includes(subtask.id))
  }
  assert.equal(new Set(task.subtasks.map((item) => item.workspace.path)).size, 2)

  // 两个独立只读会话，cwd 各自工作区；没有为总任务另建会话。
  assert.equal(h.gateway.calls.create.length, 2)
  assert.deepEqual(
    h.gateway.calls.create.map((call) => call.cwd).sort(),
    [...workspaces].sort(),
  )
  assert.ok(h.gateway.calls.create.every((call) => call.sandboxMode === 'read-only'))
  assert.equal(h.gateway.calls.prompt.length, 2)
  for (const call of h.gateway.calls.prompt) {
    assert.equal(call.mode, 'queue')
    const text = promptText(call)
    assert.match(text, /只读/)
    assert.match(text, /总任务/)
  }

  // 侧栏仍是一条任务（总任务），不拆成多条单工作区任务。
  const listed = await h.service.listTasks()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, task.id)
  assert.equal(listed[0].kind, 'cross-workspace')
  assert.equal(listed[0].subtaskCount, 2)
})

test('单工作区提交保持既有单任务行为，不强制生成总任务', async (t) => {
  const h = createHarness(t)
  const result = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })

  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.task.kind, null)
  assert.deepEqual(result.task.subtasks, [])
  assert.equal(result.task.workspace.path, h.workspace)
  assert.equal(h.gateway.calls.create.length, 1)
})
