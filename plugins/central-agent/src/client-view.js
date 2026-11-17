/**
 * 中枢客户端视图模型（票 26）。
 *
 * 纯函数，无 React、无网络、无第三方依赖：把 Host 已有的只读视图
 * （`GET /tasks` 的侧栏摘要、`GET /task` 的任务视图、`GET /recovery` 的恢复包）
 * 映射为界面状态。React 组件只调用这里的函数并渲染结果。
 *
 * 约束（票 26 / spec §28、T29）：
 * - 补充消息必须按 `saved → admitted → seen → processed` 四态展示，不能把「已发送」当成「已处理」；
 * - 任务阶段、待决策数量、证据摘要只来自服务端事实；未知状态、缺失数据一律显式报缺口，
 *   不编造阶段、摘要、候选工作区或动作；
 * - 审批动作区只映射已实现且服务端会校验的 Host 动作；缺少可信输入的动作禁用并说明原因，
 *   不提供「看起来能用」的假按钮；
 * - 证据抽屉默认不请求正文；展开某个分区才生成对应请求，任务视图缓存可复用。
 */

// ---------------------------------------------------------------- 常量

/** 补充消息状态推进顺序；四态是「投递证据」，不是任务完成。 */
export const MESSAGE_STATE_SEQUENCE = Object.freeze(['saved', 'admitted', 'seen', 'processed'])

const MESSAGE_STATES = Object.freeze({
  saved: {
    label: '已保存',
    order: 0,
    terminal: false,
    attention: false,
    timestamp: 'createdAt',
    detail: '已写入任务记录；尚未确认宿主接纳，不代表执行会话已看到或处理。',
  },
  admitted: {
    label: '已接纳',
    order: 1,
    terminal: false,
    attention: false,
    timestamp: 'admittedAt',
    detail: '宿主已接纳投递；模型是否看到、要求是否处理仍需后续证据。',
  },
  seen: {
    label: '已看到',
    order: 2,
    terminal: false,
    attention: false,
    timestamp: 'seenAt',
    detail: '宿主日志证明模型已看到这条输入；是否处理仍以 processed 证据为准。',
  },
  processed: {
    label: '已处理',
    order: 3,
    terminal: true,
    attention: false,
    timestamp: 'processedAt',
    detail: '执行会话给出了已处理证据；这是消息级终态，不等于任务完成。',
  },
  failed: {
    label: '投递失败',
    order: null,
    terminal: true,
    attention: true,
    timestamp: 'failedAt',
    detail: '宿主明确拒绝或投递失败；按四态记录显示，不冒充已接纳。',
  },
  superseded: {
    label: '已被取代',
    order: null,
    terminal: true,
    attention: false,
    timestamp: null,
    detail: '任务停止或新输入取代了这条消息；不再等待后续证据。',
  },
})

/** 任务状态 → 阶段、是否本身需要用户决策、是否需关注。未知状态不猜阶段。 */
const TASK_STATUSES = Object.freeze({
  clarification_required: { phase: 'clarification', label: '待澄清', decision: true, attention: false },
  dispatching: { phase: 'analysis', label: '派发中', decision: false, attention: false },
  analysis_running: { phase: 'analysis', label: '只读分析中', decision: false, attention: false },
  question_pending: { phase: 'analysis', label: '等待回答', decision: false, attention: false },
  subtasks_dispatching: { phase: 'analysis', label: '子任务派发中', decision: false, attention: false },
  plan_ready: { phase: 'decision', label: '统一方案待批准', decision: true, attention: false },
  plan_incomplete: { phase: 'decision', label: '统一方案不完整', decision: true, attention: false },
  review_pending: { phase: 'review', label: '等待独立审查', decision: false, attention: false },
  review_running: { phase: 'review', label: '独立审查中', decision: false, attention: false },
  reviewed: { phase: 'decision', label: '审查通过，待验收或批准方案', decision: true, attention: false },
  review_blocked: { phase: 'decision', label: '审查阻断', decision: true, attention: false },
  approved: { phase: 'approved', label: '方案已批准，待开始实施', decision: true, attention: false },
  implementing: { phase: 'implementation', label: '实施中', decision: false, attention: false },
  accepted: { phase: 'decision', label: '已验收，待批准集成', decision: true, attention: false },
  integrating: { phase: 'integration', label: '集成中', decision: false, attention: false },
  integration_failed: { phase: 'attention', label: '集成失败', decision: true, attention: true },
  needs_attention: { phase: 'attention', label: '需要处理', decision: true, attention: true },
  stopping: { phase: 'stop', label: '停止核实中', decision: true, attention: false },
  stopped: { phase: 'stop', label: '已停止', decision: true, attention: false },
  stop_failed: { phase: 'attention', label: '停止失败', decision: true, attention: true },
  completed: { phase: 'completed', label: '已完成', decision: false, attention: false },
})

/** 证据抽屉分区：默认折叠，展开才请求。 */
export const EVIDENCE_SECTION_IDS = Object.freeze([
  'task-detail',
  'report-summary',
  'review-conclusion',
  'recovery-package',
])

const EVIDENCE_SECTIONS = Object.freeze({
  'task-detail': { label: '任务详情', source: 'task' },
  'report-summary': { label: '报告摘要', source: 'task' },
  'review-conclusion': { label: '审查结论', source: 'task' },
  'recovery-package': { label: '恢复包', source: 'recovery' },
})

/**
 * 已实现且 Host 路由会校验的客户端动作目录（票 26 允许列表）。
 * 顺序即界面顺序；不包含推送、部署、回滚等未实现能力。
 */
export const IMPLEMENTED_ACTION_IDS = Object.freeze([
  'approve-plan',
  'start-implementation',
  'accept-result',
  'approve-integration',
  'stop',
  'verify-stop',
  'resume',
  'cleanup',
  'retrospective-confirm',
  'knowledge-maintenance',
])

