/**
 * 实施协调：方案批准登记与「真正开始改代码」的进入流程（票 12）。
 *
 * 服务边界由 hub-service 暴露；本模块只处理实施阶段的状态与端口编排：
 * - `approvePlan`：记录绑定 plan_version / 工作区 / 范围 / 可信用户动作的批准，任务进入
 *   `approved`。**此阶段不创建 worktree、不调用 git、不创建实施会话。**
 * - `startImplementation`：显式「开始修改」动作，确认仓库身份/分支/基线提交/未提交修改
 *   处理方式 → 通过注入的 git 端口创建或复用任务 worktree 与分支 → 切换到受限实施会话，
 *   并记录分析会话 → 实施会话的交接原因。git 失败时不写「已创建」假状态。
 *
 * worktree 生命周期（创建/复用）只在这里发生；清理在 cleanup-service.js（票 16）、停止在
 * stop-service.js（票 13），均已实现，不在本模块重做。
 */
import { nonEmptyString } from './util/strings.js'
import { ConflictError, HubError, NotFoundError, ValidationError } from './errors.js'
import { pathKey } from './workspace.js'
import { buildImplementationPrompt } from './prompts.js'
import { planTaskWorktree } from './worktree.js'
import { recordNotification } from './notifications.js'
import { appendHistory } from './history.js'
import {
  assertDispatchAllowed,
  currentStopEpoch,
  isStopFenced,
} from './stop-epoch.js'
import {
  BASELINE_POLICIES,
  assertApprovalUsable,
  buildApproval,
  currentPlanVersion,
  findApproval,
  normalizeApprovalWorkspaces,
  normalizePlanVersion,
  normalizeScopeSummary,
  resolveUserActionSource,
} from './approval.js'

export const IMPLEMENTATION_SANDBOX_MODE = 'workspace-write'
const DEFAULT_HANDOFF_REASON = '方案获批后进入实施'
const MAX_TITLE = 60

/**
 * 路径比较键：兼容真实 git 在 Windows 上输出的 `C:/...` 与工作区记录的 `C:\...`，
 * 以及大小写与尾部斜杠。只用于「是不是同一个仓库根」的判断，不做任何写操作。
 */
function canonicalPathKey(value) {
  return pathKey(String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, ''))
}

