/**
 * 接缝：真实 Host 适配器与补充要求通道的衔接。
 * 证明：补充消息投递到宿主实际会话；user/message 事件成为 seen 证据；
 * 同一会话里分析请求与补充请求同时在途时，各自按 turn 关联回报（不互相吞掉）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHostService } from '../src/index.js'
import { createHostGateway, lastAssistantText } from '../src/host-gateway.js'
import { analysisReportText, createTempDir } from './helpers.mjs'
import { createFakeHost } from './fake-host.mjs'

function hostHarness(t) {
  const workspace = createTempDir(t)
  const profileDir = createTempDir(t)
  const host = createFakeHost({ profileDir })
  const { service, gateway } = createHostService(host)
  t.after(() => gateway.dispose())
  return { workspace, profileDir, host, service, gateway }
}

test('补充消息经 Host 网关投递到原会话；user/message 事件推进为 seen', async (t) => {
  const { workspace, host, service, gateway } = hostHarness(t)
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  const taskId = submitted.task.id

  const followup = await service.addFollowup(taskId, { messageId: 'gw-followup', content: '补充：检查配置版本。' })
  assert.equal(followup.outcome, 'admitted')
  assert.equal(followup.message.status, 'admitted')
  // 没有为补充创建新会话：只有分析会话一次创建。
  assert.equal(host.calls.create.length, 1)
  const promptCall = host.calls.prompt.at(-1)
  assert.equal(promptCall.sessionId, submitted.task.analysis.sessionId)
  assert.equal(promptCall.requestId, `${taskId}:followup:gw-followup`)

  // 宿主把用户消息插入会话：适配器上报事件，服务层推进 seen。
  // 真实契约：事件体是 UserMessage 本身，source.rpcId 在顶层。
  host.emit(submitted.task.analysis.sessionId, 'user/message', {
    role: 'user',
    content: [],
    source: { rpcId: `${taskId}:followup:gw-followup` },
  })
  await gateway.whenIdle()

  const view = await service.getTask(taskId)
  assert.equal(view.followups[0].status, 'seen')
  assert.equal(view.followups[0].seenAt !== null, true)
})

test('同一会话中分析请求与补充请求同时在途时，按 turn 分别回报', async (t) => {
  const { workspace, host, service, gateway } = hostHarness(t)
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  const taskId = submitted.task.id
  const analysisRequestId = submitted.task.attempts[0].requestId
  const analysisSession = submitted.task.analysis.sessionId
  await service.addFollowup(taskId, { messageId: 'gw-concurrent', content: '补充：检查依赖。' })
  const followupRequestId = `${taskId}:followup:gw-concurrent`

  host.emit(analysisSession, 'turn/start', { turn: 1 })
  // 真实契约：'user/message' 的事件体就是 UserMessage（source 在顶层）。
  host.emit(analysisSession, 'user/message', {
    role: 'user',
    content: [],
    source: { rpcId: analysisRequestId },
  })
  host.emit(analysisSession, 'user/message', {
    role: 'user',
    content: [],
    source: { rpcId: followupRequestId },
  })
  host.emit(analysisSession, 'assistant/message', {
    turn: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: analysisReportText() }], source: { kind: 'model' } },
  })
  host.emit(analysisSession, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await gateway.whenIdle()

  // 分析请求正常完成并派发独立审查；补充请求的回报没有打断或覆盖它。
  const view = await service.getTask(taskId)
  assert.equal(view.status, 'review_running')
  assert.equal(view.reports.length, 1)
  assert.equal(view.followups[0].status, 'seen')
  assert.equal(host.calls.create.length, 2)
})

test('宿主拒绝补充投递时记录 failed 状态，可重试且不改变任务运行状态', async (t) => {
  const { workspace, host, service } = hostHarness(t)
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  host.behavior.promptThrows = new Error('宿主队列拒绝')

  const failed = await service.addFollowup(submitted.task.id, { messageId: 'gw-retry', content: '补充：检查配置。' })
  assert.equal(failed.outcome, 'delivery_failed')
  assert.equal(failed.message.status, 'failed')

  host.behavior.promptThrows = null
  const retried = await service.addFollowup(submitted.task.id, { messageId: 'gw-retry', content: '补充：检查配置。' })
  assert.equal(retried.outcome, 'admitted')
  const view = await service.getTask(submitted.task.id)
  assert.equal(view.status, 'analysis_running')
  assert.equal(view.followups.length, 1)
  assert.equal(view.followups[0].deliveryAttempts, 2)
})

// ---------------------------------------------------------------- task-60：live turn-scoped 证据

const EVIDENCE_REQUEST = 'task-1:followup:gw-evidence'

function rawGateway(t) {
  const host = createFakeHost()
  const reports = []
  const gateway = createHostGateway(host, {
    onTurnEnd: (sessionId, payload) => { reports.push({ sessionId, payload }) },
  })
  t.after(() => gateway.dispose())
  return { host, gateway, reports }
}

async function evidenceSession(t, gateway) {
  const created = await gateway.createSession({
    cwd: createTempDir(t),
    sessionId: 'requested-1',
    title: '分析',
    sandboxMode: 'read-only',
  })
  return created.sessionId
}

async function promptRequest(gateway, sessionId, requestId) {
  await gateway.prompt({
    sessionId,
    requestId,
    mode: 'queue',
    content: [{ type: 'text', text: '回答' }],
  })
}

function userMessage(rpcId) {
  return {
    role: 'user',
    content: [],
    source: rpcId === null ? { kind: 'goal' } : { kind: 'user', rpcId },
  }
}

/** 已知宿主上下文快照（time-context / runtime-context 的真实 source 形状）。 */
function contextUserMessage(kind) {
  return {
    role: 'user',
    content: [],
    source: { kind, form: 'snapshot', sections: [{ name: kind, text: `${kind} meta` }] },
  }
}

