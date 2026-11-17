/**
 * 接缝：重启后的输入投递恢复（票 17）。
 *
 * 观察面是「持久化的消息事实 + 恢复报告」，不是恢复模块内部：
 * - 崩溃点用真实服务产生：让宿主 `prompt` 悬挂，此时消息已 `saved` 落盘、
 *   正文已进投递 outbox；随后放弃该调用，并用同一数据目录重建服务实例模拟重启。
 * - 重启后的网关提供 `inspectDelivery`：返回宿主会话日志中关于该 requestId 的证据
 *   （是否收到、模型是否可见、回合是否结束、最后 assistant 文本）。
 * - 断言恢复后消息状态、是否重投、重投次数/时间、恢复报告与任务状态。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { createHarness, reopenService } from './helpers.mjs'
import { CentralAgentService } from '../src/hub-service.js'
import { createService } from '../src/index.js'
import { createTaskStore } from '../src/task-store.js'
import { registerRoutes } from '../src/routes.js'

// ---------------------------------------------------------------- fake 网关

/**
 * 支持「宿主调用悬挂」与「投递核查」的 fake 网关。
 * behavior.hangPrompt=true 时 prompt 永不返回（用来制造崩溃窗口）。
 * behavior.inspection 为对象或函数（接收 { sessionId, requestId, calls }）；
 * 为函数时按调用次数变化，可模拟恢复期间宿主日志逐步出现证据。
 */
function createRecoveryGateway({ actualSessionId = (request) => `host-${request.sessionId}` } = {}) {
  const calls = { create: [], prompt: [], inspect: [] }
  const behavior = {
    actualSessionId,
    readOnlyEnforced: true,
    workspaceId: 'ws-host-1',
    hangPrompt: false,
    promptAccepted: true,
    promptThrows: null,
    inspection: null,
    inspectThrows: null,
    createThrows: null,
  }
  const clone = (value) => structuredClone(value)
  const gateway = {
    calls,
    behavior,
    async createSession(request) {
      calls.create.push(clone(request))
      if (behavior.createThrows) throw behavior.createThrows
      const actual =
        typeof behavior.actualSessionId === 'function'
          ? behavior.actualSessionId(request, calls.create.length - 1)
          : behavior.actualSessionId
      return {
        sessionId: actual ?? request.sessionId,
        workspaceId: behavior.workspaceId,
        sandboxMode: request.sandboxMode,
        readOnlyEnforced: behavior.readOnlyEnforced,
      }
    },
    async prompt(request) {
      calls.prompt.push(clone(request))
      if (behavior.hangPrompt) return new Promise(() => {})
      if (behavior.promptThrows) throw behavior.promptThrows
      return { accepted: behavior.promptAccepted }
    },
    async inspectDelivery(request) {
      calls.inspect.push(clone(request))
      if (behavior.inspectThrows) throw behavior.inspectThrows
      if (!behavior.inspection) return null
      return typeof behavior.inspection === 'function'
        ? behavior.inspection({ ...request, calls })
        : clone(behavior.inspection)
    },
  }
  return gateway
}

// ---------------------------------------------------------------- 崩溃模拟

async function waitFor(predicate, label, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await delay(5)
  }
  throw new Error(`等待超时：${label}`)
}

/**
 * 让补充要求在「已落盘 saved + 已投递 outbox、宿主调用尚未返回」处中断。
 * 返回时旧服务的写盘已停止（宿主调用永久悬挂），数据目录保留崩溃瞬间状态。
 */
async function crashDuringFollowup(h, { taskId, messageId, content, kind, questionId } = {}) {
  const outboxBefore = (await outboxFiles(h)).length
  h.gateway.behavior.hangPrompt = true
  const pending = h.service.addFollowup(taskId, { messageId, content, ...(kind ? { kind } : {}), ...(questionId ? { questionId } : {}) })
  pending.catch(() => {})
  await waitFor(async () => {
    const state = await h.store.read()
    const record = state.messages[messageId]
    // 崩溃瞬间 = 消息已 saved+认领 且 正文已写入 outbox（两者都先于宿主调用）。
    return (
      record?.status === 'saved' &&
      record.deliveryClaim !== null &&
      (await outboxFiles(h)).length > outboxBefore
    )
  }, `消息 ${messageId} 未进入 saved+claim+outbox`)
  return { pending }
}