/** 审批动作区实际渲染的动作集合（与已实现目录一致，便于测试防止偷偷加假按钮）。 */
export const ACTION_AREA_IDS = Object.freeze([...IMPLEMENTED_ACTION_IDS])

const STOPPABLE_STATUSES = new Set(
  Object.keys(TASK_STATUSES).filter(
    (status) => !['completed', 'stopping', 'stopped', 'stop_failed', 'integration_failed'].includes(status),
  ),
)

const RECOVERY_READY_RETROSPECTIVE = 'draft_ready'

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

const missingEvidenceGap = (message) => ({ code: 'evidence-missing', message })

// ---------------------------------------------------------------- 任务阶段

/**
 * 描述任务状态。未知状态返回明确缺口而不是猜测阶段。
 * @param {string | null | undefined} status
 */
export function describeTaskStatus(status) {
  const known = TASK_STATUSES[status]
  if (!known) {
    return {
      status: status ?? null,
      known: false,
      phase: 'unknown',
      label: '状态未知',
      decision: false,
      attention: true,
      gap: {
        code: 'task-status-unknown',
        status: status ?? null,
        message: `任务状态 ${String(status)} 不在客户端已实现的阶段表内；不猜测阶段或是否可操作`,
      },
    }
  }
  return { status, known: true, ...known }
}

// ---------------------------------------------------------------- 补充消息四态

/** 单条消息状态视图；未知状态明确标缺口。 */
export function messageStateView(status) {
  const known = MESSAGE_STATES[status]
  if (!known) {
    return {
      status: status ?? null,
      known: false,
      label: '状态未知',
      order: null,
      terminal: false,
      attention: true,
      timestamp: null,
      detail: '该消息状态不在四态状态机内；不推断投递结果',
      gap: { code: 'message-status-unknown', status: status ?? null, message: '不推断消息投递结果' },
    }
  }
  return { status, known: true, ...known }
}

/**
 * 消息时间线：每条消息给出固定四步与各自时间戳，只含摘要与证据状态，
 * 不含完整正文。失败/被取代消息单独标记。
 * @param {object[]} messages `getTask().followups`
 */
export function messageTimeline(messages) {
  return (Array.isArray(messages) ? messages : []).map((message) => {
    const view = messageStateView(message?.status)
    const steps = MESSAGE_STATE_SEQUENCE.map((key) => {
      const info = MESSAGE_STATES[key]
      const done = view.order !== null && info.order <= view.order
      const at = done ? (message?.[info.timestamp] ?? null) : null
      return { key, label: info.label, done, at }
    })
    return {
      id: message?.id ?? null,
      summary: message?.summary ?? null,
      status: message?.status ?? null,
      statusView: view,
      steps,
      failed: message?.status === 'failed',
      superseded: message?.status === 'superseded',
      error: message?.error ?? null,
      createdAt: message?.createdAt ?? null,
    }
  })
}

// ---------------------------------------------------------------- 待回答提问

const QUESTION_STATUS_LABELS = Object.freeze({ pending: '待回答', answered: '已回答' })

function questionCard(question) {
  const status = question?.status ?? null
  const cardStatus = status === 'pending' ? 'pending' : status === 'answered' ? 'answered' : 'unknown'
  const statusView = {
    status,
    label: QUESTION_STATUS_LABELS[status] ?? '状态未知',
    known: Object.hasOwn(QUESTION_STATUS_LABELS, status),
  }
  if (!statusView.known) {
    statusView.gap = { code: 'question-status-unknown', status, message: '不推断问题回答状态' }
  }
  return {
    id: question?.id ?? null,
    taskId: question?.taskId ?? null,
    attemptId: question?.attemptId ?? null,
    question: question?.question ?? null,
    options: Array.isArray(question?.options) ? [...question.options] : [],
    cardStatus,
    statusView,
    answerSummary: question?.answerSummary ?? null,
    answerMessageId: question?.answerMessageId ?? null,
    answeredAt: question?.answeredAt ?? null,
    answerRequest:
      cardStatus === 'pending'
        ? { method: 'POST', path: '/api/central-agent/follow-up', body: { taskId: question?.taskId ?? null, kind: 'answer', questionId: question?.id ?? null, content: '' } }
        : null,
  }
}

/**
 * 执行会话提问卡片：待回答在前、已回答在后。回答绑定原任务与 questionId。
 * @param {object | null} task `getTask()` 任务视图
 */
export function questionCards(task) {
  const questions = Array.isArray(task?.questions) ? task.questions : []
  const cards = questions.map(questionCard)
  return [...cards.filter((card) => card.cardStatus === 'pending'), ...cards.filter((card) => card.cardStatus !== 'pending')]
}

/** 回答请求：绑定原任务与问题；内容为空不提交。 */
export function buildAnswerRequest({ taskId, questionId, content } = {}) {
  const errors = []
  if (!nonEmptyString(taskId)) errors.push({ field: 'taskId', code: 'task-id-required', message: '回答必须绑定原任务' })
  if (!nonEmptyString(questionId)) errors.push({ field: 'questionId', code: 'question-id-required', message: '回答必须绑定问题' })
  if (!nonEmptyString(content)) errors.push({ field: 'content', code: 'answer-required', message: '回答内容不能为空' })
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    request: {
      method: 'POST',
      path: '/api/central-agent/follow-up',
      body: { taskId: taskId.trim(), kind: 'answer', questionId: questionId.trim(), content: content.trim() },
    },
  }
}

// ---------------------------------------------------------------- 任务侧栏

/** 单任务待决策数量：待回答提问数 + 阶段本身要求的决策（问题阶段不重复计一次）。 */
export function decisionCount(summary) {
  const pendingQuestions = Number.isInteger(summary?.pendingQuestionCount) ? summary.pendingQuestionCount : 0
  const status = describeTaskStatus(summary?.status)
  const phaseDecision = status.decision === true ? 1 : 0
  return pendingQuestions + phaseDecision
}

