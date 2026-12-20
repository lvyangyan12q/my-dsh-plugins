/**
 * 中枢专用 preset 的薄工具适配层（task-4）。
 *
 * 本模块只做四件事：
 * 1. 在 preset 作用域注册**唯一**工具 `central_agent`（operation 枚举见 {@link HUB_OPERATIONS}）；
 * 2. 严格校验模型参数：拒绝权威字段（sessionId/actionId/by/messageId）与未知字段；
 * 3. 从**真实工具运行上下文**取 `agent` / `callId` / `signal`，不接受模型自报身份；
 * 4. 把请求原样转给 Host 门面 `centralAgent.execute({ operation, input, agent, signal, callId })`，
 *    把门面返回的 JSON 对象序列化后有界返回。
 *
 * 边界（不在本模块实现）：
 * - 不写 Host 业务、不落盘、不创建会话、不解析批准：全部由 Host 门面与协调层负责；
 * - 门面未就绪、运行上下文缺失、参数非法一律 fail closed（抛错，不调用门面、不猜结果）；
 * - 门面业务失败（ok:false）不抛错，原样作为工具文本返回给模型。
 *
 * 之所以不 import `@deepseek-ai/dsh-tools` 的 defineTool：本插件在 profile 里以 link 安装，
 * 运行时由宿主解析 DSH 自带包；工具定义直接构造为宿主 `ctx.tools.register()` 接受的
 * ToolDefinition 形态（name/description/parameters(JSON Schema)/output{schema,render}/
 * timeoutMs/isConcurrencySafe/execute），避免该模块在无 DSH node_modules 的测试环境不可解析。
 */
import {
  HUB_TASK_EVIDENCE,
  compactTaskEvidence,
  normalizeTaskEvidence,
  projectTaskEvidence,
} from './task-evidence.js'
import {
  MAX_DELIVERY_CHARS,
  MIN_DELIVERY_CHARS,
  compactDeliveryEvidence,
  readDeliveryEvidence,
} from './task-delivery-evidence.js'

/** 注册给模型的唯一工具名。 */
export const HUB_TOOL_NAME = 'central_agent'
/** Host 门面服务名（可用 config.facadeService 覆盖）。 */
export const FACADE_SERVICE_DEFAULT = 'centralAgent'
/** 工具超时：request_plan_approval 需要等待用户在对话中确认，给足 15 分钟。 */
export const HUB_TOOL_TIMEOUT_MS = 15 * 60 * 1000
/** 工具文本输出上限（字符），超出截断并标注。 */
export const MAX_RESULT_CHARS = 12_000
/** 注入上限的最小支持值（不支持不可能的小预算；低于此值 RangeError）。 */
const MIN_RESULT_CHARS = 700

/**
 * 允许的 operation 白名单。与 task-5 门面契约一致；
 * 未实现的 accept/integrate/resume 不在此列（工具层不虚构）。
 */