function outboxPath(h) {
  return join(h.dir, 'delivery-outbox')
}

async function outboxFiles(h) {
  const dir = outboxPath(h)
  if (!existsSync(dir)) return []
  // 只统计已 rename 完成的条目（tmp 文件不是可恢复的持久事实）。
  return (await readdir(dir)).filter((name) => name.endsWith('.json'))
}

function stallingInspection(overrides = {}) {
  return {
    sessionAlive: true,
    requestPresent: false,
    userMessageSeen: false,
    turnCompleted: false,
    assistantText: '',
    basis: { source: 'fake-host-session-log' },
    ...overrides,
  }
}

/** 提交一个分析任务，宿主返回 host-session-1。 */
async function dispatchedTask(h, description = '分析入口文件与配置读取方式') {
  const submitted = await h.service.submit({ workspace: h.workspace, description })
  assert.equal(submitted.outcome, 'dispatched')
  return submitted.task
}

const followupRequestId = (taskId, messageId) => `${taskId}:followup:${messageId}`

// ---------------------------------------------------------------- 用例

test('保存后未投递崩溃：重启后确认宿主未收到，用同一 messageId 重投一次且只投一次', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-redeliver'
  // 长正文：摘要只保留前 200 字，正文（含末尾标记）只应存在于 outbox。
  const content = `补充约束：恢复后不要重复问同一个问题。${'X'.repeat(2000)}MARKER-17-REDELIVER`

  await crashDuringFollowup(h, { taskId: task.id, messageId, content })

  // 崩溃瞬间：消息已持久化为 saved，正文只存在于投递 outbox，state.json 仍只有摘要。
  const crashed = (await h.store.read()).messages[messageId]
  assert.equal(crashed.status, 'saved')
  assert.equal(crashed.deliveryAttempts, 1)
  const filesDuringCrash = await outboxFiles(h)
  assert.equal(filesDuringCrash.length, 1, '待投递正文必须先于宿主调用持久化')
  const outboxBody = await readFile(join(outboxPath(h), filesDuringCrash[0]), 'utf8')
  assert.match(outboxBody, /MARKER-17-REDELIVER/)
  assert.ok(!(await readFile(h.store.file, 'utf8')).includes('MARKER-17-REDELIVER'), 'state.json 不保存正文')

  // 重启：新网关的核查证据表明宿主会话里没有该请求（确认未投递）。
  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({ requestPresent: false })
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  assert.equal(report.counts.redelivered, 1)
  assert.equal(report.messages.length, 1)
  const entry = report.messages[0]
  assert.equal(entry.messageId, messageId)
  assert.equal(entry.previousStatus, 'saved')
  assert.equal(entry.status, 'admitted')
  assert.equal(entry.disposition, 'redelivered')
  assert.equal(entry.code, 'host-confirmed-undelivered')
  assert.deepEqual(entry.basis, { source: 'fake-host-session-log' })

  // 只重投一次，命令身份不变（同一 requestId，不产生第二条业务命令）。
  assert.equal(restarted.calls.prompt.length, 1)
  assert.equal(restarted.calls.prompt[0].sessionId, task.analysis.sessionId)
  assert.equal(restarted.calls.prompt[0].requestId, followupRequestId(task.id, messageId))
  assert.equal(restarted.calls.prompt.length, 1, '恢复不得重复投递')
  assert.equal(restarted.calls.create.length, 0, '恢复不创建新会话/重复任务')

  const view = await service.getTask(task.id)
  assert.equal(view.status, 'analysis_running', '恢复不覆盖任务状态')
  assert.equal(view.followups.length, 1)
  assert.equal(view.followups[0].status, 'admitted')
  assert.equal(view.followups[0].deliveryAttempts, 2, '重投次数可观察')
  assert.equal(view.followups[0].lastDelivery.via, 'recovery')
  assert.equal(view.followups[0].transitions.at(-1).to, 'admitted')
  assert.equal(view.followups[0].transitions.at(-1).evidence.kind, 'recovery-redelivery')
  assert.equal((await service.listTasks()).length, 1, '恢复不创建重复任务')
  assert.deepEqual(await outboxFiles(h), [], '接纳后清理待投递正文')

  // 再跑一次恢复：宿主日志已出现该请求 → 不重投，也不误推进为已消费。
  restarted.behavior.inspection = stallingInspection({
    requestPresent: true,
    userMessageSeen: false,
    turnCompleted: false,
  })
  const second = await service.recoverDeliveries()
  assert.equal(restarted.calls.prompt.length, 1, 'admitted 消息不得重投')
  assert.equal(second.counts.waiting, 1)
  assert.equal(second.messages[0].disposition, 'waiting')
  assert.equal((await service.getTask(task.id)).followups[0].status, 'admitted')

  const stored = await service.getRecoveryReport()
  assert.equal(stored.id, second.id, '恢复报告可查询且为最近一次')
})

