/**
 * get_task 截断封套的有界任务状态证据（task-evidence）。
 *
 * 背景：工具层 `renderResult` 在输出超过 12k 时会把整个 `task` 丢掉，只留 preview 片段；
 * `get_task` 的关键事实（approval / implementation / worktree / attempts）随之不可结构化读取。
 * 本模块只做**只读投影**：从 `service.getTask()` 的原始视图（`boundedJson` 之前）取出
 * 一组类型严格、有界的状态事实，供截断封套使用；不读 store、不做授权、不复制报告/审查正文、
 * 不复制 `scopeSummary` 或任何 actionId/授权凭证。
 *
 * 语义约定（与 hub-facade/hub-apply 的封套契约一致）：
 * - 显式 `null` 保留为 `null`（表示“视图明确说没有/未知”）；真实视图声明的 nullable 字段
 *   （attempt.endedAt、implementation.status/sandboxMode/startedAt、stop.status/stopEpoch）
 *   为 null 时同样保留，不标 unavailable；
 * - 字段缺失/类型非法/超长一律**省略**并记入 `unavailable`，绝不伪造成 `false`/`null`/空对象；
 * - 身份类字符串（id/approval id/attempt id/commit 等）超长时不截断成看似有效的前缀；
 * - 数组一律输出 `{ total, truncated, items }`，避免“只看到部分条目就断言没有实施”；
 * - 投影序列化后 <= 3000 字符；预算收缩只省略非核心事实，且每次省略都记入 `unavailable`
 *   （数组省略用 total/truncated 标记），不得留下空对象、不得删除显式 null。
 *
 * 非枚举 symbol：门面把原始视图投影结果挂在返回对象的不可枚举 symbol 上，`JSON.stringify`
 * 不会包含它，因此 <=12k 的完整结果字节不变；只有工具层构造截断封套时才读取。工具层读取
 * carried 证据时必须走 {@link normalizeTaskEvidence} 白名单重建，不能直接信任外来对象。
 */

/** 证据 schema 版本；封套 schema 变化须同步有界/类型测试。 */
export const TASK_EVIDENCE_SCHEMA = 'hub/task-state@1'

/** 非枚举携带键：完整结果 JSON 不包含，只有截断路径读取。 */
export const HUB_TASK_EVIDENCE = Symbol('dsh-central-agent.task-evidence')

const MAX_EVIDENCE_CHARS = 3000
const MIN_COMPACT_CHARS = 700
const MAX_ATTEMPTS = 8
const MAX_WORKSPACES = 4
const MAX_UNAVAILABLE = 16
const MAX_UNAVAILABLE_CHARS = 64
const MAX_ID_CHARS = 80
const MAX_STATUS_CHARS = 40
const MAX_PLAN_VERSION_CHARS = 80
const MAX_TIMESTAMP_CHARS = 40
const MAX_PATH_CHARS = 240
const MAX_BRANCH_CHARS = 200
const MAX_COMMIT_CHARS = 64
const MAX_KIND_CHARS = 40
const MAX_PHASE_CHARS = 40
const MAX_MODE_CHARS = 40

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const hasOwn = (value, key) => isObject(value) && Object.prototype.hasOwnProperty.call(value, key)

function pushUnavailable(list, path) {
  if (typeof path === 'string' && path !== '' && !list.includes(path)) list.push(path)
}

/** 预算省略标记：新省略项优先保留，超过上限时截断并显式标注。 */
function markOmitted(evidence, path) {
  if (!Array.isArray(evidence.unavailable)) evidence.unavailable = []
  if (!evidence.unavailable.includes(path)) evidence.unavailable.unshift(path)
  if (evidence.unavailable.length > MAX_UNAVAILABLE) {
    evidence.unavailable = evidence.unavailable.slice(0, MAX_UNAVAILABLE)
    evidence.unavailableTruncated = true
  }
}

/**
 * 有界字符串：非字符串、空串、超长都视为不可证据化（不截断、不猜测）。
 * @returns {string | undefined}
 */
function readString(source, key, max, unavailable, path = key) {
  if (!hasOwn(source, key)) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  const value = source[key]
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  return value
}

