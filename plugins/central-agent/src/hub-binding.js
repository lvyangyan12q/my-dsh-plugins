/**
 * 中枢会话绑定快照与「命令接纳线性化点」原子 guard。
 *
 * 背景（Phase 1 竞态修复）：门面 `requireBound` 只能证明“校验那一刻”任务属于当前中枢
 * 会话；从校验到 service 业务首写之间仍可能被另一个中枢会话接管（`adopt_hub`）。
 * 授权竞态的最小修法是把绑定精确比较放进 **service 首写的同一个 `store.mutate`**：
 * 单写者串行改写使“比较 + 写”原子，guard 通过即为**命令接纳的线性化点**。
 *
 * 语义边界（主审确认）：
 * - 第三参 `options.expectedHubBinding` 为 `undefined` ⇒ legacy/HTTP/面板路径，
 *   **不做 guard**，行为与旧版本完全一致；`options` 参数**本身**为 `null`/`undefined`
 *   也按 legacy 处理（service 侧写作 `options?.expectedHubBinding`），这不是 fail closed；
 * - **显式** `expectedHubBinding: null` 或畸形形状 ⇒ **fail closed**
 *   （`hub/binding-expected-invalid`），不能当作 no-op 放行；
 * - guard 通过后被接管：**不撤销已接纳的命令**，延续事实必须照常落盘；由门面在事后
 *   重新比较绑定并把结果降级为 `ok:false + hub/binding-changed + dispatched`（保留真实结果）。
 * - 快照格式沿用 `hubBindings` 表现有形状：`{ sessionId, boundAt }`（兼容旧的字符串记录）；
 *   暂不引入 token/revision。
 *
 * 本模块是门面与 service 两侧**唯一**的绑定比较来源，避免两份比较语义漂移。
 */
import { HubError } from './errors.js'
import { nonEmptyString } from './util/strings.js'

/** 绑定在命令接纳后发生变化（门面对外错误码）。 */
export const HUB_BINDING_CHANGED = 'hub/binding-changed'

/** expected 参数本身非法（显式 null 或畸形形状）。 */
export const HUB_BINDING_EXPECTED_INVALID = 'hub/binding-expected-invalid'

/**
 * 把一条 `hubBindings[taskId]` 记录归一化成精确快照。
 * @param {unknown} entry 表记录：`{ sessionId, boundAt }` 或旧格式字符串
 * @returns {{ sessionId: string, boundAt: unknown } | undefined}
 */
export function normalizeHubBinding(entry) {
  if (entry === undefined || entry === null) return undefined
  if (typeof entry === 'string') {
    return nonEmptyString(entry) ? { sessionId: entry.trim(), boundAt: null } : undefined
  }
  const sessionId = nonEmptyString(entry?.sessionId) ? entry.sessionId.trim() : null
  if (sessionId === null) return undefined
  return { sessionId, boundAt: entry?.boundAt ?? null }
}

/**
 * 精确比较两份绑定快照：只有 session 与 boundAt 都相同才算未变化。
 * “同一会话但记录被改写”也算变化——宁可拒绝，也不覆盖并发写入。
 * @param {unknown} currentEntry
 * @param {unknown} expectedEntry
 * @returns {boolean}
 */
export function sameHubBinding(currentEntry, expectedEntry) {
  const current = normalizeHubBinding(currentEntry)
  const expected = normalizeHubBinding(expectedEntry)
  if (current === undefined || expected === undefined) {
    return current === undefined && expected === undefined
  }
  return current.sessionId === expected.sessionId && current.boundAt === expected.boundAt
}

/**
 * 读取一份状态快照里任务当前的绑定快照。
 * @param {object} state store 的状态（真实快照或 mutate 草稿）
 * @param {string} taskId
 * @returns {{ sessionId: string, boundAt: unknown } | undefined}
 */
export function hubBindingOf(state, taskId) {
  const table = state?.hubBindings
  if (!table || typeof table !== 'object' || Array.isArray(table)) return undefined
  return normalizeHubBinding(table[taskId])
}

/**
 * 解析并校验调用方传入的 **`expectedHubBinding` 值本身**。
 *
 * 调用约定（避免误宣称，主审特别澄清）：
 * - service 侧调用形如 `normalizeExpectedHubBinding(options?.expectedHubBinding)`：
 *   `options === undefined` 或 `options === null` 都走 legacy（不启用 guard），
 *   **不是** fail closed——fail closed 只针对显式 `expectedHubBinding: null`；
 * - 参数 `undefined` ⇒ 返回 `undefined`（不启用 guard，legacy/HTTP）；
 * - 显式 `null` ⇒ 抛 `hub/binding-expected-invalid`（fail closed）；
 * - 畸形形状（非字符串/非含非空 sessionId 的对象）⇒ 同样抛 `hub/binding-expected-invalid`；
 * - 合法记录 ⇒ 返回归一化快照 `{ sessionId, boundAt }`。
 * @param {unknown} expected
 * @returns {{ sessionId: string, boundAt: unknown } | undefined}
 */
export function normalizeExpectedHubBinding(expected) {
  if (expected === undefined) return undefined
  if (expected === null) {
    throw new HubError(
      HUB_BINDING_EXPECTED_INVALID,
      'expectedHubBinding 不能显式为 null：不启用 guard 请省略该参数',
      { status: 400 },
    )
  }
  const normalized = normalizeHubBinding(expected)
  if (normalized === undefined) {
    throw new HubError(HUB_BINDING_EXPECTED_INVALID, 'expectedHubBinding 形状非法：需要 { sessionId, boundAt }', {
      status: 400,
    })
  }
  return normalized
}

/**
 * 在 `store.mutate` 的 mutator 内做原子绑定校验（命令接纳线性化点）。
 *
 * 必须在**首写 mutate 的第一行**调用：不一致时抛 `hub/binding-changed`，store 的 mutate
 * 会整体 reject 且内存/磁盘不变（不落任何业务写），因此调用方不会产生 gateway 副作用。
 * @param {object} state mutate 草稿
 * @param {string} taskId
 * @param {{ sessionId: string, boundAt: unknown } | undefined} expected 已归一化快照；undefined 跳过
 */
export function assertExpectedHubBinding(state, taskId, expected) {
  if (expected === undefined) return
  if (!sameHubBinding(hubBindingOf(state, taskId), expected)) {
    throw new HubError(HUB_BINDING_CHANGED, '任务绑定已变更；请在当前中枢会话重新确认后再操作', {
      status: 409,
      details: { taskId },
    })
  }
}
