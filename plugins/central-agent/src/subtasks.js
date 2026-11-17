/**
 * 跨工作区子任务协调（票 19）。
 *
 * 一个需求覆盖多个工作区时，中枢不把多个工作区塞进一个执行会话，也不把它们合并成
 * 一个「任务工作区」：总任务记录覆盖集合，每个工作区一个子任务，各自绑定自己的
 * 工作区、分析尝试与会话。子任务并行派发；单个子任务失败不阻塞其他子任务。
 *
 * 本模块只负责子任务的派发与事实记录；统一方案汇总（工作区范围、依赖顺序、验收条件、
 * 证据引用）在 `plan-aggregation.js`。跨工作区实施、联调、验收与串行集成在
 * `cross-workspace-execution.js`（票 20），由 `hub-service.js` 路由。
 */
import { nonEmptyString } from './util/strings.js'
import { buildKnowledgeContext } from './context-pack.js'
import { buildKnowledgeUsage, knowledgeUsageView } from './knowledge-usage.js'
import { buildSubtaskAnalysisPrompt } from './prompts.js'
import { DEFAULT_NOTIFICATION_MERGE_WINDOW_MS, recordNotification } from './notifications.js'
import { appendHistory } from './history.js'
import { normalizeWorkspaceRelativePath, parseAnalysisReport, parseJsonObjects } from './report-parser.js'
import { buildUnifiedPlan, recordUnifiedPlan } from './plan-aggregation.js'
import { currentStopEpoch, isAttemptEpochCurrent, isStopFenced } from './stop-epoch.js'

export const READ_ONLY_SANDBOX = 'read-only'
export const CROSS_WORKSPACE_KIND = 'cross-workspace'

export const SUBTASK_STATUS = Object.freeze({
  DISPATCHING: 'dispatching',
  RUNNING: 'analysis_running',
  REPORTED: 'reported',
  FAILED: 'failed',
  BLOCKED: 'blocked',
})

export const TERMINAL_SUBTASK_STATUSES = Object.freeze([
  SUBTASK_STATUS.REPORTED,
  SUBTASK_STATUS.FAILED,
  SUBTASK_STATUS.BLOCKED,
])

const MAX_TITLE = 60
const MAX_INTERFACES = 20
const MAX_DEPENDS = 20
const MAX_SCOPE_PATHS = 100
const MAX_ACCEPTANCE = 20
const MAX_TEXT = 500