/** 可空字符串：显式 null 保留；其余同 readString。 */
function readNullableString(source, key, max, unavailable, path = key) {
  if (!hasOwn(source, key)) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  const value = source[key]
  if (value === null) return null
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  return value
}

/** 可空整数：显式 null 保留；仅接受安全整数。 */
function readNullableInteger(source, key, unavailable, path = key) {
  if (!hasOwn(source, key)) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  const value = source[key]
  if (value === null) return null
  if (Number.isSafeInteger(value)) return value
  pushUnavailable(unavailable, path)
  return undefined
}

/** 布尔事实：仅接受真实 boolean；缺失/非法标 unavailable（不补 false）。 */
function readBoolean(source, key, unavailable, path = key) {
  if (!hasOwn(source, key)) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  const value = source[key]
  if (typeof value !== 'boolean') {
    pushUnavailable(unavailable, path)
    return undefined
  }
  return value
}

function projectApproval(source, unavailable) {
  const id = readString(source, 'id', MAX_ID_CHARS, unavailable, 'approval.id')
  if (id === undefined) return undefined
  const approval = { id }
  const planVersion = readString(source, 'planVersion', MAX_PLAN_VERSION_CHARS, unavailable, 'approval.planVersion')
  if (planVersion !== undefined) approval.planVersion = planVersion
  const grantedAt = readString(source, 'grantedAt', MAX_TIMESTAMP_CHARS, unavailable, 'approval.grantedAt')
  if (grantedAt !== undefined) approval.grantedAt = grantedAt
  if (Array.isArray(source.workspaces)) {
    const items = []
    for (const item of source.workspaces) {
      if (items.length >= MAX_WORKSPACES) break
      if (typeof item === 'string' && item.trim() !== '' && item.length <= MAX_PATH_CHARS) items.push(item)
    }
    approval.workspaces = {
      total: source.workspaces.length,
      truncated: source.workspaces.length > items.length,
      items,
    }
  } else {
    pushUnavailable(unavailable, 'approval.workspaces')
  }
  return approval
}

function projectImplementation(source, unavailable) {
  const attemptId = readString(source, 'attemptId', MAX_ID_CHARS, unavailable, 'implementation.attemptId')
  if (attemptId === undefined) return undefined
  const implementation = { attemptId }
  const status = readNullableString(source, 'status', MAX_STATUS_CHARS, unavailable, 'implementation.status')
  if (status !== undefined) implementation.status = status
  const sandboxMode = readNullableString(source, 'sandboxMode', MAX_MODE_CHARS, unavailable, 'implementation.sandboxMode')
  if (sandboxMode !== undefined) implementation.sandboxMode = sandboxMode
  const startedAt = readNullableString(source, 'startedAt', MAX_TIMESTAMP_CHARS, unavailable, 'implementation.startedAt')
  if (startedAt !== undefined) implementation.startedAt = startedAt
  return implementation
}

function projectWorktree(source, unavailable) {
  const worktree = {}
  let hasFact = false
  for (const [key, max] of [['path', MAX_PATH_CHARS], ['branch', MAX_BRANCH_CHARS], ['baseCommit', MAX_COMMIT_CHARS]]) {
    const value = readString(source, key, max, unavailable, `worktree.${key}`)
    if (value !== undefined) {
      worktree[key] = value
      hasFact = true
    }
  }
  for (const key of ['created', 'reused', 'dirtyAtStart']) {
    const value = readBoolean(source, key, unavailable, `worktree.${key}`)
    if (value !== undefined) {
      worktree[key] = value
      hasFact = true
    }
  }
  return hasFact ? worktree : undefined
}