export const HUB_OPERATIONS = Object.freeze([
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

/** 模型不得提供的权威字段：身份与授权只能来自宿主运行上下文。 */
const AUTHORITY_FIELDS = Object.freeze(['sessionId', 'actionId', 'by', 'messageId'])

/** 每个可透传字段的类型规则。 */
const FIELD_RULES = Object.freeze({
  taskId: { type: 'string' },
  description: { type: 'string' },
  title: { type: 'string' },
  workspace: { type: 'string' },
  workspaces: { type: 'array-of-string' },
  topic: { type: 'string' },
  content: { type: 'string' },
  kind: { type: 'string' },
  questionId: { type: 'string' },
  reason: { type: 'string' },
  waitTimeoutMs: { type: 'positive-number' },
  planVersion: { type: 'string' },
})

/** 各 operation 允许透传的字段（顺序即构建 input 的顺序）。 */
const OPERATION_FIELDS = Object.freeze({
  submit_analysis: Object.freeze(['description', 'title', 'workspace', 'workspaces', 'topic', 'taskId']),
  list_tasks: Object.freeze([]),
  get_task: Object.freeze(['taskId']),
  followup: Object.freeze(['taskId', 'content', 'kind', 'questionId']),
  stop: Object.freeze(['taskId', 'reason', 'waitTimeoutMs']),
  verify_stop: Object.freeze(['taskId', 'waitTimeoutMs']),
  recovery: Object.freeze([]),
  adopt_hub: Object.freeze(['taskId']),
  // 批准卡片的事实只能来自服务端：工具层只传任务与“期望版本”（仅做一致性核对），
  // 范围摘要/工作区/模型文案一律不得进入批准。
  request_plan_approval: Object.freeze(['taskId', 'planVersion']),
  // 开始实施：只允许 taskId；能力/授权/期望绑定/guard 一律来自宿主与确认模块。
  request_implementation_start: Object.freeze(['taskId']),
  // 结果验收：只允许 taskId；binding/hubBinding/能力全部由服务端确认模块派生。
  request_result_acceptance: Object.freeze(['taskId']),
  // 只读修订：只允许 taskId；来源/阻断/版本/能力均由服务端预检与确认模块派生。
  request_analysis_revision: Object.freeze(['taskId']),
})

/** 各 operation 必填字段（由本层给出明确错误，不依赖 JSON Schema 的条件表达）。 */
const OPERATION_REQUIRED = Object.freeze({
  submit_analysis: Object.freeze(['description']),
  list_tasks: Object.freeze([]),
  get_task: Object.freeze(['taskId']),
  followup: Object.freeze(['taskId', 'content']),
  stop: Object.freeze(['taskId']),
  verify_stop: Object.freeze(['taskId']),
  recovery: Object.freeze([]),
  adopt_hub: Object.freeze(['taskId']),
  request_plan_approval: Object.freeze(['taskId']),
  request_implementation_start: Object.freeze(['taskId']),
  request_result_acceptance: Object.freeze(['taskId']),
  request_analysis_revision: Object.freeze(['taskId']),
})

const OPERATION_HINT = [
  'submit_analysis：提交只读分析需求（description 必填；workspace/workspaces 指定工作区；taskId 仅用于已绑定任务的补充澄清）。若返回 dispatched:true 但 ok:false（如 hub/binding-changed）：业务已派发但绑定没建立/被并发接管，禁止重试 submit；应用户接管要求调用 adopt_hub 展示独立确认卡',
  'list_tasks：列出任务摘要（含 hubBinding 归属）',
  'get_task：查看单个任务（taskId 必填；可发现未绑定/他人绑定任务，但不会改动绑定）',
  'followup：向原任务补充要求/回答提问（taskId、content 必填；messageId 由宿主派生，不要传）；不保证与并发接管原子隔离，绑定失败如实转述',
  'stop：请求停止任务（taskId 必填；不接受 by）；不按任务串行化，可用于打断等待中的确认',
  'verify_stop：再次核实停止结果（taskId 必填）',
  'recovery：换会话恢复包（活跃任务索引、待决策项、批准引用）',
  'adopt_hub：把任务绑定到当前中枢会话（taskId 必填；应用户要求接管时调用，调用即展示独立的用户确认卡，只有卡片明确确认才写绑定；接管确认只变更归属，不批准方案、不派发执行；未确认不写绑定，写后异常保留已提交事实，按返回结果核对归属，不自动回滚；并发接管返回 hub/binding-changed，绝不覆盖他人绑定）。确认端口未就绪/依赖缺失时 fail closed 返回不可用（如 hub/not-ready、hub/human-confirmation-unavailable），如实告知用户，不反复重试或绕过',
  'request_plan_approval：请用户在对话中确认方案批准（taskId 必填，planVersion 可选且仅作一致性核对）。任务必须已绑定当前中枢会话：未绑定/他人会话返回 hub/task-unbound / hub/task-other-session 且不会打开卡片；拒绝或失败返回 ok:false；不要替用户确认，不要提供范围/文案',
  'request_implementation_start：请用户通过独立确认卡确认开始实施（taskId 必填，只接受 taskId）。卡片与绑定/基线事实由服务端确认模块读取，模型不得提供能力/授权/期望绑定。accepted/started/needsAdoption/needsVerification 以返回值为准；不代表验收/集成；拒绝或未确认返回 ok:false，不自动重试，不要替用户确认开始',
  'request_result_acceptance：请用户通过独立确认卡验收已通过独立审查的实施结果（taskId 必填，只接受 taskId）。卡片由服务端只读派生工作区/实施/审查轮次/未验证项，并明确“仅验收、不合并、不集成、不推送、不部署”；模型不得提供 binding、hubBinding、actionId 或能力。accepted/outcome/needsVerification 以返回值为准；服务结果未知不得当成功，不自动重试，不要替用户确认验收',
  'request_analysis_revision：请用户通过独立确认卡发起同任务只读方案修订（taskId 必填，只接受 taskId）。卡片展示服务端同一预检快照中的报告、原审查阻断事项和方案版本；模型不得提供 binding/hubBinding/actionId/版本/阻断内容。确认后一次 capability 消费；取消、归属变化、来源过时零派发；needsVerification 未知时如实告知，不自动重试；不代表批准/实施',
]

/**
 * 构造模型可读的工具描述。
 * @returns {string}
 */
function buildDescription() {
  return [
    '中枢任务协调入口。通过 operation 操作中枢任务；工作区由用户指定，执行由独立会话承担。',
    '调用约定：',
    '- 不要在参数里传 sessionId/actionId/by/messageId：身份与授权只来自本次工具运行上下文。',
    '- 返回 JSON 对象；ok:false 时把 code/message 如实告诉用户，不要编造成功。',
    '- 若返回 needsAdoption:true（如 hub/task-unbound、hub/task-other-session、hub/binding-changed）：',
    '  向用户说明任务尚未绑定到当前中枢会话或绑定已被并发接管，并说明接管需要独立的用户确认：',
    '  应用户要求接管时调用 adopt_hub，由该调用展示确认卡；只有卡片明确确认才写绑定。',
    '  不要自行 adopt、不要覆盖他人绑定、不要重试 submit_analysis（可能二次派发）。',
    '  接管确认只变更归属，不批准方案、不派发执行；未确认不写绑定，写后异常保留已提交事实，',
    '  按返回结果核对归属，不自动回滚。',
    '  确认端口未就绪/依赖缺失时 fail closed 返回不可用（如 hub/not-ready、hub/human-confirmation-unavailable）：如实告知用户，不反复重试或绕过。',
    '- request_plan_approval 会等待用户在对话中确认；批准事实由服务端确认模块登记，本阶段批准**仅登记范围批准，不会自动开始实施**；不得替用户批准或声称已批准。',
    '- request_implementation_start 会打开独立的开始实施确认卡；只有用户在卡中明确确认才可能开始。不得替用户确认开始；用户只批准方案时不得自动确认开始。accepted/started 以返回值为准；不代表验收或集成；拒绝/取消不产生实施事实，不自动重试。',
    '- request_result_acceptance 会打开独立的结果验收确认卡；只有用户在卡中明确确认才记录验收。卡片只展示服务端派生的结果身份与“仅验收、不合并/不集成/不推送/不部署”；不得替用户确认验收，不得提供 binding/hubBinding/actionId。服务结果未知（needsVerification）时如实告知、不自动重试。',
    '- request_analysis_revision 会打开独立的只读修订确认卡；卡片来自同一预检快照（报告、原阻断事项、方案版本），只有用户在卡中明确确认才可能派发。不得提供来源/binding/hubBinding/actionId/版本/阻断内容；取消/归属变化/来源过时零派发；needsVerification 时如实告知、不自动重试；不代表批准或实施。',
    '- 门面不会为 mutating 操作按任务串行化（停止需要能打断等待中的确认）；不要把任意操作描述为“原子授权”或“已确保执行”。',
    '可用 operation：',
    ...OPERATION_HINT.map((line) => `- ${line}`),
  ].join('\n')
}

/**
 * 构造 tools 服务接受的 ToolDefinition（不依赖 defineTool）。
 * @param {any} ctx Cordis 上下文（preset 作用域）
 * @param {object} [config]
 * @returns {object}
 */
export function createCentralAgentTool(ctx, config = {}) {
  return {
    name: HUB_TOOL_NAME,
    description: buildDescription(),
    parameters: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: [...HUB_OPERATIONS],
          description: '要执行的中枢操作。',
        },
        taskId: { type: 'string', description: '任务 ID（按 operation 说明使用）。' },
        description: { type: 'string', description: 'submit_analysis：分析需求。' },
        title: { type: 'string', description: '可选任务标题。' },
        workspace: { type: 'string', description: 'submit_analysis：工作区绝对路径。' },
        workspaces: {
          type: 'array',
          items: { type: 'string' },
          description: 'submit_analysis：跨工作区时的工作区绝对路径列表。',
        },
        topic: { type: 'string', description: '可选知识主题。' },
        content: { type: 'string', description: 'followup：补充要求/回答内容。' },
        kind: { type: 'string', description: 'followup：补充消息类型（由宿主校验）。' },
        questionId: { type: 'string', description: 'followup：回答执行会话提问时的提问 ID。' },
        reason: { type: 'string', description: 'stop：停止原因（可选）。' },
        waitTimeoutMs: { type: 'number', description: 'stop/verify_stop：等待宿主核实的时间上限（毫秒，可选）。' },
        planVersion: { type: 'string', description: 'request_plan_approval：期望确认的方案版本（仅作一致性核对，卡片事实以服务端为准）。' },
      },
      required: ['operation'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    timeoutMs: HUB_TOOL_TIMEOUT_MS,
    // 中枢操作涉及任务状态与用户确认，不与其他工具调用并行。
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const parsed = parseToolArgs(args)
      return await executeThroughFacade(ctx, config, parsed, exec)
    },
  }
}