function summaryGroupLabel(summary) {
  if (nonEmptyString(summary?.workspacePath)) return summary.workspacePath
  if (Number.isInteger(summary?.workspaceCount) && summary.workspaceCount > 1) return '跨工作区'
  return '未指定工作区'
}

function sidebarRow(summary, activeTaskId) {
  const status = describeTaskStatus(summary?.status)
  return {
    id: summary?.id ?? null,
    title: summary?.title ?? null,
    status: summary?.status ?? null,
    phase: status.phase,
    phaseLabel: status.label,
    decisionCount: decisionCount(summary),
    attention: status.attention === true,
    active: summary?.id === activeTaskId,
    updatedAt: summary?.updatedAt ?? null,
    workspacePath: summary?.workspacePath ?? null,
  }
}

/**
 * 任务侧栏：按工作区分组、按更新时间倒序。只保留阶段与计数等摘要字段，
 * 普通进度（attempt 状态、消息、日志）不进入侧栏，避免刷屏。
 *
 * `tasks === undefined/null` 表示加载中；`[]` 表示已加载但为空；
 * 传入 `error` 时只显示明确错误，不保留可能过期的任务行。
 * @param {object[] | null | undefined} tasks `GET /tasks` 的 `tasks`
 * @param {{ activeTaskId?: string | null, error?: object | null }} [options]
 */
export function buildSidebar(tasks, { activeTaskId = null, error = null } = {}) {
  if (error) {
    return { status: 'error', error: describeApiError(error), groups: [], totals: null, gaps: [] }
  }
  if (tasks === undefined || tasks === null) {
    return { status: 'loading', message: '正在读取任务列表…', groups: [], totals: null, gaps: [] }
  }
  if (!Array.isArray(tasks)) {
    return {
      status: 'error',
      error: {
        kind: 'data-gap',
        title: '任务列表不可用',
        message: '任务列表响应形状不符合预期（应为数组）；不展示占位任务。',
        code: 'tasks-data-invalid',
        retryable: true,
      },
      groups: [],
      totals: null,
      gaps: [],
    }
  }
  if (tasks.length === 0) {
    return {
      status: 'ready',
      empty: true,
      emptyMessage: '还没有中枢任务；提交一个只读分析请求后会在这里出现。',
      groups: [],
      totals: { taskCount: 0, decisionCount: 0, attentionCount: 0 },
      gaps: [],
    }
  }

  const groups = new Map()
  const gaps = []
  for (const summary of tasks) {
    const label = summaryGroupLabel(summary)
    if (!groups.has(label)) {
      groups.set(label, {
        label,
        workspacePath: nonEmptyString(summary?.workspacePath) ? summary.workspacePath : null,
        tasks: [],
        decisionCount: 0,
        attentionCount: 0,
      })
    }
    const group = groups.get(label)
    const status = describeTaskStatus(summary?.status)
    if (status.gap) gaps.push({ ...status.gap, taskId: summary?.id ?? null })
    const row = sidebarRow(summary, activeTaskId)
    group.tasks.push(row)
    group.decisionCount += row.decisionCount
    group.attentionCount += row.attention ? 1 : 0
  }

  const orderedGroups = [...groups.values()]
    .map((group) => ({
      ...group,
      tasks: group.tasks.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))),
    }))
    // 真实工作区路径按字典序在前；「跨工作区」「未指定工作区」这类无路径分组排在最后。
    .sort((a, b) => {
      const rank = (group) => (group.workspacePath === null ? 1 : 0)
      return rank(a) - rank(b) || a.label.localeCompare(b.label)
    })

  return {
    status: 'ready',
    empty: false,
    groups: orderedGroups,
    totals: {
      taskCount: tasks.length,
      decisionCount: orderedGroups.reduce((total, group) => total + group.decisionCount, 0),
      attentionCount: orderedGroups.reduce((total, group) => total + group.attentionCount, 0),
    },
    gaps,
  }
}

// ---------------------------------------------------------------- 工作区选择

/**
 * 工作区下拉选项。Host 当前未提供「已登记工作区列表」路由，因此只能从既有任务
 * 反推工作区并允许手输绝对路径；这个缺口明确显示，而不是伪造工作区清单。
 * @param {object[] | null | undefined} tasks `GET /tasks` 的 `tasks`
 */
export function workspaceOptions(tasks) {
  const gap = {
    code: 'workspace-registry-unavailable',
    message: 'Host 未提供已登记工作区列表路由；下拉只列出既有任务工作区，也可以直接输入绝对路径。',
  }
  if (tasks === undefined || tasks === null) {
    return { status: 'loading', options: [], gaps: [] }
  }
  if (!Array.isArray(tasks)) {
    return { status: 'error', error: describeApiError({ status: 0, transportError: '工作区数据形状不符' }), options: [], gaps: [gap] }
  }
  const byPath = new Map()
  for (const summary of tasks) {
    if (!nonEmptyString(summary?.workspacePath)) continue
    const path = summary.workspacePath
    if (!byPath.has(path)) byPath.set(path, [])
    if (nonEmptyString(summary?.id)) byPath.get(path).push(summary.id)
  }
  const options = [...byPath.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, taskIds]) => ({ path, label: path, taskIds }))
  return { status: 'ready', options, gaps: [gap] }
}

// ---------------------------------------------------------------- 提交分析请求

/**
 * 构造提交分析请求。返回纯请求描述符，由传输层发到
 * `POST /api/central-agent/tasks`；不在此处调用 Host。
 * @param {{ workspace?: string, description?: string }} form
 * @param {{ taskId?: string | null }} [options] 澄清后重提时绑定原任务
 */
export function buildSubmitRequest(form = {}, { taskId = null } = {}) {
  const workspace = typeof form?.workspace === 'string' ? form.workspace.trim() : ''
  const description = typeof form?.description === 'string' ? form.description.trim() : ''
  const errors = []
  if (workspace === '') {
    errors.push({ field: 'workspace', code: 'workspace-required', message: '请选择或输入工作区绝对路径' })
  }
  if (description === '') {
    errors.push({ field: 'description', code: 'description-required', message: '分析需求不能为空' })
  }
  if (errors.length > 0) return { ok: false, errors }
  const body = { workspace, description }
  if (nonEmptyString(taskId)) body.taskId = taskId.trim()
  return { ok: true, request: { method: 'POST', path: '/api/central-agent/tasks', body } }
}

