/**
 * 中枢会话绑定与非授权业务门面（hub-facade）。
 *
 * 设计边界：
 * - **门面不是授权层**。工具调用方只能传业务输入；`sessionId` / `actionId` / `by` /
 *   `grantedBy` 等权威字段一律拒绝（不在白名单，或命中禁用字段即 fail closed）。
 *   身份只来自真实工具运行上下文里的 `agent`，并由 `resolveAgent(sessionId)` 返回的
 *   精确实例比对确认；`session.header.origin === 'subagent'` 直接拒绝。
 * - **持久绑定**：`service.store` 的 `hubBindings` 表（taskId → `{ sessionId, boundAt }`）。
 *   旧 `state.json` 缺表即视为空表（读时 `?? {}`，写时 `??=`）。提交成功后写入绑定；
 *   已有 taskId 的修改类操作先验证绑定，未绑定或属于其他中枢会话一律拒绝修改
 *   （读操作可发现任务并提示用 `adopt_hub` 接管）。
 *   绑定写入是 **compare-and-set**：先冻结绑定快照，`store.mutate` 内精确比较（session 与
 *   boundAt 都相同）后才写；并发接管/记录变化一律 `hub/binding-changed`，绝不覆盖对方绑定。
 *   `submit_analysis` 对既有任务只比较、不重写；新任务只在“仍无绑定”时写入。
 * - **adopt_hub 必须经人类确认**：只有注入的 `requestAdoption` 端口返回确认才写绑定；
 *   端口缺失、确认异常或未确认都 fail closed。确认等待期间若调用被取消、会话失效或绑定
 *   被并发变更（CAS 失败），都不写绑定；工具不能自行接管任务。
 * - **request_plan_approval 只委托**注入的 `requestPlanApproval`；缺失即 fail closed。
 *   任务必须已绑定到当前中枢会话（否则零 callback）；参数只接受 `taskId` 与可选的
 *   `planVersion`（仅用于与任务当前方案核对，不一致即拒绝）。回调只收到**有界展示上下文**
 *   `facts`（`displayOnly:true`，不是批准真相——批准事实由确认模块直接读取原始 store 并经
 *   可信用户动作登记）；回调返回 `{ok:false,...}` 时保持失败语义（外层 ok:false）。
 * - **返回值是普通 JSON object**（工具层自行序列化）：成功
 *   `{ ok: true, operation, ...payload }`，失败
 *   `{ ok: false, operation, code, message, ...结构化字段 }`；`execute` 永不抛出。
 *   输出有界（深度/数组/字符串上限）且移除内部 `actionId`，不会剪成非法 JSON。
 * - 本模块不接通知、不创建/取消执行会话之外的动作；业务事实仍由 hub-service 写入。
 */
import { nonEmptyString } from './util/strings.js'
import { attachDeliveryEvidence } from './task-delivery-evidence.js'
import { HUB_TASK_EVIDENCE, projectTaskEvidence } from './task-evidence.js'
import {
  HUB_BINDING_CHANGED,
  normalizeHubBinding,
  sameHubBinding,
} from './hub-binding.js'

/** 门面允许的 operation（工具层应只暴露这些）。 */
export const HUB_FACADE_OPERATIONS = Object.freeze([
  'submit_analysis',
  'list_tasks',
  'get_task',
  'followup',
  'stop',
  'verify_stop',
  'recovery',
  'adopt_hub',
  'request_plan_approval',
  'request_implementation_start',
  'request_result_acceptance',
  'request_analysis_revision',
])

/**
 * 权威字段：模型输入里出现即拒绝（身份、授权来源、调用上下文只能来自宿主/工具运行时）。
 * `agent`/`callId` 是 execute 参数，不允许由模型塞进 input。
 */
export const HUB_AUTHORITY_FIELDS = Object.freeze([
  'sessionId',
  'agentSessionId',
  'hubSessionId',
  'actionId',
  'grantedBy',
  'by',
  'actor',
  'principal',
  'agent',
  'callId',
  'origin',
])

/** 每个 operation 接受的 input 字段（严格白名单；`taskId` 是目标标识，不是授权字段）。 */
const INPUT_FIELDS = Object.freeze({
  submit_analysis: ['description', 'title', 'workspace', 'workspaces', 'topic', 'taskId'],
  list_tasks: [],
  get_task: ['taskId'],
  followup: ['taskId', 'content', 'kind', 'questionId'],
  stop: ['taskId', 'reason', 'waitTimeoutMs'],
  verify_stop: ['taskId', 'waitTimeoutMs'],
  recovery: [],
  adopt_hub: ['taskId'],
  request_plan_approval: ['taskId', 'planVersion'],
  request_implementation_start: ['taskId'],
  request_result_acceptance: ['taskId'],
  request_analysis_revision: ['taskId'],
})

/**
 * 输出预算：除了单值形状（深度/数组/字符串）还有**全局预算**（对象 key 数、总节点数、
 * 总字符数），保证任何返回值都有确定上界，而不是“每个字段都不大但总数无界”。
 */
const LIMITS = Object.freeze({
  depth: 8,
  array: 50,
  keys: 200,
  string: 4000,
  nodes: 5000,
  chars: 128_000,
  tasks: 50,
})

/** 供测试/调用方读取的冻结预算（只读）。 */
export const BOUNDED_JSON_LIMITS = LIMITS

const REDACTED_OUTPUT_KEYS = new Set(['actionId'])
const TRUNCATED = '[truncated]'

const success = (operation, payload = {}) => ({ ok: true, operation, ...payload })

const failure = (operation, code, message, extra = {}) => ({
  ok: false,
  operation,
  code,
  message,
  ...extra,
})

/** 合并多个 AbortSignal（含插件生命周期）；0 个返回 null，1 个原样返回。 */
function combineSignals(...signals) {
  const list = signals.filter(
    (item) => item && typeof item.aborted === 'boolean' && typeof item.addEventListener === 'function',
  )
  if (list.length === 0) return null
  if (list.length === 1) return list[0]
  return AbortSignal.any(list)
}

/** 会话身份：只接受真实工具上下文里的 agent.session.id。 */
function sessionIdOf(agent) {
  const id = agent?.session?.id
  return nonEmptyString(id) ? id.trim() : null
}

/** 子会话（subagent）不得从中枢门面发起业务动作。 */
function isSubagent(agent) {
  return agent?.session?.header?.origin === 'subagent' || agent?.origin === 'subagent'
}

/**
 * 把值裁剪成有界、可 JSON 序列化的副本。
 *
 * 单值形状上限：深度、数组元素数、字符串长度；**全局预算**（一次调用共享）：
 * 对象 key 数、访问节点总数、保留字符总数。超预算的部分用 `[truncated]` 替代或省略，
 * 结果始终是合法 JSON（`jsonSafe` 再做序列化校验）。内部 `actionId` 一律丢弃，
 * 循环引用标记为 `[circular]`。
 *
 * 注意：函数只约束**传给它的值**；外层信封（`ok`/`operation`/`code`/`needsAdoption` 等）
 * 由调用方单独构造，不经过这里，因此预算耗尽也不会破坏这些字段。
 * @param {unknown} value
 * @param {{ depth?: number, seen?: Set<object>, budget?: { nodes: number, chars: number } }} [state]
 * @returns {unknown}
 */
