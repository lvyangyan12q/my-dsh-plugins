/**
 * 接缝：停止任务并核实结果（票 13）。
 *
 * 公开边界是 `CentralAgentService.stopTask()` / `verifyStop()` / `resumeTask()`：
 * - 停止请求先持久推进 `stopEpoch` 并把任务标记 `stopping`，之后该任务禁止任何新派发；
 * - 宿主 `cancel` 的 accepted 只记为「取消已请求」，必须有宿主状态证据才算 `stopped`；
 * - 三种终态 `stopped` / `stopping` / `stop_failed`，任何情况下都不显示为已完成；
 * - 不自动回滚，报告已产生的 worktree/实施会话等影响；
 * - `resumeTask` 显式解除栅栏且不改已有批准与证据。
 * 会话网关、时钟、git 与宿主后台/子会话端口全部由 fake 注入。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createHarness,
  driveToImplementationStarted,
  driveToImplemented,
  driveToReviewed,
  implementationReportText,
  reopenService,
} from './helpers.mjs'

const SCOPE = '只调整 src/index.js 的入口装配'

/** 提交一个正在运行的分析任务。 */
async function runningAnalysis(h, { description = '分析入口文件与配置读取方式' } = {}) {
  const submitted = await h.service.submit({ workspace: h.workspace, description })
  assert.equal(submitted.outcome, 'dispatched')
  const attempt = submitted.task.attempts.find((item) => item.kind === 'analysis')
  assert.equal(attempt.status, 'running')
  return { task: submitted.task, attempt }
}

/** 任务上所有 stop 通知。 */
async function stopNotifications(h, taskId) {
  const list = await h.service.listNotifications({ taskId, type: 'stop', status: 'all' })
  return list
}

test('停止先持久推进 stopEpoch 并标记 stopping，再取消活动会话；确认空闲后进入 stopped 并通知', async (t) => {
  const h = createHarness(t)
  const { task, attempt } = await runningAnalysis(h)

  // 取消端口被调用时，停止代次与 stopping 栅栏必须已经落盘（顺序契约）。
  let observed = null
  h.gateway.behavior.onCancel = async () => {
    const state = await h.store.read()
    const stored = state.tasks[task.id]
    observed = {
      status: stored.status,
      stopEpoch: stored.stopEpoch,
      stopStatus: stored.stop?.status,
      stopAttemptId: stored.stop?.attemptId,
    }
  }

  const result = await h.service.stopTask(task.id, { reason: '用户要求停止', by: 'user' })

  assert.deepEqual(observed, {
    status: 'stopping',
    stopEpoch: 1,
    stopStatus: 'stopping',
    stopAttemptId: attempt.id,
  })
  assert.deepEqual(
    h.gateway.calls.cancel.map((call) => call.sessionId),
    [attempt.sessionId],
    '只取消该任务当前活动尝试的会话',
  )

  assert.equal(result.outcome, 'stopped')
  assert.equal(result.task.status, 'stopped')
  assert.equal(result.task.stopEpoch, 1)
  assert.equal(result.task.stop.status, 'stopped')
  assert.equal(result.task.stop.stopEpoch, 1)
  assert.equal(result.task.stop.fence, true, 'stopped 仍禁止后续派发')
  assert.equal(result.task.stop.reason, '用户要求停止')
  assert.equal(result.task.stop.requestedBy, 'user')
  assert.equal(result.task.stop.cancel[0].accepted, true)
  assert.equal(result.task.stop.cancel[0].sessionId, attempt.sessionId)
  assert.equal(result.task.stop.verification.outcome, 'stopped')

  // 停止结果产生关键事件通知（type=stop）。
  const notices = await stopNotifications(h, task.id)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].kind, 'stopped')
  assert.equal(notices[0].attemptId, attempt.id)

  // 任务不会显示为已完成。
  assert.notEqual(result.task.status, 'completed')
})

