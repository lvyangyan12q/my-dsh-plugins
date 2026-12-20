/**
 * 中枢任务协调服务（票 09 只读分析 + 票 10 补充要求 + 票 12 方案批准/进入实施
 * + 票 13 停止与核实 + 票 14 实施结果独立审查与一轮自动返工 + 票 15 验收与串行集成
 * + 票 19 跨工作区分析/统一方案 + 票 22 独立复盘草稿与用户确认
 * + 票 20 按统一批准执行跨工作区实施/审查/联调/验收/串行集成
 * + 票 24 知识使用记录、后续任务复用验证与效果标注
 * + 票 16 集成验证成功且安全条件满足后的任务环境清理
 * + 票 18 实施/集成中断后的只读对账、按证据续接与旧报告隔离）。
 *
 * 对外提供应用边界：`submit()` 接收「工作区 + 任务描述」，`getTask()/listTasks()`
 * 提供任务视图，`onSessionTurnEnd()/onSessionEvent()` 接收执行/审查/复盘会话的回合结束与
 * 事件事实，`addFollowup()/getFollowups()` 处理对原任务的补充要求与执行会话提问，
 * `approvePlan()/startImplementation()` 完成方案批准与按需进入 worktree 的实施准入，
 * `runRetrospectives()/confirmRetrospective()` 运行后台复盘并记录用户确认，
 * `acceptResult()/approveIntegration()` 完成用户验收与单独的集成批准/串行合并/合并后验证。
 * 宿主会话、时钟、标识生成、存储与 git/验证端口全部通过参数注入，测试用 fake。
 *
 * 实施编排在 implementation-service.js、实施审查/返工在 review-service.js、
 * 独立复盘在 retrospective-service.js（草稿纯函数在 retrospective-draft.js）、
 * 补充通道在 followup-service.js、验收与集成在 integration-service.js；
 * 停止/核实/恢复在 stop-service.js（栅栏与代次在 stop-epoch.js）；
 * 跨工作区总任务/子任务在 subtasks.js（统一方案汇总纯函数在 plan-aggregation.js），
 * 跨工作区实施/审查/联调/验收/串行集成在 cross-workspace-execution.js；
 * 知识背景包在 context-pack.js（派发前按索引构建，票 21）；
 * 知识使用事实在 knowledge-usage.js、复用验证与效果汇总在 reuse-verification.js、
 * 效果标注校验在 knowledge-effect.js（票 24）；
 * 投递恢复（票 17）在 delivery-recovery.js，待投递正文的持久化在 delivery-outbox.js；
 * 执行/集成中断对账（票 18）在 execution-reconciliation.js（只读核查 + 按证据续接）。
 * 本类只做应用边界与视图组装。任务环境安全清理（票 16）在 cleanup-service.js。
 */
import { nonEmptyString } from './util/strings.js'
import { join } from 'node:path'
import { systemClock } from './clock.js'
import { createIdFactory } from './ids.js'
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from './errors.js'
import { inspectWorkspace, pathKey, samePath } from './workspace.js'
import { assertActionAllowed } from './read-only-policy.js'
import { buildAnalysisPrompt, buildReviewPrompt } from './prompts.js'
import { buildKnowledgeContext } from './context-pack.js'
import { buildKnowledgeUsage, knowledgeUsageView } from './knowledge-usage.js'
import { KnowledgeReuseCoordinator } from './reuse-verification.js'
import { collectTaskKnowledgeEffects } from './knowledge-effect.js'
import { assertExpectedHubBinding, normalizeExpectedHubBinding } from './hub-binding.js'
import {
  analysisRevisionRequestId,
  deriveAnalysisRevisionSource,
  isAnalysisRevisionAttempt,
  sameAnalysisRevisionBinding,
} from './analysis-revision.js'
import { parseAnalysisReport, parseReviewVerdict } from './report-parser.js'
import { parseExecutionQuestion } from './followup-parser.js'
import {
  collectTaskFollowups,
  createFollowupService,
  followupMessageView,
  questionView,
} from './followup-service.js'
import { appendHistory, taskHistoryView } from './history.js'
import { findApproval, recordPlan, resolveUserActionSource, KNOWLEDGE_MAINTENANCE_ACTION_KIND } from './approval.js'
import { ImplementationCoordinator } from './implementation-service.js'
import { ImplementationReviewCoordinator } from './review-service.js'
import { SubtaskCoordinator, collectTaskSubtasks, isCrossWorkspaceTask, subtaskView } from './subtasks.js'
import { unifiedPlanView } from './plan-aggregation.js'
import { RetrospectiveCoordinator } from './retrospective-service.js'
import { retrospectiveView } from './retrospective-draft.js'
import { KnowledgeMaintenanceCoordinator } from './knowledge-maintenance.js'
import { IntegrationCoordinator } from './integration-service.js'
import { CleanupCoordinator } from './cleanup-service.js'
import { cleanupView } from './cleanup-checks.js'
import { createSerialQueue, integrationTargetKey } from './integration-queue.js'
import {
  CrossWorkspaceExecutionCoordinator,
  crossWorkspaceExecutionView,
} from './cross-workspace-execution.js'
import { acceptanceView } from './acceptance.js'
import { createDeliveryOutbox } from './delivery-outbox.js'
import { createDeliveryRecovery } from './delivery-recovery.js'
import { createExecutionReconciler, taskReconciliationView } from './execution-reconciliation.js'
import { buildRecoveryPackage } from './recovery.js'
import { StopCoordinator } from './stop-service.js'
import {
  assertDispatchAllowed,
  currentStopEpoch,
  isAttemptEpochCurrent,
  isStopFenced,
  stopRecord,
} from './stop-epoch.js'
import {
  DEFAULT_NOTIFICATION_MERGE_WINDOW_MS,
  NOTIFICATION_STATUS_ACKNOWLEDGED,
  NOTIFICATION_STATUS_PENDING,
  NOTIFICATION_TYPES,
  listNotifications as listNotificationRecords,
  recordNotification,
} from './notifications.js'

const ANALYSIS = 'analysis'
const READ_ONLY_SANDBOX = 'read-only'

/**
 * 知识接入配置（票 21）：`source` 是可注入知识源端口；未注入即降级为无知识依据。
 * `topic` 是可选主题提示，`limits` 覆盖背景包条数/字符上限。
 * @param {any} knowledge
 */
function normalizeKnowledgeConfig(knowledge) {
  if (!knowledge || typeof knowledge !== 'object') return { source: null, topic: null, limits: null }
  const directSource = typeof knowledge.readPolicy === 'function' ? knowledge : null
  return {
    source: knowledge.source && typeof knowledge.source === 'object' ? knowledge.source : directSource,
    topic: nonEmptyString(knowledge.topic) ? knowledge.topic.trim() : null,
    limits: knowledge.limits && typeof knowledge.limits === 'object' ? knowledge.limits : null,
  }
}

/**
 * 由宿主会话 ID 反向定位执行尝试。
 * 实施返工会复用原实施会话，同一会话可能对应「已结束的实施尝试 + 正在运行的返工尝试」；
 * 必须优先当前运行中的尝试，否则会误把回合结束事实归给旧尝试。
 * @param {object} state
 * @param {string} sessionId
 */
export function resolveSessionAttempt(state, sessionId) {
  if (!nonEmptyString(sessionId)) return null
  const candidates = Object.values(state.attempts ?? {}).filter((attempt) => attempt.sessionId === sessionId)
  if (candidates.length === 0) return null
  if (candidates.length === 1) return candidates[0]
  const running = candidates.find((attempt) => attempt.status === 'running')
  if (running) return running
  const current = candidates.find((attempt) => state.tasks?.[attempt.taskId]?.currentAttemptId === attempt.id)
  return current ?? candidates.at(-1)
}

/**
 * 严格解析网关提供的“本回合补充回执证据”（task-60 网关负责生成 followupTurnEvidence）。
 *
 * 只信这个字段里的文本/身份；payload.finalText 可能来自全局 lastAssistantText，未与
 * 本 request/turn 绑定，不得用于解析报告、提问或回执。任何形状不符、身份不符、
 * 与已记录的 seen turn 冲突都返回 null（fail closed，不消费任何业务产物）。
 * @param {object | null} message `followup.onTurnEnd` 返回的消息视图
 * @param {object} payload 回合结束 payload
 * @returns {{ requestId: string, turn: number, finalText: string } | null}
 */
function resolveFollowupTurnEvidence(message, payload) {
  const evidence = payload?.followupTurnEvidence
  if (evidence === null || typeof evidence !== 'object' || Array.isArray(evidence)) return null
  if (!nonEmptyString(evidence.requestId)) return null
  if (!Number.isSafeInteger(evidence.turn) || evidence.turn < 0) return null
  if (typeof evidence.finalText !== 'string') return null
  // 消息必须处于宿主可见/已处理状态；失败态消息不获得完成回合处理权。
  if (!message || !['admitted', 'seen', 'processed'].includes(message.status)) return null
  // 证据必须指向本回合找到的补充消息；外来的 requestId 不是授权。
  if (message.requestId !== evidence.requestId) return null
  if (nonEmptyString(payload.requestId) && payload.requestId !== evidence.requestId) return null
  // 与已记录的用户消息可见 turn 冲突：拒绝（避免把上一回合/后续回合文本当本回合）。
  const seenTurn = seenTurnOf(message)
  if (seenTurn !== null && seenTurn !== evidence.turn) return null
  return { requestId: evidence.requestId, turn: evidence.turn, finalText: evidence.finalText }
}

/** 消息记录里宿主写入的 seen turn（无/非整数 → null）。 */
function seenTurnOf(message) {
  const transitions = Array.isArray(message?.transitions) ? message.transitions : []
  for (let index = transitions.length - 1; index >= 0; index -= 1) {
    const entry = transitions[index]
    if (entry?.to !== 'seen') continue
    const turn = entry?.evidence?.turn
    return Number.isSafeInteger(turn) ? turn : null
  }
  return null
}

const REVIEW_QA_MAX_ITEMS = 8
const REVIEW_QA_MAX_QUESTION_CHARS = 300
const REVIEW_QA_MAX_ANSWER_CHARS = 300
const REVIEW_QA_MAX_BUDGET_CHARS = 2400

/** 截短问答摘录：只用于审查包预算，不改变“非全文”的定性。 */
function clipReviewQaText(value, maxChars) {
  const text = typeof value === 'string' ? value : ''
  if (text.length <= maxChars) return { text, clipped: false }
  return { text: `${text.slice(0, maxChars - 1)}…`, clipped: true }
}

/** 时间可用时明确问答先后；缺失/不可解析/顺序矛盾都如实降级，不据此断言。 */
function reviewQaChronology(question, message) {
  const points = [
    ['提问记录', question.createdAt],
    ['回答消息创建', message.createdAt],
    ['问题标记已回答', question.answeredAt],
    ['回答消息可见', message.seenAt],
    ['回答消息已处理', message.processedAt],
  ].filter(([, value]) => nonEmptyString(value))
  if (points.length < 2) return '时间记录不足，无法确认先后'
  const parsed = points.map(([label, value]) => ({ label, value, ms: Date.parse(value) }))
  if (parsed.some((point) => Number.isNaN(point.ms))) {
    return `可用时间记录：${points.map(([label, value]) => `${label}=${value}`).join('；')}；存在无法解析的时间，未据此判定先后`
  }
  const ordered = parsed.every((point, index) => index === 0 || parsed[index - 1].ms <= point.ms)
  if (!ordered) {
    return `时间记录顺序不一致：${parsed.map((point) => `${point.label}=${point.value}`).join('；')}；不据此确认先后`
  }
  return `可确认先后：${parsed.map((point) => `${point.label}(${point.value})`).join(' → ')}`
}

/**
 * 回答是否在“报告登记”之前：只有回答消息处理时间与报告登记时间都存在、可解析，
 * 且处理时间严格早于登记时间时，才给出可确认结论；同毫秒无法证明严格先后，
 * 只能明确“无法区分”；晚于登记或时间缺失均如实表述。该时间不是用户提交时间。
 */
function reviewQaReportRelation(processedAt, reportCreatedAt) {
  const label = '回答消息处理时间（不是用户提交时间）'
  const processed = nonEmptyString(processedAt) ? Date.parse(processedAt) : Number.NaN
  const report = nonEmptyString(reportCreatedAt) ? Date.parse(reportCreatedAt) : Number.NaN
  if (Number.isNaN(processed) || Number.isNaN(report)) {
    return `未知：缺少可解析的${label}或报告登记时间，无法判断回答是否在报告登记前`
  }
  if (processed < report) {
    return `可确认：${label}(${processedAt}) 早于报告登记时间(${reportCreatedAt})，回答在报告登记前`
  }
  if (processed === report) {
    return `无法区分先后：${label}(${processedAt}) 与报告登记时间(${reportCreatedAt}) 为同一时刻，不能证明严格先后；不称回答在报告登记前`
  }
  return `不能确认：${label}(${processedAt}) 晚于报告登记时间(${reportCreatedAt})，未知是否在报告登记前`
}

/**
 * 默认分析审查包的“已答问题关联证据”有界白名单投影（task-62）。
 *
 * 只收：同一 task、同一 analysis attempt、问题 answered、回答消息 processed，
 * 且 question.answerMessageId ↔ message.questionId 双向一致。只读面向 `getTask`
 * 的持久化视图（摘要与状态），不读 outbox 全文、不读恢复记录、不扩自定义 scheduler。
 * 两端身份（question.taskId / message.taskId / attemptId）缺失或冲突一律不展示并计数；
 * 任何缺口都计数并在审查包中标注；投影缺失不代表用户没问过，也不保证审查通过。
 *
 * @param {{ followups?: {messages: object[], questions: object[]} | null, taskId?: string | null,
 *   analysisAttemptId?: string | null, reportCreatedAt?: string | null }} [input]
 * @returns {object} 有界投影（items/labels/limits/omitted/truncated）
 */
export function buildReviewQaEvidence({
  followups = null,
  taskId = null,
  analysisAttemptId = null,
  reportCreatedAt = null,
} = {}) {
  const messages = Array.isArray(followups?.messages) ? followups.messages : []
  const questions = Array.isArray(followups?.questions) ? followups.questions : []
  const messagesById = new Map(messages.map((message) => [message.id, message]))
  const items = []
  let missingAnswerEvidence = 0
  let otherAttemptQuestions = 0
  let identityMismatch = 0
  for (const question of questions) {
    if (!question || question.status !== 'answered') continue
    // 两端身份缺失/冲突：不展示。question.taskId 与 taskId 必须都非空且相等。
    if (!nonEmptyString(question.taskId) || question.taskId !== taskId) {
      identityMismatch += 1
      continue
    }
    if (!nonEmptyString(question.attemptId)) {
      identityMismatch += 1
      continue
    }
    if (question.attemptId !== analysisAttemptId) {
      otherAttemptQuestions += 1
      continue
    }
    const message = question.answerMessageId ? messagesById.get(question.answerMessageId) : null
    if (!message) {
      missingAnswerEvidence += 1
      continue
    }
    // 回答端身份同样必须与问题端一致；缺失/冲突一律不展示。
    if (
      !nonEmptyString(message.taskId)
      || message.taskId !== taskId
      || !nonEmptyString(message.attemptId)
      || message.attemptId !== analysisAttemptId
    ) {
      identityMismatch += 1
      continue
    }
    const linked = Boolean(
      message.messageKind === 'answer'
        && message.questionId === question.id
        && message.status === 'processed',
    )
    if (!linked) {
      missingAnswerEvidence += 1
      continue
    }
    const questionClip = clipReviewQaText(question.question, REVIEW_QA_MAX_QUESTION_CHARS)
    const answerClip = clipReviewQaText(message.summary ?? question.answerSummary, REVIEW_QA_MAX_ANSWER_CHARS)
    items.push({
      questionId: question.id,
      status: question.status,
      askedAt: question.createdAt ?? null,
      answeredAt: question.answeredAt ?? null,
      questionText: questionClip.text,
      questionClipped: questionClip.clipped,
      answerMessageId: message.id,
      answerStatus: message.status,
      answerSummary: answerClip.text,
      answerClipped: answerClip.clipped,
      messageCreatedAt: message.createdAt ?? null,
      seenAt: message.seenAt ?? null,
      processedAt: message.processedAt ?? null,
      chronologyText: reviewQaChronology(question, message),
      reportRelationText: reviewQaReportRelation(message.processedAt ?? null, reportCreatedAt),
    })
  }
  items.sort((left, right) => {
    const leftAt = left.askedAt ?? ''
    const rightAt = right.askedAt ?? ''
    return leftAt === rightAt
      ? String(left.questionId).localeCompare(String(right.questionId))
      : String(leftAt).localeCompare(String(rightAt))
  })
  const shown = []
  let usedChars = 0
  let overLimit = 0
  let overBudget = 0
  for (const item of items) {
    if (shown.length >= REVIEW_QA_MAX_ITEMS) {
      overLimit += 1
      continue
    }
    const size = item.questionText.length + item.answerSummary.length + 200
    if (shown.length > 0 && usedChars + size > REVIEW_QA_MAX_BUDGET_CHARS) {
      overBudget += 1
      continue
    }
    shown.push(item)
    usedChars += size
  }
  return {
    items: shown,
    count: items.length,
    truncated: shown.length < items.length,
    limits: {
      maxItems: REVIEW_QA_MAX_ITEMS,
      maxQuestionChars: REVIEW_QA_MAX_QUESTION_CHARS,
      maxAnswerChars: REVIEW_QA_MAX_ANSWER_CHARS,
      maxBudgetChars: REVIEW_QA_MAX_BUDGET_CHARS,
    },
    omitted: { otherAttemptQuestions, missingAnswerEvidence, identityMismatch, overLimit, overBudget },
  }
}