test('崩溃前宿主已收到请求：恢复按证据推进 admitted，不重复投递', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-already-delivered'

  await crashDuringFollowup(h, { taskId: task.id, messageId, content: '补充：核对配置版本。' })

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({
    requestPresent: true,
    userMessageSeen: false,
    turnCompleted: false,
  })
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  assert.equal(restarted.calls.prompt.length, 0, '已确认到达宿主的消息不得重投')
  assert.equal(report.counts.advanced, 1)
  assert.equal(report.messages[0].disposition, 'advanced')
  assert.equal(report.messages[0].code, 'host-confirmed-delivered')
  assert.equal(report.messages[0].status, 'admitted')
  const view = await service.getTask(task.id)
  assert.equal(view.followups[0].status, 'admitted')
  assert.equal(view.followups[0].deliveryAttempts, 1, '没有被重复投递')
  assert.equal(view.followups[0].transitions.at(-1).evidence.kind, 'host-inspection')
  assert.deepEqual(await outboxFiles(h), [], '已接纳消息的待投递正文被清理')
  assert.equal(report.outbox.staleRemoved, 1)
})

test('已接纳未消费重启：不重投并标注等待；宿主可见证据出现后推进 seen', async (t) => {
  const h = createHarness(t, { gateway: createRecoveryGateway() })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-admitted'
  const content = '补充：检查依赖版本。'

  const admitted = await h.service.addFollowup(task.id, { messageId, content })
  assert.equal(admitted.message.status, 'admitted')

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({ requestPresent: true, userMessageSeen: false })
  const service = reopenService(h, { gateway: restarted })

  const first = await service.recoverDeliveries()
  assert.equal(restarted.calls.prompt.length, 0, 'admitted 消息不得重投')
  assert.equal(first.counts.waiting, 1)
  assert.equal(first.messages[0].disposition, 'waiting')
  assert.equal(first.messages[0].code, 'awaiting-consumption-evidence')
  assert.equal((await service.getTask(task.id)).followups[0].status, 'admitted')
  assert.equal((await service.getTask(task.id)).followups[0].recovery.outcome, 'waiting')

  restarted.behavior.inspection = stallingInspection({
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: false,
  })
  const second = await service.recoverDeliveries()
  assert.equal(restarted.calls.prompt.length, 0)
  assert.equal(second.messages[0].disposition, 'advanced')
  assert.equal(second.messages[0].code, 'host-confirmed-visible')
  assert.equal((await service.getTask(task.id)).followups[0].status, 'seen')
})

test('已消费未回报：重启后从宿主回合记录补记 processed，不重放业务命令', async (t) => {
  const h = createHarness(t, { gateway: createRecoveryGateway() })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-seen'
  const requestId = followupRequestId(task.id, messageId)
  await h.service.addFollowup(task.id, { messageId, content: '补充：核对入口导出。' })
  await h.service.onSessionEvent(task.analysis.sessionId, {
    type: 'user/message',
    data: { source: { rpcId: requestId }, turn: 1 },
  })
  assert.equal((await h.service.getTask(task.id)).followups[0].status, 'seen')

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: true,
    assistantText: [
      '```json',
      JSON.stringify({ kind: 'followup-ack', handled: [messageId] }),
      '```',
    ].join('\n'),
  })
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  assert.equal(restarted.calls.prompt.length, 0, '已消费消息不得重放为新命令')
  assert.equal(report.counts.advanced, 1)
  assert.equal(report.messages[0].code, 'host-confirmed-processed')
  const message = (await service.getTask(task.id)).followups[0]
  assert.equal(message.status, 'processed')
  assert.equal(message.processedAt !== null, true)
  assert.deepEqual(
    message.transitions.map((item) => item.to),
    ['saved', 'admitted', 'seen', 'processed'],
  )
})