test('停止后该任务禁止新派发：补充要求、再次分析提交与开始实施都被明确错误码拒绝', async (t) => {
  const h = createHarness(t)
  const { task } = await runningAnalysis(h)
  const stopped = await h.service.stopTask(task.id, { reason: '停止以纠正方向' })
  assert.equal(stopped.outcome, 'stopped')
  const createsBefore = h.gateway.calls.create.length
  const promptsBefore = h.gateway.calls.prompt.length

  await assert.rejects(h.service.addFollowup(task.id, { content: '补充：请改看配置模块' }), (error) => {
    assert.equal(error.code, 'task-stopped')
    assert.equal(error.status, 409)
    assert.equal(error.details.taskId, task.id)
    assert.equal(error.details.stopEpoch, 1)
    return true
  })
  await assert.rejects(
    h.service.submit({ taskId: task.id, workspace: h.workspace, description: '重新分析入口' }),
    (error) => {
      assert.equal(error.code, 'task-stopped')
      assert.equal(error.status, 409)
      return true
    },
  )
  await assert.rejects(h.service.startImplementation(task.id, { planVersion: 'plan-1' }), (error) => {
    assert.equal(error.code, 'task-stopped')
    assert.equal(error.status, 409)
    return true
  })

  assert.equal(h.gateway.calls.create.length, createsBefore, '停止后不得创建任何新会话')
  assert.equal(h.gateway.calls.prompt.length, promptsBefore, '停止后不得投递任何新请求')
  // 放弃/恢复入口仍然可用，交给用户决定。
  const view = await h.service.getTask(task.id)
  assert.equal(view.stop.status, 'stopped')
})

test('宿主 cancel 返回 accepted 不等于已停止：仍 running 时保持 stopping，再次核实后才 stopped', async (t) => {
  const h = createHarness(t)
  const { task, attempt } = await runningAnalysis(h)
  // 取消已请求但活动回合尚未收敛（宿主 accepted 不等停止完成）。
  h.gateway.behavior.cancelLeavesRunning = true
  h.gateway.setSessionState(attempt.sessionId, { running: true })

  const first = await h.service.stopTask(task.id, { reason: '停止' })
  assert.equal(first.outcome, 'stopping')
  assert.equal(first.task.status, 'stopping')
  assert.equal(first.task.stop.status, 'stopping')
  assert.equal(first.task.stop.cancel[0].accepted, true, 'accepted 只记为取消已请求')
  assert.equal(first.task.stop.verification.outcome, 'stopping')
  assert.ok(
    first.task.stop.verification.issues.some((issue) => issue.code === 'session-still-running'),
    '仍在运行的会话必须作为待收敛问题报告',
  )
  assert.equal((await stopNotifications(h, task.id)).length, 0, '仍在核实中不产生停止结果通知')

  // 再次核实前宿主回合收敛。
  h.gateway.setSessionState(attempt.sessionId, { running: false, queue: [], pendingInput: [] })
  const second = await h.service.verifyStop(task.id)
  assert.equal(second.outcome, 'stopped')
  assert.equal(second.task.status, 'stopped')
  assert.equal(second.task.stopEpoch, 1, '核实不推进停止代次')
  assert.equal((await stopNotifications(h, task.id)).length, 1)
  assert.equal((await stopNotifications(h, task.id))[0].kind, 'stopped')
})

test('再次核实仍无法确认时进入 stop_failed 并禁止继续派发；stop_failed 可重试停止', async (t) => {
  const h = createHarness(t)
  const { task, attempt } = await runningAnalysis(h)
  h.gateway.behavior.onCancel = null
  h.gateway.behavior.cancelLeavesRunning = true
  h.gateway.behavior.inspectErrors = new Map([[attempt.sessionId, { code: 'gateway/internal', message: 'state read failed' }]])

  const first = await h.service.stopTask(task.id, { reason: '停止' })
  assert.equal(first.outcome, 'stop_failed', '无法读取宿主状态即无法确认停止')
  assert.equal(first.task.status, 'stop_failed')
  assert.equal(first.task.stop.status, 'stop_failed')
  assert.ok(
    first.task.stop.verification.issues.some((issue) => issue.code === 'session-inspection-failed'),
    '无法确认的原因要写进核实结果',
  )
  const notices = await stopNotifications(h, task.id)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].kind, 'stop_failed')

  // stop_failed 同样被派发栅栏挡住。
  await assert.rejects(h.service.addFollowup(task.id, { content: '继续' }), (error) => {
    assert.equal(error.code, 'task-stop-failed')
    assert.equal(error.status, 409)
    return true
  })

  // 宿主恢复可读后重试停止：同一任务可以确认停止。
  h.gateway.behavior.inspectErrors = new Map()
  h.gateway.setSessionState(attempt.sessionId, { running: false, queue: [], pendingInput: [] })
  const retried = await h.service.stopTask(task.id, { reason: '重试停止' })
  assert.equal(retried.outcome, 'stopped')
  assert.equal(retried.task.stopEpoch, 2, '重试停止是新的停止代次')
  assert.equal(retried.task.stop.status, 'stopped')
})

