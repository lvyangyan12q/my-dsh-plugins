/**
 * 跨工作区实施、独立审查、联调汇总、验收与串行集成（票 20）。
 *
 * 边界（执行契约 §2/§3/§7/§11）：
 * - 一次批准覆盖统一方案里已列明的工作区与子任务；`startImplementation` 为**每个已批准
 *   子任务工作区**分别确认基线、创建/复用该子任务的 worktree 与分支，并切换到
 *   `workspace-write` 受限实施会话。总任务身份、方案版本、批准范围与证据引用不变。
 * - 只对统一方案覆盖且批准列明的工作区/子任务执行；新增工作区、追加未批准子任务或扩大
 *   范围一律 403；未批准或方案不完整（`plan_incomplete`）一律 409。
 * - 各子任务在独立 worktree 并行实施；每个子任务的实施结果由独立只读审查会话给出结论
 *   （原批准范围内允许一轮自动返工后复审，仍阻断则交回用户）。
 * - 全部子任务审查通过后，协调层用注入的 `verification` 端口汇总联调证据（各子任务
 *   worktree/分支/合并候选与审查结论）后才进入用户验收；缺联调证据不得验收。
 * - 任何子任务实施/审查失败：如实展示成功与失败范围，总任务进入 `needs_attention`，
 *   不判完成、不擅自回滚其他子任务。
 * - 总任务验收只记录验收事实并绑定各子任务的实施尝试与审查轮次；集成批准是**独立**
 *   用户动作；合并按「集成目标（仓库 + 目标分支）」串行（复用票 15 的串行队列），每合并
 *   一个子任务后重新验证；部分失败保留证据、不宣称完成、不自动回滚已成功部分。
 *
 * 相关但不在本模块：任务环境清理在 cleanup-service.js（票 16）、崩溃后的执行/集成对账在
 * execution-reconciliation.js（票 18）。二者都已实现并被服务层调用；本模块不接管它们。
 * 仍**未实现**（如实标注）：失败子任务的重试/补派执行、跨仓库同批次原子回滚。查询与恢复包
 * 只列事实，不猜测缺失记录。
 */
import { nonEmptyString } from './util/strings.js'
import { join } from 'node:path'
import { appendHistory } from './history.js'
import {
  assertApprovalUsable,
  currentPlanVersion,
  findApproval,
  resolveUserActionSource,
  ACCEPTANCE_ACTION_KIND,
  BASELINE_POLICIES,
} from './approval.js'
import { buildAcceptance } from './acceptance.js'
import { BadRequestError, ConflictError, HubError, NotFoundError, ValidationError } from './errors.js'
import { pathKey } from './workspace.js'
import { worktreeBranchName } from './worktree.js'
import {
  buildReworkPrompt,
  buildSubtaskImplementationPrompt,
  buildSubtaskReviewPrompt,
} from './prompts.js'
import { parseImplementationReport, parseReviewVerdict } from './report-parser.js'
import {
  MAX_AUTOMATIC_REWORKS,
  buildUnverifiedItems,
  decideImplementationReviewOutcome,
  reviewAttention,
  reviewUnverifiedItems,
} from './review-outcome.js'
import { createSerialQueue, integrationTargetKey } from './integration-queue.js'
import {
  INTEGRATION_APPROVAL_KIND,
  INTEGRATION_LIMITS,
  normalizeMergeResult,
  normalizeVerification,
  normalizeIntegrationRequest,
} from './integration-service.js'
import {
  assertDispatchAllowed,
  currentStopEpoch,
  isAttemptEpochCurrent,
  isStopFenced,
} from './stop-epoch.js'

export const CROSS_WORKSPACE_IMPLEMENTATION_SANDBOX = 'workspace-write'
export const CROSS_WORKSPACE_REVIEW_SANDBOX = 'read-only'
export const TRUSTED_SOURCE_KIND = 'user-action'

export const EXECUTION_STATUS = Object.freeze({
  BASELINE_PENDING: 'baseline_pending',
  BASELINE_CANCELLED: 'baseline_cancelled',
  DISPATCHING: 'dispatching',
  IMPLEMENTING: 'implementing',
  REVIEWING: 'reviewing',
  VERIFYING: 'verifying',
  REVIEWED: 'reviewed',
  PARTIAL_FAILURE: 'partial_failure',
  NEEDS_ATTENTION: 'needs_attention',
  ACCEPTED: 'accepted',
  INTEGRATING: 'integrating',
  INTEGRATION_FAILED: 'integration_failed',
  COMPLETED: 'completed',
})

export const SUBTASK_EXECUTION_STATUS = Object.freeze({
  DISPATCHING: 'dispatching',
  IMPLEMENTING: 'implementing',
  REWORK_RUNNING: 'rework_running',
  REVIEW_PENDING: 'review_pending',
  REVIEW_RUNNING: 'review_running',
  REVIEWED: 'reviewed',
  FAILED: 'failed',
  NEEDS_ATTENTION: 'needs_attention',
  STOPPED: 'stopped',
})

const ACTIVE_SUBTASK_STATUSES = new Set([
  SUBTASK_EXECUTION_STATUS.DISPATCHING,
  SUBTASK_EXECUTION_STATUS.IMPLEMENTING,
  SUBTASK_EXECUTION_STATUS.REWORK_RUNNING,
  SUBTASK_EXECUTION_STATUS.REVIEW_PENDING,
  SUBTASK_EXECUTION_STATUS.REVIEW_RUNNING,
])
const REVIEWING_SUBTASK_STATUSES = new Set([
  SUBTASK_EXECUTION_STATUS.REVIEW_PENDING,
  SUBTASK_EXECUTION_STATUS.REVIEW_RUNNING,
])
const FAILED_SUBTASK_STATUSES = new Set([
  SUBTASK_EXECUTION_STATUS.FAILED,
  SUBTASK_EXECUTION_STATUS.NEEDS_ATTENTION,
])
const FINAL_MASTER_STATUSES = new Set(['accepted', 'integrating', 'integration_failed', 'completed'])

const MAX_TITLE = 60
const MAX_RESULT_SUMMARY = 1000
const MAX_MESSAGE = 1000
const MAX_DIFF_FILES = 200
const MAX_DIFF_SUMMARY = 4000
const MAX_EVIDENCE = 50

function truncate(value, max) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function workspaceName(path) {
  return (
    String(path ?? '')
      .split(/[\\/]/)
      .filter(Boolean)
      .at(-1) ?? String(path ?? '')
  )
}

/** 路径比较键：兼容 git 输出的 `/` 与本地 `\`、大小写与尾部斜杠。 */
function canonicalPathKey(value) {
  return pathKey(String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, ''))
}

function requireTaskId(taskId) {
  if (!nonEmptyString(taskId)) {
    throw new BadRequestError('task-id-required', '需要 taskId', { details: { field: 'taskId' } })
  }
  return taskId.trim()
}

function requireTask(state, taskId) {
  const task = state?.tasks?.[taskId]
  if (!task) throw new NotFoundError('task-not-found', `未知任务：${taskId}`)
  return task
}

function assertCrossWorkspace(task) {
  if (task?.kind !== 'cross-workspace') {
    throw new ConflictError('task-not-cross-workspace', '该任务不是跨工作区总任务；跨工作区执行不适用', {
      details: { taskId: task?.id ?? null, kind: task?.kind ?? null },
    })
  }
  return task
}

function executionTitle(title, workspacePath) {
  const text = `实施：${String(title ?? '')}（${workspaceName(workspacePath)}）`.trim()
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE)}…` : text
}

function reviewTitle(title, workspacePath) {
  const text = `实施审查：${String(title ?? '')}（${workspaceName(workspacePath)}）`.trim()
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE)}…` : text
}

/**
 * 计算子任务 worktree 的落点与分支：每个子任务一个目录与分支，不复用总任务级单一 worktree。
 * 非 Git / 缺基线在这里兜底拒绝（由调用方在 inspect 后调用）。
 * @param {{ worktreeRoot?: string | null, taskId: string, subtaskId: string, repo: object }} input
 */
export function planSubtaskWorktree({ worktreeRoot, taskId, subtaskId, repo }) {
  if (!nonEmptyString(worktreeRoot)) {
    throw new HubError('worktree-root-missing', '未配置任务 worktree 父目录（worktreeRoot），不能进入实施', {
      status: 500,
    })
  }
  if (!repo || repo.isGit !== true) {
    throw new HubError('workspace-not-git', '子任务工作区不是 Git 仓库，首版不进入实施；仍可继续只读分析', {
      status: 422,
      details: { workspace: repo?.root ?? null },
    })
  }
  if (!nonEmptyString(repo.headCommit)) {
    throw new HubError('git-baseline-missing', '无法确认子任务仓库基线提交，不能进入实施', {
      status: 409,
      details: { workspace: repo.root ?? null, branch: repo.branch ?? null },
    })
  }
  const slot = `${taskId}-${subtaskId}`
  return {
    repoPath: repo.root,
    repoBranch: repo.branch ?? null,
    baseCommit: repo.headCommit.trim(),
    worktreePath: join(worktreeRoot.trim(), slot),
    branch: worktreeBranchName(slot),
  }
}

/** 验证端口可以是函数，也可以是带 `verify` 方法的对象。 */
export function resolveVerificationPort(verification) {
  if (typeof verification === 'function') return { verify: verification }
  if (verification && typeof verification.verify === 'function') return verification
  return null
}

/**
 * 归一化跨工作区联调验证端口结果：只有显式 `passed:true` / `status:'passed'` 才算通过。
 * @param {object | null | undefined} value
 */
export function normalizeJointVerification(value) {
  if (!value || typeof value !== 'object') {
    return {
      passed: false,
      summary: null,
      evidence: [],
      code: 'verification-unstructured',
      message: '联调验证端口没有返回可判定的结果',
    }
  }
  return {
    passed: value.passed === true || value.status === 'passed',
    summary: truncate(value.summary, MAX_RESULT_SUMMARY),
    evidence: Array.isArray(value.evidence) ? structuredClone(value.evidence).slice(0, MAX_EVIDENCE) : [],
    code: nonEmptyString(value.code) ? value.code.trim() : null,
    message: truncate(value.message, MAX_MESSAGE),
  }
}

function normalizeDiff(value, fallback = {}) {
  if (!value || typeof value !== 'object') {
    return {
      status: 'unavailable',
      code: fallback.code ?? 'change-set-unavailable',
      message: fallback.message ?? '未能读取实际差异',
      capturedAt: fallback.capturedAt ?? null,
    }
  }
  return {
    status: 'available',
    source: nonEmptyString(value.source) ? value.source.trim() : 'git-diff',
    baseCommit: nonEmptyString(value.baseCommit) ? value.baseCommit.trim() : (fallback.baseCommit ?? null),
    headCommit: nonEmptyString(value.headCommit) ? value.headCommit.trim() : null,
    files: (Array.isArray(value.files) ? value.files : [])
      .slice(0, MAX_DIFF_FILES)
      .filter((file) => file && typeof file === 'object' && nonEmptyString(file.path))
      .map((file) => ({
        path: String(file.path).trim().replace(/\\/g, '/'),
        status: nonEmptyString(file.status) ? file.status.trim() : 'modified',
        additions: Number.isInteger(file.additions) ? file.additions : null,
        deletions: Number.isInteger(file.deletions) ? file.deletions : null,
      })),
    summary: truncate(value.summary, MAX_DIFF_SUMMARY),
    capturedAt: fallback.capturedAt ?? null,
  }
}

/** 跨工作区集成批准：绑定验收、方案版本、逐子任务来源与集成目标；不含 push/部署。 */
export function buildCrossWorkspaceIntegrationApproval({
  id,
  task,
  acceptance,
  request,
  target,
  sources,
  grantedBy,
  at,
}) {
  return {
    id,
    kind: INTEGRATION_APPROVAL_KIND,
    scope: 'cross-workspace',
    taskId: task.id,
    acceptanceId: acceptance.id,
    planVersion: task.plan?.version ?? null,
    workspaces: sources.map((source) => source.workspace),
    target: { ...target },
    sources: sources.map((source) => ({ ...source })),
    scopeSummary: `合入 ${sources.length} 个子任务分支 → ${target.branch}`,
    limits: { ...INTEGRATION_LIMITS },
    grantedBy: { ...grantedBy },
    sourceOfApproval: { kind: grantedBy.kind, actionId: grantedBy.actionId, actor: grantedBy.actor ?? null },
    note: truncate(request.note, 1000),
    grantedAt: at,
    expiresWhen: {
      planVersionChanges: true,
      acceptanceChanges: true,
      targetChanges: true,
      worktreeChanges: true,
    },
  }
}

/**
 * 校验跨工作区集成批准在合并前仍有效：来源可信、验收未变、方案版本未变、
 * 各子任务 worktree（来源分支/基线）未变。任何变化按过期处理（fail closed）。
 */
