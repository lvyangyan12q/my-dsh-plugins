/**
 * task-56 回归：同一提问事件重放不得重复挂起 pending question。
 *
 * 事件身份（先核实再修）：
 * - 宿主每次回合结束都带 `requestId`（host-gateway `#emit`），恢复流程也用
 *   `attempt.requestId` 重放同一回合（execution-reconciliation 的 `resumeTurn`）；
 * - 同一回合事实重放 => 同一个 `(attemptId, requestId)`；不同提问回合 => 不同 requestId
 *   （原分析请求 `task-1:analysis:N` ≠ 补充请求 `taskId:followup:messageId`）。
 * 因此按 `(attemptId, requestId)` 去重，不按问题文本合并。缺少 requestId 时无法证明同一
 * 事件，保持原记录行为（已知缺口，见末尾用例与交付报告）。
 *
 * 真实插件服务 + 临时目录 store + fake 宿主网关/时钟/ids（tests/helpers.mjs），离线运行：
 *   node --test tests/question-replay.test.mjs
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { analysisReportText, createFakeGateway, createHarness, reopenService } from './helpers.mjs'

const QUESTION = '配置文件应读取哪个位置？'

/** 重启后网关的只读投递证据：宿主日志确认该 requestId 的回合已完成，最后文本就是提问回合。 */
function createReconcileGateway(finalText = questionText()) {
  const gateway = createFakeGateway()
  gateway.calls.inspectDelivery = []
  gateway.inspectDelivery = async (request) => {
    gateway.calls.inspectDelivery.push({ ...request })
    return {
      sessionAlive: true,
      requestPresent: true,
      userMessageSeen: true,
      turnCompleted: true,
      assistantText: finalText,
      basis: { source: 'fake-session-log' },
    }
  }
  return gateway
}

function questionText(question = QUESTION, options = []) {
  return [
    '需要你确认后我才能继续。',
    '```json',
    JSON.stringify({ kind: 'question', question, options }),
    '```',
  ].join('\n')
}

function turnEndPayload(attempt, finalText = questionText()) {
  return { requestId: attempt.requestId, reason: { kind: 'completed' }, finalText }
}

async function dispatchAnalysis(t) {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析 README 入口' })
  assert.equal(submitted.outcome, 'dispatched')
  const attempt = submitted.task.attempts.find((item) => item.kind === 'analysis')
  assert.ok(attempt)
  assert.equal(attempt.status, 'running')
  return { h, taskId: submitted.task.id, attempt }
}

test('同一提问事件重放：只保留一条 pending question，且 attempt 可继续回答', async (t) => {
  const { h, taskId, attempt } = await dispatchAnalysis(t)

  const first = await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))
  assert.equal(first.outcome, 'question_recorded')
  const before = await h.service.getTask(taskId)
  assert.equal(before.pendingQuestions.length, 1)
  assert.equal(before.questions.length, 1)
  assert.equal(before.questions[0].requestId, attempt.requestId, '问题记录持久化事件身份')

  // 同一回合结束事实重放（重连/恢复/重投）。
  const second = await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))
  const after = await h.service.getTask(taskId)

  // 幂等成功语义：不用 ignored（恢复对账把 ignored 视为“未消费”，会标 failed/needs_attention）。
  assert.equal(second.outcome, 'question_recorded')
  assert.equal(second.duplicate, true)
  assert.equal(after.questions.length, 1, '不得产生第二条问题记录')
  assert.equal(after.pendingQuestions.length, 1, '不得重复挂起待回答')
  assert.equal(after.questions[0].id, before.questions[0].id, '重放应指向同一条问题')
  assert.equal(after.updatedAt, before.updatedAt, '重放不得改写任务状态')
  assert.equal(after.status, 'question_pending')
  assert.equal(
    after.attempts.find((item) => item.id === attempt.id).status,
    'running',
    '重放认领后必须复位 attempt，等待用户回答',
  )
})

test('用户路径回归：提问→重放→attempt 仍 running 且回答可投递', async (t) => {
  // 主审复现路径：hub-service 认领时把 attempt 置 processing；去重命中若跳过复位，
  // 重复问题虽消失，但 addFollowup 会因 attempt-not-accepting(409) 无法回答。
  const { h, taskId, attempt } = await dispatchAnalysis(t)
  const asked = await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))
  assert.equal(asked.outcome, 'question_recorded')

  await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))

  const afterReplay = await h.service.getTask(taskId)
  assert.equal(
    afterReplay.attempts.find((item) => item.id === attempt.id).status,
    'running',
    '重放后 attempt 必须仍可接收回答（不能停留在 processing）',
  )

  const answer = await h.service.addFollowup(taskId, {
    messageId: 'answer-after-replay',
    kind: 'answer',
    questionId: asked.question.id,
    content: '使用项目根目录的 config.json。',
  })
  assert.equal(answer.outcome, 'admitted', '重放后回答必须能正常投递')
  const view = await h.service.getTask(taskId)
  assert.equal(view.pendingQuestions.length, 0)
  assert.equal(view.questions[0].status, 'answered')
  assert.equal(view.questions[0].answerMessageId, 'answer-after-replay')
  assert.equal(view.status, 'analysis_running')
})

