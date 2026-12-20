/**
 * 真实 DSH Host 适配器：把中枢的会话端口接到宿主服务。
 *
 * 依赖（按当前 DSH 源码签名）：
 * - `workspaceRegistry.create(path)`：canonical realpath，同一路径幂等复用。
 * - `sessionController.create({ workspaceId, sessionId? })`：返回实际会话 ID；
 *   宿主返回值与请求值不同时以返回值为准（不重试、不静默替换）。
 * - `sessionController.rename/prompt`：prompt 用宿主返回的 sessionId 投递。
 * - `sessionController.state(request, signal)` / `wait(request, signal)`：信号是必填的
 *   caller cancellation（`packages/api/session-controller/src/state/controller.ts` 直接
 *   `signal.throwIfAborted()`）；本适配器统一传网关生命周期信号。
 * - `subagents.listDescendants(rootSessionId, signal?)`：可选取消信号，同样传生命周期信号。
 * - `sessionPersistence.stat/flush/open(id,'read')`：预检、落盘、权威重读。
 * - `sessions` / `sandboxPolicy`：写入 `sandbox/mode` 并核对 read-only 生效；
 *   无法核对时返回 `readOnlyEnforced:false`，由服务层 fail closed。
 * - `session/event`：`'user/message'` 的事件体就是 `UserMessage` 本身（`{ role, content,
 *   source }`），`source.rpcId` 是投递关联键；不存在 `event.data.message` 包装层。
 *
 * 安全说明：真实 sandbox 强制边界依赖宿主实现；本适配器只承诺“无法确认即未确认”，
 * 不把提示词当作权限边界。停止端口（票 13）：取消只返回“已请求”，会话状态、待处理
 * 输入、后台任务与子会话是否收敛必须由后续 `state`/`jobs`/`subagents` 核查。
 */
import { nonEmptyString } from './util/strings.js'
import { realpathSync } from 'node:fs'
import { isAbsolute, sep } from 'node:path'
import { HubError } from './errors.js'

export const REQUIRED_HOST_SERVICES = ['sessionController', 'workspaceRegistry', 'sessionPersistence']
export const OPTIONAL_HOST_SERVICES = ['sessions', 'sandboxPolicy', 'agentPresets', 'profileContext', 'jobs', 'subagents']

const pendingKey = (sessionId, requestId) => `${sessionId}\u0000${requestId}`

/**
 * 已知、可核对的宿主上下文快照 source kinds（task-61）。
 *
 * 可信边界（核对 DSH 源码与 central-hub 预设）：
 * - 用户 prompt 只能经 `sessionController.prompt` 构造 source：`{ kind: 'user'|'retry', rpcId }`
 *   （packages/api/session-controller/src/index.ts:469-493）；客户端不能自报 source。
 * - `time-context` 由预设内 `@deepseek-ai/dsh-time-context` 的 pre-step 产生：
 *   `{ kind: 'time-context', form: 'snapshot', sections: [{ name, text }] }`
 *   （packages/context/time-context/src/index.ts:232-240）。
 * - `runtime-context` 由 core agent-loop 产生：
 *   `{ kind: 'runtime-context', form: 'snapshot', sections: [{ name, text }] }`
 *   （packages/core/agent-loop/src/runtime-context.ts:164-180）。
 * - 两者都无 rpcId；形状由 `ContextFormed`（packages/llm/llm/src/message.ts:69-100）约束。
 *
 * 因此只有“无 rpcId + 上述 kind + form==='snapshot' + sections 形状合法”的 user/message
 * 才可从歧义计数排除；其它 synthetic、未知来源、带 rpcId 或形状不符仍计歧义。
 */
const KNOWN_HOST_CONTEXT_SNAPSHOT_KINDS = Object.freeze(['time-context', 'runtime-context'])

/** 是否为已知、形状可核对的宿主上下文快照（不是用户请求，也不是回答/报告）。 */
function isKnownHostContextSnapshot(event) {
  if (event?.type !== 'user/message') return false
  const source = event.data?.source
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false
  if (!KNOWN_HOST_CONTEXT_SNAPSHOT_KINDS.includes(source.kind)) return false
  if (source.form !== 'snapshot') return false
  if (Object.prototype.hasOwnProperty.call(source, 'rpcId')) return false
  if (!Array.isArray(source.sections)) return false
  return source.sections.every(
    (section) => section !== null
      && typeof section === 'object'
      && typeof section.name === 'string'
      && typeof section.text === 'string',
  )
}