test('已消费但宿主回合记录没有回执：保持 seen 等待，不猜测为 processed', async (t) => {
  const h = createHarness(t, { gateway: createRecoveryGateway() })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-seen-no-ack'
  const requestId = followupRequestId(task.id, messageId)
  await h.service.addFollowup(task.id, { messageId, content: '补充：检查配置。' })
  await h.service.onSessionEvent(task.analysis.sessionId, {
    type: 'user/message',
    data: { source: { rpcId: requestId }, turn: 1 },
  })

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: true,
    assistantText: '已完成分析，没有 followup-ack。',
  })
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  assert.equal(restarted.calls.prompt.length, 0)
  assert.equal(report.counts.waiting, 1)
  assert.equal(report.messages[0].code, 'awaiting-processed-evidence')
  assert.equal((await service.getTask(task.id)).followups[0].status, 'seen')
  assert.equal((await service.getTask(task.id)).followups[0].processedAt, null)
})

test('无法确认宿主状态时进入 needs_attention 并说明缺口，不重复投递', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-unknown'

  await crashDuringFollowup(h, { taskId: task.id, messageId, content: '补充：检查配置。' })

  // 宿主适配器不提供投递核查：不猜测是否已投递。
  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = null
  let service = reopenService(h, { gateway: restarted })
  let report = await service.recoverDeliveries()
  assert.equal(restarted.calls.prompt.length, 0, '无法确认时不得重复投递')
  assert.equal(report.counts.needsAttention, 1)
  assert.equal(report.messages[0].disposition, 'needs_attention')
  assert.equal(report.messages[0].code, 'cannot-confirm-delivery')
  assert.match(report.messages[0].detail, /不重复投递/)
  let view = await service.getTask(task.id)
  assert.equal(view.followups[0].status, 'saved', '没有证据时状态不前进')
  assert.equal(view.deliveryRecovery.needsAttention.length, 1)
  assert.equal(view.deliveryRecovery.needsAttention[0].code, 'cannot-confirm-delivery')
  assert.ok((await outboxFiles(h)).length === 1, '正文保留待后续核查/人工决定')

  // 核查调用本身失败同样只标注，不投递。
  const failing = createRecoveryGateway()
  failing.behavior.inspectThrows = new Error('session log unavailable')
  service = reopenService(h, { gateway: failing })
  report = await service.recoverDeliveries()
  assert.equal(failing.calls.prompt.length, 0)
  assert.equal(report.messages[0].code, 'cannot-confirm-delivery')
  assert.match(report.messages[0].detail, /host-inspection-failed/)
})

test('投递目标已失效（尝试已结束）时如实标注 needs_attention，消息不丢弃也不重投', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-invalid-target'

  await crashDuringFollowup(h, { taskId: task.id, messageId, content: '补充：检查配置。' })
  // 模拟崩溃期间尝试已结束（例如迟到回报/另一路径把尝试收尾）。
  await h.store.mutate((state) => {
    const attempt = Object.values(state.attempts).find((item) => item.kind === 'analysis')
    attempt.status = 'reported'
  })

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({ requestPresent: false })
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  assert.equal(restarted.calls.prompt.length, 0, '目标失效不得重投')
  assert.equal(report.messages[0].disposition, 'needs_attention')
  assert.equal(report.messages[0].code, 'invalid-target')
  assert.match(report.messages[0].detail, /已结束/)
  const state = await service.store.read()
  assert.ok(state.messages[messageId], '消息记录必须保留，不静默丢弃')
  assert.equal(state.messages[messageId].status, 'saved')
  assert.equal((await service.listTasks()).length, 1, '恢复不创建重复任务')
})

test('failed 消息只标注可重试，不自动重投', async (t) => {
  const h = createHarness(t, { gateway: createRecoveryGateway() })
  const task = await dispatchedTask(h)
  h.gateway.behavior.promptAccepted = false
  const failed = await h.service.addFollowup(task.id, { messageId: 'recovery-failed', content: '补充：检查配置。' })
  assert.equal(failed.outcome, 'delivery_failed')

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({ requestPresent: false })
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  assert.equal(restarted.calls.prompt.length, 0)
  assert.equal(report.counts.retryable, 1)
  assert.equal(report.messages[0].disposition, 'retryable')
  assert.equal((await service.getTask(task.id)).followups[0].status, 'failed')
})