export function taskTitle(description) {
  const firstLine = String(description ?? '')
    .split(/\r?\n/)[0]
    .trim()
  if (firstLine === '') return '未命名分析任务'
  return firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine
}
function reviewTitle(title) {
  const text = `审查：${String(title ?? '')}`.trim()
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

function collectCandidatePaths(input) {
  const list = []
  if (input?.workspace !== undefined && input.workspace !== null) {
    if (typeof input.workspace !== 'string') {
      throw new BadRequestError('workspace-invalid', 'workspace 必须是字符串路径', {
        details: { field: 'workspace' },
      })
    }
    list.push(input.workspace)
  }
  if (input?.workspaces !== undefined && input.workspaces !== null) {
    if (!Array.isArray(input.workspaces)) {
      throw new BadRequestError('workspaces-invalid', 'workspaces 必须是路径数组', {
        details: { field: 'workspaces' },
      })
    }
    list.push(...input.workspaces)
  }
  return list.filter((item) => typeof item === 'string' && item.trim() !== '')
}

export class CentralAgentService {
  constructor({
    store,
    gateway,
    clock = systemClock,
    ids = createIdFactory(),
    inspector = inspectWorkspace,
    reviewScheduler = null,
    git = null,
    worktreeRoot = null,
    userActionResolver = null,
    resultAcceptanceResolver = null,
    analysisRevisionResolver = null,
    implementationSandboxMode = null,
    implementationService = null,
    implementationReviewService = null,
    subtaskCoordinator = null,
    retrospectiveService = null,
    retrospective = null,
    integrationService = null,
    integrationVerification = null,
    integrationQueue = null,
    // 票 16：产物保存校验端口（清理前置条件）与清理协调器（可注入替代实现）。
    artifacts = null,
    cleanupService = null,
    crossWorkspaceService = null,
    deliveryOutbox = null,
    deliveryRecovery = null,
    notificationMergeWindowMs = DEFAULT_NOTIFICATION_MERGE_WINDOW_MS,
    knowledge = null,
    // 票 23：受控知识维护。写入端口必须显式注入（缺省不启用，维护请求返回 503）；
    // 校验端口可注入替代实现（缺省用 index-consistency 的临时约定）。
    knowledgeWriter = null,
    knowledgeMaintenanceChecker = null,
    knowledgeMaintenanceService = null,
    // 票 18：执行/集成中断后的对账（可注入替代实现；缺省用真实只读核查端口）。
    executionReconciliation = null,
  } = {}) {
    if (!store) throw new Error('CentralAgentService 需要任务存储（store）')
    if (!gateway) throw new Error('CentralAgentService 需要会话网关（gateway）')
    this.store = store
    this.gateway = gateway
    this.clock = clock
    this.ids = ids
    this.inspector = inspector
    // 宿主真实用户动作校验端口：验收/知识维护等安全边界直接按它 fail closed。
    this.userActionResolver = userActionResolver
    // task-66：结果验收的本地单次确认能力，只能由服务构造注入，不能由调用参数提供。
    this.resultAcceptanceResolver = resultAcceptanceResolver
    // task-72：修订动作的进程内单次授权；缺省 fail closed，调用参数不能提供。
    this.analysisRevisionResolver = analysisRevisionResolver
    // 知识接入（票 21）：source 缺省时背景包降级为“无知识依据”，不阻塞任务派发。
    this.knowledge = normalizeKnowledgeConfig(knowledge)
    // 通知合并窗口：同一任务同一事件类型在窗口内合并，不逐条唤醒中枢。
    this.notificationMergeWindowMs =
      Number.isFinite(notificationMergeWindowMs) && notificationMergeWindowMs >= 0
        ? notificationMergeWindowMs
        : DEFAULT_NOTIFICATION_MERGE_WINDOW_MS
    // 审查调度端口：默认派发独立只读审查会话；宿主/测试可注入替代实现。
    this.reviewScheduler = typeof reviewScheduler === 'function' ? reviewScheduler : null
    // 待投递正文的持久化 outbox（票 17）：数据目录下的独立子目录，宿主接纳后删除。
    this.outbox =
      deliveryOutbox ??
      (typeof store.dir === 'string' && store.dir.trim() !== ''
        ? createDeliveryOutbox({ dir: join(store.dir, 'delivery-outbox') })
        : null)
    // 补充要求通道：消息状态机、去重、问题呈现与回执证据（票 10）。
    this.followup = createFollowupService({
      store: this.store,
      gateway: this.gateway,
      clock: this.clock,
      ids: this.ids,
      outbox: this.outbox,
    })
    // 投递恢复（票 17）：重启后对账未完成消息，按证据推进，不重放业务命令。
    this.recovery =
      deliveryRecovery ??
      createDeliveryRecovery({
        store: this.store,
        gateway: this.gateway,
        clock: this.clock,
        ids: this.ids,
        outbox: this.outbox,
        // 需要人工核查的恢复结论进入票 11 的通知分级（同任务同类型窗口内合并）。
        notify: (state, { taskId, at, attemptId, items }) =>
          recordNotification(state, {
            id: typeof this.ids?.notification === 'function' ? this.ids.notification() : undefined,
            taskId,
            attemptId,
            type: 'failure',
            kind: 'delivery-recovery',
            title: '输入投递恢复需要人工核查',
            detail: items
              .map((item) => `${item.messageId}:${item.code}${item.detail ? `（${item.detail}）` : ''}`)
              .join('；')
              .slice(0, 300),
            at,
            mergeWindowMs: this.notificationMergeWindowMs,
          }),
      })
    // 跨工作区子任务协调（票 19）：多工作区提交拆成总任务 + 每工作区子任务并行分析。
    this.subtasks =
      subtaskCoordinator ??
      new SubtaskCoordinator({
        store,
        gateway,
        clock,
        ids,
        knowledge: this.knowledge,
        notificationMergeWindowMs: this.notificationMergeWindowMs,
        notify: (state, event) => this.#notify(state, event),
      })
    // 实施编排：批准校验、基线确认、worktree 生命周期与交接（票 12）。
    const resolvedImplementationSandbox =
      typeof implementationSandboxMode === 'string' && implementationSandboxMode.trim() !== ''
        ? implementationSandboxMode.trim()
        : undefined
    this.implementation =
      implementationService ??
      new ImplementationCoordinator({
        store,
        gateway,
        clock,
        ids,
        git,
        worktreeRoot,
        userActionResolver,
        ...(resolvedImplementationSandbox ? { sandboxMode: resolvedImplementationSandbox } : {}),
      })
    // 实施结果的独立审查与一轮自动返工（票 14）；关键事件经 #notify 转成票 11 的持久通知。
    this.implementationReview =
      implementationReviewService ??
      new ImplementationReviewCoordinator({
        store,
        gateway,
        clock,
        ids,
        git,
        notify: (draft, event) => this.#notify(draft, event),
        // 票 22：审查通过后只登记复盘待派发（同步、不建会话、不阻塞结果回传）。
        scheduleRetrospective: (draft, event) => this.retrospectives.scheduleInDraft(draft, event),
      })
    // 独立复盘（票 22）：后台单并发、可关闭；确认只写任务记录，不写任何知识库/报告目录。
    this.retrospectives =
      retrospectiveService ??
      new RetrospectiveCoordinator({
        store,
        gateway,
        clock,
        ids,
        knowledge: this.knowledge,
        notify: (draft, event) => this.#notify(draft, event),
        enabled: retrospective?.enabled !== false,
      })
    // 验收与串行集成（票 15）；合并/验证端口由宿主注入，缺失时集成批准 fail closed。
    // 串行队列实例在单任务集成与跨工作区集成之间共享：同一集成目标不并发合并（票 20）。
    const serialQueue = integrationQueue ?? createSerialQueue()
    this.integration =
      integrationService ??
      new IntegrationCoordinator({
        store,
        clock,
        ids,
        git,
        verification: integrationVerification,
        userActionResolver,
        resultAcceptanceResolver,
        queue: serialQueue,
        notify: (draft, event) => this.#notify(draft, event),
      })
    // 跨工作区执行（票 20）：按统一批准逐子任务实施 → 独立审查 → 联调证据 → 验收 → 串行集成。
    this.crossWorkspace =
      crossWorkspaceService ??
      new CrossWorkspaceExecutionCoordinator({
        store,
        gateway,
        clock,
        ids,
        git,
        worktreeRoot,
        verification: integrationVerification,
        userActionResolver,
        queue: serialQueue,
        notify: (draft, event) => this.#notify(draft, event),
        ...(resolvedImplementationSandbox ? { sandboxMode: resolvedImplementationSandbox } : {}),
      })
    // 环境安全清理（票 16）：先检查后删除；产物保存校验端口缺省时显式清理要求
    // `preservedRefs` 声明，自动清理跳过（不写伪事实、不产生噪声通知）。
    this.cleanup =
      cleanupService ??
      new CleanupCoordinator({
        store,
        clock,
        ids,
        git,
        artifacts,
        notify: (draft, event) => this.#notify(draft, event),
        mergeWindowMs: this.notificationMergeWindowMs,
      })
    // 停止编排：持久派发栅栏、取消与残留处置、三态核实与恢复（票 13）。
    this.stop = new StopCoordinator({
      store: this.store,
      gateway: this.gateway,
      clock: this.clock,
      ids: this.ids,
      notify: (state, input) => this.#notify(state, input),
    })
    // 执行/集成中断对账（票 18）：只读核查会话/回合/worktree/提交/合并/后台收敛，
    // 按证据续接；绝不重放合并、提交、提示或重建会话。
    const isIntegrationPending = ({ integration } = {}) => {
      if (!serialQueue || typeof serialQueue.pending !== 'function') return false
      const targetBranch = integration?.target?.branch ?? null
      if (!nonEmptyString(targetBranch)) return false
      const repoPaths =
        integration?.scope === 'cross-workspace'
          ? (integration?.sources ?? []).map((source) => source.repoPath ?? null)
          : [integration?.target?.repoPath ?? null]
      return repoPaths.some(
        (repoPath) =>
          serialQueue.pending(integrationTargetKey({ repoPath, branch: targetBranch })) > 0,
      )
    }
    this.reconciliation =
      executionReconciliation ??
      createExecutionReconciler({
        store: this.store,
        gateway: this.gateway,
        clock: this.clock,
        ids: this.ids,
        git,
        resumeTurn: (attempt, payload) => this.onSessionTurnEnd(attempt?.sessionId, payload),
        resumeIntegration: (request) => this.integration.resumeFromMergedEvidence(request),
        isIntegrationPending,
        notify: (draft, event) => this.#notify(draft, event),
      })
    // 受控知识维护（票 23）：只有显式 requestKnowledgeMaintenance 会调用写入端口。
    this.knowledgeMaintenance =
      knowledgeMaintenanceService ??
      new KnowledgeMaintenanceCoordinator({
        store,
        clock,
        ids,
        knowledge: this.knowledge,
        writer: knowledgeWriter,
        checker: knowledgeMaintenanceChecker,
        notify: (draft, event) => this.#notify(draft, event),
        mergeWindowMs: this.notificationMergeWindowMs,
      })
    // 知识复用验证与效果标注（票 24）：查询/提醒/效果标注编排在 reuse-verification.js，
    // 本类只做应用边界与视图组装；写入只追加任务事实与通知，不改任务业务状态。
    this.knowledgeReuse = new KnowledgeReuseCoordinator({
      store,
      clock,
      ids,
      knowledge: this.knowledge,
      notify: (draft, event) => this.#notify(draft, event),
    })
  }

  // ---------------------------------------------------------------- 用户指令

  /**
   * 提交「工作区 + 分析需求」。
   * 结果三种：
   * - `dispatched`：已创建只读执行会话并投递分析请求；
   * - `clarification_required`：目标/归属歧义，已记录待澄清问题，未派发；
   * - `attention_required`：派发过程中宿主端口失败或只读边界无法确认，未继续投递。
   * @param {{ workspace?: string, workspaces?: string[], description?: string, title?: string, taskId?: string, intent?: string }} input
   * @param {{ expectedHubBinding?: object | null }} [options] 中枢门面传入的既有任务绑定 guard
   *   （命令接纳线性化点）。`options` 本身为 `null`/`undefined` 或未给 `expectedHubBinding`
   *   均为 legacy/HTTP 路径（不启用 guard）；只有显式 `expectedHubBinding: null`
   *   或畸形值才 fail closed。新任务创建前无绑定，不受 guard 影响。
   */
  async submit(input = {}, options = {}) {
    // 显式 null/畸形 expected 在任何读写之前 fail closed；undefined = legacy/新任务。
    const expectedHubBinding = normalizeExpectedHubBinding(options?.expectedHubBinding)
    const description = nonEmptyString(input.description) ? input.description.trim() : ''
    if (description === '') {
      throw new BadRequestError('description-required', '分析需求不能为空', { details: { field: 'description' } })
    }
    const intent = nonEmptyString(input.intent) ? input.intent.trim() : ANALYSIS
    if (intent !== ANALYSIS) {
      throw new ValidationError('implementation-not-supported', '本票只支持只读分析；实施类动作需要批准方案与任务 worktree', {
        details: { field: 'intent', value: intent },
      })
    }

    const state = await this.store.read()
    let task = null
    if (input.taskId !== undefined && input.taskId !== null) {
      if (!nonEmptyString(input.taskId)) {
        throw new BadRequestError('task-id-invalid', 'taskId 必须是非空字符串', { details: { field: 'taskId' } })
      }
      task = state.tasks[input.taskId] ?? null
      if (!task) throw new NotFoundError('task-not-found', `未知任务：${input.taskId}`)
      // 停止栅栏优先于其他状态判断：停止后禁止任何新派发（票 13）。
      assertDispatchAllowed(task, { action: 'analysis' })
    }

    const candidates = collectCandidatePaths(input)
    if (candidates.length === 0) {
      if (task?.workspace) {
        throw new ConflictError('task-not-clarifying', '该任务已有工作区；向已派发任务补充要求属于后续票据', {
          details: { taskId: task.id, status: task.status },
        })
      }
      return this.#clarify({ task, description, title: input.title, intent, reason: 'workspace-required', message: '请指定要分析的工作区（绝对路径）', expectedHubBinding: task ? expectedHubBinding : undefined })
    }

    const inspected = candidates.map((candidate) => this.inspector(candidate))
    const unique = []
    const seen = new Set()
    for (const item of inspected) {
      const key = pathKey(item.canonical)
      if (seen.has(key)) continue
      seen.add(key)
      unique.push(item)
    }
    if (unique.length > 1) {
      // 已有任务仍保持单工作区归属语义：不把补充提交改写成另一个总任务。
      if (task) {
        return this.#clarify({
          task,
          description,
          title: input.title,
          intent,
          reason: 'multiple-workspaces',
          message: '该任务已绑定单一工作区；多工作区需求应作为新任务提交（跨工作区总任务）',
          candidates: unique.map((item) => item.canonical),
          keepStatus: true,
          expectedHubBinding,
        })
      }
      // 票 19：一次提交多个工作区 → 总任务 + 每工作区子任务，各自独立只读分析会话。
      const dispatched = await this.subtasks.submit({
        description,
        title: taskTitle(input.title || description),
        intent,
        targets: unique,
        topic: input.topic,
      })
      const state = await this.store.read()
      const taskView = this.#taskView(state, dispatched.taskId)
      // 全部子任务派发失败时与单工作区语义一致：返回待处理而不是假装已派发。
      return { outcome: taskView?.status === 'needs_attention' ? 'attention_required' : 'dispatched', task: taskView }
    }

    const target = unique[0]
    if (task?.workspace && !samePath(task.workspace.path, target.canonical)) {
      // 任务归属歧义：请求把已有任务指向了另一个工作区，不自行改写归属。
      return this.#clarify({
        task,
        description,
        title: input.title,
        intent,
        reason: 'task-workspace-mismatch',
        message: `任务 ${task.id} 属于工作区 ${task.workspace.path}，但本次请求指向 ${target.canonical}；请确认归属后再派发`,
        candidates: [task.workspace.path, target.canonical],
        keepStatus: true,
        expectedHubBinding,
      })
    }
    if (task && task.status !== 'clarification_required') {
      throw new ConflictError('task-not-clarifying', '该任务不在待澄清状态；向已派发任务补充要求属于后续票据', {
        details: { taskId: task.id, status: task.status },
      })
    }

    return this.#dispatch({
      task,
      description,
      title: input.title,
      intent,
      target,
      topic: input.topic,
      expectedHubBinding: task ? expectedHubBinding : undefined,
    })
  }

  /** 查询单个任务视图；不存在返回 null。 */
  async getTask(taskId) {
    if (!nonEmptyString(taskId)) return null
    const state = await this.store.read()
    return this.#taskView(state, taskId)
  }

  /** 任务侧栏列表：按更新时间倒序的摘要。 */
  async listTasks() {
    const state = await this.store.read()
    return Object.values(state.tasks)
      .map((task) => this.#summaryView(task, state))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  }

  /**
   * 中枢换会话恢复包：只从持久任务记录生成活跃任务索引、待决策项、批准引用、
   * 未交付结果摘要与最近失败/停止状态；不含聊天记录、工具日志或报告正文。
   * 单任务详情通过 `getTask` 按需展开。
   */
  async recoveryPackage() {
    const state = await this.store.read()
    return buildRecoveryPackage(state, { now: this.clock.now() })
  }

  /**
   * 待处理通知（关键事件记录）。普通进度不在通知表里，只留在任务记录。
   * `status` 支持 `pending`（默认）/ `acknowledged` / `all`；`type` 为
   * `decision` / `failure` / `delivery` / `stop`。
   * @param {{ taskId?: string | null, type?: string | null, status?: string | null }} [filter]
   */
  async listNotifications(filter = {}) {
    const state = await this.store.read()
    const taskId = nonEmptyString(filter.taskId) ? filter.taskId.trim() : null
    const type = nonEmptyString(filter.type) ? filter.type.trim() : null
    if (type !== null && !NOTIFICATION_TYPES.includes(type)) {
      throw new BadRequestError('notification-type-invalid', `不支持的通知事件类型：${type}`, {
        details: { field: 'type', options: [...NOTIFICATION_TYPES] },
      })
    }
    let status = NOTIFICATION_STATUS_PENDING
    if (filter.status === null || filter.status === 'all') status = null
    else if (nonEmptyString(filter.status)) status = filter.status.trim()
    if (status !== null && status !== NOTIFICATION_STATUS_PENDING && status !== NOTIFICATION_STATUS_ACKNOWLEDGED) {
      throw new BadRequestError('notification-status-invalid', `不支持的通知状态过滤：${status}`, {
        details: { field: 'status', options: ['pending', 'acknowledged', 'all'] },
      })
    }
    return listNotificationRecords(state, { taskId, type, status })
  }

  /**
   * 用户验收（票 15）：只有独立审查通过的任务可以验收。
   * - 纯分析任务：验收即 `completed`；
   * - 代码任务：验收记录绑定任务/尝试/审查轮次并进入 `accepted`，**仍需单独集成批准**
   *   与集成验证后才能完成；重复验收幂等，不改写首次验收记录。
   * - 跨工作区总任务（票 20）：只有各子任务独立审查通过且联调证据已汇总才可验收；
   *   验收只记录事实（绑定各子任务尝试与审查轮次），集成仍需单独批准。
   * - 验收来源必须是宿主记录的真实用户动作（`kind:'acceptance'`）；`actionId` 之外
   *   调用方自报的 `by` 不构成授权依据，验收人由可信动作的 actor 派生。
   * @param {string} taskId
   * @param {{ actionId?: string, note?: string, expectedBinding?: object,
   *   expectedHubBinding?: object }} [options]
   */
  async acceptResult(taskId, options = {}) {
    if (options && typeof options === 'object' && (
      Object.prototype.hasOwnProperty.call(options, 'resolver')
      || Object.prototype.hasOwnProperty.call(options, 'resultAcceptanceResolver')
      || Object.prototype.hasOwnProperty.call(options, 'userActionResolver')
    )) {
      throw new BadRequestError('acceptance/resolver-forbidden', '验收 resolver 只能由服务构造时注入，不能由调用参数提供', {
        details: { field: 'resolver' },
      })
    }
    const { actionId = null, note = null, expectedBinding = null, expectedHubBinding = null } = options ?? {}
    const current = nonEmptyString(taskId) ? (await this.store.read()).tasks?.[taskId.trim()] ?? null : null
    if (current?.kind === 'cross-workspace') {
      // 跨工作区验收沿用既有受支持路径；新单工作区 binding 不适用于跨域契约。
      if (expectedBinding || expectedHubBinding) {
        throw new ConflictError('acceptance/binding-unsupported-cross-workspace', '跨工作区验收不使用单工作区结果 binding；沿用既有受支持路径', {
          details: { taskId: String(taskId).trim() },
        })
      }
      const result = await this.crossWorkspace.acceptResult(taskId, { actionId, note })
      const state = await this.store.read()
      const task = this.#taskView(state, result.taskId ?? String(taskId).trim())
      return task
    }
    const result = await this.integration.acceptResult(taskId, {
      actionId,
      note,
      expectedBinding,
      expectedHubBinding,
    })
    // 票 22：纯分析任务验收后只登记复盘待派发（幂等、同步、不阻塞结果回传）。
    // 代码任务验收只进入 `accepted`，仍需独立集成批准与验证，这里不生成复盘。
    if (result.outcome === 'completed') {
      await this.store.mutate((draft) => {
        this.retrospectives.scheduleInDraft(draft, { taskId: result.taskId, trigger: 'accepted' })
      })
    }
    const state = await this.store.read()
    return this.#taskView(state, result.taskId)
  }

  /**
   * 单独批准集成（票 15）：绑定任务验收、目标分支/提交范围与可信用户动作；
   * 批准后按集成目标串行排队合并，合并后重新验证，通过才完成。
   * 参数：`targetBranch`（必填）、`targetCommit?`、`actionId`（宿主记录的用户动作）、`note?`。
   * 明确拒绝 `push` / `deploy` / `deleteRemoteBranch` 等越界动作。
   * @param {string} taskId
   * @param {object} [input]
   */
  async approveIntegration(taskId, input = {}) {
    const stateBefore = await this.store.read()
    const target = nonEmptyString(taskId) ? stateBefore.tasks?.[taskId.trim()] ?? null : null
    const raw =
      target?.kind === 'cross-workspace'
        ? await this.crossWorkspace.approveIntegration(taskId, input)
        : await this.integration.approveIntegration(taskId, input)
    const result = await this.#autoCleanAfterIntegration(raw)
    const state = await this.store.read()
    return { ...result, task: this.#taskView(state, result.taskId ?? String(taskId).trim()) }
  }

  /**
   * 环境安全清理（票 16）：集成验证成功且安全条件全部满足后删除任务 worktree 与已合并
   * 的本地任务分支；任一条件不满足只保留环境并报告缺失条件（含检查依据）。
   *
   * 只按任务记录定位路径，不接受调用方传入待删路径；`preservedRefs` 是“必要证据/产物
   * 已保存到不随清理消失的位置”的显式声明。清理幂等：重复调用返回 `already-cleaned`。
   * @param {string} taskId
   * @param {{ preservedRefs?: string[], by?: string, note?: string }} [input]
   */
  async cleanEnvironment(taskId, input = {}) {
    const result = await this.cleanup.clean(taskId, {
      preservedRefs: input.preservedRefs,
      by: input.by,
      note: input.note,
    })
    const state = await this.store.read()
    return { ...result, task: this.#taskView(state, result.taskId ?? String(taskId).trim()) }
  }

  /** 集成完成后的自动清理尝试：失败不影响集成结果，也不伪造清理事实。 */
  async #autoCleanAfterIntegration(result) {
    if (result?.outcome !== 'integration_completed') return result
    try {
      await this.cleanup.autoClean(result.taskId)
    } catch {
      // 自动清理是旁路动作：失败只保留环境，显式清理接口可再次触发。
    }
    return result
  }

  /**
   * 停止任务（票 13）：先持久推进 `stopEpoch` 并标记 `stopping`（阻止后续派发），
   * 再尽力取消当前活动尝试、处置残留输入与后台操作，最后如实给出三种结果之一：
   * `stopped` / `stopping` / `stop_failed`。不自动回滚。
   * @param {string} taskId
   * @param {{ reason?: string, by?: string, waitTimeoutMs?: number }} [input]
   * @param {{ expectedHubBinding?: object | null }} [options] 中枢门面传入的绑定 guard；
   *   `undefined` 表示 legacy/HTTP 路径（不启用 guard）。
   */
  async stopTask(taskId, input = {}, options = {}) {
    const result = await this.stop.requestStop(taskId, input, options)
    const state = await this.store.read()
    return { ...result, task: this.#taskView(state, result.taskId) }
  }

  /**
   * 再次核实停止（票 13）：把 `stopping` 推进到 `stopped` / `stop_failed`；
   * `stop_failed` 也允许在宿主恢复后重试核实。`stopped` 幂等返回。
   * @param {string} taskId
   * @param {{ waitTimeoutMs?: number }} [input]
   * @param {{ expectedHubBinding?: object | null }} [options] 仅中枢门面传入；HTTP 不传。
   */
  async verifyStop(taskId, input = {}, options = {}) {
    const result = await this.stop.verifyStop(taskId, input, options)
    const state = await this.store.read()
    return { ...result, task: this.#taskView(state, result.taskId) }
  }

  /**
   * 停止后显式恢复（票 13）：只解除停止栅栏，停止代次不变，不改已有批准与证据。
   * @param {string} taskId
   * @param {{ by?: string, note?: string }} [input]
   */
  async resumeTask(taskId, input = {}) {
    const result = await this.stop.resumeTask(taskId, input)
    const state = await this.store.read()
    return { ...result, task: this.#taskView(state, result.taskId) }
  }

  /**
   * 对已有任务补充约束、纠正方向或回答执行会话的问题（票 10）。
   * 投递到原任务绑定的执行会话；返回消息状态视图与更新后的任务视图。
   * @param {string} taskId
   * @param {{ messageId?: string, content: string, kind?: string, questionId?: string }} input
   * @param {{ expectedHubBinding?: object | null }} [options] 仅中枢门面传入；HTTP 不传。
   */
  async addFollowup(taskId, input = {}, options = {}) {
    if (nonEmptyString(taskId)) {
      const state = await this.store.read()
      const task = state.tasks[taskId.trim()] ?? null
      // 停止栅栏优先：补充通道不得在停止后继续投递（票 13）。
      if (task) assertDispatchAllowed(task, { action: 'followup' })
    }
    const result = await this.followup.submitFollowup({ ...input, taskId }, options)
    if (result.outcome === 'delivery_failed' && nonEmptyString(result.taskId)) {
      // 补充投递失败是关键事件：进入通知表，换会话后可恢复；不静默当作已投递。
      const at = this.clock.now()
      await this.store.mutate((state) => {
        const task = state.tasks[result.taskId]
        this.#notify(state, {
          taskId: result.taskId,
          attemptId: result.message?.attemptId ?? null,
          type: 'failure',
          kind: 'followup-delivery-failed',
          title: task?.title ?? null,
          detail: result.message?.error?.message ?? null,
          at,
        })
      })
    }
    const state = await this.store.read()
    return { ...result, task: this.#taskView(state, result.taskId) }
  }

  /**
   * 接收宿主会话事件：`user/message` 的 rpcId 命中补充消息时，记录模型可见证据（seen）。
   * 真实适配器在 Host 网关的 `session/event` 上调用；测试可直接注入事件。
   * @param {string} sessionId
   * @param {object} event
   */
  async onSessionEvent(sessionId, event = {}) {
    return this.followup.onSessionEvent(sessionId, event)
  }

  /** 查询任务的补充消息与问题（含消息状态历史），未知任务 404。 */
  async getFollowups(taskId) {
    if (!nonEmptyString(taskId)) {
      throw new BadRequestError('task-id-required', '查询补充要求需要 taskId', { details: { field: 'taskId' } })
    }
    const state = await this.store.read()
    const task = state.tasks[taskId]
    if (!task) throw new NotFoundError('task-not-found', `未知任务：${taskId}`)
    return collectTaskFollowups(state, task)
  }

  /**
   * 执行一次投递恢复与对账（票 17）：重启后对未完成消息判定「可重投 / 已接纳等待 /
   * 已消费按证据推进 / 无法判定需人工」。可重复调用；同一实例并发调用合并为一次。
   * @returns {Promise<object>} 恢复报告（同时持久化为 `state.recovery.latest`）
   */
  async recoverDeliveries() {
    return this.recovery.recover()
  }

  /** 最近一次投递恢复报告；从未恢复过返回 null。 */
  async getRecoveryReport() {
    return this.recovery.getReport()
  }

  /**
   * 执行/集成中断后的对账（票 18）。重启后自动跑一次（`source:'startup'`），也可显式调用。
   * 报告持久化为 `state.reconciliation.latest`；同一实例并发调用合并为一次。
   * @param {{ source?: 'startup' | 'manual' }} [options]
   */
  async reconcileExecution(options = {}) {
    return this.reconciliation.reconcile(options)
  }

  /**
   * 最近一次执行对账报告；从未对账过返回 null。
   * 报告含：处理了哪些尝试/集成、结论与只读依据、哪些需要人工决定、缺口。
   */
  async getExecutionReconciliationReport() {
    return this.reconciliation.getReport()
  }

  /**
   * 运行后台复盘（票 22）：单并发，同一时刻最多一个复盘会话；只派发已登记的复盘。
   * 开关关闭时返回 `{ outcome:'disabled' }` 且不派发；失败只记录在复盘自身，不改变任务结果。
   * 宿主适配层在回合结束/启动时调用本方法作为后台运行器；测试可直接调用以收敛。
   */
  async runRetrospectives() {
    return this.retrospectives.run()
  }

  /** 后台复盘开关：关闭后不派发新复盘（已登记未派发的在重新开启后才会运行）。 */
  async setRetrospectiveEnabled(enabled) {
    return this.retrospectives.setEnabled(enabled)
  }

  /**
   * 任务复盘草稿与确认状态（只读）。未知任务 404；任务还没有复盘时返回 null。
   * @param {string} taskId
   */
  async getRetrospective(taskId) {
    if (!nonEmptyString(taskId)) {
      throw new BadRequestError('task-id-required', '查询复盘需要 taskId', { details: { field: 'taskId' } })
    }
    const state = await this.store.read()
    if (!state.tasks[taskId.trim()]) throw new NotFoundError('task-not-found', `未知任务：${taskId.trim()}`)
    return this.retrospectives.get(taskId.trim())
  }

  /**
   * 用户确认或纠正复盘草稿：只追加任务记录里的确认状态（谁、何时、内容哈希）。
   * **不写 Vault / Wiki / 索引 / 报告目录，不触发知识维护**，也不改变任务业务结果。
   * @param {string} taskId
   * @param {{ by?: string, decision?: 'confirmed' | 'corrected', note?: string | null, correction?: string | null }} [input]
   */
  async confirmRetrospective(taskId, input = {}) {
    if (!nonEmptyString(taskId)) {
      throw new BadRequestError('task-id-required', '确认复盘需要 taskId', { details: { field: 'taskId' } })
    }
    const retrospective = await this.retrospectives.confirm(taskId.trim(), input)
    const state = await this.store.read()
    return { retrospective, task: this.#taskView(state, taskId.trim()) }
  }

  /**
   * 显式知识维护请求（票 23）：唯一会调用知识写入端口的入口。
   *
   * 契约：**先校验来源**——必须是宿主记录的真实用户动作（`kind:'knowledge-maintenance'`），
   * resolver 未注入或校验失败一律 403 `knowledge-maintenance-source-untrusted` 且**零写入**；
   * `requester` 由可信动作的 actor 派生，不再采信调用方自报值。之后才读知识政策
   * （不可读 409 `knowledge-policy-unavailable`，不写文件）、核对 `baseHash`
   * （不一致 409 `concurrent-edit`）、写列明对象、校验索引/双链（不通过回滚）。
   * 成功返回 `{ outcome:'applied', maintenance }`，含修改文件清单与前后摘要/哈希/来源引用。
   * @param {object} input 除 `actionId` 外的维护请求字段（`requester` 会被可信来源覆盖）
   */
  async requestKnowledgeMaintenance(input = {}) {
    const { actionId = null, ...rest } = input ?? {}
    const taskId = nonEmptyString(rest.taskId) ? rest.taskId.trim() : ''
    const grantedBy = await resolveUserActionSource({
      actionId,
      taskId,
      kind: KNOWLEDGE_MAINTENANCE_ACTION_KIND,
      resolver: this.userActionResolver,
      code: 'knowledge-maintenance-source-untrusted',
      message: '知识维护来源不可信',
    })
    return this.knowledgeMaintenance.request({
      ...rest,
      // 请求者只来自可信用户动作；无 actor 时用可追溯的动作引用，不采纳调用方自报 requester。
      requester: grantedBy.actor ?? `action:${grantedBy.actionId}`,
      grantedBy,
    })
  }

  /** 任务的知识维护记录（只读；未知任务 404）。 */
  async listKnowledgeMaintenance(taskId) {
    return this.knowledgeMaintenance.list(taskId)
  }

  /**
   * 知识复用查询（票 24，只读）：把某次已应用维护之后的任务/尝试知识使用事实与被更新文件
   * 交叉比对，返回「被维护文件 → 引用它的任务/尝试/时间」映射。
   *
   * 结论口径：只有维护已应用、知识源可用、且确有后续任务读取并引用时才 `reuseVerified=true`；
   * 没有后续引用、维护未应用、知识源不可用（`knowledge-source-degraded`）时一律不宣称复用成功。
   * 这是**读取级**证据，不等于知识已产生效果；收益只能来自效果记录。
   * @param {{ taskId?: string | null, maintenanceId?: string | null }} [input]
   */
  async getKnowledgeReuse(input = {}) {
    return this.knowledgeReuse.getReuse(input)
  }

  /**
   * 复用提醒（票 24，可选）：查询基础上，若「维护后 N 个任务均未引用被更新文件」且知识源可用，
   * 产生一条 `decision` 类通知提醒用户。**不自动重试、不修改知识、不改任务状态**。
   * @param {{ taskId?: string | null, maintenanceId?: string | null, threshold?: number }} [input]
   */
  async checkKnowledgeReuse(input = {}) {
    return this.knowledgeReuse.check(input)
  }

  /**
   * 记录知识复用效果（票 24）：用户或审查结果标注「是否减少同类遗漏 / 是否被纠正」。
   * 只追加任务事实（`knowledgeEffects` + `task.knowledgeEffectIds` + history），
   * **不改任务业务状态与更新时间**；非 `unknown` 结论必须有证据引用，否则 422。
   * @param {string} taskId
   * @param {{ by?: string, source?: 'user' | 'review', outcome?: string, corrected?: boolean | null,
   *   evidence?: string[], note?: string | null, maintenanceIds?: string[] }} [input]
   */
  async recordKnowledgeEffect(taskId, input = {}) {
    const result = await this.knowledgeReuse.recordEffect(taskId, input)
    const state = await this.store.read()
    return { effect: result.effect, task: this.#taskView(state, result.taskId) }
  }

  /** 任务的知识效果记录汇总（只读）：最新一条、历史记录与是否已可评估。未知任务 404。 */
  async getKnowledgeEffect(taskId) {
    return this.knowledgeReuse.getEffect(taskId)
  }

  /**
   * 用户批准具体方案版本：任务进入 `approved`，但**不创建 worktree**。
   * 批准来源必须是宿主记录的真实用户动作（由注入端口校验）；模型声称获批无效。
   * @param {string} taskId
   * @param {{ planVersion?: string, scopeSummary?: string, workspaces?: string[], actionId?: string }} input
   */
  /**
   * 只读准备同任务修订：只证明来源并返回 binding；不写 store、不创建会话。
   * 首版仅支持单工作区 review_blocked 分析任务。
   * @param {string} taskId
   */
  async prepareAnalysisRevision(taskId) {
    const state = await this.store.read()
    const source = deriveAnalysisRevisionSource(state, taskId)
    if (!source.ok) return { ok: false, code: source.code, message: source.message, details: source.details ?? {} }
    return { ok: true, binding: source.binding, display: source.display }
  }

  /**
   * 首版修订派发：调用方必须提供卡前冻结的 binding 与 hub binding（本票不接卡/工具/HTTP，
   * 仅提供协调层能力）；首写原子重验来源、归属、stop 与同报告唯一性。
   */
  async startAnalysisRevision(taskId, options = {}) {
    const expectedBinding = options?.expectedBinding
    if (!expectedBinding || typeof expectedBinding !== 'object' || Array.isArray(expectedBinding)) {
      return { ok: false, code: 'analysis-revision/binding-required', message: '修订需要来源 binding；不接受模型裸调用' }
    }
    let expectedHubBinding
    try {
      expectedHubBinding = normalizeExpectedHubBinding(options?.expectedHubBinding)
    } catch (error) {
      return { ok: false, code: error?.code ?? 'hub/binding-expected-invalid', message: String(error?.message ?? error) }
    }
    if (expectedHubBinding === undefined) {
      return { ok: false, code: 'analysis-revision/hub-binding-required', message: '修订必须冻结中枢归属' }
    }

    const stateBefore = await this.store.read()
    const sourceBefore = deriveAnalysisRevisionSource(stateBefore, taskId)
    if (!sourceBefore.ok) return { ok: false, code: sourceBefore.code, message: sourceBefore.message, details: sourceBefore.details ?? {} }
    if (!sameAnalysisRevisionBinding(sourceBefore.binding, expectedBinding)) {
      return { ok: false, code: 'analysis-revision/source-changed', message: '修订来源在准备后发生变化；请重新确认' }
    }

    const resolver = this.analysisRevisionResolver
    if (!resolver || typeof resolver.consume !== 'function') {
      return {
        ok: false,
        code: 'analysis-revision/capability-unavailable',
        message: '修订授权能力未注入；只读派生 binding 不能启动修订',
      }
    }
    let authorization
    try {
      authorization = await resolver.consume({
        actionId: options?.actionId,
        taskId,
        kind: expectedBinding.kind,
        binding: expectedBinding,
        hubSessionId: expectedHubBinding.sessionId,
        hubBinding: expectedHubBinding,
      })
    } catch (error) {
      return {
        ok: false,
        code: 'analysis-revision/authorization-failed',
        message: `修订授权校验失败：${String(error?.message ?? error)}`,
      }
    }
    if (!authorization?.ok) {
      return {
        ok: false,
        code: `analysis-revision/authorization-${authorization?.reason ?? 'rejected'}`,
        message: '修订授权无效、已消费或与来源绑定不一致；只读派生值不能启动修订',
      }
    }

    const revisionId = typeof this.ids.revision === 'function' ? this.ids.revision() : this.ids.attempt()
    const revisionAttemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    const requestId = analysisRevisionRequestId(taskId, revisionId)
    const startedAt = this.clock.now()
    let failure = null
    let dispatchEpoch = null

    const created = await this.store.mutate((state) => {
      const current = state.tasks?.[taskId]
      if (!current) {
        failure = { ok: false, code: 'analysis-revision/task-not-found', message: '未知任务' }
        return false
      }
      const source = deriveAnalysisRevisionSource(state, taskId)
      if (!source.ok) {
        failure = { ok: false, code: source.code, message: source.message, details: source.details ?? {} }
        return false
      }
      if (!sameAnalysisRevisionBinding(source.binding, expectedBinding)) {
        failure = { ok: false, code: 'analysis-revision/source-changed', message: '修订来源在准备后发生变化；请重新确认' }
        return false
      }
      try {
        assertExpectedHubBinding(state, taskId, expectedHubBinding)
      } catch (error) {
        failure = { ok: false, code: error?.code ?? 'hub/binding-changed', message: String(error?.message ?? error) }
        return false
      }
      dispatchEpoch = currentStopEpoch(current)
      if (!Number.isSafeInteger(dispatchEpoch)) {
        failure = { ok: false, code: 'analysis-revision/stop-epoch-invalid', message: '任务停止代次非法' }
        return false
      }
      state.attempts[revisionAttemptId] = {
        id: revisionAttemptId,
        taskId,
        kind: ANALYSIS,
        status: 'dispatching',
        revisionId,
        revisionOfReportId: source.binding.sourceReportId,
        requestedSessionId,
        sessionId: null,
        workspaceId: null,
        sandboxMode: READ_ONLY_SANDBOX,
        readOnlyEnforced: null,
        requestId,
        stopEpoch: dispatchEpoch,
        cwd: current.workspace?.path ?? null,
        startedAt,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
      current.status = 'dispatching'
      current.currentAttemptId = revisionAttemptId
      current.attemptIds.push(revisionAttemptId)
      current.analysisRevision = {
        revisionId,
        sourceReportId: source.binding.sourceReportId,
        sourceReviewId: source.binding.sourceReviewId,
        sourcePlanVersion: source.binding.sourcePlanVersion,
        attemptId: revisionAttemptId,
        requestId,
        status: 'dispatching',
        createdAt: startedAt,
        updatedAt: startedAt,
      }
      current.analysisRevisions ??= []
      current.analysisRevisions.push({ ...current.analysisRevision })
      current.updatedAt = startedAt
      return true
    })
    if (!created) return failure ?? { ok: false, code: 'analysis-revision/not-created', message: '修订未创建' }

    let createdSession
    try {
      createdSession = await this.gateway.createSession({
        cwd: (await this.store.read()).tasks[taskId]?.workspace?.path ?? null,
        sessionId: requestedSessionId,
        title: `方案修订：${(await this.store.read()).tasks[taskId]?.title ?? taskId}`,
        sandboxMode: READ_ONLY_SANDBOX,
      })
    } catch (error) {
      return this.#failAnalysisRevision(taskId, revisionId, revisionAttemptId, {
        code: 'analysis-revision/session-create-failed',
        message: `创建修订会话失败：${String(error?.message ?? error)}`,
      })
    }
    const actualSessionId = nonEmptyString(createdSession?.sessionId) ? createdSession.sessionId.trim() : ''
    if (actualSessionId === '') {
      return this.#failAnalysisRevision(taskId, revisionId, revisionAttemptId, {
        code: 'analysis-revision/session-id-missing',
        message: '宿主未返回修订会话身份；不假定请求值已生效',
      })
    }
    if (createdSession.readOnlyEnforced !== true) {
      await this.store.mutate((state) => {
        const attempt = state.attempts[revisionAttemptId]
        if (!attempt) return
        attempt.sessionId = actualSessionId
        attempt.workspaceId = createdSession.workspaceId ?? null
        attempt.readOnlyEnforced = false
      })
      return this.#failAnalysisRevision(taskId, revisionId, revisionAttemptId, {
        code: 'analysis-revision/read-only-not-enforced',
        message: '宿主未确认修订会话 read-only 生效；未投递修订请求',
      })
    }
    await this.store.mutate((state) => {
      const attempt = state.attempts[revisionAttemptId]
      if (!attempt) return
      attempt.sessionId = actualSessionId
      attempt.workspaceId = createdSession.workspaceId ?? null
      attempt.readOnlyEnforced = true
    })

    const stateBeforePrompt = await this.store.read()
    const currentBeforePrompt = stateBeforePrompt.tasks?.[taskId]
    if (
      !currentBeforePrompt
      || currentBeforePrompt.analysisRevision?.attemptId !== revisionAttemptId
      || currentBeforePrompt.currentAttemptId !== revisionAttemptId
      || isStopFenced(currentBeforePrompt)
      || currentStopEpoch(currentBeforePrompt) !== dispatchEpoch
    ) {
      return this.#failAnalysisRevision(taskId, revisionId, revisionAttemptId, {
        code: 'analysis-revision/dispatch-superseded',
        message: '修订派发前归属/停止/来源已变化；未投递提示',
      })
    }
    // 会话创建期间可能被接管/更换 hubBinding：prompt 前必须重新比较，不能只用首写前快照。
    try {
      assertExpectedHubBinding(stateBeforePrompt, taskId, expectedHubBinding)
    } catch (error) {
      return this.#failAnalysisRevision(taskId, revisionId, revisionAttemptId, {
        code: error?.code ?? 'hub/binding-changed',
        message: String(error?.message ?? '中枢绑定在会话创建期间发生变化；未投递修订提示'),
        preserveTask: true,
      })
    }

    const prompt = buildAnalysisPrompt({
      description: sourceBefore.task.description,
      workspace: sourceBefore.task.workspace?.path,
      taskId,
      attemptId: revisionAttemptId,
      requestId,
      requestedSessionId,
      revision: {
        revisionId,
        sourceReport: sourceBefore.report,
        sourceReview: sourceBefore.review,
        sourcePlan: sourceBefore.plan,
      },
    })
    let accepted = false
    let promptError = null
    try {
      const value = await this.gateway.prompt({
        sessionId: actualSessionId,
        requestId,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      return this.#failAnalysisRevision(taskId, revisionId, revisionAttemptId, {
        code: promptError ? 'analysis-revision/prompt-unknown' : 'analysis-revision/prompt-not-accepted',
        message: `宿主未接纳修订请求：${String(promptError?.message ?? 'accepted=false')}`,
      })
    }

    const completedAt = this.clock.now()
    const messageId = this.ids.message()
    const committed = await this.store.mutate((state) => {
      const current = state.tasks?.[taskId]
      const attempt = state.attempts?.[revisionAttemptId]
      const revision = current?.analysisRevision
      if (
        !current
        || !attempt
        || !revision
        || revision.attemptId !== revisionAttemptId
        || current.currentAttemptId !== revisionAttemptId
        || isStopFenced(current)
        || currentStopEpoch(current) !== dispatchEpoch
      ) return false
      try {
        assertExpectedHubBinding(state, taskId, expectedHubBinding)
      } catch {
        return false
      }
      attempt.status = 'running'
      attempt.dispatchedAt = completedAt
      revision.status = 'running'
      revision.updatedAt = completedAt
      current.status = 'analysis_running'
      current.updatedAt = completedAt
      state.messages[messageId] = {
        id: messageId,
        taskId,
        attemptId: revisionAttemptId,
        direction: 'outbound',
        kind: 'analysis-revision-prompt',
        status: 'accepted',
        requestId,
        sessionId: actualSessionId,
        createdAt: completedAt,
      }
      this.#notify(state, {
        taskId,
        attemptId: revisionAttemptId,
        type: 'delivery',
        kind: 'analysis-revision-dispatched',
        title: current.title,
        detail: '只读方案修订已派发；新报告必须重新独立审查',
        at: completedAt,
      })
      return true
    })
    if (!committed) {
      const afterCommit = await this.store.read()
      let hubChanged = false
      try {
        assertExpectedHubBinding(afterCommit, taskId, expectedHubBinding)
      } catch {
        hubChanged = true
      }
      return this.#failAnalysisRevision(taskId, revisionId, revisionAttemptId, {
        code: hubChanged ? 'hub/binding-changed' : 'analysis-revision/dispatch-unknown',
        message: hubChanged
          ? '宿主已接纳修订请求，但归属在最终提交前变化；不写当前状态，不自动重试'
          : '宿主已接纳修订请求，但最终提交前后归属/停止发生变化；结果未知，不自动重试',
        preserveTask: hubChanged,
      })
    }
    const state = await this.store.read()
    return { ok: true, outcome: 'revision_dispatched', task: this.#taskView(state, taskId) }
  }

  async approvePlan(taskId, input = {}) {
    const result = await this.implementation.approvePlan(taskId, input)
    const state = await this.store.read()
    return { ...result, task: this.#taskView(state, String(taskId).trim()) }
  }

  /**
   * L2 只读开始实施预检（task-50）：透传到 implementation-service，保持只读。
   * @param {string} taskId
   * @param {{ expectedHubBinding: { sessionId: string, boundAt: unknown } }} options
   */
  async inspectImplementationBaseline(taskId, options) {
    return this.implementation.inspectImplementationBaseline(taskId, options)
  }

  /**
   * 显式「开始修改」动作：确认基线后创建/复用任务 worktree 并切换到受限实施会话。
   * 跨工作区总任务（票 20）按统一批准逐子任务工作区创建独立 worktree 与实施会话；
   * 参数：`planVersion`、`baselinePolicy`（`head-only` / `cancel`）、`workspace`、
   * `scopeSummary`、`handoffReason`；跨工作区另支持 `workspaces` / `subtaskIds` 收窄范围。
   * 返回 { outcome, task }；基线未决时 outcome 为 `baseline_confirmation_required`。
   * @param {string} taskId
   * @param {object} [input]
   */
  async startImplementation(taskId, input = {}, options) {
    // 受控路径：先透传到 implementation-service 做参数验证，不在本层 read/跨工作区路由，
    // 保证非法 options 在任何读取前 fail closed；cross-workspace 由实现层拒绝。
    if (options !== undefined) {
      const result = await this.implementation.startImplementation(taskId, input, options)
      // 未接纳：不需要 task view，也不在参数校验失败后读取 store。
      if (result?.accepted !== true) return { ...result, task: null }
      // task view 只是附加展示；读取失败绝不能丢掉 accepted/started 等已发生事实。
      try {
        const state = await this.store.read()
        const viewTaskId = nonEmptyString(result?.taskId) ? result.taskId : String(taskId ?? '').trim()
        return { ...result, task: this.#taskView(state, viewTaskId) }
      } catch {
        return { ...result, task: null, taskViewUnavailable: true }
      }
    }
    const stateBefore = await this.store.read()
    const target = nonEmptyString(taskId) ? stateBefore.tasks?.[taskId.trim()] ?? null : null
    const result =
      target?.kind === 'cross-workspace'
        ? await this.crossWorkspace.startImplementation(taskId, input)
        : await this.implementation.startImplementation(taskId, input)
    const state = await this.store.read()
    return { ...result, task: this.#taskView(state, result.taskId ?? String(taskId).trim()) }
  }

  /** 校验某个执行尝试上的动作是否被允许（只读/审查尝试拒绝实施类动作）。 */
  async assertAction(target, action) {
    const state = await this.store.read()
    const attempt =
      (target ? state.attempts[target] : null) ??
      resolveSessionAttempt(state, target) ??
      null
    if (!attempt) throw new NotFoundError('attempt-not-found', `未知执行尝试：${String(target)}`)
    return assertActionAllowed(attempt, action)
  }

  // ---------------------------------------------------------------- 会话回报

  /**
   * 接收执行/审查会话的回合结束事实。
   * 只处理当前 `running` 尝试，且 requestId 必须匹配：重复/迟到回报不改状态。
   * @param {string} sessionId 宿主实际返回的会话 ID
   * @param {{ requestId?: string, reason?: { kind?: string }, finalText?: string }} payload
   */
  async onSessionTurnEnd(sessionId, payload = {}) {
    if (!nonEmptyString(sessionId)) {
      throw new BadRequestError('session-required', 'onSessionTurnEnd 需要会话 ID', { details: { field: 'sessionId' } })
    }
    const state = await this.store.read()
    const attempt = resolveSessionAttempt(state, sessionId)
    if (!attempt) {
      await this.#recordHistory({
        kind: 'unknown-session-report',
        sessionId,
        requestId: nonEmptyString(payload.requestId) ? payload.requestId : null,
      })
      return { outcome: 'ignored', reason: 'unknown-session' }
    }
    // 停止栅栏与停止代次：停止后的迟到回合（含补充回合）只进历史。
    if (isStopFenced(state.tasks[attempt.taskId]) || !isAttemptEpochCurrent(state.tasks[attempt.taskId], attempt)) {
      await this.#recordHistory({
        kind: 'late-report-after-stop',
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId,
        requestId: nonEmptyString(payload.requestId) ? payload.requestId : null,
        summary: this.#reportSummary(attempt, payload.finalText),
      })
      return { outcome: 'ignored', reason: 'stopped' }
    }
    // task-72：修订分析/复审回包不进入旧 question/ack/followup 分支；先在 claim 前按同一
    // 当前性规则拒绝迟到尝试，旧 attempt 不得被置 processing，也不得写问题/调用旧 mutate。
    const revisionTurn = isAnalysisRevisionAttempt(attempt)
      || (attempt.kind === 'review' && nonEmptyString(attempt.revisionId))
    if (revisionTurn) {
      const currentState = await this.store.read()
      if (!this.#isRevisionAttemptCurrentInState(currentState, attempt)) {
        await this.#recordHistory({
          kind: 'stale-analysis-revision-turn',
          taskId: attempt.taskId,
          attemptId: attempt.id,
          sessionId,
          requestId: nonEmptyString(payload.requestId) ? payload.requestId : null,
          summary: '迟到修订回包：当前 attempt/修订/报告/停止已变化；不改旧 attempt，不进入问题或补充分支',
        })
        return { outcome: 'ignored', reason: 'stale-revision-turn' }
      }
    }
    // 补充消息自身的回合结束：只有网关给出 turn-scoped 的 `followupTurnEvidence`
    // （requestId/turn/finalText）时，才可能消费该回合的业务产物；payload.finalText 是全局
    // lastAssistantText，不参与解析。无证据、非 completed、turn 冲突、跨消息/任务/会话的
    // 请求一律 fail closed：只保留 followup-turn-observed，不处理报告/提问/ack。
    // 修订回包首版不进入旧补充/问题通道；需要补充时由后续失败路径停下报告。
    let followupConsumed = null
    if (!revisionTurn) {
      const followupTurn = await this.followup.onTurnEnd(attempt, payload)
      if (followupTurn) {
        const evidence = resolveFollowupTurnEvidence(followupTurn.message, payload)
        if (
          evidence === null
          || payload.reason?.kind !== 'completed'
          || attempt.kind !== 'analysis'
          || attempt.subtaskId
        ) {
          return followupTurn
        }
        const parsedReport = parseAnalysisReport(evidence.finalText)
        const parsedQuestion = parseExecutionQuestion(evidence.finalText)
        const hasBusinessResult = parsedReport.ok === true || parsedQuestion !== null
        if (!hasBusinessResult) {
          // 纯 ack：不先写盘；在同一次 store.mutate 内核对当前分析 attempt、停止栅栏与代次，
          // 过期/已结束/已转审查的 attempt 不得推进消息状态。
          const at = this.clock.now()
          const applied = await this.store.mutate((state) => {
            const target = state.attempts?.[attempt.id]
            const task = state.tasks?.[attempt.taskId]
            if (!target || target.kind !== 'analysis' || target.subtaskId || target.status !== 'running') {
              return { advanced: [], ignored: [], reason: 'attempt-not-running' }
            }
            if (task && task.currentAttemptId && task.currentAttemptId !== target.id) {
              return { advanced: [], ignored: [], reason: 'attempt-not-current' }
            }
            if (task && (isStopFenced(task) || !isAttemptEpochCurrent(task, target))) {
              return { advanced: [], ignored: [], reason: 'stopped' }
            }
            return this.followup.applyAcknowledgements(state, attempt, evidence.finalText, at)
          })
          return applied.advanced.length > 0
            ? { ...followupTurn, acknowledgement: { messageIds: applied.advanced } }
            : followupTurn
        }
        followupConsumed = { ...evidence }
      }
    }
    if (!followupConsumed && nonEmptyString(payload.requestId) && attempt.requestId && payload.requestId !== attempt.requestId) {
      await this.#recordHistory({
        kind: 'request-mismatch-report',
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId,
        requestId: payload.requestId,
        summary: this.#reportSummary(attempt, payload.finalText),
      })
      return { outcome: 'ignored', reason: 'request-mismatch' }
    }
    // 票 20：跨工作区子任务的实施/实施审查回合结束交给跨工作区执行协调器。
    if (attempt.subtaskId && attempt.kind === 'implementation') {
      return this.#withTaskView(await this.crossWorkspace.onSubtaskImplementationTurnEnd(attempt, payload))
    }
    if (attempt.subtaskId && attempt.kind === 'review' && attempt.phase === 'implementation') {
      return this.#withTaskView(await this.crossWorkspace.onSubtaskReviewTurnEnd(attempt, payload))
    }
    // 子任务分析回合结束：交给跨工作区协调器（失败只影响该子任务，全部终态才汇总方案）。
    if (attempt.subtaskId) {
      return this.#withTaskView(await this.subtasks.onTurnEnd(attempt, payload))
    }
    // 原子认领 running 尝试：并发/重复的回合结束事实只有第一个能进入处理；
    // 停止代次推进或停止栅栏生效后，迟到报告只进历史（契约 §4/§6）。
    // 补充回合的 ack 与认领在同一 mutate 内推进：不在 claim 前后各写一次，且已 reported/
    // 已转审查/非当前 attempt 的迟到回合不会仅因 ack 文本而推进消息状态。
    const claim = await this.store.mutate((current) => {
      const target = current.attempts[attempt.id]
      if (!target) return { claimed: false, reason: 'attempt-not-running' }
      const task = current.tasks?.[attempt.taskId]
      // 停止栅栏/代次判断优先于尝试状态：停止后的迟到报告统一记为 stopped。
      if (task && (isStopFenced(task) || !isAttemptEpochCurrent(task, target))) {
        return { claimed: false, reason: 'stopped' }
      }
      if (revisionTurn && !this.#isRevisionAttemptCurrentInState(current, target)) {
        return { claimed: false, reason: 'attempt-not-current' }
      }
      if (target.status !== 'running') return { claimed: false, reason: 'attempt-not-running' }
      let advanced = []
      if (followupConsumed !== null) {
        if (target.kind !== 'analysis' || target.subtaskId) {
          return { claimed: false, reason: 'attempt-not-running' }
        }
        if (task?.currentAttemptId && task.currentAttemptId !== target.id) {
          return { claimed: false, reason: 'attempt-not-running' }
        }
        advanced = this.followup.applyAcknowledgements(
          current,
          attempt,
          followupConsumed.finalText,
          this.clock.now(),
        ).advanced
      }
      target.status = 'processing'
      return { claimed: true, advanced }
    })
    if (!claim.claimed) {
      await this.#recordHistory({
        kind: claim.reason === 'stopped' ? 'late-report-after-stop' : 'duplicate-or-late-report',
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId,
        requestId: nonEmptyString(payload.requestId) ? payload.requestId : null,
        summary: this.#reportSummary(attempt, payload.finalText),
      })
      return { outcome: 'ignored', reason: claim.reason }
    }

    try {
      const reason = payload.reason?.kind ?? 'unknown'
      // 票 22：复盘是后台旁路，失败/迟到只记录在复盘自身，绝不改变任务业务结果。
      if (attempt.kind === 'retrospective') {
        return await this.#withTaskView(await this.retrospectives.onTurnEnd(attempt, payload))
      }
      if (reason !== 'completed') {
        if (isAnalysisRevisionAttempt(attempt) || (attempt.kind === 'review' && attempt.revisionId)) {
          return this.#failRevisionAttempt({
            taskId: attempt.taskId,
            attemptId: attempt.id,
            kind: attempt.kind,
            reportId: attempt.reportId ?? null,
            revisionId: attempt.revisionId ?? null,
          }, {
            code: 'execution-not-completed',
            message: `执行会话未正常结束（${reason}）；不自动重试，等待用户决定`,
          })
        }
        return await this.#attention(attempt.taskId, attempt.id, {
          code: 'execution-not-completed',
          message: `执行会话未正常结束（${reason}）；不自动重试，等待用户决定`,
          attemptStatus: 'failed',
        })
      }
      const finalText = followupConsumed !== null
        ? followupConsumed.finalText
        : (typeof payload.finalText === 'string' ? payload.finalText : '')
      if (attempt.kind === 'analysis') {
        return await this.#completeAnalysis(attempt, finalText, {
          requestId: followupConsumed !== null
            ? followupConsumed.requestId
            : (nonEmptyString(payload.requestId) ? payload.requestId : null),
          // 补充回合的 ack 已在 claim 的同一 mutate 内推进；不得在这里第二次记录。
          skipAcknowledgements: followupConsumed !== null,
        })
      }
      if (attempt.kind === 'implementation') {
        return await this.#withTaskView(await this.implementationReview.onImplementationTurnEnd(attempt, payload))
      }
      if (attempt.kind === 'review' && attempt.phase === 'implementation') {
        return await this.#withTaskView(
          await this.implementationReview.onImplementationReviewTurnEnd(attempt, payload),
        )
      }
      if (attempt.kind === 'review') return await this.#completeReview(attempt, finalText)
      return { outcome: 'ignored', reason: 'unknown-attempt-kind' }
    } catch (error) {
      if (isAnalysisRevisionAttempt(attempt) || (attempt.kind === 'review' && attempt.revisionId)) {
        return this.#failRevisionAttempt({
          taskId: attempt.taskId,
          attemptId: attempt.id,
          kind: attempt.kind,
          reportId: attempt.reportId ?? null,
          revisionId: attempt.revisionId ?? null,
        }, {
          code: 'report-processing-failed',
          message: `处理回合结束事实失败：${String(error?.message ?? error)}`,
        })
      }
      return this.#attention(attempt.taskId, attempt.id, {
        code: 'report-processing-failed',
        message: `处理回合结束事实失败：${String(error?.message ?? error)}`,
        attemptStatus: 'failed',
      })
    }
  }

  // ---------------------------------------------------------------- 内部

  async #completeAnalysis(attempt, finalText, identity = {}) {
    // 执行会话在输出中回执已处理的补充消息：只有存在 seen 证据才推进到 processed。
    // 补充完成回合的 ack 已在认领 mutate 内推进（identity.skipAcknowledgements），这里不重复写。
    const acknowledgement = identity?.skipAcknowledgements === true
      ? { advanced: [], ignored: [] }
      : await this.followup.recordAcknowledgements(attempt, finalText)
    const parsed = parseAnalysisReport(finalText)
    if (!parsed.ok) {
      if (parsed.code === 'report-unstructured') {
        // 执行会话提问：经中枢呈现，保持尝试运行等待用户回复。
        // 提问事件身份 = 当前 attempt + 宿主 requestId；同一回合事实重放不重复挂起。
        const question = await this.followup.recordQuestionFromText(attempt, finalText, {
          requestId: identity?.requestId ?? null,
        })
        if (question) {
          if (question.duplicate === true) {
            // 同一提问事件重放：问题记录已存在，不重复挂起、不重复发决策通知、不改任务状态。
            // 返回幂等的“已记录”结果（而非 ignored）：恢复对账会把 ignored 视为回合未被消费，
            // 进而把 attempt 标 failed 并升级 needs_attention，破坏“等待用户回答”的语义。
            const state = await this.store.read()
            return {
              outcome: 'question_recorded',
              duplicate: true,
              question: questionView(state.questions?.[question.questionId]),
              task: this.#taskView(state, question.taskId),
            }
          }
          // 执行会话提问 = 需要用户决策的关键事件。
          const at = this.clock.now()
          await this.store.mutate((state) => {
            const task = state.tasks[question.taskId]
            this.#notify(state, {
              taskId: question.taskId,
              attemptId: attempt.id,
              type: 'decision',
              kind: 'question-asked',
              title: task?.title ?? null,
              detail: state.questions?.[question.questionId]?.question ?? null,
              at,
            })
          })
          const state = await this.store.read()
          return {
            outcome: 'question_recorded',
            question: questionView(state.questions[question.questionId]),
            task: this.#taskView(state, question.taskId),
          }
        }
        // 只是补充回执、没有分析结论：本回合不结束尝试，等待后续回合。
        if (acknowledgement.advanced.length > 0) {
          const at = this.clock.now()
          const historyId = typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message()
          await this.store.mutate((state) => {
            const current = state.attempts[attempt.id]
            if (current && current.status === 'processing') current.status = 'running'
            const task = state.tasks[attempt.taskId]
            if (task) task.updatedAt = at
            appendHistory(state, {
              id: historyId,
              kind: 'followup-turn-without-report',
              taskId: attempt.taskId,
              attemptId: attempt.id,
              sessionId: attempt.sessionId,
              requestId: attempt.requestId,
              at,
              summary: `回执补充消息 ${acknowledgement.advanced.length} 条`,
            })
          })
          const state = await this.store.read()
          return {
            outcome: 'followup_processed',
            messageIds: acknowledgement.advanced,
            task: this.#taskView(state, attempt.taskId),
          }
        }
      }
      if (isAnalysisRevisionAttempt(attempt)) {
        return this.#failRevisionAttempt({
          taskId: attempt.taskId,
          attemptId: attempt.id,
          kind: 'analysis',
          revisionId: attempt.revisionId ?? null,
        }, {
          code: parsed.code,
          message: parsed.message,
        })
      }
      return this.#attention(attempt.taskId, attempt.id, {
        code: parsed.code,
        message: parsed.message,
        attemptStatus: parsed.code === 'read-only-violation' ? 'read_only_violation' : 'failed',
      })
    }

    const isRevision = isAnalysisRevisionAttempt(attempt)
    const reportId = this.ids.report()
    const recordedAt = this.clock.now()
    const recorded = await this.store.mutate((state) => {
      const currentTask = state.tasks[attempt.taskId]
      const target = state.attempts[attempt.id]
      if (isRevision) {
        const revision = currentTask?.analysisRevision
        const valid = Boolean(
          currentTask
          && target
          && revision
          && revision.attemptId === attempt.id
          && revision.revisionId === attempt.revisionId
          && revision.sourceReportId === attempt.revisionOfReportId
          && currentTask.currentAttemptId === attempt.id
          && currentTask.status === 'analysis_running'
          && revision.status === 'running'
          && currentTask.plan?.reportId === attempt.revisionOfReportId
          && !isStopFenced(currentTask)
          && isAttemptEpochCurrent(currentTask, target),
        )
        if (!valid) {
          appendHistory(state, {
            id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
            kind: 'stale-analysis-revision-report',
            taskId: attempt.taskId,
            attemptId: attempt.id,
            sessionId: attempt.sessionId,
            requestId: attempt.requestId,
            at: recordedAt,
            summary: parsed.report.summary,
          })
          return false
        }
      } else if (isStopFenced(currentTask) || !isAttemptEpochCurrent(currentTask, target)) {
        // 停止请求可能落在认领与记录之间：此时代次已推进，报告只进历史。
        if (target && target.status !== 'stopped' && target.status !== 'stop_failed') {
          target.status = 'stopped'
          target.endedAt = recordedAt
          target.error = { code: 'stopped-before-report', message: '停止请求先于报告记录；报告只进历史' }
        }
        appendHistory(state, {
          id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
          kind: 'late-report-after-stop',
          taskId: attempt.taskId,
          attemptId: attempt.id,
          sessionId: attempt.sessionId,
          requestId: attempt.requestId,
          at: recordedAt,
          summary: parsed.report.summary,
        })
        return false
      }
      const current = state.attempts[attempt.id]
      current.status = 'reported'
      current.endedAt = recordedAt
      state.reports[reportId] = {
        id: reportId,
        taskId: attempt.taskId,
        attemptId: attempt.id,
        kind: 'analysis',
        summary: parsed.report.summary,
        findings: parsed.report.findings,
        evidence: parsed.report.evidence,
        createdAt: recordedAt,
        ...(isRevision ? { revisionId: attempt.revisionId, revisionOfReportId: attempt.revisionOfReportId } : {}),
      }
      const task = state.tasks[attempt.taskId]
      task.reportIds.push(reportId)
      if (isRevision) {
        // 旧 plan 只追加快照，不修改旧对象；当前 plan 再指向新版本。
        task.planHistory ??= []
        if (task.plan) task.planHistory.push(structuredClone(task.plan))
        task.analysisRevision.status = 'report_recorded'
        task.analysisRevision.updatedAt = recordedAt
        const revisionEntry = (task.analysisRevisions ?? []).find((item) => item.revisionId === attempt.revisionId)
        if (revisionEntry) {
          revisionEntry.status = 'report_recorded'
          revisionEntry.updatedAt = recordedAt
        }
      }
      // 分析报告即「方案」：登记新版本；旧版本上的批准随之失效。
      recordPlan(task, state.reports[reportId], recordedAt)
      task.status = 'review_pending'
      task.updatedAt = recordedAt
      this.#notify(state, {
        taskId: attempt.taskId,
        attemptId: attempt.id,
        type: 'delivery',
        kind: 'report-recorded',
        title: task.title,
        detail: parsed.report.summary,
        at: recordedAt,
      })
      return true
    })
    if (!recorded) return { outcome: 'ignored', reason: isRevision ? 'stale-revision-report' : 'stopped' }

    const reviewRequest = {
      taskId: attempt.taskId,
      analysisAttemptId: attempt.id,
      reportId,
      revisionId: isRevision ? attempt.revisionId : null,
    }
    if (this.reviewScheduler) {
      const stateAfter = await this.store.read()
      if (isStopFenced(stateAfter.tasks[attempt.taskId])) {
        await this.#recordHistory({
          kind: 'late-report-after-stop',
          taskId: attempt.taskId,
          attemptId: attempt.id,
          summary: '停止后不派发独立审查',
        })
        return { outcome: 'ignored', reason: 'stopped' }
      }
      return this.reviewScheduler(reviewRequest)
    }
    return this.#dispatchReview(reviewRequest)
  }

  async #dispatchReview({ taskId, analysisAttemptId, reportId = null, revisionId = null }) {
    const stateBefore = await this.store.read()
    const task = stateBefore.tasks[taskId]
    if (!task) return { outcome: 'ignored', reason: 'unknown-task' }
    // 停止栅栏与停止代次：停止后不派发审查，迟到报告只进历史。
    if (isStopFenced(task) || !isAttemptEpochCurrent(task, stateBefore.attempts[analysisAttemptId])) {
      await this.#recordHistory({
        kind: 'late-report-after-stop',
        taskId,
        attemptId: analysisAttemptId,
        summary: '停止后不派发独立审查',
      })
      return { outcome: 'ignored', reason: 'stopped' }
    }
    if (!nonEmptyString(reportId)) {
      await this.#recordHistory({
        kind: 'review-dispatch-rejected',
        taskId,
        attemptId: analysisAttemptId,
        summary: '审查派发缺少显式 reportId；不按最新报告猜测',
      })
      return { outcome: 'ignored', reason: 'report-id-missing' }
    }
    const report = stateBefore.reports?.[reportId] ?? null
    if (!report || report.taskId !== taskId || report.attemptId !== analysisAttemptId) {
      await this.#recordHistory({
        kind: 'review-dispatch-rejected',
        taskId,
        attemptId: analysisAttemptId,
        summary: '显式 reportId 与任务/分析 attempt 不匹配；不派发审查',
      })
      return { outcome: 'ignored', reason: 'report-binding-mismatch' }
    }
    if (report.revisionId && report.revisionId !== revisionId) {
      await this.#recordHistory({
        kind: 'review-dispatch-rejected',
        taskId,
        attemptId: analysisAttemptId,
        summary: '修订报告 identity 与审查请求不一致；不派发审查',
      })
      return { outcome: 'ignored', reason: 'revision-mismatch' }
    }
    if (task.currentAttemptId !== analysisAttemptId || task.plan?.reportId !== reportId) {
      await this.#recordHistory({
        kind: 'review-dispatch-rejected',
        taskId,
        attemptId: analysisAttemptId,
        summary: '报告已不是当前方案/当前 attempt；不派发审查',
      })
      return { outcome: 'ignored', reason: 'stale-report' }
    }
    if (revisionId) {
      const revision = task.analysisRevision
      if (!revision || revision.revisionId !== revisionId || revision.sourceReportId !== report.revisionOfReportId) {
        await this.#recordHistory({
          kind: 'review-dispatch-rejected',
          taskId,
          attemptId: analysisAttemptId,
          summary: '修订事实不匹配；不派发审查',
        })
        return { outcome: 'ignored', reason: 'revision-mismatch' }
      }
    }
    const alreadyDispatched = Object.values(stateBefore.attempts ?? {}).some((item) => (
      item
      && item.kind === 'review'
      && item.reportId === reportId
      && item.taskId === taskId
    ))
    if (alreadyDispatched) {
      await this.#recordHistory({
        kind: 'review-dispatch-rejected',
        taskId,
        attemptId: analysisAttemptId,
        summary: '同一报告已有审查 attempt；不重复派发',
      })
      return { outcome: 'ignored', reason: 'review-already-dispatched' }
    }
    // task-62：默认审查包附与本报告关联的已答问题证据（有界白名单投影，只读持久化摘要视图）。
    const qaEvidence = buildReviewQaEvidence({
      followups: collectTaskFollowups(stateBefore, task),
      taskId,
      analysisAttemptId,
      reportCreatedAt: report.createdAt ?? null,
    })
    const startedAt = this.clock.now()
    const dispatchEpoch = currentStopEpoch(task)
    const reviewAttemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    // 首次分析审查保持旧键兼容；修订报告复审使用显式 reportId 键，避免 review:1 冲突。
    const requestId = revisionId ? `${taskId}:review:${reportId}` : `${taskId}:review:1`

    const createdAttempt = await this.store.mutate((state) => {
      const current = state.tasks[taskId]
      const currentReport = state.reports?.[reportId]
      const revision = current?.analysisRevision
      const already = Object.values(state.attempts ?? {}).some((item) => (
        item && item.kind === 'review' && item.taskId === taskId && item.reportId === reportId
      ))
      const valid = Boolean(
        current
        && currentReport
        && currentReport.taskId === taskId
        && currentReport.attemptId === analysisAttemptId
        && current.currentAttemptId === analysisAttemptId
        && current.status === 'review_pending'
        && current.plan?.reportId === reportId
        && !already
        && !isStopFenced(current)
        && currentStopEpoch(current) === dispatchEpoch
        && (!revisionId || (revision
          && revision.revisionId === revisionId
          && revision.sourceReportId === currentReport.revisionOfReportId
          && revision.status === 'report_recorded')),
      )
      if (!valid) return false
      current.status = 'review_running'
      current.currentAttemptId = reviewAttemptId
      current.attemptIds.push(reviewAttemptId)
      current.updatedAt = startedAt
      if (revisionId) {
        revision.status = 'review_running'
        revision.updatedAt = startedAt
        const entry = (current.analysisRevisions ?? []).find((item) => item.revisionId === revisionId)
        if (entry) {
          entry.status = 'review_running'
          entry.updatedAt = startedAt
        }
      }
      state.attempts[reviewAttemptId] = {
        id: reviewAttemptId,
        taskId,
        kind: 'review',
        parentAttemptId: analysisAttemptId,
        reportId,
        revisionId: revisionId ?? null,
        status: 'dispatching',
        requestedSessionId,
        sessionId: null,
        workspaceId: null,
        sandboxMode: READ_ONLY_SANDBOX,
        readOnlyEnforced: null,
        requestId,
        stopEpoch: dispatchEpoch,
        cwd: current.workspace?.path ?? null,
        startedAt,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
      return true
    })
    if (!createdAttempt) {
      await this.#recordHistory({
        kind: 'review-dispatch-rejected',
        taskId,
        attemptId: analysisAttemptId,
        reportId,
        summary: '审查派发前来源/归属/停止/重复状态已变化；不派发审查',
      })
      return { outcome: 'ignored', reason: 'review-dispatch-rejected' }
    }

    let created
    try {
      created = await this.gateway.createSession({
        cwd: task.workspace?.path,
        sessionId: requestedSessionId,
        title: reviewTitle(task.title),
        sandboxMode: READ_ONLY_SANDBOX,
      })
    } catch (error) {
      if (revisionId) {
        return this.#failRevisionAttempt({
          taskId,
          attemptId: reviewAttemptId,
          kind: 'review',
          reportId,
          revisionId,
        }, {
          code: 'review-session-create-failed',
          message: `创建独立审查会话失败：${String(error?.message ?? error)}`,
        })
      }
      return this.#attention(taskId, reviewAttemptId, {
        code: 'review-session-create-failed',
        message: `创建独立审查会话失败：${String(error?.message ?? error)}`,
      })
    }
    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      if (revisionId) {
        return this.#failRevisionAttempt({
          taskId,
          attemptId: reviewAttemptId,
          kind: 'review',
          reportId,
          revisionId,
        }, {
          code: 'session-id-missing',
          message: '宿主未返回审查会话身份；不假定请求值已生效',
        })
      }
      return this.#attention(taskId, reviewAttemptId, {
        code: 'session-id-missing',
        message: '宿主未返回审查会话身份；不假定请求值已生效',
      })
    }
    if (created.readOnlyEnforced !== true) {
      await this.store.mutate((state) => {
        const reviewAttempt = state.attempts[reviewAttemptId]
        reviewAttempt.sessionId = actualSessionId
        reviewAttempt.workspaceId = created.workspaceId ?? null
        reviewAttempt.readOnlyEnforced = false
        reviewAttempt.error = { code: 'read-only-not-enforced', message: '宿主未确认审查会话 read-only 生效' }
      })
      if (revisionId) {
        return this.#failRevisionAttempt({
          taskId,
          attemptId: reviewAttemptId,
          kind: 'review',
          reportId,
          revisionId,
        }, {
          code: 'read-only-not-enforced',
          message: '宿主未确认独立审查会话的 read-only 沙箱生效；未投递审查请求',
        })
      }
      return this.#attention(taskId, reviewAttemptId, {
        code: 'read-only-not-enforced',
        message: '宿主未确认独立审查会话的 read-only 沙箱生效；未投递审查请求',
      })
    }
    await this.store.mutate((state) => {
      const reviewAttempt = state.attempts[reviewAttemptId]
      reviewAttempt.sessionId = actualSessionId
      reviewAttempt.workspaceId = created.workspaceId ?? null
      reviewAttempt.readOnlyEnforced = true
    })

    // 停止可能落在会话创建期间：投递前再核对栅栏与代次。
    const beforePrompt = await this.store.read()
    if (
      isStopFenced(beforePrompt.tasks[taskId]) ||
      currentStopEpoch(beforePrompt.tasks[taskId]) !== dispatchEpoch
    ) {
      return this.#abortDispatchAfterStop({
        taskId,
        attemptId: reviewAttemptId,
        sessionId: actualSessionId,
        requestId,
      })
    }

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
            text: buildReviewPrompt({
              taskId,
              planVersion: nonEmptyString(task.plan?.version) ? task.plan.version : null,
              reportId: report?.id ?? null,
              analysisAttemptId,
              analysisSessionId: nonEmptyString(stateBefore.attempts?.[analysisAttemptId]?.sessionId)
                ? stateBefore.attempts[analysisAttemptId].sessionId
                : null,
              requestedAnalysisSessionId: stateBefore.attempts?.[analysisAttemptId]?.requestedSessionId ?? null,
              reviewAttemptId,
              reviewSessionId: actualSessionId,
              requestedReviewSessionId: requestedSessionId,
              requestId,
              description: task.description,
              workspace: task.workspace?.path,
              report,
              plan: task.plan ?? null,
              qaEvidence,
              revision: revisionId
                ? { revisionId, sourceReportId: report.revisionOfReportId ?? null }
                : null,
            }),
          },
        ],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      if (revisionId) {
        return this.#failRevisionAttempt({
          taskId,
          attemptId: reviewAttemptId,
          kind: 'review',
          reportId,
          revisionId,
        }, {
          code: 'prompt-not-accepted',
          message: `宿主未接纳审查请求：${String(promptError?.message ?? 'accepted=false')}`,
        })
      }
      return this.#attention(taskId, reviewAttemptId, {
        code: 'prompt-not-accepted',
        message: `宿主未接纳审查请求：${String(promptError?.message ?? 'accepted=false')}`,
      })
    }

    const dispatchedAt = this.clock.now()
    const messageId = this.ids.message()
    const committed = await this.store.mutate((state) => {
      const current = state.tasks[taskId]
      const reviewAttempt = state.attempts[reviewAttemptId]
      const valid = Boolean(
        current
        && reviewAttempt
        && current.currentAttemptId === reviewAttemptId
        && reviewAttempt.reportId === reportId
        && (reviewAttempt.revisionId ?? null) === (revisionId ?? null)
        && current.plan?.reportId === reportId
        && current.status === 'review_running'
        && !isStopFenced(current)
        && currentStopEpoch(current) === dispatchEpoch,
      )
      if (!valid) return false
      reviewAttempt.status = 'running'
      reviewAttempt.dispatchedAt = dispatchedAt
      state.messages[messageId] = {
        id: messageId,
        taskId,
        attemptId: reviewAttemptId,
        direction: 'outbound',
        kind: 'review-prompt',
        status: 'accepted',
        requestId,
        sessionId: actualSessionId,
        createdAt: dispatchedAt,
      }
      current.status = 'review_running'
      current.updatedAt = dispatchedAt
      return true
    })
    if (!committed) {
      await this.#recordHistory({
        kind: 'stale-analysis-review-dispatch',
        taskId,
        attemptId: reviewAttemptId,
        reportId,
        summary: '宿主接纳后最终提交发现当前 attempt/报告/停止已变化；不写 review_running',
      })
      return { outcome: 'ignored', reason: 'stale-review-dispatch' }
    }
    const state = await this.store.read()
    return { outcome: 'review_dispatched', task: this.#taskView(state, taskId) }
  }

  async #completeReview(attempt, finalText) {
    const parsed = parseReviewVerdict(finalText)
    if (!parsed.ok) {
      if (attempt.revisionId) {
        return this.#failRevisionAttempt({
          taskId: attempt.taskId,
          attemptId: attempt.id,
          kind: 'review',
          reportId: attempt.reportId ?? null,
          revisionId: attempt.revisionId,
        }, {
          code: parsed.code,
          message: parsed.message,
        })
      }
      return this.#attention(attempt.taskId, attempt.id, {
        code: parsed.code,
        message: parsed.message,
      })
    }
    const reviewId = this.ids.review()
    const reviewedAt = this.clock.now()
    const recorded = await this.store.mutate((state) => {
      const reviewAttempt = state.attempts[attempt.id]
      const task = state.tasks?.[attempt.taskId]
      const stale = (reason) => {
        appendHistory(state, {
          id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
          kind: 'stale-analysis-review',
          taskId: attempt.taskId,
          attemptId: attempt.id,
          reportId: reviewAttempt?.reportId ?? null,
          at: reviewedAt,
          summary: `旧审查回包未落盘：${reason}`,
        })
        return false
      }
      if (!reviewAttempt || !task) return stale('attempt-or-task-missing')
      if (reviewAttempt.kind !== 'review') return stale('not-review-attempt')
      if (task.currentAttemptId !== attempt.id) return stale('current-attempt-mismatch')
      if (isStopFenced(task) || !isAttemptEpochCurrent(task, reviewAttempt)) return stale('stopped-or-epoch-changed')
      const boundReportId = reviewAttempt.reportId ?? null
      if (boundReportId) {
        if (task.plan?.reportId !== boundReportId) return stale('report-not-current')
        const duplicate = (task.reviewIds ?? []).some((id) => state.reviews?.[id]?.reportId === boundReportId)
        if (duplicate) return stale('review-already-recorded')
      } else if (task.analysisRevision) {
        // 旧 attempt 没有 reportId：绝不能在新修订任务上猜最新报告；仅允许无修订的首次审查兼容路径。
        return stale('legacy-attempt-without-report-id')
      }
      if (task.status !== 'review_running') return stale('task-not-review-running')
      reviewAttempt.status = parsed.verdict.verdict
      reviewAttempt.endedAt = reviewedAt
      state.reviews[reviewId] = {
        id: reviewId,
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId,
        phase: 'analysis',
        parentAttemptId: attempt.parentAttemptId ?? null,
        reportId: boundReportId,
        revisionId: reviewAttempt.revisionId ?? null,
        verdict: parsed.verdict.verdict,
        summary: parsed.verdict.summary,
        blocking: parsed.verdict.blocking,
        reviewedAt,
      }
      task.reviewIds.push(reviewId)
      task.reviewVerdict = parsed.verdict.verdict
      task.status = parsed.verdict.verdict === 'passed' ? 'reviewed' : 'review_blocked'
      task.updatedAt = reviewedAt
      if (task.analysisRevision && reviewAttempt.revisionId && task.analysisRevision.revisionId === reviewAttempt.revisionId) {
        task.analysisRevision.status = task.status === 'reviewed' ? 'reviewed' : 'review_blocked'
        task.analysisRevision.updatedAt = reviewedAt
        const entry = (task.analysisRevisions ?? []).find((item) => item.revisionId === reviewAttempt.revisionId)
        if (entry) {
          entry.status = task.analysisRevision.status
          entry.updatedAt = reviewedAt
        }
      }
      // 审查通过 = 交付就绪（可验收/可批准）；阻断 = 需要用户决定返工或放弃。
      this.#notify(state, {
        taskId: attempt.taskId,
        attemptId: attempt.id,
        type: parsed.verdict.verdict === 'passed' ? 'delivery' : 'decision',
        kind: parsed.verdict.verdict === 'passed' ? 'review-passed' : 'review-blocked',
        title: task.title,
        detail: parsed.verdict.summary,
        at: reviewedAt,
      })
      return true
    })
    if (!recorded) return { outcome: 'ignored', reason: 'stale-review' }
    const state = await this.store.read()
    return { outcome: 'review_recorded', task: this.#taskView(state, attempt.taskId) }
  }

  async #clarify({ task, description, title, intent, reason, message, candidates = [], keepStatus = false, expectedHubBinding = undefined }) {
    const now = this.clock.now()
    const taskId = task?.id ?? this.ids.task()
    const written = await this.store.mutate((state) => {
      // 既有任务的澄清写入是命令接纳线性化点：与首写同一事务内做绑定 guard，
      // 拒绝时整体 reject（零状态修改、零通知、零 gateway 副作用）。
      assertExpectedHubBinding(state, taskId, expectedHubBinding)
      let current = state.tasks[taskId]
      if (!current) {
        current = {
          id: taskId,
          title: taskTitle(title || description),
          description,
          intent,
          readOnly: true,
          status: 'clarification_required',
          workspace: null,
          knowledge: null,
          knowledgeUsage: null,
          knowledgeEffectIds: [],
          clarification: null,
          attention: null,
          decision: null,
          currentAttemptId: null,
          attemptIds: [],
          reportIds: [],
          reviewIds: [],
          plan: null,
          approvalIds: [],
          activeApprovalId: null,
          baseline: null,
          worktree: null,
          implementation: null,
          handoffs: [],
          createdAt: now,
          updatedAt: now,
        }
        state.tasks[taskId] = current
      }
      // 澄清写入同样要服从停止栅栏：停止后不能把任务改回待澄清。
      if (isStopFenced(current)) return false
      current.clarification = { reason, message, candidates, askedAt: now }
      if (!keepStatus) current.status = 'clarification_required'
      current.knowledge ??= null
      current.knowledgeUsage ??= null
      current.updatedAt = now
      this.#notify(state, {
        taskId,
        type: 'decision',
        kind: 'clarification-required',
        title: current.title,
        detail: message,
        at: now,
      })
      return true
    })
    const state = await this.store.read()
    if (!written) {
      const blocked = state.tasks[taskId] ?? null
      if (!blocked) throw new NotFoundError('task-not-found', `未知任务：${taskId}`)
      assertDispatchAllowed(blocked, { action: 'analysis' })
    }
    return { outcome: 'clarification_required', task: this.#taskView(state, taskId) }
  }

  async #dispatch({ task, description, title, intent, target, topic = null, expectedHubBinding = undefined }) {
    const startedAt = this.clock.now()
    const taskId = task?.id ?? this.ids.task()
    const attemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    const requestId = `${taskId}:analysis:1`
    const workspace = { path: target.canonical, requestedPath: target.requested, isGit: target.isGit }
    // 知识背景包（票 21）：政策/索引不可读时降级为“无知识依据”，任务照常派发。
    const knowledge = await buildKnowledgeContext({
      source: this.knowledge.source,
      workspace: target.canonical,
      topic: nonEmptyString(topic) ? topic.trim() : this.knowledge.topic,
      limits: this.knowledge.limits,
      clock: this.clock,
    })
    const prompt = buildAnalysisPrompt({
      description,
      workspace: target.canonical,
      knowledge,
      taskId,
      attemptId,
      requestId,
      requestedSessionId,
    })

    const dispatchEpoch = await this.store.mutate((state) => {
      // 既有任务的派发是命令接纳线性化点：guard 与“任务/attempt 首写”在同一事务内，
      // 拒绝时不建 attempt、不调用 gateway（零网关副作用），也不推进任务状态。
      assertExpectedHubBinding(state, taskId, expectedHubBinding)
      let current = state.tasks[taskId]
      if (!current) {
        current = {
          id: taskId,
          title: taskTitle(title || description),
          description,
          intent,
          readOnly: true,
          status: 'dispatching',
          workspace,
          knowledge: null,
          knowledgeUsage: null,
          knowledgeEffectIds: [],
          clarification: null,
          attention: null,
          decision: null,
          currentAttemptId: null,
          attemptIds: [],
          reportIds: [],
          reviewIds: [],
          plan: null,
          approvalIds: [],
          activeApprovalId: null,
          baseline: null,
          worktree: null,
          implementation: null,
          handoffs: [],
          createdAt: startedAt,
          updatedAt: startedAt,
        }
        state.tasks[taskId] = current
      }
      // 停止栅栏可能在 submit 校验之后才落地：以写事务内的状态为准。
      if (isStopFenced(current)) return null
      const epoch = currentStopEpoch(current)
      current.workspace = workspace
      current.knowledge = knowledge
      current.clarification = null
      current.attention = null
      current.status = 'dispatching'
      current.currentAttemptId = attemptId
      current.attemptIds.push(attemptId)
      current.updatedAt = startedAt
      state.attempts[attemptId] = {
        id: attemptId,
        taskId,
        kind: ANALYSIS,
        status: 'dispatching',
        requestedSessionId,
        sessionId: null,
        workspaceId: null,
        sandboxMode: READ_ONLY_SANDBOX,
        readOnlyEnforced: null,
        requestId,
        stopEpoch: epoch,
        cwd: target.canonical,
        startedAt,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
      return epoch
    })
    if (dispatchEpoch === null) {
      await this.#recordHistory({
        kind: 'dispatch-aborted-by-stop',
        taskId,
        attemptId,
        at: this.clock.now(),
        summary: '停止栅栏生效；未创建分析尝试',
      })
      return { outcome: 'ignored', reason: 'stopped' }
    }

    let created
    try {
      created = await this.gateway.createSession({
        cwd: target.canonical,
        sessionId: requestedSessionId,
        title: taskTitle(title || description),
        sandboxMode: READ_ONLY_SANDBOX,
      })
    } catch (error) {
      return this.#attention(taskId, attemptId, {
        code: 'session-create-failed',
        message: `创建执行会话失败：${String(error?.message ?? error)}`,
      })
    }

    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      return this.#attention(taskId, attemptId, {
        code: 'session-id-missing',
        message: '宿主未返回会话身份；不假定请求值已生效',
      })
    }
    if (created.readOnlyEnforced !== true) {
      // 无法确认只读边界时 fail closed：记录宿主返回身份，但不投递任何请求。
      await this.store.mutate((state) => {
        const attempt = state.attempts[attemptId]
        attempt.sessionId = actualSessionId
        attempt.workspaceId = created.workspaceId ?? null
        attempt.readOnlyEnforced = false
        attempt.error = { code: 'read-only-not-enforced', message: '宿主未确认 read-only 沙箱生效' }
      })
      return this.#attention(taskId, attemptId, {
        code: 'read-only-not-enforced',
        message: '宿主未确认 read-only 沙箱生效；未投递分析请求',
        attemptStatus: 'failed',
      })
    }

    // 先持久化宿主实际返回的会话 ID，再投递：后续一切投递都以该身份为准。
    await this.store.mutate((state) => {
      const attempt = state.attempts[attemptId]
      attempt.sessionId = actualSessionId
      attempt.workspaceId = created.workspaceId ?? null
      attempt.readOnlyEnforced = true
    })

    // 停止可能落在会话创建期间：投递前再核对栅栏与代次。
    const beforePrompt = await this.store.read()
    if (
      isStopFenced(beforePrompt.tasks[taskId]) ||
      currentStopEpoch(beforePrompt.tasks[taskId]) !== dispatchEpoch
    ) {
      return this.#abortDispatchAfterStop({ taskId, attemptId, sessionId: actualSessionId, requestId })
    }

    let accepted = false
    let promptError = null
    try {
      const value = await this.gateway.prompt({
        sessionId: actualSessionId,
        requestId,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      return this.#attention(taskId, attemptId, {
        code: 'prompt-not-accepted',
        message: `宿主未接纳分析请求：${String(promptError?.message ?? 'accepted=false')}`,
      })
    }

    const completedAt = this.clock.now()
    const messageId = this.ids.message()
    // 票 24：只有提示词被宿主接纳后，知识才算「被使用」；失败尝试不记录使用事实。
    const knowledgeUsage = buildKnowledgeUsage({
      pack: knowledge,
      taskId,
      attemptId,
      recordedAt: completedAt,
    })
    const committed = await this.store.mutate((state) => {
      const current = state.tasks[taskId]
      if (isStopFenced(current) || currentStopEpoch(current) !== dispatchEpoch) return false
      const attempt = state.attempts[attemptId]
      attempt.status = 'running'
      attempt.dispatchedAt = completedAt
      current.knowledgeUsage = knowledgeUsage
      state.messages[messageId] = {
        id: messageId,
        taskId,
        attemptId,
        direction: 'outbound',
        kind: 'analysis-prompt',
        status: 'accepted',
        requestId,
        sessionId: actualSessionId,
        createdAt: completedAt,
      }
      current.status = 'analysis_running'
      current.updatedAt = completedAt
      return true
    })
    if (!committed) {
      return this.#abortDispatchAfterStop({ taskId, attemptId, sessionId: actualSessionId, requestId })
    }

    const state = await this.store.read()
    return { outcome: 'dispatched', task: this.#taskView(state, taskId) }
  }

  /**
   * 派发落在停止之后时的收口：取消刚创建/刚接纳的会话，把尝试标为已停止，
   * 记录历史；任务状态由停止流程拥有，这里不覆盖停止状态。
   */
  async #abortDispatchAfterStop({ taskId, attemptId, sessionId, requestId }) {
    if (typeof this.gateway.cancelSession === 'function' && nonEmptyString(sessionId)) {
      try {
        await this.gateway.cancelSession({ sessionId })
      } catch {
        // 取消失败如实由停止流程的核实结果反映；这里只做尽力收口。
      }
    }
    const at = this.clock.now()
    await this.store.mutate((state) => {
      const attempt = state.attempts[attemptId]
      if (attempt && attempt.status !== 'stopped' && attempt.status !== 'stop_failed') {
        attempt.status = 'stopped'
        attempt.endedAt = at
        attempt.error = { code: 'dispatch-aborted-by-stop', message: '停止请求先于投递完成；未继续执行' }
      }
      appendHistory(state, {
        id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
        kind: 'dispatch-aborted-by-stop',
        taskId,
        attemptId,
        sessionId,
        requestId,
        at,
        summary: '停止后未继续派发',
      })
    })
    return { outcome: 'ignored', reason: 'stopped' }
  }

  async #attention(taskId, attemptId, { code, message, attemptStatus = 'failed' }) {
    const at = this.clock.now()
    let fenced = false
    await this.store.mutate((state) => {
      const attempt = state.attempts[attemptId]
      const current = state.tasks[taskId]
      fenced = isStopFenced(current)
      if (attempt) {
        attempt.status = fenced ? 'stopped' : attemptStatus
        attempt.endedAt = at
        attempt.error = { code, message }
      }
      if (fenced) {
        // 停止栅栏生效后不再改任务状态、不发失败通知：停止流程拥有任务状态。
        appendHistory(state, {
          id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
          kind: 'attention-ignored-after-stop',
          taskId,
          attemptId,
          at,
          summary: `${code}: ${message}`,
        })
        return
      }
      current.status = 'needs_attention'
      current.attention = { code, message, askedAt: at }
      if (current.implementationReview) current.implementationReview.status = 'needs_attention'
      current.updatedAt = at
      this.#notify(state, {
        taskId,
        attemptId,
        type: 'failure',
        kind: code,
        title: current.title,
        detail: message,
        at,
      })
    })
    const state = await this.store.read()
    return { outcome: 'attention_required', task: this.#taskView(state, taskId) }
  }

  /** 修订派发失败：只对当前修订 attempt 持久化失败；旧失败只进历史，不覆盖新任务状态。 */
  async #failAnalysisRevision(taskId, revisionId, attemptId, { code, message, preserveTask = false }) {
    const at = this.clock.now()
    let outcome = 'ignored'
    await this.store.mutate((state) => {
      const task = state.tasks?.[taskId]
      const attempt = state.attempts?.[attemptId]
      const revision = task?.analysisRevision
      const current = Boolean(
        task
        && attempt
        && revision
        && revision.attemptId === attemptId
        && revision.revisionId === revisionId
        && task.currentAttemptId === attemptId,
      )
      if (!current || isStopFenced(task) || !isAttemptEpochCurrent(task, attempt)) {
        appendHistory(state, {
          id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
          kind: 'stale-analysis-revision-failure',
          taskId,
          attemptId,
          at,
          summary: `${code}: ${message}（旧失败，不改当前任务状态）`,
        })
        return false
      }
      attempt.status = 'failed'
      attempt.endedAt = at
      attempt.error = { code, message }
      revision.status = 'dispatch_failed'
      revision.error = { code, message }
      revision.updatedAt = at
      const entry = (task.analysisRevisions ?? []).find((item) => item.revisionId === revisionId)
      if (entry) {
        entry.status = 'dispatch_failed'
        entry.error = { code, message }
        entry.updatedAt = at
      }
      if (preserveTask) {
        appendHistory(state, {
          id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
          kind: 'analysis-revision-dispatch-failed-without-owner-change',
          taskId,
          attemptId,
          at,
          summary: `${code}: ${message}（归属已变化，保留任务现状，不写 needs_attention）`,
        })
        return true
      }
      task.status = 'needs_attention'
      task.attention = { code, message, askedAt: at }
      task.updatedAt = at
      this.#notify(state, {
        taskId,
        attemptId,
        type: 'failure',
        kind: code,
        title: task.title,
        detail: message,
        at,
      })
      outcome = 'attention_required'
      return true
    })
    const state = await this.store.read()
    return { ok: false, code, message, outcome, task: this.#taskView(state, taskId) }
  }

  /** 同一当前性规则（供 claim 前与 claim mutate 使用）：分析/复审都必须仍当前。 */
  #isRevisionAttemptCurrentInState(state, attempt) {
    const task = state?.tasks?.[attempt?.taskId]
    const revision = task?.analysisRevision
    if (!task || !attempt || !revision) return false
    if (task.currentAttemptId !== attempt.id) return false
    if (isStopFenced(task) || !isAttemptEpochCurrent(task, attempt)) return false
    if (!['dispatching', 'running', 'processing'].includes(attempt.status)) return false
    if (attempt.kind === 'review') {
      return nonEmptyString(attempt.revisionId)
        && revision.revisionId === attempt.revisionId
        && nonEmptyString(attempt.reportId)
        && task.plan?.reportId === attempt.reportId
        && ['report_recorded', 'review_running'].includes(revision.status)
        && ['review_pending', 'review_running'].includes(task.status)
    }
    return isAnalysisRevisionAttempt(attempt)
      && revision.attemptId === attempt.id
      && revision.revisionId === attempt.revisionId
      && attempt.revisionOfReportId === revision.sourceReportId
      && task.plan?.reportId === revision.sourceReportId
      && ['dispatching', 'running'].includes(revision.status)
      && ['dispatching', 'analysis_running'].includes(task.status)
  }

  /**
   * 修订分析/复审的统一失败落盘：只有当前 attempt + 当前 revision/报告 + 未停止时才写失败；
   * 旧回包只进 history，绝不把已被取代的任务写成 needs_attention。
   */
  async #failRevisionAttempt({ taskId, attemptId, kind, reportId = null, revisionId = null }, { code, message }) {
    const at = this.clock.now()
    let applied = false
    await this.store.mutate((state) => {
      const task = state.tasks?.[taskId]
      const attempt = state.attempts?.[attemptId]
      const revision = task?.analysisRevision
      const current = Boolean(
        this.#isRevisionAttemptCurrentInState(state, attempt)
        && attempt
        && revision
        && (kind === 'review'
          ? (revision.revisionId === revisionId
            && attempt.reportId === reportId
            && task.plan?.reportId === reportId)
          : (revision.attemptId === attemptId
            && attempt.revisionOfReportId === revision.sourceReportId)),
      )
      if (!current) {
        appendHistory(state, {
          id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
          kind: 'stale-analysis-revision-failure',
          taskId,
          attemptId,
          at,
          summary: `${code}: ${message}（旧修订回包，不改当前任务状态）`,
        })
        return false
      }
      attempt.status = 'failed'
      attempt.endedAt = at
      attempt.error = { code, message }
      revision.status = kind === 'review' ? 'review_failed' : 'report_failed'
      revision.error = { code, message }
      revision.updatedAt = at
      const entry = (task.analysisRevisions ?? []).find((item) => item.revisionId === revision.revisionId)
      if (entry) {
        entry.status = revision.status
        entry.error = { code, message }
        entry.updatedAt = at
      }
      task.status = 'needs_attention'
      task.attention = { code, message, askedAt: at }
      task.updatedAt = at
      this.#notify(state, {
        taskId,
        attemptId,
        type: 'failure',
        kind: code,
        title: task.title,
        detail: message,
        at,
      })
      applied = true
      return true
    })
    const state = await this.store.read()
    return {
      ok: false,
      code,
      message,
      outcome: applied ? 'attention_required' : 'ignored',
      task: this.#taskView(state, taskId),
    }
  }

  /** 把关键事件写成持久化通知（合并窗口内去重）。普通进度不得调用。 */
  #notify(state, { taskId, attemptId = null, type, kind = null, title = null, detail = null, at }) {
    return recordNotification(state, {
      id: typeof this.ids.notification === 'function' ? this.ids.notification() : undefined,
      taskId,
      attemptId,
      type,
      kind,
      title,
      detail,
      at,
      mergeWindowMs: this.notificationMergeWindowMs,
    })
  }

  async #recordHistory(fields) {
    const at = this.clock.now()
    const id = typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message()
    await this.store.mutate((state) => {
      appendHistory(state, { id, at, ...fields })
    })
  }

  /** 审查/返工编排返回 taskId 时补上任务视图，保持对外返回形状一致。 */
  async #withTaskView(result) {
    if (!result || !nonEmptyString(result.taskId)) return result
    const state = await this.store.read()
    const task = this.#taskView(state, result.taskId)
    return task ? { ...result, task } : result
  }

  /** 迟到/重复报告只保留可解析的结论摘要，不落完整正文或转录。 */
  #reportSummary(attempt, finalText) {
    if (typeof finalText !== 'string' || finalText.trim() === '') return null
    try {
      if (attempt.kind === 'analysis') {
        const parsed = parseAnalysisReport(finalText)
        return parsed.ok ? parsed.report.summary : null
      }
      if (attempt.kind === 'review') {
        const parsed = parseReviewVerdict(finalText)
        return parsed.ok ? parsed.verdict.summary : null
      }
    } catch {
      return null
    }
    return null
  }

  // ---------------------------------------------------------------- 视图

  #taskView(state, taskId) {
    const task = state.tasks[taskId]
    if (!task) return null
    const attempts = (task.attemptIds ?? []).map((id) => state.attempts[id]).filter(Boolean)
    const reports = (task.reportIds ?? []).map((id) => state.reports[id]).filter(Boolean).map(reportView)
    const reviews = (task.reviewIds ?? []).map((id) => state.reviews[id]).filter(Boolean)
    const reviewViews = reviews.map(reviewView)
    const analysisAttempt = attempts.find((item) => item.kind === ANALYSIS && !item.subtaskId) ?? null
    const followups = collectTaskFollowups(state, task)
    const approval = findApproval(state, task)
    const implementationReviewFact = task.implementationReview ?? null
    const implementationRound = implementationReviewFact?.rounds?.at(-1) ?? null
    const implementationReview = implementationReviewView(implementationReviewFact)
    // 未验证项与执行自报、客观验证、审查结论分列；审查未完成时显式标注缺口。
    const unverifiedItems = [...(implementationRound?.unverified ?? [])]
    if (implementationReviewFact && ['review_pending', 'review_running'].includes(implementationReviewFact.status)) {
      unverifiedItems.push({
        code: 'review-pending',
        message: '独立审查尚未完成，当前还没有验收级结论',
        source: 'coordination',
      })
    }
    return {
      id: task.id,
      title: task.title,
      description: task.description,
      intent: task.intent,
      kind: task.kind ?? null,
      readOnly: task.readOnly,
      status: task.status,
      workspace: task.workspace,
      // 票 19：总任务覆盖集合、子任务状态与统一方案（单工作区任务为空数组/null）。
      workspaces: isCrossWorkspaceTask(task)
        ? (task.workspaces ?? []).map((item) => item.path)
        : task.workspace?.path
          ? [task.workspace.path]
          : [],
      subtasks: isCrossWorkspaceTask(task)
        ? collectTaskSubtasks(state, task).map((subtask) => subtaskView(state, subtask))
        : [],
      unifiedPlan: isCrossWorkspaceTask(task) ? unifiedPlanView(task.unifiedPlan) : null,
      // 票 20：跨工作区实施/审查/联调/集成事实（逐子任务阶段、worktree、审查结论与证据状态）。
      crossWorkspaceExecution: isCrossWorkspaceTask(task)
        ? crossWorkspaceExecutionView(state, task)
        : null,
      pendingDecisions: isCrossWorkspaceTask(task) ? crossWorkspaceDecisions(task) : [],
      knowledge: task.knowledge ?? null,
      // 票 24：派发时实际引用到的知识条目与读取链路（未使用知识时明确为 no-knowledge）。
      knowledgeUsage: knowledgeUsageView(task.knowledgeUsage),
      // 票 24：复用效果标注（用户/审查结果；无证据即 unknown，不改任务状态）。
      knowledgeEffect: collectTaskKnowledgeEffects(state, task),
      plan: task.plan ?? null,
      // task-72：修订事实独立可查询；沿用现有任务阶段，不新增 UI 状态。
      analysisRevision: task.analysisRevision
        ? {
            revisionId: task.analysisRevision.revisionId ?? null,
            sourceReportId: task.analysisRevision.sourceReportId ?? null,
            sourceReviewId: task.analysisRevision.sourceReviewId ?? null,
            sourcePlanVersion: task.analysisRevision.sourcePlanVersion ?? null,
            status: task.analysisRevision.status ?? null,
            attemptId: task.analysisRevision.attemptId ?? null,
            requestId: task.analysisRevision.requestId ?? null,
            createdAt: task.analysisRevision.createdAt ?? null,
            updatedAt: task.analysisRevision.updatedAt ?? null,
            error: task.analysisRevision.error ?? null,
          }
        : null,
      currentAttemptId: task.currentAttemptId ?? null,
      approval: approval ? approvalView(approval) : null,
      activeApprovalId: task.activeApprovalId ?? null,
      baseline: task.baseline ?? null,
      worktree: task.worktree ?? null,
      implementation: implementationView(task, attempts),
      handoffs: (task.handoffs ?? []).map(handoffView),
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      completedAt: task.completedAt ?? null,
      clarification: task.clarification ?? null,
      attempts: attempts.map(attemptView),
      analysis: analysisAttempt
        ? {
            attemptId: analysisAttempt.id,
            sessionId: analysisAttempt.sessionId,
            requestedSessionId: analysisAttempt.requestedSessionId,
            status: analysisAttempt.status,
            readOnlyEnforced: analysisAttempt.readOnlyEnforced,
            report: reports.at(-1) ?? null,
          }
        : null,
      reports,
      reviews: reviewViews,
      review: reviewViews.at(-1) ?? null,
      // 票 14：分别展示执行自报、客观验证、独立审查结论与未验证项。
      selfReport: implementationRound?.selfReport ?? null,
      objectiveVerification: implementationRound?.objectiveVerification ?? null,
      unverifiedItems,
      implementationReview,
      rework: implementationReview?.rework ?? null,
      // 票 22：独立复盘草稿、知识依据与用户确认状态（只读记录，不含转录）。
      retrospectiveId: task.retrospectiveId ?? null,
      retrospective: retrospectiveView(state.retrospectives?.[task.retrospectiveId] ?? null),
      decision: task.decision ?? null,
      // 票 15：验收与集成批准分开记录；未批准不合并、验证通过才完成。
      acceptance: acceptanceView(task.acceptance),
      integrationApproval: integrationApprovalView(state, task),
      integration: integrationView(task),
      // 票 16：环境清理事实（时间、范围、逐单元结果、保留原因与证据引用）。
      cleanup: cleanupView(task.cleanup),
      attention: task.attention ?? null,
      // 票 13：停止代次、栅栏与三态核实结果（不自动回滚；影响只报告）。
      stopEpoch: currentStopEpoch(task),
      stop: stopView(stopRecord(task)),
      // 票 10：补充消息状态、执行会话问题与迟到/重复报告历史。
      followups: followups.messages,
      questions: followups.questions,
      pendingQuestions: followups.pendingQuestions,
      // 票 17：最近一次恢复对未完成消息的判定（等待/需人工/已重投/已按证据推进）。
      deliveryRecovery: deliveryRecoveryView(followups.messages, state.recovery?.latest ?? null),
      // 票 18：最近一次执行/集成对账对本任务的判定（结论与代码；完整依据在报告里）。
      executionReconciliation: taskReconciliationView(state.reconciliation?.latest ?? null, taskId),
      history: taskHistoryView(state, taskId),
    }
  }

  #summaryView(task, state = null) {
    // 摘要视图只用任务上记录的最终结论，不复制报告正文或转录。
    const questionIds = Array.isArray(task.questionIds) ? task.questionIds : []
    const messageIds = Array.isArray(task.messageIds) ? task.messageIds : []
    return {
      id: task.id,
      title: task.title,
      status: task.status,
      intent: task.intent,
      kind: task.kind ?? null,
      workspacePath: task.workspace?.path ?? null,
      isGit: task.workspace?.isGit ?? null,
      // 票 19：总任务在侧栏给出覆盖工作区数量与子任务状态计数，不复制子任务转录。
      workspaceCount: isCrossWorkspaceTask(task)
        ? (task.workspaces ?? []).length
        : task.workspace?.path
          ? 1
          : 0,
      subtaskCount: isCrossWorkspaceTask(task) ? (task.subtaskIds ?? []).length : 0,
      subtaskStatusCounts: isCrossWorkspaceTask(task) ? subtaskStatusCounts(state, task) : null,
      unifiedPlanStatus: task.unifiedPlan?.status ?? null,
      // 票 20：跨工作区执行/联调/集成阶段的侧栏摘要（不含内容）。
      crossWorkspaceExecutionStatus: isCrossWorkspaceTask(task)
        ? (task.crossWorkspaceExecution?.status ?? null)
        : null,
      jointVerificationStatus: isCrossWorkspaceTask(task)
        ? (task.crossWorkspaceExecution?.jointVerification?.status ?? null)
        : null,
      subtaskExecutionStatusCounts: isCrossWorkspaceTask(task)
        ? subtaskExecutionStatusCounts(state, task)
        : null,
      knowledgeStatus: task.knowledge?.status ?? null,
      knowledgeGapCodes: (task.knowledge?.gaps ?? []).map((gap) => gap.code),
      // 票 24：知识使用状态（referenced / no-knowledge），侧栏可区分“引用了知识”与“没有知识依据”。
      knowledgeUsageStatus: task.knowledgeUsage?.status ?? null,
      planVersion: task.plan?.version ?? null,
      worktreePath: task.worktree?.path ?? null,
      worktreeBranch: task.worktree?.branch ?? null,
      implementationSessionId: task.implementation?.sessionId ?? null,
      clarificationReason: task.clarification?.reason ?? null,
      attentionCode: task.attention?.code ?? null,
      stopStatus: stopRecord(task)?.status ?? null,
      stopEpoch: currentStopEpoch(task),
      reviewVerdict: task.reviewVerdict ?? null,
      reviewPhase: task.implementationReview ? 'implementation' : null,
      reviewRound: task.implementationReview?.round ?? null,
      implementationReviewStatus: task.implementationReview?.status ?? null,
      reworkRound: task.implementationReview?.rework?.round ?? null,
      // 票 22：复盘状态（侧栏提示用；草稿与确认详情走 getRetrospective/getTask）。
      retrospectiveStatus: state ? (state.retrospectives?.[task.retrospectiveId]?.status ?? null) : null,
      retrospectiveConfirmed: state
        ? ['confirmed', 'corrected'].includes(state.retrospectives?.[task.retrospectiveId]?.status)
        : false,
      acceptedAt: task.acceptance?.acceptedAt ?? null,
      integrationStatus: task.integration?.status ?? null,
      integrationTargetBranch: task.integration?.target?.branch ?? null,
      // 票 16：环境清理状态（侧栏提示用；详情走 getTask().cleanup / 恢复包 cleanups）。
      cleanupStatus: task.cleanup?.status ?? null,
      pendingQuestionCount: state
        ? questionIds.filter((id) => state.questions?.[id]?.status === 'pending').length
        : 0,
      // 票 17：恢复后仍等待或需人工的投递消息数量（侧栏提示用，不含正文）。
      deliveryAttentionCount: state
        ? messageIds.filter((id) => {
            const outcome = state.messages?.[id]?.recovery?.outcome
            return outcome === 'needs_attention' || outcome === 'waiting'
          }).length
        : 0,
      // 票 18：执行对账对本任务判定为需人工的结论数量（侧栏提示用，不含依据正文）。
      executionReconciliationAttentionCount: state
        ? taskReconciliationView(state.reconciliation?.latest ?? null, task.id).needsAttention.length
        : 0,
      updatedAt: task.updatedAt,
      createdAt: task.createdAt,
    }
  }
}

