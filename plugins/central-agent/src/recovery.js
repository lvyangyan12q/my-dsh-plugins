/**
 * 中枢换会话恢复包（票 11）。
 *
 * 恢复包**只从持久任务记录生成**，不读取也不依赖旧会话聊天摘要：
 * 活跃任务索引（阶段、工作区、当前尝试绑定）、待用户决策项、批准引用（版本与范围）、
 * 未交付结果摘要、最近失败/停止状态、待处理通知与记录缺口。
 *
 * 约束（知识/上下文契约 §7）：
 * - 只含索引与摘要，不复制完整对话、工具日志、报告正文或知识正文；
 * - 单任务详情由既有查询接口（`getTask` / `GET /api/central-agent/task`）按需展开；
 * - 记录缺失/不一致时写进 `gaps` 如实报告，不用模型推测补齐，也不静默丢弃。
 *
 * 崩溃后的执行/集成对账（票 18）已实现并在下方 `reconciliation` 段如实给出最近一次对账的
 * 需人工项与隔离项；停止（票 13）已实现并在 `capabilities` 如实标注。恢复包用 `capabilities`
 * 如实标注，不伪造“已核查”。
 */
import { listNotifications as listNotificationRecords } from './notifications.js'
import { subtaskExecutionPhase } from './cross-workspace-execution.js'

export const RECOVERY_VERSION = 1

const PHASE_BY_STATUS = Object.freeze({
  clarification_required: 'clarification',
  dispatching: 'analysis',
  analysis_running: 'analysis',
  question_pending: 'analysis',
  // 票 19：跨工作区总任务的派发/汇总阶段归入分析；方案就绪/不完整都需要用户决策。
  subtasks_dispatching: 'analysis',
  plan_ready: 'decision',
  plan_incomplete: 'decision',
  review_pending: 'review',
  review_running: 'review',
  reviewed: 'decision',
  review_blocked: 'decision',
  approved: 'approved',
  implementing: 'implementation',
  accepted: 'decision',
  integrating: 'integration',
  integration_failed: 'attention',
  needs_attention: 'attention',
  stopping: 'stop',
  stopped: 'stop',
  stop_failed: 'attention',
  completed: 'completed',
})

const KNOWN_STATUSES = new Set(Object.keys(PHASE_BY_STATUS))

const TERMINAL_STATUSES = new Set(['completed'])

const FAILED_ATTEMPT_STATUSES = new Set(['failed', 'read_only_violation', 'stop_failed'])

const DEFAULT_MAX_TASKS = 50
const DEFAULT_MAX_NOTIFICATIONS = 20
const DEFAULT_MAX_RECENT_FAILURES = 5
const DEFAULT_MAX_CLEANUPS = 50
const MAX_RESULT_SUMMARY = 280
const MAX_TITLE = 120
const MAX_MESSAGE = 240

function truncate(value, max) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function phaseOf(status) {
  return PHASE_BY_STATUS[status] ?? 'unknown'
}

function isActiveTask(task) {
  return !TERMINAL_STATUSES.has(task?.status)
}

/** 任务当前尝试的索引视图（只给绑定身份，不给执行日志）。 */
function currentAttemptView(state, task) {
  const attemptId = task?.currentAttemptId ?? null
  if (attemptId === null) return null
  const attempt = state.attempts?.[attemptId] ?? null
  if (!attempt) return null
  return {
    attemptId: attempt.id,
    kind: attempt.kind ?? null,
    status: attempt.status ?? null,
    sessionId: attempt.sessionId ?? null,
  }
}

/** 最新分析报告的摘要索引（不复制 findings / evidence 正文）。 */
function latestResultView(state, task) {
  const reportId = [...(task.reportIds ?? [])].at(-1) ?? null
  if (!reportId) return null
  const report = state.reports?.[reportId] ?? null
  if (!report) return null
  const latestReview = [...(task.reviewIds ?? [])].map((id) => state.reviews?.[id]).filter(Boolean).at(-1) ?? null
  return {
    reportId: report.id,
    summary: truncate(report.summary, MAX_RESULT_SUMMARY),
    findingsCount: Array.isArray(report.findings) ? report.findings.length : 0,
    evidenceCount: Array.isArray(report.evidence) ? report.evidence.length : 0,
    createdAt: report.createdAt ?? null,
    reviewVerdict: latestReview?.verdict ?? task.reviewVerdict ?? null,
  }
}