/**
 * 解析并校验模型参数；任何非法输入都在调用门面之前失败。
 * @param {unknown} args
 * @returns {{ operation: string, input: Record<string, unknown> }}
 */
export function parseToolArgs(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('central_agent 参数错误：参数必须是 JSON 对象')
  }
  const record = /** @type {Record<string, unknown>} */ (args)
  for (const field of AUTHORITY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(record, field)) {
      throw new Error(
        `central_agent 参数错误：不接受字段 ${field}（身份/授权只能来自宿主工具运行上下文）`,
      )
    }
  }
  const operation = record.operation
  if (typeof operation !== 'string' || !HUB_OPERATIONS.includes(operation)) {
    throw new Error(
      `central_agent 参数错误：operation 必须是 ${HUB_OPERATIONS.join('/')} 之一`,
    )
  }
  const allowed = OPERATION_FIELDS[operation]
  for (const key of Object.keys(record)) {
    if (key === 'operation') continue
    if (!Object.prototype.hasOwnProperty.call(FIELD_RULES, key)) {
      throw new Error(`central_agent 参数错误：未知字段 ${key}`)
    }
    if (!allowed.includes(key)) {
      throw new Error(`central_agent 参数错误：字段 ${key} 不属于 operation ${operation}`)
    }
  }
  const input = {}
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue
    const value = record[key]
    if (value === undefined || value === null) continue
    assertFieldType(key, value)
    input[key] = value
  }
  for (const key of OPERATION_REQUIRED[operation]) {
    if (input[key] === undefined) {
      throw new Error(`central_agent 参数错误：operation ${operation} 缺少必填字段 ${key}`)
    }
  }
  return { operation, input }
}