function emitTurn(host, sessionId, { turn, users, assistantText, reason = { kind: 'completed' } }) {
  host.emit(sessionId, 'turn/start', { turn })
  for (const user of users) host.emit(sessionId, 'user/message', user)
  if (assistantText !== undefined) {
    host.emit(sessionId, 'assistant/message', {
      turn,
      message: { role: 'assistant', content: [{ type: 'text', text: assistantText }], source: { kind: 'model' } },
    })
  }
  host.emit(sessionId, 'turn/end', { turn, reason })
}

function seqEvents(list) {
  return list.map((event, index) => ({ ...event, seq: index }))
}

function evStart(turn = 1) {
  return { type: 'turn/start', data: { turn } }
}

function evUser(rpcId) {
  return {
    type: 'user/message',
    data: {
      role: 'user',
      content: [],
      source: rpcId === null ? { kind: 'goal' } : { kind: 'user', rpcId },
    },
  }
}

function evContext(kind, patch = {}) {
  return {
    type: 'user/message',
    data: {
      role: 'user',
      content: [],
      source: { kind, form: 'snapshot', sections: [{ name: kind, text: `${kind} meta` }], ...patch },
    },
  }
}

function evAssistant(text, turn = 1) {
  return {
    type: 'assistant/message',
    data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model' } } },
  }
}

function evEnd(turn = 1, kind = 'completed') {
  return { type: 'turn/end', data: { turn, reason: { kind } } }
}

test('live 唯一回合：payload.followupTurnEvidence 独立取同回合末条 assistant', async (t) => {
  const { host, gateway, reports } = rawGateway(t)
  const sessionId = await evidenceSession(t, gateway)
  await promptRequest(gateway, sessionId, EVIDENCE_REQUEST)

  emitTurn(host, sessionId, {
    turn: 1,
    users: [userMessage(EVIDENCE_REQUEST)],
    assistantText: 'REPORT-TURN-1',
  })
  await gateway.whenIdle()

  assert.equal(reports.length, 1)
  assert.deepEqual(reports[0].payload.followupTurnEvidence, {
    requestId: EVIDENCE_REQUEST,
    turn: 1,
    finalText: 'REPORT-TURN-1',
  })
  assert.equal(reports[0].payload.finalText, 'REPORT-TURN-1')
  assert.deepEqual(reports[0].payload.reason, { kind: 'completed' })
})

