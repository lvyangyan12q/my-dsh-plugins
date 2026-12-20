/**
 * 补充要求通道（票 10）：用户对已有任务补充约束、纠正方向或回答执行会话的问题。
 *
 * 设计要点：
 * - 补充绑定**原任务当前的执行尝试**，投递到宿主实际返回的会话；不新建任务/会话/工作区。
 * - 消息状态按证据分级：`saved`（已持久化）→ `admitted`（宿主接纳）→ `seen`
 *   （宿主事件证明模型可见）→ `processed`（执行会话结构化回执）。缺证据不推进。
 * - `messageId` 是去重键：同一键重复提交只返回已有消息，不产生第二条业务命令；
 *   宿主明确拒绝（failed）时允许用同一键重试投递。
 * - 任务/尝试不存在、已结束或进入不可接收状态时抛出明确错误，不静默丢弃。
 * - 只保存消息元数据与摘要，不保存完整正文或执行日志。
 * - 旧尝试/已取代消息的迟到证据只进历史，不覆盖当前状态。
 * - 票 17：待投递正文在调用宿主前写入独立 outbox（`delivery-outbox.js`），
 *   消息记录仍只保存摘要；宿主确认接纳/明确拒绝后删除正文，崩溃后由恢复流程重投。
 */
import { nonEmptyString } from './util/strings.js'
import { createHash } from 'node:crypto'
import { BadRequestError, ConflictError, NotFoundError, ValidationError } from './errors.js'
import {
  MESSAGE_STATES,
  advanceMessageRecord,
  createMessageRecord,
  isGradedMessage,
} from './message-states.js'
import { appendHistory } from './history.js'
import { parseExecutionQuestion, parseFollowupAck } from './followup-parser.js'
import { buildFollowupPrompt } from './prompts.js'
import { assertDispatchAllowed } from './stop-epoch.js'
import { assertExpectedHubBinding, normalizeExpectedHubBinding } from './hub-binding.js'

export const FOLLOWUP_KINDS = Object.freeze(['supplement', 'correction', 'answer'])

/** 只有正在运行、仍绑定活动执行会话的任务/尝试可以接收补充。 */
export const ACCEPTING_TASK_STATUSES = Object.freeze(['analysis_running', 'question_pending'])

const FOLLOWUP_KIND = 'followup'
const MAX_CONTENT_LENGTH = 8000
const SUMMARY_LENGTH = 200

/** 摘要上限按最终字符串长度计（含省略号），避免把长正文带进中枢存储。 */
function summarize(text) {
  return text.length > SUMMARY_LENGTH ? `${text.slice(0, SUMMARY_LENGTH - 1)}…` : text
}

function contentHash(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 32)
}

function payloadMatches(record, { taskId, kind, hash, questionId }) {
  return (
    record.taskId === taskId &&
    record.messageKind === kind &&
    record.contentHash === hash &&
    (record.questionId ?? null) === (questionId ?? null)
  )
}

function resolveTarget(state, task, { kind, questionId }) {
  // 停止栅栏优先：停止后补充通道一律拒绝（票 13）。
  assertDispatchAllowed(task, { action: 'followup' })
  if (!nonEmptyString(task.currentAttemptId)) {
    throw new ConflictError('task-has-no-attempt', '该任务还没有绑定的执行尝试；先派发任务再补充要求', {
      details: { taskId: task.id, status: task.status },
    })
  }
  const attempt = state.attempts[task.currentAttemptId]
  if (!attempt) {
    throw new NotFoundError('attempt-not-found', `任务绑定的执行尝试不存在：${task.currentAttemptId}`, {
      details: { taskId: task.id, attemptId: task.currentAttemptId },
    })
  }
  if (!ACCEPTING_TASK_STATUSES.includes(task.status)) {
    throw new ConflictError('task-not-accepting-followup', '任务当前状态不接收补充要求', {
      details: { taskId: task.id, status: task.status },
    })
  }
  if (attempt.status !== 'running') {
    throw new ConflictError('attempt-not-accepting', '执行尝试已结束或不处于可接收状态', {
      details: { taskId: task.id, attemptId: attempt.id, status: attempt.status },
    })
  }
  if (attempt.kind !== 'analysis') {
    throw new ConflictError('attempt-not-accepting', '补充只投递给任务的执行会话，不投递给审查等派生会话', {
      details: { taskId: task.id, attemptId: attempt.id, kind: attempt.kind },
    })
  }
  if (!nonEmptyString(attempt.sessionId)) {
    throw new ConflictError('attempt-session-missing', '执行尝试没有宿主会话身份，无法投递补充要求', {
      details: { taskId: task.id, attemptId: attempt.id },
    })
  }
  let question = null
  if (kind === 'answer') {
    if (!nonEmptyString(questionId)) {
      throw new BadRequestError('question-id-required', '回答执行会话的问题需要 questionId', {
        details: { field: 'questionId' },
      })
    }
    question = state.questions?.[questionId] ?? null
    if (!question) {
      throw new NotFoundError('question-not-found', `未知问题：${questionId}`, { details: { questionId } })
    }
    if (question.taskId !== task.id) {
      throw new ConflictError('question-task-mismatch', '该问题不属于此任务；回答必须绑定原任务', {
        details: { questionId, questionTaskId: question.taskId, taskId: task.id },
      })
    }
    if (question.status !== 'pending') {
      throw new ConflictError('question-not-pending', '该问题已被回答或已失效', {
        details: { questionId, status: question.status },
      })
    }
    if (question.attemptId !== attempt.id) {
      throw new ConflictError('question-attempt-mismatch', '问题属于旧执行尝试，回复不能投递到其他会话', {
        details: { questionId, questionAttemptId: question.attemptId, attemptId: attempt.id },
      })
    }
  }
  return { attempt, question }
}