/**
 * 当前上下文还缺哪些必需 Host 服务（没有 get 的假 ctx 视为全缺）。
 * @param {any} ctx
 * @returns {string[]}
 */
export function missingHostServices(ctx) {
  if (!ctx || typeof ctx.get !== 'function') return [...REQUIRED_HOST_SERVICES]
  return REQUIRED_HOST_SERVICES.filter((name) => ctx.get(name) === undefined)
}

function isPathInside(candidate, root) {
  const key = (value) => (process.platform === 'win32' ? value.toLowerCase() : value)
  const child = key(String(candidate))
  const parent = key(String(root))
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`)
}

/** 从单条 assistant/message 事件提取文本（不做任何跨事件回退）。 */
function assistantTextOf(event) {
  const content = event?.data?.message?.content ?? event?.data?.content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** 从会话事件里取最后一条 assistant 文本（报告解析的唯一输入）。 */
export function lastAssistantText(events) {
  if (!Array.isArray(events)) return ''
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    // 类型保护：只接受 assistant/message；user/tool 等其它事件即便带 message/content 也不得参与。
    if (event?.type !== 'assistant/message') continue
    const text = assistantTextOf(event)
    if (text !== '') return text
  }
  return ''
}

/**
 * 构造 live 回答回合的 turn-scoped 文本证据（task-60）。
 *
 * **事件完整性前提**：调用方必须先在 `sessionPersistence.flush()` 之后通过持久化
 * `open(id,'read')` 取得该会话的**连续 seq 完整日志**（DSH SessionPersistence read 契约）；
 * 本函数只使用 `turn/start` 到 `turn/end` 的区间，不读取、不信任任何全局 assistant 文本。
 *
 * 只有下列条件全部满足才返回 `{ requestId, turn, finalText }`，否则返回 `null`
 * （存在任何缺口宁可不给证据，绝不回退到全局 payload.finalText）：
 * - 事件非空且 seq 连续；
 * - 恰好一条 `user/message` 的 `source.rpcId === requestId` 且 `source.kind ∈ {user,retry}`；
 * - 该消息之前最近一条 `turn/start` 的 turn 等于 expectedTurn，且两者之间无 `turn/end`；
 * - 该回合区间内**恰好一条**实际用户请求 `user/message`；仅无 rpcId 且形状符合
 *   已知宿主契约的上下文快照（time-context/runtime-context）可从歧义计数排除，
 *   其它 synthetic、未知来源、带 rpcId 或形状不符仍计歧义；
 * - 该消息之后第一条 `turn/end` 的 turn 等于 expectedTurn，且 reason.kind === 'completed'；
 * - 区间内没有其它 `turn/start`，所有 `assistant/message` 的 turn 都等于 expectedTurn；
 * - 取用户消息之后该回合**最后一条** assistant/message，其文本非空；不回退到更早步骤/回合。
 *
 * @param {unknown} events 持久化日志事件数组（seq 连续）
 * @param {{ requestId?: string, turn?: number, reason?: { kind?: string } }} [options]
 * @returns {{ requestId: string, turn: number, finalText: string } | null}
 */
export function buildFollowupTurnEvidence(events, { requestId, turn, reason } = {}) {
  if (!Array.isArray(events) || events.length === 0) return null
  if (!nonEmptyString(requestId)) return null
  if (!Number.isSafeInteger(turn)) return null
  if (reason?.kind !== 'completed') return null
  // 完整性前提：连续 seq；任何缺口都视为日志不可归属。
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (!event || typeof event !== 'object' || !Number.isSafeInteger(event.seq)) return null
    if (index > 0 && event.seq !== events[index - 1].seq + 1) return null
  }

  // 唯一 rpcId → 唯一 user/message；重复（含跨回合）一律歧义。
  const matches = []
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event.type !== 'user/message') continue
    const source = event.data?.source
    if ((source?.kind === 'user' || source?.kind === 'retry') && source?.rpcId === requestId) matches.push(index)
  }
  if (matches.length !== 1) return null
  const userIndex = matches[0]

  // 最近前驱 turn/start，且消息必须在该 turn 内（中间不能先结束）。
  let startIndex = -1
  for (let index = userIndex - 1; index >= 0; index -= 1) {
    if (events[index]?.type === 'turn/start') {
      startIndex = index
      break
    }
  }
  if (startIndex < 0) return null
  if (events[startIndex].data?.turn !== turn) return null
  for (let index = startIndex + 1; index < userIndex; index += 1) {
    if (events[index]?.type === 'turn/end') return null
  }

  // 用户消息之后第一条 turn/end；之前不得再开新 turn。
  let endIndex = -1
  for (let index = userIndex + 1; index < events.length; index += 1) {
    if (events[index]?.type === 'turn/start') return null
    if (events[index]?.type === 'turn/end') {
      endIndex = index
      break
    }
  }
  if (endIndex < 0) return null
  if (events[endIndex].data?.turn !== turn) return null
  if (events[endIndex].data?.reason?.kind !== 'completed') return null

  // 本回合内恰好一条实际用户请求；已知宿主上下文快照（无 rpcId + 合法形状）不计歧义。
  let actualUserMessageCount = 0
  for (let index = startIndex + 1; index < endIndex; index += 1) {
    const event = events[index]
    if (event?.type !== 'user/message') continue
    if (isKnownHostContextSnapshot(event)) continue
    actualUserMessageCount += 1
  }
  if (actualUserMessageCount !== 1) return null

  // 该回合用户消息之后最后一条 assistant/message；任何 turn 不符都视为乱序/缺损。
  let assistantIndex = -1
  for (let index = userIndex + 1; index < endIndex; index += 1) {
    const event = events[index]
    if (event?.type !== 'assistant/message') continue
    if (event.data?.turn !== turn) return null
    assistantIndex = index
  }
  if (assistantIndex < 0) return null
  const finalText = assistantTextOf(events[assistantIndex])
  if (finalText === '') return null
  return { requestId, turn, finalText }
}

export class HostSessionGateway {
  /**
   * @param {{ ctx: any, config?: object, onTurnEnd?: (sessionId: string, payload: object) => Promise<any> | any,
   *   onSessionEvent?: (sessionId: string, event: object) => Promise<any> | any }} options
   */
  constructor({ ctx, config = {}, onTurnEnd = null, onSessionEvent = null } = {}) {
    if (!ctx || typeof ctx.get !== 'function') {
      throw new Error('createHostGateway 需要 Host 上下文（ctx.get）')
    }
    const missing = missingHostServices(ctx)
    if (missing.length > 0) throw new Error(`缺少 Host 服务：${missing.join(', ')}`)
    this.ctx = ctx
    this.config = config
    this.onTurnEnd = typeof onTurnEnd === 'function' ? onTurnEnd : null
    this.onSessionEvent = typeof onSessionEvent === 'function' ? onSessionEvent : null
    this.sessionController = ctx.get('sessionController')
    this.workspaceRegistry = ctx.get('workspaceRegistry')
    this.sessionPersistence = ctx.get('sessionPersistence')
    this.sessions = ctx.get('sessions')
    this.sandboxPolicy = ctx.get('sandboxPolicy')
    this.agentPresets = ctx.get('agentPresets')
    // 停止核查用的可选宿主服务：后台任务与子会话（票 13）。
    this.jobs = ctx.get('jobs')
    this.subagents = ctx.get('subagents')
    this.promptTimeoutMs =
      Number.isFinite(config.promptTimeoutMs) && config.promptTimeoutMs > 0 ? config.promptTimeoutMs : 0
    this.allowedRoots = Array.isArray(config.allowedRoots)
      ? config.allowedRoots.filter((root) => nonEmptyString(root)).map((root) => realpathOrSelf(root))
      : []

    /** @type {Map<string, { requestId: string, turn: number | null, confirmed: boolean }>} */
    this.pending = new Map()
    /** @type {Map<string, number>} */
    this.currentTurn = new Map()
    this.inflight = new Set()
    this.disposers = []
    this.disposed = false
    /**
     * 网关生命周期信号。宿主读端口（`state`/`wait`/`listDescendants`）的签名都要求
     * caller cancellation：传 `undefined` 会在真实宿主里抛错（`StateController.readState`
     * 直接 `signal.throwIfAborted()`），网关卸载后更需要取消在途读取。
     */
    this.lifetime = new AbortController()
    this.#subscribe()
  }

  // ------------------------------------------------------------ 会话生命周期

  /**
   * 创建会话：workspaceRegistry.create(realpath(cwd)) → sessionController.create
   * → 核对/记录宿主返回 ID → rename → flush → 设置并核对 read-only。
   * @param {{ cwd: string, sessionId: string, title?: string, sandboxMode?: string }} request
   * @returns {Promise<{ sessionId: string, workspaceId: string, sandboxMode: string, readOnlyEnforced: boolean }>}
   */
  async createSession({ cwd, sessionId, title, sandboxMode = 'read-only' } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(cwd) || !isAbsolute(cwd)) {
      throw new HubError('workspace-not-absolute', `创建会话需要绝对路径 cwd：${String(cwd)}`, { status: 422 })
    }
    if (!nonEmptyString(sessionId)) {
      throw new HubError('session-request-id-required', '创建会话需要预生成 sessionId', { status: 500 })
    }
    let canonical
    try {
      canonical = realpathSync(cwd)
    } catch {
      throw new HubError('workspace-not-found', `会话工作目录不存在：${cwd}`, { status: 422 })
    }
    if (this.allowedRoots.length > 0 && !this.allowedRoots.some((root) => isPathInside(canonical, root))) {
      throw new HubError('workspace-not-allowed', `会话目录不在 allowedRoots 内：${canonical}`, { status: 403 })
    }

    const workspace = await this.workspaceRegistry.create(canonical)
    if (!workspace?.id) {
      throw new HubError('workspace-create-failed', `workspaceRegistry.create 没有返回 workspace id：${canonical}`, {
        status: 500,
      })
    }
    const stored = await this.sessionPersistence.stat(sessionId)
    if (stored) {
      throw new HubError('session-id-exists', `会话 ID 已存在，拒绝复用：${sessionId}`, { status: 409 })
    }

    const created = await this.sessionController.create({
      workspaceId: workspace.id,
      sessionId,
      ...(nonEmptyString(this.config.agentPreset) ? { agentPreset: this.config.agentPreset.trim() } : {}),
    })
    // 契约：以宿主返回值为准持久化；请求 ID 只是预生成身份。
    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      throw new HubError('session-id-missing', '宿主未返回会话 ID', { status: 500 })
    }
    if (nonEmptyString(title)) {
      await this.sessionController.rename({ sessionId: actualSessionId, title: title.trim() })
    }
    await this.sessionPersistence.flush()
    const readOnlyEnforced = await this.#enforceSandboxMode(actualSessionId, sandboxMode)
    return {
      sessionId: actualSessionId,
      workspaceId: workspace.id,
      sandboxMode,
      readOnlyEnforced,
    }
  }

  /**
   * 投递一轮 prompt：requestId 用于把回报关联回执行尝试。
   * 只返回宿主是否接纳（accepted），不把接纳当作完成。
   * @param {{ sessionId: string, requestId: string, mode?: 'queue' | 'steer', content: any[] }} request
   */
  async prompt({ sessionId, requestId, mode = 'queue', content } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(sessionId)) throw new HubError('session-required', 'prompt 需要 sessionId', { status: 500 })
    if (!nonEmptyString(requestId)) {
      throw new HubError('request-id-required', 'prompt 需要确定性 requestId', { status: 500 })
    }
    if (!Array.isArray(content) || content.length === 0) {
      throw new HubError('content-required', 'prompt 需要 content', { status: 500 })
    }
    const pending = { sessionId, requestId, turn: null, confirmed: false }
    this.pending.set(pendingKey(sessionId, requestId), pending)
    const signal =
      this.promptTimeoutMs > 0 ? AbortSignal.timeout(this.promptTimeoutMs) : new AbortController().signal
    try {
      const value = await this.sessionController.prompt({ sessionId, requestId, mode, content }, signal)
      return value ?? { accepted: true }
    } catch (error) {
      if (this.pending.get(pendingKey(sessionId, requestId)) === pending) {
        this.pending.delete(pendingKey(sessionId, requestId))
      }
      throw error
    }
  }

  /**
   * 只读核查一条投递在宿主会话日志中的证据（票 17 恢复用）。
   *
   * 只读取权威持久化记录，不调用模型、不重放命令：
   * - `sessionAlive`：宿主是否仍有该会话；
   * - `requestPresent` / `userMessageSeen`：会话日志里是否有该 `requestId` 的 user/message；
   * - `turnCompleted`：该请求之后是否有 turn/end；
   * - `assistantText`：最后一条 assistant 文本（恢复流程据此解析 `followup-ack`）。
   *
   * 返回 `null` 表示无法核查（缺少持久化服务、读取接口不可用）；调用方必须按
   * 「无法判定」处理，不得据此重投。
   * @param {{ sessionId: string, requestId: string }} request
   * @returns {Promise<object | null>}
   */
  async inspectDelivery({ sessionId, requestId } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(sessionId) || !nonEmptyString(requestId)) return null
    const persistence = this.sessionPersistence
    if (!persistence || typeof persistence.stat !== 'function') return null
    // 没有只读会话日志能力时不能把「读不到」当成「没投递」，必须返回无法核查。
    if (typeof persistence.open !== 'function') return null
    let stored
    try {
      stored = await persistence.stat(sessionId)
    } catch {
      return null
    }
    if (!stored) {
      return {
        sessionAlive: false,
        requestPresent: false,
        userMessageSeen: false,
        turnCompleted: false,
        assistantText: '',
        basis: { source: 'session-log', reason: 'session-missing' },
      }
    }
    let events
    try {
      if (typeof persistence.flush === 'function') await persistence.flush()
      events = await this.#readEvents(sessionId)
    } catch {
      return null
    }
    let requestIndex = -1
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]
      if (event?.type === 'user/message' && event.data?.source?.rpcId === requestId) requestIndex = index
    }
    let turnCompleted = false
    if (requestIndex >= 0) {
      for (let index = requestIndex + 1; index < events.length; index += 1) {
        if (events[index]?.type === 'turn/end') {
          turnCompleted = true
          break
        }
      }
    }
    return {
      sessionAlive: true,
      requestPresent: requestIndex >= 0,
      userMessageSeen: requestIndex >= 0,
      turnCompleted,
      assistantText: lastAssistantText(events),
      basis: { source: 'session-log', events: events.length, requestIndex },
    }
  }

  /** 等待所有在途的回合结束处理（测试用；正常路径由事件驱动）。 */
  async whenIdle() {    while (this.inflight.size > 0) {
      await Promise.allSettled([...this.inflight])
    }
  }

  // ------------------------------------------------------------ 停止端口（票 13）

  /**
   * 请求取消一个活动会话。宿主返回 `accepted` 只表示取消已请求，不表示已停止；
   * 冷会话返回 `session/not-found`（没有活动 Agent），子 agent ownership 会被拒绝。
   * @param {{ sessionId: string }} request
   * @returns {Promise<{ accepted: boolean, code?: string, message?: string }>}
   */
  async cancelSession({ sessionId } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(sessionId)) {
      throw new HubError('session-required', 'cancelSession 需要 sessionId', { status: 500 })
    }
    if (typeof this.sessionController.cancel !== 'function') {
      return { accepted: false, code: 'host-cancel-unavailable', message: '宿主 sessionController 没有 cancel' }
    }
    try {
      const value = await this.sessionController.cancel({ sessionId })
      return { accepted: value?.accepted === true }
    } catch (error) {
      return { accepted: false, code: remoteErrorCode(error), message: remoteErrorMessage(error) }
    }
  }

  /**
   * 读取宿主被动状态：是否仍在运行、队列里还有哪些待处理输入、是否有待处理的宿主请求。
   * 冷会话返回 `available:false`（没有活动 Agent，也就没有正在运行的回合）。
   * 宿主签名是 `state(request, signal)`：信号用于取消读取，缺失会抛错（不是可选参数）。
   * @param {{ sessionId: string }} request
   */
  async inspectSession({ sessionId } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(sessionId)) {
      throw new HubError('session-required', 'inspectSession 需要 sessionId', { status: 500 })
    }
    if (typeof this.sessionController.state !== 'function') return { supported: false }
    try {
      const state = await this.sessionController.state({ sessionId }, this.lifetime.signal)
      // 没有活动 Agent 的冷会话：没有正在运行的回合，也没有可读的运行态队列。
      if (state?.active === false) {
        return {
          supported: true,
          available: false,
          cold: true,
          active: false,
          running: false,
          queue: null,
          pendingInput: [],
        }
      }
      return {
        supported: true,
        available: true,
        active: state?.active === true,
        running: state?.running === true,
        queue: Array.isArray(state?.queue)
          ? state.queue.map((item) => ({
              itemId: item?.id ?? null,
              rpcId: item?.rpcId ?? null,
              placement: item?.placement ?? null,
            }))
          : null,
        pendingInput: Array.isArray(state?.pendingInput) ? [...state.pendingInput] : [],
      }
    } catch (error) {
      const code = remoteErrorCode(error)
      if (code === 'session/not-found' || code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        return {
          supported: true,
          available: false,
          cold: true,
          active: false,
          running: false,
          queue: null,
          pendingInput: [],
          code,
        }
      }
      return { supported: true, error: { code, message: remoteErrorMessage(error) } }
    }
  }

  /**
   * 从宿主队列移除一个仍然 pending 的输入（`updateQueue` 的 remove）。
   * 已被消费时会返回 `session/queue-item-not-found`；不能撤销已产生的动作。
   * @param {{ sessionId: string, itemId: string }} request
   */
  async removePendingInput({ sessionId, itemId } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(sessionId) || !nonEmptyString(itemId)) {
      throw new HubError('queue-item-required', 'removePendingInput 需要 sessionId 与 itemId', { status: 500 })
    }
    if (typeof this.sessionController.updateQueue !== 'function') {
      return { accepted: false, code: 'host-queue-removal-unavailable', message: '宿主 sessionController 没有 updateQueue' }
    }
    try {
      const value = await this.sessionController.updateQueue({
        sessionId,
        itemId,
        action: { kind: 'remove' },
      })
      return { accepted: value?.accepted === true }
    } catch (error) {
      return { accepted: false, code: remoteErrorCode(error), message: remoteErrorMessage(error) }
    }
  }

  /**
   * 等待会话空闲，用于“取消后短时间内收敛”的可选核实加速；超时不是停止证据。
   * 宿主签名是 `wait(request, signal)`；宿主自身处理 `timeoutMs`，信号只负责取消这次等待
   * （网关卸载时），不会取消会话执行。
   * @param {{ sessionId: string, timeoutMs?: number }} request
   */
  async waitForSessionIdle({ sessionId, timeoutMs = 0 } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(sessionId)) {
      throw new HubError('session-required', 'waitForSessionIdle 需要 sessionId', { status: 500 })
    }
    if (typeof this.sessionController.wait !== 'function') return { supported: false }
    try {
      const value = await this.sessionController.wait(
        timeoutMs > 0 ? { sessionId, timeoutMs } : { sessionId },
        this.lifetime.signal,
      )
      return { supported: true, reason: value?.reason ?? 'timeout', state: value?.state ?? null }
    } catch (error) {
      return { supported: true, reason: 'timeout', code: remoteErrorCode(error), message: remoteErrorMessage(error) }
    }
  }

  /**
   * 核查会话拥有的后台任务与子会话是否仍在运行。
   * - 后台任务来自宿主 `ctx.jobs.list(owner)`（仅该会话拥有的未结束任务）；
   * - 子会话来自宿主 `ctx.subagents.listDescendants(rootSessionId)` 的 `activity`。
   * 缺少对应宿主服务时 `supported` 如实为 false，由服务层保持“核实中”。
   * @param {{ sessionId: string }} request
   */
  async inspectBackground({ sessionId } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(sessionId)) {
      throw new HubError('session-required', 'inspectBackground 需要 sessionId', { status: 500 })
    }
    const jobsPort = this.#optionalService('jobs')
    const subagentsPort = this.#optionalService('subagents')
    const result = {
      supported: { jobs: Boolean(jobsPort && typeof jobsPort.list === 'function'), subagents: Boolean(subagentsPort && typeof subagentsPort.listDescendants === 'function') },
      jobs: [],
      subagents: [],
      errors: [],
    }
    if (result.supported.jobs) {
      try {
        const rows = jobsPort.list(sessionId) ?? []
        result.jobs = rows
          .filter((job) => job?.owner === sessionId && (job.status === 'running' || job.status === 'stopping'))
          .map((job) => ({
            id: job.id,
            kind: job.kind ?? null,
            label: job.label ?? null,
            status: job.status,
          }))
      } catch (error) {
        result.errors.push({ code: 'jobs-inspection-failed', message: remoteErrorMessage(error) })
      }
    }
    if (result.supported.subagents) {
      try {
        const rows = await subagentsPort.listDescendants(sessionId, this.lifetime.signal)
        result.subagents = (Array.isArray(rows) ? rows : [])
          .filter((row) => row?.kind === 'child' && row.activity === 'running')
          .map((row) => ({
            sessionId: row.id,
            activity: row.activity ?? null,
            depth: row.depth ?? null,
            path: row.path ?? null,
          }))
      } catch (error) {
        result.errors.push({ code: 'subagents-inspection-failed', message: remoteErrorMessage(error) })
      }
    }
    return result
  }

  /**
   * 处置后台任务与子会话：杀掉该会话拥有的运行中后台任务，并中断运行中的子会话。
   * 只处置核查到的运行项；失败项如实返回，不代表已停止。
   * @param {{ sessionId: string }} request
   */
  async cancelBackground({ sessionId } = {}) {
    this.#assertAlive()
    if (!nonEmptyString(sessionId)) {
      throw new HubError('session-required', 'cancelBackground 需要 sessionId', { status: 500 })
    }
    const result = {
      jobs: { killed: [], failed: [] },
      subagents: { interrupted: [], failed: [] },
    }
    const jobsPort = this.#optionalService('jobs')
    const subagentsPort = this.#optionalService('subagents')
    if (jobsPort && typeof jobsPort.kill === 'function') {
      try {
        const rows = (jobsPort.list(sessionId) ?? []).filter(
          (job) => job?.owner === sessionId && (job.status === 'running' || job.status === 'stopping'),
        )
        for (const job of rows) {
          try {
            jobsPort.kill(job.id, sessionId, 'task stopped by user')
            result.jobs.killed.push(job.id)
          } catch (error) {
            result.jobs.failed.push({ id: job.id, message: remoteErrorMessage(error) })
          }
        }
      } catch (error) {
        result.jobs.failed.push({ id: null, message: remoteErrorMessage(error) })
      }
    }
    if (subagentsPort && typeof subagentsPort.interrupt === 'function' && typeof subagentsPort.listDescendants === 'function') {
      try {
        const rows = (await subagentsPort.listDescendants(sessionId, this.lifetime.signal)).filter(
          (row) => row?.kind === 'child' && row.activity === 'running',
        )
        for (const row of rows) {
          try {
            subagentsPort.interrupt(row.id, { kind: 'user' })
            result.subagents.interrupted.push(row.id)
          } catch (error) {
            result.subagents.failed.push({ sessionId: row.id, message: remoteErrorMessage(error) })
          }
        }
      } catch (error) {
        result.subagents.failed.push({ sessionId: null, message: remoteErrorMessage(error) })
      }
    }
    return result
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // 卸载清理失败不影响插件退出
      }
    }
    // 取消仍在途的宿主读取（state/wait/listDescendants），避免卸载后继续占用宿主观测。
    this.lifetime.abort()
    this.pending.clear()
    this.currentTurn.clear()
  }

  // ------------------------------------------------------------ 内部

  #assertAlive() {
    if (this.disposed) throw new Error('中枢 Host 网关已释放')
  }

  /** 可选宿主服务按调用时解析（服务可能晚于网关挂载/卸载）。 */
  #optionalService(name) {
    if (typeof this.ctx?.get === 'function') {
      const current = this.ctx.get(name)
      if (current !== undefined) return current
    }
    return this[name] ?? null
  }

  /** 写入 sandbox/mode 并核对；无法核对返回 false（服务层 fail closed）。 */
  async #enforceSandboxMode(sessionId, mode) {
    const wanted = nonEmptyString(mode) ? mode.trim() : 'read-only'
    const session = await this.#resolveSession(sessionId)
    if (!session || typeof session.append !== 'function') return false
    session.append('sandbox/mode', { mode: wanted })
    return this.#verifySandboxMode(session, wanted)
  }

  #verifySandboxMode(session, wanted) {
    if (typeof session.snapshotEvents === 'function') {
      const events = session.snapshotEvents()
      const last = [...events].reverse().find((event) => event?.type === 'sandbox/mode')
      return last?.data?.mode === wanted
    }
    if (typeof this.sandboxPolicy?.resolve === 'function') {
      return this.sandboxPolicy.resolve({ session })?.mode === wanted
    }
    return false
  }

  async #resolveSession(sessionId) {
    if (this.sessions && typeof this.sessions.get === 'function') {
      const attached = this.sessions.get(sessionId)
      if (attached) return attached
    }
    if (typeof this.sessionController.resolveAgent === 'function') {
      const found = await this.sessionController.resolveAgent(sessionId)
      if (found?.agent?.session) return found.agent.session
    }
    return null
  }

  #subscribe() {
    if (typeof this.ctx.on !== 'function') return
    const off = this.ctx.on('session/event', (session, event) => this.#track(session, event))
    if (typeof off === 'function') this.disposers.push(off)
  }

  #track(session, event) {
    if (this.disposed || !event || typeof event !== 'object') return
    const sessionId = session?.id
    if (!nonEmptyString(sessionId)) return
    if (event.type === 'turn/start') {
      this.currentTurn.set(sessionId, event.data?.turn ?? null)
      return
    }
    if (event.type === 'user/message') {
      // 用户消息进入会话即“模型可见”证据：交给服务层判断它是否命中某条补充消息。
      // 真实契约里 `'user/message'` 的事件体就是 `UserMessage` 本身（含 `source.rpcId`），
      // 不是 `{ message, source }` 包装；原实现取 `event.data.message` 会把消息体丢成 null。
      const rpcId = event.data?.source?.rpcId
      if (nonEmptyString(rpcId)) {
        this.#notifySessionEvent(sessionId, {
          type: 'user/message',
          data: { message: event.data ?? null, source: { rpcId }, turn: this.currentTurn.get(sessionId) ?? null },
        })
        const pending = this.pending.get(pendingKey(sessionId, rpcId))
        if (pending) {
          pending.confirmed = true
          pending.turn = this.currentTurn.get(sessionId) ?? pending.turn
        }
      }
      return
    }
    if (event.type !== 'turn/end') return
    const turn = event.data?.turn ?? null
    // 同一会话可能同时有分析请求与补充消息在途：逐个按 turn 关联回报。
    const finished = []
    for (const [key, pending] of this.pending) {
      if (pending.sessionId !== sessionId) continue
      if (!pending.confirmed || pending.turn === null || pending.turn !== turn) continue
      this.pending.delete(key)
      finished.push(pending)
    }
    for (const pending of finished) {
      const task = this.#finish(sessionId, pending, event.data)
      this.inflight.add(task)
      void task.then(
        () => this.inflight.delete(task),
        () => this.inflight.delete(task),
      )
    }
  }

  #notifySessionEvent(sessionId, payload) {
    if (!this.onSessionEvent) return
    const task = Promise.resolve()
      .then(() => this.onSessionEvent(sessionId, payload))
      .catch(() => {
        // 服务层会把失败写进任务事实；不让事件链抛回宿主。
      })
    this.inflight.add(task)
    void task.then(
      () => this.inflight.delete(task),
      () => this.inflight.delete(task),
    )
  }

  async #finish(sessionId, pending, liveTurnEnd) {
    try {
      // 事件只是触发：先落盘，再按持久化日志取权威结论。
      // 事件完整性前提：flush 后读取的是该会话连续 seq 的完整日志；buildFollowupTurnEvidence
      // 只在该前提下按 turn 归属，任何缺口都返回 null（不给证据），不回退全局文本。
      await this.sessionPersistence.flush()
      const events = await this.#readEvents(sessionId)
      const finalText = lastAssistantText(events)
      const liveTurn = Number.isSafeInteger(liveTurnEnd?.turn) ? liveTurnEnd.turn : null
      // 确认 live end.turn 与 pending.turn 一致；不一致/缺失一律不给证据。
      // 证据构造失败只影响该附加字段，不得改变既有 finalText/reason 路径。
      let followupTurnEvidence = null
      if (liveTurn !== null && liveTurn === pending.turn) {
        try {
          followupTurnEvidence = buildFollowupTurnEvidence(events, {
            requestId: pending.requestId,
            turn: liveTurn,
            reason: liveTurnEnd?.reason ?? { kind: 'unknown' },
          })
        } catch {
          followupTurnEvidence = null
        }
      }
      await this.#emit(
        sessionId,
        pending.requestId,
        liveTurnEnd?.reason ?? { kind: 'unknown' },
        finalText,
        followupTurnEvidence === null ? {} : { followupTurnEvidence },
      )
    } catch (error) {
      await this.#emit(sessionId, pending.requestId, { kind: 'interrupted' }, '', {
        error: String(error?.message ?? error),
      })
    }
  }

  async #emit(sessionId, requestId, reason, finalText, extra = {}) {
    if (!this.onTurnEnd) return
    try {
      await this.onTurnEnd(sessionId, { requestId, reason, finalText, ...extra })
    } catch {
      // 服务层会把失败写进任务事实；不让事件链抛回宿主。
    }
  }

  async #readEvents(sessionId) {
    if (!this.sessionPersistence || typeof this.sessionPersistence.open !== 'function') return []
    const handle = await this.sessionPersistence.open(sessionId, 'read')
    try {
      const result = await handle.read()
      return Array.isArray(result?.events) ? result.events : []
    } finally {
      await handle.close?.()
    }
  }
}

function realpathOrSelf(path) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** 宿主 RemoteError 的稳定错误码（部分实现放在 data.code）。 */
function remoteErrorCode(error) {
  if (typeof error?.code === 'string' && error.code.trim() !== '') return error.code.trim()
  if (typeof error?.data?.code === 'string' && error.data.code.trim() !== '') return error.data.code.trim()
  return 'unknown-error'
}

function remoteErrorMessage(error) {
  return String(error?.message ?? error)
}

/**
 * 创建真实 Host 网关（调用方负责 dispose）。
 * @param {any} ctx
 * @param {{ config?: object, onTurnEnd?: Function }} [options]
 * @returns {HostSessionGateway}
 */
export function createHostGateway(ctx, options = {}) {
  return new HostSessionGateway({ ctx, ...options })
}