test('后续回合文本不污染 live 证据：证据仍取本回合末条 assistant', async (t) => {
  const { host, gateway, reports } = rawGateway(t)
  const sessionId = await evidenceSession(t, gateway)
  await promptRequest(gateway, sessionId, EVIDENCE_REQUEST)

  emitTurn(host, sessionId, {
    turn: 1,
    users: [userMessage(EVIDENCE_REQUEST)],
    assistantText: 'REPORT-TURN-1',
  })
  // turn/end 后立即出现下一回合的 assistant 文本；全局 finalText 会变成它，证据不得跟随。
  emitTurn(host, sessionId, {
    turn: 2,
    users: [userMessage(null)],
    assistantText: 'REPORT-TURN-2',
  })
  await gateway.whenIdle()

  assert.equal(reports.length, 1)
  assert.equal(reports[0].payload.finalText, 'REPORT-TURN-2', '全局 payload.finalText 仍是旧行为')
  assert.deepEqual(reports[0].payload.followupTurnEvidence, {
    requestId: EVIDENCE_REQUEST,
    turn: 1,
    finalText: 'REPORT-TURN-1',
  })
})

test('live 多用户消息（含无 rpcId 的 synthetic 输入）→ 不给证据', async (t) => {
  const { host, gateway, reports } = rawGateway(t)
  const sessionId = await evidenceSession(t, gateway)
  await promptRequest(gateway, sessionId, EVIDENCE_REQUEST)

  emitTurn(host, sessionId, {
    turn: 1,
    users: [userMessage(EVIDENCE_REQUEST), userMessage(null)],
    assistantText: 'REPORT-TURN-1',
  })
  await gateway.whenIdle()

  assert.equal(reports.length, 1)
  assert.equal(Object.prototype.hasOwnProperty.call(reports[0].payload, 'followupTurnEvidence'), false)
})

test('live 同回合两个 rpcId 用户消息 → 不给证据（归属歧义）', async (t) => {
  const { host, gateway, reports } = rawGateway(t)
  const sessionId = await evidenceSession(t, gateway)
  await promptRequest(gateway, sessionId, EVIDENCE_REQUEST)

  emitTurn(host, sessionId, {
    turn: 1,
    users: [userMessage(EVIDENCE_REQUEST), userMessage('task-1:followup:other')],
    assistantText: 'REPORT-TURN-1',
  })
  await gateway.whenIdle()

  assert.equal(reports.length, 1)
  assert.equal(Object.prototype.hasOwnProperty.call(reports[0].payload, 'followupTurnEvidence'), false)
})

test('live 异常结束（aborted）→ 不给证据', async (t) => {
  const { host, gateway, reports } = rawGateway(t)
  const sessionId = await evidenceSession(t, gateway)
  await promptRequest(gateway, sessionId, EVIDENCE_REQUEST)

  emitTurn(host, sessionId, {
    turn: 1,
    users: [userMessage(EVIDENCE_REQUEST)],
    assistantText: 'PARTIAL',
    reason: { kind: 'aborted', reason: { kind: 'canceled' } },
  })
  await gateway.whenIdle()

  assert.equal(reports.length, 1)
  assert.equal(Object.prototype.hasOwnProperty.call(reports[0].payload, 'followupTurnEvidence'), false)
})