export function assertCrossWorkspaceIntegrationApprovalUsable(approval, task) {
  if (!approval || approval.kind !== INTEGRATION_APPROVAL_KIND || approval.scope !== 'cross-workspace') {
    throw new ConflictError('integration-approval-missing', '任务没有生效中的跨工作区集成批准；不得合并', {
      details: { taskId: task?.id ?? null },
    })
  }
  if (
    approval.grantedBy?.kind !== TRUSTED_SOURCE_KIND ||
    !nonEmptyString(approval.grantedBy?.actionId) ||
    approval.sourceOfApproval?.kind !== TRUSTED_SOURCE_KIND
  ) {
    throw new HubError('approval-source-untrusted', '集成批准记录缺少可信用户动作来源；按伪造处理', {
      status: 403,
      details: { reason: 'stored-source-untrusted' },
    })
  }
  const currentVersion = task?.plan?.version ?? null
  if ((approval.planVersion ?? null) !== currentVersion) {
    throw new ConflictError('integration-approval-expired', '方案版本已变化；集成批准失效，需要重新批准', {
      details: { approvedPlanVersion: approval.planVersion ?? null, currentPlanVersion: currentVersion },
    })
  }
  if (!task?.acceptance || task.acceptance.id !== approval.acceptanceId) {
    throw new ConflictError('integration-approval-expired', '用户验收记录已变化；集成批准失效，需要重新批准', {
      details: {
        approvedAcceptanceId: approval.acceptanceId ?? null,
        currentAcceptanceId: task?.acceptance?.id ?? null,
      },
    })
  }
  const integration = task?.integration ?? null
  const sameTarget =
    integration &&
    integration.approvalId === approval.id &&
    integration.target?.branch === approval.target?.branch &&
    (integration.target?.commit ?? null) === (approval.target?.commit ?? null)
  if (!sameTarget) {
    throw new ConflictError('integration-approval-expired', '集成批准与任务当前待执行的集成目标不一致；按过期处理', {
      details: { approvedTarget: approval.target ?? null, currentTarget: integration?.target ?? null },
    })
  }
  const sources = Array.isArray(approval.sources) ? approval.sources : []
  if (sources.length === 0) {
    throw new ConflictError('integration-approval-expired', '集成批准没有绑定任何子任务来源；按过期处理', {
      details: { taskId: task?.id ?? null },
    })
  }
  const execution = task.crossWorkspaceExecution ?? null
  for (const source of sources) {
    const subtask = execution?.subtasks?.[source.subtaskId] ?? null
    const worktree = subtask?.worktree ?? null
    if (
      !worktree ||
      worktree.branch !== source.branch ||
      (worktree.baseCommit ?? null) !== (source.baseCommit ?? null) ||
      pathKey(worktree.repoPath ?? '') !== pathKey(source.repoPath ?? '')    ) {
      throw new ConflictError('integration-approval-expired', '子任务 worktree 或基线已变化；集成批准失效，需要重新批准', {
        details: {
          subtaskId: source.subtaskId ?? null,
          approvedSource: source,
          currentSource: worktree
            ? { branch: worktree.branch ?? null, baseCommit: worktree.baseCommit ?? null, repoPath: worktree.repoPath ?? null }
            : null,
        },
      })
    }
  }
  return approval
}

/** 子任务执行阶段（供视图/恢复包使用）。 */
export function subtaskExecutionPhase(status) {
  switch (status) {
    case SUBTASK_EXECUTION_STATUS.DISPATCHING:
      return 'dispatch'
    case SUBTASK_EXECUTION_STATUS.IMPLEMENTING:
    case SUBTASK_EXECUTION_STATUS.REWORK_RUNNING:
      return 'implementation'
    case SUBTASK_EXECUTION_STATUS.REVIEW_PENDING:
    case SUBTASK_EXECUTION_STATUS.REVIEW_RUNNING:
      return 'review'
    case SUBTASK_EXECUTION_STATUS.REVIEWED:
      return 'reviewed'
    case SUBTASK_EXECUTION_STATUS.FAILED:
    case SUBTASK_EXECUTION_STATUS.NEEDS_ATTENTION:
      return 'attention'
    case SUBTASK_EXECUTION_STATUS.STOPPED:
      return 'stopped'
    default:
      return null
  }
}

/** 子任务审查事实视图：只给轮次、结论与引用，不复制完整报告正文。 */
function subtaskReviewView(review) {
  if (!review) return null
  return {
    status: review.status ?? null,
    round: review.round ?? 0,
    maxReworks: review.maxReworks ?? 0,
    rework: review.rework
      ? {
          round: review.rework.round ?? null,
          attemptId: review.rework.attemptId ?? null,
          sessionId: review.rework.sessionId ?? null,
          reviewId: review.rework.reviewId ?? null,
          maxRounds: review.rework.maxRounds ?? 0,
          issues: (review.rework.issues ?? []).map((item) => ({ ...item })),
          createdAt: review.rework.createdAt ?? null,
          dispatchedAt: review.rework.dispatchedAt ?? null,
        }
      : null,
    rounds: (review.rounds ?? []).map((round) => ({
      round: round.round ?? null,
      executionAttemptId: round.executionAttemptId ?? null,
      sessionId: round.sessionId ?? null,
      reportedAt: round.reportedAt ?? null,
      selfReportStatus: round.selfReport?.status ?? null,
      selfReportSummary: round.selfReport?.summary ?? null,
      objectiveStatus: round.objectiveVerification?.status ?? null,
      diffFileCount: (round.objectiveVerification?.files ?? []).length,
      unverifiedCount: (round.unverified ?? []).length,
      reviewAttemptId: round.reviewAttemptId ?? null,
      reviewId: round.reviewId ?? null,
      verdict: round.verdict ?? null,
      blocking: (round.blocking ?? []).map((item) => ({ ...item })),
      scopeExpansion: round.scopeExpansion === true,
      reviewSummary: round.reviewSummary ?? null,
      reviewedAt: round.reviewedAt ?? null,
    })),
  }
}

/** 子任务集成事实视图：每个子任务自己的合并与验证结论。 */
function subtaskIntegrationView(step) {
  if (!step) return null
  return {
    status: step.status ?? null,
    repoPath: step.repoPath ?? null,
    sourceBranch: step.sourceBranch ?? null,
    baseCommit: step.baseCommit ?? null,
    merge: step.merge ? structuredClone(step.merge) : null,
    verification: step.verification ? structuredClone(step.verification) : null,
    error: step.error ? { ...step.error } : null,
    startedAt: step.startedAt ?? null,
    endedAt: step.endedAt ?? null,
  }
}

/**
 * 总任务跨工作区执行视图（纯函数，不写存储）：列出各子任务阶段、worktree、审查结论、
 * 联调证据状态与集成逐子任务事实；不含完整报告正文或会话转录。
 */
export function crossWorkspaceExecutionView(state, task) {
  const execution = task?.crossWorkspaceExecution ?? null
  if (!execution) return null
  const subtasks = Object.values(execution.subtasks ?? {}).map((entry) => {
    const subtask = state?.subtasks?.[entry.subtaskId] ?? null
    const facts = subtask?.execution ?? null
    const integrationStep = (task.integration?.subtasks ?? []).find(
      (item) => item.subtaskId === entry.subtaskId,
    )
    return {
      subtaskId: entry.subtaskId,
      workspace: entry.workspace ?? subtask?.workspace?.path ?? null,
      status: facts?.status ?? null,
      phase: subtaskExecutionPhase(facts?.status),
      attemptId: facts?.attemptId ?? null,
      sessionId: facts?.sessionId ?? null,
      sandboxMode: facts?.sandboxMode ?? null,
      sandboxEnforced: facts?.sandboxEnforced ?? null,
      requestId: facts?.requestId ?? null,
      worktree: facts?.worktree ? { ...facts.worktree } : null,
      review: subtaskReviewView(facts?.review),
      integration: subtaskIntegrationView(integrationStep),
      error: facts?.error ? { ...facts.error } : null,
    }
  })
  const joint = execution.jointVerification ?? null
  return {
    status: execution.status ?? null,
    approvalId: execution.approvalId ?? null,
    planVersion: execution.planVersion ?? null,
    startedAt: execution.startedAt ?? null,
    updatedAt: execution.updatedAt ?? null,
    baselines: (execution.baselines ?? []).map((item) => ({ ...item })),
    succeeded: [...(execution.succeeded ?? [])],
    failed: [...(execution.failed ?? [])],
    pending: [...(execution.pending ?? [])],
    jointVerification: joint
      ? {
          status: joint.status ?? null,
          code: joint.code ?? null,
          message: joint.message ?? null,
          summary: joint.summary ?? null,
          evidence: Array.isArray(joint.evidence) ? structuredClone(joint.evidence) : [],
          verifiedAt: joint.verifiedAt ?? null,
        }
      : null,
    subtasks,
  }
}

/**
 * 跨工作区执行协调器。
 *
 * 端口全部注入：store / gateway / clock / ids / git / verification / userActionResolver / queue。
 * `queue` 与票 15 的单任务集成共用同一个串行队列实例（同一集成目标不并发合并）。
 */
export class CrossWorkspaceExecutionCoordinator {
  constructor({
    store,
    gateway,
    clock,
    ids,
    git = null,
    worktreeRoot = null,
    verification = null,
    userActionResolver = null,
    queue = null,
    notify = null,
    sandboxMode = CROSS_WORKSPACE_IMPLEMENTATION_SANDBOX,
    reviewSandboxMode = CROSS_WORKSPACE_REVIEW_SANDBOX,
    maxReworks = MAX_AUTOMATIC_REWORKS,
  } = {}) {
    if (!store) throw new Error('CrossWorkspaceExecutionCoordinator 需要任务存储（store）')
    if (!gateway) throw new Error('CrossWorkspaceExecutionCoordinator 需要会话网关（gateway）')
    this.store = store
    this.gateway = gateway
    this.clock = clock
    this.ids = ids
    this.git = git
    this.worktreeRoot = nonEmptyString(worktreeRoot) ? worktreeRoot.trim() : null
    this.verification = verification
    this.userActionResolver = userActionResolver
    this.queue = queue ?? createSerialQueue()
    this.notify = typeof notify === 'function' ? notify : null
    this.sandboxMode = nonEmptyString(sandboxMode) ? sandboxMode.trim() : CROSS_WORKSPACE_IMPLEMENTATION_SANDBOX
    this.reviewSandboxMode = nonEmptyString(reviewSandboxMode)
      ? reviewSandboxMode.trim()
      : CROSS_WORKSPACE_REVIEW_SANDBOX
    const parsedMax = Number(maxReworks)
    this.maxReworks = Number.isInteger(parsedMax) && parsedMax >= 0 ? parsedMax : MAX_AUTOMATIC_REWORKS
  }

  // ---------------------------------------------------------------- 进入实施