/**
 * @param {{ store: object, gateway: object, clock: object, ids: object, promptBuilder?: Function,
 *   outbox?: { put: Function, remove: Function } | null }} deps
 */
export function createFollowupService({
  store,
  gateway,
  clock,
  ids,
  promptBuilder = buildFollowupPrompt,
  outbox = null,
} = {}) {
  if (!store) throw new Error('补充通道需要任务存储（store）')
  if (!gateway) throw new Error('补充通道需要会话网关（gateway）')

  const historyId = () => (typeof ids?.history === 'function' ? ids.history() : `history-${Date.now()}-${Math.random()}`)

  function historyEntry(fields) {
    return { id: historyId(), ...fields }
  }

  // ---------------------------------------------------------------- 提交补充

  /**
   * 提交对已有任务的补充/纠正/回答。
   * @param {{ taskId: string, messageId?: string, content: string, kind?: string, questionId?: string }} input
   * @param {{ expectedHubBinding?: object | null }} [options] 中枢门面传入的绑定 guard
   *   （命令接纳线性化点）。`options` 本身为 `null`/`undefined` 或未给 `expectedHubBinding`
   *   均为 legacy/HTTP 路径（不启用 guard）；只有**显式** `expectedHubBinding: null`
   *   或畸形值才 fail closed。
   * @returns {Promise<{ outcome: 'admitted'|'duplicate'|'delivery_failed', message: object, taskId: string,
   *   duplicateReason?: string, error?: object }>}
   */
  async function submitFollowup(input = {}, options = {}) {
    // 显式 null/畸形 expected 必须 fail closed，且要在任何 store/gateway 副作用之前。
    const expectedHubBinding = normalizeExpectedHubBinding(options?.expectedHubBinding)
    if (!nonEmptyString(input.taskId)) {
      throw new BadRequestError('task-id-required', '补充要求需要 taskId', { details: { field: 'taskId' } })
    }
    const taskId = input.taskId.trim()
    if (!nonEmptyString(input.content)) {
      throw new BadRequestError('content-required', '补充内容不能为空', { details: { field: 'content' } })
    }
    const content = input.content.trim()
    if (content.length > MAX_CONTENT_LENGTH) {
      throw new ValidationError('content-too-long', `补充内容过长（上限 ${MAX_CONTENT_LENGTH} 字符）`, {
        details: { field: 'content', length: content.length, limit: MAX_CONTENT_LENGTH },
      })
    }
    const kind = input.kind === undefined || input.kind === null ? 'supplement' : input.kind
    if (typeof kind !== 'string' || !FOLLOWUP_KINDS.includes(kind)) {
      throw new ValidationError('followup-kind-invalid', `补充类型只能是 ${FOLLOWUP_KINDS.join('/')}`, {
        details: { field: 'kind', value: kind },
      })
    }
    if (input.messageId !== undefined && input.messageId !== null && !nonEmptyString(input.messageId)) {
      throw new BadRequestError('message-id-invalid', 'messageId 必须是非空字符串', { details: { field: 'messageId' } })
    }
    if (input.questionId !== undefined && input.questionId !== null && !nonEmptyString(input.questionId)) {
      throw new BadRequestError('question-id-invalid', 'questionId 必须是非空字符串', {
        details: { field: 'questionId' },
      })
    }
    const messageId = nonEmptyString(input.messageId) ? input.messageId.trim() : ids.message()
    const questionId = nonEmptyString(input.questionId) ? input.questionId.trim() : null
    const hash = contentHash(`${kind}\u0000${content}\u0000${questionId ?? ''}`)
    const summary = summarize(content)

    // 原子认领：去重、状态校验与 saved 落盘都在同一串行化写事务内完成。
    // 绑定 guard 位于该事务第一行：guard 通过即“命令接纳”的线性化点；不一致时整个
    // mutate reject，不写消息、不产生 deliveryClaim，也不会触发任何 gateway 副作用。
    const claim = await store.mutate((state) => {
      assertExpectedHubBinding(state, taskId, expectedHubBinding)
      const task = state.tasks[taskId]
      if (!task) throw new NotFoundError('task-not-found', `未知任务：${taskId}`, { details: { taskId } })

      const existing = state.messages[messageId] ?? null
      if (existing) {
        if (!isGradedMessage(existing)) {
          throw new ConflictError('message-id-conflict', `messageId 已被其他消息占用：${messageId}`, {
            details: { messageId },
          })
        }
        if (!payloadMatches(existing, { taskId, kind, hash, questionId })) {
          throw new ConflictError('message-id-conflict', '同一 messageId 不能对应不同的补充内容', {
            details: { messageId },
          })
        }
        if (existing.deliveryClaim) {
          return { kind: 'in-flight', messageId }
        }
        if (existing.status !== MESSAGE_STATES.SAVED && existing.status !== MESSAGE_STATES.FAILED) {
          return { kind: 'duplicate', messageId }
        }
        // saved（上次未完成投递）或 failed（宿主明确未接纳）：允许同一键重试。
        const target = resolveTarget(state, task, { kind, questionId })
        existing.deliveryClaim = { at: clock.now(), token: historyId() }
        existing.deliveryAttempts = (existing.deliveryAttempts ?? 0) + 1
        existing.error = null
        return {
          kind: 'claimed',
          messageId,
          attemptId: target.attempt.id,
          sessionId: target.attempt.sessionId,
          taskDescription: task.description,
          workspace: task.workspace?.path ?? null,
          question: target.question?.question ?? null,
          createdAt: existing.createdAt,
          retryOfFailed: existing.status === MESSAGE_STATES.FAILED,
        }
      }

      const target = resolveTarget(state, task, { kind, questionId })
      const record = createMessageRecord({
        id: messageId,
        taskId,
        attemptId: target.attempt.id,
        sessionId: target.attempt.sessionId,
        requestId: `${taskId}:followup:${messageId}`,
        kind: FOLLOWUP_KIND,
        messageKind: kind,
        questionId,
        summary,
        contentLength: content.length,
        contentHash: hash,
        at: clock.now(),
      })
      record.deliveryClaim = { at: clock.now(), token: historyId() }
      state.messages[messageId] = record
      if (!Array.isArray(task.messageIds)) task.messageIds = []
      task.messageIds.push(messageId)
      task.updatedAt = record.createdAt
      return {
        kind: 'claimed',
        messageId,
        attemptId: target.attempt.id,
        sessionId: target.attempt.sessionId,
        taskDescription: task.description,
        workspace: task.workspace?.path ?? null,
        question: target.question?.question ?? null,
        createdAt: record.createdAt,
        retryOfFailed: false,
      }
    })

    if (claim.kind === 'duplicate') {
      const state = await store.read()
      return { outcome: 'duplicate', message: followupMessageView(state.messages[claim.messageId]), taskId }
    }
    if (claim.kind === 'in-flight') {
      const state = await store.read()
      return {
        outcome: 'duplicate',
        duplicateReason: 'delivery-in-progress',
        message: followupMessageView(state.messages[claim.messageId]),
        taskId,
      }
    }

    // 持久化先于投递：待投递正文写入 outbox 后才调用宿主；写不进去就不投递（fail closed）。
    const requestId = `${taskId}:followup:${messageId}`
    let accepted = false
    let promptError = null
    let persistenceError = null
    if (outbox) {
      try {
        await outbox.put(messageId, {
          messageId,
          taskId,
          attemptId: claim.attemptId,
          sessionId: claim.sessionId,
          requestId,
          kind: FOLLOWUP_KIND,
          messageKind: kind,
          questionId,
          content,
          summary,
          contentLength: content.length,
          contentHash: hash,
          taskDescription: claim.taskDescription,
          workspace: claim.workspace,
          question: claim.question,
          createdAt: claim.createdAt ?? null,
        })
      } catch (error) {
        persistenceError = error
      }
    }
    if (!persistenceError) {
      try {
        const value = await gateway.prompt({
          sessionId: claim.sessionId,
          requestId,
          mode: 'queue',
          content: [
            {
              type: 'text',
              text: promptBuilder({
                taskId,
                messageId,
                kind,
                content,
                question: claim.question,
                workspace: claim.workspace,
                description: claim.taskDescription,
              }),
            },
          ],
        })
        accepted = value?.accepted === true
      } catch (error) {
        promptError = error
      }
    }

    const at = clock.now()
    await store.mutate((state) => {
      const record = state.messages[messageId]
      if (!record) return
      record.deliveryClaim = null
      const task = state.tasks[taskId]
      if (!accepted) {
        record.error = persistenceError
          ? {
              code: 'outbox-write-failed',
              message: `待投递正文未能持久化，未调用宿主：${String(persistenceError?.message ?? persistenceError)}`,
            }
          : { code: 'prompt-not-accepted', message: String(promptError?.message ?? 'accepted=false') }
        record.failedAt = at
        record.lastDelivery = {
          at,
          outcome: 'failed',
          via: 'direct',
          attempt: record.deliveryAttempts ?? 1,
          code: record.error.code,
        }
        if (record.status === MESSAGE_STATES.SAVED || record.status === MESSAGE_STATES.ADMITTED) {
          advanceMessageRecord(record, MESSAGE_STATES.FAILED, {
            at,
            by: 'host',
            evidence: { kind: persistenceError ? 'outbox-write-failed' : 'delivery-failed', code: record.error.code },
          })
        }
        appendHistory(
          state,
          historyEntry({
            kind: 'followup-delivery-failed',
            taskId,
            attemptId: record.attemptId,
            sessionId: record.sessionId,
            requestId,
            at,
            summary: record.error.message,
          }),
        )
        if (task) task.updatedAt = at
        return
      }
      record.error = null
      record.failedAt = null
      if (record.status === MESSAGE_STATES.SAVED || record.status === MESSAGE_STATES.FAILED) {
        advanceMessageRecord(record, MESSAGE_STATES.ADMITTED, {
          at,
          by: 'host',
          evidence: { kind: 'prompt-accepted' },
        })
      }
      record.lastDelivery = {
        at,
        outcome: 'admitted',
        via: 'direct',
        attempt: record.deliveryAttempts ?? 1,
      }
      // 宿主在 prompt 返回前已经发出用户消息事件：补记模型可见证据。
      if (record.pendingSeenEvidence && record.status === MESSAGE_STATES.ADMITTED) {
        advanceMessageRecord(record, MESSAGE_STATES.SEEN, {
          at,
          by: 'host',
          evidence: record.pendingSeenEvidence,
        })
        record.pendingSeenEvidence = null
      }
      if (record.messageKind === 'answer' && record.questionId) {
        const question = state.questions?.[record.questionId]
        if (question && question.status === 'pending') {
          question.status = 'answered'
          question.answeredAt = at
          question.answerMessageId = record.id
          question.answerSummary = record.summary
        }
      }
      if (task) {
        if (task.status === 'question_pending' && record.messageKind === 'answer') {
          task.status = 'analysis_running'
        }
        task.updatedAt = at
      }
    })

    // 宿主已给出接纳/拒绝结论：待投递正文不再需要（拒绝时用户重试会重新写入）。
    if (outbox) await outbox.remove(messageId).catch(() => {})

    const state = await store.read()
    const record = state.messages[messageId]
    const outcome = accepted ? 'admitted' : 'delivery_failed'
    return {
      outcome,
      message: followupMessageView(record),
      taskId,
      ...(accepted ? {} : { error: record?.error ?? null }),
    }
  }

  // ---------------------------------------------------------------- 宿主事件

  /**
   * 宿主会话事件：`user/message` 且 `source.rpcId` 命中某条补充消息时，
   * 证明该消息已进入模型可见上下文（seen）。只推进消息状态，不改任务业务状态。
   */
  async function onSessionEvent(sessionId, event = {}) {
    if (!nonEmptyString(sessionId)) return { outcome: 'ignored', reason: 'invalid-session' }
    if (event?.type !== 'user/message') return { outcome: 'ignored', reason: 'not-user-message' }
    const requestId = event.data?.source?.rpcId
    if (!nonEmptyString(requestId)) return { outcome: 'ignored', reason: 'no-request-id' }
    const at = clock.now()
    // 先只读判断：普通分析/审查请求的 user/message 不是补充消息，不触发写盘。
    const snapshot = await store.read()
    const candidate = findMessageByRequest(snapshot, requestId)
    if (!candidate) return { outcome: 'ignored', reason: 'unknown-message' }
    const messageId = candidate.id
    let result = null
    await store.mutate((state) => {
      const message = state.messages[messageId]
      if (!message) {
        result = { outcome: 'ignored', reason: 'unknown-message' }
        return
      }
      if (message.sessionId !== sessionId) {
        result = { outcome: 'ignored', reason: 'session-mismatch' }
        return
      }
      if (message.status === MESSAGE_STATES.SEEN || message.status === MESSAGE_STATES.PROCESSED) {
        result = { outcome: 'ignored', reason: 'already-seen' }
        return
      }
      if (message.status === MESSAGE_STATES.SUPERSEDED) {
        appendHistory(
          state,
          historyEntry({
            kind: 'superseded-message-evidence',
            taskId: message.taskId,
            attemptId: message.attemptId,
            sessionId,
            requestId,
            at,
            summary: message.summary,
          }),
        )
        result = { outcome: 'ignored', reason: 'superseded' }
        return
      }
      if (message.status === MESSAGE_STATES.FAILED) {
        result = { outcome: 'ignored', reason: 'message-failed' }
        return
      }
      const evidence = { kind: 'user-message', turn: event.data?.turn ?? null }
      if (message.status === MESSAGE_STATES.SAVED) {
        // 宿主接纳事实尚未落盘：先保存证据，admitted 落盘后立即补记 seen。
        message.pendingSeenEvidence = { ...evidence, at }
        result = { outcome: 'deferred', reason: 'delivery-not-admitted-yet' }
        return
      }
      advanceMessageRecord(message, MESSAGE_STATES.SEEN, { at, by: 'host', evidence })
      const task = state.tasks[message.taskId]
      if (task) task.updatedAt = at
      result = { outcome: 'seen' }
    })
    if (result?.outcome === 'seen') {
      const state = await store.read()
      result = { ...result, message: followupMessageView(state.messages[messageId]), taskId: state.messages[messageId]?.taskId }
    }
    return result
  }

  /**
   * 补充消息自身的回合结束事实（requestId 命中补充消息）。
   * 回合结束证明该请求已被消费（补记 seen），但不等于业务处理，不结束原任务尝试。
   * @returns {Promise<object | null>} 不是补充消息时返回 null，由调用方继续按原逻辑处理回报。
   */
  async function onTurnEnd(attempt, payload = {}) {
    if (!attempt || !nonEmptyString(payload.requestId)) return null
    const state = await store.read()
    const message = findMessageByRequest(state, payload.requestId)
    if (!message || message.attemptId !== attempt.id) return null
    const at = clock.now()
    await store.mutate((draft) => {
      const current = draft.messages[message.id]
      if (!current) return
      if (current.status === MESSAGE_STATES.ADMITTED) {
        advanceMessageRecord(current, MESSAGE_STATES.SEEN, {
          at,
          by: 'host',
          evidence: { kind: 'turn-completed', turn: payload.turn ?? null },
        })
        const task = draft.tasks[current.taskId]
        if (task) task.updatedAt = at
      }
    })
    const next = await store.read()
    return {
      outcome: 'followup-turn-observed',
      message: followupMessageView(next.messages[message.id]),
      taskId: message.taskId,
    }
  }

  // ---------------------------------------------------------------- 回合处理证据

  /**
   * 解析执行会话输出中的 `followup-ack`，把已见消息推进到 processed。
   * 没有 seen 证据的回执只进历史，不跳过证据链。
   */
  /**
   * 在调用方已有的 store.mutate 草稿内推进 ack（不自行开事务/不重复写）。
   * 只接受与本 attempt/task 绑定、且已 seen 的消息；ack 是消息自身证据，不用于归属回合。
   * @param {object} state store 草稿
   * @param {object} attempt
   * @param {string} finalText
   * @param {string} at
   * @returns {{ advanced: string[], ignored: object[] }}
   */
  function applyAcknowledgements(state, attempt, finalText, at) {
    const ack = parseFollowupAck(finalText)
    const advanced = []
    const ignored = []
    if (!ack) return { advanced, ignored }
    for (const messageId of ack.handled) {
      const message = state.messages?.[messageId]
      if (
        !isGradedMessage(message) ||
        message.taskId !== attempt.taskId ||
        message.attemptId !== attempt.id
      ) {
        ignored.push({ id: messageId, reason: 'unknown-message' })
        appendHistory(
          state,
          historyEntry({
            kind: 'ack-unknown-message',
            taskId: attempt.taskId,
            attemptId: attempt.id,
            sessionId: attempt.sessionId,
            at,
            summary: messageId,
          }),
        )
        continue
      }
      if (message.status === MESSAGE_STATES.PROCESSED) continue
      if (message.status === MESSAGE_STATES.SEEN) {
        advanceMessageRecord(message, MESSAGE_STATES.PROCESSED, {
          at,
          by: 'execution-session',
          evidence: { kind: 'followup-ack' },
        })
        advanced.push(messageId)
        continue
      }
      ignored.push({ id: messageId, reason: 'evidence-missing', status: message.status })
      appendHistory(
        state,
        historyEntry({
          kind: 'ack-without-seen',
          taskId: attempt.taskId,
          attemptId: attempt.id,
          sessionId: attempt.sessionId,
          requestId: message.requestId,
          at,
          summary: message.summary,
        }),
      )
    }
    const task = state.tasks?.[attempt.taskId]
    if (task) task.updatedAt = at
    return { advanced, ignored }
  }

  /**
   * 解析执行会话输出中的 `followup-ack`，把已见消息推进到 processed。
   * 没有 seen 证据的回执只进历史，不跳过证据链；无 ack 时不写盘。
   */
  async function recordAcknowledgements(attempt, finalText) {
    if (!parseFollowupAck(finalText)) return { advanced: [], ignored: [] }
    const at = clock.now()
    const acknowledged = await store.mutate((state) => applyAcknowledgements(state, attempt, finalText, at))
    const state = await store.read()
    return {
      ...acknowledged,
      messages: acknowledged.advanced.map((id) => followupMessageView(state.messages[id])).filter(Boolean),
    }
  }

  /**
   * 执行会话在回合结束时提出问题：记录待回答问题，保持执行尝试运行，等待用户回复。
   *
   * 事件身份：宿主每次回合结束都带 `requestId`（host-gateway 的 `#emit`），恢复流程也用
   * `attempt.requestId` 重放同一回合事实（execution-reconciliation 的 `resumeTurn`）。
   * 因此 `(attemptId, requestId)` 是“同一提问事件”的可靠身份：同身份重放不重复记录问题
   * （也不重复挂起/通知），并把回合认领状态复位为 running（否则用户无法回答）；不同
   * requestId 视为新事件，正常记录。缺少 requestId 时无法证明是同一事件，此时**不按问题
   * 文本合并**，保持原有记录行为（已知缺口，见交付报告）。
   * @param {object} attempt
   * @param {string} finalText
   * @param {{ requestId?: string | null }} [identity]
   * @returns {Promise<{ questionId: string, taskId: string, duplicate: boolean } | null>}
   */
  async function recordQuestionFromText(attempt, finalText, identity = {}) {
    const question = parseExecutionQuestion(finalText)
    if (!question) return null
    const requestId = nonEmptyString(identity?.requestId) ? identity.requestId.trim() : null
    const at = clock.now()
    const questionId = typeof ids?.question === 'function' ? ids.question() : `question-${Date.now()}-${Math.random()}`
    const created = await store.mutate((state) => {
      // 同一 attempt + 同一 requestId 的提问事件重放：命中即视为重复事实，不再新增问题。
      // 注意：调用方在认领回合时已把 attempt 置 processing；这里必须复位为 running，
      // 否则重复问题虽消失，用户回答会被 attempt-not-accepting 拒绝。
      if (requestId !== null) {
        const replay = Object.values(state.questions ?? {}).find(
          (record) => record
            && record.taskId === attempt.taskId
            && record.attemptId === attempt.id
            && record.requestId === requestId,
        )
        if (replay) {
          const replayAttempt = state.attempts[attempt.id]
          if (replayAttempt && replayAttempt.status === 'processing') replayAttempt.status = 'running'
          return { duplicate: true, questionId: replay.id }
        }
      }
      const currentAttempt = state.attempts[attempt.id]
      if (currentAttempt && currentAttempt.status === 'processing') currentAttempt.status = 'running'
      const task = state.tasks[attempt.taskId]
      if (!task) return { duplicate: false, questionId: null }
      if (!Array.isArray(task.questionIds)) task.questionIds = []
      task.questionIds.push(questionId)
      task.status = 'question_pending'
      task.updatedAt = at
      if (!state.questions || typeof state.questions !== 'object') state.questions = {}
      state.questions[questionId] = {
        id: questionId,
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId,
        requestId,
        question: question.question,
        options: question.options,
        status: 'pending',
        createdAt: at,
        answeredAt: null,
        answerMessageId: null,
        answerSummary: null,
      }
      return { duplicate: false, questionId }
    })
    if (!created.questionId) return null
    return { questionId: created.questionId, taskId: attempt.taskId, duplicate: created.duplicate === true }
  }

  return {
    submitFollowup,
    onSessionEvent,
    onTurnEnd,
    applyAcknowledgements,
    recordAcknowledgements,
    recordQuestionFromText,
  }
}