function taskIndexView(state, task, gaps) {
  const status = task.status ?? null
  if (!KNOWN_STATUSES.has(status)) {
    gaps.push({
      code: 'task-status-unknown',
      taskId: task.id,
      status,
      message: `任务状态 ${String(status)} 不在已实现状态机内；不猜测阶段`,
    })
  }
  const attemptId = task.currentAttemptId ?? null
  const currentAttempt = currentAttemptView(state, task)
  if (attemptId !== null && currentAttempt === null) {
    gaps.push({
      code: 'current-attempt-missing',
      taskId: task.id,
      attemptId,
      message: '任务当前尝试记录缺失；不伪造会话绑定',
    })
  }
  const missingReportIds = (task.reportIds ?? []).filter((id) => !state.reports?.[id])
  if (missingReportIds.length > 0) {
    gaps.push({
      code: 'report-missing',
      taskId: task.id,
      reportIds: missingReportIds,
      message: '任务引用的报告记录缺失；不补齐摘要',
    })
  }
  const planReportId = task.plan?.reportId ?? null
  if (planReportId !== null && !state.reports?.[planReportId] && !missingReportIds.includes(planReportId)) {
    gaps.push({
      code: 'plan-report-missing',
      taskId: task.id,
      reportId: planReportId,
      message: '方案引用的报告记录缺失；方案版本不可复核',
    })
  }
  const missingReviewIds = (task.reviewIds ?? []).filter((id) => !state.reviews?.[id])
  if (missingReviewIds.length > 0) {
    gaps.push({
      code: 'review-missing',
      taskId: task.id,
      reviewIds: missingReviewIds,
      message: '任务引用的审查记录缺失；不推断审查结论',
    })
  }
  const missingQuestionIds = (task.questionIds ?? []).filter((id) => !state.questions?.[id])
  if (missingQuestionIds.length > 0) {
    gaps.push({
      code: 'question-missing',
      taskId: task.id,
      questionIds: missingQuestionIds,
      message: '任务引用的执行会话问题记录缺失；不猜测问题内容',
    })
  }
  const needsWorkspace = status !== null && status !== 'clarification_required'
  const hasWorkspaceSet = task.workspace?.path || (Array.isArray(task.workspaces) && task.workspaces.length > 0)
  if (needsWorkspace && !hasWorkspaceSet) {
    gaps.push({
      code: 'workspace-missing',
      taskId: task.id,
      message: '任务已进入派发/实施阶段但缺少工作区记录；不猜测目标路径',
    })
  }
  const worktree = task.worktree ? { path: task.worktree.path ?? null, branch: task.worktree.branch ?? null } : null
  // 票 20：跨工作区总任务的逐子任务执行/审查/联调/集成事实（只给阶段与引用）。
  const crossWorkspace = crossWorkspaceIndexView(state, task)
  // 票 18：最近一次执行对账对本任务的判定（结论/代码；依据留在对账报告里）。
  const reconciliation = taskReconciliationIndex(state.reconciliation?.latest ?? null, task.id)
  const stop = task.stop
    ? {
        status: task.stop.status ?? null,
        stopEpoch: task.stop.stopEpoch ?? null,
        fence: task.stop.fence === true,
        issueCount: Array.isArray(task.stop.verification?.issues)
          ? task.stop.verification.issues.length
          : 0,
        updatedAt: task.stop.updatedAt ?? null,
      }
    : null
  return {
    taskId: task.id,
    title: truncate(task.title, MAX_TITLE),
    status,
    phase: phaseOf(status),
    kind: task.kind ?? null,
    workspacePath: task.workspace?.path ?? null,
    workspaceCount: Array.isArray(task.workspaces) && task.workspaces.length > 0 ? task.workspaces.length : task.workspace?.path ? 1 : 0,
    planVersion: task.plan?.version ?? null,
    unifiedPlanStatus: task.unifiedPlan?.status ?? null,
    crossWorkspace,
    activeApprovalId: task.activeApprovalId ?? null,
    currentAttempt,
    worktree,
    // 票 16：环境清理状态（已完成任务仍保留该字段，便于查询）。
    cleanup: cleanupIndexView(state, task),
    stop,
    reconciliation,
    latestResult: latestResultView(state, task),
    attentionCode: task.attention?.code ?? null,
    updatedAt: task.updatedAt ?? null,
    createdAt: task.createdAt ?? null,
  }
}

