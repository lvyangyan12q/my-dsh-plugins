import type { CoursePlan } from './course-plan.ts'
import { classroomErrorCode } from './classroom-client.ts'

export interface RequestTicket {
  readonly epoch: number
  readonly signal: AbortSignal
  isCurrent(): boolean
}

export interface RequestGuard {
  begin(): RequestTicket
  stop(): void
  close(): void
  finish(epoch: number): void
  isActive(): boolean
}

/**
 * Coordinates in-flight asynchronous requests with a monotonic epoch token.
 * Provides synchronous double-click protection and fences late responses after
 * stop, close (unmount), or a newer request.
 */
export function createRequestGuard(): RequestGuard {
  let epoch = 0
  let active = false
  let controller: AbortController | undefined

  const invalidate = () => {
    epoch += 1
    active = false
    controller?.abort()
    controller = undefined
  }

  return {
    begin(): RequestTicket {
      controller?.abort()
      epoch += 1
      const ticketEpoch = epoch
      const next = new AbortController()
      controller = next
      active = true
      return {
        epoch: ticketEpoch,
        signal: next.signal,
        isCurrent: () => epoch === ticketEpoch && !next.signal.aborted,
      }
    },
    stop: invalidate,
    close: invalidate,
    finish(ticketEpoch: number) {
      if (epoch === ticketEpoch) {
        active = false
        controller = undefined
      }
    },
    isActive: () => active,
  }
}

/**
 * Reject stale plan results so an older plan requestId or lower version can
 * never overwrite the current draft or jump lessons.
 */
export function canApplyPlanResult(current: CoursePlan | null, incoming: CoursePlan | null): boolean {
  if (!incoming) return current === null
  if (!current) return true
  if (incoming.spaceId !== current.spaceId) return false
  if (current.status === 'draft') {
    if (incoming.status === 'pending') return false
    if (incoming.requestId !== current.requestId) return false
    if (incoming.version < current.version) return false
  }
  return true
}

export type RecoveryErrorKind =
  | 'network'
  | 'approval-denied'
  | 'session-unavailable'
  | 'bind-failed'
  | 'conflict'
  | 'generic'

export interface RecoveryNotice {
  kind: RecoveryErrorKind
  title: string
  message: string
  retryLabel: string
}

/**
 * Map thrown errors from HTTP, native session, and teacher approval flows into
 * actionable recovery guidance that preserves drafts and history.
 */
export function classifyRecoveryError(cause: unknown): RecoveryNotice {
  const code = classroomErrorCode(cause)
  const rawMessage = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '操作未完成'
  const lower = rawMessage.toLowerCase()

  if (code === 'approval-denied' || /拒绝审批|已拒绝|approval.?denied|permission.?denied|rejected/.test(lower)) {
    return {
      kind: 'approval-denied',
      title: '审批已拒绝',
      message: `${rawMessage}（已保留原始草稿与历史记录，不会自动重发。）`,
      retryLabel: '保留草稿，重新发起',
    }
  }

  if (code === 'session-bind-failed') {
    return {
      kind: 'bind-failed',
      title: '老师会话绑定失败',
      message: `${rawMessage}（已保留当前草稿与历史，重试绑定会复用原会话。）`,
      retryLabel: '重试绑定会话',
    }
  }

  if (code === 'session-unavailable' || code === 'session-unbound') {
    return {
      kind: 'session-unavailable',
      title: '老师会话不可用',
      message: `${rawMessage}（已保留当前草稿与历史，请重新绑定或检查会话状态。）`,
      retryLabel: '重试绑定会话',
    }
  }

  if (
    code === 'lesson-conflict'
    || code === 'plan-conflict'
    || code === 'lesson-stale'
    || code === 'plan-stale'
  ) {
    return {
      kind: 'conflict',
      title: '课程状态已更新',
      message: `${rawMessage}（为避免覆盖新课，已忽略过期结果。）`,
      retryLabel: '重新读取',
    }
  }

  if (
    cause instanceof TypeError
    || code === 'network'
    || /failed to fetch|network|fetch|断网|timeout|timed out|econn|offline|连接中断|请求结果丢失/.test(lower)
  ) {
    return {
      kind: 'network',
      title: '连接中断或结果未确认',
      message: '网络中断或请求结果未返回。为避免重复发布，不会盲目重发；请先核对原生任务与已发布文件，已有内容仍可阅读。',
      retryLabel: '核对状态',
    }
  }

  return {
    kind: 'generic',
    title: '操作未完成',
    message: rawMessage,
    retryLabel: '重新读取',
  }
}