function implementationTitle(title) {
  const text = `实施：${String(title ?? '')}`.trim()
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE)}…` : text
}

function requireTaskId(taskId) {
  if (!nonEmptyString(taskId)) {
    throw new BadRequestError('task-id-required', '需要 taskId', { details: { field: 'taskId' } })
  }
  return taskId.trim()
}

function requireTask(state, taskId) {
  const task = state.tasks[taskId]
  if (!task) throw new NotFoundError('task-not-found', `未知任务：${taskId}`)
  return task
}

export class ImplementationCoordinator {
  /**
   * @param {object} options
   * @param {object} options.store 任务存储（read/mutate）
   * @param {object} options.gateway 会话网关（createSession/prompt）
   * @param {object} options.clock 时钟
   * @param {object} options.ids 标识生成（task/attempt/session/message/approval）
   * @param {object | null} [options.git] git 端口（inspect/ensureWorktree）；批准阶段不需要
   * @param {string | null} [options.worktreeRoot] 任务 worktree 的父目录
   * @param {object | null} [options.userActionResolver] 宿主真实用户动作校验端口
   * @param {string} [options.sandboxMode] 受限实施会话的 sandbox 模式
   */
  constructor({
    store,
    gateway,
    clock,
    ids,
    git = null,
    worktreeRoot = null,
    userActionResolver = null,
    sandboxMode = IMPLEMENTATION_SANDBOX_MODE,
  } = {}) {
    if (!store) throw new Error('ImplementationCoordinator 需要任务存储（store）')
    if (!gateway) throw new Error('ImplementationCoordinator 需要会话网关（gateway）')
    this.store = store
    this.gateway = gateway
    this.clock = clock
    this.ids = ids
    this.git = git
    this.worktreeRoot = nonEmptyString(worktreeRoot) ? worktreeRoot.trim() : null
    this.userActionResolver = userActionResolver
    this.sandboxMode = nonEmptyString(sandboxMode) ? sandboxMode.trim() : IMPLEMENTATION_SANDBOX_MODE
  }

  // ---------------------------------------------------------------- 方案批准

  /**
   * 记录用户对具体方案版本的批准。不创建 worktree。
   * @param {string} taskId
   * @param {{ planVersion?: string, scopeSummary?: string, workspaces?: string[], actionId?: string, grantedBy?: object }} input
   */
  async approvePlan(taskId, input = {}) {
    const id = requireTaskId(taskId)
    const state = await this.store.read()
    const task = requireTask(state, id)
    // 停止栅栏：停止期间不得推进批准（恢复不改已有批准，也不新增）。
    assertDispatchAllowed(task, { action: 'approve-plan' })

    if (task.status === 'approved' || task.status === 'implementing') {
      throw new ConflictError('task-already-approved', '该任务已有生效中的批准', {
        details: { taskId: id, status: task.status },
      })
    }
    // 票 19：跨工作区总任务从统一方案就绪（plan_ready）进入批准，而不是单任务的分析审查状态。
    const crossWorkspace = task.kind === 'cross-workspace'
    if (crossWorkspace) {
      if (
        task.status === 'plan_incomplete' ||
        (task.unifiedPlan !== null && task.unifiedPlan !== undefined && task.unifiedPlan.status !== 'complete')
      ) {
        throw new ConflictError('plan-incomplete', '统一方案不完整（存在失败/阻断/越界依赖）；需用户先决定', {
          details: { taskId: id, planStatus: task.unifiedPlan?.status ?? null, status: task.status },
        })
      }
      if (task.status !== 'plan_ready') {
        throw new ConflictError('task-not-approvable', '只有统一方案已就绪的跨工作区总任务可以批准', {
          details: { taskId: id, status: task.status },
        })
      }
    } else if (task.status !== 'reviewed') {
      throw new ConflictError('task-not-approvable', '只有独立审查通过的任务可以批准实施方案', {
        details: { taskId: id, status: task.status },
      })
    }
    const planVersion = currentPlanVersion(task)
    if (!planVersion) {
      throw new ConflictError('plan-not-ready', '任务还没有可批准的具体方案版本', { details: { taskId: id } })
    }
    const requestedVersion = normalizePlanVersion(input.planVersion)
    if (requestedVersion !== planVersion) {
      throw new ConflictError('approval-plan-version-mismatch', '批准请求的方案版本不是当前方案版本', {
        details: { requestedPlanVersion: requestedVersion, currentPlanVersion: planVersion },
      })
    }
    const scopeSummary = normalizeScopeSummary(input.scopeSummary)
    const workspaces = normalizeApprovalWorkspaces(task, input.workspaces)
    // 总任务批准同时绑定统一方案里的子任务集合（契约 §3 subtask_ids）；
    // 只绑定落在本次批准工作区集合内的已报告子任务。
    const subtaskIds = crossWorkspace
      ? (task.unifiedPlan?.subtasks ?? [])
          .filter(
            (entry) =>
              entry.status === 'reported' &&
              workspaces.some((path) => pathKey(path) === pathKey(entry.workspace)),
          )
          .map((entry) => entry.subtaskId)
      : []
    const source = await resolveUserActionSource({
      actionId: input.actionId ?? input.grantedBy?.actionId,
      taskId: id,
      resolver: this.userActionResolver,
    })

    const approvalId = this.ids.approval()
    const at = this.clock.now()
    const approval = buildApproval({
      id: approvalId,
      task,
      planVersion,
      workspaces,
      subtaskIds,
      scopeSummary,
      source,
      at,
    })
    await this.store.mutate((current) => {
      const target = requireTask(current, id)
      current.approvals[approvalId] = approval
      target.approvalIds.push(approvalId)
      target.activeApprovalId = approvalId
      target.approval = { id: approvalId }
      target.status = 'approved'
      target.updatedAt = at
    })
    return { outcome: 'approved', approvalId }
  }

  // ---------------------------------------------------------------- 进入实施

  /**
   * 显式「开始修改」：校验批准 → 确认基线 → 创建/复用 worktree → 切换受限实施会话。
   *
   * 顺序保证：
   * - 批准校验（版本/来源/工作区/范围）在触碰 git 之前完成；
   * - 脏基线且未选择处理方式时只记录待决事实，不创建 worktree、不自动 stash/commit/copy；
   * - 非 Git 工作区在 inspect 后立即拒绝，任务保持可分析；
   * - git 失败只记录 `worktree-create-failed`，不写「已创建」事实；
   * - 会话创建/沙箱确认/投递失败只记录真实已完成的部分，任务进入 `needs_attention`。
   *
   * @param {string} taskId
   * @param {{ planVersion?: string, workspace?: string, scopeSummary?: string, baselinePolicy?: string, handoffReason?: string }} input
   */
  async startImplementation(taskId, input = {}) {
    const id = requireTaskId(taskId)
    const state = await this.store.read()
    const task = requireTask(state, id)
    // 停止栅栏优先于批准/状态判断：停止后禁止开始实施（票 13）。
    assertDispatchAllowed(task, { action: 'start-implementation' })
    // 票 20：跨工作区总任务由 hub-service 路由到跨工作区执行协调器；这里 fail closed，
    // 不能以单工作区 worktree 兜底（否则会丢失逐子任务 worktree/批准范围）。
    if (task.kind === 'cross-workspace') {
      throw new ConflictError(
        'cross-workspace-requires-hub-routing',
        '跨工作区实施必须经由中枢服务的跨工作区执行协调器；不能以单工作区 worktree 兜底',
        { details: { taskId: id, status: task.status } },
      )
    }
    const approval = findApproval(state, task)
    if (!approval) {
      throw new ConflictError('approval-required', '任务没有生效中的方案批准；需要用户先批准具体方案版本', {
        details: { taskId: id, status: task.status },
      })
    }
    if (task.status === 'implementing') {
      throw new ConflictError('already-implementing', '任务已进入实施；返工由后续票据处理', {
        details: { taskId: id, status: task.status },
      })
    }
    if (task.status !== 'approved') {
      throw new ConflictError('task-not-approved', '只有已批准方案的任务可以开始实施', {
        details: { taskId: id, status: task.status },
      })
    }
    const workspacePath = task.workspace?.path ?? null
    assertApprovalUsable(approval, {
      currentPlanVersion: currentPlanVersion(task),
      planVersion: input.planVersion ?? null,
      workspace: input.workspace ?? workspacePath,
      scopeSummary: input.scopeSummary ?? null,
    })
    if (!nonEmptyString(workspacePath)) {
      throw new ConflictError('workspace-required', '任务缺少工作区，无法创建任务 worktree', { details: { taskId: id } })
    }

    // 基线处理方式必须显式合法；不提供时由脏基线检查决定是否阻塞。
    const baselinePolicy = input.baselinePolicy === undefined ? null : input.baselinePolicy
    if (baselinePolicy !== null && !isBaselinePolicy(baselinePolicy)) {
      throw new ValidationError('baseline-policy-invalid', '不支持的基线处理方式', {
        details: { field: 'baselinePolicy', value: baselinePolicy, options: [...BASELINE_POLICIES] },
      })
    }
    if (!this.git || typeof this.git.inspect !== 'function' || typeof this.git.ensureWorktree !== 'function') {
      throw new HubError('git-port-missing', '未配置 git 端口，无法确认基线或创建 worktree', { status: 500 })
    }

    // 1) 确认仓库身份 / 分支 / 基线提交 / 未提交修改（只读）。
    const repo = await this.git.inspect(workspacePath)
    if (!repo || repo.isGit !== true) {
      throw new HubError('workspace-not-git', '工作区不是 Git 仓库，首版不进入实施；仍可继续只读分析', {
        status: 422,
        details: { workspace: workspacePath },
      })
    }
    if (!repo.root || canonicalPathKey(repo.root) !== canonicalPathKey(workspacePath)) {
      throw new HubError('workspace-not-git-root', '工作区不是 Git 仓库根目录；进入实施需要以仓库根为已批准工作区', {
        status: 422,
        details: { workspace: workspacePath, repoRoot: repo.root ?? null },
      })
    }

    // 2) 脏基线：不自动 stash / commit / copy，先让用户显式选择。
    const dirty = repo.dirty === true
    const changes = Array.isArray(repo.changes) ? repo.changes : []
    if (dirty && baselinePolicy === null) {
      const askedAt = this.clock.now()
      const baseline = {
        dirty: true,
        changes: structuredClone(changes),
        repoPath: repo.root,
        repoBranch: repo.branch ?? null,
        headCommit: repo.headCommit ?? null,
        pending: true,
        policy: null,
        options: [...BASELINE_POLICIES],
        askedAt,
      }
      await this.store.mutate((current) => {
        const target = requireTask(current, id)
        target.baseline = baseline
        target.updatedAt = askedAt
      })
      return { outcome: 'baseline_confirmation_required', taskId: id, baseline }
    }
    if (dirty && baselinePolicy === 'cancel') {
      const at = this.clock.now()
      await this.store.mutate((current) => {
        const target = requireTask(current, id)
        target.baseline = {
          dirty: true,
          changes: structuredClone(changes),
          repoPath: repo.root,
          repoBranch: repo.branch ?? null,
          headCommit: repo.headCommit ?? null,
          pending: false,
          policy: 'cancel',
          options: [...BASELINE_POLICIES],
          decidedAt: at,
        }
        target.updatedAt = at
      })
      return { outcome: 'implementation_cancelled', taskId: id }
    }

    // 3) 计算任务 worktree 落点（非 Git / 缺基线提交在这里兜底拒绝）。
    const plan = planTaskWorktree({ worktreeRoot: this.worktreeRoot, taskId: id, repo })

    const analysisAttempt =
      Object.values(state.attempts).find((attempt) => attempt.taskId === id && attempt.kind === 'analysis') ?? null
    const attemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    const requestId = `${id}:implementation:1`
    const attemptedAt = this.clock.now()

    const dispatchEpoch = await this.store.mutate((current) => {
      const target = requireTask(current, id)
      // 基线确认期间可能已收到停止请求：栅栏生效后不再创建尝试/会话。
      if (isStopFenced(target)) return null
      const epoch = currentStopEpoch(target)
      target.baseline = {
        dirty,
        changes: structuredClone(changes),
        repoPath: plan.repoPath,
        repoBranch: plan.repoBranch,
        headCommit: plan.baseCommit,
        pending: false,
        policy: baselinePolicy ?? 'head-only',
        options: [...BASELINE_POLICIES],
        confirmedAt: attemptedAt,
      }
      target.currentAttemptId = attemptId
      target.attemptIds.push(attemptId)
      target.updatedAt = attemptedAt
      current.attempts[attemptId] = {
        id: attemptId,
        taskId: id,
        kind: 'implementation',
        status: 'dispatching',
        parentAttemptId: analysisAttempt?.id ?? null,
        approvalId: approval.id,
        planVersion: approval.planVersion,
        reportIds: [...(target.reportIds ?? [])],
        requestedSessionId,
        sessionId: null,
        workspaceId: null,
        sandboxMode: this.sandboxMode,
        sandboxEnforced: null,
        requestId,
        stopEpoch: epoch,
        cwd: plan.worktreePath,
        worktreePath: plan.worktreePath,
        branch: plan.branch,
        startedAt: attemptedAt,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
      return epoch
    })
    if (dispatchEpoch === null) {
      return {
        outcome: 'dispatch_blocked_by_stop',
        taskId: id,
        error: { code: 'dispatch-blocked-by-stop', message: '任务处于停止状态；未创建实施尝试' },
      }
    }

    // 4) 创建或复用 worktree 与分支。失败只报事实，不写 created:true。
    let ensured
    try {
      ensured = await this.git.ensureWorktree({
        repoPath: plan.repoPath,
        worktreePath: plan.worktreePath,
        branch: plan.branch,
        baseCommit: plan.baseCommit,
      })
    } catch (error) {
      return this.#attention(id, attemptId, {
        code: 'worktree-create-failed',
        message: `创建任务 worktree 失败：${String(error?.message ?? error)}`,
        details: { worktreePath: plan.worktreePath, branch: plan.branch },
      })
    }
    const worktreePath = nonEmptyString(ensured?.path) ? ensured.path : plan.worktreePath
    const worktree = {
      path: worktreePath,
      branch: nonEmptyString(ensured?.branch) ? ensured.branch : plan.branch,
      baseCommit: nonEmptyString(ensured?.baseCommit) ? ensured.baseCommit : plan.baseCommit,
      repoPath: plan.repoPath,
      repoBranch: plan.repoBranch,
      created: ensured?.created === true,
      reused: ensured?.reused === true,
      dirtyAtStart: dirty,
      baselinePolicy: baselinePolicy ?? 'head-only',
      approvalId: approval.id,
      planVersion: approval.planVersion,
      createdAt: this.clock.now(),
    }
    await this.store.mutate((current) => {
      const target = requireTask(current, id)
      const attempt = current.attempts[attemptId]
      target.worktree = worktree
      attempt.worktreePath = worktreePath
      target.updatedAt = worktree.createdAt
    })

    // worktree 已真实创建后仍可能收到停止请求：此后不得再创建实施会话/投递请求。
    const afterWorktree = await this.store.read()
    if (
      isStopFenced(afterWorktree.tasks[id]) ||
      currentStopEpoch(afterWorktree.tasks[id]) !== dispatchEpoch
    ) {
      return this.#abortDispatchAfterStop({ taskId: id, attemptId, sessionId: null, requestId })
    }

    // 5) 切换到受限实施会话：cwd 只能是任务 worktree，sandbox 模式必须被宿主确认。
    let created
    try {
      created = await this.gateway.createSession({
        cwd: worktreePath,
        sessionId: requestedSessionId,
        title: implementationTitle(task.title),
        sandboxMode: this.sandboxMode,
      })
    } catch (error) {
      return this.#attention(id, attemptId, {
        code: 'implementation-session-create-failed',
        message: `创建实施会话失败：${String(error?.message ?? error)}`,
        details: { worktreePath },
      })
    }
    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      return this.#attention(id, attemptId, {
        code: 'session-id-missing',
        message: '宿主未返回实施会话身份；不假定请求值已生效',
      })
    }
    if (created.sandboxEnforced === false || created.readOnlyEnforced !== true) {
      await this.store.mutate((current) => {
        const attempt = current.attempts[attemptId]
        attempt.sessionId = actualSessionId
        attempt.workspaceId = created.workspaceId ?? null
        attempt.sandboxEnforced = false
        attempt.error = { code: 'implementation-sandbox-not-enforced', message: '宿主未确认 workspace-write 生效' }
      })
      return this.#attention(id, attemptId, {
        code: 'implementation-sandbox-not-enforced',
        message: '宿主未确认实施会话的 workspace-write 沙箱生效；未投递实施请求',
      })
    }
    await this.store.mutate((current) => {
      const attempt = current.attempts[attemptId]
      attempt.sessionId = actualSessionId
      attempt.workspaceId = created.workspaceId ?? null
      attempt.sandboxEnforced = true
    })

    // 停止可能落在 worktree/会话创建期间：投递前再核对栅栏与停止代次。
    const beforePrompt = await this.store.read()
    if (isStopFenced(beforePrompt.tasks[id]) || currentStopEpoch(beforePrompt.tasks[id]) !== dispatchEpoch) {
      return this.#abortDispatchAfterStop({
        taskId: id,
        attemptId,
        sessionId: actualSessionId,
        requestId,
      })
    }

    // 6) 投递实施提示：只带任务身份、批准范围与证据引用，不带完整转录。
    const handoffReason = nonEmptyString(input.handoffReason) ? input.handoffReason.trim() : DEFAULT_HANDOFF_REASON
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
            text: buildImplementationPrompt({
              description: task.description,
              workspace: workspacePath,
              worktree,
              approval,
              plan: task.plan ?? null,
            }),
          },
        ],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      return this.#attention(id, attemptId, {
        code: 'prompt-not-accepted',
        message: `宿主未接纳实施请求：${String(promptError?.message ?? 'accepted=false')}`,
        details: { sessionId: actualSessionId },
      })
    }

    const completedAt = this.clock.now()
    const messageId = this.ids.message()
    const committed = await this.store.mutate((current) => {
      const target = requireTask(current, id)
      // 停止落在投递在途时：不写“已进入实施”，交给停止流程核实与取消。
      if (isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      const attempt = current.attempts[attemptId]
      attempt.status = 'running'
      attempt.dispatchedAt = completedAt
      target.status = 'implementing'
      target.implementation = {
        attemptId,
        sessionId: actualSessionId,
        requestedSessionId,
        sandboxMode: this.sandboxMode,
        sandboxEnforced: true,
        approvalId: approval.id,
        planVersion: approval.planVersion,
        handoffReason,
        startedAt: completedAt,
      }
      target.handoffs.push({
        reason: handoffReason,
        at: completedAt,
        from: {
          kind: 'analysis',
          attemptId: analysisAttempt?.id ?? null,
          sessionId: analysisAttempt?.sessionId ?? null,
        },
        to: { kind: 'implementation', attemptId, sessionId: actualSessionId },
        approvalId: approval.id,
        planVersion: approval.planVersion,
      })
      target.updatedAt = completedAt
      current.messages[messageId] = {
        id: messageId,
        taskId: id,
        attemptId,
        direction: 'outbound',
        kind: 'implementation-prompt',
        status: 'accepted',
        requestId,
        sessionId: actualSessionId,
        createdAt: completedAt,
      }
      return true
    })
    if (!committed) {
      return this.#abortDispatchAfterStop({ taskId: id, attemptId, sessionId: actualSessionId, requestId })
    }

    return { outcome: 'implementation_started', taskId: id, worktreePath }
  }

  /**
   * 停止落在派发之后时的收口：取消刚创建的会话，把尝试标为已停止并记录历史；
   * 不写“已进入实施”，也不覆盖停止流程拥有的任务状态。
   */
  async #abortDispatchAfterStop({ taskId, attemptId, sessionId, requestId, at = this.clock.now() }) {
    if (sessionId && typeof this.gateway.cancelSession === 'function') {
      try {
        await this.gateway.cancelSession({ sessionId })
      } catch {
        // 取消结果由停止流程核实；这里只做尽力收口。
      }
    }
    await this.store.mutate((current) => {
      const attempt = current.attempts[attemptId]
      if (attempt && attempt.status !== 'stopped' && attempt.status !== 'stop_failed') {
        attempt.status = 'stopped'
        attempt.endedAt = at
        attempt.error = { code: 'dispatch-aborted-by-stop', message: '停止请求先于投递完成；未继续执行' }
      }
      appendHistory(current, {
        id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
        kind: 'dispatch-aborted-by-stop',
        taskId,
        attemptId,
        sessionId,
        requestId,
        at,
        summary: '停止后未继续派发实施请求',
      })
    })
    return {
      outcome: 'dispatch_blocked_by_stop',
      taskId,
      error: { code: 'dispatch-aborted-by-stop', message: '停止后未继续派发实施请求' },
    }
  }

  async #attention(taskId, attemptId, { code, message, details = null, attemptStatus = 'failed' }) {
    const at = this.clock.now()
    let fenced = false
    await this.store.mutate((current) => {
      const attempt = current.attempts[attemptId]
      const task = requireTask(current, taskId)
      fenced = isStopFenced(task)
      if (attempt) {
        attempt.status = fenced ? 'stopped' : attemptStatus
        attempt.endedAt = at
        attempt.error = { code, message }
      }
      if (fenced) {
        // 停止栅栏生效后不再改任务状态、不发失败通知：停止流程拥有任务状态。
        appendHistory(current, {
          id: typeof this.ids.history === 'function' ? this.ids.history() : this.ids.message(),
          kind: 'attention-ignored-after-stop',
          taskId,
          attemptId,
          at,
          summary: `${code}: ${message}`,
        })
        return
      }
      task.status = 'needs_attention'
      task.attention = { code, message, askedAt: at, ...(details ? { details } : {}) }
      task.updatedAt = at
      // 实施准入失败是关键事件：进入通知表，换会话后可恢复；合并窗口内同任务同类型只留一条。
      recordNotification(current, {
        id: typeof this.ids.notification === 'function' ? this.ids.notification() : undefined,
        taskId,
        attemptId,
        type: 'failure',
        kind: code,
        title: task.title,
        detail: message,
        at,
      })
    })
    return { outcome: 'attention_required', taskId, error: { code, message } }
  }
}

export function isBaselinePolicy(value) {
  return typeof value === 'string' && BASELINE_POLICIES.includes(value)
}