/**
 * 校验单个字段类型。
 * @param {string} key
 * @param {unknown} value
 */
function assertFieldType(key, value) {
  const rule = FIELD_RULES[key]
  switch (rule.type) {
    case 'string':
      if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`central_agent 参数错误：字段 ${key} 必须是非空字符串`)
      }
      return
    case 'array-of-string':
      if (!Array.isArray(value) || value.length === 0) {
        throw new Error(`central_agent 参数错误：字段 ${key} 必须是非空字符串数组`)
      }
      for (const item of value) {
        if (typeof item !== 'string' || item.trim() === '') {
          throw new Error(`central_agent 参数错误：字段 ${key} 的每一项必须是非空字符串`)
        }
      }
      return
    case 'positive-number':
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new Error(`central_agent 参数错误：字段 ${key} 必须是正数`)
      }
      return
    /* c8 ignore next 2 -- FIELD_RULES 是封闭表，未知类型属于实现缺陷 */
    default:
      throw new Error(`central_agent 参数错误：字段 ${key} 类型规则未知`)
  }
}

/**
 * 解析 Host 门面：优先显式注入（测试/替代实现），否则按服务名从上下文动态读取。
 * 每次 execute 都重新解析，因此门面晚于 preset 激活就绪也能工作；未就绪返回 null。
 * @param {any} ctx
 * @param {object} [config]
 * @returns {{ execute: Function } | null}
 */
export function resolveFacade(ctx, config = {}) {
  const injected = config?.facade
  if (injected && typeof injected.execute === 'function') return injected
  const serviceName = typeof config?.facadeService === 'string' && config.facadeService.trim() !== ''
    ? config.facadeService.trim()
    : FACADE_SERVICE_DEFAULT
  let candidate
  try {
    candidate = typeof ctx?.get === 'function' ? ctx.get(serviceName) : undefined
  } catch {
    candidate = undefined
  }
  if (candidate === undefined || candidate === null) {
    // Cordis 4 的 ctx.get 已覆盖服务读取。直接属性访问在未 inject 的作用域可能抛
    // `cannot get property ... without inject`，因此兜底也必须 fail closed（返回 null），
    // 不能让“门面未就绪”变成异常。
    try {
      candidate = ctx?.[serviceName]
    } catch {
      candidate = undefined
    }
  }
  return candidate && typeof candidate.execute === 'function' ? candidate : null
}

/**
 * 调用门面并返回有界文本。门面未就绪/上下文缺失/参数非法时抛错（fail closed）。
 * @param {any} ctx
 * @param {object} config
 * @param {{ operation: string, input: Record<string, unknown> }} parsed
 * @param {any} exec
 * @returns {Promise<string>}
 */
async function executeThroughFacade(ctx, config, parsed, exec) {
  if (exec === null || typeof exec !== 'object') {
    throw new Error('central_agent 缺少工具运行上下文（fail closed）')
  }
  if (!exec.agent || typeof exec.agent !== 'object') {
    throw new Error(
      'central_agent 缺少真实工具运行上下文 agent：不接受模型传入 sessionId/actionId/by（fail closed）',
    )
  }
  if (typeof exec.callId !== 'string' || exec.callId === '') {
    throw new Error('central_agent 缺少宿主 callId（fail closed）')
  }
  if (!exec.signal || typeof exec.signal.aborted !== 'boolean') {
    throw new Error('central_agent 缺少调用取消信号（fail closed）')
  }
  if (exec.signal.aborted) {
    throw new Error('central_agent 调用已取消，未执行任何操作')
  }
  const facade = resolveFacade(ctx, config)
  if (!facade) {
    // 门面对象不存在时没有 execute 可调：统一成结构化错误文本，不冒充可用、不调用业务。
    return renderResult(parsed.operation, {
      ok: false,
      operation: parsed.operation,
      code: 'hub/not-ready',
      message: '中枢服务未就绪；不冒充可用',
    })
  }
  let result
  try {
    result = await facade.execute({
      operation: parsed.operation,
      input: parsed.input,
      agent: exec.agent,
      signal: exec.signal,
      callId: exec.callId,
    })
  } catch (error) {
    // 门面契约要求永远 resolve 普通对象；抛错视为门面故障，fail closed。
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`中枢门面调用失败：${message}`)
  }
  return renderResult(parsed.operation, result)
}

/**
 * 把门面返回值序列化成**合法 JSON** 文本；超限时返回可 JSON.parse 的截断封套，
 * 保留 ok:false/code/needsAdoption/taskId 等关键字段，绝不输出半截 JSON。
 * @param {string} operation
 * @param {unknown} result
 * @returns {string}
 */
