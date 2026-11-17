/**
 * 停止代次与派发栅栏（票 13，执行契约 §5/§6）。
 *
 * 契约要点：
 * - 停止请求先**持久**推进 `stop_epoch` 并把任务标记 `stopping`，此后禁止任何新派发；
 * - 旧代次的迟到结果不得恢复任务、不得触发审查/复盘；
 * - 三种停止结果状态：`stopping`（仍在收敛）、`stopped`（有停止证据）、
 *   `stop_failed`（无法确认）。三者都是派发栅栏，只有显式 `resumeTask` 才解除。
 *
 * 本模块只放纯函数与常量，便于在 hub/implementation/followup 三个服务里复用同一套判定。
 */
import { ConflictError } from './errors.js'

/** 停止结果状态（与任务状态同名，避免两套映射）。 */
export const STOP_STATUSES = Object.freeze(['stopping', 'stopped', 'stop_failed'])

/** 生效中的停止栅栏：这三种状态都禁止新派发。 */
export const STOP_FENCE_STATUSES = Object.freeze(['stopping', 'stopped', 'stop_failed'])

/** 停止结果对应的派发拒绝错误码（即 HTTP 契约）。 */
export const STOP_DISPATCH_ERROR_CODES = Object.freeze({
  stopping: 'task-stopping',
  stopped: 'task-stopped',
  stop_failed: 'task-stop-failed',
})

/** 任务处于停止栅栏时的任务状态。 */
export function isStopFenced(task) {
  if (!task || typeof task !== 'object') return false
  if (STOP_FENCE_STATUSES.includes(task.status)) return true
  return task.stop?.fence === true && STOP_FENCE_STATUSES.includes(task.stop?.status)
}

/** 当前停止代次（单调递增；没有停止记录时为 0）。 */
export function currentStopEpoch(task) {
  const value = task?.stopEpoch ?? task?.stop?.stopEpoch ?? 0
  return Number.isInteger(value) && value > 0 ? value : 0
}

/** 任务上的停止记录（没有或形状不对时为 null）。 */
export function stopRecord(task) {
  return task && typeof task.stop === 'object' && task.stop !== null ? task.stop : null
}

/** 栅栏对应的稳定错误码；未受栅栏时返回 null。 */
export function stopFenceCode(task) {
  if (!isStopFenced(task)) return null
  const status = STOP_FENCE_STATUSES.includes(task.status) ? task.status : task.stop?.status
  return STOP_DISPATCH_ERROR_CODES[status] ?? 'task-stop-fenced'
}

/**
 * 派发栅栏：分析、补充、实施、审查等任何新派发都必须先过这里。
 * 抛 409（带 taskId / status / stopEpoch / action），模型不能靠文本绕过。
 * @param {object} task 任务记录（存储快照或草稿）
 * @param {{ action?: string }} [options]
 */
export function assertDispatchAllowed(task, { action = 'dispatch' } = {}) {
  if (!isStopFenced(task)) return
  const code = stopFenceCode(task)
  throw new ConflictError(code, '任务处于停止状态，禁止新的派发；需先完成停止核实或显式恢复任务', {
    details: {
      taskId: task?.id ?? null,
      status: task?.status ?? null,
      stopStatus: task?.stop?.status ?? null,
      stopEpoch: currentStopEpoch(task),
      action,
    },
  })
}

/**
 * 尝试是否属于当前停止代次。派发时在尝试上记录 `stopEpoch`；
 * 停止推进代次后，旧尝试的迟到报告只进历史（契约 §4/§6）。
 */
export function isAttemptEpochCurrent(task, attempt) {
  const attemptEpoch = Number.isInteger(attempt?.stopEpoch) ? attempt.stopEpoch : 0
  return attemptEpoch === currentStopEpoch(task)
}