test('停止处置残留待处理输入：能移除的从宿主队列移除，不能移除的标记 superseded 并保持核实中', async (t) => {
  const h = createHarness(t)
  const { task, attempt } = await runningAnalysis(h)
  const followup = await h.service.addFollowup(task.id, { content: '补充：还要检查配置读取' })
  assert.equal(followup.outcome, 'admitted')
  const message = followup.message

  // 宿主队列里还排着这条补充（cancel keepInbox=true，取消不会清空队列）。
  h.gateway.setSessionState(attempt.sessionId, {
    running: false,
    queue: [{ itemId: 'queue-item-1', rpcId: message.requestId }],
  })

  const first = await h.service.stopTask(task.id, { reason: '停止' })
  assert.equal(h.gateway.calls.removePending[0]?.itemId, 'queue-item-1', '停止要显式移除残留输入')
  assert.equal(first.task.stop.residual.inputs[0].disposition, 'removed')
  assert.equal(first.outcome, 'stopped')

  const state = await h.store.read()
  assert.equal(state.messages[message.id].status, 'superseded', '停止后残留补充消息标记为已取代')

  // 宿主无法移除队列项：消息仍标记 superseded，但停止不能宣称完成，保持核实中。
  const h2 = createHarness(t)
  const running2 = await runningAnalysis(h2)
  const followup2 = await h2.service.addFollowup(running2.task.id, { content: '补充：检查配置' })
  h2.gateway.setSessionState(running2.attempt.sessionId, {
    running: false,
    queue: [{ itemId: 'queue-item-stuck', rpcId: followup2.message.requestId }],
  })
  h2.gateway.behavior.removeResult = 'not-found'
  const second = await h2.service.stopTask(running2.task.id, { reason: '停止' })
  assert.equal(second.outcome, 'stopping', '残留输入无法移除时不得声称已停止')
  assert.ok(second.task.stop.verification.issues.some((issue) => issue.code === 'residual-input-remaining'))
  assert.equal((await h2.store.read()).messages[followup2.message.id].status, 'superseded')
})

test('停止核查后台任务与子会话：仍在运行的先处置，处置后仍未收敛则保持 stopping', async (t) => {
  const h = createHarness(t)
  const { task, attempt } = await runningAnalysis(h)
  h.gateway.setBackground(attempt.sessionId, {
    supported: { jobs: true, subagents: true },
    jobs: [{ id: 'bash-1', kind: 'bash', label: 'npm test', status: 'running' }],
    subagents: [{ sessionId: 'child-1', activity: 'running', depth: 1 }],
  })

  const result = await h.service.stopTask(task.id, { reason: '停止' })
  assert.deepEqual(h.gateway.calls.cancelBackground.map((call) => call.sessionId), [attempt.sessionId])
  assert.equal(result.outcome, 'stopped')
  assert.deepEqual(result.task.stop.residual.background.jobs, [{ id: 'bash-1', status: 'killed' }])
  assert.deepEqual(result.task.stop.residual.background.subagents, [
    { sessionId: 'child-1', activity: 'inactive' },
  ])

  // 宿主后台端口缺失时无法确认后台是否收敛：不得声称已停止。
  const h2 = createHarness(t)
  const running2 = await runningAnalysis(h2)
  h2.gateway.behavior.backgroundUnsupported = true
  const second = await h2.service.stopTask(running2.task.id, { reason: '停止' })
  assert.equal(second.outcome, 'stopping')
  assert.ok(
    second.task.stop.verification.issues.some((issue) => issue.code === 'background-unverifiable'),
    '后台操作不可核查要如实报告为待核实',
  )
})

