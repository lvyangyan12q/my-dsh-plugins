/**
 * 对话入口「开始实施」的 L1 冻结绑定（task-49）。
 *
 * 本模块只负责**纯数据**：canonical 绑定生成、精确比较与输入验证；不读 store、不消费能力、
 * 不创建 worktree、不接线任何工具入口。真正的授权/首写 guard 由后续层（L2/L3/L4）实现。
 *
 * 字段来自**已审计的真实结构**：
 * - task：`id/kind/status/activeApprovalId/plan`（见 approval.js、implementation-service.js）；
 * - approval：`id/taskId/planVersion/workspaces/subtaskIds/scopeSummary/source`（见 buildApproval）；
 * - live baseline：git.inspect 返回 `{ root, branch, headCommit, dirty }`
 *   （见 implementation-service.js `this.git.inspect(...)`）；
 * - persisted baseline：task.baseline 持久化形状 `{ repoPath, repoBranch, headCommit, dirty }`
 *   （见 implementation-service.js 写 baseline 的分支）。
 *
 * **baseline 转换边界（显式、无别名兜底）**：
 * - `startBaselineFromInspect()` 只接受 live git.inspect 的 `root/branch/headCommit/dirty`；
 * - `startBaselineFromPersisted()` 只接受持久事实的 `repoPath/repoBranch/headCommit/dirty`；
 * - 两者都产出同一个 canonical 形状 `{ repoRoot, branch, headCommit, dirty }`；
 * - 从不使用 `raw.root ?? raw.repoRoot ?? raw.repoPath` 之类的兜底；字段名不匹配即拒绝。
 *
 * **approval source（严格可信字段，不盲克隆）**：
 * 只冻结 `kind/consumption/bindingDigest/hubSessionId/actor/consumedAt`，且要求
 * `kind === 'user-action'`、`consumption === 'capability'`（legacy 不放行）、
 * `bindingDigest` 为 sha256 hex、`hubSessionId` 非空；`actionId`/任意未知字段不进入绑定。
 *
 * **比较器**：不复用 plan 的 `bindingMatches`/`actionBindingDigest`——它们经
 * `canonicalBindingFields` 会丢弃 baseline，且 kind/字段集合不同。这里用独立的
 * `startBindingMatches()`，baseline 四个字段全部参与精确比较。
 */
import { isDeepStrictEqual } from 'node:util'
import { actionBindingDigest, canonicalPlanBinding, currentPlanVersion, planContentDigest } from './approval.js'
import { HubError } from './errors.js'
import { nonEmptyString } from './util/strings.js'

/** 开始实施能力的固定 kind。 */
export const START_BINDING_KIND = 'implementation-start'

/** expectedStartBinding 输入本身非法（显式 null 或畸形形状）。 */
export const START_BINDING_INVALID = 'implementation/start-binding-invalid'

const BINDING_KEYS = Object.freeze([
  'kind',
  'taskId',
  'approvalId',
  'approvalSource',
  'planVersion',
  'planDigest',
  'workspaces',
  'subtaskIds',
  'scopeSummary',
  'baseline',
])

const BASELINE_KEYS = Object.freeze(['repoRoot', 'branch', 'headCommit', 'dirty'])
const SOURCE_FIELDS = Object.freeze(['kind', 'consumption', 'bindingDigest', 'hubSessionId', 'actor', 'consumedAt'])

function invalid(reason, message) {
  return new HubError(START_BINDING_INVALID, `开始实施绑定非法：${message}`, {
    status: 400,
    details: { reason },
  })
}

function approvalExpired(details = {}) {
  return new HubError('implementation/approval-expired', '批准已过期或与当前方案不一致，需要重新批准', {
    status: 409,
    details,
  })
}

function canonicalSet(values, field) {
  if (!Array.isArray(values)) throw invalid(`${field}-invalid`, `${field} 必须是字符串数组`)
  const cleaned = values.map((value) => {
    if (!nonEmptyString(value)) throw invalid(`${field}-invalid`, `${field} 含空值或非字符串`)
    return value.trim()
  })
  return [...new Set(cleaned)].sort()
}

function canonicalApprovalSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw invalid('approval-source-invalid', 'approval.source 必须是对象')
  }
  if (source.kind !== 'user-action') {
    throw invalid('approval-source-kind', 'approval.source.kind 必须是 user-action')
  }
  if (source.consumption !== 'capability') {
    throw invalid('approval-source-consumption', 'approval.source.consumption 必须是 capability（legacy 不能授权开始实施）')
  }
  if (typeof source.bindingDigest !== 'string' || !/^[0-9a-f]{64}$/i.test(source.bindingDigest)) {
    throw invalid('approval-source-digest', 'approval.source.bindingDigest 必须是 sha256 hex')
  }
  if (!nonEmptyString(source.hubSessionId)) {
    throw invalid('approval-source-hub-session', 'approval.source.hubSessionId 不能为空')
  }
  // actor/consumedAt 是审计事实：允许显式 null 缺省，但不把数字/对象/空串等非法值静默归 null。
  const optionalSourceText = (value, field) => {
    if (value === undefined || value === null) return null
    if (typeof value !== 'string' || value.trim() === '') {
      throw invalid(`approval-source-${field}`, `approval.source.${field} 必须是非空字符串或 null`)
    }
    return value.trim()
  }
  const actor = optionalSourceText(source.actor, 'actor')
  const consumedAt = optionalSourceText(source.consumedAt, 'consumed-at')
  // 显式白名单：只冻结这些严格字段；actionId 与其它 source 字段不进入绑定。
  return {
    kind: 'user-action',
    consumption: 'capability',
    bindingDigest: source.bindingDigest.toLowerCase(),
    hubSessionId: source.hubSessionId.trim(),
    actor,
    consumedAt,
  }
}

function normalizeCanonicalBaseline(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('baseline-invalid', 'baseline 必须是对象')
  }
  const extra = Object.keys(value).filter((key) => !BASELINE_KEYS.includes(key))
  if (extra.length > 0) {
    throw invalid('baseline-alias', `baseline 只接受 canonical 字段 ${BASELINE_KEYS.join('/')}，拒绝 ${extra.join(',')}`)
  }
  if (!nonEmptyString(value.repoRoot)) throw invalid('baseline-repo-root', 'baseline.repoRoot 不能为空')
  if (!nonEmptyString(value.branch)) throw invalid('baseline-branch', 'baseline.branch 不能为空')
  if (!nonEmptyString(value.headCommit)) throw invalid('baseline-head', 'baseline.headCommit 不能为空')
  if (typeof value.dirty !== 'boolean') throw invalid('baseline-dirty', 'baseline.dirty 必须是布尔')
  return {
    repoRoot: value.repoRoot.trim(),
    branch: value.branch.trim(),
    headCommit: value.headCommit.trim(),
    dirty: value.dirty,
  }
}

/**
 * live git.inspect → canonical baseline。唯一允许读取 `root/branch/headCommit/dirty` 的边界。
 * @param {{ root?: unknown, branch?: unknown, headCommit?: unknown, dirty?: unknown }} repo
 */
export function startBaselineFromInspect(repo) {
  if (!repo || typeof repo !== 'object' || Array.isArray(repo)) {
    throw invalid('baseline-inspect-invalid', 'git.inspect 结果必须是对象')
  }
  if (!nonEmptyString(repo.root)) throw invalid('baseline-repo-root', 'git.inspect.root 不能为空')
  if (!nonEmptyString(repo.branch)) throw invalid('baseline-branch', 'git.inspect.branch 不能为空')
  if (!nonEmptyString(repo.headCommit)) throw invalid('baseline-head', 'git.inspect.headCommit 不能为空')
  if (typeof repo.dirty !== 'boolean') throw invalid('baseline-dirty', 'git.inspect.dirty 必须是布尔')
  return { repoRoot: repo.root.trim(), branch: repo.branch.trim(), headCommit: repo.headCommit.trim(), dirty: repo.dirty }
}

/**
 * 持久 task.baseline → canonical baseline。只接受 `repoPath/repoBranch/headCommit/dirty`。
 * @param {{ repoPath?: unknown, repoBranch?: unknown, headCommit?: unknown, dirty?: unknown }} baseline
 */
export function startBaselineFromPersisted(baseline) {
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) {
    throw invalid('baseline-persisted-invalid', '持久 baseline 必须是对象')
  }
  if (!nonEmptyString(baseline.repoPath)) throw invalid('baseline-repo-root', 'persisted repoPath 不能为空')
  if (!nonEmptyString(baseline.repoBranch)) throw invalid('baseline-branch', 'persisted repoBranch 不能为空')
  if (!nonEmptyString(baseline.headCommit)) throw invalid('baseline-head', 'persisted headCommit 不能为空')
  if (typeof baseline.dirty !== 'boolean') throw invalid('baseline-dirty', 'persisted dirty 必须是布尔')
  return {
    repoRoot: baseline.repoPath.trim(),
    branch: baseline.repoBranch.trim(),
    headCommit: baseline.headCommit.trim(),
    dirty: baseline.dirty,
  }
}

