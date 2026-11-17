/**
 * 方案批准：把「用户对某个具体方案版本的真实批准」记录成可校验的授权记录。
 *
 * 关键约束（执行契约 §3）：
 * - 批准绑定 `task_id` + `plan_version` + 工作区集合 + 范围摘要 + 真实用户动作来源；
 * - 模型输出不能产生批准：来源必须是宿主记录的用户动作（由注入的 resolver 校验），
 *   缺失或无法验证一律拒绝（fail closed）；
 * - 批准只表示「允许在范围内实施」，不表示验收、集成、推送或部署许可；
 * - 计划版本或范围变化即失效，`startImplementation` 前重新校验。
 */
import { nonEmptyString } from './util/strings.js'
import { pathKey } from './workspace.js'
import { BadRequestError, ConflictError, HubError } from './errors.js'

export const APPROVAL_KIND = 'plan-approval'
/** 用户验收动作的 kind：验收来源同样必须来自宿主记录的真实用户动作。 */
export const ACCEPTANCE_ACTION_KIND = 'acceptance'
/** 知识维护请求动作的 kind：`requester` 必须来自可信用户动作，不接受调用方自报。 */
export const KNOWLEDGE_MAINTENANCE_ACTION_KIND = 'knowledge-maintenance'
export const TRUSTED_SOURCE_KIND = 'user-action'
export const BASELINE_POLICIES = Object.freeze(['head-only', 'cancel'])

const MAX_SCOPE_SUMMARY = 2000

/** 当前方案版本（由分析报告产生；没有报告即 null）。 */
export function currentPlanVersion(task) {
  return nonEmptyString(task?.plan?.version) ? task.plan.version : null
}

/**
 * 把一份分析报告登记为「方案」的新版本。
 * 版本单调递增（plan-N）；后续任何持有旧版本的批准都会因此失效。
 * @param {object} task 任务草稿（store.mutate 内）
 * @param {{ id: string, summary?: string, findings?: string[], evidence?: object[] }} report
 * @param {string} at ISO 时间
 */
export function recordPlan(task, report, at) {
  const previous = Number.isInteger(task?.plan?.sequence) ? task.plan.sequence : 0
  const sequence = previous + 1
  task.plan = {
    version: `plan-${sequence}`,
    sequence,
    reportId: report.id,
    summary: typeof report.summary === 'string' ? report.summary : '',
    findings: Array.isArray(report.findings) ? [...report.findings] : [],
    evidence: Array.isArray(report.evidence) ? structuredClone(report.evidence) : [],
    updatedAt: at,
  }
}

/** 任务当前生效的批准记录（存在 `approvals` 表里，任务只保留引用）。 */
export function findApproval(state, task) {
  const approvalId = task?.activeApprovalId
  if (!nonEmptyString(approvalId)) return null
  return state?.approvals?.[approvalId] ?? null
}

/**
 * 校验来源是宿主记录的真实用户动作。resolver 缺失、抛错或拒绝都视为不可信。
 *
 * 默认错误码是 `approval-source-untrusted`（方案/集成批准）；验收与知识维护传入各自的
 * 错误码，便于调用方区分是哪条边界 fail closed。
 * @param {{ actionId?: string, taskId: string, kind?: string, resolver?: { resolve?: Function } | null,
 *   code?: string, message?: string }} input
 * @returns {Promise<{ kind: 'user-action', actionId: string, actor: string | null }>}
 */
