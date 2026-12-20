/**
 * task-58：用户回答/补充后的完成回合，服务端只消费网关 turn-scoped 证据。
 *
 * 归属契约（task-60 网关负责生成，服务端只读）：
 *   payload.followupTurnEvidence = { requestId, turn, finalText }
 * - 只解析该字段里的 finalText（即使与 payload.finalText 不同）；payload.finalText 是会话
 *   全局 lastAssistantText，不参与报告/提问/ack 解析。
 * - 仅有证据仍不够：必须 reason.kind==='completed'、单工作区 analysis 主尝试、
 *   evidence.requestId 与本次补充消息 requestId 一致（且与 payload.requestId 不冲突）、
 *   evidence.turn 与消息已记录的 seen turn 不冲突；否则 fail closed（不消费任何业务产物）。
 * - 不依据模型回执（followup-ack）绑定归属；ack 也只从证据文本中按消息状态机推进。
 *
 * 运行：node --test tests/analysis-followup-result.test.mjs
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { analysisReportText, createHarness } from './helpers.mjs'

const QUESTION_TEXT = ['```json', '{"kind":"question","question":"是否包含 docs/？"}', '```'].join('\n')

function ackText(messageId) {
  return ['```json', JSON.stringify({ kind: 'followup-ack', handled: [messageId] }), '```'].join('\n')
}

function completionText(messageId) {
  return [analysisReportText(), ackText(messageId)].join('\n')
}

function turnEnd(attempt, requestId, finalText, reasonKind = 'completed', evidence = null) {
  const payload = { requestId, reason: { kind: reasonKind }, finalText }
  if (evidence !== null) payload.followupTurnEvidence = evidence
  return payload
}

function evidenceOf(message, turn, finalText) {
  return { requestId: message.requestId, turn, finalText }
}

async function dispatchAnalysis(t) {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析 README 入口' })
  assert.equal(submitted.outcome, 'dispatched')
  const attempt = submitted.task.attempts.find((item) => item.kind === 'analysis')
  assert.ok(attempt && attempt.status === 'running')
  return { h, taskId: submitted.task.id, attempt }
}

async function withSupplement(t, messageId = 'supp-1') {
  const { h, taskId, attempt } = await dispatchAnalysis(t)
  const result = await h.service.addFollowup(taskId, { messageId, kind: 'supplement', content: '补充：只分析 README。' })
  assert.equal(result.outcome, 'admitted')
  return { h, taskId, attempt, message: result.message, messageId }
}

async function withAnswer(t, messageId = 'answer-1') {
  const { h, taskId, attempt } = await dispatchAnalysis(t)
  const asked = await h.service.onSessionTurnEnd(attempt.sessionId, turnEnd(attempt, attempt.requestId, QUESTION_TEXT))
  assert.equal(asked.outcome, 'question_recorded')
  const result = await h.service.addFollowup(taskId, {
    messageId,
    kind: 'answer',
    questionId: asked.question.id,
    content: '包含 docs/。',
  })
  assert.equal(result.outcome, 'admitted')
  return { h, taskId, attempt, message: result.message, messageId, questionId: asked.question.id }
}

// 迟到回合：报告已完成后，同一 attempt 上另一条已 seen 消息的 scoped 证据不得再推进状态。
async function reportedWithLateSeenMessage(t) {
  const { h, taskId, attempt, message: answerMessage } = await withAnswer(t)
  const second = await h.service.addFollowup(taskId, { messageId: 'supp-2', kind: 'supplement', content: '补充：再看入口。' })
  assert.equal(second.outcome, 'admitted')
  await h.service.onSessionEvent(attempt.sessionId, {
    type: 'user/message',
    data: { message: { role: 'user', content: [] }, source: { rpcId: second.message.requestId }, turn: 2 },
  })
  const done = await h.service.onSessionTurnEnd(
    attempt.sessionId,
    turnEnd(attempt, answerMessage.requestId, '', 'completed', evidenceOf(answerMessage, 1, analysisReportText())),
  )
  assert.equal(done.outcome, 'review_dispatched')
  assert.equal((await h.service.getTask(taskId)).status, 'review_running')
  assert.equal((await h.service.getTask(taskId)).followups.find((item) => item.id === 'supp-2').status, 'seen')
  return { h, taskId, attempt, answerMessage, second: second.message }
}

test('迟到 ack：报告完成后，另一条已 seen 消息的 scoped pure-ack 不得推进 processed', async (t) => {
  const { h, taskId, attempt, second } = await reportedWithLateSeenMessage(t)
  const late = await h.service.onSessionTurnEnd(
    attempt.sessionId,
    turnEnd(attempt, second.requestId, '', 'completed', evidenceOf(second, 2, ackText('supp-2'))),
  )
  assert.equal(late.outcome, 'followup-turn-observed')
  const after = await h.service.getTask(taskId)
  const lateMessage = after.followups.find((item) => item.id === 'supp-2')
  assert.equal(lateMessage.status, 'seen', 'attempt 已 reported 后迟到 ack 不得推进 processed')
  assert.equal(lateMessage.processedAt, null)
  assert.equal(after.status, 'review_running')
  assert.equal(after.reports.length, 1)
})

test('迟到完成证据：报告完成后不得再登记第二份报告/审查，也不推进迟到消息 ack', async (t) => {
  const { h, taskId, attempt, second } = await reportedWithLateSeenMessage(t)
  const late = await h.service.onSessionTurnEnd(
    attempt.sessionId,
    turnEnd(attempt, second.requestId, '', 'completed', evidenceOf(second, 2, completionText('supp-2'))),
  )
  assert.equal(late.outcome, 'ignored')
  const after = await h.service.getTask(taskId)
  assert.equal(after.reports.length, 1, '迟到完成证据不得产生第二份报告')
  assert.equal(after.attempts.filter((item) => item.kind === 'review').length, 1, '不得重复派发审查')
  assert.equal(after.followups.find((item) => item.id === 'supp-2').status, 'seen')
  assert.equal(after.status, 'review_running')
})

test('对照：正常分析回合 + 合法报告 → 登记并派发独立审查', async (t) => {
  const { h, taskId, attempt } = await dispatchAnalysis(t)
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, turnEnd(attempt, attempt.requestId, analysisReportText()))
  assert.equal(result.outcome, 'review_dispatched')
  const view = await h.service.getTask(taskId)
  assert.equal(view.status, 'review_running')
  assert.equal(view.reports.length, 1)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 1)
})

test('有效 turn-scoped 证据：answer 回合报告被交付（只认证据文本，不认 payload.finalText）', async (t) => {
  const { h, taskId, attempt, message } = await withAnswer(t)
  // payload.finalText 故意放另一段（旧提问）；真正要处理的是证据里的报告。
  const payload = turnEnd(attempt, message.requestId, QUESTION_TEXT, 'completed', evidenceOf(message, 1, analysisReportText()))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(result.outcome, 'review_dispatched')
  const view = await h.service.getTask(taskId)
  assert.equal(view.status, 'review_running')
  assert.equal(view.reports.length, 1)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 1)
  assert.equal(view.questions.length, 1, '未被 payload.finalText 的旧提问污染')
  assert.equal(view.questions[0].status, 'answered')
})

test('有效证据 + 本消息 ack：报告交付且 ack 推进 processed（不靠 ack 绑定归属）', async (t) => {
  const { h, taskId, attempt, message } = await withSupplement(t)
  const payload = turnEnd(attempt, message.requestId, '', 'completed', evidenceOf(message, 1, completionText(message.id)))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(result.outcome, 'review_dispatched')
  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 1)
  assert.equal(view.followups[0].status, 'processed')
  assert.equal(
    view.followups[0].transitions.filter((entry) => entry.to === 'processed').length,
    1,
    'ack 只能记录一次 processed（不得被 claim 与 #completeAnalysis 重复推进）',
  )
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 1)
})

test('有效证据不含 ack、payload.finalText 含 ack：只交付证据报告，不消费 payload 里的 ack', async (t) => {
  const { h, taskId, attempt, message } = await withSupplement(t)
  const payload = turnEnd(attempt, message.requestId, ackText(message.id), 'completed', evidenceOf(message, 1, analysisReportText()))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(result.outcome, 'review_dispatched')
  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 1)
  assert.equal(view.followups[0].status, 'seen', 'payload.finalText 里的 ack 不得当作证据文本消费')
})

test('有效证据里的提问：登记待答问题并保持尝试运行', async (t) => {
  const { h, taskId, attempt, message } = await withSupplement(t)
  const questionText = ['```json', '{"kind":"question","question":"还需要确认测试范围？"}', '```'].join('\n')
  const payload = turnEnd(attempt, message.requestId, '', 'completed', evidenceOf(message, 1, questionText))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(result.outcome, 'question_recorded')
  const view = await h.service.getTask(taskId)
  assert.equal(view.status, 'question_pending')
  assert.equal(view.pendingQuestions.length, 1)
  assert.equal(view.pendingQuestions[0].question, '还需要确认测试范围？')
  assert.equal(view.pendingQuestions[0].requestId, message.requestId)
  assert.equal(view.attempts.find((item) => item.id === attempt.id).status, 'running')
})

test('有效证据但仅 ack：推进 processed，不误报完成/失败', async (t) => {
  const { h, taskId, attempt, message } = await withSupplement(t)
  const payload = turnEnd(attempt, message.requestId, '', 'completed', evidenceOf(message, 1, ackText(message.id)))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(result.outcome, 'followup-turn-observed')
  const view = await h.service.getTask(taskId)
  assert.equal(view.followups[0].status, 'processed')
  assert.equal(view.reports.length, 0)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 0)
  assert.equal(view.status, 'analysis_running')
})

test('缺 followupTurnEvidence：payload.finalText 中的报告/ack 一律不消费（fail closed）', async (t) => {
  const { h, taskId, attempt, message } = await withAnswer(t)
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, turnEnd(attempt, message.requestId, completionText(message.id)))
  assert.equal(result.outcome, 'followup-turn-observed')
  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 0)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 0)
  assert.equal(view.followups[0].status, 'seen', '无证据时连 ack 都不推进')
  assert.equal(view.status, 'analysis_running')
})

test('证据存在但 reason 非 completed：不消费任何业务产物（含 ack）', async (t) => {
  const { h, taskId, attempt, message } = await withSupplement(t)
  const payload = turnEnd(attempt, message.requestId, '', 'interrupted', evidenceOf(message, 1, completionText(message.id)))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(result.outcome, 'followup-turn-observed')
  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 0)
  assert.equal(view.followups[0].status, 'seen')
  assert.equal(view.status, 'analysis_running')
})

test('证据 turn 与已记录 seen turn 冲突：不消费；turn 一致才消费', async (t) => {
  const { h, taskId, attempt, message } = await withSupplement(t)
  // 宿主先记录 user/message，turn=2 的 seen 证据。
  await h.service.onSessionEvent(attempt.sessionId, {
    type: 'user/message',
    data: { message: { role: 'user', content: [] }, source: { rpcId: message.requestId }, turn: 2 },
  })
  assert.equal((await h.service.getTask(taskId)).followups[0].status, 'seen')

  const conflicting = turnEnd(attempt, message.requestId, '', 'completed', evidenceOf(message, 1, analysisReportText()))
  assert.equal((await h.service.onSessionTurnEnd(attempt.sessionId, conflicting)).outcome, 'followup-turn-observed')
  assert.equal((await h.service.getTask(taskId)).reports.length, 0, 'turn 冲突不得消费报告')

  const matching = turnEnd(attempt, message.requestId, '', 'completed', evidenceOf(message, 2, analysisReportText()))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, matching)
  assert.equal(result.outcome, 'review_dispatched')
  assert.equal((await h.service.getTask(taskId)).reports.length, 1)
})

test('证据 requestId 与消息/payload 不一致：不消费', async (t) => {
  const { h, taskId, attempt, message } = await withSupplement(t)
  const wrongRequestId = turnEnd(attempt, message.requestId, '', 'completed', {
    requestId: 'other:followup:foreign',
    turn: 1,
    finalText: analysisReportText(),
  })
  assert.equal((await h.service.onSessionTurnEnd(attempt.sessionId, wrongRequestId)).outcome, 'followup-turn-observed')

  const payloadMismatch = turnEnd(attempt, `${taskId}:followup:another`, '', 'completed', evidenceOf(message, 1, analysisReportText()))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payloadMismatch)
  assert.equal(result.outcome, 'ignored')
  assert.equal(result.reason, 'request-mismatch')

  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 0)
  assert.equal(view.followups[0].status, 'seen')
})

test('未知/跨任务的 requestId：不获得处理权', async (t) => {
  const { h, taskId, attempt } = await dispatchAnalysis(t)
  const payload = turnEnd(attempt, 'other-task:followup:foreign', 'unused', 'completed', {
    requestId: 'other-task:followup:foreign',
    turn: 1,
    finalText: analysisReportText(),
  })
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(result.outcome, 'ignored')
  assert.equal(result.reason, 'request-mismatch')
  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 0)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 0)
})

test('跨会话的 requestId：不获得处理权（消息属于另一 attempt/session）', async (t) => {
  const h = createHarness(t)
  const a = await h.service.submit({ workspace: h.workspace, description: '分析 README 入口（A）' })
  const b = await h.service.submit({ workspace: h.workspace, description: '分析 README 入口（B）' })
  const attemptA = a.task.attempts.find((item) => item.kind === 'analysis')
  const attemptB = b.task.attempts.find((item) => item.kind === 'analysis')
  const asked = await h.service.onSessionTurnEnd(attemptA.sessionId, turnEnd(attemptA, attemptA.requestId, QUESTION_TEXT))
  const answerA = await h.service.addFollowup(a.task.id, {
    messageId: 'answer-a',
    kind: 'answer',
    questionId: asked.question.id,
    content: '包含 docs/。',
  })
  const result = await h.service.onSessionTurnEnd(
    attemptB.sessionId,
    turnEnd(attemptB, answerA.message.requestId, '', 'completed', evidenceOf(answerA.message, 1, analysisReportText())),
  )
  assert.equal(result.outcome, 'ignored')
  assert.equal(result.reason, 'request-mismatch')
  const viewA = await h.service.getTask(a.task.id)
  const viewB = await h.service.getTask(b.task.id)
  assert.equal(viewA.reports.length, 0)
  assert.equal(viewB.reports.length, 0)
  assert.equal(viewA.status, 'analysis_running')
  assert.equal(viewB.status, 'analysis_running')
})

test('停止后到达的 answer 完成回合：停止优先，不消费证据', async (t) => {
  const { h, taskId, attempt, message } = await withAnswer(t)
  const stopped = await h.service.stopTask(taskId, { reason: '用户要求停止' })
  assert.ok(['stopping', 'stopped'].includes(stopped.task.status))
  const payload = turnEnd(attempt, message.requestId, '', 'completed', evidenceOf(message, 1, analysisReportText()))
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(result.outcome, 'ignored')
  assert.equal(result.reason, 'stopped')
  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 0)
  assert.ok(['stopping', 'stopped'].includes(view.status))
})

test('同一 answer 完成证据重放：只交付一次，不重复派发审查', async (t) => {
  const { h, taskId, attempt, message } = await withAnswer(t)
  const payload = turnEnd(attempt, message.requestId, '', 'completed', evidenceOf(message, 1, analysisReportText()))
  const first = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(first.outcome, 'review_dispatched')
  const second = await h.service.onSessionTurnEnd(attempt.sessionId, payload)
  assert.equal(second.outcome, 'ignored')
  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 1)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 1)
})

test('并发在途：分析回合报告已交付后，补充回合无证据时旧报告不会被再次消费', async (t) => {
  const { h, taskId, attempt, message } = await withSupplement(t)
  const report = analysisReportText()
  const analysisEnd = await h.service.onSessionTurnEnd(attempt.sessionId, turnEnd(attempt, attempt.requestId, report))
  assert.equal(analysisEnd.outcome, 'review_dispatched')
  const followupEnd = await h.service.onSessionTurnEnd(attempt.sessionId, turnEnd(attempt, message.requestId, report))
  assert.equal(followupEnd.outcome, 'followup-turn-observed')
  const view = await h.service.getTask(taskId)
  assert.equal(view.reports.length, 1)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 1)
})
