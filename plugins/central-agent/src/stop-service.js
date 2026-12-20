/**
 * 停止任务并核实结果（票 13，执行契约 §5）。
 *
 * 公开边界由 hub-service 暴露：`stopTask` / `verifyStop` / `resumeTask`。本模块只做
 * 停止语义与端口编排，不组装任务视图。
 *
 * 停止分三步，顺序不可交换：
 * 1. **持久栅栏**：在同一个串行化写事务里推进 `stopEpoch`、把任务标记 `stopping`、
 *    把活动尝试标记 `stopping`，此后任何新派发都会被 `stop-epoch.assertDispatchAllowed` 拒绝；
 * 2. **尽力取消并处置残留**：对活动尝试的宿主会话发起 cancel（`accepted` 只记为取消已请求），
 *    显式移除宿主队列里的待处理输入（移除不了就标记消息 `superseded`），
 *    并核查/处置该会话拥有的后台任务与子会话；
 * 3. **核实后如实落结果**：`stopped`（有停止证据）、`stopping`（仍在收敛）、
 *    `stop_failed`（无法确认）。`stopping` / `stop_failed` 都可再次核实。
 *
 * 约束：
 * - 不自动回滚；只在结果里报告停止时已产生的 worktree、实施会话、基线等事实；
 * - 停止不复活任何已完成/已交付状态，任何情况下不把任务显示为 `completed`；
 * - `stop_failed` 仍是派发栅栏；只有用户显式 `resumeTask` 才解除栅栏（停止代次不变）；
 * - 停止结果（`stopped` / `stop_failed`）产生关键事件通知，`stopping` 不产生。
 */
import { nonEmptyString } from './util/strings.js'
import { BadRequestError, ConflictError, NotFoundError } from './errors.js'
import { appendHistory } from './history.js'
import { MESSAGE_STATES, advanceMessageRecord, isGradedMessage } from './message-states.js'
import {
  STOP_FENCE_STATUSES,
  STOP_STATUSES,
  currentStopEpoch,
  isStopFenced,
  stopRecord,
} from './stop-epoch.js'
import { assertExpectedHubBinding, normalizeExpectedHubBinding } from './hub-binding.js'

const ACTIVE_ATTEMPT_STATUSES = new Set(['dispatching', 'running', 'processing'])
const INSPECTED_ATTEMPT_STATUSES = new Set([
  'dispatching',
  'running',
  'processing',
  'stopping',
  'stop_failed',
])
const PENDING_MESSAGE_STATUSES = new Set([
  MESSAGE_STATES.SAVED,
  MESSAGE_STATES.ADMITTED,
  MESSAGE_STATES.SEEN,
  MESSAGE_STATES.FAILED,
])
const MAX_REASON = 500
const MAX_NOTE = 1000

