/**
 * 中枢通知分级与去重（票 11，执行契约 §9）。
 *
 * - 关键事件才生成通知记录：需要用户决策、失败、停止结果、交付完成；
 * - 普通进度（派发中、分析/审查/实施运行中）只落任务记录，不产生通知、不唤醒中枢；
 * - 通知记录持久化在 `state.notifications`，带稳定去重键 `taskId:type`；
 * - 同一任务同一事件类型在合并窗口内合并为一条（计数累加、保留最新种类与摘要），
 *   因此重复/高频事件不会逐条唤醒中枢模型；窗口按记录时间与当前时间差计算。
 *
 * 通知的“已投递/已确认”状态流转属后续票据；本票只提供待处理记录与恢复包出口。
 */
import { randomUUID } from 'node:crypto'

export const NOTIFICATION_TYPES = Object.freeze(['decision', 'failure', 'delivery', 'stop'])

export const NOTIFICATION_STATUS_PENDING = 'pending'
export const NOTIFICATION_STATUS_ACKNOWLEDGED = 'acknowledged'

export const DEFAULT_NOTIFICATION_MERGE_WINDOW_MS = 15 * 60 * 1000

const MAX_DETAIL = 300
const MAX_TITLE = 120

function truncate(value, max) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** 稳定去重键：同一任务同一事件类型只允许一条待处理通知。 */
export function notificationDedupeKey(taskId, type) {
  return `${taskId}:${type}`
}

/**
 * 在状态草稿上记录一条关键事件通知（合并窗口内去重）。
 * 必须在 `store.mutate` 的草稿上调用，才能与业务状态原子落盘。
 *
 * @param {object} state 状态草稿
 * @param {{ id?: string, taskId: string, attemptId?: string | null, type: string, kind?: string | null,
 *   title?: string | null, detail?: string | null, at: string, mergeWindowMs?: number }} input
 * @returns {{ merged: boolean, notificationId: string }}
 */
export function recordNotification(state, input) {
  const {
    taskId,
    attemptId = null,
    type,
    kind = null,
    title = null,
    detail = null,
    at,
    mergeWindowMs = DEFAULT_NOTIFICATION_MERGE_WINDOW_MS,
  } = input ?? {}
  if (typeof taskId !== 'string' || taskId.trim() === '') {
    throw new Error('recordNotification 需要 taskId')
  }
  if (!NOTIFICATION_TYPES.includes(type)) {
    throw new Error(`recordNotification 不支持的事件类型：${String(type)}`)
  }
  if (typeof at !== 'string' || at.trim() === '') {
    throw new Error('recordNotification 需要记录时间')
  }
  state.notifications ??= {}
  const dedupeKey = notificationDedupeKey(taskId, type)
  const windowMs =
    Number.isFinite(mergeWindowMs) && mergeWindowMs >= 0 ? mergeWindowMs : DEFAULT_NOTIFICATION_MERGE_WINDOW_MS
  const nowMs = Date.parse(at)

  const latestPending = Object.values(state.notifications)
    .filter((item) => item?.dedupeKey === dedupeKey && item.status === NOTIFICATION_STATUS_PENDING)
    .sort((a, b) => String(b.lastAt ?? '').localeCompare(String(a.lastAt ?? '')))
    .at(0)

  if (latestPending) {
    const lastMs = Date.parse(latestPending.lastAt)
    if (Number.isFinite(lastMs) && Number.isFinite(nowMs) && nowMs - lastMs <= windowMs) {
      latestPending.count = (latestPending.count ?? 1) + 1
      latestPending.kind = kind ?? latestPending.kind ?? null
      latestPending.attemptId = attemptId ?? latestPending.attemptId ?? null
      latestPending.title = truncate(title, MAX_TITLE) ?? latestPending.title ?? null
      latestPending.detail = truncate(detail, MAX_DETAIL) ?? latestPending.detail ?? null
      latestPending.lastAt = at
      latestPending.updatedAt = at
      return { merged: true, notificationId: latestPending.id }
    }
  }

  const id = typeof input.id === 'string' && input.id.trim() !== '' ? input.id.trim() : `notification-${randomUUID()}`
  const record = {
    id,
    taskId,
    attemptId,
    type,
    kind: kind ?? null,
    dedupeKey,
    title: truncate(title, MAX_TITLE),
    detail: truncate(detail, MAX_DETAIL),
    status: NOTIFICATION_STATUS_PENDING,
    count: 1,
    firstAt: at,
    lastAt: at,
    createdAt: at,
    updatedAt: at,
  }
  state.notifications[id] = record
  return { merged: false, notificationId: id }
}

function notificationView(record) {
  return {
    id: record.id,
    taskId: record.taskId,
    attemptId: record.attemptId ?? null,
    type: record.type,
    kind: record.kind ?? null,
    dedupeKey: record.dedupeKey ?? notificationDedupeKey(record.taskId, record.type),
    title: record.title ?? null,
    detail: record.detail ?? null,
    status: record.status ?? NOTIFICATION_STATUS_PENDING,
    count: record.count ?? 1,
    firstAt: record.firstAt ?? record.createdAt ?? null,
    lastAt: record.lastAt ?? record.createdAt ?? null,
  }
}

/**
 * 读取通知记录（默认为待处理），按最近时间倒序。
 * @param {object} state 状态快照
 * @param {{ taskId?: string | null, type?: string | null, status?: string | null }} [filter]
 *   `status: null` 表示不过滤；`status: 'pending'`（默认）只返回待处理。
 */
export function listNotifications(state, filter = {}) {
  const { taskId = null, type = null, status = NOTIFICATION_STATUS_PENDING } = filter
  return Object.values(state.notifications ?? {})
    .filter((record) => record && typeof record === 'object')
    .filter((record) => status === null || record.status === status)
    .filter((record) => taskId === null || record.taskId === taskId)
    .filter((record) => type === null || record.type === type)
    .map(notificationView)
    .sort((a, b) => String(b.lastAt ?? '').localeCompare(String(a.lastAt ?? '')))
}
