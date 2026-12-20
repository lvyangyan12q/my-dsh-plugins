/**
 * 验收后的独立集成批准与串行集成执行（票 15）。
 *
 * 边界（执行契约 §2/§3/§7/§11）：
 * - `acceptResult` 只记录用户验收并进入 `accepted`，不合并、不代表集成许可；验收来源必须是
 *   宿主记录的真实用户动作（`kind:'acceptance'`），未注入/校验失败一律 403 fail closed；
 * - `approveIntegration` 是**单独**的批准：绑定任务验收、目标分支/提交范围与可信用户动作，
 *   未获批准绝不合并；批准不含 push / 部署 / 删除远程分支；
 * - 合并只调用注入的 git 端口 `merge`，合并后必须用注入的验证端口重新验证，通过才 `completed`；
 * - 同一集成目标（仓库 + 目标分支）上的合并/验证串行排队，不并发覆盖；
 * - 冲突/验证失败 → `integration_failed`，保留合并与验证证据并通知用户，不宣称完成、
 *   不自动回滚其他已合并任务；
 * - 重复验收/重复集成批准幂等，已合入的任务重复请求返回明确状态而不是重复合并。
 *
 * 清理在 cleanup-service.js（票 16，服务层在集成完成后按条件触发）；崩溃后的在途集成对账
 * （票 18）在 execution-reconciliation.js：只读核查目标分支后，确认已合并只补记事实并续跑
 * 合并后验证，确认未合并/无法确认一律不重复合并；队列是进程内设施，重启后由启动对账处理
 * （见 `resumeFromMergedEvidence`）。
 */
import { nonEmptyString } from './util/strings.js'
import { isDeepStrictEqual } from 'node:util'
import { appendHistory } from './history.js'
import { resolveUserActionSource, ACCEPTANCE_ACTION_KIND } from './approval.js'
import {
  BadRequestError,
  ConflictError,
  HubError,
  NotFoundError,
} from './errors.js'
import { pathKey } from './workspace.js'
import {
  analysisAcceptanceEvidence,
  buildAcceptance,
  isCodeTask,
} from './acceptance.js'
import { createSerialQueue, integrationTargetKey } from './integration-queue.js'
import { deriveResultAcceptanceBinding } from './result-acceptance-binding.js'
import { hubBindingOf, sameHubBinding } from './hub-binding.js'
import { currentStopEpoch, isStopFenced } from './stop-epoch.js'

export const INTEGRATION_APPROVAL_KIND = 'integration-approval'
export const TRUSTED_SOURCE_KIND = 'user-action'
export const INTEGRATION_APPROVAL_STATUS_QUEUED = 'queued'
export const INTEGRATION_APPROVAL_STATUS_MERGING = 'merging'
export const INTEGRATION_APPROVAL_STATUS_VERIFYING = 'verifying'
export const INTEGRATION_APPROVAL_STATUS_COMPLETED = 'completed'
export const INTEGRATION_APPROVAL_STATUS_FAILED = 'failed'

/** 集成批准不包含的动作：出现即拒绝，不静默忽略。 */
export const FORBIDDEN_INTEGRATION_ACTIONS = Object.freeze(['push', 'deploy', 'deleteRemoteBranch', 'force', 'remote'])
export const INTEGRATION_LIMITS = Object.freeze({ push: false, deploy: false, deleteRemoteBranch: false })
export const MAX_CONFLICTS = 50
const MAX_SUMMARY = 1000
const MAX_MESSAGE = 1000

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

function truncate(value, max) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function normalizeConflict(item) {
  if (typeof item === 'string') return { path: item.trim() }
  if (!item || typeof item !== 'object') return { path: null }
  return {
    path: nonEmptyString(item.path) ? item.path.trim().replace(/\\/g, '/') : null,
    message: truncate(item.message, 300),
  }
}

/**
 * 归一化合并端口结果：成功只保留合入事实，冲突保留冲突文件清单；其余按失败处理。
 * @param {object | null | undefined} value
 */
export function normalizeMergeResult(value) {
  if (!value || typeof value !== 'object') {
    return { status: 'failed', conflicts: [], message: '合并端口没有返回可判定的结果' }
  }
  const rawConflicts = Array.isArray(value.conflicts) ? value.conflicts : []
  const conflicts = rawConflicts.slice(0, MAX_CONFLICTS).map(normalizeConflict)
  if (value.status === 'conflict' || conflicts.length > 0) {
    return {
      status: 'conflict',
      conflicts,
      message: truncate(value.message, MAX_MESSAGE) ?? `合入目标分支产生 ${conflicts.length} 处冲突`,
    }
  }
  if (value.status === 'merged' || value.merged === true) {
    return {
      status: 'merged',
      commit: nonEmptyString(value.commit) ? value.commit.trim() : null,
      previousCommit: nonEmptyString(value.previousCommit) ? value.previousCommit.trim() : null,
      summary: truncate(value.summary, MAX_SUMMARY),
      conflicts: [],
    }
  }
  return {
    status: 'failed',
    conflicts,
    message: truncate(value.message, MAX_MESSAGE) ?? '合并端口返回失败',
    code: nonEmptyString(value.code) ? value.code.trim() : null,
  }
}

/**
 * 归一化验证端口结果：只有显式 `passed:true` / `status:'passed'` 才算通过。
 * @param {object | null | undefined} value
 */
export function normalizeVerification(value) {
  if (!value || typeof value !== 'object') {
    return {
      passed: false,
      summary: null,
      evidence: [],
      code: 'verification-unstructured',
      message: '验证端口没有返回可判定的结果',
    }
  }
  const passed = value.passed === true || value.status === 'passed'
  return {
    passed,
    summary: truncate(value.summary, MAX_SUMMARY),
    evidence: Array.isArray(value.evidence) ? structuredClone(value.evidence).slice(0, MAX_CONFLICTS) : [],
    code: nonEmptyString(value.code) ? value.code.trim() : null,
    message: truncate(value.message, MAX_MESSAGE),
  }
}

