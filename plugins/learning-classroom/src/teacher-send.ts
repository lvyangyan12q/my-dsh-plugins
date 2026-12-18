import { teacherSessionSource, type SessionsLike } from './session-zone.tsx'
import type { ClassroomClient } from './classroom-client.ts'
import type { ClassroomSpaceView, ClassroomView } from './contract.ts'

interface NativeBinding {
  sessionId: string
  session: {
    sessionId: string
    getSnapshot(): { openState: string; removed?: boolean; openError?: { message: string } | null }
    prompt(parts: { type: 'text'; text: string }[], mode: 'queue', signal: AbortSignal):
      Promise<{ ok: true } | { ok: false; error: { message: string } }>
  }
}

const unbound = new Map<string, string>()

export async function sendTeacherPrompt(options: {
  sessions?: SessionsLike
  space: ClassroomSpaceView
  client: ClassroomClient
  text: string
  signal: AbortSignal
  onView?: (view: ClassroomView) => void
}) {
  const { sessions, space, client, text, signal } = options
  if (!sessions || !space.cwd) throw new Error('老师会话或主题目录不可用')
  signal.throwIfAborted()
  let sessionId = space.sessionId
  if (!sessionId) {
    sessionId = unbound.get(space.id) ?? await sessions.create({ cwd: space.cwd, agentPreset: 'standard' })
    unbound.set(space.id, sessionId)
    const view = await client.command({ action: 'session-open', spaceId: space.id, sessionId })
    if (view.spaces.find(row => row.id === space.id)?.sessionId !== sessionId) throw new Error('老师会话绑定已改变')
    unbound.delete(space.id)
    signal.throwIfAborted()
    options.onView?.(view)
  }
  const ref = sessions.retain(sessionId, { source: teacherSessionSource })
  try {
    await ref.ready
    signal.throwIfAborted()
    const binding = ref.binding as NativeBinding | undefined
    if (ref.sessionId !== sessionId || binding?.sessionId !== sessionId || binding.session.sessionId !== sessionId) {
      throw new Error('老师会话身份已改变')
    }
    const snapshot = binding.session.getSnapshot()
    if (snapshot.openState !== 'open' || snapshot.removed) throw new Error(snapshot.openError?.message || '无法打开老师会话')
    const result = await binding.session.prompt([{ type: 'text', text }], 'queue', signal)
    if (!result.ok) throw new Error(result.error.message)
  } finally {
    ref.release()
  }
}
