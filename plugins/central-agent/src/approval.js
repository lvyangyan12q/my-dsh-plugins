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
import { createHash } from 'node:crypto'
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

// ------------------------------------------------------------------ 冻结绑定与单次消费（task-6）

/** 稳定序列化：对象键排序、数组保序；只用于摘要，不用于展示。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 方案内容摘要：版本字符串之外再冻结内容，防止版本别名或内容替换。 */
export function planContentDigest(task) {
  const plan = task?.plan ?? null
  if (!plan) return null
  return sha256(
    stableStringify({
      version: plan.version ?? null,
      sequence: Number.isInteger(plan.sequence) ? plan.sequence : null,
      reportId: plan.reportId ?? null,
      summary: plan.summary ?? '',
      findings: Array.isArray(plan.findings) ? plan.findings : [],
      evidence: Array.isArray(plan.evidence) ? plan.evidence : [],
    }),
  )
}

/** 集合规范化：去重 + 稳定排序，仅用于绑定的精确比较与摘要。 */
function canonicalSet(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((item) => String(item)))].sort()
}

function canonicalBindingFields(binding) {
  return {
    kind: binding?.kind ?? null,
    taskId: binding?.taskId ?? null,
    planVersion: binding?.planVersion ?? null,
    planDigest: binding?.planDigest ?? null,
    workspaces: canonicalSet(binding?.workspaces),
    subtaskIds: canonicalSet(binding?.subtaskIds),
    scopeSummary: typeof binding?.scopeSummary === 'string' ? binding.scopeSummary : null,
  }
}

/**
 * 由**任务状态**派生的 canonical 方案批准绑定（不接受请求体覆盖）。
 *
 * 字段：`kind`（固定 `'plan-approval'`）、`taskId`、当前 `planVersion`、`planDigest`、
 * 精确工作区集合（排序）、子任务集合（跨工作区，排序）、范围摘要（规范化后文本）。
 * 业务在“消费来源前”和“store.mutate 内”各算一次：前者作为候选绑定交给宿主能力冻结，
 * 后者与宿主返回的冻结绑定做**精确相等**比较（集合语义同集合、不得子集/超集）。
 *
 * @param {object} task 任务记录（存储快照或 mutate 草稿）
 * @param {{ workspaces?: string[] | null, scopeSummary?: string | null }} [request]
 *   只接受**业务字段**。中枢会话归属（owner）是可信能力单独冻结的约束，不进业务绑定，
 *   由宿主在消费时作为 `source.hubSessionId` 单独返回。
 * @returns {{ kind: string, taskId: string, planVersion: string, planDigest: string,
 *   workspaces: string[], subtaskIds: string[], scopeSummary: string }}
 */
export function canonicalPlanBinding(task, { workspaces = null, scopeSummary = null } = {}) {
  if (!nonEmptyString(task?.id)) {
    throw new BadRequestError('task-id-required', '批准绑定需要任务身份', { details: { field: 'taskId' } })
  }
  const planVersion = currentPlanVersion(task)
  if (!planVersion) {
    throw new ConflictError('plan-not-ready', '任务还没有可批准的具体方案版本', { details: { taskId: task.id } })
  }
  const normalizedWorkspaces = normalizeApprovalWorkspaces(task, workspaces)
  const crossWorkspace = task.kind === 'cross-workspace'
  const subtaskIds = crossWorkspace
    ? (task.unifiedPlan?.subtasks ?? [])
        .filter(
          (entry) =>
            entry.status === 'reported' &&
            normalizedWorkspaces.some((path) => pathKey(path) === pathKey(entry.workspace)),
        )
        .map((entry) => entry.subtaskId)
    : []
  return {
    kind: APPROVAL_KIND,
    taskId: task.id.trim(),
    planVersion,
    planDigest: planContentDigest(task),
    workspaces: canonicalSet(normalizedWorkspaces),
    subtaskIds: canonicalSet(subtaskIds),
    scopeSummary: normalizeScopeSummary(scopeSummary),
  }
}