/** 验证端口可以是函数，也可以是带 `verify` 方法的对象。 */
function resolveVerificationPort(verification) {
  if (typeof verification === 'function') return { verify: verification }
  if (verification && typeof verification.verify === 'function') return verification
  return null
}

/**
 * 构造集成批准记录（未持久化）：绑定任务、验收、目标分支/提交范围、来源分支与可信用户动作。
 * 明确声明不含推送/部署/删除远程分支。
 */
export function buildIntegrationApproval({ id, task, acceptance, request, target, source, grantedBy, at }) {
  return {
    id,
    kind: INTEGRATION_APPROVAL_KIND,
    taskId: task.id,
    acceptanceId: acceptance.id,
    planVersion: task.plan?.version ?? null,
    workspaces: task.workspace?.path ? [task.workspace.path] : [],
    target: { ...target },
    source: { ...source },
    scopeSummary: `合入 ${source.branch} → ${target.branch}`,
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
 * 校验已记录的集成批准在合并前仍然有效：来源可信、验收未变、方案版本未变、
 * 任务 worktree（来源分支/基线）未变。任何变化都按过期处理（fail closed）。
 */
export function assertIntegrationApprovalUsable(approval, task) {
  if (!approval || approval.kind !== INTEGRATION_APPROVAL_KIND) {
    throw new ConflictError('integration-approval-missing', '任务没有生效中的集成批准；不得合并', {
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
  const currentPlanVersion = task?.plan?.version ?? null
  if ((approval.planVersion ?? null) !== currentPlanVersion) {
    throw new ConflictError('integration-approval-expired', '方案版本已变化；集成批准失效，需要重新批准', {
      details: { approvedPlanVersion: approval.planVersion ?? null, currentPlanVersion },
    })
  }
  if (!task?.acceptance || task.acceptance.id !== approval.acceptanceId) {
    throw new ConflictError('integration-approval-expired', '用户验收记录已变化；集成批准失效，需要重新批准', {
      details: { approvedAcceptanceId: approval.acceptanceId ?? null, currentAcceptanceId: task?.acceptance?.id ?? null },
    })
  }
  const worktree = task.worktree ?? null
  if (
    !worktree ||
    !nonEmptyString(worktree.branch) ||
    worktree.branch !== approval.source?.branch ||
    (worktree.baseCommit ?? null) !== (approval.source?.baseCommit ?? null)
  ) {
    throw new ConflictError('integration-approval-expired', '任务 worktree 或基线已变化；集成批准失效，需要重新批准', {
      details: {
        approvedSource: approval.source ?? null,
        currentSource: worktree ? { branch: worktree.branch ?? null, baseCommit: worktree.baseCommit ?? null } : null,
      },
    })
  }
  if (pathKey(approval.target?.repoPath ?? '') !== pathKey(worktree.repoPath ?? '') && worktree.repoPath) {
    throw new ConflictError('integration-approval-expired', '集成批准绑定的仓库与任务 worktree 不一致；按过期处理', {
      details: { approvedRepoPath: approval.target?.repoPath ?? null, currentRepoPath: worktree.repoPath },
    })
  }
  const integration = task?.integration ?? null
  const sameTarget =
    integration &&
    integration.approvalId === approval.id &&
    pathKey(integration.target?.repoPath ?? '') === pathKey(approval.target?.repoPath ?? '') &&
    integration.target?.branch === approval.target?.branch &&
    (integration.target?.commit ?? null) === (approval.target?.commit ?? null)
  if (!sameTarget) {
    throw new ConflictError('integration-approval-expired', '集成批准与任务当前待执行的集成目标不一致；按过期处理', {
      details: {
        approvedTarget: approval.target ?? null,
        currentTarget: integration?.target ?? null,
        currentApprovalId: integration?.approvalId ?? null,
      },
    })
  }
  return approval
}

/** 规范化集成批准请求（含拒绝 push/部署/删除远程分支等越界动作）。 */
export function normalizeIntegrationRequest(input = {}) {
  const forbidden = FORBIDDEN_INTEGRATION_ACTIONS.filter((key) => input?.[key] === true)
  if (forbidden.length > 0) {
    throw new BadRequestError('integration-action-out-of-scope', '集成批准不包含推送、部署或删除远程分支等动作', {
      details: { field: forbidden[0], forbidden },
    })
  }
  if (!nonEmptyString(input.targetBranch)) {
    throw new BadRequestError('integration-target-required', '集成批准需要目标分支（targetBranch）', {
      details: { field: 'targetBranch' },
    })
  }
  let targetCommit = null
  if (input.targetCommit !== undefined && input.targetCommit !== null) {
    if (!nonEmptyString(input.targetCommit)) {
      throw new BadRequestError('integration-target-commit-invalid', 'targetCommit 必须是非空字符串', {
        details: { field: 'targetCommit' },
      })
    }
    targetCommit = input.targetCommit.trim()
  }
  const actionId = nonEmptyString(input.actionId)
    ? input.actionId.trim()
    : nonEmptyString(input.grantedBy?.actionId)
      ? input.grantedBy.actionId.trim()
      : null
  return {
    targetBranch: input.targetBranch.trim(),
    targetCommit,
    actionId,
    note: input.note,
  }
}

export class IntegrationCoordinator {
  /**
   * @param {object} options
   * @param {object} options.store 任务存储
   * @param {object} options.clock 时钟
   * @param {object} options.ids 标识生成（需要 acceptance/approval/history/notification）
   * @param {object | null} [options.git] git 端口；需要 `merge({repoPath,targetBranch,targetCommit,sourceBranch,...})`
   * @param {object | Function | null} [options.verification] 合并后验证端口：`verify(request)`，fail closed
   * @param {object | null} [options.userActionResolver] 宿主真实用户动作校验端口
   * @param {Function | null} [options.notify] 关键事件通知端口：(stateDraft, event) => void
   * @param {object | null} [options.queue] 串行队列（缺省按目标串行的进程内队列）
   */
  constructor({
    store,
    clock,
    ids,
    git = null,
    verification = null,
    userActionResolver = null,
    resultAcceptanceResolver = null,
    notify = null,
    queue = null,
  } = {}) {
    if (!store) throw new Error('IntegrationCoordinator 需要任务存储（store）')
    this.store = store
    this.clock = clock
    this.ids = ids
    this.git = git
    this.verification = verification
    this.userActionResolver = userActionResolver
    this.resultAcceptanceResolver = resultAcceptanceResolver
    this.notify = typeof notify === 'function' ? notify : null
    this.queue = queue ?? createSerialQueue()
  }

  // ---------------------------------------------------------------- 用户验收

  /**
   * 记录用户验收。代码任务进入 `accepted`（仍需单独集成批准）；纯分析任务直接 `completed`。
   *
   * 代码任务（task-66）：只接受 **task-64 结果 binding + task-65 本地单次确认能力** 的组合。
   * - 业务来源 kind 仍是 `acceptance`（用户动作），但绑定种类是 `result-acceptance`；
   * - resolver 必须由服务构造时显式注入，调用参数不能携带 resolver；
   * - 代码任务旧裸 `actionId` 一律拒绝（`acceptance/binding-required`）；
   * - 消费后在同一 `store.mutate` 重新派生当前结果并核对精确 hubBinding/stop；
   * - mutate 抛错不能推断未登记：读回同一 binding 才认定 accepted，否则 unknown/needsVerification，
   *   不误报 accepted、不自动重试；
   * 纯分析任务保持既有行为（`resolveUserActionSource` + 直接写验收）。
   * @param {string} taskId
   * @param {{ actionId?: string, note?: string | null, expectedBinding?: object,
   *   expectedHubBinding?: object }} [options]
   */
  async acceptResult(taskId, options = {}) {
    const id = requireTaskId(taskId)
    if (options && typeof options === 'object' && (
      Object.prototype.hasOwnProperty.call(options, 'resolver')
      || Object.prototype.hasOwnProperty.call(options, 'resultAcceptanceResolver')
      || Object.prototype.hasOwnProperty.call(options, 'userActionResolver')
    )) {
      throw new BadRequestError('acceptance/resolver-forbidden', '验收 resolver 只能由服务构造时注入，不能由调用参数提供', {
        details: { field: 'resolver' },
      })
    }
    const state = await this.store.read()
    const task = requireTask(state, id)
    if (isCodeTask(task)) return this.#acceptCodeTaskResult(id, options, state)

    if (options?.expectedBinding || options?.expectedHubBinding) {
      throw new BadRequestError('acceptance/binding-not-applicable', '纯分析任务不接受结果 binding', {
        details: { taskId: id },
      })
    }
    const { actionId = null, note = null } = options ?? {}
    const grantedBy = await resolveUserActionSource({
      actionId,
      taskId: id,
      kind: ACCEPTANCE_ACTION_KIND,
      resolver: this.userActionResolver,
      code: 'acceptance-source-untrusted',
      message: '验收来源不可信',
    })
    const currentState = await this.store.read()
    const currentTask = requireTask(currentState, id)
    if (currentTask.acceptance) {
      return { outcome: 'already_accepted', taskId: id, acceptanceId: currentTask.acceptance.id ?? null }
    }
    if (currentTask.status !== 'reviewed') {
      throw new ConflictError('task-not-reviewable', '只有独立审查通过的任务可以验收', {
        details: { taskId: id, status: currentTask.status },
      })
    }

    const at = this.clock.now()
    const acceptanceId = this.#newId('acceptance', 'acceptance')
    const acceptance = buildAcceptance({
      id: acceptanceId,
      task: currentTask,
      evidence: analysisAcceptanceEvidence(currentState, currentTask),
      grantedBy,
      note,
      at,
    })

    const recorded = await this.store.mutate((draft) => {
      const current = requireTask(draft, id)
      if (current.acceptance) return false
      if (current.status !== 'reviewed') return false
      current.acceptance = acceptance
      current.decision = { kind: 'accepted', by: acceptance.by, note: acceptance.note, at }
      current.attention = null
      current.updatedAt = at
      this.#history(draft, {
        kind: 'result-accepted',
        taskId: id,
        at,
        summary: '用户验收分析结果',
      })
      current.status = 'completed'
      current.completedAt = at
      this.#notify(draft, {
        taskId: id,
        type: 'delivery',
        kind: 'result-accepted',
        title: current.title,
        detail: acceptance.note,
        at,
      })
      return true
    })
    if (!recorded) {
      // 并发验收：只保留第一份验收事实。
      const next = await this.store.read()
      return { outcome: 'already_accepted', taskId: id, acceptanceId: next.tasks[id]?.acceptance?.id ?? null }
    }
    return { outcome: 'completed', taskId: id, acceptanceId }
  }

  /**
   * 代码任务验收：task-64 binding + task-65 本地单次确认。
   * 消费前预检、消费后 mutate 内重派生；消费后写入失败必须显式失败。
   */
  async #acceptCodeTaskResult(id, options, state) {
    const { actionId = null, note = null, expectedBinding = null, expectedHubBinding = null } = options ?? {}
    if (
      !expectedBinding
      || typeof expectedBinding !== 'object'
      || !expectedHubBinding
      || typeof expectedHubBinding !== 'object'
      || !nonEmptyString(expectedHubBinding.sessionId)
    ) {
      throw new ConflictError('acceptance/binding-required', '代码任务验收需要 task-64 结果 binding 与中枢绑定；不接受裸 actionId', {
        details: { taskId: id },
      })
    }
    if (!nonEmptyString(actionId)) {
      throw new HubError('acceptance-source-untrusted', '验收来源不可信：缺少宿主记录的用户动作引用；模型文本不能作为授权', {
        status: 403,
        details: { reason: 'action-id-missing', taskId: id },
      })
    }
    const resolver = this.resultAcceptanceResolver
    if (!resolver || typeof resolver.consume !== 'function') {
      throw new HubError('acceptance-capability-unavailable', '未注入本地 result-acceptance 确认能力；代码任务验收 fail closed', {
        status: 403,
        details: { reason: 'resolver-missing', taskId: id },
      })
    }

    const task = requireTask(state, id)
    if (task.acceptance) {
      // 幂等快分支也必须使用与读回一致的精确归属：resultBinding/resultDigest +
      // 已记录 hubBinding + 当前 hubBinding 全部精确匹配，才允许 already_accepted。
      if (this.#acceptanceMatches(task.acceptance, expectedBinding, expectedHubBinding, state, id)) {
        return { outcome: 'already_accepted', taskId: id, acceptanceId: task.acceptance.id ?? null }
      }
      if (this.#acceptanceResultMatches(task.acceptance, expectedBinding)) {
        throw new ConflictError('hub/binding-changed', '任务已有该结果验收，但中枢绑定已变化；不重复验收', {
          details: { taskId: id, acceptanceId: task.acceptance.id ?? null },
        })
      }
      throw new ConflictError('acceptance/already-accepted-other-result', '任务已有另一份结果的验收记录；不覆盖', {
        details: { taskId: id, acceptanceId: task.acceptance.id ?? null },
      })
    }
    if (task.status !== 'reviewed') {
      throw new ConflictError('task-not-reviewable', '只有独立审查通过的任务可以验收', {
        details: { taskId: id, status: task.status },
      })
    }
    const derived = deriveResultAcceptanceBinding(state, id)
    if (!derived.ok) {
      throw new ConflictError(derived.code, derived.message, { details: derived.details ?? { taskId: id } })
    }
    if (!isDeepStrictEqual(derived.binding, expectedBinding)) {
      throw new ConflictError('acceptance/result-changed', '调用方确认的结果身份与当前持久化结果不一致', {
        details: { taskId: id },
      })
    }
    if (!sameHubBinding(hubBindingOf(state, id), expectedHubBinding)) {
      throw new ConflictError('hub/binding-changed', '任务中枢绑定在确认后发生变化；需要重新确认', {
        details: { taskId: id },
      })
    }
    if (isStopFenced(task) || currentStopEpoch(task) !== expectedBinding.stopEpoch) {
      throw new ConflictError('acceptance/stopped', '任务处于停止栅栏或停止代次已变化；不能验收', {
        details: { taskId: id },
      })
    }

    let consumed
    try {
      consumed = await resolver.consume({
        actionId: actionId.trim(),
        taskId: id,
        kind: expectedBinding.kind,
        binding: expectedBinding,
        hubSessionId: expectedHubBinding.sessionId,
        hubBinding: expectedHubBinding,
      })
    } catch (error) {
      throw new HubError('acceptance-source-untrusted', '验收来源校验失败；未记录验收', {
        status: 403,
        details: { reason: 'resolver-failed', taskId: id, actionConsumed: false },
      })
    }
    if (!consumed || consumed.ok !== true) {
      throw new HubError('acceptance-source-untrusted', '验收来源不可信；未记录验收', {
        status: 403,
        details: { reason: consumed?.reason ?? 'not-trusted', taskId: id, actionConsumed: false },
      })
    }
    if (consumed.binding && !isDeepStrictEqual(consumed.binding, expectedBinding)) {
      throw new HubError('acceptance/source-binding-mismatch', '确认能力返回的结果身份与请求不一致；未记录验收', {
        status: 403,
        details: { taskId: id, actionConsumed: true },
      })
    }

    const at = this.clock.now()
    const acceptanceId = this.#newId('acceptance', 'acceptance')
    let recorded = false
    let mutateError = null
    try {
      recorded = await this.store.mutate((draft) => {
        const current = requireTask(draft, id)
        if (current.acceptance) return false
        if (!isCodeTask(current) || current.status !== 'reviewed') return false
        if (isStopFenced(current) || currentStopEpoch(current) !== expectedBinding.stopEpoch) return false
        if (!sameHubBinding(hubBindingOf(draft, id), expectedHubBinding)) return false
        // 同一 mutate 内重新派生当前结果；任何字段变化都不写验收。
        const currentDerived = deriveResultAcceptanceBinding(draft, id)
        if (!currentDerived.ok || !isDeepStrictEqual(currentDerived.binding, expectedBinding)) return false
        const grantedBy = {
          kind: 'user-action',
          actionId: actionId.trim(),
          actor: nonEmptyString(consumed.actor) ? consumed.actor.trim() : null,
        }
        const acceptance = buildAcceptance({
          id: acceptanceId,
          task: current,
          evidence: {
            executionAttemptId: expectedBinding.implementationAttemptId,
            reviewAttemptId: expectedBinding.reviewAttemptId,
            reviewId: expectedBinding.reviewId,
            reviewRound: expectedBinding.reviewRound,
          },
          grantedBy,
          note,
          at,
        })
        // 额外保存冻结结果身份与确认时的 hubBinding，供重复验收/审计比较；不改 acceptance.js 既有字段。
        acceptance.resultBinding = structuredClone(expectedBinding)
        acceptance.resultDigest = expectedBinding.resultDigest
        acceptance.hubBinding = structuredClone(expectedHubBinding)
        current.acceptance = acceptance
        current.decision = { kind: 'accepted', by: acceptance.by, note: acceptance.note, at }
        current.attention = null
        current.updatedAt = at
        current.status = 'accepted'
        this.#history(draft, {
          kind: 'result-accepted',
          taskId: id,
          at,
          summary: '用户验收代码任务结果；集成仍需单独批准',
        })
        return true
      })
    } catch (error) {
      mutateError = error
    }

    if (mutateError) {
      // mutate 抛错可能发生在落盘之后：不能推断“未登记”，只能读回同 binding 才能认定。
      const recovered = await this.#readBackSameAcceptance(id, expectedBinding, expectedHubBinding)
      if (recovered) {
        return {
          outcome: 'accepted',
          taskId: id,
          acceptanceId: recovered.id ?? null,
          recoveredAfterWriteError: true,
        }
      }
      throw new HubError('acceptance/outcome-unknown', '确认已消费，但验收写入结果未知；读回未发现同 binding 验收，需要人工核实，不自动重试', {
        status: 500,
        details: {
          taskId: id,
          actionConsumed: true,
          needsVerification: true,
          cause: String(mutateError?.message ?? mutateError),
        },
      })
    }
    if (!recorded) {
      // mutate 内竞态：先读回；只有精确同 binding + 同 hubBinding 才可 already_accepted。
      let next = null
      try {
        next = await this.store.read()
      } catch {
        next = null
      }
      const existing = next?.tasks?.[id]?.acceptance ?? null
      if (existing) {
        if (this.#acceptanceMatches(existing, expectedBinding, expectedHubBinding, next, id)) {
          return { outcome: 'already_accepted', taskId: id, acceptanceId: existing.id ?? null }
        }
        if (this.#acceptanceResultMatches(existing, expectedBinding)) {
          throw new ConflictError('hub/binding-changed', '任务已有该结果验收，但中枢绑定已变化；不重复验收', {
            details: { taskId: id, acceptanceId: existing.id ?? null },
          })
        }
        throw new ConflictError('acceptance/already-accepted-other-result', '任务已有另一份结果的验收记录；不覆盖', {
          details: { taskId: id, acceptanceId: existing.id ?? null },
        })
      }
      throw new HubError('acceptance/outcome-unknown', '确认已消费但写入未确认；读回未发现同 binding 验收，需要人工核实，不自动重试', {
        status: 500,
        details: { taskId: id, actionConsumed: true, needsVerification: true },
      })
    }
    return { outcome: 'accepted', taskId: id, acceptanceId }
  }

  /** 验收记录是否精确对应同一结果身份（resultBinding + resultDigest）。 */
  #acceptanceResultMatches(acceptance, expectedBinding) {
    if (!acceptance || !expectedBinding) return false
    if (acceptance.resultDigest !== expectedBinding.resultDigest) return false
    if (!acceptance.resultBinding || !isDeepStrictEqual(acceptance.resultBinding, expectedBinding)) return false
    return true
  }

  /**
   * 幂等归属规则：结果身份、确认时记录的 hubBinding、当前任务 hubBinding 三者都精确一致，
   * 才允许 already_accepted；任何一项变化都不得复用旧验收记录。
   */
  #acceptanceMatches(acceptance, expectedBinding, expectedHubBinding, state, id) {
    if (!this.#acceptanceResultMatches(acceptance, expectedBinding)) return false
    if (!acceptance.hubBinding || !sameHubBinding(acceptance.hubBinding, expectedHubBinding)) return false
    return sameHubBinding(hubBindingOf(state, id), expectedHubBinding)
  }

  /**
   * 读回验收事实：只有同一冻结 binding（含 resultBinding/resultDigest）与同一记录 hubBinding
   * 才认定已登记；读失败或不存在/不一致都返回 null，由调用方按 unknown/needsVerification 处理。
   */
  async #readBackSameAcceptance(id, expectedBinding, expectedHubBinding) {
    let state
    try {
      state = await this.store.read()
    } catch {
      return null
    }
    const acceptance = state.tasks?.[id]?.acceptance ?? null
    if (!this.#acceptanceResultMatches(acceptance, expectedBinding)) return null
    if (!acceptance.hubBinding || !sameHubBinding(acceptance.hubBinding, expectedHubBinding)) return null
    return acceptance
  }

  // ---------------------------------------------------------------- 集成批准与会话

  /**
   * 单独批准集成：校验验收与可信用户动作后记录批准，并把「合并 + 合并后验证」交给串行队列。
   * @param {string} taskId
   * @param {{ targetBranch?: string, targetCommit?: string, actionId?: string, note?: string,
   *   push?: boolean, deploy?: boolean, deleteRemoteBranch?: boolean, force?: boolean, remote?: boolean }} input
   */
  async approveIntegration(taskId, input = {}) {
    const id = requireTaskId(taskId)
    const request = normalizeIntegrationRequest(input)
    const state = await this.store.read()
    const task = requireTask(state, id)

    if (task.status === 'completed' && task.integration?.status === INTEGRATION_APPROVAL_STATUS_COMPLETED) {
      return { outcome: 'already_integrated', taskId: id }
    }
    const previousApproval = this.#findApprovalByAction(state, id, request.actionId)
    if (previousApproval) {
      return this.#replayOutcome(task, id)
    }
    if (task.status === 'integrating') {
      throw new ConflictError('integration-in-progress', '该任务已有进行中的集成；不重复合并', {
        details: { taskId: id, status: task.status, approvalId: task.activeIntegrationApprovalId ?? null },
      })
    }
    if (task.status !== 'accepted' && task.status !== 'integration_failed') {
      throw new ConflictError('task-not-accepted', '集成需要先完成用户验收；验收不构成集成许可', {
        details: { taskId: id, status: task.status },
      })
    }

    const worktree = task.worktree ?? null
    if (!worktree || !nonEmptyString(worktree.path) || !nonEmptyString(worktree.branch)) {
      throw new ConflictError('integration-source-missing', '任务缺少 worktree 或来源分支，无法集成', {
        details: { taskId: id, worktreePath: worktree?.path ?? null },
      })
    }
    const repoPath = nonEmptyString(worktree.repoPath) ? worktree.repoPath : task.workspace?.path ?? null
    if (!nonEmptyString(repoPath)) {
      throw new ConflictError('workspace-required', '任务缺少仓库路径，无法集成', { details: { taskId: id } })
    }
    if (request.targetBranch === worktree.branch) {
      throw new BadRequestError('integration-target-invalid', '目标分支不能等于任务的来源分支', {
        details: { field: 'targetBranch', targetBranch: request.targetBranch },
      })
    }
    const mergePortMissing = !this.git || typeof this.git.merge !== 'function'
    const verificationPort = resolveVerificationPort(this.verification)
    if (mergePortMissing || !verificationPort) {
      throw new HubError(
        'integration-ports-missing',
        '未配置集成合并/验证端口；不执行无法确认结果的合并',
        {
          status: 500,
          details: {
            mergePort: mergePortMissing ? 'missing' : 'ok',
            verificationPort: verificationPort ? 'ok' : 'missing',
          },
        },
      )
    }

    const grantedBy = await resolveUserActionSource({
      actionId: request.actionId,
      taskId: id,
      resolver: this.userActionResolver,
      kind: INTEGRATION_APPROVAL_KIND,
    })
    const at = this.clock.now()
    const approvalId = this.#newId('approval', 'approval')
    const target = { repoPath, branch: request.targetBranch, commit: request.targetCommit ?? null }
    const source = {
      branch: worktree.branch,
      baseCommit: worktree.baseCommit ?? null,
      worktreePath: worktree.path,
      commit: null,
    }
    const approval = buildIntegrationApproval({
      id: approvalId,
      task,
      acceptance: task.acceptance,
      request,
      target,
      source,
      grantedBy: { kind: grantedBy.kind, actionId: grantedBy.actionId, actor: grantedBy.actor ?? null },
      at,
    })
    const run = {
      approvalId,
      status: INTEGRATION_APPROVAL_STATUS_QUEUED,
      requestedAt: at,
      startedAt: null,
      endedAt: null,
      target: { ...target },
      source: { ...source },
      merge: null,
      verification: null,
      error: null,
    }

    const recorded = await this.store.mutate((draft) => {
      const current = requireTask(draft, id)
      if (current.status === 'integrating') return false
      if (current.status !== 'accepted' && current.status !== 'integration_failed') return false
      if (this.#findApprovalByAction(draft, id, request.actionId)) return false
      draft.approvals[approvalId] = approval
      current.integrationApprovalIds = Array.isArray(current.integrationApprovalIds)
        ? current.integrationApprovalIds
        : []
      current.integrationApprovalIds.push(approvalId)
      current.activeIntegrationApprovalId = approvalId
      current.integration = {
        status: INTEGRATION_APPROVAL_STATUS_QUEUED,
        approvalId,
        target: { ...target },
        source: { ...source },
        runs: [...(current.integration?.runs ?? []), run],
        evidence: current.integration?.evidence ?? null,
        createdAt: current.integration?.createdAt ?? at,
        updatedAt: at,
        completedAt: null,
      }
      current.status = 'integrating'
      current.attention = null
      current.updatedAt = at
      this.#history(draft, {
        kind: 'integration-requested',
        taskId: id,
        at,
        summary: `合入 ${source.branch} → ${target.branch}`,
      })
      return true
    })

    if (!recorded) {
      const next = await this.store.read()
      return this.#replayOutcome(next.tasks[id], id)
    }
    return this.#enqueue({ taskId: id, approvalId, target })
  }

  // ---------------------------------------------------------------- 内部

  async #enqueue({ taskId, approvalId, target }) {
    const key = integrationTargetKey({ repoPath: target.repoPath, branch: target.branch })
    try {
      return await this.queue.run(key, () => this.#runIntegration({ taskId, approvalId }))
    } catch (error) {
      // 非端口错误（如存储失败）也尽量落失败证据，避免任务永久停在 integrating。
      try {
        return await this.#fail(taskId, approvalId, {
          code: error?.code ?? 'integration-internal-error',
          message: `集成执行失败：${String(error?.message ?? error)}`,
          stage: 'internal',
        })
      } catch {
        throw error
      }
    }
  }

  async #runIntegration({ taskId, approvalId }) {
    const claimedAt = this.clock.now()
    const claimed = await this.store.mutate((draft) => {
      const task = draft.tasks?.[taskId]
      const integration = task?.integration
      if (!task || !integration) return false
      if (task.status !== 'integrating' || integration.approvalId !== approvalId) return false
      if (integration.status !== INTEGRATION_APPROVAL_STATUS_QUEUED) return false
      integration.status = INTEGRATION_APPROVAL_STATUS_MERGING
      integration.updatedAt = claimedAt
      const run = integration.runs?.find((item) => item.approvalId === approvalId) ?? null
      if (run) {
        run.status = INTEGRATION_APPROVAL_STATUS_MERGING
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
      return this.#fail(taskId, approvalId, {
        code: 'integration-approval-missing',
        message: '集成批准记录缺失；不执行合并',
        stage: 'approval',
      })
    }
    try {
      assertIntegrationApprovalUsable(approval, task)
    } catch (error) {
      return this.#fail(taskId, approvalId, {
        code: error?.code ?? 'integration-approval-expired',
        message: String(error?.message ?? error),
        stage: 'approval',
      })
    }

    let mergeValue
    try {
      mergeValue = await this.git.merge({
        repoPath: approval.target.repoPath,
        targetBranch: approval.target.branch,
        targetCommit: approval.target.commit ?? null,
        sourceBranch: approval.source.branch,
        sourceCommit: approval.source.baseCommit ?? null,
        worktreePath: approval.source.worktreePath ?? null,
        taskId,
        approvalId,
      })
    } catch (error) {
      return this.#fail(taskId, approvalId, {
        code: nonEmptyString(error?.code) ? error.code : 'integration-merge-failed',
        message: `合入目标分支失败：${String(error?.message ?? error)}`,
        stage: 'merge',
        details: error?.details ?? null,
      })
    }

    const merge = normalizeMergeResult(mergeValue)
    const mergedAt = this.clock.now()
    await this.store.mutate((draft) => {
      const current = draft.tasks?.[taskId]
      const integration = current?.integration
      if (!integration || integration.approvalId !== approvalId) return
      integration.merge = merge
      integration.status = merge.status === 'merged' ? INTEGRATION_APPROVAL_STATUS_VERIFYING : INTEGRATION_APPROVAL_STATUS_FAILED
      integration.updatedAt = mergedAt
      const run = integration.runs?.find((item) => item.approvalId === approvalId) ?? null
      if (run) {
        run.merge = merge
        run.status = integration.status
      }
      current.updatedAt = mergedAt
    })
    if (merge.status !== 'merged') {
      if (merge.status === 'conflict') {
        return this.#fail(taskId, approvalId, {
          code: 'integration-conflict',
          message: `合入 ${approval.target.branch} 产生冲突（${merge.conflicts.length} 处）；未合并，等待用户决定`,
          stage: 'merge',
          merge,
        })
      }
      return this.#fail(taskId, approvalId, {
        code: 'integration-merge-failed',
        message: merge.message ?? '合入目标分支失败',
        stage: 'merge',
        merge,
      })
    }

    let verificationValue
    try {
      verificationValue = await resolveVerificationPort(this.verification).verify({
        taskId,
        approvalId,
        worktree: {
          path: approval.source.worktreePath ?? null,
          branch: approval.source.branch,
          baseCommit: approval.source.baseCommit ?? null,
        },
        target: { ...approval.target },
        source: { ...approval.source },
        merge: { ...merge },
      })
    } catch (error) {
      return this.#fail(taskId, approvalId, {
        code: 'integration-verification-error',
        message: `合并后验证无法完成：${String(error?.message ?? error)}`,
        stage: 'verification',
        merge,
      })
    }

    const verification = normalizeVerification(verificationValue)
    if (!verification.passed) {
      return this.#fail(taskId, approvalId, {
        code: 'integration-verification-failed',
        message: `合并后重新验证未通过：${verification.message ?? verification.code ?? '验证失败'}；不宣称完成`,
        stage: 'verification',
        merge,
        verification,
      })
    }

    const completedAt = this.clock.now()
    const completed = await this.#complete({ taskId, approvalId, merge, verification, at: completedAt })
    if (!completed) return { outcome: 'ignored', taskId, reason: 'integration-not-running' }
    return { outcome: 'integration_completed', taskId, approvalId, merge, verification }
  }

  /**
   * 记录「合并已完成且合并后验证通过」的终态（合并成功后由本协调器与票 18 对账共用）。
   * 幂等守卫：只有当前仍指向该批准、任务仍为 `integrating` 时才写入。
   */
  async #complete({ taskId, approvalId, merge, verification, at }) {
    const completedAt = at ?? this.clock.now()
    return this.store.mutate((draft) => {
      const current = draft.tasks?.[taskId]
      const integration = current?.integration
      if (!current || !integration) return false
      if (integration.approvalId !== approvalId || current.status !== 'integrating') return false
      integration.status = INTEGRATION_APPROVAL_STATUS_COMPLETED
      integration.completedAt = completedAt
      integration.updatedAt = completedAt
      integration.verification = verification
      // 成功后清空顶层失败证据；历史失败证据仍保留在 runs 里供审计。
      integration.evidence = null
      const run = integration.runs?.find((item) => item.approvalId === approvalId) ?? null
      if (run) {
        run.verification = verification
        run.status = INTEGRATION_APPROVAL_STATUS_COMPLETED
        run.endedAt = completedAt
      }
      current.status = 'completed'
      current.completedAt = completedAt
      current.attention = null
      current.updatedAt = completedAt
      this.#history(draft, {
        kind: 'integration-completed',
        taskId,
        at: completedAt,
        summary: `已合入 ${integration.target?.branch ?? '目标分支'} 并通过集成后验证`,
      })
      this.#notify(draft, {
        taskId,
        type: 'delivery',
        kind: 'integration-completed',
        title: current.title,
        detail: `已合入 ${integration.target?.branch ?? '目标分支'} 并通过集成后验证`,
        at: completedAt,
      })
      return true
    })
  }

  /**
   * 票 18：执行对账只读确认「合并已发生」后补记合并事实并续跑合并后验证。
   *
   * 边界：
   * - **不重复合并**：合并事实只来自对账的只读证据（或已落盘的合并记录）；
   * - 验证事实已通过时直接补记完成，不重复跑验证；验证未通过按既有失败语义记录；
   * - 批准有效性仍按合并前口径校验（目标/验收/方案版本/worktree 未变），否则 fail closed；
   * - 只在任务仍为 `integrating` 且当前批准匹配时生效，否则返回 `ignored`。
   * @param {{ taskId: string, approvalId?: string | null, merge?: object | null, verification?: object | null }} input
   */
  async resumeFromMergedEvidence({ taskId, approvalId = null, merge = null, verification = null } = {}) {
    const id = requireTaskId(taskId)
    const state = await this.store.read()
    const task = requireTask(state, id)
    if (task.status === 'completed') return { outcome: 'already_integrated', taskId: id }
    const integration = task.integration ?? null
    if (!integration || integration.approvalId !== (approvalId ?? integration.approvalId)) {
      return { outcome: 'ignored', taskId: id, reason: 'integration-not-current' }
    }
    if (task.status !== 'integrating') return { outcome: 'ignored', taskId: id, reason: 'task-not-integrating' }
    if (
      integration.status !== INTEGRATION_APPROVAL_STATUS_MERGING &&
      integration.status !== INTEGRATION_APPROVAL_STATUS_VERIFYING
    ) {
      return { outcome: 'ignored', taskId: id, reason: 'integration-not-merge-pending' }
    }
    const approval = state.approvals?.[integration.approvalId] ?? null
    if (!approval) {
      return this.#fail(id, integration.approvalId, {
        code: 'integration-approval-missing',
        message: '集成批准记录缺失；不执行合并后验证',
        stage: 'approval',
      })
    }
    try {
      assertIntegrationApprovalUsable(approval, task)
    } catch (error) {
      return this.#fail(id, integration.approvalId, {
        code: error?.code ?? 'integration-approval-expired',
        message: String(error?.message ?? error),
        stage: 'approval',
      })
    }

    const recordedMerge = merge ? normalizeMergeResult(merge) : (integration.merge ?? null)
    const recordedVerification = verification
      ? normalizeVerification(verification)
      : (integration.verification ?? null)
    if (!recordedMerge || recordedMerge.status !== 'merged') {
      if (recordedMerge && recordedMerge.status !== 'merged') {
        return this.#fail(id, integration.approvalId, {
          code: 'integration-merge-failed',
          message: recordedMerge.message ?? '合并结果不是成功状态；不继续验证',
          stage: 'merge',
          merge: recordedMerge,
        })
      }
      return { outcome: 'ignored', taskId: id, reason: 'merge-evidence-missing' }
    }

    const resumedAt = this.clock.now()
    // 1) 补记合并事实（只落盘事实，不调用合并端口）。
    await this.store.mutate((draft) => {
      const current = draft.tasks?.[id]
      const fact = current?.integration
      if (!current || !fact || fact.approvalId !== integration.approvalId) return
      if (current.status !== 'integrating') return
      fact.merge = recordedMerge
      fact.status = INTEGRATION_APPROVAL_STATUS_VERIFYING
      fact.updatedAt = resumedAt
      const run = fact.runs?.find((item) => item.approvalId === fact.approvalId) ?? null
      if (run) {
        run.merge = recordedMerge
        run.status = INTEGRATION_APPROVAL_STATUS_VERIFYING
        run.startedAt = run.startedAt ?? resumedAt
      }
      this.#history(draft, {
        kind: 'integration-merge-confirmed-by-reconciliation',
        taskId: id,
        at: resumedAt,
        summary: '对账只读核查确认合入已发生；不重复合并',
      })
    })

    // 2) 验证事实已落盘且通过：直接补记完成，不重复跑验证。
    if (recordedVerification && recordedVerification.passed === true) {
      const completed = await this.#complete({
        taskId: id,
        approvalId: integration.approvalId,
        merge: recordedMerge,
        verification: recordedVerification,
        at: this.clock.now(),
      })
      if (!completed) return { outcome: 'ignored', taskId: id, reason: 'integration-not-running' }
      return { outcome: 'integration_completed', taskId: id, approvalId: integration.approvalId, merge: recordedMerge, verification: recordedVerification }
    }

    // 3) 续跑一次合并后验证（合并本身绝不重放）。
    const verificationPort = resolveVerificationPort(this.verification)
    if (!verificationPort) {
      return this.#fail(id, integration.approvalId, {
        code: 'integration-verification-port-missing',
        message: '未配置合并后验证端口；不宣称完成',
        stage: 'verification',
        merge: recordedMerge,
      })
    }
    let verificationValue
    try {
      verificationValue = await verificationPort.verify({
        taskId: id,
        approvalId: integration.approvalId,
        worktree: {
          path: approval.source.worktreePath ?? null,
          branch: approval.source.branch,
          baseCommit: approval.source.baseCommit ?? null,
        },
        target: { ...approval.target },
        source: { ...approval.source },
        merge: { ...recordedMerge },
        resumedBy: 'execution-reconciliation',
      })
    } catch (error) {
      return this.#fail(id, integration.approvalId, {
        code: 'integration-verification-error',
        message: `合并后验证无法完成：${String(error?.message ?? error)}`,
        stage: 'verification',
        merge: recordedMerge,
      })
    }
    const normalized = normalizeVerification(verificationValue)
    if (!normalized.passed) {
      return this.#fail(id, integration.approvalId, {
        code: 'integration-verification-failed',
        message: `合并后重新验证未通过：${normalized.message ?? normalized.code ?? '验证失败'}；不宣称完成`,
        stage: 'verification',
        merge: recordedMerge,
        verification: normalized,
      })
    }
    const completed = await this.#complete({
      taskId: id,
      approvalId: integration.approvalId,
      merge: recordedMerge,
      verification: normalized,
      at: this.clock.now(),
    })
    if (!completed) return { outcome: 'ignored', taskId: id, reason: 'integration-not-running' }
    return { outcome: 'integration_completed', taskId: id, approvalId: integration.approvalId, merge: recordedMerge, verification: normalized }
  }

  /** 集成失败：保留证据、进入 integration_failed、写失败通知；不自动回滚其他已合并任务。 */
  async #fail(taskId, approvalId, { code, message, stage = null, details = null, merge = null, verification = null }) {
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
        merge: merge ?? run?.merge ?? integration?.merge ?? null,
        verification: verification ?? run?.verification ?? null,
        details: details ?? null,
        capturedAt: at,
      }
      if (integration) {
        integration.status = INTEGRATION_APPROVAL_STATUS_FAILED
        integration.evidence = evidence
        integration.updatedAt = at
        if (merge) integration.merge = merge
        if (verification) integration.verification = verification
      }
      if (run) {
        run.status = INTEGRATION_APPROVAL_STATUS_FAILED
        run.endedAt = at
        run.error = { code, message, stage }
        if (merge) run.merge = merge
        if (verification) run.verification = verification
      }
      task.status = 'integration_failed'
      task.attention = {
        code,
        message,
        askedAt: at,
        details: {
          approvalId,
          stage,
          ...(merge?.conflicts ? { conflicts: merge.conflicts } : {}),
          ...(details ?? {}),
        },
      }
      task.updatedAt = at
      this.#history(draft, {
        kind: 'integration-failed',
        taskId,
        at,
        summary: `${code}: ${message}`,
      })
      this.#notify(draft, {
        taskId,
        type: 'failure',
        kind: code,
        title: task.title,
        detail: message,
        at,
      })
    })
    return { outcome: 'integration_failed', taskId, approvalId, error: { code, message } }
  }

  /** 重复请求的明确状态：已完成/失败/进行中，都不重复合并。 */
  #replayOutcome(task, taskId) {
    if (task?.status === 'completed' && task.integration?.status === INTEGRATION_APPROVAL_STATUS_COMPLETED) {
      return { outcome: 'already_integrated', taskId }
    }
    if (task?.status === 'integration_failed') {
      return { outcome: 'integration_failed', taskId, error: task.attention ?? null }
    }
    return { outcome: 'integration_in_progress', taskId }
  }

  #findApprovalByAction(state, taskId, actionId) {
    if (!nonEmptyString(actionId)) return null
    return (
      Object.values(state.approvals ?? {}).find(
        (approval) =>
          approval?.kind === INTEGRATION_APPROVAL_KIND &&
          approval.taskId === taskId &&
          approval.grantedBy?.actionId === actionId.trim(),
      ) ?? null
    )
  }

  #newId(kind, fallbackPrefix) {
    const factory = this.ids?.[kind]
    if (typeof factory === 'function') return factory()
    return `${fallbackPrefix}-${Math.random().toString(36).slice(2, 12)}`
  }

  #history(draft, entry) {
    const id = this.#newId('history', 'history')
    appendHistory(draft, { id, ...entry })
  }

  /** 关键事件写入持久通知（票 11）；端口未注入时静默跳过，不影响集成业务状态。 */
  #notify(draft, event) {
    if (!this.notify) return
    try {
      this.notify(draft, event)
    } catch {
      // 通知是旁路事实：失败不回滚集成/验收状态。
    }
  }
}