export function renderResult(operation, result) {
  if (result === undefined) return 'null'
  let text
  if (typeof result === 'string') {
    text = JSON.stringify(result)
  } else {
    try {
      text = JSON.stringify(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`中枢门面返回了不可序列化结果：${message}`)
    }
  }
  if (text === undefined) return 'null'
  if (text.length <= MAX_RESULT_CHARS) return text
  return JSON.stringify(buildTruncationEnvelope(operation, result, text.length))
}

/**
 * 截断封套保留字段的 **schema**：只按声明类型保留，不猜测、不伪造。
 * - boolean 字段：非 boolean 一律省略并记入 omittedInvalidFields；
 * - string 字段：非 string/null 省略；
 * - binding/settledBinding：null 或对象；对象只保留白名单短字段（bound/taskId/sessionId/boundAt/kind）。
 */
const BOOLEAN_ENVELOPE_KEYS = Object.freeze([
  'dispatched',
  'needsAdoption',
  'accepted',
  'bindingCommitted',
  'started',
  'adopted',
  'alreadyBound',
  'alreadyAccepted',
  'bindingUnverified',
  'needsVerification',
  'uncertain',
])
const STRING_ENVELOPE_KEYS = Object.freeze(['taskId', 'planVersion', 'hubBinding', 'outcome', 'message', 'acceptanceId'])
const OBJECT_ENVELOPE_KEYS = Object.freeze(['binding', 'settledBinding'])
const BOUNDED_KEY_STRING_CHARS = 80
const SAFE_TEXT_CHARS = 160
const BOUNDED_BINDING_KEYS = Object.freeze(['bound', 'taskId', 'sessionId', 'boundAt', 'kind'])
const MAX_INVALID_FIELDS = 16
const MAX_OMITTED_KEYS = 6

/** 去掉控制字符（避免 JSON 转义膨胀），按字符上界截断，并用转义后长度循环收敛。 */
function safeText(value, limit = SAFE_TEXT_CHARS) {
  const cleaned = String(value).replace(/[\u0000-\u001f\u007f]/g, '·')
  let out = cleaned.length <= limit ? cleaned : `${cleaned.slice(0, limit)}…`
  while (out.length > 0 && JSON.stringify(out).length > limit + 24) {
    out = out.slice(0, Math.max(0, Math.floor(out.length * 0.8) - 1))
  }
  return out
}

/** 对象字段的低预算摘要（不内联正文、不保留任意 key 名）。 */
function summaryOf(value) {
  try {
    return { summary: safeText(JSON.stringify(value), 120) }
  } catch {
    return { summary: '[unserializable]' }
  }
}

/**
 * 按 schema 有界化一个保留字段。
 * @returns {{ ok: true, value: unknown } | { ok: false }}
 */
function boundedEnvelopeValue(key, value) {
  if (value === null) return { ok: true, value: null }
  if (BOOLEAN_ENVELOPE_KEYS.includes(key)) {
    return typeof value === 'boolean' ? { ok: true, value } : { ok: false }
  }
  if (STRING_ENVELOPE_KEYS.includes(key)) {
    return typeof value === 'string' ? { ok: true, value: safeText(value) } : { ok: false }
  }
  if (OBJECT_ENVELOPE_KEYS.includes(key)) {
    if (value === null) return { ok: true, value: null }
    if (typeof value !== 'object' || Array.isArray(value)) return { ok: false }
    const out = {}
    for (const sub of BOUNDED_BINDING_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(value, sub)) continue
      const item = value[sub]
      if (item === null) out[sub] = null
      else if (typeof item === 'boolean') out[sub] = item
      else if (typeof item === 'number') out[sub] = Number.isFinite(item) ? item : null
      else if (typeof item === 'string') out[sub] = safeText(item, BOUNDED_KEY_STRING_CHARS)
    }
    const omitted = Object.keys(value)
      .filter((sub) => !BOUNDED_BINDING_KEYS.includes(sub))
      .slice(0, MAX_OMITTED_KEYS)
      .map((sub) => safeText(sub, 24))
    if (omitted.length > 0) out.omittedKeys = omitted
    // 没有任何白名单字段时给低预算摘要，避免空对象掩盖“这里本来有内容”。
    if (Object.keys(out).filter((sub) => sub !== 'omittedKeys').length === 0) {
      out.summary = summaryOf(value).summary
    }
    return { ok: true, value: out }
  }
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return { ok: true, value: typeof value === 'string' ? safeText(value) : value }
  }
  return { ok: false }
}

/**
 * 解析任务状态证据：优先读取门面挂在结果对象上的**非枚举 symbol**（来自 boundedJson 之前的
 * 原始视图）；注入/自定义门面没有 symbol 时回退到已裁剪的 `result.task`。两条路径都再压到
 * 3000 字符预算内，且不改变任何可枚举字段。
 *
 * carried symbol 是**不可信输入**：必须经 `normalizeTaskEvidence` 白名单重建（schema+truncated
 * 校验、逐字段类型验证、未知键丢弃）；校验失败/不可 clone/取值抛错时回退 `result.task` 投影，
 * 任何异常都降级为“无 taskState”，绝不让 `renderResult` 抛错或带出未知正文。
 * 当前只对 `get_task` 生效（本任务明确不扩展 stop/verify_stop 等操作）。
 * @param {string} operation
 * @param {unknown} result
 * @returns {Record<string, unknown> | null}
 */