test('停止不自动回滚：报告已产生的 worktree 与实施会话影响，且不调用 git 写操作', async (t) => {
  const h = createHarness(t)
  const implementing = await driveToImplementationStarted(h)
  const worktree = implementing.worktree
  const implementation = implementing.implementation
  const gitCallsBefore = h.git.calls.length

  const result = await h.service.stopTask(implementing.id, { reason: '停止实施' })

  assert.equal(result.outcome, 'stopped')
  assert.equal(result.task.stop.effects.rollback, 'not-performed', '停止不自动回滚')
  assert.equal(result.task.stop.effects.worktree.path, worktree.path)
  assert.equal(result.task.stop.effects.worktree.branch, worktree.branch)
  assert.equal(result.task.stop.effects.implementation.sessionId, implementation.sessionId)
  assert.equal(result.task.stop.effects.externalEffects.unverified, true, '未核查的外部影响如实标注')
  // 只取消实施会话，不写 git：停止不 stash/commit/revert/worktree remove。
  assert.equal(h.git.calls.length, gitCallsBefore, '停止不得调用 git 端口')
  assert.deepEqual(h.gateway.calls.cancel.map((call) => call.sessionId), [implementation.sessionId])
  // 已有证据与 worktree 事实不被改写。
  const view = await h.service.getTask(implementing.id)
  assert.equal(view.worktree.path, worktree.path)
  assert.equal(view.plan.version, implementing.plan.version)
  assert.equal(view.approval.id, implementing.approval.id)
})

test('停止影响报告引用实施模块已有的自报改动与客观差异，且不做新的文件核查', async (t) => {
  const h = createHarness(t)
  const flow = await driveToImplemented(h)
  // 先交付实施回合，让票 14 记录自报与实际差异，再停止。
  const reported = await h.service.onSessionTurnEnd(flow.implSession, {
    requestId: flow.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(),
  })
  assert.equal(reported.outcome, 'review_dispatched')
  const gitCallsBefore = h.git.calls.length

  const stopped = await h.service.stopTask(flow.task.id, { reason: '停止实施' })
  assert.equal(stopped.outcome, 'stopped')
  const effects = stopped.task.stop.effects
  assert.equal(effects.rollback, 'not-performed')
  assert.ok(effects.implementationReview, '影响报告引用实施审查轮次已有信息')
  assert.equal(effects.implementationReview.selfReportChangeCount, 1)
  assert.deepEqual(effects.implementationReview.changedPaths, ['src/index.js'])
  assert.equal(effects.implementationReview.objectiveVerification.status, 'available')
  assert.equal(effects.implementationReview.objectiveVerification.fileCount, 1)
  assert.equal(h.git.calls.length, gitCallsBefore, '停止不得新增 git 读取或执行回滚')
})

test('单个任务停止不影响其他任务的正常执行', async (t) => {
  const h = createHarness(t)
  const stoppedTask = await runningAnalysis(h)
  const other = await runningAnalysis(h, { description: '分析另一个任务的入口文件' })

  await h.service.stopTask(stoppedTask.task.id, { reason: '只停止这个任务' })

  // 另一个任务仍可补充要求并完成分析。
  const followup = await h.service.addFollowup(other.task.id, { content: '补充：继续分析' })
  assert.equal(followup.outcome, 'admitted')
  const reported = await h.service.onSessionTurnEnd(other.attempt.sessionId, {
    requestId: other.attempt.requestId,
    reason: { kind: 'completed' },
    finalText: JSON.stringify({
      kind: 'analysis',
      summary: '另一个任务的分析结论',
      findings: ['结论'],
      evidence: [{ path: 'src/index.js', lineStart: 1, lineEnd: 2, quote: 'export' }],
    }),
  })
  assert.equal(reported.outcome, 'review_dispatched')
  const view = await h.service.getTask(other.task.id)
  assert.equal(view.status, 'review_running')
  assert.equal(view.stop, null)
  assert.equal((await h.service.getTask(stoppedTask.task.id)).status, 'stopped')
})

test('停止后迟到报告只进历史：不改任务状态、不派发审查', async (t) => {
  const h = createHarness(t)
  const { task, attempt } = await runningAnalysis(h)
  // 停止过程中报告晚到（stop 已推进代次）。
  await h.service.stopTask(task.id, { reason: '停止' })
  const createsBefore = h.gateway.calls.create.length
  h.gateway.behavior.onCancel = null

  const late = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: JSON.stringify({
      kind: 'analysis',
      summary: '迟到的分析结论',
      findings: ['不应生效'],
      evidence: [],
    }),
  })
  assert.equal(late.outcome, 'ignored')
  assert.equal(late.reason, 'stopped')
  assert.equal(late.deliveredByStop, undefined)

  const view = await h.service.getTask(task.id)
  assert.equal(view.status, 'stopped', '迟到报告不得恢复任务状态')
  assert.equal(view.reports.length, 0, '迟到报告不得进入正式报告')
  assert.equal(h.gateway.calls.create.length, createsBefore, '不得派发审查会话')
  const history = view.history.filter((item) => item.kind === 'late-report-after-stop')
  assert.equal(history.length, 1)
})