export function boundedJson(value, state = {}) {
  const budget = state.budget ?? (state.budget = { nodes: 0, chars: 0 })
  const depth = state.depth ?? 0
  const seen = state.seen ?? new Set()

  budget.nodes += 1
  if (budget.nodes > LIMITS.nodes) return TRUNCATED

  if (value === null || value === undefined) return null
  const type = typeof value
  if (type === 'string') {
    const kept = value.length <= LIMITS.string ? value : `${value.slice(0, LIMITS.string)}…${TRUNCATED}`
    if (budget.chars + kept.length > LIMITS.chars) {
      budget.chars = LIMITS.chars
      return TRUNCATED
    }
    budget.chars += kept.length
    return kept
  }
  if (type === 'number') return Number.isFinite(value) ? value : null
  if (type === 'boolean') return value
  if (type === 'bigint') {
    const text = String(value)
    if (budget.chars + text.length > LIMITS.chars) {
      budget.chars = LIMITS.chars
      return TRUNCATED
    }
    budget.chars += text.length
    return text
  }
  if (type !== 'object') return null

  if (budget.chars >= LIMITS.chars) return TRUNCATED
  if (seen.has(value)) return '[circular]'
  if (depth >= LIMITS.depth) return TRUNCATED
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const out = []
      for (const item of value.slice(0, LIMITS.array)) {
        if (budget.nodes >= LIMITS.nodes || budget.chars >= LIMITS.chars) {
          out.push(TRUNCATED)
          break
        }
        out.push(boundedJson(item, { depth: depth + 1, seen, budget }))
      }
      return out
    }
    const out = {}
    let keys = 0
    for (const [key, item] of Object.entries(value)) {
      if (REDACTED_OUTPUT_KEYS.has(key)) continue
      if (keys >= LIMITS.keys) break
      if (budget.nodes >= LIMITS.nodes || budget.chars >= LIMITS.chars) break
      if (budget.chars + key.length > LIMITS.chars) {
        budget.chars = LIMITS.chars
        break
      }
      budget.chars += key.length
      keys += 1
      out[key] = boundedJson(item, { depth: depth + 1, seen, budget })
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/** boundedJson + 可序列化校验：不可序列化时返回 `{ ok:false }` 而不是抛出。 */
function jsonSafe(value) {
  const bounded = boundedJson(value)
  try {
    JSON.stringify(bounded)
    return { ok: true, value: bounded }
  } catch {
    return { ok: false }
  }
}

/** 绑定表读取：旧 state 缺表即空表。 */
function readBindings(service) {
  return service.store.read().then((state) => {
    const table = state?.hubBindings
    return table && typeof table === 'object' && !Array.isArray(table) ? table : {}
  })
}

function bindingSessionId(table, taskId) {
  const entry = table?.[taskId]
  if (typeof entry === 'string') return nonEmptyString(entry) ? entry.trim() : null
  return nonEmptyString(entry?.sessionId) ? entry.sessionId.trim() : null
}

/** `bound`（本会话）| `unbound` | `other`（其他中枢会话）。 */
function bindingStatus(table, taskId, sessionId) {
  const owner = bindingSessionId(table, taskId)
  if (owner === null) return 'unbound'
  return owner === sessionId ? 'bound' : 'other'
}

function bindingLabel(table, taskId, sessionId) {
  const owner = bindingSessionId(table, taskId)
  if (owner === null) return 'unbound'
  return owner === sessionId ? 'bound' : 'other-session'
}

/**
 * 绑定快照与精确比较统一来自 `./hub-binding.js`（与 service 入口 guard 共用同一实现，
 * 避免门面 CAS 与 service guard 的比较语义漂移）。
 */
const bindingSnapshot = normalizeHubBinding
const sameBinding = sameHubBinding

/**
 * 以 compare-and-set 写入绑定：只有 `state.hubBindings[taskId]` 仍等于 `expected` 快照时才写。
 * - `expected === undefined` 表示“当时没有绑定”，任何后出现的绑定都算 CAS 失败；
 * - CAS 失败（并发接管/记录变化）与写盘失败都返回 `{ ok:false, reason }`，绝不覆盖对方绑定。
 * @param {object} service
 * @param {{ taskId: string, sessionId: string, expected: object | undefined, at: string }} request
 * @returns {Promise<{ ok: boolean, reason?: 'cas-mismatch' | 'write-failed' }>}
 */
async function bindTask(service, { taskId, sessionId, expected, at, signal = null, isCurrentService = null }) {
  try {
    await service.store.mutate((state) => {
      // 可信同步 beforeCommit guard：必须是 mutator 第一行、且在 persist/任何 state 变更之前。
      // mutate 排队期间 dispose/reload 也会在真正执行时被拒——绝不允许写旧 store。
      signal?.throwIfAborted?.()
      if (typeof isCurrentService === 'function' && !isCurrentService(service)) {
        throw Object.assign(new Error('hub service replaced'), { code: 'hub/service-reloaded' })
      }
      const table = state.hubBindings
      const current = table && typeof table === 'object' && !Array.isArray(table) ? table[taskId] : undefined
      if (!sameBinding(current, expected)) {
        throw Object.assign(new Error('hub binding changed'), { code: HUB_BINDING_CHANGED })
      }
      state.hubBindings ??= {}
      state.hubBindings[taskId] = { sessionId, boundAt: at }
    })
    return { ok: true }
  } catch (error) {
    if (error?.code === HUB_BINDING_CHANGED) return { ok: false, reason: 'cas-mismatch' }
    if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') return { ok: false, reason: 'aborted' }
    if (error?.code === 'hub/service-reloaded') return { ok: false, reason: 'service-reloaded' }
    return { ok: false, reason: 'write-failed' }
  }
}

function requireTaskId(input) {
  return nonEmptyString(input?.taskId) ? input.taskId.trim() : null
}

/**
 * 开始实施确认模块暴露给门面的 code 白名单与固定文案。
 * 端口返回值不能原样当安全输出：未知 code / 任意 message 一律降级为 outcome-unknown。
 */
const START_SAFE_MESSAGES = Object.freeze({
  'confirmation-unavailable': '用户确认服务尚未就绪或已失效',
  'confirmation-pending': '该任务已有待回答的开始实施确认卡',
  'confirmation-aborted': '开始实施确认已取消或超时',
  'confirmation-too-large': '开始实施材料过长，无法完整展示；请缩小方案范围',
  'confirmation-failed': '开始实施确认失败；未产生新的实施许可',
  'not-confirmed': '未获得明确的开始实施确认，任务保持原状',
  'hub/task-required': '开始实施需要 taskId',
  'hub/task-unbound': '任务尚未绑定到当前中枢会话',
  'hub/task-other-session': '任务属于另一个中枢会话',
  'hub/binding-changed': '任务归属在确认后发生变化；请重新确认',
  'hub/binding-unverified': '任务归属在开始实施后无法核实；请人工核对',
  'hub/binding-expected-invalid': '开始实施绑定参数非法',
  'implementation/start-binding-changed': '开始实施绑定在确认后发生变化；请重新确认',
  'implementation/start-rejected': '开始实施未被接纳；未产生新的实施事实',
  'implementation/start-outcome-unknown': '开始实施结果未知（可能已产生副作用）；请人工核对，不要直接重试',
  'implementation/approval-expired': '批准已过期或与当前方案不一致；需要重新批准',
  'implementation/baseline-confirmation-required': '受控开始实施只接受 clean 基线',
  'implementation/baseline-changed': '实施基线在确认后发生变化；请重新确认',
  'implementation-already-started': '任务已有实施事实；不能重复开始实施',
  'task-not-approved': '只有已批准方案的任务可以开始实施',
  'task-stopping': '任务处于停止状态，禁止新的实施派发',
  'task-stopped': '任务已停止，禁止新的实施派发',
  'task-stop-failed': '任务停止未确认，禁止新的实施派发',
  'approval-required': '任务没有生效中的方案批准；需要用户先批准具体方案版本',
  'cross-workspace-start-unsupported': '跨工作区任务暂不支持对话入口开始实施',
  'workspace-required': '任务缺少工作区，无法创建任务 worktree',
  'workspace-not-git': '工作区不是 Git 仓库，首版不进入实施',
  'workspace-not-git-root': '工作区不是 Git 仓库根目录',
  'git-port-missing': '未配置 git 端口，无法确认实施基线',
  'implementation/baseline-check-failed': '无法确认实施基线；未产生任何写入',
  'implementation/start-binding-invalid': '开始实施绑定非法',
  'worktree-create-failed': '创建任务 worktree 失败；未写“已创建”事实',
  'implementation-session-create-failed': '创建实施会话失败；未投递实施提示',
  'implementation-sandbox-not-enforced': '宿主未确认实施会话沙箱生效；未投递实施提示',
  'prompt-not-accepted': '宿主未接纳实施请求；未进入实施',
  'implementation/delivery-unknown': '实施提示投递结果未知；状态不确定，需人工核对',
  'implementation/delivery-persist-failed': '实施投递事实落盘失败；未确认派发',
  'implementation-fact-persist-failed': '实施提示已被宿主接纳，但最终事实落盘失败；需人工核对',
  'approval-action-consumed': '该开始实施确认已被消费；需要重新确认',
  'implementation/start-binding-mismatch': '开始实施确认绑定与冻结绑定不一致',
  'implementation/controlled-options-invalid': '开始实施受控参数非法；未产生任何写入',
  'implementation/controlled-input-invalid': '开始实施不接受模型覆盖参数；权威只来自服务端绑定',
  'implementation/start-consume-failed': '开始实施确认能力校验失败；未产生任何写入',
  'implementation/state-changed': '任务或批准状态在确认后发生变化；请重新确认',
  'implementation/first-write-failed': '实施尝试落盘失败；未产生实施事实',
  'dispatch-aborted-by-stop': '停止请求先于投递完成；未继续派发实施请求',
})

function safeStartCode(code) {
  return typeof code === 'string' && Object.hasOwn(START_SAFE_MESSAGES, code)
    ? code
    : 'implementation/start-outcome-unknown'
}

function startBooleanOrNull(value) {
  if (value === true) return true
  if (value === false) return false
  return null
}

const START_SAFE_OUTCOMES = new Set([
  'implementation_started',
  'attention_required',
  'dispatch_blocked_by_stop',
  'not-accepted',
  'implementation_cancelled',
  'baseline_confirmation_required',
])

/** 只投影固定字段与类型；不复制任意对象/actionId/cause/token。 */
function projectStartResult(value) {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const delivery = source.delivery !== null && typeof source.delivery === 'object' && !Array.isArray(source.delivery)
    ? {
        promptAccepted: startBooleanOrNull(source.delivery.promptAccepted),
        factPersisted: source.delivery.factPersisted === true,
        uncertain: source.delivery.uncertain === true || source.delivery.promptAccepted === undefined,
      }
    : null
  const error = source.error !== null && typeof source.error === 'object' && !Array.isArray(source.error)
    ? { code: safeStartCode(source.error.code), message: START_SAFE_MESSAGES[safeStartCode(source.error.code)] }
    : null
  const projected = {
    accepted: startBooleanOrNull(source.accepted),
    started: startBooleanOrNull(source.started),
    outcome: typeof source.outcome === 'string' && START_SAFE_OUTCOMES.has(source.outcome)
      ? source.outcome
      : null,
    dispatched: startBooleanOrNull(source.dispatched),
    delivery,
    error,
  }
  for (const key of ['needsAdoption', 'bindingUnverified', 'needsVerification', 'uncertain']) {
    if (typeof source[key] === 'boolean') projected[key] = source[key]
  }
  return projected
}

function failureStartUnknown(operation, taskId) {
  return failure(operation, 'implementation/start-outcome-unknown', START_SAFE_MESSAGES['implementation/start-outcome-unknown'], {
    taskId,
    accepted: null,
    started: null,
    outcome: null,
    dispatched: null,
    delivery: null,
    error: null,
    needsVerification: true,
    uncertain: true,
  })
}

/** 把服务层/宿主错误映射成结构化失败对象（不带 stack、不带内部 actionId）。 */
function mapError(operation, error) {
  const code = nonEmptyString(error?.code) ? error.code.trim() : 'hub/internal-error'
  const message = nonEmptyString(error?.message) ? error.message : String(error)
  // 入口 guard 拒绝 = 命令在首写事务里就被拒，**没有任何副作用**：明确 dispatched:false。
  if (code === HUB_BINDING_CHANGED) {
    const taskId = nonEmptyString(error?.details?.taskId) ? error.details.taskId : null
    return failure(operation, code, message, {
      taskId,
      needsAdoption: true,
      accepted: false,
      dispatched: false,
      binding: { bound: false, taskId },
    })
  }
  const extra = {}
  if (error?.details !== undefined) {
    const details = jsonSafe(error.details)
    if (details.ok) extra.details = details.value
  }
  return failure(operation, code, message, extra)
}

function normalizeInput(input) {
  if (input === undefined || input === null) return { ok: true, value: {} }
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'hub/invalid-input', message: 'input 必须是普通对象' }
  }
  return { ok: true, value: input }
}