function truncate(value, max) {
  const text = String(value ?? '').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * 解析子任务分析报告：标准分析报告（摘要/发现/证据）+ 跨工作区协作字段。
 * 额外字段只做形状与边界校验；不合法时整份报告判为不可用（不猜测、不补全）。
 */
export function parseSubtaskReport(text) {
  const base = parseAnalysisReport(text)
  if (!base.ok) return base
  const objects = parseJsonObjects(text)
  const selected =
    objects.find((value) => value?.kind === 'analysis') ??
    objects.find((value) => value?.kind === undefined && value?.verdict === undefined) ??
    null
  const extras = normalizeSubtaskExtras(selected)
  if (!extras.ok) return extras
  return { ok: true, report: { ...base.report, ...extras.fields } }
}

function invalidReport(message) {
  return { ok: false, code: 'subtask-report-invalid', message }
}

function normalizeSubtaskExtras(selected) {
  const source = selected && typeof selected === 'object' ? selected : {}

  const interfaces = []
  if (source.interfaces !== undefined && source.interfaces !== null) {
    if (!Array.isArray(source.interfaces)) return invalidReport('interfaces 必须是数组')
    for (const item of source.interfaces.slice(0, MAX_INTERFACES)) {
      if (typeof item === 'string' && item.trim() !== '') {
        interfaces.push({ name: truncate(item, MAX_TEXT), description: null })
        continue
      }
      if (!item || typeof item !== 'object' || !nonEmptyString(item.name)) {
        return invalidReport('interfaces 条目必须是字符串或带 name 的对象')
      }
      interfaces.push({
        name: truncate(item.name, MAX_TEXT),
        description: nonEmptyString(item.description) ? truncate(item.description, MAX_TEXT) : null,
      })
    }
  }

  const dependsOn = []
  if (source.dependsOn !== undefined && source.dependsOn !== null) {
    if (!Array.isArray(source.dependsOn)) return invalidReport('dependsOn 必须是数组')
    for (const item of source.dependsOn.slice(0, MAX_DEPENDS)) {
      if (typeof item === 'string' && item.trim() !== '') dependsOn.push(item.trim())
    }
  }

  const modifications = []
  if (source.modifications !== undefined && source.modifications !== null) {
    if (!Array.isArray(source.modifications)) return invalidReport('modifications 必须是数组')
    for (const item of source.modifications.slice(0, MAX_SCOPE_PATHS)) {
      const resolved = normalizeWorkspaceRelativePath(item)
      if (resolved.error) {
        return invalidReport(`modifications 路径不合法（${resolved.error}）：${String(item ?? '')}`)
      }
      modifications.push(resolved.path)
    }
  }

  const acceptance = []
  if (source.acceptance !== undefined && source.acceptance !== null) {
    if (!Array.isArray(source.acceptance)) return invalidReport('acceptance 必须是数组')
    for (const item of source.acceptance.slice(0, MAX_ACCEPTANCE)) {
      const text = typeof item === 'string' ? item : item?.criterion
      if (typeof text === 'string' && text.trim() !== '') acceptance.push(truncate(text, MAX_TEXT))
    }
  }

  return { ok: true, fields: { interfaces, dependsOn, modifications, acceptance } }
}

export function isCrossWorkspaceTask(task) {
  return task?.kind === CROSS_WORKSPACE_KIND
}

/** 读取总任务的子任务记录（按 `subtaskIds` 顺序；缺失记录跳过，由视图/缺口报告）。 */
export function collectTaskSubtasks(state, task) {
  const ids = Array.isArray(task?.subtaskIds) ? task.subtaskIds : []
  return ids.map((id) => state?.subtasks?.[id] ?? null).filter(Boolean)
}

/** 子任务视图：只给工作区、尝试/会话绑定、结论摘要与失败事实，不含完整转录。 */
export function subtaskView(state, subtask) {
  // 票 20：实施阶段优先使用实施尝试，分析阶段使用当前分析尝试。
  const execution = subtask.execution ?? null
  const attemptId = execution?.attemptId ?? subtask.currentAttemptId ?? null
  const attempt = attemptId !== null ? (state?.attempts?.[attemptId] ?? null) : null
  // 票 20：跨工作区实施/审查/集成事实（分析阶段为空），视图只给阶段、worktree、
  // 审查结论与失败事实，不复制完整报告正文。
  const review = execution?.review ?? null
  const latestRound = (review?.rounds ?? []).at(-1) ?? null
  return {
    id: subtask.id,
    taskId: subtask.taskId,
    status: subtask.status,
    workspace: subtask.workspace ? { ...subtask.workspace } : null,
    attemptId,
    sessionId: attempt?.sessionId ?? null,
    requestedSessionId: attempt?.requestedSessionId ?? null,
    requestId: attempt?.requestId ?? null,
    sandboxMode: attempt?.sandboxMode ?? null,
    readOnlyEnforced: attempt?.readOnlyEnforced ?? null,
    reportId: subtask.reportId ?? null,
    summary: subtask.summary ?? null,
    interfaces: (subtask.interfaces ?? []).map((item) => ({ ...item })),
    dependsOn: [...(subtask.dependsOn ?? [])],
    modifications: [...(subtask.modifications ?? [])],
    acceptance: [...(subtask.acceptance ?? [])],
    knowledgeStatus: subtask.knowledge?.status ?? null,
    // 票 24：子任务自己的知识使用事实（referenced / no-knowledge）。
    knowledgeUsage: knowledgeUsageView(subtask.knowledgeUsage),
    knowledgeUsageStatus: subtask.knowledgeUsage?.status ?? null,
    failure: subtask.failure ? { ...subtask.failure } : null,
    // 票 20：实施阶段事实。
    executionStatus: execution?.status ?? null,
    executionPhase: execution ? subtaskExecutionPhase(execution.status) : null,
    implementationSessionId: execution?.sessionId ?? null,
    implementationSandboxEnforced: execution?.sandboxEnforced ?? null,
    worktree: execution?.worktree ? { ...execution.worktree } : null,
    reviewVerdict: latestRound?.verdict ?? null,
    reviewId: latestRound?.reviewId ?? null,
    reviewRound: latestRound?.round ?? null,
    executionError: execution?.error ? { ...execution.error } : null,
    startedAt: attempt?.startedAt ?? execution?.startedAt ?? null,
    updatedAt: subtask.updatedAt ?? null,
  }
}

/** 子任务执行阶段（与 `cross-workspace-execution.js` 的映射保持一致）。 */
export function subtaskExecutionPhase(status) {
  switch (status) {
    case 'dispatching':
      return 'dispatch'
    case 'implementing':
    case 'rework_running':
      return 'implementation'
    case 'review_pending':
    case 'review_running':
      return 'review'
    case 'reviewed':
      return 'reviewed'
    case 'failed':
    case 'needs_attention':
      return 'attention'
    case 'stopped':
      return 'stopped'
    default:
      return null
  }
}

export function subtaskTitle(title, workspacePath) {
  const name = String(workspacePath ?? '')
    .split(/[\\/]/)
    .filter(Boolean)
    .at(-1)
  const text = `子任务：${String(title ?? '').trim()}（${name ?? '未命名工作区'}）`
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE)}…` : text
}

function workspaceName(path) {
  return (
    String(path ?? '')
      .split(/[\\/]/)
      .filter(Boolean)
      .at(-1) ?? String(path ?? '')
  )
}

/** 总任务记录：覆盖集合在 `workspaces`，没有单一 `workspace`；子任务各自绑定工作区。 */
export function createCrossWorkspaceTask({ id, title, description, intent, workspaces, at }) {
  return {
    id,
    kind: CROSS_WORKSPACE_KIND,
    title,
    description,
    intent,
    readOnly: true,
    status: 'subtasks_dispatching',
    workspace: null,
    workspaces: workspaces.map((workspace) => ({ ...workspace })),
    knowledge: null,
    knowledgeEffectIds: [],
    clarification: null,
    attention: null,
    decision: null,
    currentAttemptId: null,
    attemptIds: [],
    reportIds: [],
    reviewIds: [],
    plan: null,
    unifiedPlan: null,
    subtaskIds: [],
    approvalIds: [],
    activeApprovalId: null,
    baseline: null,
    worktree: null,
    implementation: null,
    handoffs: [],
    createdAt: at,
    updatedAt: at,
  }
}

export function createSubtaskRecord({ id, taskId, workspace, at }) {
  return {
    id,
    taskId,
    workspace: { ...workspace },
    status: SUBTASK_STATUS.DISPATCHING,
    currentAttemptId: null,
    attemptIds: [],
    reportIds: [],
    reportId: null,
    summary: null,
    interfaces: [],
    dependsOn: [],
    modifications: [],
    acceptance: [],
    knowledge: null,
    knowledgeUsage: null,
    knowledgeEffectIds: [],
    failure: null,
    createdAt: at,
    updatedAt: at,
  }
}

/**
 * 跨工作区子任务协调器。
 *
 * 端口全部注入：store / gateway / clock / ids；`knowledge` 为票 21 的知识配置，
 * 每个子任务按自己的工作区独立构建背景包（不可读时降级，不阻塞派发）；
 * `notify(state, event)` 把关键失败接入票 11 通知（同任务同类型窗口内合并）。
 */
export class SubtaskCoordinator {
  constructor({
    store,
    gateway,
    clock,
    ids,
    knowledge = null,
    notify = null,
    notificationMergeWindowMs = DEFAULT_NOTIFICATION_MERGE_WINDOW_MS,
  } = {}) {
    if (!store) throw new Error('SubtaskCoordinator 需要任务存储（store）')
    if (!gateway) throw new Error('SubtaskCoordinator 需要会话网关（gateway）')
    this.store = store
    this.gateway = gateway
    this.clock = clock
    this.ids = ids
    this.knowledge = knowledge ?? { source: null, topic: null, limits: null }
    this.notify = typeof notify === 'function' ? notify : null
    this.notificationMergeWindowMs =
      Number.isFinite(notificationMergeWindowMs) && notificationMergeWindowMs >= 0
        ? notificationMergeWindowMs
        : DEFAULT_NOTIFICATION_MERGE_WINDOW_MS
  }

  /**
   * 创建总任务与每工作区子任务，并行派发独立只读分析会话。
   * 返回 `{ outcome:'dispatched', taskId }`；单个子任务派发失败只记录在子任务上，
   * 不阻塞其他子任务，也不把总任务直接判为完成。
   * @param {{ description: string, title: string, intent: string, targets: object[], topic?: string | null }} input
   */
  async submit({ description, title, intent, targets, topic = null }) {
    const taskId = this.ids.task()
    const at = this.clock.now()
    const workspaces = targets.map((target) => ({
      path: target.canonical,
      requestedPath: target.requested,
      isGit: target.isGit,
    }))
    const drafts = workspaces.map((workspace) => ({ id: this.ids.subtask(), workspace }))

    await this.store.mutate((state) => {
      const task = createCrossWorkspaceTask({ id: taskId, title, description, intent, workspaces, at })
      state.tasks[taskId] = task
      for (const draft of drafts) {
        state.subtasks[draft.id] = createSubtaskRecord({
          id: draft.id,
          taskId,
          workspace: draft.workspace,
          at,
        })
        task.subtaskIds.push(draft.id)
      }
    })

    // 子任务之间并行：一个子任务派发失败（含意外异常）不影响其他子任务继续。
    const draftsResults = await Promise.allSettled(
      drafts.map((draft) =>
        this.#dispatchSubtask({
          taskId,
          description,
          title,
          subtaskId: draft.id,
          workspace: draft.workspace,
          siblings: workspaces.map((item) => item.path),
          topic,
        }),
      ),
    )
    for (const [index, result] of draftsResults.entries()) {
      if (result.status !== 'rejected') continue
      await this.#failDispatchByState(taskId, drafts[index].id, result.reason)
    }
    await this.#refreshAfterDispatch(taskId)
    return { outcome: 'dispatched', taskId }
  }

  async #dispatchSubtask({ taskId, description, title, subtaskId, workspace, siblings, topic }) {
    const startedAt = this.clock.now()
    const attemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    const requestId = `${taskId}:${subtaskId}:analysis:1`

    await this.store.mutate((state) => {
      const task = state.tasks[taskId]
      const subtask = state.subtasks[subtaskId]
      subtask.currentAttemptId = attemptId
      subtask.attemptIds.push(attemptId)
      subtask.status = SUBTASK_STATUS.DISPATCHING
      subtask.updatedAt = startedAt
      task.updatedAt = startedAt
      // 子任务尝试也挂在总任务的尝试链上：停止（票 13）据此取消/核查每个子任务会话。
      task.attemptIds.push(attemptId)
      state.attempts[attemptId] = {
        id: attemptId,
        taskId,
        subtaskId,
        kind: 'analysis',
        status: 'dispatching',
        stopEpoch: currentStopEpoch(task),
        requestedSessionId,
        sessionId: null,
        workspaceId: null,
        sandboxMode: READ_ONLY_SANDBOX,
        readOnlyEnforced: null,
        requestId,
        cwd: workspace.path,
        startedAt,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
    })

    // 知识背景包按子任务工作区独立构建；不可读时降级，不阻塞派发。
    const knowledge = await buildKnowledgeContext({
      source: this.knowledge.source,
      workspace: workspace.path,
      topic: nonEmptyString(topic) ? topic.trim() : this.knowledge.topic,
      limits: this.knowledge.limits,
      clock: this.clock,
    })
    await this.store.mutate((state) => {
      const subtask = state.subtasks[subtaskId]
      if (subtask) subtask.knowledge = knowledge
    })

    let created
    try {
      created = await this.gateway.createSession({
        cwd: workspace.path,
        sessionId: requestedSessionId,
        title: subtaskTitle(title, workspace.path),
        sandboxMode: READ_ONLY_SANDBOX,
      })
    } catch (error) {
      return this.#failSubtask({
        taskId,
        subtaskId,
        attemptId,
        code: 'subtask-session-create-failed',
        message: `创建子任务分析会话失败：${String(error?.message ?? error)}`,
      })
    }

    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      return this.#failSubtask({
        taskId,
        subtaskId,
        attemptId,
        code: 'session-id-missing',
        message: '宿主未返回子任务会话身份；不假定请求值已生效',
      })
    }
    if (created.readOnlyEnforced !== true) {
      // 无法确认只读边界时 fail closed：记录宿主返回身份，但不投递任何请求。
      return this.#failSubtask({
        taskId,
        subtaskId,
        attemptId,
        code: 'read-only-not-enforced',
        message: '宿主未确认子任务分析会话的 read-only 沙箱生效；未投递分析请求',
        sessionId: actualSessionId,
        workspaceId: created.workspaceId ?? null,
        readOnlyEnforced: false,
      })
    }

    // 先持久化宿主实际返回的会话 ID，再投递。
    await this.store.mutate((state) => {
      const attempt = state.attempts[attemptId]
      attempt.sessionId = actualSessionId
      attempt.workspaceId = created.workspaceId ?? null
      attempt.readOnlyEnforced = true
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
            text: buildSubtaskAnalysisPrompt({
              description,
              workspace: workspace.path,
              subtaskId,
              siblings: siblings.filter((path) => path !== workspace.path),
              knowledge,
            }),
          },
        ],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      return this.#failSubtask({
        taskId,
        subtaskId,
        attemptId,
        code: 'prompt-not-accepted',
        message: `宿主未接纳子任务分析请求：${String(promptError?.message ?? 'accepted=false')}`,
        sessionId: actualSessionId,
        workspaceId: created.workspaceId ?? null,
        readOnlyEnforced: true,
      })
    }

    const dispatchedAt = this.clock.now()
    const messageId = this.ids.message()
    // 票 24：子任务派发被接纳后才记录知识使用事实（失败不伪造引用）。
    const knowledgeUsage = buildKnowledgeUsage({
      pack: knowledge,
      taskId,
      attemptId,
      subtaskId,
      recordedAt: dispatchedAt,
    })
    await this.store.mutate((state) => {
      const attempt = state.attempts[attemptId]
      attempt.status = 'running'
      attempt.dispatchedAt = dispatchedAt
      const subtask = state.subtasks[subtaskId]
      subtask.status = SUBTASK_STATUS.RUNNING
      subtask.knowledgeUsage = knowledgeUsage
      subtask.updatedAt = dispatchedAt
      state.messages[messageId] = {
        id: messageId,
        taskId,
        subtaskId,
        attemptId,
        direction: 'outbound',
        kind: 'subtask-analysis-prompt',
        status: 'accepted',
        requestId,
        sessionId: actualSessionId,
        createdAt: dispatchedAt,
      }
      state.tasks[taskId].updatedAt = dispatchedAt
    })
    return { outcome: 'dispatched', subtaskId }
  }

  /** 子任务派发失败：只记录在该子任务与尝试上，不伪造会话或结论。 */
  async #failSubtask({
    taskId,
    subtaskId,
    attemptId,
    code,
    message,
    sessionId,
    workspaceId,
    readOnlyEnforced,
  }) {
    const at = this.clock.now()
    await this.store.mutate((state) => {
      const attempt = state.attempts[attemptId]
      if (attempt) {
        if (sessionId !== undefined) attempt.sessionId = sessionId
        if (workspaceId !== undefined) attempt.workspaceId = workspaceId
        if (readOnlyEnforced !== undefined) attempt.readOnlyEnforced = readOnlyEnforced
        attempt.status = 'failed'
        attempt.endedAt = at
        attempt.error = { code, message }
      }
      const subtask = state.subtasks[subtaskId]
      if (subtask) {
        subtask.status = SUBTASK_STATUS.FAILED
        subtask.failure = { code, message, at }
        subtask.updatedAt = at
      }
      const task = state.tasks[taskId]
      if (task) {
        task.updatedAt = at
        if (this.notify) {
          recordNotification(state, {
            id: typeof this.ids?.notification === 'function' ? this.ids.notification() : undefined,
            taskId,
            attemptId,
            type: 'failure',
            kind: code,
            title: task.title,
            detail: `${workspaceName(subtask?.workspace?.path)}：${message}`,
            at,
            mergeWindowMs: this.notificationMergeWindowMs,
          })
        }
      }
    })
    return { outcome: 'subtask_failed', taskId, subtaskId, code }
  }

  /**
   * 接收子任务分析会话的回合结束事实。
   *
   * 只有当前 `running` 尝试且 requestId 匹配的回报会改变事实；重复/迟到回报只进历史。
   * 子任务失败/阻断只影响该子任务，其他子任务继续；全部子任务有终态后才汇总统一方案。
   * @param {object} attempt 子任务分析尝试（带 `subtaskId`）
   * @param {{ requestId?: string, reason?: { kind?: string }, finalText?: string }} payload
   */
  async onTurnEnd(attempt, payload = {}) {
    const taskId = attempt?.taskId ?? null
    const subtaskId = attempt?.subtaskId ?? null
    if (!nonEmptyString(taskId) || !nonEmptyString(subtaskId)) {
      return { outcome: 'ignored', reason: 'not-a-subtask' }
    }
    // 原子认领：停止栅栏/代次优先，停止后的迟到子任务报告只进历史（票 13 语义）。
    const claim = await this.store.mutate((state) => {
      const task = state.tasks?.[taskId] ?? null
      const target = state.attempts[attempt.id]
      if (task && (isStopFenced(task) || !isAttemptEpochCurrent(task, target ?? attempt))) {
        return { claimed: false, reason: 'stopped' }
      }
      if (!target || target.status !== 'running') return { claimed: false, reason: 'attempt-not-running' }
      target.status = 'processing'
      return { claimed: true }
    })
    if (!claim.claimed) {
      await this.#recordHistory({
        kind: claim.reason === 'stopped' ? 'late-subtask-report-after-stop' : 'duplicate-or-late-subtask-report',
        taskId,
        subtaskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId ?? null,
        requestId: nonEmptyString(payload.requestId) ? payload.requestId : null,
      })
      return { outcome: 'ignored', reason: claim.reason, taskId }
    }

    try {
      const reason = payload.reason?.kind ?? 'unknown'
      if (reason !== 'completed') {
        const marked = await this.#markSubtaskTerminal({
          taskId,
          subtaskId,
          attemptId: attempt.id,
          code: 'execution-not-completed',
          message: `子任务执行会话未正常结束（${reason}）；不自动重试，等待用户决定`,
        })
        if (!marked) return this.#ignoredAfterStop(taskId, subtaskId, attempt)
        return this.#refreshMaster(taskId, 'subtask_failed')
      }
      const finalText = typeof payload.finalText === 'string' ? payload.finalText : ''
      const parsed = parseSubtaskReport(finalText)
      if (!parsed.ok) {
        const blocked = parsed.code === 'read-only-violation'
        const marked = await this.#markSubtaskTerminal({
          taskId,
          subtaskId,
          attemptId: attempt.id,
          code: parsed.code,
          message: parsed.message,
          status: blocked ? SUBTASK_STATUS.BLOCKED : SUBTASK_STATUS.FAILED,
          attemptStatus: blocked ? 'read_only_violation' : 'failed',
        })
        if (!marked) return this.#ignoredAfterStop(taskId, subtaskId, attempt)
        return this.#refreshMaster(taskId, blocked ? 'subtask_blocked' : 'subtask_failed')
      }
      const reportId = await this.#recordSubtaskReport({ attempt, taskId, subtaskId, report: parsed.report })
      if (reportId === null) return this.#ignoredAfterStop(taskId, subtaskId, attempt)
      return this.#refreshMaster(taskId, 'subtask_report_recorded')
    } catch (error) {
      await this.#markSubtaskTerminal({
        taskId,
        subtaskId,
        attemptId: attempt.id,
        code: 'subtask-report-processing-failed',
        message: `处理子任务报告失败：${String(error?.message ?? error)}`,
      })
      return this.#refreshMaster(taskId, 'subtask_failed')
    }
  }

  /** 停止栅栏生效后才到达的子任务结果：只进历史，不恢复任务、不汇总方案。 */
  async #ignoredAfterStop(taskId, subtaskId, attempt) {
    await this.#recordHistory({
      kind: 'late-subtask-report-after-stop',
      taskId,
      subtaskId,
      attemptId: attempt.id,
      sessionId: attempt.sessionId ?? null,
      requestId: attempt.requestId ?? null,
    })
    return { outcome: 'ignored', reason: 'stopped', taskId }
  }

  /** 子任务分析报告入库：只保存摘要、发现、证据引用与协作字段，不保存完整转录。 */
  async #recordSubtaskReport({ attempt, taskId, subtaskId, report }) {
    const at = this.clock.now()
    const reportId = this.ids.report()
    const recorded = await this.store.mutate((state) => {
      const task = state.tasks[taskId]
      if (task && isStopFenced(task)) return false
      const currentAttempt = state.attempts[attempt.id]
      if (currentAttempt) {
        currentAttempt.status = 'reported'
        currentAttempt.endedAt = at
      }
      state.reports[reportId] = {
        id: reportId,
        taskId,
        subtaskId,
        attemptId: attempt.id,
        kind: 'analysis',
        summary: report.summary,
        findings: report.findings ?? [],
        evidence: report.evidence ?? [],
        interfaces: report.interfaces ?? [],
        dependsOn: report.dependsOn ?? [],
        modifications: report.modifications ?? [],
        acceptance: report.acceptance ?? [],
        createdAt: at,
      }
      const subtask = state.subtasks[subtaskId]
      if (subtask) {
        subtask.reportId = reportId
        subtask.reportIds.push(reportId)
        subtask.summary = report.summary
        subtask.interfaces = report.interfaces ?? []
        subtask.dependsOn = report.dependsOn ?? []
        subtask.modifications = report.modifications ?? []
        subtask.acceptance = report.acceptance ?? []
        subtask.status = SUBTASK_STATUS.REPORTED
        subtask.failure = null
        subtask.updatedAt = at
      }
      if (task) task.updatedAt = at
      return true
    })
    return recorded ? reportId : null
  }

  /** 子任务失败/阻断：只记录该子任务与尝试，不阻塞其他子任务。 */
  async #markSubtaskTerminal({
    taskId,
    subtaskId,
    attemptId,
    code,
    message,
    status = SUBTASK_STATUS.FAILED,
    attemptStatus = 'failed',
  }) {
    const at = this.clock.now()
    const marked = await this.store.mutate((state) => {
      const task = state.tasks[taskId]
      if (task && isStopFenced(task)) return false
      const attempt = state.attempts[attemptId]
      if (attempt) {
        attempt.status = attemptStatus
        attempt.endedAt = at
        attempt.error = { code, message }
      }
      const subtask = state.subtasks[subtaskId]
      if (subtask) {
        subtask.status = status
        subtask.failure = { code, message, at }
        subtask.updatedAt = at
      }
      if (task) {
        task.updatedAt = at
        if (this.notify) {
          recordNotification(state, {
            id: typeof this.ids?.notification === 'function' ? this.ids.notification() : undefined,
            taskId,
            attemptId,
            type: 'failure',
            kind: code,
            title: task.title,
            detail: `${workspaceName(subtask?.workspace?.path)}：${message}`,
            at,
            mergeWindowMs: this.notificationMergeWindowMs,
          })
        }
      }
      return true
    })
    return marked
  }

  /**
   * 刷新总任务：未全部终态时保持等待；全部终态后汇总统一方案并登记新方案版本。
   * 单个子任务失败/阻断不阻塞其他子任务，但总任务不会因此判完成（`plan_incomplete`）。
   */
  async #refreshMaster(taskId, fallbackOutcome) {
    const at = this.clock.now()
    const outcome = await this.store.mutate((state) => {
      const task = state.tasks[taskId]
      if (!task) return 'task-missing'
      // 停止栅栏生效后，迟到的子任务终态不得改写停止状态或汇总新方案（票 13 语义）。
      if (isStopFenced(task)) return 'stopped'
      const subtasks = collectTaskSubtasks(state, task)
      const allTerminal =
        subtasks.length > 0 &&
        subtasks.every((subtask) => TERMINAL_SUBTASK_STATUSES.includes(subtask.status))
      if (!allTerminal) {
        task.status = 'analysis_running'
        task.updatedAt = at
        return fallbackOutcome
      }
      // 已汇总过：并发/重复的最后一个回报不重复登记方案版本（否则旧批准会被无谓判过期）。
      if (task.status === 'plan_ready' || task.status === 'plan_incomplete') {
        return task.status === 'plan_ready' ? 'plan_ready' : 'plan_incomplete'
      }
      const plan = buildUnifiedPlan({ task, subtasks, reports: state.reports, at })
      recordUnifiedPlan(task, plan, at)
      task.status = plan.status === 'complete' ? 'plan_ready' : 'plan_incomplete'
      task.updatedAt = at
      if (this.notify) {
        recordNotification(state, {
          id: typeof this.ids?.notification === 'function' ? this.ids.notification() : undefined,
          taskId,
          type: plan.status === 'complete' ? 'delivery' : 'decision',
          kind:
            plan.status === 'complete'
              ? 'cross-workspace-plan-recorded'
              : 'cross-workspace-plan-incomplete',
          title: task.title,
          detail: plan.summary,
          at,
          mergeWindowMs: this.notificationMergeWindowMs,
        })
      }
      return plan.status === 'complete' ? 'plan_ready' : 'plan_incomplete'
    })
    if (outcome === 'stopped') return { outcome: 'ignored', reason: 'stopped', taskId }
    return { outcome, taskId }
  }

  async #recordHistory(fields) {
    const at = this.clock.now()
    const id = typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message()
    await this.store.mutate((state) => {
      appendHistory(state, { id, at, ...fields })
    })
  }

  /** 兜底：并行派发中出现未捕获异常时，按当前子任务尝试记录失败，不影响其他子任务。 */
  async #failDispatchByState(taskId, subtaskId, error) {
    const state = await this.store.read()
    const subtask = state.subtasks?.[subtaskId] ?? null
    if (
      !subtask ||
      (subtask.status !== SUBTASK_STATUS.DISPATCHING && subtask.status !== SUBTASK_STATUS.RUNNING)
    ) {
      return
    }
    const attemptId = subtask.currentAttemptId
    if (!attemptId) return
    await this.#failSubtask({
      taskId,
      subtaskId,
      attemptId,
      code: 'subtask-dispatch-failed',
      message: `子任务派发异常：${String(error?.message ?? error)}`,
    })
  }

  /** 派发完成后刷新总任务状态；全部失败才进入待处理，部分失败仍等待其余子任务结论。 */
  async #refreshAfterDispatch(taskId) {
    const at = this.clock.now()
    await this.store.mutate((state) => {
      const task = state.tasks[taskId]
      if (!task) return
      // 停止栅栏生效后，派发收尾不得把任务状态改回 analysis_running / needs_attention。
      if (isStopFenced(task)) return
      const subtasks = collectTaskSubtasks(state, task)
      const running = subtasks.filter((item) => item.status === SUBTASK_STATUS.RUNNING).length
      const failed = subtasks.filter((item) => item.status === SUBTASK_STATUS.FAILED).length
      if (running > 0) {
        task.status = 'analysis_running'
      } else if (subtasks.length > 0 && failed === subtasks.length) {
        task.status = 'needs_attention'
        task.attention = {
          code: 'all-subtasks-failed',
          message: '全部子任务派发失败；没有可汇总的分析结论，等待用户决定',
          askedAt: at,
        }
        if (this.notify) {
          recordNotification(state, {
            id: typeof this.ids?.notification === 'function' ? this.ids.notification() : undefined,
            taskId,
            type: 'failure',
            kind: 'all-subtasks-failed',
            title: task.title,
            detail: task.attention.message,
            at,
            mergeWindowMs: this.notificationMergeWindowMs,
          })
        }
      } else {
        task.status = 'analysis_running'
      }
      task.updatedAt = at
    })
  }
}