test('恢复不创建重复任务、不覆盖其他任务状态', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const taskA = await dispatchedTask(h, '分析入口文件 A')
  const taskB = await dispatchedTask(h, '分析入口文件 B')
  await crashDuringFollowup(h, { taskId: taskA.id, messageId: 'recovery-isolation', content: '补充：检查 A。' })
  const before = await h.service.getTask(taskB.id)
  // deliveryRecovery.lastRun* 是全局恢复报告指针（只读派生视图），其它任务事实必须完全不变。
  const { deliveryRecovery: _beforePointer, ...beforeFacts } = before

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({ requestPresent: false })
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  const tasks = await service.listTasks()
  assert.equal(tasks.length, 2, '恢复不创建重复任务')
  const { deliveryRecovery: _afterPointer, ...afterFacts } = await service.getTask(taskB.id)
  assert.deepEqual(afterFacts, beforeFacts, '其他任务状态不被恢复流程改写')
  const after = await service.getTask(taskA.id)
  assert.equal(after.status, 'analysis_running')
  assert.equal(after.followups[0].status, 'admitted', JSON.stringify(report.messages))
})

// ---------------------------------------------------------------- 路由 / 启动恢复 / fail-closed

/** 模拟宿主 `connection.fetch.register(spec)`：收集路由并按 Request 调用。 */
function createFakeFetchRegistry() {
  const specs = new Map()
  return {
    specs,
    register(spec) {
      specs.set(`${spec.path} ${spec.methods.join(',')}`, spec)
      return () => specs.delete(`${spec.path} ${spec.methods.join(',')}`)
    },
    async invoke(method, url, body) {
      const parsed = new URL(url, 'http://127.0.0.1:3080')
      const spec = [...specs.values()].find((item) => item.path === parsed.pathname && item.methods.includes(method))
      assert.ok(spec, `没有注册路由：${method} ${url}`)
      const init = { method, headers: {} }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = typeof body === 'string' ? body : JSON.stringify(body)
      }
      return spec.fetch(new Request(parsed, init))
    },
  }
}

test('崩溃前已持久化的宿主可见证据：重启后不重投，按证据推进 seen', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-pending-seen'
  const requestId = followupRequestId(task.id, messageId)

  await crashDuringFollowup(h, { taskId: task.id, messageId, content: '补充：检查配置。' })
  // 宿主事件先于 prompt 返回：服务把「模型可见」证据持久化在 pendingSeenEvidence 后崩溃。
  await h.service.onSessionEvent(task.analysis.sessionId, {
    type: 'user/message',
    data: { source: { rpcId: requestId }, turn: 1 },
  })
  const crashed = (await h.store.read()).messages[messageId]
  assert.equal(crashed.status, 'saved')
  assert.ok(crashed.pendingSeenEvidence, '可见证据已在崩溃前持久化')

  // 即使宿主适配器不能做投递核查，已持久化的证据也足够推进，且不得重投。
  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = null
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  assert.equal(restarted.calls.prompt.length, 0, '已有可见证据时不得重投')
  assert.equal(report.messages[0].disposition, 'advanced')
  const message = (await service.getTask(task.id)).followups[0]
  assert.equal(message.status, 'seen')
  assert.equal(message.transitions.at(-1).by, 'host')
})

test('恢复时会话已失效（不存在）时标注 needs_attention，不重投也不丢弃消息', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-session-ended'
  await crashDuringFollowup(h, { taskId: task.id, messageId, content: '补充：检查配置。' })

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({ sessionAlive: false })
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()

  assert.equal(restarted.calls.prompt.length, 0, '会话已失效时不得重投')
  assert.equal(report.messages[0].disposition, 'needs_attention')
  assert.equal(report.messages[0].code, 'session-ended')
  assert.match(report.messages[0].detail, /消息保留/)
  const state = await service.store.read()
  assert.equal(state.messages[messageId].status, 'saved')
  assert.equal(state.tasks[task.id].status, 'analysis_running', '不新建会话、不改任务状态')
})