function decisionView(state, task) {
  const attemptId = task.currentAttemptId ?? null
  const attempt = attemptId !== null ? (state.attempts?.[attemptId] ?? null) : null
  const base = {
    taskId: task.id,
    taskTitle: truncate(task.title, MAX_TITLE),
    status: task.status ?? null,
    attemptId,
    attempt: attempt
      ? { available: true, kind: attempt.kind ?? null, status: attempt.status ?? null }
      : attemptId !== null
        ? { available: false, kind: null, status: null }
        : null,
    askedAt: task.updatedAt ?? null,
  }
  switch (task.status) {
    case 'clarification_required':
      return {
        ...base,
        kind: 'clarification',
        kinds: ['clarification'],
        actions: ['submit-clarification'],
        ask: truncate(task.clarification?.message, MAX_MESSAGE),
        askedAt: task.clarification?.askedAt ?? base.askedAt,
      }
    case 'reviewed':
      // 票 20：跨工作区总任务审查通过后只需验收；统一方案批准已在实施前完成，不再重复批准。
      if (task.kind === 'cross-workspace') {
        return {
          ...base,
          kind: 'acceptance',
          kinds: ['acceptance'],
          actions: ['accept-result'],
          ask: '各子任务独立审查通过且联调证据已汇总：可以验收总任务结果',
        }
      }
      return {
        ...base,
        kind: 'acceptance',
        kinds: ['acceptance', ...(task.plan?.version ? ['plan-approval'] : [])],
        actions: ['accept-result', ...(task.plan?.version ? ['approve-plan'] : [])],
        ask: '审查已通过：可以验收结果，或批准方案进入实施',
      }
    case 'review_blocked':
      return {
        ...base,
        kind: 'review-rework',
        kinds: ['review-rework'],
        actions: [],
        ask: '分析阶段独立审查阻断：需要用户决定补充要求或放弃（分析审查不自动返工；实施审查的一轮自动返工见 review-service.js / 票 14）',
      }
    case 'question_pending': {
      // 执行会话提出的问题（票 10）：换会话后仍需用户回答，问题文本随待决策项给出。
      const pendingQuestions = (Array.isArray(task.questionIds) ? task.questionIds : [])
        .map((id) => state.questions?.[id] ?? null)
        .filter((question) => question && question.status === 'pending')
        .map((question) => ({
          questionId: question.id,
          attemptId: question.attemptId ?? null,
          question: truncate(question.question, MAX_MESSAGE),
          options: Array.isArray(question.options) ? [...question.options] : [],
          createdAt: question.createdAt ?? null,
        }))
      return {
        ...base,
        kind: 'question-answer',
        kinds: ['question-answer'],
        actions: ['answer-question'],
        ask: pendingQuestions.length > 0 ? '执行会话提出问题，等待用户回答' : '任务处于待回答状态但问题记录缺失',
        questions: pendingQuestions,
      }
    }
    case 'approved':
      return {
        ...base,
        kind: 'implementation-start',
        kinds: ['implementation-start'],
        actions: ['start-implementation'],
        ask: '方案已批准，等待用户显式「开始修改」',
      }
    case 'accepted':
      // 票 15：验收已记录，但仍需单独批准集成；验收不构成集成许可。
      return {
        ...base,
        kind: 'integration-approval',
        kinds: ['integration-approval'],
        actions: ['approve-integration'],
        ask: '验收已记录：集成需要单独批准（合入目标分支并重新验证，不含推送/部署）',
      }
    case 'integration_failed':
      return {
        ...base,
        kind: 'integration-attention',
        kinds: ['integration-attention'],
        actions: [],
        ask: truncate(task.attention?.message, MAX_MESSAGE),
        askedAt: task.attention?.askedAt ?? base.askedAt,
      }
    // 票 19：跨工作区总任务的统一方案就绪后待批准；不完整方案待用户决定。
    case 'plan_ready':
      return {
        ...base,
        kind: 'plan-approval',
        kinds: ['plan-approval'],
        actions: ['approve-plan'],
        ask: '统一方案已就绪：可以批准方案覆盖的工作区与子任务范围',
        askedAt: task.unifiedPlan?.builtAt ?? base.askedAt,
      }
    case 'plan_incomplete':
      return {
        ...base,
        kind: 'plan-incomplete',
        kinds: ['plan-incomplete'],
        actions: [],
        ask: truncate(task.unifiedPlan?.summary, MAX_MESSAGE) ?? '统一方案不完整：存在失败/阻断/越界依赖，需要用户决定',
        askedAt: task.unifiedPlan?.builtAt ?? base.askedAt,
      }
    case 'needs_attention':
      return {
        ...base,
        kind: 'needs-attention',
        kinds: ['needs-attention'],
        actions: [],
        ask: truncate(task.attention?.message, MAX_MESSAGE),
        askedAt: task.attention?.askedAt ?? base.askedAt,
      }
    case 'stopping':
      return {
        ...base,
        kind: 'stop-verification',
        kinds: ['stop-verification'],
        actions: ['verify-stop'],
        ask: '停止请求已记录，取消已请求但尚未取得停止证据；需要再次核实',
        askedAt: task.stop?.updatedAt ?? base.askedAt,
      }
    case 'stopped':
      return {
        ...base,
        kind: 'stopped',
        kinds: ['stopped'],
        actions: ['resume-task'],
        ask: '任务已确认停止；不会自动回滚已产生的改动，可显式恢复或放弃',
        askedAt: task.stop?.updatedAt ?? base.askedAt,
      }
    case 'stop_failed':
      return {
        ...base,
        kind: 'stop-failed',
        kinds: ['stop-failed'],
        actions: ['retry-stop', 'resume-task'],
        ask:
          truncate(task.attention?.message, MAX_MESSAGE) ??
          '无法确认任务已停止；禁止继续派发，需用户决定重试停止或放弃',
        askedAt: task.stop?.updatedAt ?? base.askedAt,
      }
    default:
      return null
  }
}