function resolveTaskEvidence(operation, result) {
  if (operation !== 'get_task') return null
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return null
  try {
    let carried
    try {
      if (Object.prototype.hasOwnProperty.call(result, HUB_TASK_EVIDENCE)) {
        carried = result[HUB_TASK_EVIDENCE]
      }
    } catch {
      carried = undefined
    }
    if (carried !== null && typeof carried === 'object' && !Array.isArray(carried)) {
      const normalized = normalizeTaskEvidence(carried)
      if (normalized !== null) return normalized
      // carried 不可信：不直接使用，回退到真实 task 投影（若有）。
    }
    const projected = projectTaskEvidence(result.task)
    return projected === null ? null : projected
  } catch {
    return null
  }
}

/**
 * 解析本次实施交付证据：只接受**真实门面 result 实例**在模块私有 WeakMap 中登记的投影
 * （浅拷贝/JSON 克隆/注入字段/伪造对象一律不命中），且渲染前再次核对：
 * - 仅 `get_task`；
 * - 结果本身是成功读（`ok:true`、`operation:'get_task'`）；
 * - 绑定仍是当前会话（`hubBinding==='bound'` 且 `needsAdoption===false`）。
 * 任一不满足即不输出新证据；也不从已裁剪的 `result.task` 反推交付事实。异常一律降级为无证据。
 * @param {string} operation
 * @param {unknown} result
 * @returns {Record<string, unknown> | null}
 */
function resolveDeliveryEvidence(operation, result) {
  if (operation !== 'get_task') return null
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return null
  try {
    if (result.ok !== true || result.operation !== 'get_task') return null
    if (result.hubBinding !== 'bound' || result.needsAdoption !== false) return null
    return readDeliveryEvidence(result)
  } catch {
    return null
  }
}

/**
 * 构造可 JSON.parse 的截断封套：ok:false + 固定 code + 按 schema 有界的保留字段 + preview。
 *
 * 长度保证（循环验证，不假设估算）：
 * 1) 全部保留字段按 schema 有界（控制字符清洗 + 转义后长度循环收敛）；
 * 2) 先缩 preview，再缩可选字符串；
 * 3) 仍超限 → 固定最小封套：只保留 code/truncated/合法 boolean/null + binding.bound。
 * 超限时额外保留 `taskState`（有界任务状态证据，非完整任务内容；<=3000 字符）。
 * 生产路径固定 12k；`options.maxResultChars` 仅供测试注入更小上限（>=700），以真实执行
 * 固定最小封套防御分支（该分支在 12k 生产上限下经实测不可达，测试不得再宣称“生产路径已覆盖”）。
 * @param {string} operation
 * @param {unknown} result
 * @param {number} originalLength
 * @param {{ maxResultChars?: number }} [options]
 * @returns {Record<string, unknown>}
 * @throws {RangeError} 注入上限非法或 < 700
 */
