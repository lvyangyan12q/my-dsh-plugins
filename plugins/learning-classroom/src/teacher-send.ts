import { teacherSessionSource, type SessionsLike } from './session-zone.tsx'
import type { ClassroomClient } from './classroom-client.ts'
import type { ClassroomSpaceView, ClassroomView } from './contract.ts'

export type TeacherSendErrorCode =
  | 'session-unavailable'
  | 'session-bind-failed'
  | 'approval-denied'
  | 'prompt-failed'

export class TeacherSendError extends Error {
  constructor(
    readonly code: TeacherSendErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'TeacherSendError'
  }
}

export type TeacherSessionHealth =
  | { status: 'unbound'; message: string }
  | { status: 'unavailable'; message: string }
  | { status: 'open'; message: string }
  | { status: 'busy'; message: string }
  | { status: 'removed'; message: string }
  | { status: 'error'; message: string }

interface NativeBinding {
  sessionId: string
  session: {
    sessionId: string
    getSnapshot(): {
      openState: string
      removed?: boolean
      busy?: boolean
      running?: boolean
      openError?: { message: string } | null
    }
    prompt(parts: { type: 'text'; text: string }[], mode: 'queue', signal: AbortSignal):
      Promise<{ ok: true } | { ok: false; error: { message: string } }>
  }
}

const unbound = new Map<string, string>()

function isApprovalRejection(message: string): boolean {
  return /拒绝审批|已拒绝|approval.?denied|permission.?denied|rejected/i.test(message)
}

async function acquireTeacherSession(
  sessions: SessionsLike,
  sessionId: string,
  signal?: AbortSignal,
): Promise<
  | {
    ok: true
    ref: ReturnType<SessionsLike['retain']>
    session: NativeBinding['session']
    snapshot: ReturnType<NativeBinding['session']['getSnapshot']>
  }
  | {
    ok: false
    status: 'unavailable' | 'error'
    message: string
    aborted?: boolean
  }
> {
  let ref: ReturnType<SessionsLike['retain']> | undefined
  try {
    ref = sessions.retain(sessionId, { source: teacherSessionSource })
    await ref.ready
    if (signal?.aborted) {
      ref.release()
      return { ok: false, status: 'unavailable', message: '已取消核对老师会话。', aborted: true }
    }
    const binding = ref.binding as NativeBinding | undefined
    if (ref.sessionId !== sessionId || binding?.sessionId !== sessionId || binding.session.sessionId !== sessionId) {
      ref.release()
      return { ok: false, status: 'error', message: '老师会话身份已改变，请重新绑定。' }
    }
    return { ok: true, ref, session: binding.session, snapshot: binding.session.getSnapshot() }
  } catch (cause) {
    ref?.release()
    return {
      ok: false,
      status: 'error',
      message: cause instanceof Error ? cause.message : '无法读取老师会话状态。',
    }
  }
}

/**
 * Read-only health check for a space's native teacher session. Never creates a
 * session and never sends a prompt.
 */
export async function inspectTeacherSession(options: {
  sessions?: SessionsLike
  sessionId: string | null | undefined
  signal?: AbortSignal
}): Promise<TeacherSessionHealth> {
  const { sessions, sessionId, signal } = options
  if (!sessionId) {
    return { status: 'unbound', message: '尚未绑定老师会话。' }
  }
  if (!sessions) {
    return { status: 'unavailable', message: '当前环境不可访问老师会话服务。' }
  }
  const acquired = await acquireTeacherSession(sessions, sessionId, signal)
  if (!acquired.ok) {
    return { status: acquired.status, message: acquired.message }
  }
  try {
    const { snapshot } = acquired
    if (snapshot.removed) {
      return { status: 'removed', message: snapshot.openError?.message || '老师会话已被移除或不可用。' }
    }
    if (snapshot.openState !== 'open') {
      return { status: 'unavailable', message: snapshot.openError?.message || '老师会话当前未打开。' }
    }
    if (snapshot.busy || snapshot.running) {
      return { status: 'busy', message: '原生老师任务仍在运行，请等待完成或停止后再操作。' }
    }
    return { status: 'open', message: '老师会话已连接，当前空闲。' }
  } finally {
    acquired.ref.release()
  }
}

export async function sendTeacherPrompt(options: {
  sessions?: SessionsLike
  space: ClassroomSpaceView
  client: ClassroomClient
  text: string
  signal: AbortSignal
  onView?: (view: ClassroomView) => void
}) {
  const { sessions, space, client, text, signal } = options
  if (!sessions || !space.cwd) {
    throw new TeacherSendError('session-unavailable', '老师会话或主题目录不可用')
  }
  signal.throwIfAborted()
  let sessionId = space.sessionId
  if (!sessionId) {
    try {
      sessionId = unbound.get(space.id) ?? await sessions.create({ cwd: space.cwd, agentPreset: 'standard' })
      unbound.set(space.id, sessionId)
      const view = await client.command({ action: 'session-open', spaceId: space.id, sessionId })
      if (view.spaces.find(row => row.id === space.id)?.sessionId !== sessionId) {
        throw new TeacherSendError('session-bind-failed', '老师会话绑定已改变')
      }
      unbound.delete(space.id)
      signal.throwIfAborted()
      options.onView?.(view)
    } catch (cause) {
      if (signal.aborted) throw cause
      if (cause instanceof TeacherSendError) throw cause
      throw new TeacherSendError(
        'session-bind-failed',
        cause instanceof Error ? cause.message : '老师会话绑定失败',
      )
    }
  }
  const acquired = await acquireTeacherSession(sessions, sessionId, signal)
  if (!acquired.ok) {
    if (acquired.aborted) signal.throwIfAborted()
    throw new TeacherSendError('session-unavailable', acquired.message)
  }
  try {
    const { session, snapshot } = acquired
    if (snapshot.openState !== 'open' || snapshot.removed) {
      throw new TeacherSendError('session-unavailable', snapshot.openError?.message || '无法打开老师会话')
    }
    const result = await session.prompt([{ type: 'text', text }], 'queue', signal)
    if (!result.ok) {
      const code: TeacherSendErrorCode = isApprovalRejection(result.error.message) ? 'approval-denied' : 'prompt-failed'
      throw new TeacherSendError(code, result.error.message)
    }
  } finally {
    acquired.ref.release()
  }
}