test('buildFollowupTurnEvidence 正例与缺口 fail-closed（纯事件）', async () => {
  const { buildFollowupTurnEvidence } = await import('../src/host-gateway.js')
  assert.equal(typeof buildFollowupTurnEvidence, 'function')

  const options = { requestId: EVIDENCE_REQUEST, turn: 1, reason: { kind: 'completed' } }
  const positive = seqEvents([
    evStart(1),
    evUser(EVIDENCE_REQUEST),
    evAssistant('REPORT-TURN-1'),
    evEnd(1, 'completed'),
  ])
  assert.deepEqual(buildFollowupTurnEvidence(positive, options), {
    requestId: EVIDENCE_REQUEST,
    turn: 1,
    finalText: 'REPORT-TURN-1',
  })

  // 已知宿主上下文快照（time-context/runtime-context 真实 source 形状）不计入歧义。
  const withContext = seqEvents([
    evStart(1),
    evUser(EVIDENCE_REQUEST),
    evContext('time-context'),
    evContext('runtime-context'),
    evAssistant('REPORT-WITH-CONTEXT'),
    evEnd(1, 'completed'),
  ])
  assert.deepEqual(buildFollowupTurnEvidence(withContext, options), {
    requestId: EVIDENCE_REQUEST,
    turn: 1,
    finalText: 'REPORT-WITH-CONTEXT',
  })

  // 后续回合文本不参与（只取本回合末条 assistant）。
  const withLaterTurn = seqEvents([
    evStart(1),
    evUser(EVIDENCE_REQUEST),
    evAssistant('REPORT-TURN-1'),
    evEnd(1, 'completed'),
    evStart(2),
    evUser(null),
    evAssistant('REPORT-TURN-2', 2),
    evEnd(2, 'completed'),
  ])
  assert.equal(buildFollowupTurnEvidence(withLaterTurn, options).finalText, 'REPORT-TURN-1')

  const gaps = [
    // 多用户消息（无 rpcId 的未知 synthetic 输入仍计歧义）
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evUser(null), evAssistant('R'), evEnd(1)]),
    // 同回合两个 rpcId
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evUser('other'), evAssistant('R'), evEnd(1)]),
    // 未知来源的 synthetic 快照（未列入白名单）
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evContext('tmux-context'), evAssistant('R'), evEnd(1)]),
    // 已知 kind 但 form 不是 snapshot
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evContext('time-context', { form: 'notice' }), evAssistant('R'), evEnd(1)]),
    // 已知 kind 但 sections 形状不符
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evContext('time-context', { sections: [{ name: 'time-context' }] }), evAssistant('R'), evEnd(1)]),
    // 已知快照却带 rpcId（不得当上下文排除）
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evContext('time-context', { rpcId: 'other' }), evAssistant('R'), evEnd(1)]),
    // 缺 turn/start
    seqEvents([evUser(EVIDENCE_REQUEST), evAssistant('R'), evEnd(1)]),
    // turn/end 的 turn 错误
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evAssistant('R'), evEnd(2)]),
    // 异常结束
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evAssistant('R'), evEnd(1, 'aborted')]),
    // 末条 assistant 文本为空（不得回退到更早文本）
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evAssistant('EARLIER'), evAssistant(''), evEnd(1)]),
    // 回合内 assistant 的 turn 错误
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evAssistant('R', 2), evEnd(1)]),
    // 乱序：回合结束前又出现新的 turn/start
    seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evStart(2), evAssistant('R'), evEnd(1)]),
  ]
  for (const events of gaps) {
    assert.equal(buildFollowupTurnEvidence(events, options), null)
  }

  // seq 缺口 → 不完整日志，不出证据
  const gapped = seqEvents([evStart(1), evUser(EVIDENCE_REQUEST), evAssistant('R'), evEnd(1)])
  gapped[3].seq += 2
  assert.equal(buildFollowupTurnEvidence(gapped, options), null)

  // 期望 turn 不符 / live reason 非 completed → 不出证据
  assert.equal(buildFollowupTurnEvidence(positive, { ...options, turn: 2 }), null)
  assert.equal(buildFollowupTurnEvidence(positive, { ...options, reason: { kind: 'interrupted' } }), null)
})

const EVIDENCE_QUESTION = ['```json', '{"kind":"question","question":"是否包含 docs/？"}', '```'].join('\n')

function evidenceAck(messageId) {
  return ['```json', JSON.stringify({ kind: 'followup-ack', handled: [messageId] }), '```'].join('\n')
}