function resultView(state, task) {
  const latest = latestResultView(state, task)
  if (!latest) {
    // 票 19：跨工作区总任务的「结果」是统一方案汇总，不是单份分析报告。
    if (task.unifiedPlan) {
      return {
        taskId: task.id,
        taskStatus: task.status ?? null,
        reportId: null,
        summary: truncate(task.unifiedPlan.summary, MAX_RESULT_SUMMARY),
        findingsCount: (task.unifiedPlan.subtasks ?? []).length,
        evidenceCount: (task.unifiedPlan.evidenceRefs ?? []).length,
        planVersion: task.plan?.version ?? null,
        reviewVerdict: null,
        createdAt: task.unifiedPlan.builtAt ?? null,
      }
    }
    return null
  }
  return {
    taskId: task.id,
    taskStatus: task.status ?? null,
    reportId: latest.reportId,
    summary: latest.summary,
    findingsCount: latest.findingsCount,
    evidenceCount: latest.evidenceCount,
    planVersion: task.plan?.version ?? null,
    reviewVerdict: latest.reviewVerdict,
    createdAt: latest.createdAt,
  }
}

/**
 * 批准引用视图：只给版本、范围、工作区与来源种类，不给聊天/提示词内容。
 * 方案版本推进后旧批准即失效（`execution-contract.md` §3），这里如实标 `expired`。
 */