test('停止后显式恢复：解除栅栏、停止代次不变、批准与证据不变', async (t) => {
  const h = createHarness(t)
  const { task, attempt } = await runningAnalysis(h)
  // 宿主未收敛：恢复意味着用户决定继续，而不是等停止完成。
  h.gateway.behavior.cancelLeavesRunning = true
  const stopping = await h.service.stopTask(task.id, { reason: '先停一下' })
  assert.equal(stopping.outcome, 'stopping')
  assert.equal(stopping.task.status, 'stopping')

  const resumed = await h.service.resumeTask(task.id, { by: 'user', note: '继续执行' })
  assert.equal(resumed.outcome, 'resumed')
  assert.equal(resumed.task.status, 'analysis_running', '恢复回停止前状态')
  assert.equal(resumed.task.stopEpoch, 1, '恢复不改变停止代次')
  assert.equal(resumed.task.stop.status, 'resumed')
  assert.equal(resumed.task.stop.fence, false)
  assert.equal(resumed.task.stop.resumedBy, 'user')

  // 栅栏解除后可继续补充要求。
  const followup = await h.service.addFollowup(task.id, { content: '恢复后继续' })
  assert.equal(followup.outcome, 'admitted')
  assert.equal(h.gateway.calls.prompt.at(-1).sessionId, attempt.sessionId)

  // 已确认停止后的恢复只解除栅栏，不复活已停止的执行尝试。
  const h2 = createHarness(t)
  const stoppedTask = await runningAnalysis(h2)
  await h2.service.stopTask(stoppedTask.task.id, { reason: '停止' })
  const resumedAfterStop = await h2.service.resumeTask(stoppedTask.task.id, { by: 'user' })
  assert.equal(resumedAfterStop.outcome, 'resumed')
  assert.equal(resumedAfterStop.task.stopEpoch, 1, '停止代次仍不变')
  assert.equal(resumedAfterStop.task.stop.fence, false)
  assert.equal(resumedAfterStop.task.status, 'needs_attention')
  assert.equal(resumedAfterStop.task.attention.code, 'resume-after-stopped-attempt')
})

test('显式恢复只接受处于停止栅栏中的任务，并保留已有批准与证据不变', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  h.userActionResolver.register('action-1', { taskId: reviewed.id })
  const approved = await h.service.approvePlan(reviewed.id, {
    planVersion: reviewed.plan.version,
    scopeSummary: SCOPE,
    actionId: 'action-1',
  })
  assert.equal(approved.outcome, 'approved')

  await assert.rejects(h.service.resumeTask(reviewed.id), (error) => {
    assert.equal(error.code, 'task-not-stopped')
    assert.equal(error.status, 409)
    return true
  })

  const stopping = await h.service.stopTask(reviewed.id, { reason: '暂停' })
  assert.equal(stopping.outcome, 'stopped', '没有活动执行时停止立即确认')
  const resumed = await h.service.resumeTask(reviewed.id)
  assert.equal(resumed.task.stopEpoch, stopping.task.stopEpoch)
  assert.equal(resumed.task.approval.id, approved.approvalId, '恢复不改已有批准')
  assert.equal(resumed.task.plan.version, reviewed.plan.version, '恢复不改已有方案与证据')
  assert.equal(resumed.task.reports.length, reviewed.reports.length)
})

test('没有活动执行的任务停止立即确认；已完成任务拒绝停止', async (t) => {
  const h = createHarness(t)
  // 澄清中的任务没有执行会话：停止只落栅栏。
  const clarification = await h.service.submit({ description: '还没指定工作区' })
  assert.equal(clarification.outcome, 'clarification_required')
  const stopped = await h.service.stopTask(clarification.task.id, { reason: '放弃' })
  assert.equal(stopped.outcome, 'stopped')
  assert.equal(stopped.task.stop.cancel.length, 0)
  assert.equal(stopped.task.status, 'stopped')

  // 已完成任务不可再停止。
  const reviewed = await driveToReviewed(h)
  await h.accept(reviewed.id)
  await assert.rejects(h.service.stopTask(reviewed.id), (error) => {
    assert.equal(error.code, 'task-not-stoppable')
    assert.equal(error.status, 409)
    return true
  })
})