/**
 * 由真实 task/approval 与已确认 baseline 生成 canonical start binding。
 *
 * 调用时机（后续层）：确认卡展示前，服务端只读快照；本函数不做 I/O。
 * `planVersion`/`planDigest` 取任务**当前**方案；批准版本必须与当前方案一致，否则视为过期。
 * 批准范围字段（workspaces/subtaskIds/scopeSummary 与 source）取批准记录，不取模型输入。
 *
 * @param {object} task 任务记录（真实快照或 draft）
 * @param {{ approval: object, baseline: object }} input
 * @returns {object} 冻结绑定（字段顺序固定）
 */
export function canonicalStartBinding(task, { approval, baseline } = {}) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) throw invalid('task-invalid', 'task 必须是对象')
  if (!nonEmptyString(task.id)) throw invalid('task-id', 'task.id 不能为空')
  const taskId = task.id.trim()
  if (task.kind === 'cross-workspace') {
    throw new HubError('cross-workspace-start-unsupported', '跨工作区任务暂不支持对话入口开始实施', {
      status: 409,
      details: { taskId },
    })
  }
  if (!approval || typeof approval !== 'object' || Array.isArray(approval)) {
    throw invalid('approval-invalid', 'approval 必须是对象')
  }
  if (!nonEmptyString(approval.id)) throw invalid('approval-id', 'approval.id 不能为空')
  if (!nonEmptyString(approval.taskId) || approval.taskId.trim() !== taskId) {
    throw invalid('approval-task', 'approval.taskId 必须与任务一致')
  }
  if (!nonEmptyString(task.activeApprovalId) || task.activeApprovalId.trim() !== approval.id.trim()) {
    throw invalid('approval-active', '任务当前生效批准与 approval 不一致')
  }
  const planVersion = currentPlanVersion(task)
  if (!nonEmptyString(planVersion)) throw approvalExpired({ taskId, reason: 'plan-missing' })
  if (!nonEmptyString(approval.planVersion) || approval.planVersion.trim() !== planVersion) {
    throw approvalExpired({ taskId, approvalId: approval.id, frozen: approval.planVersion ?? null, current: planVersion })
  }
  const planDigest = planContentDigest(task)
  if (!nonEmptyString(planDigest)) throw approvalExpired({ taskId, reason: 'plan-digest-missing' })
  const approvalSource = canonicalApprovalSource(approval.source)
  // Phase 1 start 只支持单工作区；plan canonical 对单工作区恒为 subtaskIds:[]。
  // 非空 approval.subtaskIds 不能被摘要校验“绕过”，必须在生成 start 绑定前显式拒绝。
  if (approval.subtaskIds !== undefined && !Array.isArray(approval.subtaskIds)) {
    throw invalid('approval-subtasks', 'approval.subtaskIds 必须是数组')
  }
  if (Array.isArray(approval.subtaskIds) && approval.subtaskIds.length > 0) {
    throw approvalExpired({
      taskId,
      approvalId: approval.id,
      reason: 'single-workspace-subtask-ids',
    })
  }
  // 旧批准不得被“同版本内容/范围变化”升级：用 plan canonical + actionBindingDigest
  // 复算批准时的摘要，必须与 approval.source.bindingDigest 一致。
  // 这里只校验**批准原始摘要**；start 绑定自身的比较仍由 startBindingMatches 独立负责。
  let approvedDigest
  try {
    approvedDigest = actionBindingDigest(canonicalPlanBinding(task, {
      workspaces: approval.workspaces,
      scopeSummary: approval.scopeSummary,
    }))
  } catch {
    throw approvalExpired({ taskId, approvalId: approval.id, reason: 'approval-digest-invalid' })
  }
  if (approvalSource.bindingDigest !== approvedDigest) {
    throw approvalExpired({
      taskId,
      approvalId: approval.id,
      reason: 'approval-digest-mismatch',
      approved: approvalSource.bindingDigest,
      current: approvedDigest,
    })
  }
  const workspaces = canonicalSet(approval.workspaces, 'workspaces')
  if (workspaces.length === 0) throw invalid('workspaces-empty', 'approval.workspaces 不能为空')
  const subtaskIds = canonicalSet(approval.subtaskIds === undefined ? [] : approval.subtaskIds, 'subtaskIds')
  if (!nonEmptyString(approval.scopeSummary)) throw invalid('scope-summary', 'approval.scopeSummary 不能为空')
  const canonicalBaseline = normalizeCanonicalBaseline(baseline)
  if (canonicalBaseline.dirty !== false) {
    throw new HubError('implementation/baseline-confirmation-required', '受控开始实施只接受 clean 基线；脏基线需要另行确认', {
      status: 409,
      details: { taskId, baseline: canonicalBaseline },
    })
  }
  return {
    kind: START_BINDING_KIND,
    taskId,
    approvalId: approval.id.trim(),
    approvalSource,
    planVersion,
    planDigest,
    workspaces,
    subtaskIds,
    scopeSummary: approval.scopeSummary,
    baseline: canonicalBaseline,
  }
}