function approvalView(state, task, gaps) {
  if (!task.activeApprovalId) return null
  const record = state.approvals?.[task.activeApprovalId] ?? null
  if (!record) {
    gaps.push({
      code: 'approval-missing',
      taskId: task.id,
      approvalId: task.activeApprovalId,
      message: '任务声明了生效批准，但批准记录缺失；不推断许可范围',
    })
    return {
      taskId: task.id,
      approvalId: task.activeApprovalId,
      status: 'missing',
      planVersion: null,
      workspaces: [],
      scopeSummary: null,
      grantedAt: null,
      grantedBy: null,
    }
  }
  const currentPlanVersion = task.plan?.version ?? null
  const expired = record.planVersion !== currentPlanVersion
  if (expired) {
    gaps.push({
      code: 'approval-plan-version-mismatch',
      taskId: task.id,
      approvalId: record.id,
      approvedPlanVersion: record.planVersion ?? null,
      currentPlanVersion,
      message: '生效批准的方案版本与任务当前方案版本不一致；按已失效处理，需重新批准',
    })
  }
  return {
    taskId: task.id,
    approvalId: record.id,
    status: expired ? 'expired' : 'active',
    planVersion: record.planVersion ?? null,
    workspaces: Array.isArray(record.workspaces) ? [...record.workspaces] : [],
    scopeSummary: record.scopeSummary ?? null,
    grantedAt: record.grantedAt ?? null,
    grantedBy: record.grantedBy
      ? { kind: record.grantedBy.kind ?? null, actor: record.grantedBy.actor ?? null }
      : null,
  }
}

/** 孤儿记录：引用的任务已被删除。保留记录并报告缺口，不静默丢弃。 */
function collectOrphanGaps(state, tasks, gaps) {
  const taskIds = new Set(tasks.map((task) => task.id))
  const sources = [
    ['notifications', 'orphan-notification', '通知'],
    ['approvals', 'orphan-approval', '批准'],
    ['reports', 'orphan-report', '报告'],
    ['attempts', 'orphan-attempt', '尝试'],
    ['reviews', 'orphan-review', '审查'],
    ['questions', 'orphan-question', '问题'],
  ]
  for (const [table, code, label] of sources) {
    for (const record of Object.values(state[table] ?? {})) {
      const taskId = record?.taskId ?? null
      if (taskId === null || taskIds.has(taskId)) continue
      gaps.push({
        code,
        taskId,
        recordId: record.id ?? null,
        message: `${label}记录引用的任务不存在；记录保留但不可恢复为可操作任务`,
      })
    }
  }
}

/**
 * 跨工作区执行索引（票 20）：列出各子任务阶段、worktree、审查结论与联调证据状态。
 * 只读事实，不含报告正文；记录缺失时返回 null 而不是猜测。
 * @param {object} state
 * @param {object} task
 */
function crossWorkspaceIndexView(state, task) {
  const execution = task?.crossWorkspaceExecution ?? null
  if (!execution) return null
  return {
    executionStatus: execution.status ?? null,
    approvalId: execution.approvalId ?? null,
    planVersion: execution.planVersion ?? null,
    jointVerificationStatus: execution.jointVerification?.status ?? null,
    jointVerificationCode: execution.jointVerification?.code ?? null,
    failedCount: (execution.failed ?? []).length,
    succeededCount: (execution.succeeded ?? []).length,
    pendingCount: (execution.pending ?? []).length,
    subtasks: Object.values(execution.subtasks ?? {}).map((entry) => {
      const subtask = state?.subtasks?.[entry.subtaskId] ?? null
      const facts = subtask?.execution ?? null
      const rounds = facts?.review?.rounds ?? []
      const latest = rounds.at(-1) ?? null
      const integrationStep =
        (task.integration?.subtasks ?? []).find((item) => item.subtaskId === entry.subtaskId) ?? null
      return {
        subtaskId: entry.subtaskId,
        workspace: entry.workspace ?? subtask?.workspace?.path ?? null,
        status: facts?.status ?? null,
        phase: facts ? subtaskExecutionPhase(facts.status) : null,
        worktreePath: facts?.worktree?.path ?? null,
        worktreeBranch: facts?.worktree?.branch ?? null,
        sessionId: facts?.sessionId ?? null,
        reviewVerdict: latest?.verdict ?? null,
        reviewId: latest?.reviewId ?? null,
        reviewRound: latest?.round ?? null,
        integrationStatus: integrationStep?.status ?? null,
        failureCode: facts?.error?.code ?? null,
      }
    }),
  }
}