test('停止结果进入恢复包与待决策项；重启后仍可再次核实与显式恢复', async (t) => {
  const h = createHarness(t)
  const { task } = await runningAnalysis(h)
  await h.service.stopTask(task.id, { reason: '停止' })

  const pkg = await h.service.recoveryPackage()
  assert.equal(pkg.capabilities.stop, true, '恢复包如实标注已实现停止核实')
  const index = pkg.tasks.find((item) => item.taskId === task.id)
  assert.equal(index.status, 'stopped')
  assert.equal(index.phase, 'stop')
  assert.equal(index.stop.status, 'stopped')
  assert.equal(index.stop.fence, true)
  const recent = pkg.recentStops.find((item) => item.taskId === task.id)
  assert.ok(recent, '停止结果进入最近停止索引')
  assert.equal(recent.status, 'stopped')
  assert.equal(recent.stopEpoch, 1)
  assert.equal(recent.fence, true)
  const decision = pkg.pendingDecisions.find((item) => item.taskId === task.id)
  assert.ok(decision, '停止后的任务需要用户决定恢复或放弃')
  assert.equal(decision.kind, 'stopped')
  assert.ok(decision.actions.includes('resume-task'))

  const reopened = reopenService(h)
  const verified = await reopened.verifyStop(task.id)
  assert.equal(verified.outcome, 'stopped')
  assert.equal(verified.idempotent, true)
  const resumed = await reopened.resumeTask(task.id, { by: 'user' })
  assert.equal(resumed.outcome, 'resumed')
  assert.equal(resumed.task.stopEpoch, 1, '重启后恢复仍不推进停止代次')
})

test('停止后实施回合的迟到报告不触发实施审查，也不改停止状态', async (t) => {
  const h = createHarness(t)
  const flow = await driveToImplemented(h)
  const createsBefore = h.gateway.calls.create.length

  const stopped = await h.service.stopTask(flow.task.id, { reason: '停止实施' })
  assert.equal(stopped.outcome, 'stopped')

  const late = await h.service.onSessionTurnEnd(flow.implSession, {
    requestId: flow.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(),
  })
  assert.equal(late.outcome, 'ignored')
  assert.equal(late.reason, 'stopped')
  assert.equal(h.gateway.calls.create.length, createsBefore, '停止后不得派发实施审查会话')
  const view = await h.service.getTask(flow.task.id)
  assert.equal(view.status, 'stopped')
  assert.equal(
    view.reviews.filter((review) => review.phase === 'implementation').length,
    0,
    '停止后不得出现实施审查结论',
  )
  assert.ok(view.history.some((entry) => entry.kind === 'late-report-after-stop'))
})

test('停止落在投递在途时：任务不会被留成运行中，已投递请求必须被取消并标记取代', async (t) => {
  const h = createHarness(t)
  // 记录下一次要创建的任务身份，用于在 prompt 在途时精确停止该任务。
  let plannedTaskId = null
  const originalTaskId = h.ids.task
  h.ids.task = () => (plannedTaskId ??= originalTaskId())

  const originalPrompt = h.gateway.prompt.bind(h.gateway)
  let stopPromise = null
  h.gateway.prompt = async (request) => {
    const value = await originalPrompt(request)
    // 分析请求已被宿主接纳，但 submit 尚未落 running：此刻停止。
    stopPromise ??= h.service.stopTask(plannedTaskId, { reason: '投递竞态' })
    return value
  }

  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口' })
  await stopPromise

  const view = await h.service.getTask(submitted.task.id)
  assert.ok(['stopping', 'stopped'].includes(view.status), `停止竞态后任务不得仍为 ${view.status}`)
  assert.notEqual(view.status, 'analysis_running')
  assert.notEqual(view.status, 'completed')
  const sessionId = view.analysis.sessionId
  assert.ok(
    h.gateway.calls.cancel.some((call) => call.sessionId === sessionId),
    '停止后已投递的尝试必须被取消',
  )
  const state = await h.store.read()
  const analysisMessages = Object.values(state.messages).filter((message) => message.taskId === view.id)
  for (const message of analysisMessages) {
    assert.equal(message.status, 'superseded', '停止后已投递的分析请求标记为已取代')
  }
})

