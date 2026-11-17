/**
 * 接缝：迟到/重复报告与已取代消息的证据。只进历史，不覆盖当前任务状态、
 * 不重复派发审查，也不把完整转录写入中枢。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { analysisReportText, createHarness, reviewVerdictText } from './helpers.mjs'

const TRANSCRIPT = '原始完整转录-MARKER-不得进入中枢'

async function reviewedHarness(t) {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })
  const taskId = submitted.task.id
  const analysisAttempt = submitted.task.attempts[0]
  const analysisPayload = {
    requestId: analysisAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  }
  await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, analysisPayload)
  const pending = await h.service.getTask(taskId)
  const reviewAttempt = pending.attempts.find((item) => item.kind === 'review')
  const reviewPayload = {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  }
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, reviewPayload)
  return {
    h,
    taskId,
    analysisSession: submitted.task.analysis.sessionId,
    analysisPayload,
    reviewSession: reviewAttempt.sessionId,
    reviewPayload,
  }
}

test('重复/迟到的分析报告只进历史，不覆盖当前状态、不重复派发审查', async (t) => {
  const { h, taskId, analysisSession, analysisPayload } = await reviewedHarness(t)
  const createsBefore = h.gateway.calls.create.length
  const reportsBefore = (await h.service.getTask(taskId)).reports.length

  const replay = await h.service.onSessionTurnEnd(analysisSession, {
    ...analysisPayload,
    finalText: `${analysisPayload.finalText}\n${TRANSCRIPT}`,
  })

  assert.equal(replay.outcome, 'ignored')
  assert.equal(replay.reason, 'attempt-not-running')
  assert.equal(h.gateway.calls.create.length, createsBefore, '迟到报告不得触发审查/其他会话')
  const view = await h.service.getTask(taskId)
  assert.equal(view.status, 'reviewed', '当前任务状态不被旧报告覆盖')
  assert.equal(view.reports.length, reportsBefore)
  assert.equal(view.review.verdict, 'passed')
  assert.ok(view.history.some((entry) => entry.kind === 'duplicate-or-late-report'))
  assert.ok(!JSON.stringify(view).includes(TRANSCRIPT), '历史不保存完整转录')
})

test('重复的审查结论只进历史，不覆盖验收状态', async (t) => {
  const { h, taskId, reviewSession, reviewPayload } = await reviewedHarness(t)
  await h.service.acceptResult(taskId)
  const reviewedAt = (await h.service.getTask(taskId)).review.reviewedAt

  const replay = await h.service.onSessionTurnEnd(reviewSession, reviewPayload)
  assert.equal(replay.outcome, 'ignored')
  const view = await h.service.getTask(taskId)
  assert.equal(view.status, 'completed')
  assert.equal(view.review.reviewedAt, reviewedAt)
  assert.ok(view.history.some((entry) => entry.kind === 'duplicate-or-late-report'))
})

test('requestId 不匹配的回合结束只进历史，不结束当前尝试', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口' })

  const result = await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, {
    requestId: 'unexpected-request-id',
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })

  assert.equal(result.outcome, 'ignored')
  assert.equal(result.reason, 'request-mismatch')
  const view = await h.service.getTask(submitted.task.id)
  assert.equal(view.status, 'analysis_running')
  assert.equal(view.attempts[0].status, 'running')
  assert.equal(view.reports.length, 0)
  assert.ok(view.history.some((entry) => entry.kind === 'request-mismatch-report'))
})

test('未知会话的回合结束写入全局历史，不创建任务事实', async (t) => {
  const h = createHarness(t)

  const result = await h.service.onSessionTurnEnd('unknown-session', {
    requestId: 'whatever',
    reason: { kind: 'completed' },
    finalText: '```json\n{"kind":"analysis","summary":"迟到结果"}\n```',
  })

  assert.equal(result.outcome, 'ignored')
  assert.equal(result.reason, 'unknown-session')
  const state = await h.store.read()
  assert.ok(Array.isArray(state.history))
  assert.ok(state.history.some((entry) => entry.kind === 'unknown-session-report' && entry.sessionId === 'unknown-session'))
  assert.equal(Object.keys(state.tasks).length, 0)
  assert.equal(Object.keys(state.reports).length, 0)
})

test('已取代消息的可见证据只进历史，不覆盖消息状态', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口' })
  const taskId = submitted.task.id
  await h.service.addFollowup(taskId, { messageId: 'followup-superseded', content: '补充：检查配置。' })

  // 模拟后续停止票将消息标记为已取代（本票不实现停止，只验证证据不被覆盖）。
  await h.store.mutate((state) => {
    const record = state.messages['followup-superseded']
    record.status = 'superseded'
    record.transitions.push({ from: 'admitted', to: 'superseded', at: record.admittedAt, by: 'hub', evidence: null })
  })

  const result = await h.service.onSessionEvent(submitted.task.analysis.sessionId, {
    type: 'user/message',
    data: { source: { rpcId: `${taskId}:followup:followup-superseded` }, turn: 2 },
  })

  assert.equal(result.outcome, 'ignored')
  assert.equal(result.reason, 'superseded')
  const view = await h.service.getTask(taskId)
  assert.equal(view.followups[0].status, 'superseded')
  assert.equal(view.followups[0].seenAt, null)
  assert.ok(view.history.some((entry) => entry.kind === 'superseded-message-evidence'))
})

test('历史/视图只保存摘要与元数据：迟到报告正文不落盘', async (t) => {
  const { h, taskId, analysisSession, analysisPayload } = await reviewedHarness(t)
  await h.service.onSessionTurnEnd(analysisSession, {
    ...analysisPayload,
    finalText: `${analysisPayload.finalText}\n${TRANSCRIPT}${'Z'.repeat(2000)}`,
  })

  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes(TRANSCRIPT), '迟到报告正文不得进入中枢存储')
  assert.ok(!stored.includes('Z'.repeat(500)))
  const view = await h.service.getTask(taskId)
  const entry = view.history.find((item) => item.kind === 'duplicate-or-late-report')
  assert.ok(entry)
  assert.match(entry.summary, /入口位于 src\/index\.js/, '历史保留可解析摘要')
  assert.ok(entry.summary.length <= 500)
})