/**
 * 任务视图里的投递恢复摘要：只列消息 id、判定与缺口说明，不含正文。
 * @param {object[]} messages 任务补充消息视图（含 recovery 标注）
 * @param {object | null} latestRun 最近一次恢复报告
 */
function deliveryRecoveryView(messages, latestRun) {
  const needsAttention = messages
    .filter((message) => message.recovery?.outcome === 'needs_attention')
    .map((message) => ({ messageId: message.id, code: message.recovery.code, detail: message.recovery.detail }))
  const waiting = messages
    .filter((message) => message.recovery?.outcome === 'waiting')
    .map((message) => ({ messageId: message.id, code: message.recovery.code, status: message.status }))
  return {
    lastRunId: latestRun?.id ?? null,
    lastRunAt: latestRun?.finishedAt ?? null,
    needsAttention,
    waiting,
  }
}

/**
 * 子任务状态计数（侧栏摘要用）：只给状态 → 数量，不含子任务内容。
 * @param {object} state
 * @param {object} task
 */
function subtaskStatusCounts(state, task) {
  const counts = {}
  for (const subtask of collectTaskSubtasks(state, task)) {
    counts[subtask.status] = (counts[subtask.status] ?? 0) + 1
  }
  return counts
}

/** 子任务实施执行状态计数（票 20，侧栏摘要用）。 */
function subtaskExecutionStatusCounts(state, task) {
  const counts = {}
  for (const subtask of collectTaskSubtasks(state, task)) {
    const status = subtask.execution?.status ?? null
    if (status === null) continue
    counts[status] = (counts[status] ?? 0) + 1
  }
  return counts
}