/** 绑定的精确比较：全部冻结字段相等；集合按集合语义比较，长度必须一致。 */
export function bindingMatches(expected, actual) {
  if (!expected || !actual) return false
  const left = canonicalBindingFields(expected)
  const right = canonicalBindingFields(actual)
  if (left.kind !== right.kind) return false
  if (left.taskId !== right.taskId) return false
  if (left.planVersion !== right.planVersion) return false
  if (left.planDigest !== right.planDigest) return false
  if (left.scopeSummary !== right.scopeSummary) return false
  const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item))
  return sameSet(left.workspaces, right.workspaces) && sameSet(left.subtaskIds, right.subtaskIds)
}

/** 绑定摘要：写入 approval.source.bindingDigest 的初版审计指纹。 */
export function actionBindingDigest(binding) {
  return sha256(stableStringify(canonicalBindingFields(binding)))
}

/** 解析宿主的单次消费端口：优先扁平 `resolver.consume`（当前 Host 模块形状），兼容 `resolver.capabilities.consume`。 */
function resolveConsumeCapability(resolver) {
  if (!resolver || typeof resolver !== 'object') return null
  if (typeof resolver.consume === 'function') return resolver
  const capabilities = resolver.capabilities
  if (capabilities && typeof capabilities.consume === 'function') return capabilities
  return null
}

function assertBindingShape(binding) {
  if (
    !binding ||
    typeof binding !== 'object' ||
    binding.kind !== APPROVAL_KIND ||
    !nonEmptyString(binding.taskId) ||
    !nonEmptyString(binding.planVersion) ||
    !nonEmptyString(binding.planDigest) ||
    !Array.isArray(binding.workspaces) ||
    !Array.isArray(binding.subtaskIds) ||
    typeof binding.scopeSummary !== 'string'
  ) {
    throw new HubError('approval-binding-required', '批准来源必须携带完整的冻结绑定；当前绑定不完整', {
      status: 403,
      details: { reason: 'binding-required', kind: APPROVAL_KIND },
    })
  }
}

/**
 * 校验并**单次消费**宿主记录的用户动作，同时核对冻结绑定。
 *
 * 真实宿主形状（task-6 契约）：`resolver.consume({ actionId, taskId, kind, binding })`
 * 在短生命能力内校验身份与**业务绑定**、同步单次消费，返回
 * `{ ok:true, actor?, binding:<frozen 业务绑定>, consumedAt, hubSessionId? }`；`resolve` 永久拒绝。
 * `hubSessionId` 是能力单独冻结的中枢会话归属（可信字段），不进业务 binding，也不来自模型输入；
 * 缺省归一为 null，由业务层按精确相等决定是否拒绝。
 * 兼容 `resolver.capabilities.consume` 同形接口。
 *
 * legacy 测试路径：仅当 resolver 显式带 `legacyTestOnly:true` 时退回 `resolve`
 * （真实 Host 不提供该标记；退回时绑定取候选值、归属为 null，仍由 mutate 内 CAS 防状态漂移）。
 *
 * @param {{ actionId?: string, taskId: string, kind?: string, binding: object, resolver?: object | null,
 *   code?: string, message?: string }} input
 * @returns {Promise<{ kind: string, actionId: string, actor: string | null, binding: object,
 *   bindingDigest: string, consumedAt: string | null, consumption: 'capability' | 'legacy',
 *   hubSessionId: string | null }>}
 */