/**
 * 澄清视图：显示服务端歧义原因与候选工作区；选择候选会带原 `taskId` 重新提交。
 * 没有候选时明确标缺口，不替用户猜一个工作区。
 * @param {object | null} task
 */
export function clarificationView(task) {
  const clarification = task?.clarification ?? null
  if (!clarification) return { required: false, taskId: task?.id ?? null }
  const rawCandidates = Array.isArray(clarification.candidates) ? clarification.candidates : []
  const gaps = []
  if (rawCandidates.length === 0) {
    gaps.push({
      code: 'clarification-candidates-missing',
      message: '服务端要求澄清但没有给出候选工作区；请手动输入绝对路径后重新提交。',
    })
  }
  const candidates = rawCandidates
    .map((path) => {
      if (!nonEmptyString(path)) return null
      const prepared = buildSubmitRequest(
        { workspace: path, description: task?.description ?? '' },
        { taskId: task?.id ?? null },
      )
      if (!prepared.ok) {
        gaps.push({
          code: 'clarification-resubmit-incomplete',
          path,
          message: '候选工作区无法生成重新提交请求（缺少原任务描述）',
        })
        return { path, request: null }
      }
      return { path, request: prepared.request }
    })
    .filter(Boolean)
  return {
    required: true,
    taskId: task?.id ?? null,
    reason: clarification.reason ?? null,
    message: clarification.message ?? '目标或归属存在歧义，需要确认后再派发。',
    askedAt: clarification.askedAt ?? null,
    candidates,
    gaps,
  }
}

/** 提交结果映射：区分已派发 / 待澄清 / 需要处理；未知结果不当作成功。 */
export function submitOutcomeView(result) {
  const outcome = result?.outcome ?? null
  const task = result?.task ?? null
  if (outcome === 'dispatched') {
    return {
      kind: 'dispatched',
      taskId: task?.id ?? null,
      task,
      notice: { level: 'info', message: '已派发独立只读分析会话；结果与阶段会回到本任务。' },
    }
  }
  if (outcome === 'clarification_required') {
    return { kind: 'clarification', taskId: task?.id ?? null, task, clarification: clarificationView(task) }
  }
  if (outcome === 'attention_required') {
    return {
      kind: 'attention',
      taskId: task?.id ?? null,
      task,
      notice: {
        level: 'error',
        code: task?.attention?.code ?? null,
        message: task?.attention?.message ?? '派发过程中出现需要处理的问题；请查看任务阶段与证据。',
      },
    }
  }
  return {
    kind: 'unknown',
    taskId: task?.id ?? null,
    task,
    gap: {
      code: 'submit-outcome-unknown',
      outcome,
      message: `提交结果 ${String(outcome)} 不在客户端已实现的结果内；不当作已派发。`,
    },
  }
}

// ---------------------------------------------------------------- 补充要求

/** 构造补充/纠正/回答请求。 */
export function buildFollowupRequest({ taskId, content, kind = null, messageId = null, questionId = null } = {}) {
  const errors = []
  if (!nonEmptyString(taskId)) errors.push({ field: 'taskId', code: 'task-id-required', message: '补充必须绑定原任务' })
  if (!nonEmptyString(content)) errors.push({ field: 'content', code: 'followup-content-required', message: '补充内容不能为空' })
  if (errors.length > 0) return { ok: false, errors }
  const body = { taskId: taskId.trim(), content: content.trim() }
  if (nonEmptyString(messageId)) body.messageId = messageId.trim()
  if (nonEmptyString(kind)) body.kind = kind.trim()
  if (nonEmptyString(questionId)) body.questionId = questionId.trim()
  return { ok: true, request: { method: 'POST', path: '/api/central-agent/follow-up', body } }
}

/** 补充提交结果映射：重复不产生第二条、失败不冒充已处理。 */
export function followupOutcomeView(result) {
  const outcome = result?.outcome ?? null
  const message = result?.message ?? null
  const task = result?.task ?? null
  if (outcome === 'duplicate') {
    return {
      kind: 'duplicate',
      message,
      task,
      notice: { level: 'info', code: 'duplicate-message', message: '这条补充已提交过（同一 messageId 去重），未产生第二条业务命令。' },
    }
  }
  if (outcome === 'admitted') {
    return {
      kind: 'admitted',
      message,
      task,
      notice: { level: 'info', code: null, message: '补充已保存并被宿主接纳；模型可见与处理状态以四态证据为准，不代表已处理。' },
    }
  }
  if (outcome === 'delivery_failed') {
    return {
      kind: 'failed',
      message,
      task,
      notice: {
        level: 'error',
        code: message?.error?.code ?? null,
        message: message?.error?.message ?? '补充投递失败；请查看任务与投递恢复报告，不要当作已处理。',
      },
    }
  }
  return {
    kind: 'unknown',
    message,
    task,
    gap: { code: 'followup-outcome-unknown', outcome, message: `补充结果 ${String(outcome)} 不在客户端已实现的结果内；不当作已处理。` },
  }
}

// ---------------------------------------------------------------- 结果摘要

/**
 * 结果摘要：只使用服务端已给出的摘要与计数（报告视图不含正文）。
 * 报告缺失时明确标缺口，不编造结论；跨工作区总任务用统一方案摘要。
 * @param {object | null} task
 */