test('恢复对账回归：重启后对 question_pending 任务续接提问回合 → resumed 而不是 failed', async (t) => {
  // execution-reconciliation.js:550 把 resumeTurn 的 outcome==='ignored' 视为“回合未被消费”，
  // 会标 attempt=failed + needs_attention。提问事件重放必须返回可消费的幂等结果。
  const { h, taskId, attempt } = await dispatchAnalysis(t)
  const asked = await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))
  assert.equal(asked.outcome, 'question_recorded')

  const gateway = createReconcileGateway()
  gateway.setSessionState(attempt.sessionId, { active: true, running: false, queue: [] })
  const reopened = reopenService(h, { gateway })
  const report = await reopened.reconcileExecution({ source: 'startup' })
  const entry = report.entries.find((item) => item.attemptId === attempt.id)
  assert.ok(entry, JSON.stringify(report).slice(0, 500))

  assert.equal(entry.disposition, 'resumed', `对账不得把重复提问回合判为失败：${JSON.stringify(entry)}`)
  assert.notEqual(entry.code, 'turn-report-not-consumed')

  const view = await reopened.getTask(taskId)
  assert.equal(view.status, 'question_pending')
  assert.equal(view.questions.length, 1, '恢复重放不得新增问题')
  assert.equal(view.questions[0].status, 'pending')
  assert.equal(view.attempts.find((item) => item.id === attempt.id).status, 'running', '对账后仍可回答')

  const answer = await reopened.addFollowup(taskId, {
    messageId: 'answer-after-reconcile',
    kind: 'answer',
    questionId: view.questions[0].id,
    content: '使用项目根目录的 config.json。',
  })
  assert.equal(answer.outcome, 'admitted')
  assert.equal((await reopened.getTask(taskId)).questions[0].status, 'answered')
})

test('不同提问事件即使问题文本相同也分别记录（不按文本合并）', async (t) => {
  const h = createHarness(t)
  const firstTask = await h.service.submit({ workspace: h.workspace, description: '分析 README 入口（A）' })
  const secondTask = await h.service.submit({ workspace: h.workspace, description: '分析 README 入口（B）' })
  const attemptA = firstTask.task.attempts.find((item) => item.kind === 'analysis')
  const attemptB = secondTask.task.attempts.find((item) => item.kind === 'analysis')

  const firstA = await h.service.onSessionTurnEnd(attemptA.sessionId, turnEndPayload(attemptA))
  const firstB = await h.service.onSessionTurnEnd(attemptB.sessionId, turnEndPayload(attemptB))
  assert.equal(firstA.outcome, 'question_recorded')
  assert.equal(firstB.outcome, 'question_recorded')

  const viewA = await h.service.getTask(firstTask.task.id)
  const viewB = await h.service.getTask(secondTask.task.id)
  assert.equal(viewA.pendingQuestions.length, 1)
  assert.equal(viewB.pendingQuestions.length, 1)
  assert.equal(viewA.questions[0].question, viewB.questions[0].question, '两个事件问题文本相同')
  assert.notEqual(viewA.questions[0].id, viewB.questions[0].id)
  assert.notEqual(viewA.questions[0].requestId, viewB.questions[0].requestId, '事件身份不同，不得合并')
})

test('回答后重放原提问事件：不复活待答、不改已回答状态', async (t) => {
  const { h, taskId, attempt } = await dispatchAnalysis(t)

  const asked = await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))
  const questionId = asked.question.id
  const reply = await h.service.addFollowup(taskId, {
    messageId: 'answer-1',
    kind: 'answer',
    questionId,
    content: '使用项目根目录的 config.json。',
  })
  assert.equal(reply.outcome, 'admitted')

  const answered = await h.service.getTask(taskId)
  assert.equal(answered.pendingQuestions.length, 0)
  assert.equal(answered.questions[0].status, 'answered')
  assert.equal(answered.questions[0].answerMessageId, 'answer-1')
  assert.equal(answered.status, 'analysis_running')

  const replay = await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))
  const after = await h.service.getTask(taskId)
  assert.equal(replay.outcome, 'question_recorded')
  assert.equal(replay.duplicate, true)
  assert.equal(after.questions.length, 1, '不得复活或追加问题')
  assert.equal(after.pendingQuestions.length, 0)
  assert.equal(after.questions[0].status, 'answered')
})

test('停止后重放提问事件：不新增问题（停止语义优先）', async (t) => {
  const { h, taskId, attempt } = await dispatchAnalysis(t)
  const asked = await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))
  assert.equal(asked.outcome, 'question_recorded')
  const before = await h.service.getTask(taskId)

  const stopped = await h.service.stopTask(taskId, { reason: '用户要求停止' })
  assert.ok(['stopping', 'stopped'].includes(stopped.task.status), `停止状态：${stopped.task.status}`)

  const replay = await h.service.onSessionTurnEnd(attempt.sessionId, turnEndPayload(attempt))
  assert.equal(replay.outcome, 'ignored')
  assert.equal(replay.reason, 'stopped')
  const after = await h.service.getTask(taskId)
  assert.equal(after.questions.length, before.questions.length, '停止后不得新增问题')
  assert.ok(['stopping', 'stopped'].includes(after.status), '停止状态不被重放改写')
})

test('已知缺口（无事件身份）：缺少 requestId 的重放不按文本合并，仍各记一条', async (t) => {
  // 真实宿主 `#emit` 恒带 requestId；该用例只固定“无可靠身份时不猜测/不按文本合并”的现状，
  // 供交付报告引用；不等于行为正确，未来若以更强的幂等键修复应同步更新本用例。
  const { h, taskId, attempt } = await dispatchAnalysis(t)
  const payload = { reason: { kind: 'completed' }, finalText: questionText() }

  const first = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(first.outcome, 'question_recorded')
  const second = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(second.outcome, 'question_recorded')

  const view = await h.service.getTask(taskId)
  assert.equal(view.pendingQuestions.length, 2, '缺少事件身份时未合并（已报告缺口）')
})