/** 总任务待决策项：统一方案汇总结论 + 票 20 的实施/联调/验收/集成待决策事实。 */
function crossWorkspaceDecisions(task) {
  const decisions = Array.isArray(task?.unifiedPlan?.decisions)
    ? task.unifiedPlan.decisions.map((item) => ({ ...item }))
    : []
  const execution = task?.crossWorkspaceExecution ?? null
  if (execution) {
    const failed = (execution.failed ?? []).map((subtaskId) => {
      const subtask = execution.subtasks?.[subtaskId] ?? null
      return {
        subtaskId,
        workspace: subtask?.workspace ?? null,
        code: subtask?.error?.code ?? null,
        message: subtask?.error?.message ?? null,
      }
    })
    if (failed.length > 0 || execution.status === 'partial_failure' || execution.status === 'needs_attention') {
      decisions.push({
        kind: 'execution-partial-failure',
        code: task?.attention?.code ?? execution.jointVerification?.code ?? null,
        message: task?.attention?.message ?? execution.jointVerification?.message ?? null,
        failed,
        succeeded: [...(execution.succeeded ?? [])],
        pending: [...(execution.pending ?? [])],
      })
    }
    if (execution.jointVerification && execution.jointVerification.status !== 'passed') {
      decisions.push({
        kind: 'joint-verification-missing',
        status: execution.jointVerification.status ?? null,
        code: execution.jointVerification.code ?? null,
        message: execution.jointVerification.message ?? null,
      })
    }
  }
  if (task?.status === 'reviewed') decisions.push({ kind: 'acceptance' })
  if (task?.status === 'accepted') decisions.push({ kind: 'integration-approval' })
  return decisions
}