export function resultSummaryView(task) {
  if (!task) return { available: false, summary: null }
  const report =
    task.analysis?.report ??
    (Array.isArray(task.reports) && task.reports.length > 0 ? task.reports.at(-1) : null)
  const latestReview =
    task.review ?? (Array.isArray(task.reviews) && task.reviews.length > 0 ? task.reviews.at(-1) : null)
  if (report) {
    return {
      available: true,
      reportId: report.id ?? null,
      summary: report.summary ?? null,
      findingsCount: Array.isArray(report.findings) ? report.findings.length : 0,
      evidenceCount: Array.isArray(report.evidence) ? report.evidence.length : 0,
      reviewVerdict: latestReview?.verdict ?? task.reviewVerdict ?? null,
      createdAt: report.createdAt ?? null,
      gaps: [],
    }
  }
  if (task.unifiedPlan && nonEmptyString(task.unifiedPlan.summary)) {
    return {
      available: true,
      reportId: null,
      summary: task.unifiedPlan.summary,
      findingsCount: Array.isArray(task.unifiedPlan.subtasks) ? task.unifiedPlan.subtasks.length : 0,
      evidenceCount: Array.isArray(task.unifiedPlan.evidenceRefs) ? task.unifiedPlan.evidenceRefs.length : 0,
      reviewVerdict: latestReview?.verdict ?? task.reviewVerdict ?? null,
      createdAt: task.unifiedPlan.builtAt ?? null,
      gaps: [],
    }
  }
  return {
    available: false,
    summary: null,
    gaps: [
      {
        code: 'report-missing',
        message: '任务视图没有可用的报告/方案摘要；不编造结果。可展开证据了解缺口。',
      },
    ],
  }
}

// ---------------------------------------------------------------- 主对话区

const IDLE_MESSAGE = '选择左侧任务，或提交新的只读分析请求。'

/**
 * 对话主区状态：空态 / 加载 / 错误 / 就绪。
 * 任务数据缺失时返回明确错误，不展示占位或模拟阶段。
 * @param {{ taskId?: string | null, task?: object | null, loading?: boolean, error?: object | null, actionContext?: object }} [input]
 */
export function mainAreaView({ taskId = null, task = null, loading = false, error = null, actionContext = {} } = {}) {
  if (error) {
    return {
      mode: 'error',
      taskId,
      error: describeApiError(error),
      stage: null,
      result: null,
      messages: [],
      questions: [],
      clarification: { required: false },
      actions: [],
      notice: null,
    }
  }
  if (!taskId) {
    return {
      mode: 'idle',
      taskId: null,
      message: IDLE_MESSAGE,
      stage: null,
      result: null,
      messages: [],
      questions: [],
      clarification: { required: false },
      actions: [],
      notice: null,
    }
  }
  if (loading) {
    return {
      mode: 'loading',
      taskId,
      message: '正在读取任务详情…',
      stage: null,
      result: null,
      messages: [],
      questions: [],
      clarification: { required: false },
      actions: [],
      notice: null,
    }
  }
  if (!task) {
    return {
      mode: 'error',
      taskId,
      error: {
        kind: 'data-gap',
        title: '任务数据缺失',
        message: '没有取得该任务的服务端视图；不展示占位内容或模拟阶段。',
        code: 'task-data-missing',
        retryable: true,
      },
      gap: { code: 'task-data-missing', taskId, message: '不展示占位内容或模拟阶段。' },
      stage: null,
      result: null,
      messages: [],
      questions: [],
      clarification: { required: false },
      actions: [],
      notice: null,
    }
  }

  const status = describeTaskStatus(task.status)
  const stage = {
    taskId: task.id ?? taskId,
    title: task.title ?? null,
    status: task.status ?? null,
    phase: status.phase,
    label: status.label,
    attention: status.attention === true,
    known: status.known,
    gap: status.gap ?? null,
    decisionCount: decisionCount({ status: task.status, pendingQuestionCount: (task.pendingQuestions ?? []).length }),
    updatedAt: task.updatedAt ?? null,
  }
  const actionView = actionAreaView(task, actionContext)
  return {
    mode: 'ready',
    taskId: task.id ?? taskId,
    stage,
    result: resultSummaryView(task),
    messages: messageTimeline(task.followups),
    questions: questionCards(task),
    clarification: clarificationView(task),
    actions: actionView.actions,
    actionGaps: actionView.gaps,
    notice: null,
  }
}

// ---------------------------------------------------------------- 错误映射

const ERROR_TITLES = Object.freeze({
  unavailable: '中枢服务不可用',
  'not-found': '任务或记录不存在',
  forbidden: '操作未获授权',
  conflict: '状态冲突',
  'invalid-request': '请求无效',
  'invalid-response': '中枢服务响应无法解析',
  'server-error': '中枢服务内部错误',
  network: '无法连接中枢服务',
  unknown: '中枢服务返回未知状态',
})

const DEFAULT_MESSAGES = Object.freeze({
  unavailable: '中枢服务尚未就绪；这不是空数据，请按错误信息排查。',
  'not-found': '请求的任务或记录不存在；未展示任何替代数据。',
  forbidden: 'Host 拒绝了该操作；不把模型文本或客户端状态当作授权。',
  conflict: '任务当前状态不允许该操作；请查看任务阶段与待决策项。',
  'invalid-request': '请求参数不合法；请检查输入后重试。',
  'server-error': '中枢服务处理失败；请查看错误信息，勿把失败当作成功。',
  unknown: '无法识别的服务端响应；不推断结果。',
})

function kindForStatus(status) {
  if (status === 503) return 'unavailable'
  if (status === 404) return 'not-found'
  if (status === 403) return 'forbidden'
  if (status === 409) return 'conflict'
  if (status === 400 || status === 415 || status === 422) return 'invalid-request'
  if (status >= 500) return 'server-error'
  return 'unknown'
}

/**
 * 把传输层结果映射为界面错误。保留服务端 `code/message`；网络错误与
 * 非 JSON 错误也给出明确说明，绝不返回伪造数据。
 * @param {{ status?: number, body?: object | null, transportError?: string | null } | null | undefined} reply
 */