export function buildTruncationEnvelope(operation, result, originalLength, { maxResultChars = MAX_RESULT_CHARS } = {}) {
  if (!Number.isSafeInteger(maxResultChars) || maxResultChars < MIN_RESULT_CHARS) {
    throw new RangeError(`buildTruncationEnvelope maxResultChars 必须是 >= ${MIN_RESULT_CHARS} 的安全整数`)
  }
  const invalidFields = []
  const envelope = {
    ok: false,
    operation: safeText(operation, 80),
    code: 'hub/output-truncated',
    truncated: true,
    originalLength,
    note: '输出超过工具上限：preview 只是被截断的片段，不是完整结果；封套仅保留有界关键字段（布尔/null 原样，无效类型省略）。',
  }
  if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
    const booleanFacts = {}
    if (result.ok !== undefined) {
      if (typeof result.ok === 'boolean') envelope.originalOk = result.ok
      else invalidFields.push('ok')
    }
    if (result.code !== undefined) {
      if (typeof result.code === 'string') envelope.originalCode = safeText(result.code, 80)
      else invalidFields.push('code')
    }
    for (const key of [...BOOLEAN_ENVELOPE_KEYS, ...STRING_ENVELOPE_KEYS, ...OBJECT_ENVELOPE_KEYS]) {
      if (!Object.prototype.hasOwnProperty.call(result, key)) continue
      const bounded = boundedEnvelopeValue(key, result[key])
      if (!bounded.ok) {
        invalidFields.push(key)
        continue
      }
      envelope[key] = bounded.value
      if (BOOLEAN_ENVELOPE_KEYS.includes(key)) booleanFacts[key] = bounded.value
    }
    envelope.__booleanFacts = booleanFacts // 内部暂存；序列化前删除
  }
  const booleanFacts = envelope.__booleanFacts ?? {}
  delete envelope.__booleanFacts

  // 有界任务状态证据：只进入 get_task 截断封套；完整结果路径不序列化非枚举 symbol。
  const taskEvidence = resolveTaskEvidence(operation, result)
  if (taskEvidence !== null) {
    envelope.taskState = taskEvidence
    envelope.note += ' taskState 是超限时的有界任务状态证据（不是完整任务内容，缺项见 unavailable）。'
    if (envelope.taskId === undefined && typeof taskEvidence.id === 'string') {
      envelope.taskId = safeText(taskEvidence.id, BOUNDED_KEY_STRING_CHARS)
    }
  }

  // 票 28：本次实施交付证据（只对 get_task；来自 boundedJson 之前的原始视图 symbol）。
  // 无实施事实时投影为 null，封套不产生无关 delivery 字段。
  const deliveryEvidence = resolveDeliveryEvidence(operation, result)
  if (deliveryEvidence !== null) {
    envelope.delivery = deliveryEvidence
    envelope.note += ' delivery 是超限时本次实施交付的有界证据（不是完整记录，缺项见 unavailable/budgetOmitted）。'
  }

  if (invalidFields.length > 0) {
    envelope.omittedInvalidFields = invalidFields.slice(0, MAX_INVALID_FIELDS).map((key) => safeText(key, 32))
  }

  // 1) preview 只在剩余预算内，且始终标注为截断片段。
  let serialized
  try {
    serialized = typeof result === 'string' ? result : JSON.stringify(result)
  } catch {
    serialized = ''
  }
  const baseLength = JSON.stringify({ ...envelope, preview: '' }).length
  const budget = Math.max(0, maxResultChars - baseLength - 128)
  envelope.preview = String(serialized ?? '').slice(0, budget)
  let text = JSON.stringify(envelope)
  while (text.length > maxResultChars && envelope.preview.length > 0) {
    const over = text.length - maxResultChars
    envelope.preview = envelope.preview.slice(0, Math.max(0, envelope.preview.length - Math.max(over, 128)))
    text = JSON.stringify(envelope)
  }

  // 2) 仍超限：进一步缩可选字符串/对象字段（布尔/null/binding.bound 不变）。
  if (text.length > maxResultChars) {
    for (const key of ['message', 'outcome', 'hubBinding', 'taskId', 'planVersion', 'operation', 'originalCode']) {
      if (typeof envelope[key] === 'string') envelope[key] = safeText(envelope[key], 32)
    }
    for (const key of OBJECT_ENVELOPE_KEYS) {
      const value = envelope[key]
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const sub of Object.keys(value)) {
          if (typeof value[sub] === 'string') value[sub] = safeText(value[sub], 24)
          else if (Array.isArray(value[sub])) value[sub] = value[sub].slice(0, 4).map((item) => safeText(item, 16))
        }
      }
    }
    if (Array.isArray(envelope.omittedInvalidFields)) envelope.omittedInvalidFields = envelope.omittedInvalidFields.slice(0, 6)
    // 票 28：新交付证据先压缩/让位；预算仍不够时丢新证据（显式标注），
    // 绝不为了保留新证据删除旧 taskState 或合法布尔事实。
    if (envelope.delivery !== undefined) {
      for (const budget of [MAX_DELIVERY_CHARS, 2200, 1800, 1400, 1100, 900, MIN_DELIVERY_CHARS]) {
        if (text.length <= maxResultChars) break
        try {
          envelope.delivery = compactDeliveryEvidence(envelope.delivery, budget)
        } catch {
          break
        }
        text = JSON.stringify(envelope)
      }
      if (text.length > maxResultChars) {
        delete envelope.delivery
        envelope.deliveryOmitted = 'budget'
        text = JSON.stringify(envelope)
        if (text.length > maxResultChars) delete envelope.deliveryOmitted
      }
    }
    if (envelope.taskState) envelope.taskState = compactTaskEvidence(envelope.taskState, Math.min(1200, maxResultChars))
    envelope.note = '输出超过工具上限；关键字段已按 schema 有界（布尔/null 原样，无效类型省略），preview 仅为截断片段。'
    if (envelope.taskState) envelope.note += ' taskState 为有界任务状态证据。'
    if (envelope.delivery !== undefined) envelope.note += ' delivery 为有界交付证据。'
    if (envelope.deliveryOmitted === 'budget') envelope.note += ' delivery 因剩余预算省略，不代表没有交付记录。'
    text = JSON.stringify(envelope)
  }

  // 3) 固定最小封套：保留合法 boolean/null 与 binding.bound（可证明大小固定且远小于上限）。
  if (text.length > maxResultChars) {
    const minimal = {
      ok: false,
      code: 'hub/output-truncated',
      truncated: true,
      operation: safeText(operation, 32),
      originalLength,
      note: '输出超过工具上限；仅保留关键事实字段。',
      ...booleanFacts,
    }
    const bound = envelope.binding
    if (bound && typeof bound === 'object' && Object.prototype.hasOwnProperty.call(bound, 'bound')) {
      const value = bound.bound
      if (value === null || typeof value === 'boolean') minimal.binding = { bound: value }
    }
    const settled = envelope.settledBinding
    if (settled === null) minimal.settledBinding = null
    if (envelope.taskState) {
      const base = JSON.stringify(minimal).length
      const taskStateBudget = maxResultChars - base - 32
      if (taskStateBudget > 0) {
        try {
          const state = compactTaskEvidence(envelope.taskState, Math.max(taskStateBudget, MIN_RESULT_CHARS))
          if (JSON.stringify({ ...minimal, taskState: state }).length <= maxResultChars) minimal.taskState = state
        } catch {
          // 极小注入上限下不强行保留 taskState；封套本身仍必须 <= 上限。
        }
      }
    }
    if (JSON.stringify(minimal).length > maxResultChars) delete minimal.taskState
    return minimal
  }
  // 最终防御：交付证据序列化后必须 <= 3000（超长/转义/控制字符同样成立）。
  if (envelope.delivery !== undefined) {
    try {
      if (JSON.stringify(envelope.delivery).length > MAX_DELIVERY_CHARS) {
        envelope.delivery = compactDeliveryEvidence(envelope.delivery, MAX_DELIVERY_CHARS)
      }
    } catch {
      delete envelope.delivery
    }
  }
  return envelope
}
/** Cordis 依赖：本 plugin 只在带 tools 服务的 preset 中激活。 */
export const inject = ['tools']