async function answerScenario(t) {
  const { workspace, host, service, gateway } = hostHarness(t)
  const submitted = await service.submit({ workspace, description: '分析 README 入口' })
  const taskId = submitted.task.id
  const attempt = submitted.task.attempts.find((item) => item.kind === 'analysis')
  const asked = await service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: EVIDENCE_QUESTION,
  })
  assert.equal(asked.outcome, 'question_recorded')
  const answer = await service.addFollowup(taskId, {
    messageId: 'answer-e2e',
    kind: 'answer',
    questionId: asked.question.id,
    content: '包含 docs/。',
  })
  assert.equal(answer.outcome, 'admitted')
  return { host, service, gateway, sessionId: attempt.sessionId, requestId: answer.message.requestId, taskId }
}

test('真实网关 live 证据（answer + 时钟/环境元数据）→ 只送审一次', async (t) => {
  const { host, service, gateway, sessionId, requestId, taskId } = await answerScenario(t)

  host.emit(sessionId, 'turn/start', { turn: 1 })
  host.emit(sessionId, 'user/message', { role: 'user', content: [], source: { kind: 'user', rpcId: requestId } })
  // 宿主附加的已知上下文快照（time-context/runtime-context 的真实 source 形状）。
  host.emit(sessionId, 'user/message', contextUserMessage('time-context'))
  host.emit(sessionId, 'user/message', contextUserMessage('runtime-context'))
  host.emit(sessionId, 'assistant/message', {
    turn: 1,
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: `${analysisReportText()}\n${evidenceAck('answer-e2e')}` }],
      source: { kind: 'model' },
    },
  })
  host.emit(sessionId, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await gateway.whenIdle()

  const view = await service.getTask(taskId)
  assert.equal(view.status, 'review_running')
  assert.equal(view.reports.length, 1)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 1)
  assert.equal(view.followups[0].status, 'processed')
})

test('真实网关 live 多实际输入同回合 → 无证据，task-58 不消费（fail closed）', async (t) => {
  const { host, service, gateway, sessionId, requestId, taskId } = await answerScenario(t)

  host.emit(sessionId, 'turn/start', { turn: 1 })
  host.emit(sessionId, 'user/message', { role: 'user', content: [], source: { kind: 'user', rpcId: requestId } })
  host.emit(sessionId, 'user/message', {
    role: 'user',
    content: [],
    source: { kind: 'user', rpcId: 'task-1:followup:other-real-input' },
  })
  host.emit(sessionId, 'assistant/message', {
    turn: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: analysisReportText() }], source: { kind: 'model' } },
  })
  host.emit(sessionId, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await gateway.whenIdle()

  const view = await service.getTask(taskId)
  assert.equal(view.reports.length, 0)
  assert.equal(view.attempts.filter((item) => item.kind === 'review').length, 0)
  assert.notEqual(view.followups[0].status, 'processed')
})

// ---------------------------------------------------------------- lastAssistantText 类型保护回归

function textEvent(seq, type, text, dataPatch = {}) {
  return {
    seq,
    type,
    data: {
      ...dataPatch,
      message: { role: type === 'assistant/message' ? 'assistant' : 'user', content: [{ type: 'text', text }] },
    },
  }
}

test('lastAssistantText 只取 assistant/message：尾随 user/tool 事件不得覆盖', () => {
  const events = [
    textEvent(0, 'assistant/message', 'ASSISTANT-RESULT', { turn: 1 }),
    textEvent(1, 'user/message', 'USER-EXAMPLE', { source: { kind: 'user', rpcId: 'r1' } }),
    textEvent(2, 'tool/result', 'TOOL-EXAMPLE'),
  ]
  assert.equal(lastAssistantText(events), 'ASSISTANT-RESULT')
})

test('lastAssistantText 无 assistant/message → 空串，不取 user/tool 文本', () => {
  const events = [
    textEvent(0, 'user/message', 'USER-EXAMPLE', { source: { kind: 'user', rpcId: 'r1' } }),
    textEvent(1, 'tool/result', 'TOOL-EXAMPLE'),
  ]
  assert.equal(lastAssistantText(events), '')
})