/**
 * 最近一次执行/集成对账对本任务的判定索引（票 18）：只给代码/处置与是否需人工，
 * 完整依据与证据留在 `state.reconciliation.latest`（对账报告）。
 * @param {object | null} latest
 * @param {string} taskId
 */
function taskReconciliationIndex(latest, taskId) {
  if (!latest || !Array.isArray(latest.entries)) return null
  const entries = latest.entries.filter((entry) => entry.taskId === taskId)
  if (entries.length === 0) return null
  return {
    lastRunId: latest.id ?? null,
    lastRunAt: latest.finishedAt ?? null,
    dispositions: [...new Set(entries.map((entry) => entry.disposition).filter(Boolean))],
    codes: entries.map((entry) => entry.code ?? null).filter(Boolean),
    needsAttention: entries.some((entry) => entry.disposition === 'needs_attention'),
  }
}

/**
 * 恢复包里的执行对账摘要（票 18）：最近一次对账的结论计数、需人工项、被隔离的旧尝试与
 * 只读核查端口可用性。不复制证据正文（完整依据在对账报告里）。
 * @param {object} state
 * @param {object[]} tasks 恢复包可见任务
 */
function reconciliationView(state, tasks) {
  const latest = state.reconciliation?.latest ?? null
  if (!latest || typeof latest !== 'object') {
    return {
      lastRunId: null,
      lastRunAt: null,
      source: null,
      counts: null,
      ports: null,
      needsAttention: [],
      isolated: [],
    }
  }
  const taskIds = new Set(tasks.map((task) => task.id))
  const entries = Array.isArray(latest.entries) ? latest.entries : []
  const visible = entries.filter((entry) => taskIds.has(entry.taskId))
  const pick = (entry) => ({
    taskId: entry.taskId,
    attemptId: entry.attemptId ?? null,
    kind: entry.kind ?? null,
    code: entry.code ?? null,
    detail: truncate(entry.detail, MAX_MESSAGE),
    at: entry.at ?? null,
  })
  return {
    lastRunId: latest.id ?? null,
    lastRunAt: latest.finishedAt ?? null,
    source: latest.source ?? null,
    counts: latest.counts ? { ...latest.counts } : null,
    ports: latest.ports ? { ...latest.ports } : null,
    needsAttention: visible.filter((entry) => entry.disposition === 'needs_attention').map(pick),
    isolated: visible.filter((entry) => entry.disposition === 'isolated').map(pick),
  }
}

/**
 * 任务环境清理索引（票 16）：状态、范围、时间、逐单元计数、保留原因与证据引用。
 * 已完成任务也会出现在恢复包顶层 `cleanups` 里，便于换会话后确认环境是否已清理、
 * 哪些环境因条件不满足被保留。只读事实，不含路径之外的执行日志。
 * @param {object} state
 * @param {object} task
 */
