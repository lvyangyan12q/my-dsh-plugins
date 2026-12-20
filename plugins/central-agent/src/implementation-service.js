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
import { isDeepStrictEqual } from 'node:util'
import { nonEmptyString } from './util/strings.js'
import { ConflictError, HubError, NotFoundError, ValidationError } from './errors.js'
import { pathKey } from './workspace.js'
import { buildImplementationPrompt } from './prompts.js'
import { planTaskWorktree } from './worktree.js'
import { recordNotification } from './notifications.js'
import { appendHistory } from './history.js'
import {
  HUB_BINDING_CHANGED,
  HUB_BINDING_EXPECTED_INVALID,
  assertExpectedHubBinding,
  hubBindingOf,
  normalizeExpectedHubBinding,
} from './hub-binding.js'
import {
  canonicalStartBinding,
  normalizeExpectedStartBinding,
  startBaselineFromInspect,
  startBindingMatches,
} from './start-binding.js'
import {
  assertDispatchAllowed,
  currentStopEpoch,
  isStopFenced,
} from './stop-epoch.js'
import {
  APPROVAL_KIND,
  BASELINE_POLICIES,
  assertApprovalUsable,
  bindingMatches,
  buildApproval,
  canonicalPlanBinding,
  consumeUserActionSource,
  currentPlanVersion,
  findApproval,
  normalizePlanVersion,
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

/**
 * L2 预检的 options 边界：options 与 expectedHubBinding **都必须显式提供**。
 * 这里与 `startImplementation` 的 legacy 约定不同：省略/undefined/null/{} 都不是 legacy，
 * 而是受控参数非法（避免未来卡片漏传 guard 时静默降级）。
 * @param {unknown} options
 * @returns {{ sessionId: string, boundAt: unknown }}
 */
function requirePreflightExpectedHubBinding(options) {
  if (options === undefined || options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new HubError(
      HUB_BINDING_EXPECTED_INVALID,
      '开始实施预检必须提供 options.expectedHubBinding；省略或空 options 不算 legacy',
      { status: 400 },
    )
  }
  if (!Object.hasOwn(options, 'expectedHubBinding')) {
    throw new HubError(HUB_BINDING_EXPECTED_INVALID, '开始实施预检缺少 options.expectedHubBinding', { status: 400 })
  }
  const expected = normalizeExpectedHubBinding(options.expectedHubBinding)
  if (expected === undefined) {
    throw new HubError(HUB_BINDING_EXPECTED_INVALID, 'expectedHubBinding 不能为 undefined', { status: 400 })
  }
  return expected
}

/**
 * 真实 state 结构上的实施事实检查：不只看任务影子字段。
 * 只要已存在 worktree / implementation fact / implementation attempt，就拒绝再次进入。
 */
function hasImplementationFacts(state, taskId, task) {
  if (task?.worktree !== undefined && task?.worktree !== null) return true
  if (task?.implementation !== undefined && task?.implementation !== null) return true
  const attempts = state?.attempts
  if (!attempts || typeof attempts !== 'object' || Array.isArray(attempts)) return false
  return Object.values(attempts).some(
    (attempt) => attempt && attempt.taskId === taskId && attempt.kind === 'implementation',
  )
}

/**
 * 只读 store 事实检查（首次读取与 inspect 后复读共用）。
 * 不触碰 git / gateway / store 写。
 * @returns {{ task: object, approval: object, workspacePath: string }}
 */
function inspectPreflightStoreFacts(state, taskId) {  const task = requireTask(state, taskId)
  // 停止栅栏优先：停止期间不允许任何开始实施预检。
  assertDispatchAllowed(task, { action: 'inspect-implementation-baseline' })
  if (task.kind === 'cross-workspace') {
    throw new HubError('cross-workspace-start-unsupported', '跨工作区任务暂不支持对话入口开始实施', {
      status: 409,
      details: { taskId },
    })
  }
  if (task.status !== 'approved') {
    throw new ConflictError('task-not-approved', '只有已批准方案的任务可以开始实施', {
      details: { taskId, status: task.status },
    })
  }
  if (hasImplementationFacts(state, taskId, task)) {
    throw new ConflictError('implementation-already-started', '任务已有实施事实；不能重复开始实施', {
      details: { taskId, status: task.status },
    })
  }
  const approval = findApproval(state, task)
  if (!approval) {
    throw new ConflictError('approval-required', '任务没有生效中的方案批准；需要用户先批准具体方案版本', {
      details: { taskId, status: task.status },
    })
  }
  const workspacePath = task.workspace?.path ?? null
  if (!nonEmptyString(workspacePath)) {
    throw new ConflictError('workspace-required', '任务缺少工作区，无法创建任务 worktree', { details: { taskId } })
  }
  return { task, approval, workspacePath: workspacePath.trim() }
}

/** 解析独立 implementation-start 能力消费端口（不经过 plan-only consume helper）。 */
function resolveStartConsumeCapability(resolver) {
  if (!resolver || typeof resolver !== 'object') return null
  if (typeof resolver.consume === 'function') return resolver
  const capabilities = resolver.capabilities
  if (capabilities && typeof capabilities.consume === 'function') return capabilities
  return null
}

/** 受控路径对外错误只给稳定 code + 固定 message，不能透出 actionId/宿主 raw 文本/token。 */
const CONTROLLED_ERROR_MESSAGES = Object.freeze({
  'implementation/controlled-options-invalid': '开始实施受控参数非法；未产生任何写入',
  'implementation/controlled-input-invalid': '开始实施不接受模型覆盖参数；权威只来自服务端绑定',
  'implementation/start-consume-failed': '开始实施确认能力校验失败；未产生任何写入',
  'approval-action-consumed': '该开始实施确认已被消费；需要重新确认',
  'implementation/start-binding-mismatch': '开始实施确认绑定与冻结绑定不一致；未产生任何写入',
  'hub/binding-changed': '任务归属在确认后发生变化；请重新确认',
  'implementation/baseline-confirmation-required': '受控开始实施只接受 clean 基线；未产生任何写入',
  'implementation/baseline-changed': '实施基线在确认后发生变化；请重新确认',
  'implementation-already-started': '任务已有实施事实；不能重复开始实施',
  'approval-required': '任务没有生效中的方案批准；需要用户先批准具体方案版本',
  'task-not-approved': '只有已批准方案的任务可以开始实施',
  'task-stopping': '任务处于停止状态，禁止新的实施派发',
  'task-stopped': '任务已停止，禁止新的实施派发',
  'task-stop-failed': '任务停止未确认，禁止新的实施派发',
  'implementation/approval-expired': '批准已过期或与当前方案不一致；需要重新批准',
  'implementation/state-changed': '任务或批准状态在确认后发生变化；请重新确认',
  'implementation/first-write-failed': '实施尝试落盘失败；未产生实施事实',
  'implementation/delivery-persist-failed': '实施投递事实落盘失败；未确认派发',
  'implementation/delivery-unknown': '实施提示投递结果未知（transport 抛错不保证未接纳）；状态不确定，需人工核对',
  'implementation-fact-persist-failed': '实施提示已被宿主接纳，但最终实施事实落盘失败；状态不确定，需人工核对',
  'cross-workspace-start-unsupported': '跨工作区任务暂不支持对话入口开始实施',
  'workspace-required': '任务缺少工作区，无法创建任务 worktree',
  'git-port-missing': '未配置 git 端口，无法确认实施基线',
  'workspace-not-git': '工作区不是 Git 仓库，首版不进入实施',
  'workspace-not-git-root': '工作区不是 Git 仓库根目录',
  'implementation/baseline-check-failed': '无法确认实施基线；未产生任何写入',
  'implementation/start-rejected': '开始实施未被接纳；未产生新的实施事实',
  'worktree-create-failed': '创建任务 worktree 失败；未写“已创建”事实',
  'implementation-session-create-failed': '创建实施会话失败；未投递实施提示',
  'session-id-missing': '宿主未返回实施会话身份；未继续派发',
  'implementation-sandbox-not-enforced': '宿主未确认实施会话沙箱生效；未投递实施提示',
  'prompt-not-accepted': '宿主未接纳实施请求；未进入实施',
  'dispatch-aborted-by-stop': '停止请求先于投递完成；未继续派发实施请求',
})

function controlledMessage(code) {
  return CONTROLLED_ERROR_MESSAGES[code] ?? CONTROLLED_ERROR_MESSAGES['implementation/start-rejected']
}

/** 受控返回的 code 只能来自固定白名单；未知/自定义 code（可能含 token）一律降级为 fallback。 */
function safeControlledCode(code, fallback = 'implementation/start-rejected') {
  return typeof code === 'string' && Object.hasOwn(CONTROLLED_ERROR_MESSAGES, code) ? code : fallback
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
   * 任务当前的中枢会话归属（`state.hubBindings[taskId].sessionId`）；没有归属时为 null。
   * 只从**存储状态**读取，绝不从模型输入/请求体读取：它用于冻结“用户确认时是哪个中枢会话拥有该任务”。
   * @param {object} state 存储快照或 mutate 草稿
   * @param {string} taskId
   * @returns {string | null}
   */
  #hubOwner(state, taskId) {
    const table = state?.hubBindings
    if (!table || typeof table !== 'object') return null
    const entry = table[taskId]
    const sessionId = typeof entry === 'string' ? entry : entry?.sessionId
    return nonEmptyString(sessionId) ? sessionId.trim() : null
  }

  /**
   * 判断任务当前是否可被批准（状态/统一方案/方案版本存在）。
   * 预检与 `store.mutate` 内各调用一次：预检快速失败，mutate 内为权威重验。
   * @param {object} task
   * @param {string} id
   */
  #assertPlanApprovable(task, id) {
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
    if (!currentPlanVersion(task)) {
      throw new ConflictError('plan-not-ready', '任务还没有可批准的具体方案版本', { details: { taskId: id } })
    }
  }

  /**
   * 记录用户对具体方案版本的批准。不创建 worktree。
   *
   * 安全顺序（task-6）：
   * 1. 预检（快速失败，非权威）；
   * 2. 由任务状态派生 **canonical 候选绑定**（kind/taskId/planVersion/planDigest/精确工作区/子任务/范围）；
   * 3. 交给宿主单次消费端口，要求返回**用户确认时冻结**的同一绑定（不匹配即 403）；
   * 4. 在 `store.mutate` 的**同步 mutator 内**用草稿任务重验 stop/状态/版本/内容摘要/工作区/子任务/范围，
   *    与冻结绑定精确相等才写入批准；mutator 抛错则不落盘（消费已发生但零写入，需重新确认）。
   * @param {string} taskId
   * @param {{ planVersion?: string, scopeSummary?: string, workspaces?: string[], actionId?: string, grantedBy?: object }} input
   */
  async approvePlan(taskId, input = {}) {
    const id = requireTaskId(taskId)
    const state = await this.store.read()
    const task = requireTask(state, id)
    // 停止栅栏：停止期间不得推进批准（恢复不改已有批准，也不新增）。
    assertDispatchAllowed(task, { action: 'approve-plan' })
    this.#assertPlanApprovable(task, id)
    const requestedVersion = normalizePlanVersion(input.planVersion)
    if (requestedVersion !== currentPlanVersion(task)) {
      throw new ConflictError('approval-plan-version-mismatch', '批准请求的方案版本不是当前方案版本', {
        details: { requestedPlanVersion: requestedVersion, currentPlanVersion: currentPlanVersion(task) },
      })
    }
    // 候选绑定只由任务状态与本次请求的业务字段派生；真实冻结值以宿主返回为准。
    const candidate = canonicalPlanBinding(task, {
      workspaces: input.workspaces ?? null,
      scopeSummary: input.scopeSummary,
    })
    const source = await consumeUserActionSource({
      actionId: input.actionId ?? input.grantedBy?.actionId,
      taskId: id,
      kind: APPROVAL_KIND,
      binding: candidate,
      resolver: this.userActionResolver,
    })

    const approvalId = this.ids.approval()
    const at = this.clock.now()
    await this.store.mutate((current) => {
      const target = requireTask(current, id)
      // 1) 权威重验：消费期间可能发生停止、新方案、状态推进。
      assertDispatchAllowed(target, { action: 'approve-plan' })
      this.#assertPlanApprovable(target, id)
      // 2) 中枢会话归属重验：用户等卡期间任务可能被另一个中枢会话接管（精确相等，含 null↔非 null）。
      //    归属来自可信能力冻结的 source.hubSessionId，不来自业务绑定/模型输入。
      const frozenHubSessionId = source.hubSessionId ?? null
      const currentHubSessionId = this.#hubOwner(current, id)
      if (frozenHubSessionId !== currentHubSessionId) {
        throw new HubError(
          'approval-binding-mismatch',
          '任务的中枢会话归属在用户确认后发生变化；拒绝登记批准，需要重新确认',
          {
            status: 403,
            details: {
              reason: 'hub-owner-changed',
              taskId: id,
              frozenHubSessionId,
              currentHubSessionId,
            },
          },
        )
      }
      // 3) 用草稿重算 canonical，必须与宿主冻结绑定精确相等（集合精确相等，不允许收窄/扩大）。
      const canonical = canonicalPlanBinding(target, {
        workspaces: source.binding.workspaces,
        scopeSummary: source.binding.scopeSummary,
      })
      if (!bindingMatches(source.binding, canonical)) {
        throw new HubError(
          'approval-binding-mismatch',
          '用户确认的方案/范围在写入前发生变化；拒绝登记批准，需要重新确认',
          {
            status: 403,
            details: {
              reason: 'state-changed-after-confirmation',
              taskId: id,
              frozenPlanVersion: source.binding.planVersion,
              currentPlanVersion: canonical.planVersion,
            },
          },
        )
      }
      // 4) 写批准：使用 canonical 冻结值（不是请求原文）；审计字段在 source。
      const approval = buildApproval({
        id: approvalId,
        task: target,
        planVersion: canonical.planVersion,
        workspaces: canonical.workspaces,
        subtaskIds: canonical.subtaskIds,
        scopeSummary: canonical.scopeSummary,
        source,
        at,
      })
      current.approvals[approvalId] = approval
      target.approvalIds.push(approvalId)
      target.activeApprovalId = approvalId
      target.approval = { id: approvalId }
      target.status = 'approved'
      target.updatedAt = at
    })
    return { outcome: 'approved', approvalId }
  }

  /**
   * L2 只读开始实施预检（task-50）。
   *
   * 专用受控 API：**只读**，不消费能力、不写 store、不 ensureWorktree、不调用 gateway。
   * options 与 expectedHubBinding 必填（与 startImplementation 的 legacy 约定不同：
   * 省略/undefined/null/{} 都是参数非法）。流程：
   * 1) 归一 expectedHubBinding（读取前完成）；
   * 2) 读 store 并 assertExpectedHubBinding；
   * 3) 只读检查 approved / 可信当前 approval / 未 stop-fenced / 无实施事实 / 单工作区；
   * 4) git.inspect 真实仓库根/分支/HEAD/dirty，经 start-binding 适配成 canonical baseline；
   * 5) canonicalStartBinding 生成本次预检的冻结绑定（真实 plan/approval digest）；
   * 6) inspect 的 await 之后再读一次 store，核对归属与绑定，避免等待窗口漂移被当成成功；
   * 7) 返回 { binding, facts } 供未来确认卡使用（本层不接卡/工具）。
   *
   * @param {string} taskId
   * @param {{ expectedHubBinding: { sessionId: string, boundAt: unknown } }} options
   * @returns {Promise<{ binding: object, facts: object }>}
   */
  async inspectImplementationBaseline(taskId, options) {
    const expectedHubBinding = requirePreflightExpectedHubBinding(options)
    if (!nonEmptyString(taskId)) {
      throw new HubError('task-id-required', '需要 taskId', { status: 400, details: { field: 'taskId' } })
    }
    const id = taskId.trim()
    const state = await this.store.read()
    assertExpectedHubBinding(state, id, expectedHubBinding)
    const first = inspectPreflightStoreFacts(state, id)

    if (!this.git || typeof this.git.inspect !== 'function') {
      throw new HubError('git-port-missing', '未配置 git 端口，无法确认实施基线', { status: 500 })
    }
    const repo = await this.git.inspect(first.workspacePath)
    if (!repo || repo.isGit !== true) {
      throw new HubError('workspace-not-git', '工作区不是 Git 仓库，首版不进入实施；仍可继续只读分析', {
        status: 422,
        details: { workspace: first.workspacePath },
      })
    }
    if (!nonEmptyString(repo.root) || canonicalPathKey(repo.root) !== canonicalPathKey(first.workspacePath)) {
      throw new HubError('workspace-not-git-root', '工作区不是 Git 仓库根目录；进入实施需要以仓库根为已批准工作区', {
        status: 422,
        details: { workspace: first.workspacePath, repoRoot: repo.root ?? null },
      })
    }
    // live git.inspect → canonical baseline 的唯一适配边界（不使用持久 baseline 兜底）。
    const baseline = startBaselineFromInspect(repo)
    // canonicalStartBinding 校验批准来源/版本/内容 digest/范围，并在 dirty 时抛出 baseline-confirmation-required。
    const binding = canonicalStartBinding(first.task, { approval: first.approval, baseline })

    // inspect 是 await：期间可能被接管、方案推进、批准变化或新增实施事实。
    // 再读一次 store，逐项核对归属与绑定；不一致即拒绝，保证预检结果不是过期快照。
    const afterState = await this.store.read()
    assertExpectedHubBinding(afterState, id, expectedHubBinding)
    const after = inspectPreflightStoreFacts(afterState, id)
    if (canonicalPathKey(after.workspacePath) !== canonicalPathKey(first.workspacePath)) {
      throw new HubError('implementation/state-changed', '预检期间任务工作区发生变化，请重新发起开始实施', {
        status: 409,
        details: { taskId: id },
      })
    }
    const rebuilt = canonicalStartBinding(after.task, { approval: after.approval, baseline })
    if (!startBindingMatches(binding, rebuilt)) {
      throw new HubError('implementation/state-changed', '预检期间任务或批准状态发生变化，请重新发起开始实施', {
        status: 409,
        details: { taskId: id },
      })
    }

    const facts = {
      taskId: binding.taskId,
      title: after.task.title ?? null,
      status: after.task.status,
      workspace: after.workspacePath,
      approvalId: binding.approvalId,
      planVersion: binding.planVersion,
      planDigest: binding.planDigest,
      workspaces: [...binding.workspaces],
      subtaskIds: [...binding.subtaskIds],
      scopeSummary: binding.scopeSummary,
      baseline: { ...binding.baseline },
    }
    return { binding, facts }
  }

  /**
   * L3 受控开始实施（task-51）。只从 options 的冻结绑定取权威；legacy 路径完全独立。
   * 返回对象口径：accepted / started / outcome / delivery / error（稳定 code+固定 message）。
   */
  async #startImplementationControlled(taskId, input, options) {
    const fail = (code, extra = {}) => {
      const safeCode = safeControlledCode(code)
      return {
        accepted: false,
        started: false,
        outcome: 'not-accepted',
        taskId: typeof taskId === 'string' && taskId.trim() !== '' ? taskId.trim() : null,
        error: { code: safeCode, message: controlledMessage(safeCode) },
        ...extra,
      }
    }

    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      return fail('implementation/controlled-options-invalid')
    }
    const allowedKeys = ['expectedHubBinding', 'expectedStartBinding', 'actionId']
    const keys = Object.keys(options)
    if (keys.some((key) => !allowedKeys.includes(key)) || allowedKeys.some((key) => !Object.hasOwn(options, key))) {
      return fail('implementation/controlled-options-invalid')
    }
    let expectedHubBinding
    let expectedStartBinding
    try {
      expectedHubBinding = normalizeExpectedHubBinding(options.expectedHubBinding)
    } catch {
      return fail('implementation/controlled-options-invalid')
    }
    if (!expectedHubBinding) return fail('implementation/controlled-options-invalid')
    try {
      expectedStartBinding = normalizeExpectedStartBinding(options.expectedStartBinding)
    } catch {
      return fail('implementation/controlled-options-invalid')
    }
    if (!expectedStartBinding) return fail('implementation/controlled-options-invalid')
    if (!nonEmptyString(options.actionId)) return fail('implementation/controlled-options-invalid')
    if (!nonEmptyString(taskId)) return fail('implementation/controlled-options-invalid')
    const id = taskId.trim()
    // 受控 input 不接受任何覆盖参数：权威只来自 expectedStartBinding。
    if (
      input !== undefined
      && input !== null
      && (typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 0)
    ) {
      return fail('implementation/controlled-input-invalid')
    }
    if (expectedStartBinding.taskId !== id) return fail('implementation/start-binding-mismatch')
    if (expectedStartBinding.baseline.dirty !== false) return fail('implementation/baseline-confirmation-required')

    // 2) 消费独立 implementation-start 能力；消费结果与冻结绑定/hubSessionId 都重验。
    const consumer = resolveStartConsumeCapability(this.userActionResolver)
    if (!consumer) return fail('implementation/start-consume-failed')
    let consumed
    try {
      consumed = await consumer.consume({
        actionId: options.actionId,
        taskId: id,
        kind: 'implementation-start',
        binding: expectedStartBinding,
      })
    } catch {
      // 不透出宿主/自定义异常文本（可能含 token）。
      return fail('implementation/start-consume-failed')
    }
    if (!consumed || consumed.ok !== true) {
      if (consumed?.reason === 'already-consumed') return fail('approval-action-consumed')
      if (consumed?.reason === 'binding-mismatch') return fail('implementation/start-binding-mismatch')
      return fail('implementation/start-consume-failed')
    }
    if (!startBindingMatches(expectedStartBinding, consumed.binding)) {
      return fail('implementation/start-binding-mismatch')
    }
    if (!nonEmptyString(consumed.hubSessionId) || consumed.hubSessionId !== expectedHubBinding.sessionId) {
      return fail('hub/binding-changed')
    }

    // 3) 只读预检 + live baseline 复检（任何拒绝零写/零 ensure）。
    let state
    try {
      state = await this.store.read()
      assertExpectedHubBinding(state, id, expectedHubBinding)
    } catch (error) {
      return fail(error?.code === 'hub/binding-changed' ? 'hub/binding-changed' : 'implementation/start-rejected')
    }
    let pre
    try {
      pre = inspectPreflightStoreFacts(state, id)
    } catch (error) {
      return fail(error?.code ?? 'implementation/start-rejected')
    }
    if (!this.git || typeof this.git.inspect !== 'function') return fail('git-port-missing')
    let repo
    try {
      repo = await this.git.inspect(pre.workspacePath)
    } catch {
      return fail('implementation/baseline-check-failed')
    }
    if (!repo || repo.isGit !== true) return fail('workspace-not-git')
    let liveBaseline
    try {
      liveBaseline = startBaselineFromInspect(repo)
    } catch {
      return fail('implementation/baseline-check-failed')
    }
    if (canonicalPathKey(liveBaseline.repoRoot) !== canonicalPathKey(pre.workspacePath)) {
      return fail('workspace-not-git-root')
    }
    if (liveBaseline.dirty) return fail('implementation/baseline-confirmation-required')
    if (!isDeepStrictEqual(liveBaseline, expectedStartBinding.baseline)) return fail('implementation/baseline-changed')

    const plan = planTaskWorktree({ worktreeRoot: this.worktreeRoot, taskId: id, repo })
    const analysisAttempt =
      Object.values(state.attempts).find((attempt) => attempt.taskId === id && attempt.kind === 'analysis') ?? null
    const attemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    const requestId = `${id}:implementation:1`
    const attemptedAt = this.clock.now()

    // 4) 首个同步 mutate：归属 guard 第一行 + 从 draft 重验完整绑定。
    try {
      await this.store.mutate((current) => {
        assertExpectedHubBinding(current, id, expectedHubBinding)
        const target = requireTask(current, id)
        assertDispatchAllowed(target, { action: 'start-implementation' })
        if (target.kind === 'cross-workspace') {
          throw new HubError('cross-workspace-start-unsupported', controlledMessage('cross-workspace-start-unsupported'), {
            status: 409,
            details: { taskId: id },
          })
        }
        if (target.status !== 'approved') {
          throw new ConflictError('task-not-approved', controlledMessage('task-not-approved'), {
            details: { taskId: id, status: target.status },
          })
        }
        if (hasImplementationFacts(current, id, target)) {
          throw new ConflictError('implementation-already-started', controlledMessage('implementation-already-started'), {
            details: { taskId: id, status: target.status },
          })
        }
        const approval = findApproval(current, target)
        if (!approval) {
          throw new ConflictError('approval-required', controlledMessage('approval-required'), {
            details: { taskId: id, status: target.status },
          })
        }
        // 归属来自可信消费结果，draft 内再次精确核对（首写后不覆盖新 owner）。
        const owner = hubBindingOf(current, id)?.sessionId ?? null
        if (owner !== consumed.hubSessionId) {
          throw new HubError(HUB_BINDING_CHANGED, controlledMessage('hub/binding-changed'), {
            status: 409,
            details: { taskId: id },
          })
        }
        // 完整 start 绑定重验（含 approval 原摘要、plan digest、集合语义与 baseline）。
        const rebuilt = canonicalStartBinding(target, { approval, baseline: expectedStartBinding.baseline })
        if (!startBindingMatches(expectedStartBinding, rebuilt)) {
          throw new HubError('implementation/state-changed', controlledMessage('implementation/state-changed'), {
            status: 409,
            details: { taskId: id },
          })
        }
        const epoch = currentStopEpoch(target)
        target.baseline = {
          dirty: false,
          changes: [],
          repoPath: plan.repoPath,
          repoBranch: plan.repoBranch,
          headCommit: expectedStartBinding.baseline.headCommit,
          pending: false,
          policy: 'head-only',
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
      })
    } catch (error) {
      const code = safeControlledCode(error?.code, 'implementation/first-write-failed')
      return fail(code)
    }

    // 首写持久化成功才 accepted=true；之后失败只保留真实事实，不伪装零副作用。
    let executed
    try {
      executed = await this.#executeImplementationAttempt({
        taskId: id,
        task: pre.task,
        attemptId,
        requestedSessionId,
        requestId,
        dispatchEpoch: currentStopEpoch(state.tasks[id]),
        plan,
        workspacePath: pre.workspacePath,
        approval: pre.approval,
        dirty: false,
        baselinePolicy: 'head-only',
        analysisAttempt,
        rawHandoffReason: null,
        baseCommit: expectedStartBinding.baseline.headCommit,
        trackDelivery: true,
        sanitizeErrors: true,
      })
    } catch (error) {
      // 已知事实优先：执行段随错误传递 promptAccepted；未知一律 null，不能写成 false。
      let promptAccepted = Object.hasOwn(error ?? {}, 'promptAccepted')
        ? (error.promptAccepted === true ? true : error.promptAccepted === false ? false : null)
        : null
      if (promptAccepted === null) {
        try {
          const after = await this.store.read()
          const delivery = after.attempts?.[attemptId]?.promptDelivery
          if (delivery?.status === 'accepted' || delivery?.status === 'committed') promptAccepted = true
          else if (delivery?.status === 'rejected') promptAccepted = false
          // pending/unknown 审计记录不等于未派发：保持 null。
        } catch {
          // 读失败：保持 unknown，不伪造“未派发”。
        }
      }
      try {
        await this.#attention(id, attemptId, {
          code: 'implementation-fact-persist-failed',
          message: controlledMessage('implementation-fact-persist-failed'),
        })
      } catch {
        // best-effort：attention 持久化失败不改变 accepted/uncertain 的诚实口径。
      }
      const failureCode = safeControlledCode(error?.code, 'implementation-fact-persist-failed')
      const finalFailureCode = ['implementation/delivery-persist-failed', 'implementation/delivery-unknown'].includes(failureCode)
        ? failureCode
        : 'implementation-fact-persist-failed'
      return {
        accepted: true,
        started: false,
        outcome: 'attention_required',
        taskId: id,
        dispatched: promptAccepted,
        delivery: { promptAccepted, factPersisted: false, uncertain: promptAccepted !== false },
        error: { code: finalFailureCode, message: controlledMessage(finalFailureCode) },
      }
    }

    if (executed?.outcome === 'implementation_started') {
      return {
        ...executed,
        accepted: true,
        started: true,
        delivery: { promptAccepted: true, factPersisted: true, uncertain: false },
      }
    }
    // 非成功终态：从执行段内部事实/真实 delivery 审计读取投递状态；
    // pending/unknown 审计记录不等于未派发，不能用它推 false。
    const { promptAccepted: executedPromptAccepted, ...executedRest } = executed ?? {}
    let promptAccepted = executedPromptAccepted === true ? true : executedPromptAccepted === false ? false : null
    let deliveryKnown = promptAccepted !== null
    if (!deliveryKnown) {
      try {
        const after = await this.store.read()
        const delivery = after.attempts?.[attemptId]?.promptDelivery
        if (delivery?.status === 'accepted' || delivery?.status === 'committed') {
          promptAccepted = true
          deliveryKnown = true
        } else if (delivery?.status === 'rejected') {
          promptAccepted = false
          deliveryKnown = true
        }
      } catch {
        // 读失败：投递状态未知，必须用 null + uncertain:true，不能声称“未派发”。
      }
    }
    const errorCode = safeControlledCode(executedRest?.error?.code, 'implementation/start-rejected')
    return {
      ...executedRest,
      accepted: true,
      started: false,
      dispatched: deliveryKnown ? promptAccepted : null,
      error: { code: errorCode, message: controlledMessage(errorCode) },
      delivery: {
        promptAccepted: deliveryKnown ? promptAccepted : null,
        factPersisted: false,
        uncertain: deliveryKnown ? promptAccepted === true : true,
      },
    }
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
  async startImplementation(taskId, input = {}, options) {
    if (options !== undefined) return this.#startImplementationControlled(taskId, input, options)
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

    return await this.#executeImplementationAttempt({
      taskId: id,
      task,
      attemptId,
      requestedSessionId,
      requestId,
      dispatchEpoch,
      plan,
      workspacePath,
      approval,
      dirty,
      baselinePolicy,
      analysisAttempt,
      rawHandoffReason: input.handoffReason,
      baseCommit: plan.baseCommit,
    })
  }

  /**
   * 首个实施尝试已持久接纳后的执行段（legacy 与受控路径共用）。
   * 这里保留既有的 ensureWorktree/worktree 事实/停止门禁/会话创建/投递/最终事实语义；
   * 受控路径只通过 baseCommit 传入确认时冻结的 commit，不另起第二执行管线。
   */
  async #executeImplementationAttempt({
    taskId: id,
    task,
    attemptId,
    requestedSessionId,
    requestId,
    dispatchEpoch,
    plan,
    workspacePath,
    approval,
    dirty,
    baselinePolicy,
    analysisAttempt,
    rawHandoffReason = null,
    baseCommit = null,
    trackDelivery = false,
    sanitizeErrors = false,
  }) {
    // 4) 创建或复用 worktree 与分支。失败只报事实，不写 created:true。
    let ensured
    try {
      ensured = await this.git.ensureWorktree({
        repoPath: plan.repoPath,
        worktreePath: plan.worktreePath,
        branch: plan.branch,
        baseCommit: baseCommit ?? plan.baseCommit,
      })
    } catch (error) {
      return this.#attention(id, attemptId, {
        code: 'worktree-create-failed',
        message: sanitizeErrors ? controlledMessage('worktree-create-failed') : `创建任务 worktree 失败：${String(error?.message ?? error)}`,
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
      return trackDelivery
        ? { ...(await this.#abortDispatchAfterStop({ taskId: id, attemptId, sessionId: null, requestId })), promptAccepted: false }
        : this.#abortDispatchAfterStop({ taskId: id, attemptId, sessionId: null, requestId })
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
        message: sanitizeErrors ? controlledMessage('implementation-session-create-failed') : `创建实施会话失败：${String(error?.message ?? error)}`,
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
      const aborted = await this.#abortDispatchAfterStop({
        taskId: id,
        attemptId,
        sessionId: actualSessionId,
        requestId,
      })
      return trackDelivery ? { ...aborted, promptAccepted: false } : aborted
    }

    // 6) 投递实施提示：只带任务身份、批准范围与证据引用，不带完整转录。
    // 受控路径在投递前持久化 delivery 审计记录（无恢复消费者）；legacy 不新增任何字段。
    if (trackDelivery) {
      try {
        await this.store.mutate((current) => {
          const target = requireTask(current, id)
          // pending 落盘期间 stop/epoch 可能已生效：mutator 内先拒绝，避免带病继续 prompt。
          if (isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) {
            throw new HubError('dispatch-aborted-by-stop', controlledMessage('dispatch-aborted-by-stop'), {
              status: 409,
              details: { taskId: id, attemptId },
            })
          }
          const attempt = current.attempts[attemptId]
          if (!attempt) throw new Error('attempt missing')
          attempt.promptDelivery = {
            status: 'pending',
            requestId,
            sessionId: actualSessionId,
            requestedAt: this.clock.now(),
          }
        })
      } catch (error) {
        if (error?.code === 'dispatch-aborted-by-stop') {
          return this.#abortDispatchAfterStop({ taskId: id, attemptId, sessionId: actualSessionId, requestId })
        }
        const failure = new HubError(
          'implementation/delivery-persist-failed',
          controlledMessage('implementation/delivery-persist-failed'),
          { status: 500 },
        )
        failure.promptAccepted = false
        throw failure
      }
      // pending mutate 是 await：完成后再做一次 stop/epoch 检查，临近 prompt 不依赖旧判断。
      // 这仍不是跨 I/O 锁；只是把已知窗口缩到最小并在进入 prompt 前复核持久事实。
      const beforePrompt = await this.store.read()
      if (isStopFenced(beforePrompt.tasks[id]) || currentStopEpoch(beforePrompt.tasks[id]) !== dispatchEpoch) {
        const aborted = await this.#abortDispatchAfterStop({ taskId: id, attemptId, sessionId: actualSessionId, requestId })
        return trackDelivery ? { ...aborted, promptAccepted: false } : aborted
      }
    }
    const handoffReason = nonEmptyString(rawHandoffReason) ? rawHandoffReason.trim() : DEFAULT_HANDOFF_REASON
    let accepted = false
    let promptThrew = false
    let promptResult
    let promptError = null
    try {
      promptResult = await this.gateway.prompt({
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
      accepted = promptResult?.accepted === true
    } catch (error) {
      promptThrew = true
      promptError = error
    }
    // 只有宿主 raw 结果严格 accepted === false 才是“明确拒绝”。
    // undefined/null/{}/accepted:'false'/数字等非 boolean true 响应与 transport throw 一样：
    // 不保证未接纳，进入 unknown，不能当作 prompt-not-accepted 的确定否定。
    const explicitlyRejected = promptResult?.accepted === false
    if (!accepted) {
      if (trackDelivery) {
        if (!explicitlyRejected) {
          // transport 抛错不保证未接纳：记录 unknown 审计事实并返回稳定 unknown 错误，
          // 不得用 pending 记录推断“未派发”，也不自动重试。
          try {
            await this.store.mutate((current) => {
              const attempt = current.attempts[attemptId]
              if (attempt) {
                attempt.promptDelivery = {
                  status: 'unknown',
                  requestId,
                  sessionId: actualSessionId,
                  failedAt: this.clock.now(),
                }
              }
            })
          } catch {
            // 审计持久化失败不改变 unknown 口径。
          }
          const failure = new HubError(
            'implementation/delivery-unknown',
            controlledMessage('implementation/delivery-unknown'),
            { status: 500 },
          )
          failure.promptAccepted = null
          try {
            Object.defineProperty(failure, 'cause', { value: promptError, enumerable: false, configurable: true })
          } catch {
            // 不把原始 transport 错误暴露给调用方。
          }
          throw failure
        }
        // 宿主明确 accepted:false：这是唯一的“确定未派发”，但仍需区分子 prompt throw。
        try {
          await this.store.mutate((current) => {
            const attempt = current.attempts[attemptId]
            if (attempt) {
              attempt.promptDelivery = {
                status: 'rejected',
                requestId,
                sessionId: actualSessionId,
                rejectedAt: this.clock.now(),
              }
            }
          })
        } catch {
          // 审计持久化失败不改变“宿主明确拒绝”的事实。
        }
        const attention = await this.#attention(id, attemptId, {
          code: 'prompt-not-accepted',
          message: sanitizeErrors ? controlledMessage('prompt-not-accepted') : `宿主未接纳实施请求：${String(promptError?.message ?? 'accepted=false')}`,
          details: { sessionId: actualSessionId },
        })
        return { ...attention, promptAccepted: false }
      }
      return this.#attention(id, attemptId, {
        code: 'prompt-not-accepted',
        message: sanitizeErrors ? controlledMessage('prompt-not-accepted') : `宿主未接纳实施请求：${String(promptError?.message ?? 'accepted=false')}`,
        details: { sessionId: actualSessionId },
      })
    }
    // 受控路径：提示已被宿主接纳后先持久化“已接纳/未最终提交”的事实，再尝试写 implementation fact。
    if (trackDelivery) {
      try {
        await this.store.mutate((current) => {
          const attempt = current.attempts[attemptId]
          if (!attempt) throw new Error('attempt missing')
          attempt.promptDelivery = {
            status: 'accepted',
            requestId,
            sessionId: actualSessionId,
            acceptedAt: this.clock.now(),
          }
        })
      } catch {
        const failure = new HubError(
          'implementation/delivery-persist-failed',
          controlledMessage('implementation/delivery-persist-failed'),
          { status: 500 },
        )
        failure.promptAccepted = true
        throw failure
      }
    }

    const completedAt = this.clock.now()
    const messageId = this.ids.message()
    let committed
    try {
      committed = await this.store.mutate((current) => {
      const target = requireTask(current, id)
      // 停止落在投递在途时：不写“已进入实施”，交给停止流程核实与取消。
      if (isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      const attempt = current.attempts[attemptId]
      attempt.status = 'running'
      attempt.dispatchedAt = completedAt
      if (trackDelivery && attempt.promptDelivery) {
        attempt.promptDelivery = {
          ...attempt.promptDelivery,
          status: 'committed',
          committedAt: completedAt,
        }
      }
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
    } catch (error) {
      // frozen Error / primitive / null 上直接赋属性会抛 TypeError；用内部稳定错误包装，
      // 保留已知的“prompt 已被宿主接纳”事实；原始 cause 仅非枚举保留、不序列化。
      const failure = new HubError(
        'implementation-fact-persist-failed',
        controlledMessage('implementation-fact-persist-failed'),
        { status: 500 },
      )
      if (trackDelivery) failure.promptAccepted = true
      try {
        Object.defineProperty(failure, 'cause', { value: error, enumerable: false, configurable: true })
      } catch {
        // cause 只是调试辅助，无法附加也不影响稳定错误语义。
      }
      throw failure
    }
    if (!committed) {
      const aborted = await this.#abortDispatchAfterStop({ taskId: id, attemptId, sessionId: actualSessionId, requestId })
      return trackDelivery ? { ...aborted, promptAccepted: true } : aborted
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