function truncate(value, max) {
  if (!nonEmptyString(value)) return null
  const text = value.trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function requireTaskId(taskId) {
  if (!nonEmptyString(taskId)) {
    throw new BadRequestError('task-id-required', '停止任务需要 taskId', { details: { field: 'taskId' } })
  }
  return taskId.trim()
}

function remoteCode(error) {
  if (typeof error?.code === 'string' && error.code.trim() !== '') return error.code.trim()
  if (typeof error?.data?.code === 'string' && error.data.code.trim() !== '') return error.data.code.trim()
  return 'unknown-error'
}

const NOT_LIVE_CODES = new Set(['session/not-found', 'session/not-attached'])

/**
 * @param {object} options
 * @param {object} options.store 任务存储（read/mutate）
 * @param {object} options.gateway 会话网关；停止端口见 hub README（cancelSession/inspectSession/...）
 * @param {object} options.clock 时钟
 * @param {object} options.ids 标识生成（history / notification）
 * @param {(state: object, input: object) => object} [options.notify] 关键事件通知写入器
 */
export class StopCoordinator {
  constructor({ store, gateway, clock, ids, notify = null } = {}) {
    if (!store) throw new Error('StopCoordinator 需要任务存储（store）')
    if (!gateway) throw new Error('StopCoordinator 需要会话网关（gateway）')
    this.store = store
    this.gateway = gateway
    this.clock = clock
    this.ids = ids
    this.notify = typeof notify === 'function' ? notify : null
  }

  // ---------------------------------------------------------------- 停止请求

  /**
   * 请求停止一个任务：持久栅栏 → 取消/处置 → 核实 → 落三态结果。
   * 对已 `stopped` 的任务幂等返回，不推进代次。
   * @param {string} taskId
   * @param {{ reason?: string, by?: string, waitTimeoutMs?: number }} [input]
   * @param {{ expectedHubBinding?: object | null }} [options] 中枢门面传入的绑定 guard
   *   （命令接纳线性化点）。`options` 本身为 `null`/`undefined` 或未给 `expectedHubBinding`
   *   均为 legacy/HTTP 路径（不启用 guard）；只有**显式** `expectedHubBinding: null`
   *   或畸形值才 fail closed。
   */
  async requestStop(taskId, input = {}, options = {}) {
    const id = requireTaskId(taskId)
    // 显式 null/畸形 expected 必须在任何 store/gateway 副作用之前 fail closed。
    const expectedHubBinding = normalizeExpectedHubBinding(options?.expectedHubBinding)
    const reason = truncate(input.reason, MAX_REASON)
    const by = truncate(input.by, 120)
    const waitTimeoutMs =
      Number.isInteger(input.waitTimeoutMs) && input.waitTimeoutMs > 0 ? input.waitTimeoutMs : 0
    const state = await this.store.read()
    const task = state.tasks[id]
    if (!task) throw new NotFoundError('task-not-found', `未知任务：${id}`)
    if (task.status === 'completed') {
      throw new ConflictError('task-not-stoppable', '已完成的任务不能再停止', {
        details: { taskId: id, status: task.status },
      })
    }
    if (stopRecord(task)?.status === 'stopped') {
      return { outcome: 'stopped', taskId: id, stop: structuredClone(stopRecord(task)), idempotent: true }
    }

    const requestedAt = this.clock.now()
    let prepared = null
    await this.store.mutate((current) => {
      // 绑定 guard 位于首写事务第一行：通过即命令接纳的线性化点；不一致时整个 mutate
      // reject，不推进 stopEpoch、不写栅栏，也不会有任何 gateway 取消副作用。
      assertExpectedHubBinding(current, id, expectedHubBinding)
      const target = current.tasks[id]
      if (!target) return
      if (target.status === 'completed') return
      if (stopRecord(target)?.status === 'stopped') return
      const previousStop = stopRecord(target)
      const previousStatus =
        previousStop && STOP_STATUSES.includes(previousStop.status)
          ? (previousStop.previousStatus ?? target.status)
          : target.status
      const epoch = currentStopEpoch(target) + 1
      target.stopEpoch = epoch
      target.status = 'stopping'
      target.updatedAt = requestedAt
      target.attention = null
      const attempts = []
      for (const attemptId of target.attemptIds ?? []) {
        const attempt = current.attempts[attemptId]
        if (!attempt) continue
        if (ACTIVE_ATTEMPT_STATUSES.has(attempt.status)) {
          attempt.previousStatus ??= attempt.status
          attempt.status = 'stopping'
          attempt.stoppedUnderEpoch = epoch
        }
        if (INSPECTED_ATTEMPT_STATUSES.has(attempt.status)) {
          attempts.push({
            attemptId: attempt.id,
            sessionId: nonEmptyString(attempt.sessionId) ? attempt.sessionId : null,
            kind: attempt.kind ?? null,
            previousStatus: attempt.previousStatus ?? null,
          })
        }
      }
      target.stop = {
        stopEpoch: epoch,
        status: 'stopping',
        fence: true,
        previousStatus,
        attemptId: target.currentAttemptId ?? null,
        reason,
        requestedBy: by,
        requestedAt,
        cancel: [],
        residual: null,
        verification: null,
        effects: null,
        notifiedAt: null,
        updatedAt: requestedAt,
      }
      appendHistory(current, {
        id: this.#historyId(),
        kind: 'stop-requested',
        taskId: id,
        attemptId: target.currentAttemptId ?? null,
        at: requestedAt,
        summary: reason ?? `stop_epoch=${epoch}`,
      })
      prepared = { epoch, attempts }
    })
    if (!prepared) {
      const next = await this.store.read()
      return {
        outcome: stopRecord(next.tasks[id])?.status ?? 'stopping',
        taskId: id,
        stop: structuredClone(stopRecord(next.tasks[id])),
        idempotent: true,
      }
    }
    return this.#verifyAndFinalize(id, prepared.epoch, prepared.attempts, { waitTimeoutMs })
  }

  // ---------------------------------------------------------------- 再次核实

  /**
   * 再次核实停止：把 `stopping` 推进到 `stopped` / `stop_failed`；
   * 对 `stop_failed` 允许重试核实（宿主恢复后仍可确认停止）。`stopped` 幂等返回。
   * @param {string} taskId
   * @param {{ waitTimeoutMs?: number }} [input]
   * @param {{ expectedHubBinding?: object | null }} [options] 中枢门面传入的绑定 guard；
   *   `options` 本身为 `null`/`undefined` 或未给 `expectedHubBinding` 均为 legacy/HTTP
   *   路径——此时**不做额外写**（不加 no-op mutate）；只有**显式**
   *   `expectedHubBinding: null` 或畸形值才 fail closed。
   */
  async verifyStop(taskId, input = {}, options = {}) {
    const id = requireTaskId(taskId)
    // 显式 null/畸形 expected 必须在任何读写之前 fail closed。
    const expectedHubBinding = normalizeExpectedHubBinding(options?.expectedHubBinding)
    const waitTimeoutMs =
      Number.isInteger(input.waitTimeoutMs) && input.waitTimeoutMs > 0 ? input.waitTimeoutMs : 0
    const state = await this.store.read()
    const task = state.tasks[id]
    if (!task) throw new NotFoundError('task-not-found', `未知任务：${id}`)
    const stop = stopRecord(task)
    if (!stop) {
      throw new ConflictError('task-not-stopping', '任务没有停止记录，无需核实停止', {
        details: { taskId: id, status: task.status },
      })
    }
    if (stop.status === 'stopped') {
      return { outcome: 'stopped', taskId: id, stop: structuredClone(stop), idempotent: true }
    }
    if (!STOP_FENCE_STATUSES.includes(stop.status)) {
      throw new ConflictError('task-not-stopping', '任务不在停止核实状态', {
        details: { taskId: id, status: task.status, stopStatus: stop.status },
      })
    }
    const epoch = currentStopEpoch(task)
    const attempts = []
    for (const attemptId of task.attemptIds ?? []) {
      const attempt = state.attempts[attemptId]
      if (!attempt) continue
      if (!INSPECTED_ATTEMPT_STATUSES.has(attempt.status)) continue
      attempts.push({
        attemptId: attempt.id,
        sessionId: nonEmptyString(attempt.sessionId) ? attempt.sessionId : null,
        kind: attempt.kind ?? null,
        previousStatus: attempt.previousStatus ?? null,
      })
    }
    // 仅中枢门面传入 guard 时做一次“guarded no-op mutate”：把绑定比较线性化到
    // `#verifyAndFinalize` 的任何宿主调用之前；HTTP/legacy（undefined）不额外落盘。
    if (expectedHubBinding !== undefined) {
      await this.store.mutate((current) => {
        assertExpectedHubBinding(current, id, expectedHubBinding)
      })
    }
    return this.#verifyAndFinalize(id, epoch, attempts, { waitTimeoutMs })
  }

  // ---------------------------------------------------------------- 恢复

  /**
   * 显式恢复任务：只解除停止栅栏，**不推进停止代次**、不改已有批准与证据。
   * - 仍在 `stopping`（取消未收敛）时，恢复停止前的任务/尝试状态；
   * - 已确认 `stopped` / `stop_failed` 时，原执行尝试已终止，任务进入 `needs_attention`，
   *   等待用户决定重新派发或放弃（重新派发能力属后续票据）。
   * @param {string} taskId
   * @param {{ by?: string, note?: string }} [input]
   */
  async resumeTask(taskId, input = {}) {
    const id = requireTaskId(taskId)
    const by = truncate(input.by, 120)
    const note = truncate(input.note, MAX_NOTE)
    const state = await this.store.read()
    const task = state.tasks[id]
    if (!task) throw new NotFoundError('task-not-found', `未知任务：${id}`)
    const stop = stopRecord(task)
    if (!stop || !STOP_FENCE_STATUSES.includes(stop.status) || !isStopFenced(task)) {
      throw new ConflictError('task-not-stopped', '任务不在停止状态，无需恢复', {
        details: { taskId: id, status: task.status, stopStatus: stop?.status ?? null },
      })
    }
    const at = this.clock.now()
    const wasStopping = stop.status === 'stopping'
    let restoredStatus = null
    await this.store.mutate((current) => {
      const target = current.tasks[id]
      const currentStop = stopRecord(target)
      if (!currentStop) return
      const epoch = currentStopEpoch(target)
      // 恢复活动尝试：停止只把状态改成 stopping，未终止的尝试按原状态继续。
      let liveAttempt = null
      for (const attemptId of target.attemptIds ?? []) {
        const attempt = current.attempts[attemptId]
        if (!attempt || attempt.status !== 'stopping') continue
        attempt.status = nonEmptyString(attempt.previousStatus) ? attempt.previousStatus : 'running'
        delete attempt.previousStatus
        delete attempt.stoppedUnderEpoch
        attempt.stopEpoch = epoch
        liveAttempt ??= attempt
      }
      currentStop.status = 'resumed'
      currentStop.fence = false
      currentStop.resumedAt = at
      currentStop.resumedBy = by
      currentStop.resumeNote = note
      currentStop.updatedAt = at
      if (liveAttempt) {
        target.status = nonEmptyString(currentStop.previousStatus) ? currentStop.previousStatus : liveAttempt.status
        target.attention = null
        restoredStatus = target.status
      } else if (wasStopping) {
        target.status = nonEmptyString(currentStop.previousStatus) ? currentStop.previousStatus : 'needs_attention'
        target.attention = null
        restoredStatus = target.status
      } else {
        target.status = 'needs_attention'
        target.attention = {
          code: 'resume-after-stopped-attempt',
          message: '停止已确认，原执行尝试不再存活；恢复只解除派发栅栏，需用户决定重新派发或放弃',
          askedAt: at,
        }
        restoredStatus = 'needs_attention'
      }
      target.updatedAt = at
      appendHistory(current, {
        id: this.#historyId(),
        kind: 'stop-resumed',
        taskId: id,
        attemptId: target.currentAttemptId ?? null,
        at,
        summary: note ?? `restored=${restoredStatus}`,
      })
    })
    const next = await this.store.read()
    return {
      outcome: 'resumed',
      taskId: id,
      restoredStatus,
      stop: structuredClone(stopRecord(next.tasks[id])),
    }
  }

  // ---------------------------------------------------------------- 核实与处置

  async #verifyAndFinalize(taskId, epoch, attempts, { waitTimeoutMs = 0 } = {}) {
    const at = this.clock.now()
    const issues = []
    const cancelEntries = []
    const residual = {
      inputs: [],
      supersededMessageIds: [],
      background: {
        checked: false,
        jobs: [],
        subagents: [],
        killed: [],
        interrupted: [],
        unsupported: { jobs: true, subagents: true },
      },
    }
    const evidence = { sessions: [] }

    // 1) 取消活动尝试（accepted 只记为“取消已请求”）。
    const cancellable = []
    for (const target of attempts) {
      if (!target.sessionId) {
        cancelEntries.push({
          attemptId: target.attemptId,
          sessionId: null,
          kind: target.kind,
          requested: false,
          accepted: false,
          code: 'session-not-created',
          message: null,
          at,
        })
        continue
      }
      if (typeof this.gateway.cancelSession !== 'function') {
        issues.push({
          code: 'cancel-unavailable',
          severity: 'fatal',
          sessionId: target.sessionId,
          message: '宿主网关未提供取消端口；无法请求停止活动执行',
        })
        cancelEntries.push({
          attemptId: target.attemptId,
          sessionId: target.sessionId,
          kind: target.kind,
          requested: false,
          accepted: false,
          code: 'host-cancel-unavailable',
          message: null,
          at,
        })
        continue
      }
      let result
      try {
        result = await this.gateway.cancelSession({ sessionId: target.sessionId })
      } catch (error) {
        result = { accepted: false, code: 'cancel-transport-failed', message: String(error?.message ?? error) }
      }
      const accepted = result?.accepted === true
      const code = typeof result?.code === 'string' ? result.code : null
      cancelEntries.push({
        attemptId: target.attemptId,
        sessionId: target.sessionId,
        kind: target.kind,
        requested: accepted,
        accepted,
        code,
        message: result?.message ?? null,
        at,
      })
      const notLive = NOT_LIVE_CODES.has(code)
      if (!accepted && !notLive) {
        issues.push({
          code: code === 'session/agent-busy' ? 'cancel-rejected' : 'cancel-failed',
          severity: 'fatal',
          sessionId: target.sessionId,
          message: `取消请求未被接受（${code ?? 'unknown'}）；不能确认活动执行已停止`,
        })
        continue
      }
      cancellable.push(target)
    }

    // 2) 可选等待宿主收敛（默认不等待：accepted 不是停止完成）。
    if (waitTimeoutMs > 0 && typeof this.gateway.waitForSessionIdle === 'function') {
      for (const target of cancellable) {
        try {
          await this.gateway.waitForSessionIdle({ sessionId: target.sessionId, timeoutMs: waitTimeoutMs })
        } catch {
          // 等待失败由后续状态核查如实反映，不在这里吞掉成“已停止”。
        }
      }
    }

    // 3) 核查会话状态、处置残留待处理输入。
    for (const target of cancellable) {
      const sessionEvidence = {
        attemptId: target.attemptId,
        sessionId: target.sessionId,
        kind: target.kind,
        cancelRequested: true,
        cold: false,
        running: null,
        queueRemaining: null,
        pendingInput: [],
      }
      if (typeof this.gateway.inspectSession !== 'function') {
        issues.push({
          code: 'session-inspection-unavailable',
          severity: 'fatal',
          sessionId: target.sessionId,
          message: '宿主网关未提供会话状态核查端口；无法确认停止',
        })
        evidence.sessions.push(sessionEvidence)
        continue
      }
      let inspection
      try {
        inspection = await this.gateway.inspectSession({ sessionId: target.sessionId })
      } catch (error) {
        inspection = { supported: true, error: { code: 'inspection-threw', message: String(error?.message ?? error) } }
      }
      if (!inspection || inspection.supported === false) {
        issues.push({
          code: 'session-inspection-unavailable',
          severity: 'fatal',
          sessionId: target.sessionId,
          message: '宿主不提供会话状态核查；无法确认停止（accepted 不等于已停止）',
        })
        evidence.sessions.push(sessionEvidence)
        continue
      }
      if (inspection.error) {
        issues.push({
          code: 'session-inspection-failed',
          severity: 'fatal',
          sessionId: target.sessionId,
          message: `读取会话状态失败：${inspection.error.message ?? inspection.error.code ?? 'unknown'}`,
        })
        evidence.sessions.push(sessionEvidence)
        continue
      }
      if (inspection.available === false) {
        // 会话已不在活动 Agent 注册表里：没有正在运行的回合。
        sessionEvidence.cold = true
        sessionEvidence.running = false
        sessionEvidence.queueRemaining = null
        evidence.sessions.push(sessionEvidence)
        continue
      }
      sessionEvidence.running = inspection.running === true
      sessionEvidence.pendingInput = Array.isArray(inspection.pendingInput) ? [...inspection.pendingInput] : []
      if (sessionEvidence.running) {
        issues.push({
          code: 'session-still-running',
          severity: 'residual',
          sessionId: target.sessionId,
          message: '取消已请求，但宿主会话仍在运行；需要再次核实',
        })
      }
      const queue = Array.isArray(inspection.queue) ? inspection.queue : []
      if (queue.length > 0) {
        let removalFailed = false
        for (const item of queue) {
          const itemId = nonEmptyString(item?.itemId) ? item.itemId : null
          if (!itemId || typeof this.gateway.removePendingInput !== 'function') {
            removalFailed = true
            residual.inputs.push({
              attemptId: target.attemptId,
              sessionId: target.sessionId,
              itemId,
              rpcId: item?.rpcId ?? null,
              disposition: 'superseded',
              reason: itemId ? 'host-queue-removal-unavailable' : 'queue-item-id-missing',
            })
            continue
          }
          let removal
          try {
            removal = await this.gateway.removePendingInput({ sessionId: target.sessionId, itemId })
          } catch (error) {
            removal = { accepted: false, code: 'remove-threw', message: String(error?.message ?? error) }
          }
          if (removal?.accepted === true) {
            residual.inputs.push({
              attemptId: target.attemptId,
              sessionId: target.sessionId,
              itemId,
              rpcId: item?.rpcId ?? null,
              disposition: 'removed',
            })
          } else {
            removalFailed = true
            residual.inputs.push({
              attemptId: target.attemptId,
              sessionId: target.sessionId,
              itemId,
              rpcId: item?.rpcId ?? null,
              disposition: 'superseded',
              reason: removal?.code ?? 'host-rejected-removal',
            })
          }
        }
        if (removalFailed) {
          issues.push({
            code: 'residual-input-remaining',
            severity: 'residual',
            sessionId: target.sessionId,
            message: '宿主队列仍有无法移除的待处理输入（已标记消息为 superseded）；需要再次核实',
          })
        }
        // 移除后复检：队列仍有内容说明宿主输入没有被处置掉。
        try {
          const recheck = await this.gateway.inspectSession({ sessionId: target.sessionId })
          const remaining = Array.isArray(recheck?.queue) ? recheck.queue.length : 0
          sessionEvidence.queueRemaining = remaining
          if (remaining > 0 && !removalFailed) {
            issues.push({
              code: 'residual-input-remaining',
              severity: 'residual',
              sessionId: target.sessionId,
              message: '宿主队列在移除后仍有残留输入；需要再次核实',
            })
          }
        } catch {
          sessionEvidence.queueRemaining = null
        }
      } else {
        sessionEvidence.queueRemaining = 0
      }
      if (sessionEvidence.pendingInput.length > 0) {
        issues.push({
          code: 'pending-input-remaining',
          severity: 'residual',
          sessionId: target.sessionId,
          message: `会话仍有待处理宿主请求（${sessionEvidence.pendingInput.join('/')}）；需要用户处理后再核实`,
        })
      }
      evidence.sessions.push(sessionEvidence)
    }

    // 4) 核查并处置后台任务与子会话。
    await this.#disposeBackground(taskId, cancellable, residual, issues, at)

    // 5) 待处理出站消息：停止后一律标记 superseded（迟到的 seen/processed 证据只进历史）。
    const snapshot = await this.store.read()
    for (const message of Object.values(snapshot.messages ?? {})) {
      if (message?.taskId !== taskId) continue
      if (isGradedMessage(message)) {
        if (!PENDING_MESSAGE_STATUSES.has(message.status)) continue
        residual.supersededMessageIds.push(message.id)
        continue
      }
      // 票 09 的旧出站消息只有 accepted 状态；停止后同样不得再当作待处理。
      if (message?.status === 'accepted' || message?.status === 'saved') {
        residual.supersededMessageIds.push(message.id)
      }
    }

    const fatal = issues.filter((issue) => issue.severity === 'fatal')
    const residualIssues = issues.filter((issue) => issue.severity === 'residual')
    const outcome = fatal.length > 0 ? 'stop_failed' : residualIssues.length > 0 ? 'stopping' : 'stopped'
    return this.#finalize(taskId, epoch, {
      outcome,
      issues,
      cancelEntries,
      residual,
      evidence,
      at,
    })
  }

  async #disposeBackground(taskId, targets, residual, issues, at) {
    if (targets.length === 0) {
      residual.background.checked = true
      residual.background.unsupported = { jobs: false, subagents: false }
      return
    }
    let inspected = false
    for (const target of targets) {
      if (typeof this.gateway.inspectBackground !== 'function') {
        issues.push({
          code: 'background-unverifiable',
          severity: 'residual',
          taskId,
          sessionId: target.sessionId,
          message: '宿主网关未提供后台任务/子会话核查端口；无法确认后台是否收敛',
        })
        continue
      }
      let background
      try {
        background = await this.gateway.inspectBackground({ sessionId: target.sessionId })
      } catch (error) {
        issues.push({
          code: 'background-inspection-failed',
          severity: 'fatal',
          taskId,
          sessionId: target.sessionId,
          message: `核查后台任务/子会话失败：${String(error?.message ?? error)}`,
        })
        continue
      }
      if (!background || background.supported === false) {
        issues.push({
          code: 'background-unverifiable',
          severity: 'residual',
          taskId,
          sessionId: target.sessionId,
          message: '宿主不提供后台任务/子会话核查；无法确认后台是否收敛',
        })
        continue
      }
      if (Array.isArray(background.errors) && background.errors.length > 0) {
        issues.push({
          code: 'background-inspection-failed',
          severity: 'fatal',
          taskId,
          sessionId: target.sessionId,
          message: `核查后台任务/子会话失败：${background.errors[0]?.message ?? background.errors[0]?.code ?? 'unknown'}`,
        })
        continue
      }
      inspected = true
      const supported = background.supported ?? {}
      const jobsSupported = supported.jobs !== false
      const subagentsSupported = supported.subagents !== false
      residual.background.unsupported = {
        jobs: residual.background.unsupported.jobs && !jobsSupported,
        subagents: residual.background.unsupported.subagents && !subagentsSupported,
      }
      if (!jobsSupported || !subagentsSupported) {
        issues.push({
          code: 'background-unverifiable',
          severity: 'residual',
          taskId,
          sessionId: target.sessionId,
          message: '宿主未提供完整的后台任务/子会话核查能力；无法确认后台是否收敛',
        })
      }
      const runningJobs = (background.jobs ?? []).filter(
        (job) => job?.status === 'running' || job?.status === 'stopping',
      )
      const runningSubagents = (background.subagents ?? []).filter((child) => child?.activity === 'running')
      if (runningJobs.length > 0 || runningSubagents.length > 0) {
        let disposed = { jobs: { killed: [], failed: [] }, subagents: { interrupted: [], failed: [] } }
        if (typeof this.gateway.cancelBackground === 'function') {
          try {
            disposed = await this.gateway.cancelBackground({ sessionId: target.sessionId })
          } catch (error) {
            issues.push({
              code: 'background-cancel-failed',
              severity: 'residual',
              taskId,
              sessionId: target.sessionId,
              message: `处置后台任务/子会话失败：${String(error?.message ?? error)}`,
            })
          }
        } else {
          issues.push({
            code: 'background-cancel-unavailable',
            severity: 'residual',
            taskId,
            sessionId: target.sessionId,
            message: '宿主未提供后台任务/子会话处置端口；后台操作仍在运行',
          })
        }
        residual.background.killed.push(...(disposed?.jobs?.killed ?? []))
        residual.background.interrupted.push(...(disposed?.subagents?.interrupted ?? []))
        // 处置后复检，仍在运行的不算停止证据。
        let recheck = null
        try {
          recheck = await this.gateway.inspectBackground({ sessionId: target.sessionId })
        } catch {
          recheck = null
        }
        if (!recheck || recheck.supported === false) {
          issues.push({
            code: 'background-unverifiable',
            severity: 'residual',
            taskId,
            sessionId: target.sessionId,
            message: '处置后无法复检后台任务/子会话；需要再次核实',
          })
        } else {
          background = recheck
        }
      }
      const finalJobs = (background.jobs ?? []).map((job) => ({ id: job.id, status: job.status }))
      const finalSubagents = (background.subagents ?? []).map((child) => ({
        sessionId: child.sessionId,
        activity: child.activity,
      }))
      residual.background.jobs.push(...finalJobs)
      residual.background.subagents.push(...finalSubagents)
      const stillRunningJobs = finalJobs.filter((job) => job.status === 'running' || job.status === 'stopping')
      const stillRunningSubagents = finalSubagents.filter((child) => child.activity === 'running')
      if (stillRunningJobs.length > 0 || stillRunningSubagents.length > 0) {
        issues.push({
          code: 'background-running',
          severity: 'residual',
          taskId,
          sessionId: target.sessionId,
          message: '后台任务或子会话仍在运行；需要再次核实',
        })
      }
    }
    residual.background.checked = inspected
  }

  async #finalize(taskId, epoch, report) {
    const at = report.at ?? this.clock.now()
    const outcome = report.outcome
    let recorded = true
    await this.store.mutate((state) => {
      const task = state.tasks?.[taskId]
      if (!task) {
        recorded = false
        return
      }
      // 代次不一致说明有更新的停止请求/恢复：旧核实的结论只进历史。
      if (currentStopEpoch(task) !== epoch || !stopRecord(task) || stopRecord(task).status === 'resumed') {
        recorded = false
        appendHistory(state, {
          id: this.#historyId(),
          kind: 'stale-stop-verification',
          taskId,
          at,
          summary: `stop_epoch=${epoch} outcome=${outcome}`,
        })
        return
      }
      const stop = stopRecord(task)
      stop.cancel = report.cancelEntries
      stop.residual = report.residual
      stop.verification = {
        outcome,
        checkedAt: at,
        evidence: report.evidence,
        issues: report.issues,
      }
      stop.status = outcome
      stop.fence = true
      stop.updatedAt = at
      task.status = outcome
      task.updatedAt = at
      task.attention =
        outcome === 'stop_failed'
          ? {
              code: 'stop-failed',
              message: summarizeIssues(report.issues) ?? '无法确认所有活动执行已停止',
              askedAt: at,
            }
          : null
      for (const attempt of Object.values(state.attempts ?? {})) {
        if (attempt?.taskId !== taskId) continue
        if (attempt.status !== 'stopping') continue
        if (outcome === 'stopped') {
          attempt.status = 'stopped'
          attempt.endedAt = at
          attempt.error = null
        } else if (outcome === 'stop_failed') {
          attempt.status = 'stop_failed'
          attempt.endedAt = at
          attempt.error = {
            code: 'stop-failed',
            message: summarizeIssues(report.issues) ?? '无法确认停止；不得继续派发',
          }
        }
      }
      // 待处理出站消息标记 superseded：停止后不得再被当作可执行输入。
      for (const messageId of report.residual.supersededMessageIds ?? []) {
        supersedeMessage(state.messages?.[messageId], { at, stopEpoch: epoch })
      }
      // 影响报告在状态与消息落定后生成，如实反映停止时的尝试状态。
      stop.effects = buildEffects(state, task)
      if ((outcome === 'stopped' || outcome === 'stop_failed') && stop.notifiedAt === null) {
        this.notify?.(state, {
          taskId,
          attemptId: stop.attemptId ?? null,
          type: 'stop',
          kind: outcome,
          title: task.title,
          detail: summarizeIssues(report.issues),
          at,
        })
        stop.notifiedAt = at
      }
      appendHistory(state, {
        id: this.#historyId(),
        kind: 'stop-result',
        taskId,
        attemptId: stop.attemptId ?? null,
        at,
        summary: `${outcome}${report.issues.length > 0 ? `: ${summarizeIssues(report.issues)}` : ''}`,
      })
    })
    const state = await this.store.read()
    return {
      outcome,
      taskId,
      recorded,
      stop: structuredClone(stopRecord(state.tasks?.[taskId]) ?? null),
      issues: report.issues,
    }
  }

  #historyId() {
    return typeof this.ids?.history === 'function' ? this.ids.history() : null
  }
}

