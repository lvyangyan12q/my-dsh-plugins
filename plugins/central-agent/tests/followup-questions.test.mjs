/**
 * 接缝：执行会话提问 → 中枢呈现待回答问题 → 用户回复绑定原任务与原问题。
 * 提问不结束执行尝试；回复走与补充相同的通道，投递到原执行会话。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analysisReportText, createHarness, createTempDir, promptText, reviewVerdictText } from './helpers.mjs'

function questionText(question, options = []) {
  return [
    '需要你确认后我才能继续。',
    '```json',
    JSON.stringify({ kind: 'question', question, options }),
    '```',
  ].join('\n')
}

async function dispatchedHarness(t) {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })
  return {
    h,
    task: submitted.task,
    analysisSession: submitted.task.analysis.sessionId,
    analysisRequestId: submitted.task.attempts[0].requestId,
  }
}

test('执行会话提问经中枢呈现为待回答问题，尝试保持运行等待回复', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)

  const result = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: questionText('配置文件应读取哪个位置？', ['项目根目录 config.json', '用户目录配置']),
  })

  assert.equal(result.outcome, 'question_recorded')
  assert.equal(result.task.status, 'question_pending')
  assert.equal(result.task.pendingQuestions.length, 1)
  const question = result.task.pendingQuestions[0]
  assert.equal(question.question, '配置文件应读取哪个位置？')
  assert.deepEqual(question.options, ['项目根目录 config.json', '用户目录配置'])
  assert.equal(question.status, 'pending')
  assert.equal(question.attemptId, task.attempts[0].id)
  assert.equal(question.sessionId, analysisSession)

  // 提问回合不结束执行尝试、不产生报告、不派发审查。
  const view = await h.service.getTask(task.id)
  assert.equal(view.attempts[0].status, 'running')
  assert.equal(view.reports.length, 0)
  assert.equal(h.gateway.calls.create.length, 1)
  assert.equal(h.gateway.calls.prompt.length, 1)

  // 侧栏摘要可观察待回答数量。
  const listed = await h.service.listTasks()
  assert.equal(listed[0].pendingQuestionCount, 1)
})

test('用户回复绑定原任务与原问题，经同一补充通道投递到原执行会话', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)
  const asked = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: questionText('配置文件应读取哪个位置？', ['项目根目录 config.json']),
  })
  const questionId = asked.question.id
  const promptsBefore = h.gateway.calls.prompt.length
  const createsBefore = h.gateway.calls.create.length

  const reply = await h.service.addFollowup(task.id, {
    messageId: 'answer-1',
    kind: 'answer',
    questionId,
    content: '使用项目根目录的 config.json。',
  })

  assert.equal(reply.outcome, 'admitted')
  assert.equal(reply.message.messageKind, 'answer')
  assert.equal(reply.message.questionId, questionId)
  assert.equal(h.gateway.calls.create.length, createsBefore, '回复不新建会话')
  assert.equal(h.gateway.calls.prompt.length, promptsBefore + 1)
  const prompt = h.gateway.calls.prompt.at(-1)
  assert.equal(prompt.sessionId, analysisSession, '回复投递到原执行会话')
  assert.equal(prompt.requestId, `${task.id}:followup:answer-1`)
  assert.match(promptText(prompt), /使用项目根目录的 config\.json/)
  assert.match(promptText(prompt), /配置文件应读取哪个位置/, '回复提示词包含原问题')

  // 回复送达后问题标记已回答，任务回到运行状态；不产生新任务。
  const view = await h.service.getTask(task.id)
  assert.equal(view.status, 'analysis_running')
  assert.equal(view.pendingQuestions.length, 0)
  const answered = view.questions[0]
  assert.equal(answered.status, 'answered')
  assert.equal(answered.answerMessageId, 'answer-1')
  assert.match(answered.answerSummary, /config\.json/)
  assert.equal((await h.service.listTasks()).length, 1)
})

test('回答后执行会话继续，最终分析报告正常进入独立审查', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)
  const asked = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: questionText('用哪个配置文件？'),
  })
  await h.service.addFollowup(task.id, {
    messageId: 'answer-2',
    kind: 'answer',
    questionId: asked.question.id,
    content: '用项目根目录的 config.json。',
  })

  const completed = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })

  assert.equal(completed.outcome, 'review_dispatched')
  assert.equal(completed.task.status, 'review_running')
  assert.equal(completed.task.reports.length, 1)
  assert.equal(completed.task.pendingQuestions.length, 0)

  const pending = await h.service.getTask(task.id)
  const reviewAttempt = pending.attempts.find((item) => item.kind === 'review')
  const reviewed = await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })
  assert.equal(reviewed.task.status, 'reviewed')
})

test('回复参数与问题状态校验：未知问题、重复回答、问题不属于该任务', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)
  const asked = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: questionText('用哪个配置文件？'),
  })
  const questionId = asked.question.id

  await assert.rejects(h.service.addFollowup(task.id, { kind: 'answer', content: '回答' }), (error) => {
    assert.equal(error.code, 'question-id-required')
    assert.equal(error.status, 400)
    return true
  })
  await assert.rejects(
    h.service.addFollowup(task.id, { kind: 'answer', questionId: 'missing-question', content: '回答' }),
    (error) => {
      assert.equal(error.code, 'question-not-found')
      assert.equal(error.status, 404)
      return true
    },
  )

  // 首次回答成功；同一问题再答（新 messageId）必须被拒绝。
  await h.service.addFollowup(task.id, { messageId: 'answer-3a', kind: 'answer', questionId, content: '用 config.json' })
  await assert.rejects(
    h.service.addFollowup(task.id, { messageId: 'answer-3b', kind: 'answer', questionId, content: '再回答一次' }),
    (error) => {
      assert.equal(error.code, 'question-not-pending')
      assert.equal(error.status, 409)
      return true
    },
  )

  // 问题属于另一个任务时拒绝，回复不能跨任务。
  const otherWorkspace = createTempDir(t)
  const otherSubmitted = await h.service.submit({ workspace: otherWorkspace, description: '另一个分析' })
  await h.service.onSessionTurnEnd(otherSubmitted.task.analysis.sessionId, {
    requestId: otherSubmitted.task.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: questionText('另一个问题？'),
  })
  const otherQuestionId = (await h.service.getTask(otherSubmitted.task.id)).questions[0].id
  await assert.rejects(
    h.service.addFollowup(task.id, { kind: 'answer', questionId: otherQuestionId, content: '回答' }),
    (error) => {
      assert.equal(error.code, 'question-task-mismatch')
      assert.equal(error.status, 409)
      return true
    },
  )
})

test('提问内容无法解析时退回待处理，不伪造问题或报告', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)

  const result = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: '我需要一些信息，但没有按约定输出 JSON。',
  })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.attention.code, 'report-unstructured')
  assert.equal(result.task.questions.length, 0)
  assert.equal(result.task.status, 'needs_attention')
})

test('任务视图只保存问题与回答摘要，不保存完整转录', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)
  const marker = 'TRANSCRIPT-MARKER-不得进入中枢'
  const asked = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: questionText(`用哪个配置文件？${marker}`),
  })
  assert.match(asked.question.question, new RegExp(marker))

  await h.service.addFollowup(task.id, {
    messageId: 'answer-long',
    kind: 'answer',
    questionId: asked.question.id,
    content: `用 config.json。${'Y'.repeat(1000)}${marker}`,
  })

  const view = await h.service.getTask(task.id)
  assert.ok(!JSON.stringify(view).includes('Y'.repeat(500)), '完整回答正文不回传中枢')
  const { readFile } = await import('node:fs/promises')
  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes('Y'.repeat(500)), '完整回答正文不落盘')
})