export function describeApiError(reply) {
  const status = Number.isInteger(reply?.status) ? reply.status : 0
  const body = reply?.body && typeof reply.body === 'object' ? reply.body : null
  if (status === 0) {
    const cause = reply?.transportError ? String(reply.transportError) : '无响应'
    return {
      kind: 'network',
      title: ERROR_TITLES.network,
      message: `无法连接中枢服务：${cause}`,
      code: null,
      status: 0,
      details: null,
      retryable: true,
    }
  }
  if (reply?.transportError) {
    // 传输成功但响应体不可解析：数据不可用，按缺口展示，不当作网络断开。
    return {
      kind: 'invalid-response',
      title: ERROR_TITLES['invalid-response'],
      message: String(reply.transportError),
      code: null,
      status,
      details: null,
      retryable: true,
    }
  }
  const kind = kindForStatus(status)
  const code = typeof body?.code === 'string' ? body.code : null
  let message = typeof body?.message === 'string' && body.message.trim() !== '' ? body.message : null
  if (!message) message = kind === 'unknown' ? `中枢服务返回未知状态 ${status}（无错误体）` : DEFAULT_MESSAGES[kind]
  return {
    kind,
    title: ERROR_TITLES[kind],
    message,
    code,
    status,
    details: body?.details ?? null,
    retryable: kind === 'unavailable' || kind === 'network' || kind === 'server-error',
  }
}

// ---------------------------------------------------------------- 审批动作区

function disabledAction(id, label, description, missing, reason) {
  return { id, label, description, enabled: false, missing, reason, request: null }
}

function enabledAction(id, label, description, request) {
  return { id, label, description, enabled: true, missing: [], reason: null, request }
}

function actionSpec(id) {
  switch (id) {
    case 'approve-plan':
      return { label: '批准方案', description: '批准具体方案版本与已列明范围；不代表验收或集成许可。' }
    case 'start-implementation':
      return { label: '开始实施', description: '确认基线后创建/复用任务 worktree 并进入受限实施会话。' }
    case 'accept-result':
      return { label: '验收结果', description: '记录用户验收；代码任务仍需单独批准集成。' }
    case 'approve-integration':
      return { label: '批准集成', description: '按目标分支串行合并并重新验证；不含推送/部署。' }
    case 'stop':
      return { label: '停止任务', description: '先禁止后续派发，再尽力取消并核实停止；不自动回滚。' }
    case 'verify-stop':
      return { label: '再次核实停止', description: '停止请求已被记录，继续核实取消与残留输入。' }
    case 'resume':
      return { label: '恢复任务', description: '只解除停止栅栏；不推进停止代次、不改已有批准与证据。' }
    case 'cleanup':
      return { label: '清理环境', description: '集成验证成功且安全条件全部满足后才删除任务 worktree 与已合入本地分支。' }
    case 'retrospective-confirm':
      return { label: '确认复盘', description: '把确认/纠正追加到任务记录；不写 Vault/Wiki，不触发知识维护。' }
    case 'knowledge-maintenance':
      return { label: '知识维护请求', description: '显式维护请求入口；必须按真实政策准备请求内容，客户端不自动生成。' }
    default:
      return null
  }
}

/**
 * 审批动作区：只返回已实现且服务端会校验的动作；按任务状态启用。
 * 缺少可信输入（宿主用户动作引用、目标分支、维护请求内容等）时禁用并给出原因，
 * 禁用动作不携带可提交请求。
 * @param {object | null} task `getTask()` 任务视图
 * @param {{ actionId?: string, targetBranch?: string, targetCommit?: string, scopeSummary?: string, preservedRefs?: object[], stopReason?: string, retrospectiveDecision?: string, retrospectiveCorrection?: string, maintenanceRequest?: object }} [context]
 */