function findMessageByRequest(state, requestId) {
  if (!requestId) return null
  for (const message of Object.values(state.messages ?? {})) {
    if (isGradedMessage(message) && message.requestId === requestId) return message
  }
  return null
}

/** 消息视图：只给元数据、摘要与状态证据，不返回完整正文。 */
export function followupMessageView(record) {
  if (!record) return null
  return {
    version: record.version ?? null,
    id: record.id,
    taskId: record.taskId,
    attemptId: record.attemptId,
    sessionId: record.sessionId,
    direction: record.direction ?? 'outbound',
    kind: record.kind ?? null,
    messageKind: record.messageKind ?? null,
    questionId: record.questionId ?? null,
    status: record.status,
    requestId: record.requestId ?? null,
    summary: record.summary ?? null,
    contentLength: record.contentLength ?? null,
    deliveryAttempts: record.deliveryAttempts ?? 1,
    lastDelivery: record.lastDelivery ?? null,
    recovery: record.recovery ?? null,
    error: record.error ?? null,
    createdAt: record.createdAt ?? null,
    admittedAt: record.admittedAt ?? null,
    seenAt: record.seenAt ?? null,
    processedAt: record.processedAt ?? null,
    failedAt: record.failedAt ?? null,
    transitions: Array.isArray(record.transitions)
      ? record.transitions.map((entry) => ({
          from: entry.from ?? null,
          to: entry.to,
          at: entry.at ?? null,
          by: entry.by ?? null,
          evidence: entry.evidence ?? null,
        }))
      : [],
  }
}