function projectAttempts(source, unavailable) {
  const items = []
  for (const item of source) {
    if (items.length >= MAX_ATTEMPTS) break
    if (!isObject(item)) continue
    const id = readString(item, 'id', MAX_ID_CHARS, unavailable, 'attempts[].id')
    if (id === undefined) continue
    const entry = { id }
    const kind = readString(item, 'kind', MAX_KIND_CHARS, unavailable, 'attempts[].kind')
    if (kind !== undefined) entry.kind = kind
    const status = readString(item, 'status', MAX_STATUS_CHARS, unavailable, 'attempts[].status')
    if (status !== undefined) entry.status = status
    const phase = readNullableString(item, 'phase', MAX_PHASE_CHARS, unavailable, 'attempts[].phase')
    if (phase !== undefined) entry.phase = phase
    const startedAt = readString(item, 'startedAt', MAX_TIMESTAMP_CHARS, unavailable, 'attempts[].startedAt')
    if (startedAt !== undefined) entry.startedAt = startedAt
    const endedAt = readNullableString(item, 'endedAt', MAX_TIMESTAMP_CHARS, unavailable, 'attempts[].endedAt')
    if (endedAt !== undefined) entry.endedAt = endedAt
    items.push(entry)
  }
  return { total: source.length, truncated: source.length > items.length, items }
}

function projectStop(source, unavailable) {
  const stop = {}
  let hasFact = false
  const status = readNullableString(source, 'status', MAX_STATUS_CHARS, unavailable, 'stop.status')
  if (status !== undefined) {
    stop.status = status
    hasFact = true
  }
  const stopEpoch = readNullableInteger(source, 'stopEpoch', unavailable, 'stop.stopEpoch')
  if (stopEpoch !== undefined) {
    stop.stopEpoch = stopEpoch
    hasFact = true
  }
  const fence = readBoolean(source, 'fence', unavailable, 'stop.fence')
  if (fence !== undefined) {
    stop.fence = fence
    hasFact = true
  }
  return hasFact ? stop : undefined
}

function dropFields(evidence, parent, key, fields, pathPrefix) {
  if (!isObject(parent)) return
  const obj = parent[key]
  if (!isObject(obj)) return
  for (const field of fields) {
    if (!hasOwn(obj, field)) continue
    if (obj[field] === null) continue // 嵌套 nullable 事实保留；整容器省略时才随容器记 unavailable
    delete obj[field]
    markOmitted(evidence, `${pathPrefix}.${field}`)
  }
  if (Object.keys(obj).length === 0) {
    delete parent[key]
    markOmitted(evidence, pathPrefix)
  }
}

function dropNonNullKey(evidence, key) {
  if (!hasOwn(evidence, key)) return
  if (evidence[key] === null) return // 显式 null 永不因预算删除
  delete evidence[key]
  markOmitted(evidence, key)
}

function dropNestedKey(evidence, parent, key, path) {
  if (!isObject(parent) || !hasOwn(parent, key)) return
  if (parent[key] === null) return
  delete parent[key]
  markOmitted(evidence, path)
}

function dropArrayItems(evidence, wrapper, path) {
  if (!isObject(wrapper) || !Array.isArray(wrapper.items) || wrapper.items.length === 0) return
  wrapper.items = []
  wrapper.truncated = true
  markOmitted(evidence, path)
}

function reduceArrayItems(evidence, wrapper, keep, path) {
  if (!isObject(wrapper) || !Array.isArray(wrapper.items) || wrapper.items.length <= keep) return
  wrapper.items = wrapper.items.slice(0, keep)
  wrapper.truncated = true
  markOmitted(evidence, path)
}

function pruneEmptyObjects(evidence) {
  for (const key of ['worktree', 'implementation', 'approval', 'stop']) {
    const value = evidence[key]
    if (!isObject(value)) continue
    if (Object.keys(value).length === 0) {
      delete evidence[key]
      markOmitted(evidence, key)
    }
  }
}