export function actionAreaView(task, context = {}) {
  if (!task?.id) return { actions: [], gaps: [{ code: 'action-task-missing', message: '没有任务视图；不显示动作。' }] }
  const statusCode = task.status ?? null
  const status = describeTaskStatus(statusCode)
  if (!status.known) {
    return {
      actions: [],
      gaps: [{ code: 'action-status-unknown', taskId: task.id, status: statusCode, message: '任务状态未知；不推断可执行动作。' }],
    }
  }

  const taskId = task.id
  const actions = []
  const add = (id, outcome) => {
    const spec = actionSpec(id)
    actions.push(outcome.enabled ? enabledAction(id, spec.label, spec.description, outcome.request) : disabledAction(id, spec.label, spec.description, outcome.missing, outcome.reason))
  }

  if (statusCode === 'reviewed' || statusCode === 'plan_ready') {
    const planVersion = task.plan?.version ?? null
    const scopeSummary = nonEmptyString(context.scopeSummary)
      ? context.scopeSummary.trim()
      : task.plan?.summary ?? task.unifiedPlan?.summary ?? null
    const missing = []
    if (!nonEmptyString(planVersion)) missing.push('planVersion')
    if (!nonEmptyString(context.actionId)) missing.push('actionId')
    if (missing.length > 0) {
      add('approve-plan', {
        enabled: false,
        missing,
        reason: '需要宿主记录的用户动作引用（actionId）与当前方案版本；模型文本或客户端状态不能产生批准。',
      })
    } else {
      const body = { taskId, planVersion, scopeSummary }
      if (body.scopeSummary === null) delete body.scopeSummary
      body.actionId = context.actionId.trim()
      add('approve-plan', { enabled: true, request: { method: 'POST', path: '/api/central-agent/approve', body } })
    }
  }

  if (statusCode === 'approved') {
    const missing = []
    if (!nonEmptyString(task.plan?.version)) missing.push('planVersion')
    if (missing.length > 0) {
      add('start-implementation', { enabled: false, missing, reason: '任务没有可复核的方案版本；不猜测实施范围。' })
    } else {
      add('start-implementation', {
        enabled: true,
        request: { method: 'POST', path: '/api/central-agent/implement', body: { taskId, planVersion: task.plan.version } },
      })
    }
  }

  if (statusCode === 'reviewed') {
    // 验收来源必须是宿主记录的用户动作：没有 actionId 就禁用，不携带可提交请求。
    if (!nonEmptyString(context.actionId)) {
      add('accept-result', {
        enabled: false,
        missing: ['actionId'],
        reason: '验收需要宿主记录的用户动作引用（actionId）；调用参数或客户端状态不能产生授权。',
      })
    } else {
      add('accept-result', {
        enabled: true,
        request: {
          method: 'POST',
          path: '/api/central-agent/accept',
          body: { taskId, actionId: context.actionId.trim() },
        },
      })
    }
  }

  if (statusCode === 'accepted') {
    const targetBranch = nonEmptyString(context.targetBranch) ? context.targetBranch.trim() : ''
    const missing = []
    if (!nonEmptyString(context.targetBranch)) missing.push('targetBranch')
    if (!nonEmptyString(context.actionId)) missing.push('actionId')
    if (missing.length > 0) {
      add('approve-integration', {
        enabled: false,
        missing,
        reason: '集成批准需要目标分支与宿主记录的用户动作引用；验收本身不构成集成许可。',
      })
    } else {
      const body = { taskId, targetBranch: targetBranch.trim() }
      if (nonEmptyString(context.targetCommit)) body.targetCommit = context.targetCommit.trim()
      body.actionId = context.actionId.trim()
      add('approve-integration', { enabled: true, request: { method: 'POST', path: '/api/central-agent/integrate', body } })
    }
  }

  if (STOPPABLE_STATUSES.has(statusCode)) {
    const body = { taskId }
    if (nonEmptyString(context.stopReason)) body.reason = context.stopReason.trim()
    add('stop', { enabled: true, request: { method: 'POST', path: '/api/central-agent/stop', body } })
  }

  if (statusCode === 'stopping') {
    add('verify-stop', { enabled: true, request: { method: 'POST', path: '/api/central-agent/stop-verify', body: { taskId } } })
  }

  if (statusCode === 'stopped' || statusCode === 'stop_failed') {
    add('resume', { enabled: true, request: { method: 'POST', path: '/api/central-agent/resume', body: { taskId } } })
  }

  if (statusCode === 'completed') {
    const body = { taskId }
    if (Array.isArray(context.preservedRefs) && context.preservedRefs.length > 0) body.preservedRefs = context.preservedRefs
    add('cleanup', { enabled: true, request: { method: 'POST', path: '/api/central-agent/cleanup', body } })
  }

  const retrospectiveStatus = task.retrospective?.status ?? null
  if (retrospectiveStatus === RECOVERY_READY_RETROSPECTIVE) {
    const decision = context.retrospectiveDecision === 'corrected' ? 'corrected' : 'confirmed'
    if (decision === 'corrected') {
      const correction = typeof context.retrospectiveCorrection === 'string' ? context.retrospectiveCorrection.trim() : ''
      if (correction === '') {
        add('retrospective-confirm', {
          enabled: false,
          missing: ['correction'],
          reason: '纠正复盘必须给出纠正内容；不把空纠正当作确认。',
        })
      } else {
        add('retrospective-confirm', {
          enabled: true,
          request: {
            method: 'POST',
            path: '/api/central-agent/retrospective-confirm',
            body: { taskId, decision: 'corrected', correction },
          },
        })
      }
    } else {
      add('retrospective-confirm', {
        enabled: true,
        request: { method: 'POST', path: '/api/central-agent/retrospective-confirm', body: { taskId, decision: 'confirmed' } },
      })
    }
  }

  if (statusCode === 'completed') {
    const maintenanceRequest = context.maintenanceRequest && typeof context.maintenanceRequest === 'object' ? context.maintenanceRequest : null
    if (!maintenanceRequest) {
      add('knowledge-maintenance', {
        enabled: false,
        missing: ['maintenanceRequest'],
        reason: '知识维护必须由调用方按真实政策准备请求内容（scope/basis/changes）；客户端不自动生成，也不提供假按钮。',
      })
    } else {
      const body = { ...maintenanceRequest, taskId: nonEmptyString(maintenanceRequest.taskId) ? maintenanceRequest.taskId : taskId }
      add('knowledge-maintenance', {
        enabled: true,
        request: { method: 'POST', path: '/api/central-agent/knowledge-maintenance', body },
      })
    }
  }

  return { actions, gaps: [] }
}

// ---------------------------------------------------------------- 证据抽屉

const TASK_BACKED_SECTIONS = new Set(['task-detail', 'report-summary', 'review-conclusion'])

/** 创建证据抽屉状态：默认全部折叠，不发起任何请求。 */
export function createEvidenceDrawer(taskId = null) {
  return {
    taskId,
    open: false,
    task: null,
    recovery: null,
    sections: Object.fromEntries(EVIDENCE_SECTION_IDS.map((id) => [id, 'collapsed'])),
    errors: {},
  }
}

/** 把主区已加载的任务视图挂到抽屉，避免展开证据时重复请求。 */
export function attachEvidenceTask(state, task) {
  return { ...state, task: task ?? null }
}

/**
 * 展开一个证据分区。需要请求时返回请求描述符；已有缓存时直接就绪并返回 null。
 * 默认折叠状态下不会产生任何请求。
 * @param {object} state
 * @param {string} sectionId
 */
export function expandEvidence(state, sectionId) {
  const section = EVIDENCE_SECTIONS[sectionId]
  if (!section) return { state, request: null, error: { code: 'evidence-section-unknown', message: `未知证据分区：${String(sectionId)}` } }
  const current = state.sections[sectionId] ?? 'collapsed'
  if (current === 'ready' || current === 'loading') return { state, request: null }
  if (section.source === 'task') {
    if (state.task != null) {
      return { state: { ...state, open: true, sections: { ...state.sections, [sectionId]: 'ready' } }, request: null }
    }
    return {
      state: { ...state, open: true, sections: { ...state.sections, [sectionId]: 'loading' } },
      request: { method: 'GET', path: '/api/central-agent/task', query: { taskId: state.taskId } },
    }
  }
  if (state.recovery != null) {
    return { state: { ...state, open: true, sections: { ...state.sections, [sectionId]: 'ready' } }, request: null }
  }
  return {
    state: { ...state, open: true, sections: { ...state.sections, [sectionId]: 'loading' } },
    request: { method: 'GET', path: '/api/central-agent/recovery' },
  }
}

