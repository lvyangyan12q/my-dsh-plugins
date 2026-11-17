/**
 * 接缝：中枢接收执行/审查会话的结束事实（onSessionTurnEnd），
 * 观察报告摘要、证据引用、独立审查派发与审查结论，以及“转录不进入中枢”。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { analysisReportText, createHarness, promptText, reviewVerdictText } from './helpers.mjs'

const TRANSCRIPT_MARKER = '完整命令日志-MARKER-不得进入中枢'

async function dispatchedHarness(t) {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })
  assert.equal(submitted.outcome, 'dispatched')
  return { h, task: submitted.task, requestId: submitted.task.attempts[0].requestId }
}

test('分析报告记录摘要与证据引用，并派发独立只读审查会话', async (t) => {
  const { h, task, requestId } = await dispatchedHarness(t)
  const analysisSession = task.analysis.sessionId

  const result = await h.service.onSessionTurnEnd(analysisSession, {
    requestId,
    reason: { kind: 'completed' },
    finalText: `${analysisReportText()}\n${TRANSCRIPT_MARKER}\n普通执行日志不应进入中枢`,
  })

  assert.equal(result.outcome, 'review_dispatched')
  assert.equal(result.task.status, 'review_running')
  assert.equal(result.task.reports.length, 1)
  const report = result.task.reports[0]
  assert.match(report.summary, /入口位于 src\/index\.js/)
  assert.deepEqual(report.findings, ['入口只导出 setup 与 start。', '配置读取没有校验版本。'])
  assert.deepEqual(report.evidence, [
    { path: 'src/index.js', lineStart: 1, lineEnd: 20, quote: 'export function setup(ctx)' },
  ])

  // 独立审查：第二个会话、只读、同一工作区、不同请求身份。
  assert.equal(h.gateway.calls.create.length, 2)
  const reviewCreate = h.gateway.calls.create[1]
  assert.notEqual(reviewCreate.sessionId, analysisSession)
  assert.equal(reviewCreate.sandboxMode, 'read-only')
  assert.equal(reviewCreate.cwd, h.workspace)

  assert.equal(h.gateway.calls.prompt.length, 2)
  const reviewPrompt = h.gateway.calls.prompt[1]
  assert.notEqual(reviewPrompt.sessionId, analysisSession)
  assert.match(promptText(reviewPrompt), /src\/index\.js/, '审查提示词必须带证据引用')
  assert.match(promptText(reviewPrompt), /只读/)
  assert.doesNotMatch(promptText(reviewPrompt), new RegExp(TRANSCRIPT_MARKER), '审查只拿摘要与引用，不拿转录')

  // 完整转录不落盘、也不在任务视图中回传。
  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes(TRANSCRIPT_MARKER), '完整转录不得写入中枢存储')
  assert.ok(!stored.includes('普通执行日志不应进入中枢'))
  assert.ok(!JSON.stringify(result.task).includes(TRANSCRIPT_MARKER))
})

test('审查调度通过注入端口触发（默认实现才派发真实审查会话）', async (t) => {
  const scheduled = []
  const h = createHarness(t, {
    reviewScheduler: async (request) => {
      scheduled.push(request)
      return { outcome: 'review_scheduled', task: null }
    },
  })
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  const requestId = submitted.task.attempts[0].requestId

  const result = await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, {
    requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })

  assert.equal(result.outcome, 'review_scheduled')
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].taskId, submitted.task.id)
  assert.equal(scheduled[0].analysisAttemptId, submitted.task.attempts[0].id)
  assert.ok(scheduled[0].reportId)
  // 注入调度器后，服务不自行创建审查会话。
  assert.equal(h.gateway.calls.create.length, 1)
  assert.equal((await h.service.getTask(submitted.task.id)).status, 'review_pending')
})

test('审查通过后用户接受任务即完成；审查阻断时任务不可验收', async (t) => {
  const { h, task, requestId } = await dispatchedHarness(t)
  await h.service.onSessionTurnEnd(task.analysis.sessionId, {
    requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  const pending = await h.service.getTask(task.id)
  const reviewAttempt = pending.attempts.find((attempt) => attempt.kind === 'review')
  const reviewSession = reviewAttempt.sessionId
  assert.notEqual(reviewSession, task.analysis.sessionId, '审查必须是独立会话')

  const reviewed = await h.service.onSessionTurnEnd(reviewSession, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })
  assert.equal(reviewed.outcome, 'review_recorded')
  assert.equal(reviewed.task.status, 'reviewed')
  assert.equal(reviewed.task.review.verdict, 'passed')
  assert.equal(reviewed.task.review.sessionId, reviewSession)

  // 纯分析任务：审查通过 → 用户接受 → completed（无 worktree、无集成）。
  const accepted = await h.service.acceptResult(task.id, { by: 'user-test', note: '结论可用' })
  assert.equal(accepted.status, 'completed')
  assert.equal(accepted.decision.kind, 'accepted')
  assert.equal(accepted.decision.by, 'user-test')
  assert.equal((await h.service.listTasks())[0].status, 'completed')
})

test('审查 blocked 时记录阻断项，任务不可验收', async (t) => {
  const { h, task, requestId } = await dispatchedHarness(t)
  await h.service.onSessionTurnEnd(task.analysis.sessionId, {
    requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  const pending = await h.service.getTask(task.id)
  const reviewAttempt = pending.attempts.find((attempt) => attempt.kind === 'review')

  const reviewed = await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({
      verdict: 'blocked',
      summary: '证据不足以支撑结论。',
      blocking: [{ issue: '引用的文件路径在工作区中不存在', evidence: ['src/index.js'] }],
    }),
  })

  assert.equal(reviewed.outcome, 'review_recorded')
  assert.equal(reviewed.task.status, 'review_blocked')
  assert.equal(reviewed.task.review.verdict, 'blocked')
  assert.deepEqual(reviewed.task.review.blocking, [
    { issue: '引用的文件路径在工作区中不存在', evidence: ['src/index.js'] },
  ])

  await assert.rejects(h.service.acceptResult(task.id), (error) => {
    assert.equal(error.code, 'task-not-reviewable')
    assert.equal(error.status, 409)
    return true
  })
})

test('只读尝试的报告若声称产生写入，判为边界违例且不派发审查', async (t) => {
  const { h, task, requestId } = await dispatchedHarness(t)

  const result = await h.service.onSessionTurnEnd(task.analysis.sessionId, {
    requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText({ changedFiles: ['src/created-by-analysis.js'], writes: true }),
  })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'read-only-violation')
  assert.equal(result.task.reports.length, 0, '违例报告不进入正式报告表')
  assert.equal(result.task.attempts[0].status, 'read_only_violation')
  assert.equal(h.gateway.calls.create.length, 1, '不得为违例尝试派发审查会话')
})

test('无法解析的报告只留事实标记，不保存正文转录', async (t) => {
  const { h, task, requestId } = await dispatchedHarness(t)
  const raw = `这是普通日志 ${TRANSCRIPT_MARKER}，没有 JSON 结论`

  const result = await h.service.onSessionTurnEnd(task.analysis.sessionId, {
    requestId,
    reason: { kind: 'completed' },
    finalText: raw,
  })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'report-unstructured')
  assert.equal(result.task.reports.length, 0)
  assert.equal(h.gateway.calls.create.length, 1)
  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes(TRANSCRIPT_MARKER), '无法解析的正文也不得落盘')
})

test('重复/迟到的回合结束回报不改变状态、不重复派发审查', async (t) => {
  const { h, task, requestId } = await dispatchedHarness(t)
  const payload = { requestId, reason: { kind: 'completed' }, finalText: analysisReportText() }
  const first = await h.service.onSessionTurnEnd(task.analysis.sessionId, payload)
  assert.equal(first.outcome, 'review_dispatched')
  const createsAfterFirst = h.gateway.calls.create.length

  const duplicate = await h.service.onSessionTurnEnd(task.analysis.sessionId, payload)

  assert.equal(duplicate.outcome, 'ignored')
  assert.equal(duplicate.reason, 'attempt-not-running')
  assert.equal(h.gateway.calls.create.length, createsAfterFirst)
  assert.equal((await h.service.getTask(task.id)).reports.length, 1)
})

test('并发重复的回合结束事实只处理一次，不重复派发审查', async (t) => {
  const { h, task, requestId } = await dispatchedHarness(t)
  const payload = { requestId, reason: { kind: 'completed' }, finalText: analysisReportText() }

  const outcomes = await Promise.all([
    h.service.onSessionTurnEnd(task.analysis.sessionId, payload),
    h.service.onSessionTurnEnd(task.analysis.sessionId, payload),
  ])

  assert.deepEqual(outcomes.map((item) => item.outcome).sort(), ['ignored', 'review_dispatched'])
  assert.equal(h.gateway.calls.create.length, 2, '只创建分析会话与一个审查会话')
  assert.equal((await h.service.getTask(task.id)).reports.length, 1)
})

test('审查结论无法解析时进入待处理，不伪造通过', async (t) => {
  const { h, task, requestId } = await dispatchedHarness(t)
  await h.service.onSessionTurnEnd(task.analysis.sessionId, {
    requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  const pending = await h.service.getTask(task.id)
  const reviewAttempt = pending.attempts.find((attempt) => attempt.kind === 'review')

  const result = await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: '审查做完了，但没有给出结构化结论',
  })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'review-unstructured')
  assert.equal(result.task.review, null)
})