/** 问题视图：任务视图中呈现执行会话的提问与回答状态。 */
export function questionView(record) {
  if (!record) return null
  return {
    id: record.id,
    taskId: record.taskId,
    attemptId: record.attemptId,
    sessionId: record.sessionId ?? null,
    question: record.question,
    options: record.options ?? [],
    // 事件身份：同一 (attemptId, requestId) 的重放不会重复挂起问题（旧记录可能为 null）。
    requestId: record.requestId ?? null,
    status: record.status,
    createdAt: record.createdAt ?? null,
    answeredAt: record.answeredAt ?? null,
    answerMessageId: record.answerMessageId ?? null,
    answerSummary: record.answerSummary ?? null,
  }
}

/** 任务的补充消息与问题（旧任务缺少 messageIds/questionIds 时返回空）。 */
export function collectTaskFollowups(state, task) {
  const messages = (Array.isArray(task.messageIds) ? task.messageIds : [])
    .map((id) => state.messages?.[id])
    .filter((record) => isGradedMessage(record))
    .map(followupMessageView)
  const questions = (Array.isArray(task.questionIds) ? task.questionIds : [])
    .map((id) => state.questions?.[id])
    .filter(Boolean)
    .map(questionView)
  return {
    messages,
    questions,
    pendingQuestions: questions.filter((item) => item.status === 'pending'),
  }
}