/** 极端预算下的最小核心证据：保留显式 null 与核心身份；其余删除并标 evidence-budget。 */
function coreEvidence(evidence, maxChars) {
  const core = { schema: TASK_EVIDENCE_SCHEMA, truncated: true }
  for (const key of ['approval', 'implementation', 'worktree', 'stop', 'planVersion', 'activeApprovalId']) {
    if (hasOwn(evidence, key) && evidence[key] === null) core[key] = null
  }
  if (typeof evidence.id === 'string') core.id = evidence.id
  if (typeof evidence.status === 'string') core.status = evidence.status
  if (isObject(evidence.approval) && typeof evidence.approval.id === 'string') {
    core.approval = { id: evidence.approval.id }
  }
  if (isObject(evidence.attempts) && Number.isSafeInteger(evidence.attempts.total)) {
    core.attempts = { total: evidence.attempts.total, truncated: true, items: [] }
  }
  // 保留此前已记录的省略标记（新标记优先），再补 evidence-budget。
  if (Array.isArray(evidence.unavailable)) {
    core.unavailable = evidence.unavailable.slice(0, MAX_UNAVAILABLE)
  }
  markOmitted(core, 'evidence-budget')
  const size = () => JSON.stringify(core).length
  while (size() > maxChars) {
    if (core.attempts) delete core.attempts
    else if (core.approval && core.approval.id) delete core.approval
    else if (core.status) delete core.status
    else if (core.id) delete core.id
    else if (Array.isArray(core.unavailable) && core.unavailable.length > 1) core.unavailable.pop()
    else break
  }
  return core
}

/**
 * 把证据压到给定预算：按固定顺序省略非核心事实；核心身份（id/status/approval.id）尽量保留。
 * 契约：显式 null 不删除；每次省略记 unavailable（数组省略用 total/truncated）；不留空对象。
 * 顶层显式 null 始终保留；嵌套 nullable 事实默认保留，只有整容器省略时才随容器记 unavailable
 * （容器级标记表示其中事实可能被省略）。
 * @param {unknown} evidence
 * @param {number} [maxChars] 合法范围 >= 700；默认 3000
 * @returns {Record<string, unknown>}
 * @throws {RangeError} maxChars 非法或 < 700（不支持不可能的小预算）
 */
export function compactTaskEvidence(evidence, maxChars = MAX_EVIDENCE_CHARS) {
  if (!Number.isSafeInteger(maxChars) || maxChars < MIN_COMPACT_CHARS) {
    throw new RangeError(`compactTaskEvidence maxChars 必须是 >= ${MIN_COMPACT_CHARS} 的安全整数`)
  }
  if (!isObject(evidence)) return evidence
  let out
  try {
    out = structuredClone(evidence)
  } catch {
    // 不可 clone 的外来对象：白名单重建（normalize 内部 fail-closed）；成功后再按调用预算收缩。
    try {
      const normalized = normalizeTaskEvidence(evidence)
      if (normalized !== null) return compactTaskEvidence(normalized, maxChars)
    } catch {
      // ignore：落到最小降级
    }
    return { schema: TASK_EVIDENCE_SCHEMA, truncated: true, unavailable: ['evidence-unavailable'] }
  }
  const size = () => {
    try {
      return JSON.stringify(out).length
    } catch {
      return Infinity
    }
  }
  const actions = [
    () => dropArrayItems(out, out.approval?.workspaces, 'approval.workspaces'),
    () => reduceArrayItems(out, out.attempts, 4, 'attempts.items'),
    () => reduceArrayItems(out, out.attempts, 0, 'attempts.items'),
    () => dropFields(out, out, 'worktree', ['created', 'reused', 'dirtyAtStart', 'baseCommit'], 'worktree'),
    () => dropNonNullKey(out, 'stop'),
    () => dropNonNullKey(out, 'updatedAt'),
    () => dropNonNullKey(out, 'activeApprovalId'),
    () => dropFields(out, out, 'implementation', ['sandboxMode', 'startedAt'], 'implementation'),
    () => dropNestedKey(out, out.approval, 'workspaces', 'approval.workspaces'),
    () => dropFields(out, out, 'worktree', ['path', 'branch'], 'worktree'),
    () => dropNonNullKey(out, 'worktree'),
    () => dropNonNullKey(out, 'implementation'),
    () => dropFields(out, out, 'approval', ['planVersion', 'grantedAt'], 'approval'),
    () => dropNonNullKey(out, 'planVersion'),
  ]
  for (const action of actions) {
    if (size() <= maxChars) break
    action()
  }
  pruneEmptyObjects(out)
  if (size() > maxChars) return coreEvidence(out, maxChars)
  return out
}