/** 应用证据请求结果；数据缺失时标错误，不用模拟内容替代。 */
export function applyEvidenceResult(state, sectionId, body) {
  const section = EVIDENCE_SECTIONS[sectionId]
  if (!section) return state
  if (section.source === 'task') {
    const task = body?.task ?? null
    if (task == null) {
      return {
        ...state,
        task: null,
        sections: { ...state.sections, [sectionId]: 'error' },
        errors: {
          ...state.errors,
          [sectionId]: {
            kind: 'data-gap',
            title: '证据数据缺失',
            message: '服务端没有返回任务视图；不展示占位或模拟证据。',
            code: 'evidence-missing',
            retryable: true,
          },
        },
      }
    }
    return { ...state, task, sections: { ...state.sections, [sectionId]: 'ready' } }
  }
  const recovery = body?.recovery ?? null
  if (recovery == null) {
    return {
      ...state,
      recovery: null,
      sections: { ...state.sections, [sectionId]: 'error' },
      errors: {
        ...state.errors,
        [sectionId]: {
          kind: 'data-gap',
          title: '证据数据缺失',
          message: '服务端没有返回恢复包；不展示占位或模拟证据。',
          code: 'evidence-missing',
          retryable: true,
        },
      },
    }
  }
  return { ...state, recovery, sections: { ...state.sections, [sectionId]: 'ready' } }
}

/** 应用证据请求错误。 */
export function applyEvidenceError(state, sectionId, errorReply) {
  return {
    ...state,
    sections: { ...state.sections, [sectionId]: 'error' },
    errors: { ...state.errors, [sectionId]: describeApiError(errorReply) },
  }
}

/** 折叠证据分区（已加载缓存保留，再次展开不再请求）。 */
export function collapseEvidence(state, sectionId) {
  return { ...state, sections: { ...state.sections, [sectionId]: 'collapsed' } }
}

/** 恢复包摘要：只给计数、待决策项与缺口，不返回任务正文、聊天或日志。 */
export function recoveryOverview(recovery) {
  const pendingDecisions = Array.isArray(recovery?.pendingDecisions) ? recovery.pendingDecisions : []
  const gaps = Array.isArray(recovery?.gaps) ? recovery.gaps : []
  return {
    generatedAt: recovery?.generatedAt ?? null,
    activeTaskCount: recovery?.activeTaskCount ?? null,
    summary: recovery?.summary ? { ...recovery.summary } : null,
    pendingDecisionCount: pendingDecisions.length,
    pendingDecisions: pendingDecisions.map((item) => ({
      taskId: item?.taskId ?? null,
      kind: item?.kind ?? null,
      ask: item?.ask ?? null,
      actions: Array.isArray(item?.actions) ? [...item.actions] : [],
    })),
    gapCount: gaps.length,
    gaps: gaps.map((gap) => ({ code: gap?.code ?? null, taskId: gap?.taskId ?? null, message: gap?.message ?? null })),
  }
}

function evidenceReadyData(state, sectionId) {
  if (sectionId === 'task-detail') {
    const task = state.task
    if (!task) return { error: missingEvidenceGap('任务详情缓存缺失') }
    return {
      taskId: task.id ?? null,
      title: task.title ?? null,
      status: task.status ?? null,
      description: task.description ?? null,
      workspace: task.workspace?.path ?? null,
      updatedAt: task.updatedAt ?? null,
    }
  }
  if (sectionId === 'report-summary') {
    if (!state.task) return { error: missingEvidenceGap('报告摘要依赖的任务视图缺失') }
    return resultSummaryView(state.task)
  }
  if (sectionId === 'review-conclusion') {
    if (!state.task) return { error: missingEvidenceGap('审查结论依赖的任务视图缺失') }
    const reviews = Array.isArray(state.task.reviews) ? state.task.reviews : []
    return {
      verdict: reviews.at(-1)?.verdict ?? state.task.reviewVerdict ?? null,
      reviews: reviews.map((review) => ({
        id: review?.id ?? null,
        phase: review?.phase ?? null,
        round: review?.round ?? null,
        verdict: review?.verdict ?? null,
        summary: review?.summary ?? null,
        blockingCount: Array.isArray(review?.blocking) ? review.blocking.length : 0,
        reviewedAt: review?.reviewedAt ?? null,
      })),
    }
  }
  if (!state.recovery) return { error: missingEvidenceGap('恢复包缓存缺失') }
  return recoveryOverview(state.recovery)
}

/**
 * 证据分区视图：collapsed / loading / ready / error 四态。
 * ready 时只给摘要字段，不含正文与完整日志。
 * @param {object} state
 * @param {string} sectionId
 */
export function evidenceSectionView(state, sectionId) {
  const section = EVIDENCE_SECTIONS[sectionId]
  if (!section) return { status: 'error', error: { code: 'evidence-section-unknown', message: `未知证据分区：${String(sectionId)}` } }
  const status = state?.sections?.[sectionId] ?? 'collapsed'
  if (status === 'collapsed') return { sectionId, label: section.label, status: 'collapsed' }
  if (status === 'loading') return { sectionId, label: section.label, status: 'loading' }
  if (status === 'error') {
    return {
      sectionId,
      label: section.label,
      status: 'error',
      error: state?.errors?.[sectionId] ?? { kind: 'unknown', title: '证据不可用', message: '没有取得证据数据。', code: null },
    }
  }
  const data = evidenceReadyData(state, sectionId)
  if (data?.error) {
    return { sectionId, label: section.label, status: 'error', error: data.error }
  }
  return { sectionId, label: section.label, status: 'ready', data }
}