function attemptView(attempt) {
  return {
    id: attempt.id,
    kind: attempt.kind,
    subtaskId: attempt.subtaskId ?? null,
    phase: attempt.phase ?? null,
    reviewRound: attempt.reviewRound ?? null,
    reworkRound: attempt.reworkRound ?? null,
    forAttemptId: attempt.forAttemptId ?? null,
    parentAttemptId: attempt.parentAttemptId ?? null,
    status: attempt.status,
    sessionId: attempt.sessionId,
    requestedSessionId: attempt.requestedSessionId,
    sandboxMode: attempt.sandboxMode,
    readOnlyEnforced: attempt.readOnlyEnforced,
    sandboxEnforced: attempt.sandboxEnforced ?? null,
    requestId: attempt.requestId,
    stopEpoch: Number.isInteger(attempt.stopEpoch) ? attempt.stopEpoch : null,
    startedAt: attempt.startedAt,
    endedAt: attempt.endedAt,
    error: attempt.error ?? null,
  }
}

/** 停止记录视图：只给状态、证据与影响摘要；不复制执行转录。 */
function stopView(stop) {
  if (!stop || typeof stop !== 'object') return null
  return {
    stopEpoch: Number.isInteger(stop.stopEpoch) ? stop.stopEpoch : null,
    status: stop.status ?? null,
    fence: stop.fence === true,
    previousStatus: stop.previousStatus ?? null,
    attemptId: stop.attemptId ?? null,
    reason: stop.reason ?? null,
    requestedBy: stop.requestedBy ?? null,
    requestedAt: stop.requestedAt ?? null,
    cancel: Array.isArray(stop.cancel)
      ? stop.cancel.map((entry) => ({
          attemptId: entry.attemptId ?? null,
          sessionId: entry.sessionId ?? null,
          kind: entry.kind ?? null,
          requested: entry.requested === true,
          accepted: entry.accepted === true,
          code: entry.code ?? null,
          message: entry.message ?? null,
          at: entry.at ?? null,
        }))
      : [],
    residual: stop.residual ? structuredClone(stop.residual) : null,
    verification: stop.verification ? structuredClone(stop.verification) : null,
    effects: stop.effects ? structuredClone(stop.effects) : null,
    notifiedAt: stop.notifiedAt ?? null,
    updatedAt: stop.updatedAt ?? null,
    resumedAt: stop.resumedAt ?? null,
    resumedBy: stop.resumedBy ?? null,
    resumeNote: stop.resumeNote ?? null,
  }
}