test('expectedHubBinding 入口 guard：requestStop 不匹配/显式 null/畸形均 fail closed 且零宿主副作用', async (t) => {
  const h = createHarness(t)
  const { task } = await runningAnalysis(h)
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[task.id] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  const cancels = h.gateway.calls.cancel.length
  const before = await h.store.read()

  await assert.rejects(
    h.service.stopTask(task.id, { reason: '并发接管' }, { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b2' } }),
    (error) => error?.code === 'hub/binding-changed',
  )
  const after = await h.store.read()
  assert.equal(after.tasks[task.id].status, before.tasks[task.id].status, '拒绝时不推进任务状态')
  assert.equal(after.tasks[task.id].stopEpoch ?? 0, before.tasks[task.id].stopEpoch ?? 0, '拒绝时不推进 stopEpoch')
  assert.equal(after.tasks[task.id].stop ?? null, null, '拒绝时不写 stopping 栅栏')
  assert.equal(h.gateway.calls.cancel.length, cancels, '入口 guard 拒绝不得调用取消')

  await assert.rejects(
    h.service.stopTask(task.id, {}, { expectedHubBinding: null }),
    (error) => error?.code === 'hub/binding-expected-invalid',
  )
  await assert.rejects(
    h.service.stopTask(task.id, {}, { expectedHubBinding: { sessionId: '' } }),
    (error) => error?.code === 'hub/binding-expected-invalid',
  )
  assert.equal(h.gateway.calls.cancel.length, cancels)

  // 约定澄清：fail closed 只针对**显式** expectedHubBinding:null；options 本身为 null/undefined 是 legacy（不启用 guard）。
  const legacyOptions = await h.service.stopTask(task.id, { reason: 'legacy options' }, null)
  assert.ok(['stopped', 'stopping', 'stop_failed'].includes(legacyOptions.outcome))
})

test('verifyStop 仅在传入 guard 时做 no-op 校验：不匹配 fail closed 且不执行宿主核实；HTTP 路径不启用 guard', async (t) => {
  const h = createHarness(t)
  h.gateway.behavior.cancelLeavesRunning = true
  const { task } = await runningAnalysis(h)
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[task.id] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  const stopped = await h.service.stopTask(
    task.id,
    { reason: '用户停止' },
    { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b1' } },
  )
  assert.equal(stopped.outcome, 'stopping')

  const inspects = h.gateway.calls.inspect.length
  const cancels = h.gateway.calls.cancel.length
  await h.store.mutate((state) => {
    state.hubBindings[task.id] = { sessionId: 'hub-B', boundAt: 'b2' }
  })
  await assert.rejects(
    h.service.verifyStop(task.id, {}, { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b1' } }),
    (error) => error?.code === 'hub/binding-changed',
  )
  assert.equal(h.gateway.calls.inspect.length, inspects, 'guard 拒绝前不得调用宿主核实')
  assert.equal(h.gateway.calls.cancel.length, cancels, 'guard 拒绝前不得再次取消')

  // HTTP/面板（第三参 undefined）不启用 guard、也不额外落盘：仍按 legacy 语义核实。
  const legacy = await h.service.verifyStop(task.id, {})
  assert.ok(['stopped', 'stopping', 'stop_failed'].includes(legacy.outcome))
})

test('guard 通过后被接管：requestStop 的取消与停止结果照常落盘（不撤销已接纳命令）', async (t) => {
  const h = createHarness(t)
  const { task } = await runningAnalysis(h)
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[task.id] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  const realCancel = h.gateway.cancelSession.bind(h.gateway)
  h.gateway.cancelSession = async (request) => {
    await h.store.mutate((state) => {
      state.hubBindings[task.id] = { sessionId: 'hub-B', boundAt: 'b2' }
    })
    return realCancel(request)
  }

  const result = await h.service.stopTask(
    task.id,
    { reason: '用户停止' },
    { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b1' } },
  )
  assert.ok(['stopped', 'stopping', 'stop_failed'].includes(result.outcome))
  const state = await h.store.read()
  assert.equal(state.tasks[task.id].status, result.outcome, '停止结果延续事实必须落盘')
  assert.equal(state.hubBindings[task.id].sessionId, 'hub-B', '不覆盖接管方绑定')
})