/** 插件显示名。 */
export const name = 'central-agent-hub'

/**
 * Cordis 插件入口：注册薄工具。注册随 preset 作用域生命周期释放。
 *
 * 导出形态遵循 `dsh-doc/references/host-plugin.md`：函数插件只用命名导出
 * `apply`/`inject`/`name`，**不要**再提供 default —— Loader 的 `unwrapExports`
 * 是 `exports.default ?? exports`，default 会吞掉命名 `inject`，导致
 * preset mount 时 `ctx.tools` 属性访问抛 “cannot get property \"tools\" without inject”。
 *
 * @param {any} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  if (!ctx || typeof ctx.tools?.register !== 'function') {
    throw new Error('central-agent hub 工具层需要 tools 服务（inject: tools）')
  }
  // 安全边界：没有隔离 API 就没有可验证的隔离；必须显式失败，不得静默跳过。
  // 读取 global 层工具清单（restrict 的 known 集合正是这一层）的 API 随宿主版本变化：
  // - DSH 0.3.x：`getAll(scope?)`（`definitions()` 已移除）；
  // - DSH 0.2.2：`definitions(scope?)`。
  // `on('tools/change')` 覆盖晚注册/移除（例如 MCP 在 preset 激活后才连上）。
  const listGlobalTools = typeof ctx.tools.getAll === 'function'
    ? (scope) => ctx.tools.getAll(scope)
    : typeof ctx.tools.definitions === 'function'
      ? (scope) => ctx.tools.definitions(scope)
      : null
  if (typeof ctx.tools.restrict !== 'function'
    || listGlobalTools === null
    || typeof ctx.on !== 'function') {
    throw new Error(
      'central-agent hub 工具层需要 tools.restrict 与 tools.getAll/definitions 及 ctx.on 以隔离全局工具（禁止无隔离启动）',
    )
  }
  const definition = createCentralAgentTool(ctx, config)
  const install = () => {
    let active = null // { names: Set<string>, dispose: () => void } | null
    let syncing = false
    let dirty = false
    const sameNames = (left, right) => left.size === right.size && [...left].every((name) => right.has(name))
    const desiredDeny = () => {
      const visible = listGlobalTools(undefined)
      if (!Array.isArray(visible)) {
        throw new Error('central-agent hub 工具层无法读取全局工具列表以隔离（禁止降级为无隔离）')
      }
      // 排除本插件自己的工具名：全局层若出现同名工具，deny 该名字会连带隐藏
      // preset scope 注册的 central_agent（agent 视图把祖先层注册当作 inherited 一并 admits）。
      return new Set(
        visible
          .map((tool) => tool.name)
          .filter((name) => name !== definition.name),
      )
    }
    const reconcile = () => {
      const next = desiredDeny()
      if (active !== null && sameNames(active.names, next)) return
      // 关键顺序：先安装新 restriction（与旧 restriction 求交集只会更严格），再释放旧的。
      // 因此同步 tools/change 观察者永远不会看到“无约束/弱约束”的可见窗口。
      const disposeNext = ctx.tools.restrict({ deny: [...next] })
      const previous = active
      active = { names: next, dispose: disposeNext }
      previous?.dispose?.()
    }
    const sync = () => {
      if (syncing) {
        // restrict 自身会同步触发 tools/change；合并到当前循环，避免递归与漏刷。
        dirty = true
        return
      }
      syncing = true
      try {
        do {
          dirty = false
          reconcile()
        } while (dirty)
      } finally {
        syncing = false
      }
    }
    // prepend：同一 tools/change 批次里先完成隔离，后续同步观察者看到的是已隔离视图。
    const offChange = ctx.on('tools/change', sync, { prepend: true })
    sync()
    // 隔离先于工具注册：central_agent 从可见的第一刻起就处于隔离约束下。
    const offTool = ctx.tools.register(definition)
    return () => {
      offChange?.()
      offTool?.()
      active?.dispose?.()
      active = null
    }
  }
  if (typeof ctx.effect === 'function') ctx.effect(install, 'central-agent hub tool')
  else install()
}
