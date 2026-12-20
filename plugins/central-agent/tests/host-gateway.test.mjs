/**
 * 接缝：真实 DSH Host 适配器（用 fake Host 上下文验证端口映射与回报路径）。
 * 证明：预生成会话 ID 只在请求侧，宿主返回值才是持久身份；read-only 必须在
 * 投递前确认生效；turn/end 时把最后一条 assistant 文本交给服务层解析。
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { createHostGateway } from '../src/host-gateway.js'
import { createHostService, createService } from '../src/index.js'
import { createTaskStore } from '../src/task-store.js'
import {
  analysisReportText,
  createFakeClock,
  createFakeGateway,
  createFakeIds,
  createTempDir,
  reviewVerdictText,
} from './helpers.mjs'
import { createFakeHost } from './fake-host.mjs'

test('createSession 以宿主返回身份为准，并在投递前确认 read-only 生效', async (t) => {
  const workspace = createTempDir(t)
  const host = createFakeHost()
  const gateway = createHostGateway(host)
  t.after(() => gateway.dispose())

  const created = await gateway.createSession({
    cwd: workspace,
    sessionId: 'requested-1',
    title: '分析入口文件',
    sandboxMode: 'read-only',
  })

  assert.equal(created.sessionId, 'host-session-1', '请求 ID 不是生效身份')
  assert.equal(created.workspaceId, 'ws-1')
  assert.equal(created.readOnlyEnforced, true)
  assert.equal(host.calls.create[0].sessionId, 'requested-1')
  assert.equal(host.calls.rename[0].sessionId, 'host-session-1')
  const session = host.sessions.get('host-session-1')
  assert.equal(session.events.at(-1).type, 'sandbox/mode')
  assert.equal(session.events.at(-1).data.mode, 'read-only')
})

test('宿主没有可附加 Session 时 readOnlyEnforced=false（不假装边界已生效）', async (t) => {
  const workspace = createTempDir(t)
  const host = createFakeHost()
  host.behavior.exposeSession = false
  const gateway = createHostGateway(host)
  t.after(() => gateway.dispose())

  const created = await gateway.createSession({
    cwd: workspace,
    sessionId: 'requested-1',
    title: '分析',
    sandboxMode: 'read-only',
  })

  assert.equal(created.sessionId, 'host-session-1')
  assert.equal(created.readOnlyEnforced, false)
})

test('prompt 用宿主返回身份投递，turn/end 把最后一条 assistant 文本交给服务层', async (t) => {
  const workspace = createTempDir(t)
  const host = createFakeHost()
  const reports = []
  const gateway = createHostGateway(host, {
    onTurnEnd: (sessionId, payload) => {
      reports.push({ sessionId, payload })
    },
  })
  t.after(() => gateway.dispose())

  await gateway.createSession({ cwd: workspace, sessionId: 'requested-1', title: '分析', sandboxMode: 'read-only' })
  await gateway.prompt({
    sessionId: 'host-session-1',
    requestId: 'task-1:analysis:1',
    mode: 'queue',
    content: [{ type: 'text', text: '分析入口文件' }],
  })
  assert.equal(host.calls.prompt[0].sessionId, 'host-session-1')

  const finalText = '```json\n{"kind":"analysis","summary":"入口是 index.js","evidence":[]}\n```'
  host.completeTurn('host-session-1', 'task-1:analysis:1', { finalText })
  await gateway.whenIdle()

  assert.equal(reports.length, 1)
  assert.equal(reports[0].sessionId, 'host-session-1')
  assert.equal(reports[0].payload.requestId, 'task-1:analysis:1')
  assert.deepEqual(reports[0].payload.reason, { kind: 'completed' })
  assert.equal(reports[0].payload.finalText, finalText)
})

test('inspectSession 按宿主契约传 AbortSignal，卸载时取消在途读取', async (t) => {
  // 真实 StateController.state(request, signal) 在 readState 里直接 signal.throwIfAborted()：
  // 传 undefined 会抛 TypeError，而不是返回状态。用严格替身固定这条契约。
  const host = createFakeHost()
  const rawController = host.get('sessionController')
  const signals = []
  host.setService('sessionController', {
    ...rawController,
    state(request, signal) {
      assert.ok(signal instanceof AbortSignal, 'sessionController.state(request, signal) 必须收到 AbortSignal')
      signal.throwIfAborted()
      signals.push(signal)
      return rawController.state(request)
    },
  })
  const gateway = createHostGateway(host)
  t.after(() => gateway.dispose())

  const cold = await gateway.inspectSession({ sessionId: 'cold-session' })
  assert.equal(cold.supported, true)
  assert.equal(cold.error, undefined, '缺 signal 的真实宿主会抛错；网关不能把可读状态降级成错误')
  assert.equal(cold.cold, true)
  assert.equal(signals.length, 1)
  assert.equal(signals[0].aborted, false, '调用时不应预取消')

  gateway.dispose()
  assert.equal(signals[0].aborted, true, '网关卸载应取消在途/后续宿主读取')
})

test('session/event 按真实事件体转发用户消息，并在 turn/end 关联回报', async (t) => {
  const workspace = createTempDir(t)
  const host = createFakeHost()
  const notifications = []
  const reports = []
  const gateway = createHostGateway(host, {
    onSessionEvent: (sessionId, payload) => { notifications.push({ sessionId, payload }) },
    onTurnEnd: (sessionId, payload) => { reports.push({ sessionId, payload }) },
  })
  t.after(() => gateway.dispose())

  const created = await gateway.createSession({
    cwd: workspace,
    sessionId: 'requested-1',
    title: '分析',
    sandboxMode: 'read-only',
  })
  const requestId = 'task-1:analysis:1'
  await gateway.prompt({
    sessionId: created.sessionId,
    requestId,
    mode: 'queue',
    content: [{ type: 'text', text: '分析入口文件' }],
  })

  // 真实契约：事件体是 UserMessage（{ role, content, source }），没有 { message, source } 包装。
  const userMessage = {
    role: 'user',
    content: [{ type: 'text', text: '分析入口文件' }],
    source: { kind: 'user', rpcId: requestId },
  }
  const finalText = '```json\n{"kind":"analysis","summary":"入口是 index.js","evidence":[]}\n```'
  host.emit(created.sessionId, 'turn/start', { turn: 1 })
  host.emit(created.sessionId, 'user/message', userMessage)
  host.emit(created.sessionId, 'assistant/message', {
    turn: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: finalText }], source: { kind: 'model' } },
  })
  host.emit(created.sessionId, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await gateway.whenIdle()

  assert.equal(notifications.length, 1)
  const { payload } = notifications[0]
  assert.deepEqual(payload.data.message, userMessage, '真实 user/message 事件体就是 UserMessage 本身')
  assert.deepEqual(payload.data.source, { rpcId: requestId })
  assert.equal(payload.data.turn, 1)

  assert.equal(reports.length, 1)
  assert.equal(reports[0].sessionId, created.sessionId)
  assert.equal(reports[0].payload.requestId, requestId)
  assert.deepEqual(reports[0].payload.reason, { kind: 'completed' })
  assert.equal(reports[0].payload.finalText, finalText)
})

test('inspectDelivery 从会话持久化日志核对投递是否到达/可见/回合结束', async (t) => {
  const workspace = createTempDir(t)
  const host = createFakeHost()
  const gateway = createHostGateway(host)
  t.after(() => gateway.dispose())

  await gateway.createSession({ cwd: workspace, sessionId: 'requested-1', title: '分析', sandboxMode: 'read-only' })
  const sessionId = 'host-session-1'
  const requestId = 'task-1:followup:msg-1'

  // 还没投递：会话存活，但没有该请求。
  let evidence = await gateway.inspectDelivery({ sessionId, requestId })
  assert.equal(evidence.sessionAlive, true)
  assert.equal(evidence.requestPresent, false)
  assert.equal(evidence.userMessageSeen, false)
  assert.equal(evidence.turnCompleted, false)

  // 请求已入会话（模型可见），回合未结束。
  host.emit(sessionId, 'turn/start', { turn: 1 })
  // 真实契约：'user/message' 的事件体就是 UserMessage 本身（source 在顶层）。
  host.emit(sessionId, 'user/message', { role: 'user', content: [], source: { rpcId: requestId } })
  evidence = await gateway.inspectDelivery({ sessionId, requestId })
  assert.equal(evidence.requestPresent, true)
  assert.equal(evidence.userMessageSeen, true)
  assert.equal(evidence.turnCompleted, false)

  // 回合结束 + assistant 文本：processed 的证据来源。
  const finalText = '```json\n{"kind":"followup-ack","handled":["msg-1"]}\n```'
  host.emit(sessionId, 'assistant/message', {
    turn: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: finalText }], source: { kind: 'model' } },
  })
  host.emit(sessionId, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  evidence = await gateway.inspectDelivery({ sessionId, requestId })
  assert.equal(evidence.turnCompleted, true)
  assert.match(evidence.assistantText, /followup-ack/)

  // 会话已不存在：如实返回 sessionAlive=false，不假装可核查。
  const missing = await gateway.inspectDelivery({ sessionId: 'unknown-session', requestId })
  assert.equal(missing.sessionAlive, false)
  assert.equal(missing.requestPresent, false)
})

test('createHostService 与 createService 共用同一份装配：两条路径都能拿到集成能力', async (t) => {
  // 注入替代集成协调器：两条装配路径都必须透传（历史缺陷：Host 路径漏传 integrationService）。
  const injected = { marker: 'injected-integration' }
  const host = createFakeHost({ profileDir: createTempDir(t) })
  const built = createHostService(host, { integrationService: injected })
  t.after(() => built.gateway.dispose())
  assert.equal(built.service.integration, injected, 'Host 路径必须透传 integrationService')

  const service = createService({
    deps: {
      gateway: createFakeGateway(),
      store: createTaskStore({ dir: createTempDir(t) }),
      clock: createFakeClock(),
      ids: createFakeIds(),
      integrationService: injected,
    },
  })
  assert.ok(service, '显式依赖路径应组装出服务')
  assert.equal(service.integration, injected, '显式依赖路径同样透传 integrationService')

  // 默认装配：两条路径都使用内置 IntegrationCoordinator（不是 null/undefined）。
  const hostDefault = createHostService(createFakeHost({ profileDir: createTempDir(t) }))
  t.after(() => hostDefault.gateway.dispose())
  assert.equal(typeof hostDefault.service.integration?.acceptResult, 'function')
  assert.equal(typeof hostDefault.service.integration?.approveIntegration, 'function')
  const serviceDefault = createService({
    deps: { gateway: createFakeGateway(), store: createTaskStore({ dir: createTempDir(t) }) },
  })
  assert.equal(typeof serviceDefault.integration?.acceptResult, 'function')
  assert.equal(typeof serviceDefault.integration?.approveIntegration, 'function')
})

test('createHostService 用真实适配器跑通 submit → 分析 → 独立审查 → reviewed', async (t) => {
  const workspace = createTempDir(t)
  const profileDir = createTempDir(t)
  const host = createFakeHost({ profileDir })
  const { service, gateway } = createHostService(host)
  t.after(() => gateway.dispose())

  const submitted = await service.submit({ workspace, description: '分析入口文件结构' })
  assert.equal(submitted.outcome, 'dispatched')
  const taskId = submitted.task.id
  assert.equal(host.calls.create.length, 1)
  const sandboxEvent = (sessionId) =>
    [...host.sessions.get(sessionId).events].reverse().find((event) => event.type === 'sandbox/mode')
  assert.equal(sandboxEvent('host-session-1').data.mode, 'read-only')

  const analysisSession = host.calls.prompt[0].sessionId
  assert.equal(analysisSession, 'host-session-1')
  host.completeTurn(analysisSession, submitted.task.attempts[0].requestId, { finalText: analysisReportText() })
  await gateway.whenIdle()

  const mid = await service.getTask(taskId)
  assert.equal(mid.status, 'review_running')
  assert.equal(mid.reports.length, 1)
  assert.equal(host.calls.create.length, 2)
  assert.equal(sandboxEvent('host-session-2').data.mode, 'read-only')
  const reviewSession = host.calls.prompt[1].sessionId
  assert.equal(reviewSession, 'host-session-2')
  assert.notEqual(reviewSession, analysisSession)

  const reviewAttempt = mid.attempts.find((attempt) => attempt.kind === 'review')
  host.completeTurn(reviewSession, reviewAttempt.requestId, { finalText: reviewVerdictText() })
  await gateway.whenIdle()

  const reviewed = await service.getTask(taskId)
  assert.equal(reviewed.status, 'reviewed')
  assert.equal(reviewed.review.verdict, 'passed')
  assert.equal(reviewed.review.sessionId, 'host-session-2')

  // 中枢存储写在 profile 数据目录，而不是工作区。
  const { readFile } = await import('node:fs/promises')
  const stored = await readFile(join(profileDir, 'central-agent', 'state.json'), 'utf8')
  assert.ok(stored.includes('"host-session-2"'))
  assert.ok(!stored.includes('完整命令日志'))
})