function cleanupIndexView(state, task) {
  const fact = task?.cleanup ?? null
  if (!fact || typeof fact !== 'object') return null
  const preservedReasons = (fact.preservedReasons ?? []).map((item) => ({
    subtaskId: item.subtaskId ?? null,
    code: item.code ?? null,
    message: truncate(item.message, MAX_MESSAGE),
  }))
  const evidenceRefs = [
    ...(Array.isArray(fact.evidence?.preservedRefs) ? fact.evidence.preservedRefs : []),
    ...(Array.isArray(fact.evidence?.artifacts) ? fact.evidence.artifacts.flatMap((entry) => entry?.refs ?? []) : []),
  ].filter((item) => typeof item === 'string' && item.trim() !== '')
  return {
    taskId: task.id,
    title: truncate(task.title, MAX_TITLE),
    status: fact.status ?? null,
    scope: fact.scope ?? null,
    targetBranch: fact.targetBranch ?? null,
    requestedAt: fact.requestedAt ?? null,
    cleanedAt: fact.cleanedAt ?? null,
    counts: fact.counts ? { ...fact.counts } : null,
    preservedReasons,
    // 保留原因对应的检查依据：只给编码/摘要与分支/提交清单，不含文件正文。
    checks: (fact.units ?? []).map((unit) => ({
      subtaskId: unit.subtaskId ?? null,
      outcome: unit.outcome ?? null,
      removedWorktree: unit.removedWorktree === true,
      deletedBranch: unit.deletedBranch === true,
      reasonCodes: (unit.reasons ?? []).map((reason) => reason.code).filter(Boolean),
      errorCode: unit.error?.code ?? null,
    })),
    evidenceRefs,
    needsAttention: fact.status !== 'cleaned',
  }
}

/**
 * 生成恢复包。纯函数：不写存储、不调用会话网关、不读聊天记录。
 * @param {object} state `task-store` 快照（tasks/attempts/reports/reviews/approvals/notifications）
 * @param {{ now: string, maxTasks?: number, maxNotifications?: number, maxRecentFailures?: number }} options
 */
export function buildRecoveryPackage(state, options = {}) {
  const now = options.now ?? new Date().toISOString()
  const maxTasks = Number.isInteger(options.maxTasks) && options.maxTasks > 0 ? options.maxTasks : DEFAULT_MAX_TASKS
  const maxNotifications =
    Number.isInteger(options.maxNotifications) && options.maxNotifications > 0
      ? options.maxNotifications
      : DEFAULT_MAX_NOTIFICATIONS
  const maxRecentFailures =
    Number.isInteger(options.maxRecentFailures) && options.maxRecentFailures > 0
      ? options.maxRecentFailures
      : DEFAULT_MAX_RECENT_FAILURES

  const tasks = Object.values(state.tasks ?? {}).sort(compareByUpdatedAt)
  const activeTasks = tasks.filter(isActiveTask)
  const visibleTasks = activeTasks.slice(0, maxTasks)
  const gaps = []

  const taskIndexes = visibleTasks.map((task) => taskIndexView(state, task, gaps))

  const pendingDecisions = visibleTasks
    .map((task) => decisionView(state, task))
    .filter(Boolean)
  const undeliveredResults = visibleTasks
    .map((task) => resultView(state, task))
    .filter(Boolean)
  const approvals = visibleTasks.map((task) => approvalView(state, task, gaps)).filter(Boolean)

  collectOrphanGaps(state, tasks, gaps)

  // 待处理通知只带 id / 去重键 / 计数与摘要；引用的任务不存在时归入 orphan 缺口。
  const availableTaskIds = new Set(tasks.map((task) => task.id))
  const allPendingNotifications = listNotificationRecords(state, { status: 'pending' }).filter((item) =>
    availableTaskIds.has(item.taskId),
  )
  const notifications = allPendingNotifications.slice(0, maxNotifications).map((item) => {
    const attemptAvailable = item.attemptId === null || Boolean(state.attempts?.[item.attemptId])
    if (!attemptAvailable) {
      gaps.push({
        code: 'attempt-missing',
        taskId: item.taskId,
        attemptId: item.attemptId,
        notificationId: item.id,
        message: '通知引用的尝试记录缺失；不推断该事件对应的执行会话',
      })
    }
    return { ...item, taskAvailable: true, attemptAvailable }
  })
  for (const index of taskIndexes) {
    const taskGaps = gaps.filter((gap) => gap.taskId === index.taskId)
    index.integrity = { ok: taskGaps.length === 0, gapCount: taskGaps.length }
  }

  const recentFailures = collectRecentFailures(state, tasks, maxRecentFailures)
  const recentStops = collectRecentStops(tasks)
  // 票 18：执行/集成中断对账摘要（需人工项与旧尝试隔离项）。
  const reconciliation = reconciliationView(state, tasks)
  // 票 16：环境清理状态（含已完成任务）。按最近清理时间倒序，保留原因与证据引用可查。
  const cleanups = tasks
    .map((task) => cleanupIndexView(state, task))
    .filter(Boolean)
    .sort((a, b) => String(b.cleanedAt ?? b.requestedAt ?? '').localeCompare(String(a.cleanedAt ?? a.requestedAt ?? '')))
  const visibleCleanups = cleanups.slice(0, DEFAULT_MAX_CLEANUPS)

  return {
    kind: 'hub-recovery',
    version: RECOVERY_VERSION,
    generatedAt: now,
    capabilities: {
      // 票 13 已实现停止请求、核实与恢复；票 16 已实现满足条件后的环境安全清理；
      // 票 18 已实现执行/集成中断对账；票 20 已实现跨工作区实施/联调/验收/串行集成；
      // 知识背景包（票 21）在**派发时**生成，恢复包只给索引/摘要，不携带知识正文。
      // 因此 knowledgeContext=false 表示「恢复包不含知识背景」，不是「知识能力未实现」。
      stop: true,
      crossWorkspaceExecution: true,
      cleanup: true,
      crashReconciliation: true,
      knowledgeContext: false,
    },
    activeTaskCount: activeTasks.length,
    omittedTaskCount: Math.max(0, activeTasks.length - visibleTasks.length),
    tasks: taskIndexes,
    pendingDecisions,
    approvals,
    undeliveredResults,
    recentFailures,
    recentStops,
    cleanups: visibleCleanups,
    notifications,
    // 票 18：最近一次执行对账的结论摘要（不要与 recentFailures / notifications 混为一谈）。
    reconciliation,
    gaps,
    summary: {
      activeTasks: activeTasks.length,
      pendingDecisions: pendingDecisions.length,
      activeApprovals: approvals.filter((item) => item.status === 'active').length,
      undeliveredResults: undeliveredResults.length,
      recentFailures: recentFailures.length,
      cleanups: cleanups.length,
      cleanupAttention: cleanups.filter((item) => item.needsAttention).length,
      pendingNotifications: notifications.length,
      pendingNotificationsTotal: allPendingNotifications.length,
      omittedNotifications: allPendingNotifications.length - notifications.length,
      reconciliationNeedsAttention: reconciliation.needsAttention.length,
      reconciliationIsolated: reconciliation.isolated.length,
      gaps: gaps.length,
    },
  }
}

