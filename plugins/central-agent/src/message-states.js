/**
 * 补充消息的状态分级：`saved` → `admitted` → `seen` → `processed`，另有终态
 * `failed` / `superseded`。状态只能按证据推进，不允许跳级或回退（`failed` 允许
 * 重新投递时回到 `admitted`，因为原投递已被宿主明确拒绝、未发生副作用）。
 *
 * 消息记录带 `version` 字段：中枢存储的 state.json 版本仍为 1，新增表按需补齐，
 * 因此旧 state.json 可直接读取；只有带本版本号的消息记录参与补充通道状态机。
 */
import { ConflictError } from './errors.js'

export const MESSAGE_RECORD_VERSION = 1

export const MESSAGE_STATES = Object.freeze({
  SAVED: 'saved',
  ADMITTED: 'admitted',
  SEEN: 'seen',
  PROCESSED: 'processed',
  FAILED: 'failed',
  SUPERSEDED: 'superseded',
})

export const TERMINAL_MESSAGE_STATES = Object.freeze([
  MESSAGE_STATES.PROCESSED,
  MESSAGE_STATES.SUPERSEDED,
])

/** 允许的状态推进（`failed` 只允许重试后进入 `admitted`；停止可把未完成消息标记 `superseded`）。 */
export const MESSAGE_TRANSITIONS = Object.freeze({
  saved: Object.freeze(['admitted', 'failed', 'superseded']),
  admitted: Object.freeze(['seen', 'failed', 'superseded']),
  seen: Object.freeze(['processed', 'failed', 'superseded']),
  processed: Object.freeze([]),
  failed: Object.freeze(['admitted', 'superseded']),
  superseded: Object.freeze([]),
})

export const TIMESTAMP_BY_STATE = Object.freeze({
  admitted: 'admittedAt',
  seen: 'seenAt',
  processed: 'processedAt',
})

const STATE_VALUES = new Set(Object.values(MESSAGE_STATES))

export function isMessageState(value) {
  return STATE_VALUES.has(value)
}

export function isTerminalMessageState(value) {
  return TERMINAL_MESSAGE_STATES.includes(value)
}

export function canTransition(from, to) {
  if (!isMessageState(from) || !isMessageState(to)) return false
  return (MESSAGE_TRANSITIONS[from] ?? []).includes(to)
}

export function assertTransition(from, to, { messageId = null } = {}) {
  if (!canTransition(from, to)) {
    throw new ConflictError('message-state-invalid', `消息状态不能从 ${String(from)} 推进到 ${String(to)}`, {
      details: { messageId, from, to },
    })
  }
}

/**
 * 在消息记录上推进一次状态：写状态、对应时间戳与不可变的证据历史。
 * 调用方负责持久化（一般位于 store.mutate 内）。
 * @param {object} record
 * @param {string} to
 * @param {{ at: string, by?: string, evidence?: object | null }} options
 */
export function advanceMessageRecord(record, to, { at, by = 'host', evidence = null } = {}) {
  const from = record.status
  assertTransition(from, to, { messageId: record.id })
  record.status = to
  const stamp = TIMESTAMP_BY_STATE[to]
  if (stamp) record[stamp] = at
  if (!Array.isArray(record.transitions)) record.transitions = []
  record.transitions.push({ from, to, at, by, evidence: evidence ?? null })
  return record
}

/** 新建补充消息记录（已持久化为 `saved`）。 */
export function createMessageRecord({
  id,
  taskId,
  attemptId,
  sessionId,
  requestId,
  kind,
  messageKind,
  questionId = null,
  summary,
  contentLength,
  contentHash,
  at,
}) {
  return {
    version: MESSAGE_RECORD_VERSION,
    id,
    taskId,
    attemptId,
    sessionId,
    direction: 'outbound',
    kind,
    messageKind,
    questionId,
    status: MESSAGE_STATES.SAVED,
    requestId,
    summary,
    contentLength,
    contentHash,
    deliveryAttempts: 1,
    deliveryClaim: null,
    pendingSeenEvidence: null,
    error: null,
    createdAt: at,
    admittedAt: null,
    seenAt: null,
    processedAt: null,
    failedAt: null,
    transitions: [{ from: null, to: MESSAGE_STATES.SAVED, at, by: 'hub', evidence: null }],
  }
}

/** 该记录是否由本版本状态机管理（旧版出站消息只有 accepted 状态）。 */
export function isGradedMessage(record) {
  return Boolean(record && record.version === MESSAGE_RECORD_VERSION && isMessageState(record.status))
}
