/**
 * 测试用 fake DSH Host：只实现 HostSessionGateway 依赖的公开服务与 `session/event`。
 * 记录调用、可脚本化失败，并支持模拟「宿主返回不同会话 ID」「缺少可附加 Session」
 * 「turn/start → user/message(rpcId) → assistant/message → turn/end」。
 * 不 spawn 进程、不接触真实 profile。
 */
let clockSeq = 0
const nextTime = () => 1_700_000_000_000 + clockSeq++

export function createFakeHost({ profileDir = null } = {}) {
  const workspaces = new Map()
  const sessions = new Map()
  const listeners = new Map()
  const calls = { workspaceCreate: [], create: [], rename: [], prompt: [], open: [], flush: 0, stat: [] }
  const behavior = {
    actualSessionId: null, // null = 每次生成 host-session-N
    createThrows: null,
    promptThrows: null,
    exposeSession: true, // false = 宿主没有可附加 Session，read-only 无法验证
    appendSandbox: true, // false = Session 不接收 sandbox/mode
  }
  let workspaceSeq = 0
  let sessionSeq = 0
  let turnSeq = 0

  function ensureSession(sessionId, cwd) {
    if (sessions.has(sessionId)) return sessions.get(sessionId)
    const events = []
    const session = {
      id: sessionId,
      header: { id: sessionId, cwd },
      events,
      append(type, data) {
        if (type === 'sandbox/mode' && !behavior.appendSandbox) return null
        const event = { seq: events.length + 1, time: nextTime(), type, data }
        events.push(event)
        return event
      },
      snapshotEvents() {
        return [...events]
      },
    }
    sessions.set(sessionId, session)
    return session
  }

  const workspaceRegistry = {
    async create(path) {
      calls.workspaceCreate.push(path)
      if (!workspaces.has(path)) {
        workspaces.set(path, { id: `ws-${++workspaceSeq}`, path })
      }
      return workspaces.get(path)
    },
  }

  const sessionController = {
    async create(request) {
      calls.create.push(structuredClone(request))
      if (behavior.createThrows) throw behavior.createThrows
      const workspace = [...workspaces.values()].find((row) => row.id === request.workspaceId)
      const actual = behavior.actualSessionId ?? `host-session-${++sessionSeq}`
      if (behavior.exposeSession) ensureSession(actual, workspace?.path ?? process.cwd())
      return { sessionId: actual, workspaceId: request.workspaceId }
    },
    async rename(request) {
      calls.rename.push(structuredClone(request))
      const session = sessions.get(request.sessionId)
      if (session) session.append('session/title', { title: request.title })
      return { title: request.title }
    },
    async prompt(request, signal) {
      calls.prompt.push({ ...structuredClone(request), signal })
      if (behavior.promptThrows) throw behavior.promptThrows
      return { accepted: true }
    },
    async resolveAgent(sessionId) {
      const session = sessions.get(sessionId)
      return session ? { agent: { session } } : { error: { code: 'session/not-found' } }
    },
  }

  const sessionPersistence = {
    async stat(sessionId) {
      calls.stat.push(sessionId)
      return sessions.has(sessionId) ? { header: { id: sessionId } } : undefined
    },
    async flush() {
      calls.flush += 1
    },
    async open(sessionId) {
      calls.open.push(sessionId)
      const session = sessions.get(sessionId)
      if (!session) throw new Error(`session not found: ${sessionId}`)
      return {
        async read() {
          return { events: session.events.map((event) => structuredClone(event)) }
        },
        async close() {},
      }
    },
  }

  const sandboxPolicy = {
    resolve({ session } = {}) {
      const events = session?.snapshotEvents?.() ?? []
      const last = [...events].reverse().find((event) => event.type === 'sandbox/mode')
      return { mode: last?.data?.mode ?? 'read-only', workspaceRoot: session?.header?.cwd }
    },
  }

  const host = {
    calls,
    behavior,
    sessions,
    on(name, listener) {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {
        const current = listeners.get(name) ?? []
        const index = current.indexOf(listener)
        if (index >= 0) current.splice(index, 1)
      }
    },
    get(name) {
      switch (name) {
        case 'sessionController':
          return sessionController
        case 'workspaceRegistry':
          return workspaceRegistry
        case 'sessionPersistence':
          return sessionPersistence
        case 'sandboxPolicy':
          return sandboxPolicy
        case 'sessions':
          return { get: (sessionId) => sessions.get(sessionId) }
        case 'profileContext':
          return profileDir ? { dir: profileDir } : undefined
        default:
          return undefined
      }
    },
    ensureSession,
    emit(sessionId, type, data) {
      const session = sessions.get(sessionId)
      if (!session) throw new Error(`fake host 没有会话：${sessionId}`)
      const event = { seq: session.events.length + 1, time: nextTime(), type, data }
      session.events.push(event)
      for (const listener of [...(listeners.get('session/event') ?? [])]) listener(session, event)
      return event
    },
    /** 模拟宿主完成一轮：user/message(rpcId) → assistant 文本 → turn/end。 */
    completeTurn(sessionId, requestId, { reason = { kind: 'completed' }, finalText = '' } = {}) {
      const turn = ++turnSeq
      host.emit(sessionId, 'turn/start', { turn })
      host.emit(sessionId, 'user/message', { message: { role: 'user', content: [] }, source: { rpcId: requestId } })
      if (finalText !== '') {
        host.emit(sessionId, 'assistant/message', {
          turn,
          message: { role: 'assistant', content: [{ type: 'text', text: finalText }], source: { kind: 'model' } },
        })
      }
      host.emit(sessionId, 'turn/end', { turn, reason })
      return turn
    },
  }
  return host
}