/** 实施审查/返工轮次视图：只暴露结论、轮次与引用，不复制完整报告正文。 */
function implementationReviewView(fact) {
  if (!fact) return null
  return {
    phase: fact.phase ?? 'implementation',
    round: fact.round ?? 0,
    maxReworks: fact.maxReworks ?? 1,
    status: fact.status ?? null,
    rework: fact.rework
      ? {
          round: fact.rework.round ?? null,
          attemptId: fact.rework.attemptId ?? null,
          sessionId: fact.rework.sessionId ?? null,
          reviewId: fact.rework.reviewId ?? null,
          maxRounds: fact.rework.maxRounds ?? 1,
          issues: (fact.rework.issues ?? []).map((item) => ({ ...item })),
          createdAt: fact.rework.createdAt ?? null,
          dispatchedAt: fact.rework.dispatchedAt ?? null,
        }
      : null,
    rounds: (fact.rounds ?? []).map((round) => ({
      round: round.round,
      executionAttemptId: round.executionAttemptId ?? null,
      sessionId: round.sessionId ?? null,
      reportedAt: round.reportedAt ?? null,
      selfReportStatus: round.selfReport?.status ?? null,
      selfReportSummary: round.selfReport?.summary ?? null,
      changeCount: (round.selfReport?.changes ?? []).length,
      objectiveStatus: round.objectiveVerification?.status ?? null,
      diffFileCount: (round.objectiveVerification?.files ?? []).length,
      unverifiedCount: (round.unverified ?? []).length,
      reviewAttemptId: round.reviewAttemptId ?? null,
      reviewId: round.reviewId ?? null,
      verdict: round.verdict ?? null,
      reviewSummary: round.reviewSummary ?? null,
      blocking: (round.blocking ?? []).map((item) => ({ ...item })),
      scopeExpansion: round.scopeExpansion === true,
      reviewedAt: round.reviewedAt ?? null,
    })),
  }
}