/**
 * 白名单重建外来/持久化的 taskState：只接受当前 schema 且 truncated===true 的对象，
 * 逐字段验证类型并重建；未知键一律丢弃，不复制正文/授权凭证。
 * 任何异常/形状不符返回 null（调用方应回退到 `projectTaskEvidence(result.task)`）。
 * @param {unknown} source
 * @returns {Record<string, unknown> | null}
 */
export function normalizeTaskEvidence(source) {
  try {
    if (!isObject(source)) return null
    if (source.schema !== TASK_EVIDENCE_SCHEMA || source.truncated !== true) return null
    const unavailable = []
    const evidence = { schema: TASK_EVIDENCE_SCHEMA, truncated: true }

    const id = readString(source, 'id', MAX_ID_CHARS, unavailable, 'id')
    if (id !== undefined) evidence.id = id
    const status = readString(source, 'status', MAX_STATUS_CHARS, unavailable, 'status')
    if (status !== undefined) evidence.status = status
    const planVersion = readNullableString(source, 'planVersion', MAX_PLAN_VERSION_CHARS, unavailable, 'planVersion')
    if (planVersion !== undefined) evidence.planVersion = planVersion
    const activeApprovalId = readNullableString(source, 'activeApprovalId', MAX_ID_CHARS, unavailable, 'activeApprovalId')
    if (activeApprovalId !== undefined) evidence.activeApprovalId = activeApprovalId
    const updatedAt = readString(source, 'updatedAt', MAX_TIMESTAMP_CHARS, unavailable, 'updatedAt')
    if (updatedAt !== undefined) evidence.updatedAt = updatedAt

    if (source.approval === null) evidence.approval = null
    else if (isObject(source.approval)) {
      const approvalId = readString(source.approval, 'id', MAX_ID_CHARS, unavailable, 'approval.id')
      if (approvalId !== undefined) {
        const approval = { id: approvalId }
        const approvalPlanVersion = readString(source.approval, 'planVersion', MAX_PLAN_VERSION_CHARS, unavailable, 'approval.planVersion')
        if (approvalPlanVersion !== undefined) approval.planVersion = approvalPlanVersion
        const grantedAt = readString(source.approval, 'grantedAt', MAX_TIMESTAMP_CHARS, unavailable, 'approval.grantedAt')
        if (grantedAt !== undefined) approval.grantedAt = grantedAt
        if (hasOwn(source.approval, 'workspaces')) {
          const workspaces = source.approval.workspaces
          const originalItems = workspaces?.items
          if (
            isObject(workspaces)
            && Array.isArray(originalItems)
            && Number.isSafeInteger(workspaces.total)
            && workspaces.total >= 0
            && workspaces.total >= originalItems.length
            && typeof workspaces.truncated === 'boolean'
          ) {
            const items = []
            for (const item of originalItems) {
              if (items.length >= MAX_WORKSPACES) break
              if (typeof item === 'string' && item.trim() !== '' && item.length <= MAX_PATH_CHARS) items.push(item)
            }
            approval.workspaces = {
              total: workspaces.total,
              truncated: workspaces.truncated === true || workspaces.total > items.length,
              items,
            }
          } else {
            pushUnavailable(unavailable, 'approval.workspaces')
          }
        } else {
          pushUnavailable(unavailable, 'approval.workspaces')
        }
        evidence.approval = approval
      }
    } else {
      pushUnavailable(unavailable, 'approval')
    }

    if (source.implementation === null) evidence.implementation = null
    else if (isObject(source.implementation)) {
      const attemptId = readString(source.implementation, 'attemptId', MAX_ID_CHARS, unavailable, 'implementation.attemptId')
      if (attemptId !== undefined) {
        const implementation = { attemptId }
        for (const [key, max] of [['status', MAX_STATUS_CHARS], ['sandboxMode', MAX_MODE_CHARS], ['startedAt', MAX_TIMESTAMP_CHARS]]) {
          const value = readNullableString(source.implementation, key, max, unavailable, `implementation.${key}`)
          if (value !== undefined) implementation[key] = value
        }
        evidence.implementation = implementation
      }
    } else {
      pushUnavailable(unavailable, 'implementation')
    }

    if (source.worktree === null) evidence.worktree = null
    else if (isObject(source.worktree)) {
      const worktree = {}
      let hasFact = false
      for (const [key, max] of [['path', MAX_PATH_CHARS], ['branch', MAX_BRANCH_CHARS], ['baseCommit', MAX_COMMIT_CHARS]]) {
        const value = readString(source.worktree, key, max, unavailable, `worktree.${key}`)
        if (value !== undefined) {
          worktree[key] = value
          hasFact = true
        }
      }
      for (const key of ['created', 'reused', 'dirtyAtStart']) {
        const value = readBoolean(source.worktree, key, unavailable, `worktree.${key}`)
        if (value !== undefined) {
          worktree[key] = value
          hasFact = true
        }
      }
      if (hasFact) evidence.worktree = worktree
      else pushUnavailable(unavailable, 'worktree')
    } else {
      pushUnavailable(unavailable, 'worktree')
    }

    if (isObject(source.attempts)) {
      const attempts = source.attempts
      const originalItems = attempts.items
      if (
        Array.isArray(originalItems)
        && Number.isSafeInteger(attempts.total)
        && attempts.total >= 0
        && attempts.total >= originalItems.length
        && typeof attempts.truncated === 'boolean'
      ) {
        const items = []
        for (const item of originalItems) {
          if (items.length >= MAX_ATTEMPTS) break
          if (!isObject(item)) continue
          const itemId = readString(item, 'id', MAX_ID_CHARS, unavailable, 'attempts[].id')
          if (itemId === undefined) continue
          const entry = { id: itemId }
          const kind = readString(item, 'kind', MAX_KIND_CHARS, unavailable, 'attempts[].kind')
          if (kind !== undefined) entry.kind = kind
          const itemStatus = readString(item, 'status', MAX_STATUS_CHARS, unavailable, 'attempts[].status')
          if (itemStatus !== undefined) entry.status = itemStatus
          const phase = readNullableString(item, 'phase', MAX_PHASE_CHARS, unavailable, 'attempts[].phase')
          if (phase !== undefined) entry.phase = phase
          const startedAt = readString(item, 'startedAt', MAX_TIMESTAMP_CHARS, unavailable, 'attempts[].startedAt')
          if (startedAt !== undefined) entry.startedAt = startedAt
          const endedAt = readNullableString(item, 'endedAt', MAX_TIMESTAMP_CHARS, unavailable, 'attempts[].endedAt')
          if (endedAt !== undefined) entry.endedAt = endedAt
          items.push(entry)
        }
        evidence.attempts = {
          total: attempts.total,
          truncated: attempts.truncated === true || attempts.total > items.length,
          items,
        }
      } else {
        pushUnavailable(unavailable, 'attempts')
      }
    } else {
      pushUnavailable(unavailable, 'attempts')
    }

    if (source.stop === null) evidence.stop = null
    else if (isObject(source.stop)) {
      const stop = {}
      let hasFact = false
      const stopStatus = readNullableString(source.stop, 'status', MAX_STATUS_CHARS, unavailable, 'stop.status')
      if (stopStatus !== undefined) {
        stop.status = stopStatus
        hasFact = true
      }
      const stopEpoch = readNullableInteger(source.stop, 'stopEpoch', unavailable, 'stop.stopEpoch')
      if (stopEpoch !== undefined) {
        stop.stopEpoch = stopEpoch
        hasFact = true
      }
      const fence = readBoolean(source.stop, 'fence', unavailable, 'stop.fence')
      if (fence !== undefined) {
        stop.fence = fence
        hasFact = true
      }
      if (hasFact) evidence.stop = stop
      else pushUnavailable(unavailable, 'stop')
    } else {
      pushUnavailable(unavailable, 'stop')
    }

    // 外来 unavailable 输入只扫描前 64 项（防超大数组二次扫描），并显式标注被截断。
    const sourceUnavailable = []
    let sourceUnavailableTruncated = false
    if (Array.isArray(source.unavailable)) {
      const scanLimit = Math.min(source.unavailable.length, 64)
      for (let index = 0; index < scanLimit; index += 1) {
        const item = source.unavailable[index]
        if (typeof item === 'string' && item !== '' && item.length <= MAX_UNAVAILABLE_CHARS) {
          pushUnavailable(sourceUnavailable, item)
        }
      }
      if (source.unavailable.length > 64) sourceUnavailableTruncated = true
    }
    const mergedUnavailable = []
    for (const path of [...sourceUnavailable, ...unavailable]) pushUnavailable(mergedUnavailable, path)
    if (mergedUnavailable.length > 0) evidence.unavailable = mergedUnavailable.slice(0, MAX_UNAVAILABLE)
    if (mergedUnavailable.length > MAX_UNAVAILABLE || sourceUnavailableTruncated) evidence.unavailableTruncated = true
    return compactTaskEvidence(evidence)
  } catch {
    return null
  }
}