/** 校验 input 的字段白名单与权威字段禁用清单。 */
function validateInput(operation, input) {
  const forbidden = new Set(HUB_AUTHORITY_FIELDS)
  const allowed = new Set(INPUT_FIELDS[operation] ?? [])
  for (const key of Object.keys(input)) {
    if (forbidden.has(key)) {
      return failure(operation, 'hub/authority-field-forbidden', `模型输入不接受权威字段：${key}`, {
        field: key,
        needsAdoption: false,
      })
    }
    if (!allowed.has(key)) {
      return failure(operation, 'hub/unknown-input-field', `不支持的输入字段：${key}`, { field: key })
    }
  }
  return null
}

/**
 * 创建中枢门面。
 * @param {{
 *   resolveService: () => (object | null | Promise<object | null>),
 *   resolveAgent: (sessionId: string) => any,
 *   requestPlanApproval?: ((request: object) => any) | null,
 *   requestAdoption?: ((request: object) => any) | null,
 * }} options
 * @returns {{ execute: (request: object) => Promise<object>, operations: readonly string[] }}
 */
export function createHubFacade({
  resolveService = null,
  resolveAgent = null,
  requestPlanApproval = null,
  requestAdoption = null,
  requestImplementationStart = null,
  requestResultAcceptance = null,
  requestAnalysisRevision = null,
  // 同步服务身份探测（index 提供：读 activeService 身份）。只能同步返回，不能 await，
  // 用于 binding mutate 内的 beforeCommit guard；测试注入/legacy 可省略。
  isCurrentService = null,
  // 插件生命周期 signal：与 requestAdoption 共用，保证 callback 返回后 CAS 仍受保护。
  lifetimeSignal = null,
} = {}) {
  async function resolveLiveAgent(agent, sessionId) {
    if (typeof resolveAgent !== 'function') return 'hub/not-ready'
    let resolved
    try {
      resolved = await resolveAgent(sessionId)
    } catch {
      return 'hub/session-not-live'
    }
    if (resolved && typeof resolved === 'object' && 'error' in resolved) return 'hub/session-not-live'
    const live = resolved?.agent ?? resolved?.value ?? resolved
    if (!live || typeof live !== 'object') return 'hub/session-not-live'
    return live === agent ? null : 'hub/session-mismatch'
  }

  async function resolveReadyService() {
    if (typeof resolveService !== 'function') return null
    let service
    try {
      service = await resolveService()
    } catch {
      return null
    }
    const usable =
      service &&
      typeof service === 'object' &&
      service.store &&
      typeof service.store.read === 'function' &&
      typeof service.store.mutate === 'function' &&
      typeof service.getTask === 'function' &&
      typeof service.listTasks === 'function' &&
      typeof service.recoveryPackage === 'function'
    return usable ? service : null
  }

  /**
   * 修改类操作的前置：任务存在、且绑定到当前中枢会话。
   * @returns `{ failure }`（拒绝）或 `{ view, binding }`，其中 `binding` 是**冻结的绑定快照**，
   *   供异步操作（submit / adopt 确认）之后做 CAS 比较，避免等待期间被其他会话接管后覆盖。
   */
  async function requireBound(operation, service, taskId, sessionId) {
    if (taskId === null) {
      return { failure: failure(operation, 'hub/task-required', '该操作需要 taskId', { field: 'taskId' }) }
    }
    const view = await service.getTask(taskId)
    if (!view) return { failure: failure(operation, 'hub/task-not-found', `未知任务：${taskId}`, { taskId }) }
    const table = await readBindings(service)
    const status = bindingStatus(table, taskId, sessionId)
    if (status === 'bound') return { view, binding: table[taskId] }
    if (status === 'unbound') {
      return {
        failure: failure(operation, 'hub/task-unbound', '任务尚未绑定到当前中枢会话；修改前需用户确认接管（adopt_hub）', {
          taskId,
          needsAdoption: true,
          binding: { bound: false, taskId },
        }),
      }
    }
    return {
      failure: failure(operation, 'hub/task-other-session', '任务属于另一个中枢会话；修改前需用户确认接管（adopt_hub）', {
        taskId,
        needsAdoption: true,
        binding: { bound: false, taskId },
      }),
    }
  }

  async function handleSubmit(ctx) {
    const { operation, input, service, sessionId } = ctx
    const targetTaskId = requireTaskId(input)
    // 既有任务：冻结提交前的绑定快照。异步 submit 之后只做 CAS 比较，绝不重新抢回绑定。
    let frozenBinding
    let frozenTaskId = null
    if (targetTaskId !== null) {
      const guard = await requireBound(operation, service, targetTaskId, sessionId)
      if (guard.failure) return guard.failure
      frozenBinding = guard.binding
      frozenTaskId = targetTaskId
    }
    const submitted = await service.submit(
      {
        description: input.description,
        title: input.title,
        workspace: input.workspace,
        workspaces: input.workspaces,
        topic: input.topic,
        ...(targetTaskId === null ? {} : { taskId: targetTaskId }),
      },
      // 既有任务：把冻结快照交给 service，在 #clarify/#dispatch 的首写事务内原子校验；
      // 新任务创建前无绑定，不带 guard（legacy 行为不变）。
      frozenTaskId === null ? undefined : { expectedHubBinding: frozenBinding },
    )
    const taskId = nonEmptyString(submitted?.task?.id) ? submitted.task.id : null
    const outcome = submitted?.outcome ?? null
    const taskView = boundedJson(submitted?.task ?? null)
    if (taskId === null) {
      return success(operation, {
        outcome,
        taskId: null,
        task: taskView,
        binding: { bound: false, taskId: null },
        needsAdoption: false,
      })
    }

    if (frozenTaskId !== null) {
      // 既有任务在等待异步 submit 期间，绑定可能被其他会话接管、甚至被同会话改写；
      // 精确比较冻结快照，变化即失败（宁可失败也不覆盖并发写入）。
      const table = await readBindings(service)
      if (!sameBinding(table[taskId], frozenBinding)) {
        return failure(operation, HUB_BINDING_CHANGED, '提交期间任务绑定已被变更；命令已受理（真实结果见 outcome/task），不重新抢回绑定，需要用户确认接管', {
          taskId,
          outcome,
          accepted: true,
          dispatched: outcome === 'dispatched',
          needsAdoption: true,
          binding: { bound: false, taskId },
          task: taskView,
        })
      }
      return success(operation, {
        outcome,
        taskId,
        task: taskView,
        binding: { bound: true, taskId },
        needsAdoption: false,
      })
    }

    // 新任务：只有“仍未被任何会话绑定”时才写入；CAS 失败不抢占。
    const bound = await bindTask(service, {
      taskId,
      sessionId,
      expected: undefined,
      at: new Date().toISOString(),
    })
    if (!bound.ok) {
      const code = bound.reason === 'cas-mismatch' ? 'hub/binding-changed' : 'hub/binding-failed'
      const message = bound.reason === 'cas-mismatch'
        ? '任务创建后被另一个中枢会话抢先绑定；不覆盖对方绑定，需要用户确认接管'
        : '任务已创建/派发，但未能绑定到当前中枢会话；需要用户确认接管（adopt_hub），不要重复提交'
      // hub-service 先创建/派发、门面后绑定：绑定失败时任务已经在跑，必须明确
      // 返回“未绑定/需接管”，不能宣称整体成功。
      return failure(operation, code, message, {
        taskId,
        outcome,
        accepted: true,
        dispatched: outcome === 'dispatched',
        needsAdoption: true,
        binding: { bound: false, taskId },
        task: taskView,
      })
    }
    return success(operation, {
      outcome,
      taskId,
      task: taskView,
      binding: { bound: true, taskId },
      needsAdoption: false,
    })
  }

  async function handleListTasks(ctx) {
    const { operation, service, sessionId } = ctx
    const [tasks, table] = await Promise.all([service.listTasks(), readBindings(service)])
    const rows = Array.isArray(tasks) ? tasks : []
    const page = rows.slice(0, LIMITS.tasks).map((task) => ({
      ...task,
      hubBinding: bindingLabel(table, task?.id, sessionId),
    }))
    return success(operation, {
      hubSessionId: sessionId,
      tasks: boundedJson(page),
      total: rows.length,
      truncated: rows.length > LIMITS.tasks,
    })
  }

  async function handleGetTask(ctx) {
    const { operation, input, service, sessionId } = ctx
    const taskId = requireTaskId(input)
    if (taskId === null) return failure(operation, 'hub/task-required', '该操作需要 taskId', { field: 'taskId' })
    const view = await service.getTask(taskId)
    if (!view) return failure(operation, 'hub/task-not-found', `未知任务：${taskId}`, { taskId })
    const table = await readBindings(service)
    const label = bindingLabel(table, taskId, sessionId)
    const result = success(operation, {
      task: boundedJson(view),
      hubBinding: label,
      needsAdoption: label !== 'bound',
    })
    // 截断封套证据必须来自 boundedJson 之前的原始视图（预算耗尽时 task 可能已丢键）。
    // 非枚举 symbol 不参与 JSON 序列化：完整结果（<=12k）字节不变。
    Object.defineProperty(result, HUB_TASK_EVIDENCE, {
      value: projectTaskEvidence(view),
      enumerable: false,
      configurable: false,
    })
    // 票 28：只对**绑定到当前中枢会话**的读请求登记本次实施交付证据（模块私有 WeakMap，
    // 不写 result 的可枚举字段）。他人/未绑定会话不新增任何交付证据；工具层渲染前另核对绑定，
    // 防止 result 被复制/篡改后仍渲染新证据。
    if (label === 'bound') attachDeliveryEvidence(result, view)
    return result
  }

  async function handleFollowup(ctx) {
    const { operation, input, service, sessionId, callId } = ctx
    const taskId = requireTaskId(input)
    const guard = await requireBound(operation, service, taskId, sessionId)
    if (guard.failure) return guard.failure
    const frozen = guard.binding
    const messageId = nonEmptyString(callId) ? `hub-${callId.trim()}` : undefined
    // 冻结快照作为 service 首写事务内的原子 guard（命令接纳线性化点）。
    const result = await service.addFollowup(
      taskId,
      {
        ...(messageId === undefined ? {} : { messageId }),
        content: input.content,
        kind: input.kind,
        questionId: input.questionId,
      },
      { expectedHubBinding: frozen },
    )
    const table = await readBindings(service)
    if (!sameBinding(table[taskId], frozen)) {
      // 命令已被接纳（消息已持久化/可能已投递）；接管不撤销已接纳命令，但门面不得宣称成功，
      // 也不得暗示零副作用。
      return failure(
        operation,
        HUB_BINDING_CHANGED,
        '补充命令已按执行前的绑定被接纳并产生副作用（消息已落盘，投递结果见 outcome）；任务绑定随后变更，需当前中枢会话接管确认（不会自动回滚或重试）',
        {
          taskId,
          needsAdoption: true,
          accepted: true,
          dispatched: true,
          binding: { bound: false, taskId },
          outcome: result?.outcome ?? null,
          // 业务消息对象放独立字段：failure 的顶层 message 保留上面的中文解释（extra 会覆盖）。
          followupMessage: boundedJson(result?.message ?? null),
          task: boundedJson(result?.task ?? null),
          result: boundedJson(result ?? null),
        },
      )
    }
    return success(operation, {
      outcome: result?.outcome ?? null,
      message: boundedJson(result?.message ?? null),
      task: boundedJson(result?.task ?? null),
      binding: { bound: true, taskId },
    })
  }

  async function handleStop(ctx) {
    const { operation, input, service, sessionId } = ctx
    const taskId = requireTaskId(input)
    const guard = await requireBound(operation, service, taskId, sessionId)
    if (guard.failure) return guard.failure
    const frozen = guard.binding
    const result = await service.stopTask(
      taskId,
      {
        reason: input.reason,
        waitTimeoutMs: input.waitTimeoutMs,
      },
      { expectedHubBinding: frozen },
    )
    const table = await readBindings(service)
    if (!sameBinding(table[taskId], frozen)) {
      return failure(
        operation,
        HUB_BINDING_CHANGED,
        '停止命令已按执行前的绑定被受理；任务绑定随后变更，需当前中枢会话接管确认（真实结果以返回的 outcome 为准，不会自动回滚）',
        {
          taskId,
          needsAdoption: true,
          accepted: true,
          dispatched: true,
          binding: { bound: false, taskId },
          outcome: result?.outcome ?? null,
          stop: boundedJson(result?.stop ?? null),
          task: boundedJson(result?.task ?? null),
          result: boundedJson(result ?? null),
        },
      )
    }
    return success(operation, {
      outcome: result?.outcome ?? null,
      stop: boundedJson(result?.stop ?? null),
      task: boundedJson(result?.task ?? null),
      binding: { bound: true, taskId },
    })
  }

  async function handleVerifyStop(ctx) {
    const { operation, input, service, sessionId } = ctx
    const taskId = requireTaskId(input)
    const guard = await requireBound(operation, service, taskId, sessionId)
    if (guard.failure) return guard.failure
    const frozen = guard.binding
    const result = await service.verifyStop(
      taskId,
      { waitTimeoutMs: input.waitTimeoutMs },
      { expectedHubBinding: frozen },
    )
    const table = await readBindings(service)
    if (!sameBinding(table[taskId], frozen)) {
      return failure(
        operation,
        HUB_BINDING_CHANGED,
        '停止核实命令已按执行前的绑定被受理；任务绑定随后变更，需当前中枢会话接管确认（真实结果以返回的 outcome 为准；already-stopped 早返时不会重新核实，也不会自动回滚）',
        {
          taskId,
          needsAdoption: true,
          accepted: true,
          dispatched: true,
          binding: { bound: false, taskId },
          outcome: result?.outcome ?? null,
          stop: boundedJson(result?.stop ?? null),
          task: boundedJson(result?.task ?? null),
          result: boundedJson(result ?? null),
        },
      )
    }
    return success(operation, {
      outcome: result?.outcome ?? null,
      stop: boundedJson(result?.stop ?? null),
      task: boundedJson(result?.task ?? null),
      binding: { bound: true, taskId },
    })
  }

  async function handleRecovery(ctx) {
    const { operation, service, sessionId } = ctx
    const [pkg, table] = await Promise.all([service.recoveryPackage(), readBindings(service)])
    const boundTaskIds = Object.entries(table ?? {})
      .filter(([taskId]) => bindingSessionId(table, taskId) === sessionId)
      .map(([taskId]) => taskId)
      .slice(0, LIMITS.tasks)
    return success(operation, {
      hub: { hubSessionId: sessionId, boundTaskIds },
      recovery: boundedJson(pkg),
    })
  }

  async function handleAdoptHub(ctx) {
    const { operation, input, agent, service, sessionId, signal, callId } = ctx
    const taskId = requireTaskId(input)
    if (taskId === null) return failure(operation, 'hub/task-required', '该操作需要 taskId', { field: 'taskId' })
    const view = await service.getTask(taskId)
    if (!view) return failure(operation, 'hub/task-not-found', `未知任务：${taskId}`, { taskId })
    const table = await readBindings(service)
    const status = bindingStatus(table, taskId, sessionId)
    if (status === 'bound') {
      return success(operation, {
        taskId,
        adopted: false,
        alreadyBound: true,
        binding: { bound: true, taskId },
        task: boundedJson(view),
      })
    }
    // 冻结“用户确认前”的绑定快照与可信上下文：等待确认期间任何并发接管/记录变化都会让 CAS 失败。
    const frozenBinding = table[taskId]
    const from = status === 'other' ? 'other-session' : 'unbound'
    const fromSessionId = from === 'other-session' ? bindingSessionId(table, taskId) : null
    if (typeof requestAdoption !== 'function') {
      return failure(
        operation,
        'hub/human-confirmation-unavailable',
        '接管任务需要用户确认端口；工具不能自行接管。请让用户在界面确认后再试',
        { taskId, needsAdoption: true, binding: { bound: false, taskId } },
      )
    }
    // 确认卡与最终 CAS 共用同一个含插件生命周期的 signal：callback 返回后不会失去生命周期保护。
    const guardSignal = combineSignals(signal, lifetimeSignal)
    let decision
    try {
      decision = await requestAdoption({
        operation,
        taskId,
        agent,
        sessionId,
        signal: guardSignal,
        callId,
        from,
        fromSessionId,
        toSessionId: sessionId,
        // 可信内部上下文：卡片据此展示精确原/目标会话并复验 service identity、原绑定快照。
        service,
        frozenBinding,
        taskSummary: { id: taskId, title: view?.title ?? null, status: view?.status ?? null },
      })
    } catch (error) {
      return failure(operation, 'hub/human-confirmation-failed', `用户确认端口失败：${String(error?.message ?? error)}`, {
        taskId,
        needsAdoption: true,
        binding: { bound: false, taskId },
      })
    }
    const confirmed = decision === true
      || decision?.confirmed === true
      || decision?.approved === true
      || decision?.ok === true
    if (!confirmed) {
      const decisionCode = typeof decision?.code === 'string' ? decision.code : 'not-confirmed'
      const mappedCode = {
        'service-reloaded': 'hub/service-reloaded',
        'stale-binding': HUB_BINDING_CHANGED,
        'agent-invalid': 'hub/session-not-live',
        'confirmation-unavailable': 'hub/human-confirmation-unavailable',
      }[decisionCode] ?? 'hub/adoption-not-confirmed'
      return failure(operation, mappedCode, decision?.message ?? '用户未确认接管任务；保持未绑定', {
        taskId,
        needsAdoption: true,
        binding: { bound: false, taskId },
      })
    }
    // 等待确认期间可能被取消、会话失效；这些情况都不写绑定。
    if (guardSignal?.aborted) {
      return failure(operation, 'hub/aborted', '等待用户确认期间调用已取消；未写入绑定', {
        taskId,
        needsAdoption: true,
        binding: { bound: false, taskId },
      })
    }
    const liveError = await resolveLiveAgent(agent, sessionId)
    if (liveError) {
      return failure(operation, liveError, '等待用户确认期间会话已失效；未写入绑定', {
        taskId,
        needsAdoption: true,
        binding: { bound: false, taskId },
      })
    }
    // 异步身份检查保留给无同步 isCurrentService 的注入/legacy 路径；生产由 CAS mutate 内的
    // 同步 guard 兜底（排队/执行时刻都校验，杜绝“检查后 reload 仍写旧 store”）。
    if (typeof resolveService === 'function') {
      let currentService
      try {
        currentService = await resolveService()
      } catch {
        currentService = null
      }
      if (currentService !== service) {
        return failure(operation, 'hub/service-reloaded', '等待确认期间中枢服务已重新加载；未写入绑定，请重新确认接管', {
          taskId,
          needsAdoption: true,
          binding: { bound: false, taskId },
        })
      }
    }
    // CAS：冻结快照 + 同步 beforeCommit guard（signal/lifetime + isCurrentService）在同一 mutate 内。
    const writtenAt = new Date().toISOString()
    const writtenBinding = { sessionId, boundAt: writtenAt }
    const bound = await bindTask(service, {
      taskId,
      sessionId,
      expected: frozenBinding,
      at: writtenAt,
      signal: guardSignal,
      isCurrentService,
    })
    if (!bound.ok) {
      if (bound.reason === 'cas-mismatch') {
        return failure(operation, 'hub/binding-changed', '等待确认期间任务绑定已被其他会话变更；未覆盖对方绑定，需要重新确认接管', {
          taskId,
          needsAdoption: true,
          binding: { bound: false, taskId },
        })
      }
      if (bound.reason === 'aborted') {
        return failure(operation, 'hub/aborted', '等待确认/写入排队期间调用已取消或插件已卸载；未写入绑定', {
          taskId,
          needsAdoption: true,
          binding: { bound: false, taskId },
        })
      }
      if (bound.reason === 'service-reloaded') {
        return failure(operation, 'hub/service-reloaded', '中枢服务已重新加载；未写入绑定，请重新确认接管', {
          taskId,
          needsAdoption: true,
          binding: { bound: false, taskId },
        })
      }
      return failure(operation, 'hub/binding-failed', '接管确认已获得，但绑定写入失败；请重试（不要重复派发）', {
        taskId,
        needsAdoption: true,
        binding: { bound: false, taskId },
      })
    }

    // 写后复验：写入已发生，之后任何不确定都**不得宣称成功**、也**不得说未绑定**。
    const liveAfterWrite = await resolveLiveAgent(agent, sessionId)
    let finalView = view
    let viewReadable = true
    try {
      finalView = (await service.getTask(taskId)) ?? view
    } catch {
      viewReadable = false
    }
    // 异步 resolver fallback（无同步 isCurrentService 时）只能做尽力校验，**不能宣称全程同步保障**。
    let asyncFallbackCurrent = true
    if (typeof isCurrentService !== 'function' && typeof resolveService === 'function') {
      try {
        asyncFallbackCurrent = (await resolveService()) === service
      } catch {
        asyncFallbackCurrent = false
      }
    }
    // 最终重新读取 binding，与本次实际写入快照精确比较；读取完成后只做同步检查，不再 await。
    let tableAfter = null
    let bindingReadable = true
    try {
      tableAfter = await readBindings(service)
    } catch {
      bindingReadable = false
    }
    const uncertain = (code, message) => failure(operation, code, message, {
      taskId,
      needsAdoption: true,
      // 写入确已发生；不能用 bound:false 表达“未绑定”。
      accepted: true,
      bindingCommitted: true,
      binding: { bound: null, taskId },
      settledBinding: writtenBinding,
      task: boundedJson(finalView),
    })
    // —— 以下全部为同步检查，中间不得再插入 await ——
    if (guardSignal?.aborted) {
      return uncertain('hub/aborted', '绑定已提交，但最终复验时调用已取消或插件已卸载；请刷新后核对任务归属（不会自动回滚）')
    }
    const syncServiceCurrent = typeof isCurrentService === 'function'
      ? isCurrentService(service)
      : asyncFallbackCurrent
    if (syncServiceCurrent === false) {
      return uncertain('hub/service-reloaded', '绑定已提交，但最终复验时中枢服务已变化；请刷新后核对任务归属并重新确认（不会自动回滚）')
    }
    if (!bindingReadable) {
      return uncertain('hub/binding-unverified', '绑定已提交，但最终复验时无法读取绑定表；请刷新后核对任务归属并重新确认（不会自动回滚）')
    }
    const finalBinding = tableAfter ? tableAfter[taskId] : undefined
    if (!sameBinding(finalBinding, writtenBinding)) {
      return failure(operation, HUB_BINDING_CHANGED, '接管写入后任务绑定已被其他会话变更；本次写入已发生但不再归属当前会话，需要接管确认（不会自动回滚）', {
        taskId,
        needsAdoption: true,
        accepted: true,
        bindingCommitted: true,
        binding: { bound: false, taskId },
        task: boundedJson(finalView),
      })
    }
    if (!viewReadable || liveAfterWrite) {
      return uncertain('hub/binding-unverified', '绑定已提交，但写入后任务视图/会话身份无法确认；请刷新后核对任务归属并重新确认（不会自动回滚）')
    }
    return success(operation, {
      taskId,
      adopted: true,
      replaced: status === 'other',
      // 返回本次**实际写入**的 binding（sessionId + boundAt），不另造新时间戳。
      binding: { bound: true, taskId, sessionId, boundAt: writtenAt },
      task: boundedJson(finalView),
    })
  }

  async function handleRequestPlanApproval(ctx) {
    const { operation, input, agent, sessionId, signal, callId, service } = ctx
    if (typeof requestPlanApproval !== 'function') {
      return failure(
        operation,
        'hub/approval-unavailable',
        '方案批准需要人类确认端口；未接入时不可用。批准不能由模型自行声称',
        { needsAdoption: false },
      )
    }
    const taskId = requireTaskId(input)
    if (taskId === null) {
      return failure(operation, 'hub/task-required', '请求方案批准需要 taskId', { field: 'taskId' })
    }
    // 方案批准同样属于“修改类”语义：只能针对绑定到当前中枢会话的任务；
    // 未绑定/其他会话在打开确认卡片前就拒绝（零 callback、零副作用）。
    const guard = await requireBound(operation, service, taskId, sessionId)
    if (guard.failure) return guard.failure
    const view = guard.view
    if (!view) return failure(operation, 'hub/task-not-found', `未知任务：${taskId}`, { taskId })
    const currentPlanVersion = nonEmptyString(view.plan?.version) ? view.plan.version.trim() : null
    if (currentPlanVersion === null) {
      return failure(operation, 'hub/approval-plan-unavailable', '任务还没有可批准的方案；批准必须基于真实方案', {
        taskId,
      })
    }
    // 请求体里的方案版本只能作“展示期望值”做一致性核对，绝不写入批准或转发给确认卡片。
    if (input.planVersion !== undefined) {
      const expected = nonEmptyString(input.planVersion) ? input.planVersion.trim() : ''
      if (expected !== currentPlanVersion) {
        return failure(operation, 'hub/approval-plan-mismatch', '请求的方案版本与任务当前方案不一致；批准必须基于当前方案', {
          taskId,
          planVersion: currentPlanVersion,
        })
      }
    }
    // 确认卡片只接收“有界展示上下文”：它是截断后的视图，不是批准真相。
    // 批准事实必须由确认模块直接读取原始 store，并经可信用户动作登记（lead 已确认）。
    const facts = {
      taskId,
      planVersion: currentPlanVersion,
      plan: boundedJson(view.plan ?? null),
      workspaces: boundedJson(view.workspaces ?? []),
      source: 'service',
      displayOnly: true,
    }
    let result
    try {
      result = await requestPlanApproval({ operation, agent, sessionId, signal, callId, facts })
    } catch (error) {
      return failure(operation, 'hub/approval-failed', `方案批准请求失败：${String(error?.message ?? error)}`)
    }
    const safe = jsonSafe(result ?? null)
    if (!safe.ok) {
      return failure(operation, 'hub/result-not-serializable', '方案批准端口返回了不可序列化的结果')
    }
    const value = safe.value
    // 委托端明确失败时保持失败语义：不得把 {ok:false} 包成外层 ok:true。
    if (value && typeof value === 'object' && !Array.isArray(value) && value.ok === false) {
      const code = nonEmptyString(value.code) ? value.code.trim() : 'hub/approval-rejected'
      const message = nonEmptyString(value.message) ? value.message : '方案批准请求被拒绝'
      return failure(operation, code, message, {
        taskId,
        planVersion: currentPlanVersion,
        approval: value,
      })
    }
    return success(operation, {
      taskId,
      planVersion: currentPlanVersion,
      approval: value,
    })
  }

  async function handleRequestImplementationStart(ctx) {
    const { operation, input, agent, sessionId, signal, callId } = ctx
    const taskId = requireTaskId(input)
    if (taskId === null) {
      return failure(operation, 'hub/task-required', '开始实施需要 taskId', { field: 'taskId' })
    }
    if (typeof requestImplementationStart !== 'function') {
      return failure(
        operation,
        'hub/implementation-confirmation-unavailable',
        '开始实施确认端口未就绪；不可用，不能由模型自行开始实施',
        { taskId, needsAdoption: false },
      )
    }
    let value
    try {
      value = await requestImplementationStart({
        operation,
        agent,
        sessionId,
        signal,
        callId,
        facts: { taskId },
      })
    } catch {
      // 端口抛错可能发生在 service 已调用之后：结果未知，不能声称“未产生副作用”。
      return failureStartUnknown(operation, taskId)
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return failureStartUnknown(operation, taskId)
    }
    const projected = projectStartResult(value)
    const code = safeStartCode(value.code)
    if (value.ok !== true) {
      return failure(operation, code, START_SAFE_MESSAGES[code], {
        taskId,
        ...projected,
      })
    }
    // 成功必须 accepted=true + started=true，且没有仍需人工核对/接管的标记。
    const verified = projected.accepted === true
      && projected.started === true
      && projected.needsVerification !== true
      && projected.uncertain !== true
      && projected.bindingUnverified !== true
      && projected.needsAdoption !== true
    if (!verified) {
      return failure(operation, 'implementation/start-outcome-unknown', START_SAFE_MESSAGES['implementation/start-outcome-unknown'], {
        taskId,
        ...projected,
        needsVerification: true,
        uncertain: true,
      })
    }
    return success(operation, {
      taskId,
      ...projected,
    })
  }

  async function handleRequestResultAcceptance(ctx) {
    const { operation, input, agent, sessionId, signal, callId, service } = ctx
    const taskId = requireTaskId(input)
    if (taskId === null) return failure(operation, 'hub/task-required', '结果验收需要 taskId', { field: 'taskId' })
    if (typeof requestResultAcceptance !== 'function') {
      return failure(operation, 'hub/acceptance-confirmation-unavailable', '结果验收确认端口未就绪；不可用，不能由模型自行验收', {
        taskId,
        needsAdoption: false,
      })
    }
    // 原中枢归属在打开卡片前先核对；确认模块还会再核对一次。
    const guard = await requireBound(operation, service, taskId, sessionId)
    if (guard.failure) return guard.failure

    let value
    try {
      value = await requestResultAcceptance({
        operation,
        agent,
        sessionId,
        signal,
        callId,
        facts: { taskId },
      })
    } catch {
      return failure(operation, 'acceptance/outcome-unknown', '验收确认结果未知；可能已消费能力，需要人工核实，不自动重试', {
        taskId,
        accepted: false,
        needsVerification: true,
        uncertain: true,
      })
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return failure(operation, 'acceptance/outcome-unknown', '验收确认端口返回不可识别结果；需要人工核实，不自动重试', {
        taskId,
        accepted: false,
        needsVerification: true,
        uncertain: true,
      })
    }
    const needsVerification = value.needsVerification === true
    const alreadyAccepted = value.alreadyAccepted === true
    if (value.ok !== true || value.accepted !== true || needsVerification) {
      const code = nonEmptyString(value.code) ? value.code.trim() : 'acceptance/outcome-unknown'
      return failure(operation, code, nonEmptyString(value.message) ? value.message : '验收未完成', {
        taskId,
        accepted: value.accepted === true,
        alreadyAccepted,
        needsVerification,
        uncertain: value.uncertain === true,
        ...(value.actionConsumed === true ? { actionConsumed: true } : {}),
        ...(nonEmptyString(value.acceptanceId) ? { acceptanceId: value.acceptanceId } : {}),
      })
    }
    return success(operation, {
      taskId,
      accepted: true,
      outcome: nonEmptyString(value.outcome) ? value.outcome : 'accepted',
      acceptanceId: nonEmptyString(value.acceptanceId) ? value.acceptanceId : null,
    })
  }

  async function handleRequestAnalysisRevision(ctx) {
    const { operation, input, agent, sessionId, signal, callId, service } = ctx
    const taskId = requireTaskId(input)
    if (taskId === null) return failure(operation, 'hub/task-required', '只读修订需要 taskId', { field: 'taskId' })
    if (typeof requestAnalysisRevision !== 'function') {
      return failure(operation, 'hub/analysis-revision-unavailable', '只读修订确认端口未就绪；不可用，不能由模型自行发起修订', {
        taskId,
        needsAdoption: false,
      })
    }
    const guard = await requireBound(operation, service, taskId, sessionId)
    if (guard.failure) return guard.failure
    let value
    try {
      value = await requestAnalysisRevision({
        operation,
        agent,
        sessionId,
        signal,
        callId,
        facts: { taskId },
      })
    } catch {
      return failure(operation, 'analysis-revision/outcome-unknown', '修订确认结果未知；不自动重试，需要人工核实', {
        taskId,
        needsVerification: true,
        uncertain: true,
      })
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return failure(operation, 'analysis-revision/outcome-unknown', '修订确认端口返回不可识别结果；不自动重试', {
        taskId,
        needsVerification: true,
        uncertain: true,
      })
    }
    if (value.ok !== true || value.outcome !== 'revision_dispatched') {
      const code = nonEmptyString(value.code) ? value.code.trim() : 'analysis-revision/outcome-unknown'
      return failure(operation, code, nonEmptyString(value.message) ? value.message : '修订未派发', {
        taskId,
        needsVerification: value.needsVerification === true,
        uncertain: value.uncertain === true,
      })
    }
    if (
      !nonEmptyString(value.revisionId)
      || !nonEmptyString(value.attemptId)
      || !nonEmptyString(value.requestId)
    ) {
      return failure(operation, 'analysis-revision/outcome-unknown', '修订派发结果缺少关键事实；不能当作成功，需人工核实', {
        taskId,
        needsVerification: true,
        uncertain: true,
      })
    }
    return success(operation, {
      taskId,
      outcome: 'revision_dispatched',
      revisionId: value.revisionId,
      attemptId: value.attemptId,
      requestId: value.requestId,
      needsVerification: false,
    })
  }

  const HANDLERS = {
    submit_analysis: handleSubmit,
    list_tasks: handleListTasks,
    get_task: handleGetTask,
    followup: handleFollowup,
    stop: handleStop,
    verify_stop: handleVerifyStop,
    recovery: handleRecovery,
    adopt_hub: handleAdoptHub,
    request_plan_approval: handleRequestPlanApproval,
    request_implementation_start: handleRequestImplementationStart,
    request_result_acceptance: handleRequestResultAcceptance,
    request_analysis_revision: handleRequestAnalysisRevision,
  }

  /**
   * 执行一次门面操作。
   * @param {{ operation: string, input?: object, agent?: object, signal?: AbortSignal, callId?: string }} request
   * @returns {Promise<object>} 普通 JSON object；永不抛出。
   */
  async function execute(request = {}) {
    const operation = typeof request?.operation === 'string' ? request.operation : null
    if (!operation || !HUB_FACADE_OPERATIONS.includes(operation)) {
      return failure(operation ?? null, 'hub/unknown-operation', `不支持的操作：${String(operation)}`, {
        operations: [...HUB_FACADE_OPERATIONS],
      })
    }
    try {
      if (request?.signal?.aborted) return failure(operation, 'hub/aborted', '调用已取消')
      const agent = request?.agent
      const sessionId = sessionIdOf(agent)
      if (sessionId === null) {
        return failure(operation, 'hub/agent-required', '缺少真实工具运行上下文中的 agent/session')
      }
      if (isSubagent(agent)) {
        return failure(operation, 'hub/subagent-forbidden', '子会话不能从中枢门面发起业务动作')
      }
      const liveError = await resolveLiveAgent(agent, sessionId)
      if (liveError) {
        return failure(operation, liveError, 'agent 不是当前存活的根会话实例；拒绝执行', {
          needsAdoption: false,
        })
      }
      const normalized = normalizeInput(request?.input)
      if (!normalized.ok) return failure(operation, normalized.code, normalized.message, { needsAdoption: false })
      const invalid = validateInput(operation, normalized.value)
      if (invalid) return invalid
      const service = await resolveReadyService()
      if (!service) {
        return failure(operation, 'hub/not-ready', '中枢服务未就绪；不冒充可用', { needsAdoption: false })
      }
      const handler = HANDLERS[operation]
      return await handler({
        operation,
        input: normalized.value,
        agent,
        sessionId,
        signal: request?.signal,
        callId: nonEmptyString(request?.callId) ? request.callId.trim() : null,
        service,
      })
    } catch (error) {
      return mapError(operation, error)
    }
  }

  return { execute, operations: HUB_FACADE_OPERATIONS }
}