/** 集成批准视图：绑定目标分支/提交范围、来源分支与可信用户动作；明确不含推送/部署。 */
function integrationApprovalView(state, task) {
  const approvalId = task?.activeIntegrationApprovalId ?? null
  if (!approvalId) return null
  const approval = state?.approvals?.[approvalId] ?? null
  if (!approval) {
    return { id: approvalId, status: 'missing', taskId: task?.id ?? null }
  }
  return {
    id: approval.id,
    kind: approval.kind ?? null,
    status: 'active',
    taskId: approval.taskId ?? null,
    acceptanceId: approval.acceptanceId ?? null,
    planVersion: approval.planVersion ?? null,
    workspaces: [...(approval.workspaces ?? [])],
    target: approval.target ? { ...approval.target } : null,
    source: approval.source ? { ...approval.source } : null,
    scopeSummary: approval.scopeSummary ?? null,
    limits: { ...(approval.limits ?? {}) },
    grantedBy: approval.grantedBy ? { ...approval.grantedBy } : null,
    note: approval.note ?? null,
    grantedAt: approval.grantedAt ?? null,
    expiresWhen: { ...(approval.expiresWhen ?? {}) },
  }
}

/** 集成执行视图：状态、绑定、逐次运行事实与失败证据（不含无关正文）。 */
function integrationView(task) {
  const fact = task?.integration ?? null
  if (!fact) return null
  return {
    scope: fact.scope ?? null,
    status: fact.status ?? null,
    approvalId: fact.approvalId ?? null,
    target: fact.target ? { ...fact.target } : null,
    source: fact.source ? { ...fact.source } : null,
    sources: (fact.sources ?? []).map((item) => ({ ...item })),
    // 票 20：跨工作区集成逐子任务事实（单任务集成为空数组）。
    subtasks: (fact.subtasks ?? []).map((item) => ({
      subtaskId: item.subtaskId ?? null,
      workspace: item.workspace ?? null,
      repoPath: item.repoPath ?? null,
      sourceBranch: item.sourceBranch ?? null,
      baseCommit: item.baseCommit ?? null,
      status: item.status ?? null,
      merge: item.merge ? structuredClone(item.merge) : null,
      verification: item.verification ? structuredClone(item.verification) : null,
      error: item.error ? { ...item.error } : null,
      startedAt: item.startedAt ?? null,
      endedAt: item.endedAt ?? null,
    })),
    runs: (fact.runs ?? []).map((run) => ({
      approvalId: run.approvalId ?? null,
      status: run.status ?? null,
      requestedAt: run.requestedAt ?? null,
      startedAt: run.startedAt ?? null,
      endedAt: run.endedAt ?? null,
      merge: run.merge ? structuredClone(run.merge) : null,
      verification: run.verification ? structuredClone(run.verification) : null,
      error: run.error ? { ...run.error } : null,
    })),
    merge: fact.merge ? structuredClone(fact.merge) : null,
    verification: fact.verification ? structuredClone(fact.verification) : null,
    evidence: fact.evidence ? structuredClone(fact.evidence) : null,
    createdAt: fact.createdAt ?? null,
    updatedAt: fact.updatedAt ?? null,
    completedAt: fact.completedAt ?? null,
  }
}