test('需要人工核查的恢复结论生成待处理通知，并可经恢复包看到', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  const messageId = 'recovery-notify'
  await crashDuringFollowup(h, { taskId: task.id, messageId, content: '补充：检查配置。' })

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = null
  const service = reopenService(h, { gateway: restarted })
  const report = await service.recoverDeliveries()
  assert.equal(report.messages[0].disposition, 'needs_attention')

  const notifications = await service.listNotifications()
  assert.equal(notifications.length, 1, '恢复需人工时必须产生待处理通知')
  assert.equal(notifications[0].taskId, task.id)
  assert.equal(notifications[0].type, 'failure')
  assert.equal(notifications[0].kind, 'delivery-recovery')
  assert.match(notifications[0].detail, new RegExp(messageId))

  const recoveryPackage = await service.recoveryPackage()
  assert.ok(
    recoveryPackage.notifications.some((item) => item.id === notifications[0].id),
    '恢复包应能看到投递恢复的待处理通知',
  )
  assert.ok(recoveryPackage.summary.pendingNotifications >= 1)
})

test('恢复报告可经 HTTP 路由查询，也可显式触发一次恢复', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  await crashDuringFollowup(h, { taskId: task.id, messageId: 'recovery-route', content: '补充：检查配置。' })

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({ requestPresent: false })
  const service = reopenService(h, { gateway: restarted })
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, service)
  t.after(() => dispose())

  const empty = await registry.invoke('GET', '/api/central-agent/delivery-recovery')
  assert.equal(empty.status, 200)
  assert.equal((await empty.json()).report, null, '还没恢复过时报告为空')

  const triggered = await registry.invoke('POST', '/api/central-agent/delivery-recover')
  assert.equal(triggered.status, 200)
  const body = await triggered.json()
  assert.equal(body.report.counts.redelivered, 1)

  const fetched = await registry.invoke('GET', '/api/central-agent/delivery-recovery')
  assert.equal(fetched.status, 200)
  assert.equal((await fetched.json()).report.id, body.report.id)

  const invalid = await registry.invoke('POST', '/api/central-agent/delivery-recover', 'not-json')
  assert.equal(invalid.status, 400)
})

test('待投递正文写入失败时不调用宿主（fail closed，不假装已投递）', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  const promptsBefore = gateway.calls.prompt.length
  const failingOutbox = {
    put: async () => {
      throw new Error('disk full')
    },
    remove: async () => {},
    list: async () => ({ entries: [], unreadable: 0 }),
  }
  const service = new CentralAgentService({
    store: h.store,
    gateway,
    clock: h.clock,
    ids: h.ids,
    deliveryOutbox: failingOutbox,
  })

  const result = await service.addFollowup(task.id, { messageId: 'recovery-outbox-fail', content: '补充：检查配置。' })

  assert.equal(result.outcome, 'delivery_failed')
  assert.equal(result.message.status, 'failed')
  assert.equal(result.message.error.code, 'outbox-write-failed')
  assert.equal(gateway.calls.prompt.length, promptsBefore, '正文没有持久化就不调用宿主')

  const restarted = createRecoveryGateway()
  const reopened = reopenService(h, { gateway: restarted })
  const report = await reopened.recoverDeliveries()
  assert.equal(report.messages[0].disposition, 'retryable')
})

test('插件启动时自动执行一次投递恢复（createService）', async (t) => {
  const gateway = createRecoveryGateway()
  const h = createHarness(t, { gateway })
  const task = await dispatchedTask(h)
  await crashDuringFollowup(h, { taskId: task.id, messageId: 'recovery-boot', content: '补充：检查配置。' })

  const restarted = createRecoveryGateway()
  restarted.behavior.inspection = stallingInspection({ requestPresent: false })
  const service = createService({
    deps: { store: createTaskStore({ dir: h.dir }), gateway: restarted },
  })
  assert.ok(service, '注入依赖时应组装出服务实例')

  await waitFor(async () => (await service.getRecoveryReport()) !== null, '启动恢复未执行')
  const report = await service.getRecoveryReport()
  assert.equal(report.counts.redelivered, 1)
  assert.equal(restarted.calls.prompt.length, 1)
})



