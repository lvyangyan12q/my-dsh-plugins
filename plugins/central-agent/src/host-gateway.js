/**
 * 真实 DSH Host 适配器：把中枢的会话端口接到宿主服务。
 *
 * 依赖（按当前 DSH 源码签名）：
 * - `workspaceRegistry.create(path)`：canonical realpath，同一路径幂等复用。
 * - `sessionController.create({ workspaceId, sessionId? })`：返回实际会话 ID；
 *   宿主返回值与请求值不同时以返回值为准（不重试、不静默替换）。
 * - `sessionController.rename/prompt`：prompt 用宿主返回的 sessionId 投递。
 * - `sessionPersistence.stat/flush/open(id,'read')`：预检、落盘、权威重读。
 * - `sessions` / `sandboxPolicy`：写入 `sandbox/mode` 并核对 read-only 生效；
 *   无法核对时返回 `readOnlyEnforced:false`，由服务层 fail closed。
 *
 * 安全说明：真实 sandbox 强制边界依赖宿主实现；本适配器只承诺“无法确认即未确认”，
 * 不把提示词当作权限边界。取消/停止、队列残留处理不在本票范围。
 */
import { realpathSync } from 'node:fs'
import { isAbsolute, sep } from 'node:path'
import { HubError } from './errors.js'

export const REQUIRED_HOST_SERVICES = ['sessionController', 'workspaceRegistry', 'sessionPersistence']
export const OPTIONAL_HOST_SERVICES = ['sessions', 'sandboxPolicy', 'agentPresets', 'profileContext']

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''
const pendingKey = (sessionId, requestId) => `${sessionId}\u0000${requestId}`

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

/** 从会话事件里取最后一条 assistant 文本（报告解析的唯一输入）。 */
export function lastAssistantText(events) {
  if (!Array.isArray(events)) return ''
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'assistant/message') continue
    const content = event.data?.message?.content ?? event.data?.content
    if (!Array.isArray(content)) continue
    const text = content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (text !== '') return text
  }
  return ''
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
    this.pending.clear()
    this.currentTurn.clear()
  }

  // ------------------------------------------------------------ 内部

  #assertAlive() {
    if (this.disposed) throw new Error('中枢 Host 网关已释放')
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
      const rpcId = event.data?.source?.rpcId
      if (nonEmptyString(rpcId)) {
        this.#notifySessionEvent(sessionId, {
          type: 'user/message',
          data: { message: event.data?.message ?? null, source: { rpcId }, turn: this.currentTurn.get(sessionId) ?? null },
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
      await this.sessionPersistence.flush()
      const events = await this.#readEvents(sessionId)
      const finalText = lastAssistantText(events)
      await this.#emit(sessionId, pending.requestId, liveTurnEnd?.reason ?? { kind: 'unknown' }, finalText)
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

/**
 * 创建真实 Host 网关（调用方负责 dispose）。
 * @param {any} ctx
 * @param {{ config?: object, onTurnEnd?: Function }} [options]
 * @returns {HostSessionGateway}
 */
export function createHostGateway(ctx, options = {}) {
  return new HostSessionGateway({ ctx, ...options })
}
