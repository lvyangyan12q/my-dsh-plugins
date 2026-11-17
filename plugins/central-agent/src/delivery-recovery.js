/**
 * 输入投递的中断恢复与对账（票 17）。
 *
 * 恢复只做「按已有证据推进」，不重放业务命令：
 *
 * | 崩溃点（持久事实） | 恢复判定 | 动作 |
 * | --- | --- | --- |
 * | `saved` + 投递认领，宿主日志确认没有该请求 | 确认未投递 | 用同一 `messageId` / `requestId` 重投正文（outbox），不新建任务/会话 |
 * | `saved` + 认领，宿主日志有该请求 | 已接纳未消费 | 推进 `admitted`（有可见证据再推进 `seen`），**不重投** |
 * | `saved`/`admitted`，无法核查宿主 | 无法判定 | 标注 `needs_attention` 并说明缺口；不猜测、不重投 |
 * | `admitted` | 已接纳 | 保持并标注等待消费证据；有宿主证据才推进 |
 * | `seen` | 已消费（模型可见） | 有回合结束 + `followup-ack` 证据才推进 `processed`；不重放业务命令 |
 * | `failed` | 宿主明确未接纳 | 标注可重试，不自动重投 |
 * | 任务/尝试/会话已失效 | 目标不可用 | 如实标注 `needs_attention`，消息保留不丢弃 |
 *
 * 每次恢复产出一份可查询的报告（写入 `state.recovery.latest`，保留最近若干次摘要），
 * 并给每条被检查的消息写 `recovery` 标注。恢复不创建任务、不改其他任务状态。
 */
import { MESSAGE_STATES, advanceMessageRecord, isGradedMessage } from './message-states.js'
import { appendHistory } from './history.js'
import { buildFollowupPrompt } from './prompts.js'
import { parseFollowupAck } from './followup-parser.js'
import { isStopFenced } from './stop-epoch.js'

export const DELIVERY_RECOVERY_VERSION = 1

const RUN_HISTORY_LIMIT = 20
const REPORT_ENTRY_LIMIT = 500

const ACCEPTING_TASK_STATUSES = new Set(['analysis_running', 'question_pending'])
const RECOVERABLE_STATUSES = new Set([
  MESSAGE_STATES.SAVED,
  MESSAGE_STATES.ADMITTED,
  MESSAGE_STATES.SEEN,
  MESSAGE_STATES.FAILED,
])
const TERMINAL_ATTEMPT_STATUSES = new Set([
  'reported',
  'passed',
  'blocked',
  'failed',
  'read_only_violation',
  'cancelled',
  'stopped',
  'superseded',
])

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

const DISPOSITIONS = Object.freeze([
  'redelivered',
  'advanced',
  'waiting',
  'needs_attention',
  'retryable',
  'terminal',
])

function emptyCounts() {
  return {
    inspected: 0,
    redelivered: 0,
    advanced: 0,
    waiting: 0,
    needsAttention: 0,
    retryable: 0,
    terminal: 0,
  }
}

function countDisposition(counts, disposition) {
  if (disposition === 'needs_attention') counts.needsAttention += 1
  else if (Object.prototype.hasOwnProperty.call(counts, disposition)) counts[disposition] += 1
}

/** 目标（任务/尝试/会话）是否仍可用于投递；缺口逐条列出，不静默跳过。 */
function resolveTarget(state, record) {
  const task = state.tasks?.[record.taskId] ?? null
  const attempt = state.attempts?.[record.attemptId] ?? null
  const gaps = []
  if (!task) {
    gaps.push({ code: 'task-missing', detail: `任务 ${record.taskId} 不存在；消息保留，等待人工决定` })
  } else if (isStopFenced(task)) {
    // 票 13：停止栅栏生效后，恢复流程不得把消息重投成新的业务命令。
    gaps.push({
      code: 'task-stopped',
      detail: `任务 ${record.taskId} 处于停止状态（${task.stop?.status ?? task.status}）；不恢复投递，等待用户恢复或放弃`,
    })
  }
  if (!attempt) {
    gaps.push({ code: 'attempt-missing', detail: `执行尝试 ${record.attemptId} 不存在；消息保留，等待人工决定` })
  } else {
    if (attempt.taskId !== record.taskId) {
      gaps.push({
        code: 'attempt-task-mismatch',
        detail: `尝试 ${attempt.id} 属于任务 ${attempt.taskId}，与消息记录 ${record.taskId} 不一致`,
      })
    }
    if (TERMINAL_ATTEMPT_STATUSES.has(attempt.status)) {
      gaps.push({ code: 'attempt-ended', detail: `执行尝试 ${attempt.id} 已结束（status=${attempt.status}）` })
    }
  }
  const sessionId = nonEmptyString(record.sessionId)
    ? record.sessionId
    : nonEmptyString(attempt?.sessionId)
      ? attempt.sessionId
      : null
  if (!sessionId) {
    gaps.push({ code: 'session-missing', detail: '消息没有可投递的宿主会话身份；不假定请求值已生效' })
  } else if (nonEmptyString(attempt?.sessionId) && attempt.sessionId !== sessionId) {
    gaps.push({
      code: 'session-binding-mismatch',
      detail: `消息绑定会话 ${sessionId} 与尝试当前会话 ${attempt.sessionId} 不一致；不投递到其他会话`,
    })
  }
  return { task, attempt, sessionId, gaps }
}

