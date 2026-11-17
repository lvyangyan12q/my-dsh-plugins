/**
 * 独立复盘编排（票 22）。
 *
 * 编排边界（由 hub-service 的审查通过 / 用户验收入口转入）：
 * - `scheduleInDraft`：任务审查通过（实施审查）或纯分析任务验收后，只在任务记录里**登记**
 *   复盘待派发（幂等：同一任务同一事件最多一次；每任务默认只保留一份复盘）。登记是同步的、
 *   不创建会话，因此不阻塞已通过审查的结果回传。
 * - `run`：后台运行器（单并发）。同一时刻最多派发一个复盘会话；开关关闭时不派发新复盘。
 * - `onTurnEnd`：复盘会话回合结束 → 解析结构化草稿，按知识政策状态合成记录（政策不可读时
 *   暂停知识提炼），写就绪通知；失败只记录在复盘自身，不改变任务业务结果。
 * - `confirm`：用户确认/纠正 → 只追加任务记录里的确认状态（谁、何时、内容哈希），
 *   **不写 Vault / Wiki / 索引 / 报告目录，不触发知识维护**。
 *
 * 复盘会话是独立于执行者与审查者的新会话（固定 `read-only`），只接收不可变报告事件与审查
 * 结论的引用/摘要，不接收完整转录。知识维护（23）、复用验证（24）与客户端面板不在本票范围。
 */
import { createHash } from 'node:crypto'
import { appendHistory } from './history.js'
import { ConflictError, NotFoundError, ValidationError } from './errors.js'
import { buildRetrospectivePrompt } from './prompts.js'
import { READ_ONLY } from './read-only-policy.js'
import { documentTitle, summarizeDocument } from './context-pack.js'
import {
  buildRetrospectiveFacts,
  composeRetrospectiveRecord,
  normalizeKnowledgeBasis,
  parseRetrospectiveDraft,
  retrospectiveView,
} from './retrospective-draft.js'

export const RETROSPECTIVE_KIND = 'retrospective'
export const RETROSPECTIVE_STATUS = Object.freeze({
  QUEUED: 'queued',
  DISPATCHING: 'dispatching',
  RUNNING: 'running',
  DRAFT_READY: 'draft_ready',
  FAILED: 'failed',
  CONFIRMED: 'confirmed',
  CORRECTED: 'corrected',
})

const ACTIVE_STATUSES = [RETROSPECTIVE_STATUS.DISPATCHING, RETROSPECTIVE_STATUS.RUNNING]
const READY_STATUSES = [
  RETROSPECTIVE_STATUS.DRAFT_READY,
  RETROSPECTIVE_STATUS.CONFIRMED,
  RETROSPECTIVE_STATUS.CORRECTED,
]
const MAX_CORRECTION = 2000
const MAX_NOTE = 1000

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