export async function consumeUserActionSource({
  actionId,
  taskId,
  kind = APPROVAL_KIND,
  binding,
  resolver = null,
  code = 'approval-source-untrusted',
  message = '批准来源不可信',
}) {
  const reject = (reason, details = {}) => {
    throw new HubError(code, `${message}：${reason}`, {
      status: 403,
      details: { reason, kind, actionId: actionId ?? null, ...details },
    })
  }
  if (!nonEmptyString(actionId)) reject('action-id-missing')
  if (!nonEmptyString(taskId)) reject('task-id-required')
  if (!binding || typeof binding !== 'object') reject('binding-required')
  assertBindingShape(binding)
  const normalized = actionId.trim()

  const capability = resolveConsumeCapability(resolver)
  if (capability) {
    // Phase 1 只允许方案批准；宿主未声明 kinds 时同样只认 plan-approval。
    const kinds = Array.isArray(capability.kinds) ? capability.kinds : [APPROVAL_KIND]
    if (!kinds.includes(kind)) reject('kind-unsupported')
    let result
    try {
      result = await capability.consume({ actionId: normalized, taskId, kind, binding })
    } catch (error) {
      throw new HubError(code, `${message}：消费用户动作失败：${String(error?.message ?? error)}`, {
        status: 403,
        details: { reason: 'capability-failed', kind, actionId: normalized },
      })
    }
    if (!result || result.ok !== true) {
      const reason = nonEmptyString(result?.reason) ? result.reason.trim() : 'not-trusted'
      if (reason === 'already-consumed') {
        throw new HubError('approval-action-consumed', '该用户动作已被消费；批准需要重新确认', {
          status: 403,
          details: { reason, kind, actionId: normalized },
        })
      }
      reject(reason, { actionId: normalized })
    }
    if (!result.binding || typeof result.binding !== 'object') {
      reject('binding-required', { actionId: normalized })
    }
    if (!bindingMatches(result.binding, binding)) {
      reject('binding-mismatch', {
        actionId: normalized,
        expectedPlanVersion: binding.planVersion,
        frozenPlanVersion: result.binding?.planVersion ?? null,
      })
    }
    return {
      kind: TRUSTED_SOURCE_KIND,
      actionId: normalized,
      actor: nonEmptyString(result.actor) ? result.actor.trim() : null,
      binding: canonicalBindingFields(result.binding),
      bindingDigest: actionBindingDigest(result.binding),
      consumedAt: nonEmptyString(result.consumedAt) ? result.consumedAt.trim() : null,
      consumption: 'capability',
      // 可信能力单独冻结的中枢会话归属；不来自业务绑定与模型输入。
      hubSessionId: nonEmptyString(result.hubSessionId) ? result.hubSessionId.trim() : null,
    }
  }

  // legacy：只兼容显式标记的测试 resolver；真实 Host 的 resolve 永久拒绝，且不带该标记。
  if (resolver?.legacyTestOnly === true && typeof resolver.resolve === 'function') {
    let resolved
    try {
      resolved = await resolver.resolve({ actionId: normalized, taskId, kind })
    } catch (error) {
      reject('resolver-failed')
    }
    if (!(resolved === true || resolved?.ok === true)) {
      reject(nonEmptyString(resolved?.reason) ? resolved.reason.trim() : 'not-trusted')
    }
    return {
      kind: TRUSTED_SOURCE_KIND,
      actionId: normalized,
      actor: nonEmptyString(resolved?.actor) ? resolved.actor.trim() : null,
      binding: canonicalBindingFields(binding),
      bindingDigest: actionBindingDigest(binding),
      consumedAt: null,
      consumption: 'legacy',
      // legacy 测试路径没有可信能力冻结归属；业务按“无归属”精确比较（真实 Host 不会走这里）。
      hubSessionId: null,
    }
  }

  reject('resolver-capability-missing')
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
  // 审计字段只放 source（grantedBy 保持既有三字段契约）：消费方式、单次消费时间与冻结绑定摘要。
  const auditSource = {
    kind: source.kind,
    actionId: source.actionId,
    actor: source.actor ?? null,
    consumption: nonEmptyString(source.consumption) ? source.consumption : null,
    consumedAt: nonEmptyString(source.consumedAt) ? source.consumedAt : null,
    bindingDigest: nonEmptyString(source.bindingDigest) ? source.bindingDigest : null,
    hubSessionId: nonEmptyString(source.hubSessionId) ? source.hubSessionId : null,
  }
  return {
    id,
    taskId: task.id,
    subtaskIds: [...subtaskIds],
    planVersion,
    workspaces: [...workspaces],
    scopeSummary,
    grantedBy: { kind: source.kind, actionId: source.actionId, actor: source.actor ?? null },
    source: auditSource,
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