/**
 * 校验并规范化一份 canonical start binding（内部 expected 值或持久/传输形状的候选值）。
 * 未知字段拒绝，避免两套绑定字段悄悄并存。
 * @param {unknown} value
 * @returns {object}
 */
export function normalizeStartBinding(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('binding-invalid', '绑定必须是对象')
  }
  const extra = Object.keys(value).filter((key) => !BINDING_KEYS.includes(key))
  if (extra.length > 0) throw invalid('binding-unknown-field', `绑定含未知字段：${extra.join(',')}`)
  if (value.kind !== START_BINDING_KIND) throw invalid('binding-kind', `绑定 kind 必须是 ${START_BINDING_KIND}`)
  if (!nonEmptyString(value.taskId)) throw invalid('binding-task', 'taskId 不能为空')
  if (!nonEmptyString(value.approvalId)) throw invalid('binding-approval', 'approvalId 不能为空')
  if (!nonEmptyString(value.planVersion)) throw invalid('binding-plan-version', 'planVersion 不能为空')
  if (typeof value.planDigest !== 'string' || !/^[0-9a-f]{64}$/i.test(value.planDigest)) {
    throw invalid('binding-plan-digest', 'planDigest 必须是 sha256 hex')
  }
  if (!nonEmptyString(value.scopeSummary)) throw invalid('binding-scope', 'scopeSummary 不能为空')
  const workspaces = canonicalSet(value.workspaces, 'workspaces')
  if (workspaces.length === 0) throw invalid('binding-workspaces-empty', 'workspaces 不能为空')
  // expectedStartBinding 是完整绑定：subtaskIds 必须显式存在（即使是空数组），
  // 不允许缺字段被默认成 [] 与“确实无子任务”混为一谈。canonicalStartBinding 可对
  // legacy 批准记录单独决定缺省，但本函数是预期的安全边界，不做该兜底。
  if (!Object.hasOwn(value, 'subtaskIds') || !Array.isArray(value.subtaskIds)) {
    throw invalid('binding-subtask-ids-missing', 'subtaskIds 必须显式提供为字符串数组')
  }
  return {
    kind: START_BINDING_KIND,
    taskId: value.taskId.trim(),
    approvalId: value.approvalId.trim(),
    approvalSource: canonicalApprovalSource(value.approvalSource),
    planVersion: value.planVersion.trim(),
    planDigest: value.planDigest.toLowerCase(),
    workspaces,
    subtaskIds: canonicalSet(value.subtaskIds, 'subtaskIds'),
    scopeSummary: value.scopeSummary,
    baseline: normalizeCanonicalBaseline(value.baseline),
  }
}

/**
 * 解析 service 侧 `options.expectedStartBinding`：
 * - `undefined` ⇒ legacy/HTTP 路径（不启用 start 授权 guard）；与 hub-binding 的约定一致；
 * - 显式 `null` 或畸形 ⇒ fail closed（`START_BINDING_INVALID`），不能当 no-op。
 * @param {unknown} expected
 * @returns {object | undefined}
 */
export function normalizeExpectedStartBinding(expected) {
  if (expected === undefined) return undefined
  if (expected === null) {
    throw invalid('expected-null', 'expectedStartBinding 不能显式为 null：不启用 guard 请省略该参数')
  }
  return normalizeStartBinding(expected)
}

/**
 * start 绑定的精确比较：kind/approvalId/approvalSource/planVersion/planDigest/workspaces/
 * subtaskIds/scopeSummary/baseline 全部相等；集合顺序无关、长度必须一致。
 * 任一侧畸形都返回 false（fail closed），不抛异常影响调用方 guard 流程。
 * @param {unknown} expected
 * @param {unknown} actual
 * @returns {boolean}
 */
export function startBindingMatches(expected, actual) {
  let left
  let right
  try {
    left = normalizeStartBinding(expected)
    right = normalizeStartBinding(actual)
  } catch {
    return false
  }
  return isDeepStrictEqual(left, right)
}