/**
 * 从原始 getTask 视图投影有界状态证据。
 * @param {unknown} view `service.getTask()` 返回的原始视图（尚未 boundedJson）
 * @returns {Record<string, unknown> | null} 非对象视图返回 null
 */
export function projectTaskEvidence(view) {
  if (!isObject(view)) return null
  const unavailable = []
  const evidence = { schema: TASK_EVIDENCE_SCHEMA, truncated: true }

  const id = readString(view, 'id', MAX_ID_CHARS, unavailable, 'id')
  if (id !== undefined) evidence.id = id
  const status = readString(view, 'status', MAX_STATUS_CHARS, unavailable, 'status')
  if (status !== undefined) evidence.status = status

  if (view.plan === null) evidence.planVersion = null
  else if (isObject(view.plan)) {
    const planVersion = readString(view.plan, 'version', MAX_PLAN_VERSION_CHARS, unavailable, 'plan.version')
    if (planVersion !== undefined) evidence.planVersion = planVersion
  } else {
    pushUnavailable(unavailable, 'plan')
  }

  if (view.approval === null) evidence.approval = null
  else if (isObject(view.approval)) {
    const approval = projectApproval(view.approval, unavailable)
    if (approval !== undefined) evidence.approval = approval
  } else {
    pushUnavailable(unavailable, 'approval')
  }

  const activeApprovalId = readNullableString(view, 'activeApprovalId', MAX_ID_CHARS, unavailable, 'activeApprovalId')
  if (activeApprovalId !== undefined) evidence.activeApprovalId = activeApprovalId

  if (view.implementation === null) evidence.implementation = null
  else if (isObject(view.implementation)) {
    const implementation = projectImplementation(view.implementation, unavailable)
    if (implementation !== undefined) evidence.implementation = implementation
  } else {
    pushUnavailable(unavailable, 'implementation')
  }

  if (view.worktree === null) evidence.worktree = null
  else if (isObject(view.worktree)) {
    const worktree = projectWorktree(view.worktree, unavailable)
    if (worktree !== undefined) evidence.worktree = worktree
  } else {
    pushUnavailable(unavailable, 'worktree')
  }

  if (Array.isArray(view.attempts)) evidence.attempts = projectAttempts(view.attempts, unavailable)
  else pushUnavailable(unavailable, 'attempts')

  if (view.stop === null) evidence.stop = null
  else if (isObject(view.stop)) {
    const stop = projectStop(view.stop, unavailable)
    if (stop !== undefined) evidence.stop = stop
  } else {
    pushUnavailable(unavailable, 'stop')
  }

  const updatedAt = readString(view, 'updatedAt', MAX_TIMESTAMP_CHARS, unavailable, 'updatedAt')
  if (updatedAt !== undefined) evidence.updatedAt = updatedAt

  if (unavailable.length > 0) evidence.unavailable = unavailable.slice(0, MAX_UNAVAILABLE)
  if (unavailable.length > MAX_UNAVAILABLE) evidence.unavailableTruncated = true
  return compactTaskEvidence(evidence)
}