export async function resolveUserActionSource({
  actionId,
  taskId,
  kind = APPROVAL_KIND,
  resolver = null,
  code = 'approval-source-untrusted',
  message = '批准来源不可信',
}) {
  if (!nonEmptyString(actionId)) {
    throw new HubError(code, `${message}：缺少宿主记录的用户动作引用；模型文本不能作为授权`, {
      status: 403,
      details: { reason: 'action-id-missing', kind },
    })
  }
  if (typeof resolver?.resolve !== 'function') {
    throw new HubError(code, `${message}：宿主未提供用户动作校验端口，无法确认来源；按不可信处理`, {
      status: 403,
      details: { reason: 'resolver-missing', kind },
    })
  }
  const normalized = actionId.trim()
  let resolved
  try {
    resolved = await resolver.resolve({ actionId: normalized, taskId, kind })
  } catch (error) {
    throw new HubError(code, `${message}：校验来源失败：${String(error?.message ?? error)}`, {
      status: 403,
      details: { reason: 'resolver-failed', kind },
    })
  }
  const ok = resolved === true || resolved?.ok === true
  if (!ok) {
    throw new HubError(code, `${message}：来源不是可信用户动作；调用参数或模型声称不产生授权`, {
      status: 403,
      details: { reason: resolved?.reason ?? 'not-trusted', actionId: normalized, kind },
    })
  }
  return {
    kind: TRUSTED_SOURCE_KIND,
    actionId: normalized,
    actor: nonEmptyString(resolved?.actor) ? resolved.actor.trim() : null,
  }
}

/**
 * 校验一份已记录批准在当前时刻是否仍可用。
 * 顺序有意义：先确认来源可信，再确认没有过期（计划版本推进），最后才是本次请求的
 * 版本 / 工作区 / 范围是否落在批准内。
 * @param {object | null | undefined} approval
 * @param {{ currentPlanVersion?: string | null, planVersion?: string | null, workspace?: string | null, scopeSummary?: string | null }} request
 * @returns {object} approval
 */
export function assertApprovalUsable(approval, request = {}) {
  if (!approval) {
    throw new ConflictError('approval-required', '任务没有生效中的方案批准；需要用户先批准具体方案版本', {
      details: { status: 409 },
    })
  }
  if (approval.source?.kind !== TRUSTED_SOURCE_KIND || !nonEmptyString(approval.source?.actionId)) {
    throw new HubError('approval-source-untrusted', '批准记录缺少可信用户动作来源；按伪造处理', {
      status: 403,
      details: { reason: 'stored-source-untrusted' },
    })
  }

  const current = request.currentPlanVersion ?? null
  if (current !== null && approval.planVersion !== current) {
    throw new ConflictError('approval-expired', '批准绑定的方案版本已过期；方案变化后需要重新批准', {
      details: { approvedPlanVersion: approval.planVersion, currentPlanVersion: current },
    })
  }
  if (nonEmptyString(request.planVersion) && request.planVersion.trim() !== approval.planVersion) {
    throw new ConflictError('approval-plan-version-mismatch', '请求的方案版本与已批准版本不一致', {
      details: { requestedPlanVersion: request.planVersion.trim(), approvedPlanVersion: approval.planVersion },
    })
  }

  if (nonEmptyString(request.workspace)) {
    const approvedWorkspaces = Array.isArray(approval.workspaces) ? approval.workspaces : []
    const inside = approvedWorkspaces.some((path) => pathKey(path) === pathKey(request.workspace))
    if (!inside) {
      throw new HubError('approval-workspace-out-of-scope', '请求的工作区不在批准范围内；新增工作区需要重新批准', {
        status: 403,
        details: { workspace: request.workspace, workspaces: approvedWorkspaces },
      })
    }
  }

  if (nonEmptyString(request.scopeSummary)) {
    const requested = request.scopeSummary.trim()
    if (requested !== approval.scopeSummary) {
      throw new HubError('approval-scope-expanded', '请求的范围与批准的范围摘要不一致；扩大范围需要重新批准', {
        status: 403,
        details: { approvedScopeSummary: approval.scopeSummary, requestedScopeSummary: requested },
      })
    }
  }
  return approval
}

/**
 * 构造批准记录（尚未持久化）。字段对应执行契约 §3。
 * 跨工作区总任务的批准同时绑定统一方案覆盖的工作区集合与子任务集合。
 * @param {object} task
 * @param {{ id: string, planVersion: string, workspaces: string[], subtaskIds?: string[], scopeSummary: string, source: object, at: string }} input
 */
