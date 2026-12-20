/**
 * 接缝：中枢应用边界 addFollowup —— 用户对已有任务补充要求/纠正。
 * 观察：补充是否到达原任务绑定的执行会话（而不是新任务/其他工作区）、
 * 消息状态分级（saved → admitted → seen → processed）、去重与显式错误。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { analysisReportText, createFakeGateway, createHarness, promptText, reviewVerdictText } from './helpers.mjs'

const followupRequestId = (taskId, messageId) => `${taskId}:followup:${messageId}`

async function dispatchedHarness(t) {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })
  assert.equal(submitted.outcome, 'dispatched')
  return {
    h,
    task: submitted.task,
    analysisSession: submitted.task.analysis.sessionId,
    analysisRequestId: submitted.task.attempts[0].requestId,
  }
}

function userMessageEvent(requestId, turn = 1) {
  return { type: 'user/message', data: { message: { role: 'user', content: [] }, source: { rpcId: requestId }, turn } }
}

test('补充要求投递到原任务绑定的执行会话，不新建任务、不新建会话、不换工作区', async (t) => {
  const { h, task, analysisSession } = await dispatchedHarness(t)
  const createsBefore = h.gateway.calls.create.length
  const promptsBefore = h.gateway.calls.prompt.length
  const tasksBefore = (await h.service.listTasks()).length

  const result = await h.service.addFollowup(task.id, {
    messageId: 'followup-1',
    content: '补充约束：请重点核对配置文件版本校验。',
  })

  assert.equal(result.outcome, 'admitted')
  assert.equal(result.message.status, 'admitted')
  assert.equal(result.task.id, task.id, '补充绑定原任务')
  assert.equal((await h.service.listTasks()).length, tasksBefore, '不产生新任务')
  assert.equal(h.gateway.calls.create.length, createsBefore, '不创建新会话/其他工作区会话')

  assert.equal(h.gateway.calls.prompt.length, promptsBefore + 1)
  const prompt = h.gateway.calls.prompt.at(-1)
  assert.equal(prompt.sessionId, analysisSession, '投递到原任务绑定的执行会话')
  assert.equal(prompt.requestId, followupRequestId(task.id, 'followup-1'), '稳定的投递身份')
  assert.equal(prompt.mode, 'queue')
  assert.match(promptText(prompt), /补充约束：请重点核对配置文件版本校验/)
  assert.match(promptText(prompt), /followup-1/, '执行会话需要 messageId 才能回执')

  // 任务视图可观察消息状态与摘要；完整内容不落盘。
  const view = await h.service.getTask(task.id)
  assert.equal(view.status, 'analysis_running')
  assert.equal(view.followups.length, 1)
  const stored = view.followups[0]
  assert.equal(stored.id, 'followup-1')
  assert.equal(stored.status, 'admitted')
  assert.equal(stored.messageKind, 'supplement')
  assert.equal(stored.attemptId, task.attempts[0].id)
  assert.equal(stored.sessionId, analysisSession)
  assert.match(stored.summary, /补充约束/)
  assert.equal(stored.admittedAt !== null, true)
  assert.equal(stored.seenAt, null, '宿主只返回接纳时不得显示为已见/已处理')
  assert.equal(stored.processedAt, null)
})

test('消息状态按证据分级推进：admitted → seen → processed', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)
  const messageId = 'followup-states'
  const requestId = followupRequestId(task.id, messageId)
  await h.service.addFollowup(task.id, { messageId, content: '补充：检查依赖版本。' })

  // 只有宿主接纳：停在 admitted。
  let message = (await h.service.getTask(task.id)).followups[0]
  assert.equal(message.status, 'admitted')

  // 宿主事件证明模型可见（user/message 带本请求 rpcId）：推进到 seen。
  const seen = await h.service.onSessionEvent(analysisSession, userMessageEvent(requestId))
  assert.equal(seen.outcome, 'seen')
  message = (await h.service.getTask(task.id)).followups[0]
  assert.equal(message.status, 'seen')
  assert.equal(message.seenAt !== null, true)
  assert.equal(message.processedAt, null)

  // 重复的可见事件不重复推进。
  const duplicate = await h.service.onSessionEvent(analysisSession, userMessageEvent(requestId))
  assert.equal(duplicate.outcome, 'ignored')
  assert.equal((await h.service.getTask(task.id)).followups[0].status, 'seen')

  // 执行会话在回合输出中回执已处理该消息：推进到 processed。
  const finalText = [
    '已按补充要求完成分析。',
    '```json',
    JSON.stringify({ kind: 'followup-ack', handled: [messageId] }),
    '```',
    analysisReportText(),
  ].join('\n')
  const turnEnd = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText,
  })
  assert.equal(turnEnd.outcome, 'review_dispatched')
  message = (await h.service.getTask(task.id)).followups[0]
  assert.equal(message.status, 'processed')
  assert.equal(message.processedAt !== null, true)
  assert.deepEqual(
    message.transitions.map((entry) => entry.to),
    ['saved', 'admitted', 'seen', 'processed'],
  )
})

test('没有 seen 证据时回执不推进状态，只进历史（不以回执代替证据链）', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)
  const messageId = 'followup-no-seen'
  await h.service.addFollowup(task.id, { messageId, content: '补充：检查依赖版本。' })

  const finalText = [
    '```json',
    JSON.stringify({ kind: 'followup-ack', handled: [messageId] }),
    '```',
    analysisReportText(),
  ].join('\n')
  await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText,
  })

  const view = await h.service.getTask(task.id)
  assert.equal(view.followups[0].status, 'admitted', '缺少模型可见证据时不得跳过 seen')
  assert.equal(view.followups[0].processedAt, null)
  assert.ok(view.history.some((entry) => entry.kind === 'ack-without-seen'))
})

test('回执回合没有分析报告时保持尝试运行，后续回合仍可完成分析', async (t) => {
  const { h, task, analysisSession, analysisRequestId } = await dispatchedHarness(t)
  const messageId = 'followup-midturn'
  const requestId = followupRequestId(task.id, messageId)
  await h.service.addFollowup(task.id, { messageId, content: '补充：先核对入口导出。' })
  await h.service.onSessionEvent(analysisSession, userMessageEvent(requestId))

  const intermediate = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: ['已收到补充要求。', '```json', JSON.stringify({ kind: 'followup-ack', handled: [messageId] }), '```'].join(
      '\n',
    ),
  })

  assert.equal(intermediate.outcome, 'followup_processed')
  const mid = await h.service.getTask(task.id)
  assert.equal(mid.status, 'analysis_running')
  assert.equal(mid.attempts[0].status, 'running', '回执回合不结束尝试')
  assert.equal(mid.followups[0].status, 'processed')

  // 后续回合给出正式分析报告 → 正常进入审查。
  const completed = await h.service.onSessionTurnEnd(analysisSession, {
    requestId: analysisRequestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  assert.equal(completed.outcome, 'review_dispatched')
  assert.equal(completed.task.reports.length, 1)
})

test('同一 messageId 重复提交不产生第二条业务命令；内容冲突显式拒绝', async (t) => {
  const { h, task } = await dispatchedHarness(t)
  const payload = { messageId: 'followup-dup', content: '补充：检查配置读取。' }
  const first = await h.service.addFollowup(task.id, payload)
  const promptsAfterFirst = h.gateway.calls.prompt.length
  const messagesAfterFirst = (await h.store.read()).messages

  const second = await h.service.addFollowup(task.id, payload)
  assert.equal(second.outcome, 'duplicate')
  assert.equal(second.message.id, first.message.id)
  assert.equal(h.gateway.calls.prompt.length, promptsAfterFirst, '重复提交不得再次投递业务命令')
  const messagesAfterSecond = (await h.store.read()).messages
  assert.equal(
    Object.keys(messagesAfterSecond).filter((id) => id === 'followup-dup').length,
    1,
    '同一 messageId 只有一条消息记录',
  )
  assert.equal(messagesAfterSecond['followup-dup'].deliveryAttempts, 1)
  assert.ok(Object.keys(messagesAfterFirst).includes('followup-dup'))

  await assert.rejects(h.service.addFollowup(task.id, { messageId: 'followup-dup', content: '不同的补充内容' }), (error) => {
    assert.equal(error.code, 'message-id-conflict')
    assert.equal(error.status, 409)
    return true
  })
})

test('并发重复提交同一 messageId 只投递一次', async (t) => {
  const { h, task } = await dispatchedHarness(t)
  const promptsBefore = h.gateway.calls.prompt.length

  const outcomes = await Promise.all([
    h.service.addFollowup(task.id, { messageId: 'followup-race', content: '并发补充' }),
    h.service.addFollowup(task.id, { messageId: 'followup-race', content: '并发补充' }),
  ])

  assert.equal(h.gateway.calls.prompt.length, promptsBefore + 1, '同一 messageId 只能有一份业务命令')
  assert.deepEqual(outcomes.map((item) => item.outcome).sort(), ['admitted', 'duplicate'])
  const messages = (await h.store.read()).messages
  assert.equal(Object.keys(messages).filter((id) => id === 'followup-race').length, 1)
})

test('投递未被宿主接纳时保留失败事实且可重试，不显示为已处理', async (t) => {
  const { h, task } = await dispatchedHarness(t)
  h.gateway.behavior.promptAccepted = false

  const failed = await h.service.addFollowup(task.id, { messageId: 'followup-retry', content: '补充：检查配置。' })
  assert.equal(failed.outcome, 'delivery_failed')
  assert.equal(failed.message.status, 'failed')
  assert.equal(failed.message.error.code, 'prompt-not-accepted')
  let view = await h.service.getTask(task.id)
  assert.equal(view.status, 'analysis_running', '单条补充失败不改变任务运行状态')
  assert.equal(view.followups[0].status, 'failed')

  // 同一 messageId 重试：宿主确认未接纳，允许重新投递；仍只有一条消息记录。
  h.gateway.behavior.promptAccepted = true
  const retried = await h.service.addFollowup(task.id, { messageId: 'followup-retry', content: '补充：检查配置。' })
  assert.equal(retried.outcome, 'admitted')
  assert.equal(retried.message.status, 'admitted')
  view = await h.service.getTask(task.id)
  assert.equal(view.followups.length, 1)
  assert.equal(view.followups[0].deliveryAttempts, 2)
  assert.equal(view.followups[0].error, null, '重试成功后清除旧错误')
})

test('任务/尝试不存在、已结束或不可接收时返回明确错误，不静默丢弃', async (t) => {
  const { h, task } = await dispatchedHarness(t)

  await assert.rejects(h.service.addFollowup('missing-task', { content: '补充' }), (error) => {
    assert.equal(error.code, 'task-not-found')
    assert.equal(error.status, 404)
    return true
  })

  // 待澄清任务还没有绑定的执行会话。
  const clarifying = await h.service.submit({ description: '分析入口' })
  assert.equal(clarifying.outcome, 'clarification_required')
  await assert.rejects(h.service.addFollowup(clarifying.task.id, { content: '补充' }), (error) => {
    assert.equal(error.code, 'task-has-no-attempt')
    assert.equal(error.status, 409)
    return true
  })

  // 任务已进入审查阶段：执行尝试已结束，不再接收补充。
  await h.service.onSessionTurnEnd(task.analysis.sessionId, {
    requestId: task.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  await assert.rejects(h.service.addFollowup(task.id, { content: '补充' }), (error) => {
    assert.equal(error.code, 'task-not-accepting-followup')
    assert.equal(error.status, 409)
    assert.equal(error.details.status, 'review_running')
    return true
  })

  // 状态仍标记运行、但尝试已结束（例如上报事实已写入）：明确拒绝。
  const h2 = createHarness(t)
  const submitted = await h2.service.submit({ workspace: h2.workspace, description: '分析入口' })
  await h2.store.mutate((state) => {
    state.attempts[submitted.task.attempts[0].id].status = 'reported'
  })
  await assert.rejects(h2.service.addFollowup(submitted.task.id, { content: '补充' }), (error) => {
    assert.equal(error.code, 'attempt-not-accepting')
    assert.equal(error.status, 409)
    return true
  })

  // 会话身份缺失时不能投递。
  const h3 = createHarness(t)
  const submitted3 = await h3.service.submit({ workspace: h3.workspace, description: '分析入口' })
  await h3.store.mutate((state) => {
    state.attempts[submitted3.task.attempts[0].id].sessionId = null
  })
  await assert.rejects(h3.service.addFollowup(submitted3.task.id, { content: '补充' }), (error) => {
    assert.equal(error.code, 'attempt-session-missing')
    assert.equal(error.status, 409)
    return true
  })

  // 已完成任务不再接收补充。
  const h4 = createHarness(t)
  const submitted4 = await h4.service.submit({ workspace: h4.workspace, description: '分析入口' })
  await h4.service.onSessionTurnEnd(submitted4.task.analysis.sessionId, {
    requestId: submitted4.task.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  const pending = await h4.service.getTask(submitted4.task.id)
  const reviewAttempt = pending.attempts.find((item) => item.kind === 'review')
  await h4.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })
  await h4.accept(submitted4.task.id)
  await assert.rejects(h4.service.addFollowup(submitted4.task.id, { content: '补充' }), (error) => {
    assert.equal(error.code, 'task-not-accepting-followup')
    assert.equal(error.details.status, 'completed')
    return true
  })
})

test('补充输入参数校验：空内容、非法类型、超长内容', async (t) => {
  const { h, task } = await dispatchedHarness(t)

  await assert.rejects(h.service.addFollowup(task.id, { content: '   ' }), (error) => {
    assert.equal(error.code, 'content-required')
    assert.equal(error.status, 400)
    return true
  })
  await assert.rejects(h.service.addFollowup(task.id, { content: '补充', kind: 'unknown' }), (error) => {
    assert.equal(error.code, 'followup-kind-invalid')
    assert.equal(error.status, 422)
    return true
  })
  await assert.rejects(h.service.addFollowup(task.id, { content: '补充', messageId: 42 }), (error) => {
    assert.equal(error.code, 'message-id-invalid')
    assert.equal(error.status, 400)
    return true
  })
  await assert.rejects(h.service.addFollowup(task.id, { content: '补充'.repeat(5000) }), (error) => {
    assert.equal(error.code, 'content-too-long')
    assert.equal(error.status, 422)
    return true
  })
})

test('补充内容只保存摘要与元数据，不把长正文/执行日志写入中枢存储', async (t) => {
  const { h, task } = await dispatchedHarness(t)
  const marker = 'EXECUTION-LOG-MARKER-不得进入中枢'
  const content = `补充约束：只核对入口文件。${'X'.repeat(3000)}${marker}`

  await h.service.addFollowup(task.id, { messageId: 'followup-summary', content })

  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes(marker), '长正文/日志不得落盘')
  const prompt = h.gateway.calls.prompt.at(-1)
  assert.match(promptText(prompt), new RegExp(marker), '投递给执行会话的是完整补充内容')
  const message = (await h.service.getTask(task.id)).followups[0]
  assert.ok(message.summary.length <= 200, '中枢只保留摘要')
  assert.equal(message.contentLength, content.length)
})

test('expectedHubBinding：匹配才接纳；不一致/显式 null/畸形 fail closed 且零 gateway 副作用', async (t) => {
  const { h, task } = await dispatchedHarness(t)
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[task.id] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  const prompts = h.gateway.calls.prompt.length

  // 1) 匹配：正常接纳（guard 是命令接纳线性化点）。
  const admitted = await h.service.addFollowup(
    task.id,
    { messageId: 'f-guard-ok', content: '补充：guard 匹配。' },
    { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b1' } },
  )
  assert.equal(admitted.outcome, 'admitted')
  assert.equal(h.gateway.calls.prompt.length, prompts + 1)

  // 2) 不一致：首写事务内拒绝——不建消息、不写 task.messageIds、不调用 gateway。
  const before = await h.store.read()
  await assert.rejects(
    h.service.addFollowup(
      task.id,
      { messageId: 'f-guard-race', content: '补充：绑定已变。' },
      { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b2' } },
    ),
    (error) => error?.code === 'hub/binding-changed',
  )
  const after = await h.store.read()
  assert.equal(after.messages['f-guard-race'], undefined, 'guard 拒绝时不落消息')
  assert.deepEqual(after.tasks[task.id].messageIds, before.tasks[task.id].messageIds)
  assert.equal(h.gateway.calls.prompt.length, prompts + 1, 'guard 拒绝时零 gateway 副作用')

  // 3) 显式 null / 畸形 expected：fail closed（不是 no-op），也不产生副作用。
  await assert.rejects(
    h.service.addFollowup(task.id, { messageId: 'f-guard-null', content: 'x' }, { expectedHubBinding: null }),
    (error) => error?.code === 'hub/binding-expected-invalid',
  )
  await assert.rejects(
    h.service.addFollowup(task.id, { messageId: 'f-guard-shape', content: 'x' }, { expectedHubBinding: { sessionId: '' } }),
    (error) => error?.code === 'hub/binding-expected-invalid',
  )
  assert.equal(h.gateway.calls.prompt.length, prompts + 1)

  // 约定澄清：fail closed 只针对**显式** expectedHubBinding:null；options 本身为 null/undefined 是 legacy（不启用 guard）。
  const legacyOptions = await h.service.addFollowup(
    task.id,
    { messageId: 'f-guard-legacy-options', content: 'legacy options' },
    null,
  )
  assert.equal(legacyOptions.outcome, 'admitted')
  assert.equal(h.gateway.calls.prompt.length, prompts + 2)
})

test('guard 通过后被接管：已接纳命令不撤销，延续事实（admitted）照常落盘', async (t) => {
  const gateway = createFakeGateway()
  const h = createHarness(t, { gateway })
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口' })
  const task = submitted.task
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[task.id] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  // 宿主投递期间另一会话接管绑定：已接纳命令不能回滚，延续事实必须落盘。
  const realPrompt = gateway.prompt.bind(gateway)
  gateway.prompt = async (request) => {
    await h.store.mutate((state) => {
      state.hubBindings[task.id] = { sessionId: 'hub-B', boundAt: 'b2' }
    })
    return realPrompt(request)
  }

  const result = await h.service.addFollowup(
    task.id,
    { messageId: 'f-guard-continue', content: '补充：接管后仍应落盘。' },
    { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b1' } },
  )
  assert.equal(result.outcome, 'admitted')
  const state = await h.store.read()
  assert.equal(state.messages['f-guard-continue'].status, 'admitted', '延续事实必须落盘')
  assert.equal(state.hubBindings[task.id].sessionId, 'hub-B', '不覆盖接管方绑定')
})