  /**
   * 显式「开始修改」（跨工作区）：校验统一批准 → 逐工作区确认基线 → 创建/复用子任务
   * worktree 与分支 → 并行切换受限实施会话。
   *
   * 顺序保证：批准/范围/方案完整性/基线校验全部在触碰 git 写操作之前完成；
   * 脏基线且未选择处理方式时只记录待决事实；git 或会话失败只记录真实已完成的部分。
   * @param {string} taskId
   * @param {{ planVersion?: string, workspaces?: string[], subtaskIds?: string[], workspace?: string,
   *   scopeSummary?: string, baselinePolicy?: string, handoffReason?: string }} [input]
   */
  async startImplementation(taskId, input = {}) {
    const id = requireTaskId(taskId)
    const state = await this.store.read()
    const task = assertCrossWorkspace(requireTask(state, id))
    assertDispatchAllowed(task, { action: 'start-cross-workspace-implementation' })

    const execution = task.crossWorkspaceExecution ?? null
    if (task.status === 'implementing' || (execution && this.#isExecutionActive(execution))) {
      throw new ConflictError('already-implementing', '总任务已进入实施；返工/重试由后续票据处理', {
        details: { taskId: id, status: task.status, executionStatus: execution?.status ?? null },
      })
    }
    const approval = findApproval(state, task)
    if (!approval) {
      throw new ConflictError('approval-required', '总任务没有生效中的统一方案批准；需要用户先批准具体方案版本', {
        details: { taskId: id, status: task.status },
      })
    }
    if (task.status !== 'approved') {
      throw new ConflictError('task-not-approved', '只有统一方案已获批准的总任务可以开始实施', {
        details: { taskId: id, status: task.status },
      })
    }
    // 批准可用性：版本/来源/范围摘要（工作区逐项另行校验，便于给出精确 403 明细）。
    assertApprovalUsable(approval, {
      currentPlanVersion: currentPlanVersion(task),
      planVersion: input.planVersion ?? null,
      scopeSummary: input.scopeSummary ?? null,
    })
    const plan = task.unifiedPlan ?? null
    if (!plan || plan.status !== 'complete' || plan.complete !== true) {
      throw new ConflictError('plan-incomplete', '统一方案不完整（存在失败/阻断/越界依赖）；需用户先决定', {
        details: { taskId: id, planStatus: plan?.status ?? null, status: task.status },
      })
    }

    // 范围约束：只允许批准列明的工作区与子任务；新增/追加一律 403。
    const approvedSubtaskIds = [...new Set(approval.subtaskIds ?? [])]
    if (approvedSubtaskIds.length === 0) {
      throw new ConflictError('approval-subtasks-missing', '统一批准没有绑定任何子任务；不能开始实施', {
        details: { taskId: id, approvalId: approval.id },
      })
    }
    const approvalWorkspaces = [...new Set(approval.workspaces ?? [])]
    const requestedWorkspaces = this.#normalizeWorkspaceScope(input)
    for (const workspace of requestedWorkspaces) {
      assertApprovalUsable(approval, {
        currentPlanVersion: currentPlanVersion(task),
        workspace,
      })
    }
    const requestedSubtaskIds = this.#normalizeSubtaskScope(input, approvedSubtaskIds)
    const selectedIds = requestedSubtaskIds ?? approvedSubtaskIds
    const selected = []
    for (const subtaskId of selectedIds) {
      const subtask = state.subtasks?.[subtaskId] ?? null
      if (!subtask || subtask.taskId !== id) {
        throw new ConflictError('subtask-missing', `子任务记录缺失：${subtaskId}`, { details: { taskId: id, subtaskId } })
      }
      const entry = (plan.subtasks ?? []).find((item) => item.subtaskId === subtaskId) ?? null
      if (!entry || !approvalWorkspaces.some((path) => pathKey(path) === pathKey(entry.workspace ?? ''))) {
        throw new ConflictError('plan-incomplete', `子任务 ${subtaskId} 不在统一方案/批准覆盖范围内`, {
          details: { taskId: id, subtaskId },
        })
      }
      selected.push({ subtask, entry })
    }
    const baselinePolicy = input.baselinePolicy === undefined ? null : input.baselinePolicy
    if (baselinePolicy !== null && !BASELINE_POLICIES.includes(baselinePolicy)) {
      throw new ValidationError('baseline-policy-invalid', '不支持的基线处理方式', {
        details: { field: 'baselinePolicy', value: baselinePolicy, options: [...BASELINE_POLICIES] },
      })
    }
    if (!this.git || typeof this.git.inspect !== 'function' || typeof this.git.ensureWorktree !== 'function') {
      throw new HubError('git-port-missing', '未配置 git 端口，无法确认基线或创建 worktree', { status: 500 })
    }
    if (!this.worktreeRoot) {
      throw new HubError('worktree-root-missing', '未配置任务 worktree 父目录（worktreeRoot），不能进入实施', {
        status: 500,
      })
    }

    // 1) 逐工作区确认仓库身份 / 分支 / 基线提交 / 未提交修改（只读）。
    const inspections = []
    for (const item of selected) {
      const workspacePath = item.subtask.workspace?.path ?? null
      if (!nonEmptyString(workspacePath)) {
        throw new ConflictError('workspace-required', '子任务缺少工作区，无法创建 worktree', {
          details: { taskId: id, subtaskId: item.subtask.id },
        })
      }
      let repo
      try {
        repo = await this.git.inspect(workspacePath)
      } catch (error) {
        throw new HubError('workspace-inspect-failed', `确认子任务工作区基线失败：${String(error?.message ?? error)}`, {
          status: 500,
          details: { workspace: workspacePath, subtaskId: item.subtask.id },
        })
      }
      if (!repo || repo.isGit !== true) {
        throw new HubError('workspace-not-git', '子任务工作区不是 Git 仓库，首版不进入实施；仍可继续只读分析', {
          status: 422,
          details: { workspace: workspacePath, subtaskId: item.subtask.id },
        })
      }
      if (!repo.root || canonicalPathKey(repo.root) !== canonicalPathKey(workspacePath)) {
        throw new HubError(
          'workspace-not-git-root',
          '子任务工作区不是 Git 仓库根目录；进入实施需要以仓库根为已批准工作区',
          { status: 422, details: { workspace: workspacePath, repoRoot: repo.root ?? null } },
        )
      }
      inspections.push({ item, repo, workspacePath })
    }

    const at = this.clock.now()
    const baselineEntries = inspections.map(({ item, repo, workspacePath }) => {
      const changes = Array.isArray(repo.changes) ? repo.changes : []
      return {
        subtaskId: item.subtask.id,
        workspace: workspacePath,
        repoPath: repo.root,
        repoBranch: repo.branch ?? null,
        headCommit: repo.headCommit ?? null,
        dirty: repo.dirty === true,
        changes: structuredClone(changes),
        pending: repo.dirty === true && baselinePolicy === null,
        policy: repo.dirty === true ? baselinePolicy : 'head-only',
        options: [...BASELINE_POLICIES],
      }
    })
    const dirty = baselineEntries.filter((entry) => entry.dirty)
    if (dirty.length > 0 && baselinePolicy === null) {
      await this.store.mutate((draft) => {
        const target = requireTask(draft, id)
        if (isStopFenced(target)) return
        target.crossWorkspaceExecution = {
          status: EXECUTION_STATUS.BASELINE_PENDING,
          approvalId: approval.id,
          planVersion: approval.planVersion,
          baselines: baselineEntries,
          subtasks: {},
          succeeded: [],
          failed: [],
          pending: [],
          jointVerification: null,
          askedAt: at,
          startedAt: null,
          updatedAt: at,
        }
        target.updatedAt = at
      })
      return {
        outcome: 'baseline_confirmation_required',
        taskId: id,
        baselines: baselineEntries,
      }
    }
    if (dirty.length > 0 && baselinePolicy === 'cancel') {
      await this.store.mutate((draft) => {
        const target = requireTask(draft, id)
        if (isStopFenced(target)) return
        target.crossWorkspaceExecution = {
          status: EXECUTION_STATUS.BASELINE_CANCELLED,
          approvalId: approval.id,
          planVersion: approval.planVersion,
          baselines: baselineEntries.map((entry) => ({ ...entry, pending: false, policy: 'cancel' })),
          subtasks: {},
          succeeded: [],
          failed: [],
          pending: [],
          jointVerification: null,
          decidedAt: at,
          startedAt: null,
          updatedAt: at,
        }
        target.updatedAt = at
      })
      return { outcome: 'implementation_cancelled', taskId: id }
    }

    // 2) 计算每个子任务的 worktree 落点，并原子登记执行尝试（停止流程据此取消会话）。
    const planned = inspections.map(({ item, repo }) => ({
      item,
      worktree: planSubtaskWorktree({
        worktreeRoot: this.worktreeRoot,
        taskId: id,
        subtaskId: item.subtask.id,
        repo,
      }),
    }))
    const dispatchedAt = this.clock.now()
    const drafts = planned.map(({ item, worktree }) => ({
      subtaskId: item.subtask.id,
      workspace: item.subtask.workspace.path,
      attemptId: this.ids.attempt(),
      requestedSessionId: this.ids.session(),
      requestId: `${id}:${item.subtask.id}:implementation:1`,
      worktree,
    }))
    const prepared = await this.store.mutate((draft) => {
      const target = requireTask(draft, id)
      if (isStopFenced(target)) return null
      const epoch = currentStopEpoch(target)
      const executionEntry = {
        status: EXECUTION_STATUS.DISPATCHING,
        approvalId: approval.id,
        planVersion: approval.planVersion,
        baselines: baselineEntries,
        subtasks: {},
        succeeded: [],
        failed: [],
        pending: [],
        jointVerification: null,
        startedAt: dispatchedAt,
        updatedAt: dispatchedAt,
      }
      target.crossWorkspaceExecution = executionEntry
      target.updatedAt = dispatchedAt
      for (const entry of drafts) {
        const subtask = draft.subtasks?.[entry.subtaskId] ?? null
        if (!subtask) continue
        executionEntry.subtasks[entry.subtaskId] = {
          subtaskId: entry.subtaskId,
          workspace: entry.workspace,
          worktree: { ...entry.worktree },
        }
        subtask.execution = {
          status: SUBTASK_EXECUTION_STATUS.DISPATCHING,
          attemptId: entry.attemptId,
          sessionId: null,
          requestId: entry.requestId,
          sandboxMode: this.sandboxMode,
          sandboxEnforced: null,
          approvalId: approval.id,
          planVersion: approval.planVersion,
          worktree: {
            path: entry.worktree.worktreePath,
            branch: entry.worktree.branch,
            baseCommit: entry.worktree.baseCommit,
            repoPath: entry.worktree.repoPath,
            repoBranch: entry.worktree.repoBranch,
            created: false,
            reused: false,
            dirtyAtStart: baselineEntries.find((item) => item.subtaskId === entry.subtaskId)?.dirty === true,
            baselinePolicy: baselinePolicy ?? 'head-only',
            approvalId: approval.id,
            planVersion: approval.planVersion,
          },
          review: null,
          error: null,
          startedAt: dispatchedAt,
          updatedAt: dispatchedAt,
        }
        subtask.updatedAt = dispatchedAt
        target.attemptIds.push(entry.attemptId)
        draft.attempts[entry.attemptId] = {
          id: entry.attemptId,
          taskId: id,
          subtaskId: entry.subtaskId,
          kind: 'implementation',
          phase: 'implementation',
          status: 'dispatching',
          approvalId: approval.id,
          planVersion: approval.planVersion,
          requestedSessionId: entry.requestedSessionId,
          sessionId: null,
          workspaceId: null,
          sandboxMode: this.sandboxMode,
          sandboxEnforced: null,
          requestId: entry.requestId,
          stopEpoch: epoch,
          cwd: entry.worktree.worktreePath,
          worktreePath: entry.worktree.worktreePath,
          branch: entry.worktree.branch,
          workspacePath: entry.workspace,
          startedAt: dispatchedAt,
          dispatchedAt: null,
          endedAt: null,
          error: null,
        }
      }
      return { epoch }
    })
    if (prepared === null) {
      return {
        outcome: 'dispatch_blocked_by_stop',
        taskId: id,
        error: { code: 'dispatch-blocked-by-stop', message: '任务处于停止状态；未创建跨工作区实施尝试' },
      }
    }

    // 3) 子任务并行：创建/复用各自 worktree、创建受限实施会话并投递实施请求。
    const results = await Promise.allSettled(
      drafts.map((entry) =>
        this.#startSubtask({
          taskId: id,
          description: task.description,
          approval,
          plan,
          entry,
          epoch: prepared.epoch,
        }),
      ),
    )
    for (const [index, result] of results.entries()) {
      if (result.status !== 'rejected') continue
      await this.#failSubtaskByState({
        taskId: id,
        subtaskId: drafts[index].subtaskId,
        error: result.reason,
      })
    }
    const refreshed = await this.#refreshMaster(id, { at: this.clock.now() })
    return {
      outcome:
        refreshed.status === 'needs_attention'
          ? 'attention_required'
          : 'implementation_started',
      taskId: id,
      worktrees: drafts.map((entry) => ({ subtaskId: entry.subtaskId, ...entry.worktree })),
    }
  }

  // ---------------------------------------------------------------- 子任务实施派发

  async #startSubtask({ taskId, description, approval, plan, entry, epoch }) {
    let ensured
    try {
      ensured = await this.git.ensureWorktree({
        repoPath: entry.worktree.repoPath,
        worktreePath: entry.worktree.worktreePath,
        branch: entry.worktree.branch,
        baseCommit: entry.worktree.baseCommit,
      })
    } catch (error) {
      return this.#failSubtask({
        taskId,
        subtaskId: entry.subtaskId,
        attemptId: entry.attemptId,
        code: 'worktree-create-failed',
        message: `创建子任务 worktree 失败：${String(error?.message ?? error)}`,
        details: { worktreePath: entry.worktree.worktreePath, branch: entry.worktree.branch },
      })
    }
    const worktreePath = nonEmptyString(ensured?.path) ? ensured.path : entry.worktree.worktreePath
    const worktree = {
      ...entry.worktree,
      path: worktreePath,
      branch: nonEmptyString(ensured?.branch) ? ensured.branch : entry.worktree.branch,
      baseCommit: nonEmptyString(ensured?.baseCommit) ? ensured.baseCommit : entry.worktree.baseCommit,
      created: ensured?.created === true,
      reused: ensured?.reused === true,
      createdAt: this.clock.now(),
    }
    await this.store.mutate((draft) => {
      const target = draft.tasks?.[taskId]
      const subtask = draft.subtasks?.[entry.subtaskId]
      if (!target || !subtask) return
      const attempt = draft.attempts?.[entry.attemptId]
      if (attempt) attempt.worktreePath = worktreePath
      if (subtask.execution) subtask.execution.worktree = worktree
      const executionEntry = target.crossWorkspaceExecution?.subtasks?.[entry.subtaskId]
      if (executionEntry) executionEntry.worktree = { ...worktree }
      target.updatedAt = worktree.createdAt
    })

    const afterWorktree = await this.store.read()
    if (
      isStopFenced(afterWorktree.tasks?.[taskId]) ||
      currentStopEpoch(afterWorktree.tasks?.[taskId]) !== epoch
    ) {
      return this.#abortSubtaskAfterStop({ taskId, subtaskId: entry.subtaskId, attemptId: entry.attemptId })
    }

    let created
    try {
      created = await this.gateway.createSession({
        cwd: worktreePath,
        sessionId: entry.requestedSessionId,
        title: executionTitle(afterWorktree.tasks[taskId]?.title, entry.workspace),
        sandboxMode: this.sandboxMode,
      })
    } catch (error) {
      return this.#failSubtask({
        taskId,
        subtaskId: entry.subtaskId,
        attemptId: entry.attemptId,
        code: 'subtask-implementation-session-create-failed',
        message: `创建子任务实施会话失败：${String(error?.message ?? error)}`,
        details: { worktreePath },
      })
    }
    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      return this.#failSubtask({
        taskId,
        subtaskId: entry.subtaskId,
        attemptId: entry.attemptId,
        code: 'session-id-missing',
        message: '宿主未返回子任务实施会话身份；不假定请求值已生效',
      })
    }
    if (created.sandboxEnforced === false || created.readOnlyEnforced !== true) {
      await this.store.mutate((draft) => {
        const attempt = draft.attempts?.[entry.attemptId]
        if (attempt) {
          attempt.sessionId = actualSessionId
          attempt.workspaceId = created.workspaceId ?? null
          attempt.sandboxEnforced = false
          attempt.error = { code: 'implementation-sandbox-not-enforced', message: '宿主未确认 workspace-write 生效' }
        }
      })
      return this.#failSubtask({
        taskId,
        subtaskId: entry.subtaskId,
        attemptId: entry.attemptId,
        code: 'implementation-sandbox-not-enforced',
        message: '宿主未确认子任务实施会话的 workspace-write 沙箱生效；未投递实施请求',
        sessionId: actualSessionId,
      })
    }
    await this.store.mutate((draft) => {
      const attempt = draft.attempts?.[entry.attemptId]
      if (!attempt) return
      attempt.sessionId = actualSessionId
      attempt.workspaceId = created.workspaceId ?? null
      attempt.sandboxEnforced = true
      const subtask = draft.subtasks?.[entry.subtaskId]
      if (subtask?.execution) {
        subtask.execution.sessionId = actualSessionId
        subtask.execution.sandboxEnforced = true
      }
    })

    const beforePrompt = await this.store.read()
    if (
      isStopFenced(beforePrompt.tasks?.[taskId]) ||
      currentStopEpoch(beforePrompt.tasks?.[taskId]) !== epoch
    ) {
      return this.#abortSubtaskAfterStop({
        taskId,
        subtaskId: entry.subtaskId,
        attemptId: entry.attemptId,
        sessionId: actualSessionId,
      })
    }

    const stateNow = await this.store.read()
    const subtaskRecord = stateNow.subtasks?.[entry.subtaskId] ?? null
    let accepted = false
    let promptError = null
    try {
      const value = await this.gateway.prompt({
        sessionId: actualSessionId,
        requestId: entry.requestId,
        mode: 'queue',
        content: [
          {
            type: 'text',
            text: buildSubtaskImplementationPrompt({
              description,
              taskId,
              subtaskId: entry.subtaskId,
              workspace: entry.workspace,
              worktree,
              approval,
              plan,
              subtaskAcceptance: subtaskRecord?.acceptance ?? [],
              subtaskModifications: subtaskRecord?.modifications ?? [],
              siblings: Object.keys(stateNow.tasks?.[taskId]?.crossWorkspaceExecution?.subtasks ?? {}).filter(
                (id) => id !== entry.subtaskId,
              ),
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
        subtaskId: entry.subtaskId,
        attemptId: entry.attemptId,
        code: 'prompt-not-accepted',
        message: `宿主未接纳子任务实施请求：${String(promptError?.message ?? 'accepted=false')}`,
        sessionId: actualSessionId,
      })
    }

    const completedAt = this.clock.now()
    const messageId = this.ids.message()
    const committed = await this.store.mutate((draft) => {
      const target = draft.tasks?.[taskId]
      if (!target || isStopFenced(target) || currentStopEpoch(target) !== epoch) return false
      const attempt = draft.attempts?.[entry.attemptId]
      if (attempt) {
        attempt.status = 'running'
        attempt.dispatchedAt = completedAt
      }
      const subtask = draft.subtasks?.[entry.subtaskId]
      if (subtask?.execution) {
        subtask.execution.status = SUBTASK_EXECUTION_STATUS.IMPLEMENTING
        subtask.execution.updatedAt = completedAt
      }
      draft.messages[messageId] = {
        id: messageId,
        taskId,
        subtaskId: entry.subtaskId,
        attemptId: entry.attemptId,
        direction: 'outbound',
        kind: 'subtask-implementation-prompt',
        status: 'accepted',
        requestId: entry.requestId,
        sessionId: actualSessionId,
        createdAt: completedAt,
      }
      target.updatedAt = completedAt
      return true
    })
    if (!committed) {
      return this.#abortSubtaskAfterStop({
        taskId,
        subtaskId: entry.subtaskId,
        attemptId: entry.attemptId,
        sessionId: actualSessionId,
      })
    }
    return { outcome: 'dispatched', subtaskId: entry.subtaskId }
  }

  // ---------------------------------------------------------------- 实施回合结束

  /**
   * 子任务实施回合结束：记录执行自报、协调层读取实际差异与未验证项，然后派发独立只读审查。
   * 重复/迟到/停止后的回报只进历史，不改任务状态。
   * @param {object} attempt 子任务实施尝试
   * @param {{ finalText?: string }} payload
   */
  async onSubtaskImplementationTurnEnd(attempt, payload = {}) {
    const taskId = attempt?.taskId ?? null
    const subtaskId = attempt?.subtaskId ?? null
    if (!nonEmptyString(taskId) || !nonEmptyString(subtaskId)) {
      return { outcome: 'ignored', reason: 'not-a-subtask' }
    }
    const claim = await this.store.mutate((draft) => {
      const task = draft.tasks?.[taskId] ?? null
      const target = draft.attempts?.[attempt.id]
      if (!task || !target) return { claimed: false, reason: 'attempt-not-running' }
      if (isStopFenced(task) || !isAttemptEpochCurrent(task, target)) return { claimed: false, reason: 'stopped' }
      if (target.kind !== 'implementation') return { claimed: false, reason: 'attempt-not-implementation' }
      if (target.status !== 'running') return { claimed: false, reason: 'attempt-not-running' }
      target.status = 'processing'
      return { claimed: true }
    })
    if (!claim.claimed) {
      await this.#recordHistory({
        kind: claim.reason === 'stopped' ? 'late-subtask-implementation-report-after-stop' : 'duplicate-or-late-subtask-implementation-report',
        taskId,
        subtaskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId ?? null,
        requestId: attempt.requestId ?? null,
      })
      return { outcome: 'ignored', reason: claim.reason, taskId }
    }

    try {
      const state = await this.store.read()
      const task = state.tasks?.[taskId] ?? null
      const subtask = state.subtasks?.[subtaskId] ?? null
      if (!task || !subtask?.execution) {
        await this.#markSubtaskAttention({
          taskId,
          subtaskId,
          attemptId: attempt.id,
          code: 'execution-record-missing',
          message: '子任务执行记录缺失；不补写实施事实',
        })
        return this.#refreshMaster(taskId, { at: this.clock.now() })
      }
      const finalText = typeof payload.finalText === 'string' ? payload.finalText : ''
      const round = (subtask.execution.review?.round ?? 0) + 1
      if (round > this.maxReworks + 1) {
        await this.#markSubtaskAttention({
          taskId,
          subtaskId,
          attemptId: attempt.id,
          code: 'review-round-limit-exceeded',
          message: '子任务实施审查轮次超过自动返工上限；等待用户决定，不再自动派发',
        })
        return this.#refreshMaster(taskId, { at: this.clock.now() })
      }
      const at = this.clock.now()
      const parsed = parseImplementationReport(finalText)
      const selfReport = parsed.ok
        ? {
            status: 'reported',
            attemptId: attempt.id,
            round,
            reportedAt: at,
            summary: parsed.report.summary,
            changes: parsed.report.changes,
            verification: parsed.report.verification,
            declaredUnverified: parsed.report.declaredUnverified,
            evidence: parsed.report.evidence,
          }
        : {
            status: 'unstructured',
            attemptId: attempt.id,
            round,
            reportedAt: at,
            summary: null,
            code: parsed.code,
            message: parsed.message,
            changes: [],
            verification: [],
            declaredUnverified: [],
            evidence: [],
          }
      const objectiveVerification = await this.#collectObjectiveVerification(subtask, { at })
      const unverified = buildUnverifiedItems({ selfReport, objectiveVerification })
      const roundRecord = {
        round,
        executionAttemptId: attempt.id,
        sessionId: attempt.sessionId ?? null,
        reportedAt: at,
        selfReport,
        objectiveVerification,
        unverified,
        reviewAttemptId: null,
        reviewId: null,
        verdict: null,
        blocking: [],
        scopeExpansion: false,
        reviewSummary: null,
        reviewedAt: null,
      }
      const recorded = await this.store.mutate((draft) => {
        const target = draft.tasks?.[taskId]
        const current = draft.attempts?.[attempt.id]
        const currentSubtask = draft.subtasks?.[subtaskId]
        if (!target || !current || !currentSubtask?.execution) return false
        if (isStopFenced(target)) return false
        current.status = 'reported'
        current.endedAt = at
        const review = currentSubtask.execution.review ?? {
          status: 'review_pending',
          round: 0,
          maxReworks: this.maxReworks,
          rounds: [],
          rework: null,
        }
        review.round = round
        review.status = 'review_pending'
        review.rounds.push(roundRecord)
        currentSubtask.execution.review = review
        currentSubtask.execution.status = SUBTASK_EXECUTION_STATUS.REVIEW_PENDING
        currentSubtask.execution.updatedAt = at
        currentSubtask.updatedAt = at
        if (target.crossWorkspaceExecution) target.crossWorkspaceExecution.updatedAt = at
        target.updatedAt = at
        return true
      })
      if (!recorded) {
        await this.#recordHistory({
          kind: 'late-subtask-implementation-report-after-stop',
          taskId,
          subtaskId,
          attemptId: attempt.id,
        })
        return { outcome: 'ignored', reason: 'stopped', taskId }
      }
      return this.#dispatchSubtaskReview({ taskId, subtaskId, executionAttemptId: attempt.id, round })
    } catch (error) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: attempt.id,
        code: 'subtask-implementation-report-processing-failed',
        message: `处理子任务实施报告失败：${String(error?.message ?? error)}`,
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
  }

  async #collectObjectiveVerification(subtask, { at }) {
    const worktree = subtask?.execution?.worktree ?? null
    if (!worktree || !nonEmptyString(worktree.path)) {
      return {
        status: 'unavailable',
        code: 'worktree-missing',
        message: '子任务没有 worktree，无法读取实际差异',
        capturedAt: at,
      }
    }
    if (!this.git || typeof this.git.summarizeChanges !== 'function') {
      return {
        status: 'unavailable',
        code: 'change-inspector-missing',
        message: '未配置实际差异读取端口；未能读取实际差异',
        capturedAt: at,
      }
    }
    try {
      const value = await this.git.summarizeChanges({
        repoPath: worktree.repoPath ?? null,
        worktreePath: worktree.path,
        baseCommit: worktree.baseCommit ?? null,
      })
      if (!value || value.status === 'unavailable') {
        return {
          status: 'unavailable',
          code: value?.code ?? 'change-set-unavailable',
          message: value?.message ?? '未能读取实际差异',
          capturedAt: at,
        }
      }
      return normalizeDiff(value, { baseCommit: worktree.baseCommit ?? null, capturedAt: at })
    } catch (error) {
      return {
        status: 'unavailable',
        code: 'change-set-read-failed',
        message: `读取实际差异失败：${String(error?.message ?? error)}`,
        capturedAt: at,
      }
    }
  }

  // ---------------------------------------------------------------- 子任务独立审查

  async #dispatchSubtaskReview({ taskId, subtaskId, executionAttemptId, round }) {
    const state = await this.store.read()
    const task = state.tasks?.[taskId] ?? null
    if (!task) return { outcome: 'ignored', reason: 'unknown-task' }
    if (isStopFenced(task) || !isAttemptEpochCurrent(task, state.attempts?.[executionAttemptId])) {
      await this.#recordHistory({
        kind: 'late-subtask-implementation-report-after-stop',
        taskId,
        subtaskId,
        attemptId: executionAttemptId,
        summary: '停止后不派发子任务实施审查',
      })
      return { outcome: 'ignored', reason: 'stopped', taskId }
    }
    const approval = findApproval(state, task)
    if (!approval) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: null,
        code: 'approval-required',
        message: '总任务没有生效中的批准，无法审查子任务实施结果',
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
    const subtask = state.subtasks?.[subtaskId] ?? null
    const worktree = subtask?.execution?.worktree ?? null
    if (!worktree || !nonEmptyString(worktree.path)) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: executionAttemptId,
        code: 'worktree-missing',
        message: '子任务没有 worktree，无法安排实施结果审查',
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
    const dispatchEpoch = currentStopEpoch(task)
    const startedAt = this.clock.now()
    const reviewAttemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    const requestId = `${taskId}:${subtaskId}:implementation-review:${round}`
    const createdAttempt = await this.store.mutate((draft) => {
      const target = draft.tasks?.[taskId]
      if (!target || isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      const currentSubtask = draft.subtasks?.[subtaskId]
      const current = currentSubtask?.execution?.review ?? null
      const record = current?.rounds?.find((item) => item.round === round) ?? null
      if (!current || !record) return false
      current.status = 'review_running'
      record.reviewAttemptId = reviewAttemptId
      record.reviewRequestedAt = startedAt
      currentSubtask.execution.status = SUBTASK_EXECUTION_STATUS.REVIEW_RUNNING
      currentSubtask.execution.updatedAt = startedAt
      target.currentAttemptId = reviewAttemptId
      target.attemptIds.push(reviewAttemptId)
      if (target.crossWorkspaceExecution) {
        target.crossWorkspaceExecution.status = EXECUTION_STATUS.REVIEWING
        target.crossWorkspaceExecution.updatedAt = startedAt
      }
      target.updatedAt = startedAt
      draft.attempts[reviewAttemptId] = {
        id: reviewAttemptId,
        taskId,
        subtaskId,
        kind: 'review',
        phase: 'implementation',
        reviewRound: round,
        forAttemptId: executionAttemptId,
        parentAttemptId: executionAttemptId,
        approvalId: approval.id,
        planVersion: approval.planVersion,
        status: 'dispatching',
        requestedSessionId,
        sessionId: null,
        workspaceId: null,
        sandboxMode: this.reviewSandboxMode,
        readOnlyEnforced: null,
        requestId,
        stopEpoch: dispatchEpoch,
        cwd: worktree.path,
        startedAt,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
      return true
    })
    if (!createdAttempt) {
      await this.#recordHistory({
        kind: 'late-subtask-implementation-report-after-stop',
        taskId,
        subtaskId,
        attemptId: executionAttemptId,
        summary: '停止后不派发子任务实施审查',
      })
      return { outcome: 'ignored', reason: 'stopped', taskId }
    }

    let created
    try {
      created = await this.gateway.createSession({
        cwd: worktree.path,
        sessionId: requestedSessionId,
        title: reviewTitle(task.title, subtask?.workspace?.path),
        sandboxMode: this.reviewSandboxMode,
      })
    } catch (error) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: reviewAttemptId,
        code: 'subtask-review-session-create-failed',
        message: `创建子任务实施审查会话失败：${String(error?.message ?? error)}`,
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: reviewAttemptId,
        code: 'session-id-missing',
        message: '宿主未返回子任务审查会话身份；不假定请求值已生效',
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
    if (created.readOnlyEnforced !== true) {
      await this.store.mutate((draft) => {
        const reviewAttempt = draft.attempts?.[reviewAttemptId]
        if (!reviewAttempt) return
        reviewAttempt.sessionId = actualSessionId
        reviewAttempt.workspaceId = created.workspaceId ?? null
        reviewAttempt.readOnlyEnforced = false
        reviewAttempt.error = { code: 'read-only-not-enforced', message: '宿主未确认审查会话 read-only 生效' }
      })
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: reviewAttemptId,
        code: 'read-only-not-enforced',
        message: '宿主未确认子任务实施审查会话的 read-only 沙箱生效；未投递审查请求',
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
    await this.store.mutate((draft) => {
      const reviewAttempt = draft.attempts?.[reviewAttemptId]
      if (!reviewAttempt) return
      reviewAttempt.sessionId = actualSessionId
      reviewAttempt.workspaceId = created.workspaceId ?? null
      reviewAttempt.readOnlyEnforced = true
    })

    const beforePrompt = await this.store.read()
    if (
      isStopFenced(beforePrompt.tasks?.[taskId]) ||
      currentStopEpoch(beforePrompt.tasks?.[taskId]) !== dispatchEpoch
    ) {
      return this.#abortSubtaskAfterStop({
        taskId,
        subtaskId,
        attemptId: reviewAttemptId,
        sessionId: actualSessionId,
      })
    }

    const stateNow = await this.store.read()
    const subtaskNow = stateNow.subtasks?.[subtaskId] ?? null
    const reviewNow = subtaskNow?.execution?.review ?? null
    const roundRecord = (reviewNow?.rounds ?? []).find((item) => item.round === round) ?? null
    const previousReview =
      round > 1 ? ((reviewNow?.rounds ?? []).find((item) => item.round === round - 1) ?? null) : null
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
            text: buildSubtaskReviewPrompt({
              description: task.description,
              taskId,
              subtaskId,
              workspace: subtaskNow?.workspace?.path ?? null,
              worktree,
              approval,
              plan: task.unifiedPlan ?? null,
              selfReport: roundRecord?.selfReport ?? null,
              objectiveVerification: roundRecord?.objectiveVerification ?? null,
              unverified: roundRecord?.unverified ?? [],
              round,
              maxReworks: this.maxReworks,
              previousReview,
            }),
          },
        ],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: reviewAttemptId,
        code: 'prompt-not-accepted',
        message: `宿主未接纳子任务实施审查请求：${String(promptError?.message ?? 'accepted=false')}`,
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }

    const dispatchedAt = this.clock.now()
    const messageId = this.ids.message()
    const committed = await this.store.mutate((draft) => {
      const target = draft.tasks?.[taskId]
      if (!target || isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      const reviewAttempt = draft.attempts?.[reviewAttemptId]
      if (reviewAttempt) {
        reviewAttempt.status = 'running'
        reviewAttempt.dispatchedAt = dispatchedAt
      }
      draft.messages[messageId] = {
        id: messageId,
        taskId,
        subtaskId,
        attemptId: reviewAttemptId,
        direction: 'outbound',
        kind: 'subtask-implementation-review-prompt',
        status: 'accepted',
        requestId,
        sessionId: actualSessionId,
        createdAt: dispatchedAt,
      }
      target.updatedAt = dispatchedAt
      return true
    })
    if (!committed) {
      return this.#abortSubtaskAfterStop({
        taskId,
        subtaskId,
        attemptId: reviewAttemptId,
        sessionId: actualSessionId,
      })
    }
    return { outcome: 'review_dispatched', taskId, subtaskId }
  }

  /**
   * 子任务实施审查回合结束：记录审查结论并决定通过 / 一轮自动返工 / 交回用户。
   * @param {object} attempt 子任务审查尝试
   * @param {{ finalText?: string }} payload
   */
  async onSubtaskReviewTurnEnd(attempt, payload = {}) {
    const taskId = attempt?.taskId ?? null
    const subtaskId = attempt?.subtaskId ?? null
    if (!nonEmptyString(taskId) || !nonEmptyString(subtaskId)) {
      return { outcome: 'ignored', reason: 'not-a-subtask' }
    }
    const claim = await this.store.mutate((draft) => {
      const task = draft.tasks?.[taskId] ?? null
      const target = draft.attempts?.[attempt.id]
      if (!task || !target) return { claimed: false, reason: 'attempt-not-running' }
      if (isStopFenced(task) || !isAttemptEpochCurrent(task, target)) return { claimed: false, reason: 'stopped' }
      if (target.kind !== 'review' || target.phase !== 'implementation') {
        return { claimed: false, reason: 'attempt-not-subtask-review' }
      }
      if (target.status !== 'running') return { claimed: false, reason: 'attempt-not-running' }
      target.status = 'processing'
      return { claimed: true }
    })
    if (!claim.claimed) {
      await this.#recordHistory({
        kind: claim.reason === 'stopped' ? 'late-subtask-review-after-stop' : 'duplicate-or-late-subtask-review',
        taskId,
        subtaskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId ?? null,
        requestId: attempt.requestId ?? null,
      })
      return { outcome: 'ignored', reason: claim.reason, taskId }
    }

    try {
      const state = await this.store.read()
      const task = state.tasks?.[taskId] ?? null
      const subtask = state.subtasks?.[subtaskId] ?? null
      const review = subtask?.execution?.review ?? null
      const roundRecord = (review?.rounds ?? []).find((item) => item.reviewAttemptId === attempt.id) ?? null
      if (!task || !subtask?.execution || !roundRecord) {
        await this.#markSubtaskAttention({
          taskId,
          subtaskId,
          attemptId: attempt.id,
          code: 'subtask-review-round-missing',
          message: '子任务审查轮次记录缺失；不补写审查结论',
        })
        return this.#refreshMaster(taskId, { at: this.clock.now() })
      }
      const finalText = typeof payload.finalText === 'string' ? payload.finalText : ''
      const parsed = parseReviewVerdict(finalText)
      if (!parsed.ok) {
        await this.#markSubtaskAttention({
          taskId,
          subtaskId,
          attemptId: attempt.id,
          code: parsed.code,
          message: parsed.message,
          attemptStatus: parsed.code === 'review-write-violation' ? 'read_only_violation' : 'failed',
        })
        return this.#refreshMaster(taskId, { at: this.clock.now() })
      }
      const verdict = parsed.verdict
      const round = roundRecord.round
      const decision = decideImplementationReviewOutcome({ verdict, round, maxReworks: this.maxReworks })
      const reviewId = this.ids.review()
      const at = this.clock.now()
      const reviewUnverified = reviewUnverifiedItems(verdict.unverified)
      const combinedUnverified = [...(roundRecord.unverified ?? []), ...reviewUnverified]

      await this.store.mutate((draft) => {
        const target = draft.tasks?.[taskId]
        const currentAttempt = draft.attempts?.[attempt.id]
        const currentSubtask = draft.subtasks?.[subtaskId]
        if (!target || !currentAttempt || !currentSubtask?.execution) return
        const current = currentSubtask.execution.review
        const record = current.rounds.find((item) => item.reviewAttemptId === attempt.id)
        if (!record) return
        currentAttempt.status = verdict.verdict
        currentAttempt.endedAt = at
        draft.reviews[reviewId] = {
          id: reviewId,
          taskId,
          subtaskId,
          attemptId: attempt.id,
          sessionId: attempt.sessionId,
          phase: 'implementation',
          round,
          forAttemptId: record.executionAttemptId,
          parentAttemptId: attempt.parentAttemptId ?? null,
          verdict: verdict.verdict,
          summary: verdict.summary,
          blocking: verdict.blocking,
          scopeExpansion: verdict.scopeExpansion === true,
          unverified: verdict.unverified,
          reviewedAt: at,
        }
        target.reviewIds.push(reviewId)
        record.reviewId = reviewId
        record.verdict = verdict.verdict
        record.blocking = verdict.blocking
        record.scopeExpansion = verdict.scopeExpansion === true
        record.reviewSummary = verdict.summary
        record.reviewedAt = at
        record.unverified = combinedUnverified
        target.updatedAt = at
        if (target.crossWorkspaceExecution) target.crossWorkspaceExecution.updatedAt = at

        if (decision.action === 'passed') {
          current.status = 'reviewed'
          currentSubtask.execution.status = SUBTASK_EXECUTION_STATUS.REVIEWED
          currentSubtask.execution.updatedAt = at
          this.#notifyEvent(draft, {
            taskId,
            subtaskId,
            attemptId: attempt.id,
            type: 'delivery',
            kind: 'subtask-implementation-review-passed',
            title: target.title,
            detail: `${workspaceName(currentSubtask.workspace?.path)}：${verdict.summary ?? ''}`,
            at,
          })
          return
        }
        if (decision.action === 'rework') {
          current.status = 'rework_pending'
          currentSubtask.execution.status = SUBTASK_EXECUTION_STATUS.REWORK_RUNNING
          currentSubtask.execution.updatedAt = at
          return
        }
        const attention = reviewAttention({ reason: decision.reason, blocking: verdict.blocking })
        current.status = 'needs_attention'
        currentSubtask.execution.status = SUBTASK_EXECUTION_STATUS.NEEDS_ATTENTION
        currentSubtask.execution.error = {
          code: attention.code,
          message: attention.message,
          at,
        }
        currentSubtask.execution.updatedAt = at
        this.#notifyEvent(draft, {
          taskId,
          subtaskId,
          attemptId: attempt.id,
          type: 'failure',
          kind: attention.code,
          title: target.title,
          detail: `${workspaceName(currentSubtask.workspace?.path)}：${attention.message}`,
          at,
        })
      })

      if (decision.action === 'passed') {
        return this.#refreshMaster(taskId, { at: this.clock.now() })
      }
      if (decision.action === 'rework') {
        return this.#dispatchSubtaskRework({ taskId, subtaskId, round, reviewId })
      }
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    } catch (error) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: attempt.id,
        code: 'subtask-review-processing-failed',
        message: `处理子任务审查结论失败：${String(error?.message ?? error)}`,
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
  }

  async #dispatchSubtaskRework({ taskId, subtaskId, round, reviewId }) {
    const state = await this.store.read()
    const task = state.tasks?.[taskId] ?? null
    if (!task) return { outcome: 'ignored', reason: 'unknown-task' }
    if (isStopFenced(task) || !isAttemptEpochCurrent(task, state.attempts?.[task.currentAttemptId])) {
      await this.#recordHistory({
        kind: 'subtask-rework-blocked-by-stop',
        taskId,
        subtaskId,
        summary: '停止后不自动返工',
      })
      return { outcome: 'ignored', reason: 'stopped', taskId }
    }
    const approval = findApproval(state, task)
    if (!approval) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: null,
        code: 'approval-required',
        message: '自动返工需要生效中的原批准；已停止自动派发，等待用户决定',
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
    const subtask = state.subtasks?.[subtaskId] ?? null
    const execution = subtask?.execution ?? null
    const sessionId = nonEmptyString(execution?.sessionId) ? execution.sessionId : ''
    const worktree = execution?.worktree ?? null
    if (!sessionId || !worktree || !nonEmptyString(worktree.path)) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: null,
        code: !worktree ? 'worktree-missing' : 'implementation-session-missing',
        message: !worktree ? '子任务没有 worktree，无法返工' : '找不到子任务原实施会话，无法把审查问题交回返工',
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
    const current = execution.review ?? null
    const record = current?.rounds?.find((item) => item.round === round) ?? null
    if (!record) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId: null,
        code: 'subtask-review-round-missing',
        message: '子任务审查轮次记录缺失，无法派发返工',
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }
    if (current.rework && current.rework.round === round) {
      return { outcome: 'ignored', reason: 'rework-already-dispatched', taskId, subtaskId }
    }
    const dispatchEpoch = currentStopEpoch(task)
    const attemptId = this.ids.attempt()
    const requestId = `${taskId}:${subtaskId}:rework:${round}`
    const at = this.clock.now()
    const createdAttempt = await this.store.mutate((draft) => {
      const target = draft.tasks?.[taskId]
      const currentSubtask = draft.subtasks?.[subtaskId]
      if (!target || !currentSubtask?.execution || isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) {
        return false
      }
      const review = currentSubtask.execution.review
      review.status = 'rework_running'
      review.rework = {
        round,
        attemptId,
        requestId,
        sessionId,
        reviewId,
        issues: record.blocking ?? [],
        maxRounds: this.maxReworks,
        createdAt: at,
        dispatchedAt: null,
      }
      currentSubtask.execution.status = SUBTASK_EXECUTION_STATUS.REWORK_RUNNING
      currentSubtask.execution.updatedAt = at
      target.currentAttemptId = attemptId
      target.attemptIds.push(attemptId)
      target.updatedAt = at
      if (target.crossWorkspaceExecution) {
        target.crossWorkspaceExecution.status = EXECUTION_STATUS.IMPLEMENTING
        target.crossWorkspaceExecution.updatedAt = at
      }
      draft.attempts[attemptId] = {
        id: attemptId,
        taskId,
        subtaskId,
        kind: 'implementation',
        phase: 'implementation',
        reworkRound: round,
        parentAttemptId: record.executionAttemptId ?? null,
        approvalId: approval.id,
        planVersion: approval.planVersion,
        status: 'dispatching',
        requestedSessionId: null,
        sessionId,
        workspaceId: null,
        sandboxMode: this.sandboxMode,
        sandboxEnforced: true,
        requestId,
        stopEpoch: dispatchEpoch,
        cwd: worktree.path,
        worktreePath: worktree.path,
        branch: worktree.branch,
        workspacePath: currentSubtask.workspace?.path ?? null,
        startedAt: at,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
      return true
    })
    if (!createdAttempt) {
      return { outcome: 'ignored', reason: 'stopped', taskId }
    }

    const beforePrompt = await this.store.read()
    if (
      isStopFenced(beforePrompt.tasks?.[taskId]) ||
      currentStopEpoch(beforePrompt.tasks?.[taskId]) !== dispatchEpoch
    ) {
      return this.#abortSubtaskAfterStop({ taskId, subtaskId, attemptId, sessionId })
    }

    let accepted = false
    let promptError = null
    try {
      const value = await this.gateway.prompt({
        sessionId,
        requestId,
        mode: 'queue',
        content: [
          {
            type: 'text',
            text: buildReworkPrompt({
              description: task.description,
              worktree,
              approval,
              issues: record.blocking ?? [],
              round,
              maxReworks: this.maxReworks,
            }),
          },
        ],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      await this.#markSubtaskAttention({
        taskId,
        subtaskId,
        attemptId,
        code: 'rework-prompt-not-accepted',
        message: `宿主未接纳子任务返工请求：${String(promptError?.message ?? 'accepted=false')}`,
      })
      return this.#refreshMaster(taskId, { at: this.clock.now() })
    }

    const dispatchedAt = this.clock.now()
    const messageId = this.ids.message()
    const committed = await this.store.mutate((draft) => {
      const target = draft.tasks?.[taskId]
      if (!target || isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      const currentAttempt = draft.attempts?.[attemptId]
      if (currentAttempt) {
        currentAttempt.status = 'running'
        currentAttempt.dispatchedAt = dispatchedAt
      }
      const rework = draft.subtasks?.[subtaskId]?.execution?.review?.rework ?? null
      if (rework) rework.dispatchedAt = dispatchedAt
      draft.messages[messageId] = {
        id: messageId,
        taskId,
        subtaskId,
        attemptId,
        direction: 'outbound',
        kind: 'subtask-implementation-rework-prompt',
        status: 'accepted',
        requestId,
        sessionId,
        createdAt: dispatchedAt,
      }
      target.updatedAt = dispatchedAt
      return true
    })
    if (!committed) {
      return this.#abortSubtaskAfterStop({ taskId, subtaskId, attemptId, sessionId })
    }
    return { outcome: 'rework_dispatched', taskId, subtaskId, attemptId }
  }

  // ---------------------------------------------------------------- 总任务汇总

  /**
   * 刷新总任务：失败子任务立即如实呈现（needs_attention，不判完成）；全部审查通过后
   * 触发联调验证（原子认领，避免并发重复验证）；仍在执行则保持 implementing/reviewing。
   */
  async #refreshMaster(taskId, { at = null } = {}) {
    const outcome = await this.store.mutate((draft) => {
      const task = draft.tasks?.[taskId] ?? null
      if (!task) return { status: 'task-missing', action: 'ignored' }
      if (isStopFenced(task)) return { status: 'stopped', action: 'ignored' }
      if (FINAL_MASTER_STATUSES.has(task.status)) return { status: task.status, action: 'ignored' }
      const execution = task.crossWorkspaceExecution ?? null
      if (!execution) return { status: task.status, action: 'ignored' }
      const now = at ?? this.clock.now()
      const entries = Object.values(execution.subtasks ?? {})
      const subtasks = entries
        .map((entry) => draft.subtasks?.[entry.subtaskId] ?? null)
        .filter(Boolean)
      const failedSubtasks = subtasks.filter((subtask) =>
        FAILED_SUBTASK_STATUSES.has(subtask.execution?.status),
      )
      const activeSubtasks = subtasks.filter((subtask) =>
        ACTIVE_SUBTASK_STATUSES.has(subtask.execution?.status),
      )
      const reviewedSubtasks = subtasks.filter(
        (subtask) => subtask.execution?.status === SUBTASK_EXECUTION_STATUS.REVIEWED,
      )
      execution.failed = failedSubtasks.map((subtask) => subtask.id)
      // 已成功 = 未被判定失败的其他子任务（可能仍在实施/审查中）；pending 单独给出。
      execution.succeeded = subtasks
        .filter((subtask) => !failedSubtasks.includes(subtask))
        .map((subtask) => subtask.id)
      execution.pending = activeSubtasks.map((subtask) => subtask.id)
      execution.updatedAt = now
      task.updatedAt = now

      if (failedSubtasks.length > 0) {
        const failures = failedSubtasks.map((subtask) => ({
          subtaskId: subtask.id,
          workspace: subtask.workspace?.path ?? null,
          code: subtask.execution?.error?.code ?? null,
          message: subtask.execution?.error?.message ?? null,
        }))
        const succeeded = subtasks
          .filter((subtask) => !failedSubtasks.includes(subtask))
          .map((subtask) => ({
            subtaskId: subtask.id,
            workspace: subtask.workspace?.path ?? null,
            status: subtask.execution?.status ?? null,
          }))
        execution.status = failedSubtasks.length === subtasks.length
          ? EXECUTION_STATUS.NEEDS_ATTENTION
          : EXECUTION_STATUS.PARTIAL_FAILURE
        task.status = 'needs_attention'
        task.attention = {
          code:
            failedSubtasks.length === subtasks.length
              ? 'all-subtasks-execution-failed'
              : 'cross-workspace-partial-failure',
          message:
            failedSubtasks.length === subtasks.length
              ? '全部子任务执行失败；没有可汇总的实施/审查结论，等待用户决定'
              : `部分子任务执行失败（${failedSubtasks.length}/${subtasks.length}）；不判完成、不自动回滚已完成部分，等待用户决定`,
          askedAt: now,
          details: { succeeded, failed: failures, pending: activeSubtasks.map((subtask) => subtask.id) },
        }
        this.#notifyEvent(draft, {
          taskId,
          type: 'failure',
          kind: task.attention.code,
          title: task.title,
          detail: task.attention.message,
          at: now,
        })
        return { status: 'needs_attention', action: 'partial_failure' }
      }

      if (activeSubtasks.length > 0) {
        const reviewing = activeSubtasks.some((subtask) =>
          REVIEWING_SUBTASK_STATUSES.has(subtask.execution?.status),
        )
        execution.status = reviewing ? EXECUTION_STATUS.REVIEWING : EXECUTION_STATUS.IMPLEMENTING
        if (task.status !== 'implementing') task.status = 'implementing'
        task.attention = null
        return { status: task.status, action: 'running' }
      }

      // 全部子任务有终态且无失败：全部审查通过才可进入联调验证。
      if (reviewedSubtasks.length !== subtasks.length || subtasks.length === 0) {
        execution.status = EXECUTION_STATUS.NEEDS_ATTENTION
        task.status = 'needs_attention'
        task.attention = {
          code: 'subtask-execution-incomplete',
          message: '子任务没有全部完成独立审查；不进入验收',
          askedAt: now,
        }
        return { status: 'needs_attention', action: 'partial_failure' }
      }
      if (execution.jointVerification?.status === 'passed' && task.status === 'reviewed') {
        return { status: 'reviewed', action: 'reviewed' }
      }
      if (execution.status === EXECUTION_STATUS.VERIFYING) {
        return { status: task.status, action: 'verifying' }
      }
      execution.status = EXECUTION_STATUS.VERIFYING
      task.updatedAt = now
      return { status: task.status, action: 'verify' }
    })

    if (outcome.action === 'verify') {
      return this.#runJointVerification(taskId)
    }
    return outcome
  }

  /**
   * 汇总联调证据：把各子任务 worktree/分支/审查结论交给注入的验证端口。
   * 端口缺失或验证未通过：如实进入 needs_attention，任务不进入 reviewed，验收被拒绝。
   */
  async #runJointVerification(taskId) {
    const state = await this.store.read()
    const task = state.tasks?.[taskId] ?? null
    if (!task || task.kind !== 'cross-workspace') return { outcome: 'ignored', taskId, status: 'task-missing' }
    const execution = task.crossWorkspaceExecution ?? null
    if (!execution) return { outcome: 'ignored', taskId, status: 'execution-missing' }
    if (isStopFenced(task)) return { outcome: 'ignored', taskId, reason: 'stopped', status: 'stopped' }
    const approval = findApproval(state, task)
    const port = resolveVerificationPort(this.verification)
    const at = this.clock.now()
    if (!port) {
      await this.store.mutate((draft) => {
        const target = draft.tasks?.[taskId]
        if (!target || isStopFenced(target)) return
        const targetExecution = target.crossWorkspaceExecution
        if (!targetExecution) return
        targetExecution.jointVerification = {
          status: 'unavailable',
          code: 'verification-port-missing',
          message: '未配置联调验证端口；无法汇总联调证据，不进入用户验收',
          evidence: [],
          verifiedAt: at,
        }
        targetExecution.status = EXECUTION_STATUS.NEEDS_ATTENTION
        targetExecution.updatedAt = at
        target.status = 'needs_attention'
        target.attention = {
          code: 'joint-verification-unavailable',
          message: '未配置联调验证端口；缺少联调证据不得验收，等待用户决定',
          askedAt: at,
        }
        target.updatedAt = at
        this.#notifyEvent(draft, {
          taskId,
          type: 'failure',
          kind: 'joint-verification-unavailable',
          title: target.title,
          detail: target.attention.message,
          at,
        })
      })
      return { outcome: 'attention_required', taskId, status: 'needs_attention', error: { code: 'verification-port-missing' } }
    }

    const request = {
      taskId,
      approvalId: approval?.id ?? null,
      planVersion: task.plan?.version ?? null,
      unifiedPlan: {
        version: task.unifiedPlan?.version ?? null,
        status: task.unifiedPlan?.status ?? null,
        dependencyOrder: [...(task.unifiedPlan?.dependencyOrder ?? [])],
      },
      subtasks: Object.values(execution.subtasks ?? {}).map((entry) => {
        const subtask = state.subtasks?.[entry.subtaskId] ?? null
        const facts = subtask?.execution ?? null
        const rounds = facts?.review?.rounds ?? []
        const latest = rounds.at(-1) ?? null
        return {
          subtaskId: entry.subtaskId,
          workspace: entry.workspace ?? subtask?.workspace?.path ?? null,
          worktree: facts?.worktree ? { ...facts.worktree } : null,
          executionAttemptId: latest?.executionAttemptId ?? null,
          sessionId: latest?.sessionId ?? null,
          review: latest
            ? {
                reviewId: latest.reviewId ?? null,
                reviewAttemptId: latest.reviewAttemptId ?? null,
                round: latest.round ?? null,
                verdict: latest.verdict ?? null,
                summary: latest.reviewSummary ?? null,
                objectiveStatus: latest.objectiveVerification?.status ?? null,
                diffFileCount: (latest.objectiveVerification?.files ?? []).length,
              }
            : null,
        }
      }),
    }
    let verifiedValue
    let verifyError = null
    try {
      verifiedValue = await port.verify(request)
    } catch (error) {
      verifyError = error
    }
    const verification = verifyError
      ? {
          passed: false,
          summary: null,
          evidence: [],
          code: 'joint-verification-error',
          message: `联调验证无法完成：${String(verifyError?.message ?? verifyError)}`,
        }
      : normalizeJointVerification(verifiedValue)
    const verifiedAt = this.clock.now()
    const finalStatus = await this.store.mutate((draft) => {
      const target = draft.tasks?.[taskId]
      if (!target || isStopFenced(target)) return 'stopped'
      const targetExecution = target.crossWorkspaceExecution
      if (!targetExecution) return 'execution-missing'
      targetExecution.jointVerification = {
        status: verification.passed ? 'passed' : 'failed',
        code: verification.code ?? null,
        message: verification.message ?? null,
        summary: verification.summary ?? null,
        evidence: verification.evidence ?? [],
        verifiedAt,
      }
      targetExecution.updatedAt = verifiedAt
      target.updatedAt = verifiedAt
      if (verification.passed) {
        targetExecution.status = EXECUTION_STATUS.REVIEWED
        target.status = 'reviewed'
        target.attention = null
        this.#notifyEvent(draft, {
          taskId,
          type: 'delivery',
          kind: 'cross-workspace-joint-verification-passed',
          title: target.title,
          detail: verification.summary ?? '各子任务独立审查通过且联调证据已汇总',
          at: verifiedAt,
        })
        return 'reviewed'
      }
      targetExecution.status = EXECUTION_STATUS.NEEDS_ATTENTION
      target.status = 'needs_attention'
      target.attention = {
        code: verification.code === 'verification-port-missing' ? 'joint-verification-unavailable' : 'joint-verification-failed',
        message:
          verification.message ??
          '联调验证未通过；缺少联调证据不得验收，等待用户决定',
        askedAt: verifiedAt,
        details: { evidenceCount: (verification.evidence ?? []).length },
      }
      this.#notifyEvent(draft, {
        taskId,
        type: 'failure',
        kind: target.attention.code,
        title: target.title,
        detail: target.attention.message,
        at: verifiedAt,
      })
      return 'needs_attention'
    })
    if (finalStatus === 'reviewed') return { outcome: 'review_ready', taskId, status: 'reviewed' }
    if (finalStatus === 'stopped') return { outcome: 'ignored', reason: 'stopped', taskId }
    return {
      outcome: 'attention_required',
      taskId,
      status: finalStatus,
      error: { code: verification.code ?? 'joint-verification-failed', message: verification.message ?? null },
    }
  }

  // ---------------------------------------------------------------- 用户验收

  /**
   * 总任务验收：只记录验收事实，绑定各子任务的实施尝试、审查轮次与联调证据。
   * 验收来源必须是宿主记录的真实用户动作（`kind:'acceptance'`），未注入 resolver 或校验
   * 失败一律 403 `acceptance-source-untrusted`，且在任何读取/写入验收事实之前拒绝。
   * 缺联调证据或子任务审查未全部通过时拒绝（不凭状态猜测）。
   * @param {string} taskId
   * @param {{ actionId?: string, note?: string | null }} [options]
   */
  async acceptResult(taskId, { actionId = null, note = null } = {}) {
    const id = requireTaskId(taskId)
    const grantedBy = await resolveUserActionSource({
      actionId,
      taskId: id,
      kind: ACCEPTANCE_ACTION_KIND,
      resolver: this.userActionResolver,
      code: 'acceptance-source-untrusted',
      message: '验收来源不可信',
    })
    const state = await this.store.read()
    const task = assertCrossWorkspace(requireTask(state, id))
    if (task.acceptance) {
      return { outcome: 'already_accepted', taskId: id, acceptanceId: task.acceptance.id ?? null }
    }
    const execution = task.crossWorkspaceExecution ?? null
    if (task.status !== 'reviewed') {
      throw new ConflictError('task-not-reviewable', '只有独立审查通过且联调证据已汇总的总任务可以验收', {
        details: {
          taskId: id,
          status: task.status,
          reason:
            execution?.jointVerification?.status && execution.jointVerification.status !== 'passed'
              ? 'joint-verification-missing'
              : null,
        },
      })
    }
    if (execution?.jointVerification?.status !== 'passed') {
      throw new ConflictError('cross-workspace-verification-missing', '缺少联调证据；总任务不得进入验收', {
        details: { taskId: id, jointVerification: execution?.jointVerification?.status ?? null },
      })
    }
    const entries = Object.values(execution.subtasks ?? {})
    if (entries.length === 0) {
      throw new ConflictError('acceptance-evidence-missing', '总任务没有可绑定的子任务执行记录；不能记录验收', {
        details: { taskId: id },
      })
    }
    const subtaskEvidence = []
    for (const entry of entries) {
      const subtask = state.subtasks?.[entry.subtaskId] ?? null
      const review = subtask?.execution?.review ?? null
      const rounds = review?.rounds ?? []
      const passed = [...rounds].reverse().find((round) => round.verdict === 'passed' && nonEmptyString(round.reviewId))
      if (!passed) {
        throw new ConflictError('acceptance-evidence-missing', '存在没有独立审查通过结论的子任务；不能记录验收', {
          details: { taskId: id, subtaskId: entry.subtaskId },
        })
      }
      subtaskEvidence.push({
        subtaskId: entry.subtaskId,
        workspace: entry.workspace ?? subtask?.workspace?.path ?? null,
        executionAttemptId: passed.executionAttemptId ?? null,
        reviewAttemptId: passed.reviewAttemptId ?? null,
        reviewId: passed.reviewId ?? null,
        reviewRound: Number.isInteger(passed.round) ? passed.round : null,
        worktree: subtask?.execution?.worktree ? { ...subtask.execution.worktree } : null,
      })
    }
    const at = this.clock.now()
    const acceptanceId = this.#newId('acceptance', 'acceptance')
    const acceptance = buildAcceptance({
      id: acceptanceId,
      task,
      evidence: { executionAttemptId: null, reviewAttemptId: null, reviewId: null, reviewRound: null },
      grantedBy,
      note,
      at,
      subtaskEvidence,
      jointVerification: {
        status: execution.jointVerification.status,
        verifiedAt: execution.jointVerification.verifiedAt ?? null,
        summary: execution.jointVerification.summary ?? null,
        evidenceCount: (execution.jointVerification.evidence ?? []).length,
      },
    })
    const recorded = await this.store.mutate((draft) => {
      const current = requireTask(draft, id)
      if (current.acceptance) return false
      if (current.status !== 'reviewed') return false
      current.acceptance = acceptance
      current.decision = { kind: 'accepted', by: acceptance.by, note: acceptance.note, at }
      current.attention = null
      current.status = 'accepted'
      current.updatedAt = at
      if (current.crossWorkspaceExecution) {
        current.crossWorkspaceExecution.status = EXECUTION_STATUS.ACCEPTED
        current.crossWorkspaceExecution.acceptedAt = at
        current.crossWorkspaceExecution.updatedAt = at
      }
      this.#history(draft, {
        kind: 'cross-workspace-result-accepted',
        taskId: id,
        at,
        summary: `用户验收跨工作区总任务结果；集成仍需单独批准（${entries.length} 个子任务）`,
      })
      return true
    })
    if (!recorded) {
      const next = await this.store.read()
      return { outcome: 'already_accepted', taskId: id, acceptanceId: next.tasks?.[id]?.acceptance?.id ?? null }
    }
    return { outcome: 'accepted', taskId: id, acceptanceId }
  }

  // ---------------------------------------------------------------- 串行集成

  /**
   * 单独的集成批准（跨工作区）：绑定验收、方案版本、逐子任务来源分支与可信用户动作；
   * 批准后按「仓库 + 目标分支」串行合并，每合并一个子任务后重新验证。
   * 明确拒绝 push / deploy / deleteRemoteBranch 等越界动作。
   * @param {string} taskId
   * @param {object} [input]
   */
  async approveIntegration(taskId, input = {}) {
    const id = requireTaskId(taskId)
    const request = normalizeIntegrationRequest(input)
    const state = await this.store.read()
    const task = assertCrossWorkspace(requireTask(state, id))
    if (task.status === 'completed' && task.integration?.status === 'completed') {
      return { outcome: 'already_integrated', taskId: id }
    }
    const previousApproval = this.#findIntegrationApprovalByAction(state, id, request.actionId)
    if (previousApproval) return this.#integrationReplayOutcome(task, id)
    if (task.status === 'integrating') {
      throw new ConflictError('integration-in-progress', '该任务已有进行中的集成；不重复合并', {
        details: { taskId: id, status: task.status, approvalId: task.activeIntegrationApprovalId ?? null },
      })
    }
    if (task.status !== 'accepted' && task.status !== 'integration_failed') {
      throw new ConflictError('task-not-accepted', '跨工作区集成需要先完成用户验收；验收不构成集成许可', {
        details: { taskId: id, status: task.status },
      })
    }
    if (!task.acceptance) {
      throw new ConflictError('acceptance-required', '跨工作区集成需要先记录用户验收事实', {
        details: { taskId: id },
      })
    }
    const execution = task.crossWorkspaceExecution ?? null
    const entries = Object.values(execution?.subtasks ?? {})
    if (entries.length === 0) {
      throw new ConflictError('integration-source-missing', '总任务没有可集成的子任务来源', {
        details: { taskId: id },
      })
    }
    const sources = []
    for (const entry of entries) {
      const subtask = state.subtasks?.[entry.subtaskId] ?? null
      const worktree = subtask?.execution?.worktree ?? null
      if (!worktree || !nonEmptyString(worktree.path) || !nonEmptyString(worktree.branch)) {
        throw new ConflictError('integration-source-missing', '子任务缺少 worktree 或来源分支，无法集成', {
          details: { taskId: id, subtaskId: entry.subtaskId },
        })
      }
      sources.push({
        subtaskId: entry.subtaskId,
        workspace: entry.workspace ?? subtask?.workspace?.path ?? null,
        repoPath: worktree.repoPath ?? null,
        branch: worktree.branch,
        baseCommit: worktree.baseCommit ?? null,
        worktreePath: worktree.path,
      })
    }
    const mergePortMissing = !this.git || typeof this.git.merge !== 'function'
    const verificationPort = resolveVerificationPort(this.verification)
    if (mergePortMissing || !verificationPort) {
      throw new HubError('integration-ports-missing', '未配置集成合并/联调验证端口；不执行无法确认结果的合并', {
        status: 500,
        details: {
          mergePort: mergePortMissing ? 'missing' : 'ok',
          verificationPort: verificationPort ? 'ok' : 'missing',
        },
      })
    }
    const grantedBy = await resolveUserActionSource({
      actionId: request.actionId,
      taskId: id,
      resolver: this.userActionResolver,
      kind: INTEGRATION_APPROVAL_KIND,
    })
    const at = this.clock.now()
    const approvalId = this.#newId('approval', 'approval')
    const target = { branch: request.targetBranch, commit: request.targetCommit ?? null }
    const approval = buildCrossWorkspaceIntegrationApproval({
      id: approvalId,
      task,
      acceptance: task.acceptance,
      request,
      target,
      sources,
      grantedBy: { kind: grantedBy.kind, actionId: grantedBy.actionId, actor: grantedBy.actor ?? null },
      at,
    })
    const run = {
      approvalId,
      status: 'queued',
      requestedAt: at,
      startedAt: null,
      endedAt: null,
      target: { ...target },
      subtasks: sources.map((source) => ({ ...source })),
      merge: null,
      verification: null,
      error: null,
    }
    const integrationSubtasks = sources.map((source) => ({
      subtaskId: source.subtaskId,
      workspace: source.workspace,
      repoPath: source.repoPath,
      sourceBranch: source.branch,
      baseCommit: source.baseCommit,
      worktreePath: source.worktreePath,
      status: 'queued',
      merge: null,
      verification: null,
      error: null,
      startedAt: null,
      endedAt: null,
    }))
    const recorded = await this.store.mutate((draft) => {
      const current = requireTask(draft, id)
      if (current.status === 'integrating') return false
      if (current.status !== 'accepted' && current.status !== 'integration_failed') return false
      if (this.#findIntegrationApprovalByAction(draft, id, request.actionId)) return false
      draft.approvals[approvalId] = approval
      current.integrationApprovalIds = Array.isArray(current.integrationApprovalIds)
        ? current.integrationApprovalIds
        : []
      current.integrationApprovalIds.push(approvalId)
      current.activeIntegrationApprovalId = approvalId
      current.integration = {
        scope: 'cross-workspace',
        status: 'queued',
        approvalId,
        target: { ...target },
        sources,
        subtasks: integrationSubtasks,
        runs: [...(current.integration?.runs ?? []), run],
        evidence: current.integration?.evidence ?? null,
        createdAt: current.integration?.createdAt ?? at,
        updatedAt: at,
        completedAt: null,
      }
      current.status = 'integrating'
      current.attention = null
      current.updatedAt = at
      if (current.crossWorkspaceExecution) {
        current.crossWorkspaceExecution.status = EXECUTION_STATUS.INTEGRATING
        current.crossWorkspaceExecution.updatedAt = at
      }
      this.#history(draft, {
        kind: 'cross-workspace-integration-requested',
        taskId: id,
        at,
        summary: `串行合入 ${sources.length} 个子任务分支 → ${target.branch}`,
      })
      return true
    })
    if (!recorded) {
      const next = await this.store.read()
      return this.#integrationReplayOutcome(next.tasks?.[id], id)
    }
    return this.#executeCrossWorkspaceIntegration({ taskId: id, approvalId })
  }

  async #executeCrossWorkspaceIntegration({ taskId, approvalId }) {
    const claimedAt = this.clock.now()
    const claimed = await this.store.mutate((draft) => {
      const task = draft.tasks?.[taskId]
      const integration = task?.integration
      if (!task || !integration) return false
      if (task.status !== 'integrating' || integration.approvalId !== approvalId) return false
      if (integration.status !== 'queued') return false
      integration.status = 'merging'
      integration.updatedAt = claimedAt
      const run = integration.runs?.find((item) => item.approvalId === approvalId) ?? null
      if (run) {
        run.status = 'merging'
        run.startedAt = claimedAt
      }
      task.updatedAt = claimedAt
      return true
    })
    if (!claimed) return { outcome: 'ignored', taskId, reason: 'integration-not-queued' }

    const state = await this.store.read()
    const task = state.tasks?.[taskId] ?? null
    const approval = state.approvals?.[approvalId] ?? null
    if (!task || !approval) {
      return this.#failIntegration(taskId, approvalId, {
        code: 'integration-approval-missing',
        message: '集成批准记录缺失；不执行合并',
        stage: 'approval',
      })
    }
    try {
      assertCrossWorkspaceIntegrationApprovalUsable(approval, task)
    } catch (error) {
      return this.#failIntegration(taskId, approvalId, {
        code: error?.code ?? 'integration-approval-expired',
        message: String(error?.message ?? error),
        stage: 'approval',
      })
    }

    const completedSteps = []
    for (const source of approval.sources ?? []) {
      const key = integrationTargetKey({ repoPath: source.repoPath, branch: approval.target.branch })
      let step
      try {
        step = await this.queue.run(key, () =>
          this.#mergeSubtask({ taskId, approvalId, source, approval }),
        )
      } catch (error) {
        step = {
          status: 'failed',
          error: {
            code: nonEmptyString(error?.code) ? error.code : 'integration-merge-failed',
            message: `合入子任务分支失败：${String(error?.message ?? error)}`,
          },
        }
      }
      completedSteps.push({ source, step })
      await this.#recordIntegrationStep({ taskId, approvalId, source, step })
    }

    const succeeded = completedSteps.filter((item) => item.step.status === 'completed')
    const failed = completedSteps.filter((item) => item.step.status !== 'completed')
    const finishedAt = this.clock.now()
    const finalStatus = await this.store.mutate((draft) => {
      const current = draft.tasks?.[taskId]
      const integration = current?.integration
      if (!current || !integration) return 'task-missing'
      if (integration.approvalId !== approvalId) return 'superseded'
      const run = integration.runs?.find((item) => item.approvalId === approvalId) ?? null
      if (succeeded.length === completedSteps.length && completedSteps.length > 0) {
        integration.status = 'completed'
        integration.completedAt = finishedAt
        integration.updatedAt = finishedAt
        integration.evidence = null
        if (run) {
          run.status = 'completed'
          run.endedAt = finishedAt
        }
        current.status = 'completed'
        current.completedAt = finishedAt
        current.attention = null
        current.updatedAt = finishedAt
        if (current.crossWorkspaceExecution) {
          current.crossWorkspaceExecution.status = EXECUTION_STATUS.COMPLETED
          current.crossWorkspaceExecution.updatedAt = finishedAt
        }
        this.#history(draft, {
          kind: 'cross-workspace-integration-completed',
          taskId,
          at: finishedAt,
          summary: `已串行合入 ${succeeded.length} 个子任务分支到 ${integration.target?.branch} 并通过逐次验证`,
        })
        this.#notifyEvent(draft, {
          taskId,
          type: 'delivery',
          kind: 'cross-workspace-integration-completed',
          title: current.title,
          detail: `已合入 ${succeeded.length} 个子任务分支到 ${integration.target?.branch} 并通过逐次验证`,
          at: finishedAt,
        })
        return 'completed'
      }
      const evidence = {
        approvalId,
        stage: 'integration',
        code: 'cross-workspace-integration-partial-failure',
        message: `集成部分成功（${succeeded.length}/${completedSteps.length}）；不宣称完成、不自动回滚已成功部分`,
        succeeded: succeeded.map((item) => ({
          subtaskId: item.source.subtaskId,
          workspace: item.source.workspace,
          merge: item.step.merge ?? null,
          verification: item.step.verification ?? null,
        })),
        failed: failed.map((item) => ({
          subtaskId: item.source.subtaskId,
          workspace: item.source.workspace,
          status: item.step.status,
          code: item.step.error?.code ?? null,
          message: item.step.error?.message ?? null,
          merge: item.step.merge ?? null,
          verification: item.step.verification ?? null,
        })),
        capturedAt: finishedAt,
      }
      integration.status = 'failed'
      integration.evidence = evidence
      integration.updatedAt = finishedAt
      if (run) {
        run.status = 'failed'
        run.endedAt = finishedAt
        run.error = { code: evidence.code, message: evidence.message }
      }
      current.status = 'integration_failed'
      current.attention = {
        code: 'cross-workspace-integration-partial-failure',
        message: evidence.message,
        askedAt: finishedAt,
        details: {
          approvalId,
          succeeded: evidence.succeeded.map((item) => item.subtaskId),
          failed: evidence.failed.map((item) => item.subtaskId),
        },
      }
      current.updatedAt = finishedAt
      if (current.crossWorkspaceExecution) {
        current.crossWorkspaceExecution.status = EXECUTION_STATUS.INTEGRATION_FAILED
        current.crossWorkspaceExecution.updatedAt = finishedAt
      }
      this.#history(draft, {
        kind: 'cross-workspace-integration-failed',
        taskId,
        at: finishedAt,
        summary: evidence.message,
      })
      this.#notifyEvent(draft, {
        taskId,
        type: 'failure',
        kind: evidence.code,
        title: current.title,
        detail: evidence.message,
        at: finishedAt,
      })
      return 'integration_failed'
    })

    if (finalStatus === 'completed') {
      return { outcome: 'integration_completed', taskId, approvalId }
    }
    if (finalStatus === 'task-missing' || finalStatus === 'superseded') {
      return { outcome: 'ignored', taskId, reason: finalStatus }
    }
    return {
      outcome: 'integration_failed',
      taskId,
      approvalId,
      error: { code: 'cross-workspace-integration-partial-failure', message: '集成部分成功；不宣称完成' },
    }
  }

  /** 合并一个子任务分支并用验证端口重新验证；只做本地合并，不 push/部署/删除分支。 */
  async #mergeSubtask({ taskId, approvalId, source, approval }) {
    const state = await this.store.read()
    const task = state.tasks?.[taskId] ?? null
    if (!task) return { status: 'failed', error: { code: 'task-not-found', message: `未知任务：${taskId}` } }
    try {
      assertCrossWorkspaceIntegrationApprovalUsable(approval, task)
    } catch (error) {
      return {
        status: 'failed',
        error: { code: error?.code ?? 'integration-approval-expired', message: String(error?.message ?? error) },
      }
    }
    await this.store.mutate((draft) => {
      const current = draft.tasks?.[taskId]
      const step = (current?.integration?.subtasks ?? []).find((item) => item.subtaskId === source.subtaskId)
      if (!step) return
      step.status = 'merging'
      step.startedAt = this.clock.now()
      current.updatedAt = step.startedAt
    })
    let mergeValue
    try {
      mergeValue = await this.git.merge({
        repoPath: source.repoPath,
        targetBranch: approval.target.branch,
        targetCommit: approval.target.commit ?? null,
        sourceBranch: source.branch,
        sourceCommit: source.baseCommit ?? null,
        worktreePath: source.worktreePath,
        taskId,
        approvalId,
        subtaskId: source.subtaskId,
      })
    } catch (error) {
      return {
        status: 'failed',
        error: {
          code: nonEmptyString(error?.code) ? error.code : 'integration-merge-failed',
          message: `合入子任务分支失败：${String(error?.message ?? error)}`,
        },
      }
    }
    const merge = normalizeMergeResult(mergeValue)
    if (merge.status !== 'merged') {
      return {
        status: merge.status === 'conflict' ? 'conflict' : 'failed',
        merge,
        error: {
          code: merge.status === 'conflict' ? 'integration-conflict' : 'integration-merge-failed',
          message:
            merge.message ??
            (merge.status === 'conflict'
              ? `合入 ${approval.target.branch} 产生冲突；未合并，等待用户决定`
              : '合入目标分支失败'),
        },
      }
    }
    const port = resolveVerificationPort(this.verification)
    if (!port) {
      return {
        status: 'failed',
        merge,
        error: { code: 'verification-port-missing', message: '未配置联调验证端口；无法确认合并结果' },
      }
    }
    let verificationValue
    let verificationError = null
    try {
      verificationValue = await port.verify({
        taskId,
        approvalId,
        subtaskId: source.subtaskId,
        workspace: source.workspace,
        worktree: {
          path: source.worktreePath,
          branch: source.branch,
          baseCommit: source.baseCommit,
        },
        target: { repoPath: source.repoPath, branch: approval.target.branch },
        merge: { ...merge },
      })
    } catch (error) {
      verificationError = error
    }
    if (verificationError) {
      return {
        status: 'failed',
        merge,
        error: {
          code: 'integration-verification-error',
          message: `合并后重新验证无法完成：${String(verificationError?.message ?? verificationError)}`,
        },
      }
    }
    const verification = normalizeVerification(verificationValue)
    if (!verification.passed) {
      return {
        status: 'failed',
        merge,
        verification,
        error: {
          code: 'integration-verification-failed',
          message: `合并后重新验证未通过：${verification.message ?? verification.code ?? '验证失败'}；不宣称完成`,
        },
      }
    }
    return { status: 'completed', merge, verification }
  }

  async #recordIntegrationStep({ taskId, approvalId, source, step }) {
    const at = this.clock.now()
    await this.store.mutate((draft) => {
      const current = draft.tasks?.[taskId]
      const integration = current?.integration
      if (!integration || integration.approvalId !== approvalId) return
      const target = (integration.subtasks ?? []).find((item) => item.subtaskId === source.subtaskId)
      if (target) {
        target.status = step.status
        target.merge = step.merge ?? null
        target.verification = step.verification ?? null
        target.error = step.error ?? null
        target.endedAt = at
      }
      const run = integration.runs?.find((item) => item.approvalId === approvalId) ?? null
      if (run) {
        run.subtasks = integration.subtasks.map((item) => ({ ...item }))
      }
      integration.updatedAt = at
      current.updatedAt = at
    })
  }

  async #failIntegration(taskId, approvalId, { code, message, stage = null, details = null }) {
    const at = this.clock.now()
    await this.store.mutate((draft) => {
      const task = draft.tasks?.[taskId]
      if (!task) return
      const integration = task.integration ?? null
      const run = integration?.runs?.find((item) => item.approvalId === approvalId) ?? null
      const evidence = {
        approvalId,
        stage,
        code,
        message,
        details: details ?? null,
        capturedAt: at,
      }
      if (integration) {
        integration.status = 'failed'
        integration.evidence = evidence
        integration.updatedAt = at
      }
      if (run) {
        run.status = 'failed'
        run.endedAt = at
        run.error = { code, message, stage }
      }
      task.status = 'integration_failed'
      task.attention = { code, message, askedAt: at, details: { approvalId, stage, ...(details ?? {}) } }
      task.updatedAt = at
      if (task.crossWorkspaceExecution) {
        task.crossWorkspaceExecution.status = EXECUTION_STATUS.INTEGRATION_FAILED
        task.crossWorkspaceExecution.updatedAt = at
      }
      this.#history(draft, { kind: 'cross-workspace-integration-failed', taskId, at, summary: `${code}: ${message}` })
      this.#notifyEvent(draft, { taskId, type: 'failure', kind: code, title: task.title, detail: message, at })
    })
    return { outcome: 'integration_failed', taskId, approvalId, error: { code, message } }
  }

  #integrationReplayOutcome(task, taskId) {
    if (task?.status === 'completed' && task.integration?.status === 'completed') {
      return { outcome: 'already_integrated', taskId }
    }
    if (task?.status === 'integration_failed') {
      return { outcome: 'integration_failed', taskId, error: task.attention ?? null }
    }
    return { outcome: 'integration_in_progress', taskId }
  }

  #findIntegrationApprovalByAction(state, taskId, actionId) {
    if (!nonEmptyString(actionId)) return null
    return (
      Object.values(state.approvals ?? {}).find(
        (approval) =>
          approval?.kind === INTEGRATION_APPROVAL_KIND &&
          approval.scope === 'cross-workspace' &&
          approval.taskId === taskId &&
          approval.grantedBy?.actionId === actionId.trim(),
      ) ?? null
    )
  }

  // ---------------------------------------------------------------- 内部工具

  #isExecutionActive(execution) {
    if (!execution || typeof execution !== 'object') return false
    return [
      EXECUTION_STATUS.DISPATCHING,
      EXECUTION_STATUS.IMPLEMENTING,
      EXECUTION_STATUS.REVIEWING,
      EXECUTION_STATUS.VERIFYING,
    ].includes(execution.status)
  }

  #normalizeWorkspaceScope(input = {}) {
    const list = []
    if (input.workspace !== undefined && input.workspace !== null) {
      if (!nonEmptyString(input.workspace)) {
        throw new BadRequestError('workspace-invalid', 'workspace 必须是非空路径', { details: { field: 'workspace' } })
      }
      list.push(input.workspace.trim())
    }
    if (input.workspaces !== undefined && input.workspaces !== null) {
      if (!Array.isArray(input.workspaces) || input.workspaces.some((item) => !nonEmptyString(item))) {
        throw new BadRequestError('workspaces-invalid', 'workspaces 必须是路径数组', { details: { field: 'workspaces' } })
      }
      list.push(...input.workspaces.map((item) => item.trim()))
    }
    return [...new Set(list)]
  }

  #normalizeSubtaskScope(input = {}, approvedSubtaskIds) {
    if (input.subtaskIds === undefined || input.subtaskIds === null) return null
    if (!Array.isArray(input.subtaskIds) || input.subtaskIds.some((item) => !nonEmptyString(item))) {
      throw new BadRequestError('subtask-ids-invalid', 'subtaskIds 必须是非空字符串数组', {
        details: { field: 'subtaskIds' },
      })
    }
    const requested = [...new Set(input.subtaskIds.map((item) => item.trim()))]
    const outside = requested.filter((id) => !approvedSubtaskIds.includes(id))
    if (outside.length > 0) {
      throw new HubError('approval-subtask-out-of-scope', '请求的子任务不在统一批准范围内；追加子任务需要重新批准', {
        status: 403,
        details: { subtaskIds: outside, approvedSubtaskIds },
      })
    }
    return requested
  }

  async #failSubtask({ taskId, subtaskId, attemptId, code, message, details = null, sessionId, attemptStatus = 'failed' }) {
    const at = this.clock.now()
    await this.store.mutate((draft) => {
      const task = draft.tasks?.[taskId]
      const attempt = attemptId ? draft.attempts?.[attemptId] : null
      const subtask = draft.subtasks?.[subtaskId]
      const fenced = isStopFenced(task)
      if (attempt) {
        if (sessionId !== undefined) attempt.sessionId = sessionId
        attempt.status = fenced ? 'stopped' : attemptStatus
        attempt.endedAt = at
        attempt.error = { code, message }
      }
      if (subtask?.execution) {
        subtask.execution.status = fenced ? SUBTASK_EXECUTION_STATUS.STOPPED : SUBTASK_EXECUTION_STATUS.FAILED
        subtask.execution.error = { code, message, at, ...(details ? { details } : {}) }
        subtask.execution.updatedAt = at
      }
      if (subtask) subtask.updatedAt = at
      if (!task) return
      task.updatedAt = at
      if (fenced) {
        appendHistory(draft, {
          id: this.#historyId(),
          kind: 'subtask-failure-ignored-after-stop',
          taskId,
          subtaskId,
          attemptId,
          at,
          summary: `${code}: ${message}`,
        })
        return
      }
      this.#notifyEvent(draft, {
        taskId,
        subtaskId,
        attemptId,
        type: 'failure',
        kind: code,
        title: task.title,
        detail: `${workspaceName(subtask?.workspace?.path)}：${message}`,
        at,
      })
    })
    return { outcome: 'subtask_failed', taskId, subtaskId, code }
  }

  async #markSubtaskAttention({
    taskId,
    subtaskId,
    attemptId,
    code,
    message,
    attemptStatus = 'failed',
  }) {
    const at = this.clock.now()
    let fenced = false
    await this.store.mutate((draft) => {
      const task = draft.tasks?.[taskId]
      fenced = isStopFenced(task)
      const attempt = attemptId ? draft.attempts?.[attemptId] : null
      const subtask = draft.subtasks?.[subtaskId]
      if (attempt) {
        attempt.status = fenced ? 'stopped' : attemptStatus
        attempt.endedAt = at
        attempt.error = { code, message }
      }
      if (subtask?.execution) {
        subtask.execution.status = fenced ? SUBTASK_EXECUTION_STATUS.STOPPED : SUBTASK_EXECUTION_STATUS.NEEDS_ATTENTION
        subtask.execution.error = { code, message, at }
        subtask.execution.updatedAt = at
      }
      if (!task) return
      task.updatedAt = at
      if (fenced) {
        appendHistory(draft, {
          id: this.#historyId(),
          kind: 'subtask-attention-ignored-after-stop',
          taskId,
          subtaskId,
          attemptId,
          at,
          summary: `${code}: ${message}`,
        })
        return
      }
      this.#notifyEvent(draft, {
        taskId,
        subtaskId,
        attemptId,
        type: 'failure',
        kind: code,
        title: task.title,
        detail: `${workspaceName(subtask?.workspace?.path)}：${message}`,
        at,
      })
    })
  }

  async #failSubtaskByState({ taskId, subtaskId, error }) {
    const state = await this.store.read()
    const subtask = state.subtasks?.[subtaskId] ?? null
    if (!subtask || !subtask.execution) return
    if (!ACTIVE_SUBTASK_STATUSES.has(subtask.execution.status)) return
    await this.#failSubtask({
      taskId,
      subtaskId,
      attemptId: subtask.execution.attemptId,
      code: 'subtask-implementation-dispatch-failed',
      message: `子任务实施派发异常：${String(error?.message ?? error)}`,
    })
  }

  /** 停止落在派发之后时的收口：只记录事实，不写“已进入实施”，不覆盖停止流程状态。 */
  async #abortSubtaskAfterStop({ taskId, subtaskId, attemptId, sessionId = null }) {
    if (sessionId && typeof this.gateway.cancelSession === 'function') {
      try {
        await this.gateway.cancelSession({ sessionId })
      } catch {
        // 取消结果由停止流程核实；这里只做尽力收口。
      }
    }
    const at = this.clock.now()
    await this.store.mutate((draft) => {
      const attempt = draft.attempts?.[attemptId]
      if (attempt && attempt.status !== 'stopped' && attempt.status !== 'stop_failed') {
        attempt.status = 'stopped'
        attempt.endedAt = at
        attempt.error = { code: 'dispatch-aborted-by-stop', message: '停止请求先于投递完成；未继续执行' }
      }
      const subtask = draft.subtasks?.[subtaskId]
      if (subtask?.execution) {
        subtask.execution.status = SUBTASK_EXECUTION_STATUS.STOPPED
        subtask.execution.updatedAt = at
      }
      appendHistory(draft, {
        id: this.#historyId(),
        kind: 'subtask-dispatch-aborted-by-stop',
        taskId,
        subtaskId,
        attemptId,
        sessionId,
        at,
        summary: '停止后未继续派发子任务实施/审查请求',
      })
    })
    return { outcome: 'ignored', reason: 'stopped', taskId, subtaskId }
  }

  async #recordHistory(fields) {
    const at = this.clock.now()
    await this.store.mutate((draft) => {
      appendHistory(draft, { id: this.#historyId(), at, ...fields })
    })
  }

  /** 同步写历史（调用方已在 store.mutate 事务内）。 */
  #history(draft, entry) {
    appendHistory(draft, { id: this.#historyId(), ...entry })
  }

  #historyId() {
    return typeof this.ids?.history === 'function' ? this.ids.history() : this.ids.message()
  }

  #newId(kind, fallbackPrefix) {
    const factory = this.ids?.[kind]
    if (typeof factory === 'function') return factory()
    return `${fallbackPrefix}-${Math.random().toString(36).slice(2, 12)}`
  }

  #notifyEvent(draft, event) {
    if (!this.notify) return
    try {
      this.notify(draft, event)
    } catch {
      // 通知是旁路事实：失败不回滚业务状态。
    }
  }
}