export function buildApproval({ id, task, planVersion, workspaces, scopeSummary, source, at, subtaskIds = [] }) {
  return {
    id,
    taskId: task.id,
    subtaskIds: [...subtaskIds],
    planVersion,
    workspaces: [...workspaces],
    scopeSummary,
    grantedBy: { kind: source.kind, actionId: source.actionId, actor: source.actor ?? null },
    source: { kind: source.kind, actionId: source.actionId, actor: source.actor ?? null },
    grantedAt: at,
    // 契约 §3：版本或范围变化即失效；实际校验在 assertApprovalUsable 中执行。
    expiresWhen: {
      planVersionChanges: true,
      scopeSummaryChanges: true,
      workspaceSetChanges: true,
    },
  }
}

/**
 * 规范化批准请求里的工作区集合。
 * - 单工作区任务：只允许任务自身工作区（既有行为）；
 * - 跨工作区总任务（票 19）：允许范围是统一方案覆盖的工作区集合，默认绑定整个集合；
 *   请求里的工作区必须落在集合内，集合外工作区需要另行批准。
 */
export function normalizeApprovalWorkspaces(task, rawWorkspaces) {
  const crossWorkspace = task?.kind === 'cross-workspace'
  const planWorkspaces = crossWorkspace
    ? [...new Set((task?.unifiedPlan?.workspaces ?? []).filter((item) => nonEmptyString(item)))]
    : []
  const taskWorkspace = task?.workspace?.path ?? null
  const allowed = crossWorkspace ? planWorkspaces : nonEmptyString(taskWorkspace) ? [taskWorkspace] : []
  if (allowed.length === 0) {
    throw new ConflictError(
      'workspace-required',
      crossWorkspace ? '总任务还没有可批准的统一方案工作区集合' : '任务缺少工作区，无法登记批准',
      { details: { taskId: task?.id ?? null } },
    )
  }
  if (rawWorkspaces === undefined || rawWorkspaces === null) return [...allowed]
  if (!Array.isArray(rawWorkspaces) || rawWorkspaces.some((item) => !nonEmptyString(item))) {
    throw new BadRequestError('workspaces-invalid', 'workspaces 必须是非空路径数组', { details: { field: 'workspaces' } })
  }
  const normalized = [...new Set(rawWorkspaces.map((item) => item.trim()))]
  const outside = normalized.filter((item) => !allowed.some((path) => pathKey(path) === pathKey(item)))
  if (outside.length > 0) {
    throw new HubError(
      'approval-workspace-out-of-scope',
      crossWorkspace
        ? '批准工作区集合超出统一方案覆盖范围；新增工作区需要重新批准'
        : '批准工作区集合超出当前任务工作区范围；跨工作区需单独批准',
      {
        status: 403,
        details: crossWorkspace
          ? { workspaces: outside, planWorkspaces: allowed }
          : { workspaces: outside, taskWorkspace },
      },
    )
  }
  return crossWorkspace ? normalized : [taskWorkspace]
}

/** 规范化范围摘要。 */
export function normalizeScopeSummary(raw) {
  if (!nonEmptyString(raw)) {
    throw new BadRequestError('scope-summary-required', '批准需要范围摘要（scopeSummary）', {
      details: { field: 'scopeSummary' },
    })
  }
  const text = raw.trim()
  return text.length > MAX_SCOPE_SUMMARY ? `${text.slice(0, MAX_SCOPE_SUMMARY)}…` : text
}

/** 规范化计划版本参数。 */
export function normalizePlanVersion(raw) {
  if (!nonEmptyString(raw)) {
    throw new BadRequestError('plan-version-required', '批准需要计划版本（planVersion）', {
      details: { field: 'planVersion' },
    })
  }
  return raw.trim()
}