function reportView(report) {
  return {
    id: report.id,
    kind: report.kind,
    summary: report.summary,
    findings: report.findings ?? [],
    evidence: report.evidence ?? [],
    createdAt: report.createdAt,
  }
}

function reviewView(review) {
  return {
    id: review.id,
    phase: review.phase ?? 'analysis',
    round: review.round ?? null,
    subtaskId: review.subtaskId ?? null,
    forAttemptId: review.forAttemptId ?? null,
    attemptId: review.attemptId,
    sessionId: review.sessionId,
    verdict: review.verdict,
    summary: review.summary,
    blocking: review.blocking ?? [],
    scopeExpansion: review.scopeExpansion === true,
    unverified: review.unverified ?? [],
    reviewedAt: review.reviewedAt,
  }
}

function approvalView(approval) {
  return {
    id: approval.id,
    taskId: approval.taskId,
    subtaskIds: [...(approval.subtaskIds ?? [])],
    planVersion: approval.planVersion,
    workspaces: [...(approval.workspaces ?? [])],
    scopeSummary: approval.scopeSummary,
    grantedBy: approval.grantedBy ?? null,
    source: approval.source ?? null,
    grantedAt: approval.grantedAt,
  }
}

function implementationView(task, attempts) {
  const fact = task.implementation ?? null
  // 只有会话创建且请求被接纳后才算“进入实施”；失败尝试只留在 attempts 里。
  if (!fact) return null
  const attempt = attempts.find((item) => item.id === fact.attemptId) ?? null
  return {
    attemptId: fact.attemptId,
    sessionId: fact.sessionId ?? attempt?.sessionId ?? null,
    requestedSessionId: fact.requestedSessionId ?? attempt?.requestedSessionId ?? null,
    sandboxMode: fact.sandboxMode ?? attempt?.sandboxMode ?? null,
    sandboxEnforced: fact.sandboxEnforced ?? attempt?.sandboxEnforced ?? null,
    status: attempt?.status ?? null,
    approvalId: fact.approvalId ?? null,
    planVersion: fact.planVersion ?? null,
    handoffReason: fact.handoffReason ?? null,
    startedAt: fact.startedAt ?? attempt?.startedAt ?? null,
  }
}

function handoffView(handoff) {
  return {
    reason: handoff.reason,
    at: handoff.at,
    from: handoff.from ? { ...handoff.from } : null,
    to: handoff.to ? { ...handoff.to } : null,
    approvalId: handoff.approvalId ?? null,
    planVersion: handoff.planVersion ?? null,
  }
}