/** 把待处理消息一次性标记为停止取代（含票 09 的旧 accepted 消息）。 */
function supersedeMessage(message, { at, stopEpoch }) {
  if (!message || typeof message !== 'object') return
  if (message.status === MESSAGE_STATES.SUPERSEDED) return
  if (message.status === MESSAGE_STATES.PROCESSED) return
  message.supersededAt = at
  message.supersededByStopEpoch = stopEpoch
  if (isGradedMessage(message) && PENDING_MESSAGE_STATUSES.has(message.status)) {
    advanceMessageRecord(message, MESSAGE_STATES.SUPERSEDED, {
      at,
      by: 'hub',
      evidence: { kind: 'task-stop', stopEpoch },
    })
    return
  }
  message.status = MESSAGE_STATES.SUPERSEDED
}

/**
 * 停止时已产生的影响（只报告，不执行任何回滚）。
 * worktree / 实施会话 / 基线 / 消息数据来自实施与任务记录；执行会话内部的文件改动与
 * 外部副作用不在本票核查范围（票 18），如实标为未核查。
 */
function buildEffects(state, task) {
  const attempts = (task.attemptIds ?? []).map((id) => state.attempts?.[id]).filter(Boolean)
  const implementationAttempt = attempts.find((attempt) => attempt.kind === 'implementation') ?? null
  const messages = Object.values(state.messages ?? {}).filter((message) => message?.taskId === task.id)
  const delivered = messages.filter((message) =>
    ['accepted', 'admitted', 'seen', 'processed'].includes(message.status),
  ).length
  const superseded = messages.filter((message) => message.status === 'superseded').length
  // 实施模块已有的自报/客观差异只做摘要引用，不触发新的文件核查（票 18 范围）。
  const reviewFact = task.implementationReview ?? null
  const lastRound = Array.isArray(reviewFact?.rounds) ? reviewFact.rounds.at(-1) : null
  const selfReportChanges = Array.isArray(lastRound?.selfReport?.changes) ? lastRound.selfReport.changes : []
  const changedPaths = selfReportChanges
    .map((change) => (typeof change === 'string' ? change : (change?.path ?? change?.file ?? null)))
    .filter((path) => typeof path === 'string' && path.trim() !== '')
    .slice(0, 50)
  const objectiveFiles = Array.isArray(lastRound?.objectiveVerification?.files)
    ? lastRound.objectiveVerification.files
    : []
  return {
    rollback: 'not-performed',
    worktree: task.worktree
      ? {
          path: task.worktree.path ?? null,
          branch: task.worktree.branch ?? null,
          baseCommit: task.worktree.baseCommit ?? null,
          repoPath: task.worktree.repoPath ?? null,
          created: task.worktree.created === true,
          reused: task.worktree.reused === true,
          baselinePolicy: task.worktree.baselinePolicy ?? null,
        }
      : null,
    implementation: task.implementation
      ? {
          attemptId: task.implementation.attemptId ?? null,
          sessionId: task.implementation.sessionId ?? null,
          sandboxMode: task.implementation.sandboxMode ?? null,
          status: implementationAttempt?.status ?? null,
        }
      : implementationAttempt
        ? {
            attemptId: implementationAttempt.id,
            sessionId: implementationAttempt.sessionId ?? null,
            sandboxMode: implementationAttempt.sandboxMode ?? null,
            status: implementationAttempt.status ?? null,
          }
        : null,
    baseline: task.baseline
      ? {
          dirty: task.baseline.dirty === true,
          changeCount: Array.isArray(task.baseline.changes) ? task.baseline.changes.length : 0,
          policy: task.baseline.policy ?? null,
          pending: task.baseline.pending === true,
        }
      : null,
    handoffs: Array.isArray(task.handoffs) ? task.handoffs.length : 0,
    // 票 14 已记录的实施自报与实际差异：停止只引用摘要，不新增 git 读取。
    implementationReview: reviewFact
      ? {
          phase: reviewFact.phase ?? 'implementation',
          round: reviewFact.round ?? 0,
          maxReworks: reviewFact.maxReworks ?? 1,
          status: reviewFact.status ?? null,
          lastVerdict: lastRound?.verdict ?? null,
          selfReportChangeCount: selfReportChanges.length,
          changedPaths,
          objectiveVerification: {
            status: lastRound?.objectiveVerification?.status ?? 'unavailable',
            fileCount: objectiveFiles.length,
          },
          unverifiedCount: Array.isArray(lastRound?.unverified) ? lastRound.unverified.length : 0,
        }
      : null,
    messages: { delivered, superseded },
    externalEffects: {
      known: [],
      unverified: true,
      reason: '中枢不追踪执行会话内部的全部文件改动与外部副作用；中断后的只读核查见票 18 对账，停止本身不回滚',
    },
    notes: '停止不回滚任何已产生的改动；请用户自行决定是否处理 worktree 与外部影响',
  }
}

function summarizeIssues(issues) {
  const list = Array.isArray(issues) ? issues : []
  if (list.length === 0) return null
  return list
    .slice(0, 3)
    .map((issue) => `${issue.code}${issue.message ? `：${issue.message}` : ''}`)
    .join('；')
}