function compareByUpdatedAt(a, b) {
  return String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))
}

function collectRecentFailures(state, tasks, limit) {
  const taskIds = new Set(tasks.map((task) => task.id))
  const failures = []
  for (const attempt of Object.values(state.attempts ?? {})) {
    if (!taskIds.has(attempt.taskId)) continue
    const failed = FAILED_ATTEMPT_STATUSES.has(attempt.status) || attempt.error
    if (!failed) continue
    failures.push({
      taskId: attempt.taskId,
      attemptId: attempt.id,
      attemptKind: attempt.kind ?? null,
      status: attempt.status ?? null,
      code: attempt.error?.code ?? null,
      message: truncate(attempt.error?.message, MAX_MESSAGE),
      at: attempt.endedAt ?? attempt.startedAt ?? null,
    })
  }
  return failures.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? ''))).slice(0, limit)
}

function collectRecentStops(tasks) {
  const stops = []
  for (const task of tasks) {
    const stop = task.stop
    if (!stop) continue
    stops.push({
      taskId: task.id,
      status: stop.status ?? null,
      stopEpoch: stop.stopEpoch ?? null,
      fence: stop.fence === true,
      attemptId: stop.attemptId ?? null,
      issueCount: Array.isArray(stop.verification?.issues) ? stop.verification.issues.length : 0,
      updatedAt: stop.updatedAt ?? stop.requestedAt ?? null,
      at: stop.updatedAt ?? stop.requestedAt ?? null,
    })
  }
  return stops.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
}