function hasUsableTarget(state, record, target) {
  if (target.gaps.length > 0) return false
  if (!target.task || !target.attempt) return false
  if (!ACCEPTING_TASK_STATUSES.has(target.task.status)) return false
  if (target.attempt.status !== 'running') return false
  if (target.attempt.kind !== 'analysis') return false
  return true
}

/** 询问宿主会话记录：该 requestId 是否已到达/可见/回合结束。 */
async function inspectHost(gateway, { sessionId, requestId }) {
  if (!gateway || typeof gateway.inspectDelivery !== 'function') {
    return { available: false, reason: 'host-inspection-unsupported' }
  }
  try {
    const result = await gateway.inspectDelivery({ sessionId, requestId })
    if (!result || typeof result !== 'object') return { available: false, reason: 'host-inspection-empty' }
    return { available: true, result }
  } catch (error) {
    return {
      available: false,
      reason: 'host-inspection-failed',
      detail: String(error?.message ?? error),
    }
  }
}

function ackHandled(assistantText) {
  if (typeof assistantText !== 'string' || assistantText.trim() === '') return new Set()
  const ack = parseFollowupAck(assistantText)
  return new Set(Array.isArray(ack?.handled) ? ack.handled : [])
}

/**
 * @param {{ store: object, gateway: object, clock: object, ids: object,
 *   outbox?: { list: Function, remove: Function } | null,
 *   notify?: ((state: object, input: object) => any) | null }} deps
 *   `notify` 在恢复事务的草稿上记录「需要人工核查」的通知（票 11 通知分级）；
 *   通知失败不能影响恢复结论。
 */