function truncate(value, limit) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return null
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function retrospectiveTitle(title) {
  const text = `复盘：${String(title ?? '')}`.trim()
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

export class RetrospectiveCoordinator {
  /**
   * @param {object} options
   * @param {object} options.store 任务存储
   * @param {object} options.gateway 会话网关（createSession/prompt）
   * @param {object} options.clock 时钟
   * @param {object} options.ids 标识生成
   * @param {{ source?: object | null } | null} [options.knowledge] 知识接入（只读政策判定）
   * @param {Function | null} [options.notify] 关键事件通知端口（票 11）：(stateDraft, event) => void
   * @param {boolean} [options.enabled] 后台复盘开关；关闭后不派发新复盘
   * @param {string} [options.sandboxMode] 复盘会话 sandbox（固定 read-only）
   */
  constructor({
    store,
    gateway,
    clock,
    ids,
    knowledge = null,
    notify = null,
    enabled = true,
    sandboxMode = READ_ONLY,
  } = {}) {
    if (!store) throw new Error('RetrospectiveCoordinator 需要任务存储（store）')
    if (!gateway) throw new Error('RetrospectiveCoordinator 需要会话网关（gateway）')
    this.store = store
    this.gateway = gateway
    this.clock = clock
    this.ids = ids
    this.knowledge =
      knowledge && typeof knowledge === 'object' && knowledge.source && typeof knowledge.source === 'object'
        ? { source: knowledge.source }
        : { source: null }
    this.notify = typeof notify === 'function' ? notify : null
    this.enabled = enabled !== false
    this.sandboxMode = nonEmptyString(sandboxMode) ? sandboxMode.trim() : READ_ONLY
    this.inFlight = null
  }

  isEnabled() {
    return this.enabled
  }

  /** 后台复盘开关。关闭只影响后续派发；已登记未派发的复盘在重新开启后才会运行。 */
  setEnabled(enabled) {
    this.enabled = enabled !== false
    return { enabled: this.enabled }
  }

  // ---------------------------------------------------------------- 登记（同步、非阻塞）

  /**
   * 在状态草稿上登记待派发复盘（必须由 `store.mutate` 的草稿调用，与业务状态原子落盘）。
   * 幂等：同一任务已有复盘记录、或同一事件已登记时只写历史，不重复登记。
   * @param {object} draft 状态草稿
   * @param {{ taskId: string, trigger: string, phase?: string | null, round?: number | null,
   *   reviewId?: string | null, attemptId?: string | null }} input
   * @returns {{ scheduled: boolean, retrospectiveId?: string, reason?: string }}
   */
  scheduleInDraft(draft, { taskId, trigger, phase = null, round = null, reviewId = null, attemptId = null } = {}) {
    if (!draft || typeof draft !== 'object') return { scheduled: false, reason: 'invalid-state' }
    const at = this.clock.now()
    if (!this.enabled) {
      this.#appendHistory(draft, {
        kind: 'retrospective-skipped',
        taskId: nonEmptyString(taskId) ? taskId : null,
        at,
        summary: '后台复盘已关闭，不派发新复盘',
      })
      return { scheduled: false, reason: 'disabled' }
    }
    const task = nonEmptyString(taskId) ? draft.tasks?.[taskId] : null
    if (!task) return { scheduled: false, reason: 'unknown-task' }
    draft.retrospectives ??= {}
    if (nonEmptyString(task.retrospectiveId) && draft.retrospectives[task.retrospectiveId]) {
      this.#appendHistory(draft, {
        kind: 'retrospective-already-scheduled',
        taskId,
        at,
        summary: `任务已有复盘记录：${task.retrospectiveId}`,
      })
      return { scheduled: false, reason: 'already-scheduled', retrospectiveId: task.retrospectiveId }
    }
    const eventKey = this.#eventKey({ taskId, trigger, reviewId, attemptId })
    if (draft.retrospectives[eventKey]) {
      this.#appendHistory(draft, {
        kind: 'retrospective-already-scheduled',
        taskId,
        at,
        summary: `同一报告事件已登记复盘：${eventKey}`,
      })
      return { scheduled: false, reason: 'duplicate-event', retrospectiveId: eventKey }
    }
    draft.retrospectives[eventKey] = {
      id: eventKey,
      taskId,
      eventKey,
      trigger: nonEmptyString(trigger) ? trigger.trim() : 'unknown',
      phase,
      round,
      reviewId,
      sourceAttemptId: attemptId,
      status: RETROSPECTIVE_STATUS.QUEUED,
      createdAt: at,
      queuedAt: at,
      updatedAt: at,
      dispatchedAt: null,
      readyAt: null,
      failedAt: null,
      attemptId: null,
      requestedSessionId: null,
      sessionId: null,
      requestId: null,
      sandboxMode: this.sandboxMode,
      factRefs: [],
      knowledge: null,
      sections: null,
      contentHash: null,
      note: null,
      gaps: [],
      pausedExtraction: null,
      error: null,
      confirmations: [],
    }
    task.retrospectiveId = eventKey
    task.updatedAt = at
    return { scheduled: true, retrospectiveId: eventKey }
  }

  // ---------------------------------------------------------------- 后台派发（单并发）

  /**
   * 运行后台复盘：同一时刻最多一个复盘会话；没有待派发项时返回 `idle`。
   * 并发调用合并为同一次运行；开关关闭时返回 `disabled` 且不派发。
   */
  async run() {
    if (!this.enabled) return { outcome: 'disabled' }
    if (this.inFlight) return this.inFlight
    const run = this.#drain().finally(() => {
      if (this.inFlight === run) this.inFlight = null
    })
    this.inFlight = run
    return run
  }

  // ---------------------------------------------------------------- 回合结束

  /**
   * 复盘会话回合结束：解析草稿并落库。重复/迟到结果只进历史，不覆盖已有草稿。
   * @param {object} attempt 已被协调层原子认领的复盘尝试
   * @param {{ finalText?: string, reason?: { kind?: string } }} payload
   */
  async onTurnEnd(attempt, payload = {}) {
    const state = await this.store.read()
    const record = this.#findRecordForAttempt(state, attempt)
    if (!record || record.attemptId !== attempt.id || record.status !== RETROSPECTIVE_STATUS.RUNNING) {
      await this.#recordHistory({
        kind: 'stale-retrospective-report',
        taskId: attempt?.taskId ?? null,
        attemptId: attempt?.id ?? null,
        sessionId: attempt?.sessionId ?? null,
        requestId: payload?.requestId ?? null,
        summary: '复盘尝试不是当前运行中的复盘',
      })
      await this.#markAttempt(attempt?.id, 'superseded')
      return { outcome: 'ignored', reason: 'stale-retrospective' }
    }
    const reason = payload?.reason?.kind ?? 'unknown'
    if (reason !== 'completed') {
      return this.#fail(record.id, attempt.id, {
        code: 'retrospective-session-not-completed',
        message: `复盘会话未正常结束（${reason}）；任务结果不受影响`,
      })
    }
    const parsed = parseRetrospectiveDraft(typeof payload.finalText === 'string' ? payload.finalText : '')
    if (!parsed.ok) {
      return this.#fail(record.id, attempt.id, { code: parsed.code, message: parsed.message })
    }
    const at = this.clock.now()
    const composed = composeRetrospectiveRecord({
      taskId: record.taskId,
      eventKey: record.eventKey,
      trigger: record.trigger,
      parsed: parsed.draft,
      knowledge: record.knowledge,
      knownRefs: record.factRefs,
      source: { attemptId: attempt.id, sessionId: attempt.sessionId, kind: RETROSPECTIVE_KIND },
      generatedAt: at,
    })
    await this.store.mutate((draft) => {
      const target = draft.retrospectives?.[record.id]
      if (!target || target.status !== RETROSPECTIVE_STATUS.RUNNING) return
      const currentAttempt = draft.attempts[attempt.id]
      target.status = RETROSPECTIVE_STATUS.DRAFT_READY
      target.readyAt = at
      target.updatedAt = at
      target.knowledge = composed.knowledge
      target.sections = composed.sections
      target.gaps = composed.gaps
      target.note = composed.note
      target.pausedExtraction = composed.pausedExtraction
      target.contentHash = composed.contentHash
      target.generatedAt = composed.generatedAt
      target.source = composed.source
      if (currentAttempt) {
        currentAttempt.status = 'reported'
        currentAttempt.endedAt = at
      }
      const task = draft.tasks[target.taskId]
      if (task) {
        task.updatedAt = at
        const detail = composed.note ?? composed.sections.confirmedResults[0]?.text ?? '复盘草稿已就绪，等待用户确认'
        this.#notifyEvent(draft, {
          taskId: target.taskId,
          attemptId: attempt.id,
          type: 'delivery',
          kind: 'retrospective-ready',
          title: task.title,
          detail,
          at,
        })
      }
    })
    return { outcome: 'retrospective_ready', taskId: record.taskId, retrospectiveId: record.id }
  }

  // ---------------------------------------------------------------- 查询与确认

  /** 任务当前复盘视图；未知任务或没有复盘时返回 null。 */
  async get(taskId) {
    if (!nonEmptyString(taskId)) return null
    const state = await this.store.read()
    const task = state.tasks?.[taskId]
    if (!task) return null
    return retrospectiveView(this.#recordForTask(state, task))
  }

  /**
   * 用户确认或纠正复盘草稿：**只追加任务记录里的确认状态**（谁、何时、内容哈希）。
   * 不写 Vault / Wiki / 索引 / 报告目录，不触发知识维护，也不改动业务状态。
   * @param {string} taskId
   * @param {{ by?: string, decision?: 'confirmed' | 'corrected', note?: string | null, correction?: string | null }} input
   */
  async confirm(taskId, { by = 'user', decision = 'confirmed', note = null, correction = null } = {}) {
    if (!nonEmptyString(taskId)) {
      throw new ValidationError('task-id-required', '复盘确认需要 taskId', { details: { field: 'taskId' } })
    }
    const state = await this.store.read()
    const task = state.tasks?.[taskId]
    if (!task) throw new NotFoundError('task-not-found', `未知任务：${taskId}`)
    const record = this.#recordForTask(state, task)
    if (!record) throw new NotFoundError('retrospective-not-found', '该任务还没有复盘草稿')
    if (!READY_STATUSES.includes(record.status)) {
      throw new ConflictError('retrospective-not-ready', '复盘草稿尚未就绪，不能确认', {
        details: { taskId, status: record.status },
      })
    }
    const normalizedDecision = nonEmptyString(decision) ? decision.trim() : 'confirmed'
    if (normalizedDecision !== 'confirmed' && normalizedDecision !== 'corrected') {
      throw new ValidationError('retrospective-decision-invalid', `不支持的复盘确认结论：${normalizedDecision}`, {
        details: { field: 'decision', options: ['confirmed', 'corrected'] },
      })
    }
    let correctionText = null
    if (normalizedDecision === 'corrected') {
      correctionText = nonEmptyString(correction) ? correction.trim() : ''
      if (correctionText === '') {
        throw new ValidationError('retrospective-correction-required', '纠正复盘需要给出纠正内容', {
          details: { field: 'correction' },
        })
      }
      if (correctionText.length > MAX_CORRECTION) {
        throw new ValidationError('retrospective-correction-too-long', `纠正内容不能超过 ${MAX_CORRECTION} 字`, {
          details: { field: 'correction', limit: MAX_CORRECTION },
        })
      }
    }
    const at = this.clock.now()
    const entry = {
      by: nonEmptyString(by) ? by.trim() : 'user',
      at,
      decision: normalizedDecision,
      contentHash: record.contentHash,
      note: truncate(note, MAX_NOTE),
      correction: correctionText,
      correctionHash: correctionText ? createHash('sha256').update(correctionText).digest('hex') : null,
    }
    await this.store.mutate((draft) => {
      const target = draft.retrospectives?.[record.id]
      if (!target) return
      target.confirmations ??= []
      target.confirmations.push(entry)
      target.status =
        normalizedDecision === 'corrected' ? RETROSPECTIVE_STATUS.CORRECTED : RETROSPECTIVE_STATUS.CONFIRMED
      target.confirmedAt = at
      target.updatedAt = at
      const task = draft.tasks[target.taskId]
      if (task) task.updatedAt = at
      this.#appendHistory(draft, {
        kind: 'retrospective-confirmed',
        taskId: target.taskId,
        at,
        summary: `${normalizedDecision}（${entry.by}）；内容哈希 ${entry.contentHash ?? 'unknown'}`,
      })
    })
    const next = await this.store.read()
    return retrospectiveView(this.#recordForTask(next, next.tasks?.[taskId]))
  }

  // ---------------------------------------------------------------- 内部

  #eventKey({ taskId, trigger, reviewId, attemptId }) {
    if (trigger === 'implementation-review' && nonEmptyString(reviewId)) {
      return `${taskId}:retrospective:implementation-review:${reviewId}`
    }
    if (trigger === 'accepted') return `${taskId}:retrospective:accepted`
    const suffix = nonEmptyString(attemptId) ? attemptId : nonEmptyString(reviewId) ? reviewId : 'default'
    return `${taskId}:retrospective:${String(trigger ?? 'default')}:${suffix}`
  }

  #recordForTask(state, task) {
    if (!task) return null
    const id = task.retrospectiveId
    if (!nonEmptyString(id)) return null
    return state.retrospectives?.[id] ?? null
  }

  #findRecordForAttempt(state, attempt) {
    if (!attempt) return null
    if (nonEmptyString(attempt.retrospectiveId)) {
      const byId = state.retrospectives?.[attempt.retrospectiveId]
      if (byId) return byId
    }
    return Object.values(state.retrospectives ?? {}).find((record) => record?.attemptId === attempt.id) ?? null
  }

  async #drain() {
    const state = await this.store.read()
    const records = Object.values(state.retrospectives ?? {}).filter((record) => record && typeof record === 'object')
    const active = records.find((record) => ACTIVE_STATUSES.includes(record.status))
    if (active) return { outcome: 'busy', retrospectiveId: active.id }
    const queued = records
      .filter((record) => record.status === RETROSPECTIVE_STATUS.QUEUED)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
    if (queued.length === 0) return { outcome: 'idle' }
    return this.#dispatch(queued[0].id)
  }

  async #dispatch(retrospectiveId) {
    const state = await this.store.read()
    const record = state.retrospectives?.[retrospectiveId]
    if (!record) return { outcome: 'idle' }
    if (record.status !== RETROSPECTIVE_STATUS.QUEUED) return { outcome: 'busy', retrospectiveId }
    const task = state.tasks?.[record.taskId]
    if (!task) {
      return this.#fail(retrospectiveId, null, {
        code: 'retrospective-task-missing',
        message: '复盘关联的任务不存在，无法派发复盘会话',
      })
    }
    const knowledge = await this.#readKnowledge()
    const reports = (task.reportIds ?? []).map((id) => state.reports?.[id]).filter(Boolean)
    const reviews = (task.reviewIds ?? []).map((id) => state.reviews?.[id]).filter(Boolean)
    const facts = buildRetrospectiveFacts({
      task,
      reports,
      reviews,
      implementationReview: task.implementationReview ?? null,
    })
    const at = this.clock.now()
    const attemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    const requestId = `${retrospectiveId}:request`

    await this.store.mutate((draft) => {
      const target = draft.retrospectives?.[retrospectiveId]
      if (!target) return
      target.status = RETROSPECTIVE_STATUS.DISPATCHING
      target.attemptId = attemptId
      target.requestedSessionId = requestedSessionId
      target.requestId = requestId
      target.knowledge = normalizeKnowledgeBasis(knowledge)
      target.factRefs = [...facts.refs]
      target.updatedAt = at
      const currentTask = draft.tasks[target.taskId]
      if (currentTask) {
        currentTask.attemptIds ??= []
        currentTask.attemptIds.push(attemptId)
        currentTask.updatedAt = at
      }
      draft.attempts[attemptId] = {
        id: attemptId,
        taskId: target.taskId,
        kind: RETROSPECTIVE_KIND,
        retrospectiveId,
        status: 'dispatching',
        requestedSessionId,
        sessionId: null,
        workspaceId: null,
        sandboxMode: this.sandboxMode,
        readOnlyEnforced: null,
        requestId,
        cwd: task.workspace?.path ?? null,
        startedAt: at,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
    })

    let created
    try {
      created = await this.gateway.createSession({
        cwd: task.workspace?.path ?? null,
        sessionId: requestedSessionId,
        title: retrospectiveTitle(task.title),
        sandboxMode: this.sandboxMode,
      })
    } catch (error) {
      return this.#fail(retrospectiveId, attemptId, {
        code: 'retrospective-session-create-failed',
        message: `创建复盘会话失败：${String(error?.message ?? error)}`,
      })
    }
    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      return this.#fail(retrospectiveId, attemptId, {
        code: 'session-id-missing',
        message: '宿主未返回复盘会话身份；不假定请求值已生效',
      })
    }
    if (created.readOnlyEnforced !== true) {
      await this.store.mutate((draft) => {
        const attempt = draft.attempts[attemptId]
        if (attempt) {
          attempt.sessionId = actualSessionId
          attempt.workspaceId = created.workspaceId ?? null
          attempt.readOnlyEnforced = false
          attempt.error = { code: 'read-only-not-enforced', message: '宿主未确认复盘会话 read-only 生效' }
        }
      })
      return this.#fail(retrospectiveId, attemptId, {
        code: 'read-only-not-enforced',
        message: '宿主未确认复盘会话的 read-only 沙箱生效；未投递复盘请求',
      })
    }
    await this.store.mutate((draft) => {
      const attempt = draft.attempts[attemptId]
      if (attempt) {
        attempt.sessionId = actualSessionId
        attempt.workspaceId = created.workspaceId ?? null
        attempt.readOnlyEnforced = true
      }
      const target = draft.retrospectives?.[retrospectiveId]
      if (target) target.sessionId = actualSessionId
    })

    let accepted = false
    let promptError = null
    try {
      const value = await this.gateway.prompt({
        sessionId: actualSessionId,
        requestId,
        mode: 'queue',
        content: [
          {
            type: 'text',
            text: buildRetrospectivePrompt({ task, facts, knowledge }),
          },
        ],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      return this.#fail(retrospectiveId, attemptId, {
        code: 'retrospective-prompt-not-accepted',
        message: `宿主未接纳复盘请求：${String(promptError?.message ?? 'accepted=false')}`,
      })
    }

    const dispatchedAt = this.clock.now()
    const messageId = this.ids.message()
    await this.store.mutate((draft) => {
      const attempt = draft.attempts[attemptId]
      if (attempt) {
        attempt.status = 'running'
        attempt.dispatchedAt = dispatchedAt
      }
      const target = draft.retrospectives?.[retrospectiveId]
      if (target) {
        target.status = RETROSPECTIVE_STATUS.RUNNING
        target.dispatchedAt = dispatchedAt
        target.updatedAt = dispatchedAt
      }
      draft.messages[messageId] = {
        id: messageId,
        taskId: record.taskId,
        attemptId,
        direction: 'outbound',
        kind: 'retrospective-prompt',
        status: 'accepted',
        requestId,
        sessionId: actualSessionId,
        createdAt: dispatchedAt,
      }
      const currentTask = draft.tasks[record.taskId]
      if (currentTask) currentTask.updatedAt = dispatchedAt
    })
    return { outcome: 'dispatched', taskId: record.taskId, retrospectiveId }
  }

  /** 读取知识政策：只有政策可读才允许知识提炼；任何失败都按契约降级，不猜测。 */
  async #readKnowledge() {
    const source = this.knowledge?.source ?? null
    const at = this.clock.now()
    if (!source || typeof source.readPolicy !== 'function') {
      return normalizeKnowledgeBasis({
        status: 'degraded',
        gaps: [{ code: 'missingPolicy', message: '未接入知识源，知识政策不可读', path: null }],
      })
    }
    try {
      const result = await source.readPolicy()
      if (result?.ok === true) {
        return normalizeKnowledgeBasis({
          status: 'grounded',
          policy: {
            path: result.path ?? null,
            readAt: result.readAt ?? at,
            title: documentTitle(result.content),
            summary: summarizeDocument(result.content),
          },
          gaps: [],
        })
      }
      return normalizeKnowledgeBasis({
        status: 'degraded',
        gaps: [
          {
            code: result?.code === 'missingPolicy' ? 'missingPolicy' : (result?.code ?? 'missingPolicy'),
            message: result?.message ?? '知识政策不可读',
            path: result?.path ?? null,
          },
        ],
      })
    } catch (error) {
      return normalizeKnowledgeBasis({
        status: 'degraded',
        gaps: [{ code: 'parseError', message: `读取知识政策失败：${String(error?.message ?? error)}`, path: null }],
      })
    }
  }

  async #fail(retrospectiveId, attemptId, { code, message }) {
    const at = this.clock.now()
    let taskId = null
    await this.store.mutate((draft) => {
      const record = draft.retrospectives?.[retrospectiveId]
      if (!record) return
      taskId = record.taskId
      record.status = RETROSPECTIVE_STATUS.FAILED
      record.failedAt = at
      record.error = { code, message }
      record.updatedAt = at
      const targetAttempt = attemptId ? draft.attempts[attemptId] : null
      if (targetAttempt) {
        targetAttempt.status = 'failed'
        targetAttempt.endedAt = at
        targetAttempt.error = { code, message }
      }
      const task = draft.tasks[record.taskId]
      if (task) {
        task.updatedAt = at
        this.#notifyEvent(draft, {
          taskId: record.taskId,
          attemptId: attemptId ?? record.attemptId ?? null,
          type: 'failure',
          kind: 'retrospective-failed',
          title: task.title,
          detail: `${code}: ${message}`,
          at,
        })
      }
    })
    return { outcome: 'failed', taskId, retrospectiveId, error: { code, message } }
  }

  async #markAttempt(attemptId, status, at = null) {
    if (!nonEmptyString(attemptId)) return
    const endedAt = at ?? this.clock.now()
    await this.store.mutate((draft) => {
      const attempt = draft.attempts?.[attemptId]
      if (!attempt) return
      if (['running', 'dispatching', 'processing', 'reported'].includes(attempt.status)) {
        attempt.status = status
        attempt.endedAt = endedAt
      }
    })
  }

  #notifyEvent(draft, event) {
    if (!this.notify) return
    try {
      this.notify(draft, event)
    } catch {
      // 通知是旁路事实：失败不回滚复盘状态。
    }
  }

  #appendHistory(draft, fields) {
    const at = fields.at ?? this.clock.now()
    const id = typeof this.ids?.history === 'function' ? this.ids.history() : this.ids?.message?.()
    if (!id) return
    appendHistory(draft, { id, at, ...fields })
  }

  async #recordHistory(fields) {
    const at = this.clock.now()
    const id = typeof this.ids?.history === 'function' ? this.ids.history() : this.ids?.message?.()
    if (!id) return
    await this.store.mutate((draft) => {
      appendHistory(draft, { id, at, ...fields })
    })
  }
}