export function createDeliveryRecovery({ store, gateway, clock, ids = {}, outbox = null, notify = null } = {}) {
  if (!store) throw new Error('投递恢复需要任务存储（store）')
  if (!gateway) throw new Error('投递恢复需要会话网关（gateway）')

  const historyId = () =>
    typeof ids?.history === 'function' ? ids.history() : `history-${Date.now()}-${Math.random()}`
  const runIdFactory = () =>
    typeof ids?.recovery === 'function' ? ids.recovery() : `recovery-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

  let inflight = null

  async function recover() {
    // 同一实例上并发恢复合并为一次，避免重复投递。
    inflight ??= runRecovery().finally(() => {
      inflight = null
    })
    return inflight
  }

  /** 应用宿主证据：saved → admitted → seen → processed（只按证据推进，可停在任一级）。 */
  async function applyHostEvidence(recordId, inspection, at, basis) {
    let finalStatus = null
    await store.mutate((state) => {
      const record = state.messages?.[recordId]
      if (!isGradedMessage(record)) return
      const initial = record.status
      if (!RECOVERABLE_STATUSES.has(initial)) {
        finalStatus = record.status
        return
      }
      const evidence = {
        kind: 'host-inspection',
        source: basis?.source ?? 'session-log',
        requestPresent: inspection.requestPresent ?? null,
        userMessageSeen: inspection.userMessageSeen ?? null,
        turnCompleted: inspection.turnCompleted ?? null,
      }
      const handled = ackHandled(inspection.assistantText)
      if (record.status === MESSAGE_STATES.SAVED && inspection.requestPresent === true) {
        record.deliveryClaim = null
        record.error = null
        advanceMessageRecord(record, MESSAGE_STATES.ADMITTED, { at, by: 'host', evidence })
        record.lastDelivery = {
          at,
          outcome: 'admitted',
          via: 'evidence',
          attempt: record.deliveryAttempts ?? 1,
          code: 'host-confirmed-delivered',
        }
      }
      const visible = inspection.userMessageSeen === true || Boolean(record.pendingSeenEvidence)
      if (record.status === MESSAGE_STATES.ADMITTED && (visible || handled.has(record.id))) {
        advanceMessageRecord(record, MESSAGE_STATES.SEEN, {
          at,
          by: 'host',
          evidence: record.pendingSeenEvidence ?? { ...evidence, kind: 'host-confirmed-visible' },
        })
        record.pendingSeenEvidence = null
      }
      if (record.status === MESSAGE_STATES.SEEN && inspection.turnCompleted === true && handled.has(record.id)) {
        advanceMessageRecord(record, MESSAGE_STATES.PROCESSED, {
          at,
          by: 'host',
          evidence: { ...evidence, kind: 'followup-ack' },
        })
      }
      const task = state.tasks?.[record.taskId]
      if (task) task.updatedAt = at
      finalStatus = record.status
    })
    return finalStatus
  }

  /** 重投一条确认未投递的 saved 消息；命令身份（messageId/requestId）不变。 */
  async function redeliverSaved(record, payload, { at, basis }) {
    const snapshot = await store.read()
    const current = snapshot.messages?.[record.id]
    if (!isGradedMessage(current) || current.status !== MESSAGE_STATES.SAVED) {
      return { applied: false, reason: 'state-changed', status: current?.status ?? null }
    }
    const target = resolveTarget(snapshot, current)
    if (!hasUsableTarget(snapshot, current, target)) {
      const gap = target.gaps[0] ?? {
        code: 'target-not-accepting',
        detail: `任务/尝试当前不接收补充投递（task=${target.task?.status ?? 'missing'}, attempt=${target.attempt?.status ?? 'missing'}）`,
      }
      return { applied: false, reason: 'target-invalid', code: gap.code, detail: gap.detail, status: current.status }
    }
    const question =
      current.questionId && snapshot.questions?.[current.questionId]
        ? snapshot.questions[current.questionId].question
        : null
    const text = buildFollowupPrompt({
      taskId: current.taskId,
      messageId: current.id,
      kind: current.messageKind,
      content: payload.content,
      question,
      workspace: target.task.workspace?.path ?? payload.workspace ?? null,
    })

    // 重投前先刷新 outbox（崩溃在重投途中可再次恢复）。
    if (outbox && typeof outbox.put === 'function') {
      await outbox.put(current.id, payload).catch(() => {})
    }

    let accepted = false
    let promptError = null
    try {
      const value = await gateway.prompt({
        sessionId: current.sessionId,
        requestId: current.requestId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }

    let applied = false
    let status = null
    await store.mutate((state) => {
      const message = state.messages?.[record.id]
      if (!isGradedMessage(message) || message.status !== MESSAGE_STATES.SAVED) return
      message.deliveryClaim = null
      message.deliveryAttempts = (message.deliveryAttempts ?? 1) + 1
      const attempt = message.deliveryAttempts
      if (!accepted) {
        message.error = {
          code: 'recovery-redelivery-failed',
          message: String(promptError?.message ?? 'accepted=false'),
        }
        message.failedAt = at
        message.lastDelivery = { at, outcome: 'failed', via: 'recovery', attempt, code: message.error.code }
        advanceMessageRecord(message, MESSAGE_STATES.FAILED, {
          at,
          by: 'host',
          evidence: { kind: 'recovery-redelivery-failed', code: message.error.code },
        })
        appendHistory(state, {
          id: historyId(),
          kind: 'recovery-redelivery-failed',
          taskId: message.taskId,
          attemptId: message.attemptId,
          sessionId: message.sessionId,
          requestId: message.requestId,
          at,
          summary: message.error.message,
        })
      } else {
        message.error = null
        message.failedAt = null
        advanceMessageRecord(message, MESSAGE_STATES.ADMITTED, {
          at,
          by: 'host',
          evidence: {
            kind: 'recovery-redelivery',
            previousClaimCleared: true,
            basis: basis ?? null,
          },
        })
        message.lastDelivery = { at, outcome: 'admitted', via: 'recovery', attempt, code: 'host-confirmed-undelivered' }
        if (message.pendingSeenEvidence) {
          advanceMessageRecord(message, MESSAGE_STATES.SEEN, {
            at,
            by: 'host',
            evidence: message.pendingSeenEvidence,
          })
          message.pendingSeenEvidence = null
        }
        if (message.messageKind === 'answer' && message.questionId) {
          const questionRecord = state.questions?.[message.questionId]
          if (questionRecord && questionRecord.status === 'pending') {
            questionRecord.status = 'answered'
            questionRecord.answeredAt = at
            questionRecord.answerMessageId = message.id
            questionRecord.answerSummary = message.summary
          }
        }
        const task = state.tasks?.[message.taskId]
        if (task) {
          if (task.status === 'question_pending' && message.messageKind === 'answer') {
            task.status = 'analysis_running'
          }
          task.updatedAt = at
        }
        appendHistory(state, {
          id: historyId(),
          kind: 'recovery-redelivered',
          taskId: message.taskId,
          attemptId: message.attemptId,
          sessionId: message.sessionId,
          requestId: message.requestId,
          at,
          summary: `恢复重投 ${message.id}（第 ${attempt} 次投递）`,
        })
      }
      applied = true
      status = message.status
    })
    return { applied, accepted, status, error: accepted ? null : String(promptError?.message ?? 'accepted=false') }
  }

  function entry(record, { disposition, code, detail = null, basis = null, at, status = null }) {
    return {
      messageId: record.id,
      taskId: record.taskId,
      attemptId: record.attemptId,
      kind: record.kind ?? null,
      messageKind: record.messageKind ?? null,
      previousStatus: record.status,
      status: status ?? record.status,
      disposition,
      code,
      detail,
      basis,
      at,
    }
  }

  async function reconcile(record, payload) {
    const at = clock.now()
    const target = resolveTarget(await store.read(), record)
    const endedGap = target.gaps.find((gap) => gap.code === 'attempt-ended')

    if (!RECOVERABLE_STATUSES.has(record.status)) {
      return entry(record, {
        disposition: 'terminal',
        code: 'already-terminal',
        detail: `消息已处于终态 ${record.status}，无需恢复`,
        at,
      })
    }

    if (record.status === MESSAGE_STATES.FAILED) {
      let annotation = null
      if (target.gaps.length > 0) {
        annotation = target.gaps[0]
      }
      return entry(record, {
        disposition: 'retryable',
        code: annotation ? annotation.code : 'delivery-failed',
        detail: annotation
          ? `宿主明确未接纳；目标已不可用：${annotation.detail}`
          : '宿主明确未接纳（或待投递正文写入失败）；不自动重投，可用同一 messageId 重新提交',
        basis: annotation ? { gaps: target.gaps } : { source: 'message-state' },
        at,
      })
    }

    if (record.status === MESSAGE_STATES.SAVED) {
      if (target.gaps.length > 0) {
        return entry(record, {
          disposition: 'needs_attention',
          code: 'invalid-target',
          detail: `消息尚未投递，但投递目标已失效：${target.gaps.map((gap) => gap.detail).join('；')}`,
          basis: { gaps: target.gaps },
          at,
        })
      }
      if (!payload || !nonEmptyString(payload.content)) {
        return entry(record, {
          disposition: 'needs_attention',
          code: 'content-unavailable',
          detail: '待投递正文未持久化（崩溃窗口），无法自动重投；消息保留等待人工决定',
          basis: { source: 'delivery-outbox' },
          at,
        })
      }
      const claim = record.deliveryClaim ?? null
      let basis = { source: 'delivery-claim-absent' }
      if (claim && record.pendingSeenEvidence) {
        // 宿主事件（模型可见）在崩溃前已经持久化：证据足够推进，且绝不重投。
        const status = await applyHostEvidence(
          record.id,
          { requestPresent: true, userMessageSeen: true, turnCompleted: false },
          at,
          { source: 'persisted-session-event' },
        )
        return entry(record, {
          disposition: 'advanced',
          code: 'host-confirmed-visible',
          detail: '崩溃前已持久化宿主可见证据：不重复投递，按证据推进状态',
          basis: { source: 'persisted-session-event' },
          at,
          status: status ?? MESSAGE_STATES.SEEN,
        })
      }
      if (claim) {
        const inspection = await inspectHost(gateway, {
          sessionId: target.sessionId,
          requestId: record.requestId,
        })
        if (!inspection.available) {
          return entry(record, {
            disposition: 'needs_attention',
            code: 'cannot-confirm-delivery',
            detail: `无法确认宿主是否已接纳该消息（${inspection.reason}${inspection.detail ? `：${inspection.detail}` : ''}）；不重复投递，等待人工核查`,
            basis: { source: 'delivery-claim', claimToken: claim.token ?? null, reason: inspection.reason },
            at,
          })
        }
        const observed = inspection.result
        basis = observed.basis ?? { source: 'host-session-log' }
        if (observed.sessionAlive === false) {
          return entry(record, {
            disposition: 'needs_attention',
            code: 'session-ended',
            detail: '宿主会话已不存在，无法确认也未投递；消息保留等待人工决定（不新建会话/任务）',
            basis,
            at,
          })
        }
        if (observed.requestPresent === true || observed.userMessageSeen === true) {
          const status = await applyHostEvidence(record.id, observed, at, basis)
          return entry(record, {
            disposition: 'advanced',
            code: 'host-confirmed-delivered',
            detail: '宿主会话记录已包含该请求：不重复投递，按证据推进状态',
            basis,
            at,
            status: status ?? record.status,
          })
        }
        if (observed.requestPresent !== false) {
          return entry(record, {
            disposition: 'needs_attention',
            code: 'cannot-confirm-delivery',
            detail: '宿主核查结果无法判定该请求是否已到达；不重复投递，等待人工核查',
            basis,
            at,
          })
        }
        // requestPresent === false：宿主日志确认没有该请求 → 确认未投递，可重投。
      }
      const result = await redeliverSaved(record, payload, { at, basis })
      if (!result.applied) {
        return entry(record, {
          disposition: 'needs_attention',
          code: result.reason === 'target-invalid' ? 'invalid-target' : 'recovery-skipped',
          detail: result.detail ?? '恢复期间消息状态已变化，未执行重投',
          basis: { source: 'recovery-guard', reason: result.reason },
          at,
          status: result.status ?? record.status,
        })
      }
      if (result.accepted) {
        return entry(record, {
          disposition: 'redelivered',
          code: 'host-confirmed-undelivered',
          detail: '宿主日志确认此前未投递：用同一 messageId/requestId 重投一次',
          basis,
          at,
          status: result.status ?? MESSAGE_STATES.ADMITTED,
        })
      }
      return entry(record, {
        disposition: 'retryable',
        code: 'recovery-redelivery-failed',
        detail: `恢复重投未被宿主接纳：${result.error ?? 'accepted=false'}`,
        basis,
        at,
        status: result.status ?? MESSAGE_STATES.FAILED,
      })
    }

    // admitted / seen：已投递（可能已消费）→ 绝不重投，只按证据推进或标注等待。
    if (endedGap) {
      return entry(record, {
        disposition: 'needs_attention',
        code: 'attempt-ended-unconfirmed',
        detail: `消息已投递，但 ${endedGap.detail}；缺少足够消费证据，不猜测为已处理，等待人工核查`,
        basis: { gaps: target.gaps },
        at,
      })
    }
    if (target.gaps.length > 0) {
      return entry(record, {
        disposition: 'needs_attention',
        code: 'invalid-target',
        detail: `消息已投递，但投递目标不可用：${target.gaps.map((gap) => gap.detail).join('；')}`,
        basis: { gaps: target.gaps },
        at,
      })
    }
    const inspection = await inspectHost(gateway, { sessionId: target.sessionId, requestId: record.requestId })
    if (!inspection.available) {
      return entry(record, {
        disposition: 'waiting',
        code: record.status === MESSAGE_STATES.ADMITTED ? 'awaiting-consumption-evidence' : 'awaiting-processed-evidence',
        detail: `缺少宿主核查能力（${inspection.reason}）：保持 ${record.status} 等待证据，不重复投递`,
        basis: { source: 'message-state' },
        at,
      })
    }
    const observed = inspection.result
    const basis = observed.basis ?? { source: 'host-session-log' }
    if (observed.sessionAlive === false) {
      return entry(record, {
        disposition: 'needs_attention',
        code: 'session-ended',
        detail: '宿主会话已不存在，无法核对消费证据；不重复投递，等待人工核查',
        basis,
        at,
      })
    }
    if (observed.requestPresent === false) {
      return entry(record, {
        disposition: 'needs_attention',
        code: 'host-contradicts-admitted',
        detail: '消息状态显示已接纳，但宿主会话记录中找不到该请求；不重复投递，等待人工核查',
        basis,
        at,
      })
    }
    const before = record.status
    const status = await applyHostEvidence(record.id, observed, at, basis)
    if (status && status !== before) {
      return entry(record, {
        disposition: 'advanced',
        code: status === MESSAGE_STATES.PROCESSED ? 'host-confirmed-processed' : 'host-confirmed-visible',
        detail: `按宿主证据推进到 ${status}；未重复投递`,
        basis,
        at,
        status,
      })
    }
    return entry(record, {
      disposition: 'waiting',
      code:
        record.status === MESSAGE_STATES.ADMITTED ? 'awaiting-consumption-evidence' : 'awaiting-processed-evidence',
      detail: `宿主暂未提供进一步消费证据：保持 ${record.status} 等待，不重复投递`,
      basis,
      at,
    })
  }

  async function runRecovery() {
    const startedAt = clock.now()
    const runId = runIdFactory()
    const snapshot = await store.read()
    const records = Object.values(snapshot.messages ?? {})
      .filter(isGradedMessage)
      .sort((left, right) =>
        String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? '')) ||
        String(left.id).localeCompare(String(right.id)),
      )

    let outboxListing = { entries: [], unreadable: 0 }
    if (outbox && typeof outbox.list === 'function') {
      outboxListing = await outbox.list().catch(() => ({ entries: [], unreadable: 1 }))
    }
    const payloadById = new Map()
    for (const payload of outboxListing.entries) {
      if (payload && nonEmptyString(payload.messageId)) payloadById.set(payload.messageId, payload)
    }

    const entries = []
    for (const record of records) {
      entries.push(await reconcile(record, payloadById.get(record.id) ?? null))
    }

    // outbox 清理：孤儿条目、以及消息已不再是 saved 的陈旧正文。
    const outboxStats = {
      entries: outboxListing.entries.length,
      unreadable: outboxListing.unreadable,
      orphansRemoved: 0,
      staleRemoved: 0,
    }
    if (outbox && typeof outbox.remove === 'function') {
      const after = await store.read()
      for (const [messageId] of payloadById) {
        const record = after.messages?.[messageId]
        if (!record) {
          await outbox.remove(messageId).catch(() => {})
          outboxStats.orphansRemoved += 1
          continue
        }
        if (!isGradedMessage(record) || record.status !== MESSAGE_STATES.SAVED) {
          await outbox.remove(messageId).catch(() => {})
          outboxStats.staleRemoved += 1
        }
      }
    }

    const counts = emptyCounts()
    counts.inspected = entries.length
    for (const item of entries) countDisposition(counts, item.disposition)

    const legacyOutbound = Object.values(snapshot.messages ?? {}).filter(
      (record) => record && record.direction === 'outbound' && !isGradedMessage(record),
    )
    const gaps = []
    if (legacyOutbound.length > 0) {
      gaps.push({
        code: 'legacy-outbound-not-recovered',
        count: legacyOutbound.length,
        detail:
          '票 09/12 的分析/审查出站请求只有 accepted 记录、没有投递前持久化；本票不改写它们的尝试状态，恢复动作属后续票据',
      })
    }

    const finishedAt = clock.now()
    const report = {
      version: DELIVERY_RECOVERY_VERSION,
      id: runId,
      startedAt,
      finishedAt,
      counts,
      dispositions: [...DISPOSITIONS],
      messages: entries.slice(0, REPORT_ENTRY_LIMIT),
      outbox: outboxStats,
      gaps,
    }

    await store.mutate((state) => {
      if (!state.recovery || typeof state.recovery !== 'object') state.recovery = { latest: null, runs: [] }
      const runs = Array.isArray(state.recovery.runs) ? state.recovery.runs : []
      runs.push({ id: runId, startedAt, finishedAt, counts })
      state.recovery.runs = runs.slice(-RUN_HISTORY_LIMIT)
      state.recovery.latest = report
      for (const item of entries) {
        const record = state.messages?.[item.messageId]
        if (!isGradedMessage(record)) continue
        record.recovery = {
          runId,
          at: finishedAt,
          outcome: item.disposition,
          code: item.code,
          detail: item.detail,
          basis: item.basis ?? null,
        }
      }
      // 需要人工处理的恢复结论同步生成通知（去重/合并由票 11 的通知模块负责）。
      if (typeof notify === 'function') {
        const byTask = new Map()
        for (const item of entries) {
          if (item.disposition !== 'needs_attention') continue
          const list = byTask.get(item.taskId) ?? []
          list.push(item)
          byTask.set(item.taskId, list)
        }
        for (const [taskId, items] of byTask) {
          try {
            notify(state, {
              taskId,
              at: finishedAt,
              attemptId: items[0]?.attemptId ?? null,
              items,
            })
          } catch {
            // 通知失败不回滚恢复结论，也不让恢复流程失败。
          }
        }
      }
    })

    return report
  }

  async function getReport() {
    const state = await store.read()
    return state.recovery?.latest ?? null
  }

  return { recover, getReport }
}
