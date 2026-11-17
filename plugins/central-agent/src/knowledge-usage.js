/**
 * 知识使用事实（票 24）。
 *
 * 分析任务派发成功（提示词已被宿主接纳）后，把背景包里**实际读到并随提示词下发**的知识
 * 记成一条可追溯的使用事实，挂在任务记录（`task.knowledgeUsage`）或子任务记录
 * （`subtask.knowledgeUsage`）上：
 *
 * - `entries[]`：被引用的条目（条目标识、来源主题索引路径、文章路径、读取时间、适用条件）；
 * - `reads[]`：实际读取过的文件链路（政策 / 主索引 / 主题索引 / 文章，带读取时间）；
 * - `status`：`referenced`（有条目被引用）或 `no-knowledge`（**明确**表示没有使用知识，
 *   不是空对象、也不冒充引用成功）；
 * - `reason`：`no-knowledge` 时区分「知识源不可用/背景包降级」（`knowledge-source-degraded`）
 *   与「背景包可用但没有任何条目读取成功」（`no-read-entries`）。
 *
 * 本模块只做纯转换，不碰存储、会话与文件系统。使用事实**不等于**知识产生了效果：
 * 效果（是否减少同类遗漏、是否被纠正）在 `reuse-verification.js` 里单独记录，无证据即 `unknown`。
 */
export const KNOWLEDGE_USAGE_VERSION = 1
export const KNOWLEDGE_USAGE_KIND = 'knowledge-usage'

export const KNOWLEDGE_USAGE_STATUS = Object.freeze({
  REFERENCED: 'referenced',
  NO_KNOWLEDGE: 'no-knowledge',
})

export const KNOWLEDGE_USAGE_REASONS = Object.freeze({
  KNOWLEDGE_SOURCE_DEGRADED: 'knowledge-source-degraded',
  NO_READ_ENTRIES: 'no-read-entries',
})

const MAX_MESSAGE = 240

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

function truncate(value, limit) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (entry.read !== true || !nonEmptyString(entry.path)) return null
  return {
    id: nonEmptyString(entry.id) ? entry.id : null,
    title: nonEmptyString(entry.title) ? entry.title : null,
    scope: entry.scope === 'project' ? 'project' : 'global',
    project: nonEmptyString(entry.project) ? entry.project : null,
    // 主题索引路径（条目从哪里被索引到）与实际文章路径分开记录。
    sourcePath: nonEmptyString(entry.sourcePath) ? entry.sourcePath : null,
    path: entry.path,
    readAt: nonEmptyString(entry.readAt) ? entry.readAt : null,
  }
}

function normalizeRead(read) {
  if (!read || typeof read !== 'object') return null
  if (read.outcome !== 'read' || !nonEmptyString(read.path)) return null
  return {
    step: nonEmptyString(read.step) ? read.step : 'unknown',
    path: read.path,
    readAt: nonEmptyString(read.readAt) ? read.readAt : null,
    title: nonEmptyString(read.title) ? read.title : null,
  }
}

function normalizeGaps(gaps) {
  const list = []
  for (const gap of Array.isArray(gaps) ? gaps : []) {
    if (!gap || typeof gap !== 'object' || !nonEmptyString(gap.code)) continue
    list.push({
      code: gap.code.trim(),
      step: nonEmptyString(gap.step) ? gap.step : null,
      path: nonEmptyString(gap.path) ? gap.path : null,
      message: truncate(gap.message, MAX_MESSAGE),
    })
    if (list.length >= 10) break
  }
  return list
}

function noteFor({ status, reason, entries, gaps }) {
  if (status === KNOWLEDGE_USAGE_STATUS.REFERENCED) {
    return `已引用 ${entries.length} 条知识条目（含来源路径与读取时间）。`
  }
  if (reason === KNOWLEDGE_USAGE_REASONS.NO_READ_ENTRIES) {
    return '未使用知识：背景包没有成功读取任何条目（索引里的条目不可读）。'
  }
  const codes = gaps.map((gap) => gap.code).join(', ') || 'missingPolicy'
  return `未使用知识：知识源不可用或背景包降级（${codes}）。`
}

/**
 * 从背景包构建一条知识使用事实。不读取任何外部资源。
 *
 * @param {{ pack?: object | null, taskId?: string | null, attemptId?: string | null,
 *   subtaskId?: string | null, recordedAt?: string | null }} input
 *   `recordedAt` 由调用方时钟提供；缺省回退到背景包构建时间。
 * @returns {object} 持久化用的使用事实（可直接写入 `task.knowledgeUsage`）
 */
export function buildKnowledgeUsage({
  pack = null,
  taskId = null,
  attemptId = null,
  subtaskId = null,
  recordedAt = null,
} = {}) {
  const usablePack = pack && typeof pack === 'object' ? pack : null
  const recorded = nonEmptyString(recordedAt)
    ? recordedAt
    : nonEmptyString(usablePack?.builtAt)
      ? usablePack.builtAt
      : null
  const base = {
    version: KNOWLEDGE_USAGE_VERSION,
    kind: KNOWLEDGE_USAGE_KIND,
    status: KNOWLEDGE_USAGE_STATUS.NO_KNOWLEDGE,
    reason: KNOWLEDGE_USAGE_REASONS.KNOWLEDGE_SOURCE_DEGRADED,
    recordedAt: recorded,
    taskId: nonEmptyString(taskId) ? taskId : null,
    attemptId: nonEmptyString(attemptId) ? attemptId : null,
    subtaskId: nonEmptyString(subtaskId) ? subtaskId : null,
    workspace: null,
    project: null,
    topic: null,
    packStatus: 'degraded',
    degraded: true,
    packBuiltAt: null,
    entries: [],
    reads: [],
    unreadEntryCount: 0,
    omittedCount: 0,
    gaps: [{ code: 'missingPolicy', step: 'policy', path: null, message: '未接入知识源，知识政策不可读' }],
    truncated: false,
  }
  if (!usablePack) {
    return { ...base, note: noteFor(base) }
  }

  const entries = (Array.isArray(usablePack.entries) ? usablePack.entries : [])
    .map(normalizeEntry)
    .filter(Boolean)
  const reads = (Array.isArray(usablePack.trace) ? usablePack.trace : []).map(normalizeRead).filter(Boolean)
  const unreadEntryCount = (Array.isArray(usablePack.entries) ? usablePack.entries : []).filter(
    (entry) => entry && entry.read !== true,
  ).length
  const gaps = normalizeGaps(usablePack.gaps)
  const degraded = usablePack.degraded === true || usablePack.status !== 'grounded'
  const omitted = Array.isArray(usablePack.omitted) ? usablePack.omitted.length : 0
  const record = {
    ...base,
    status: entries.length > 0 ? KNOWLEDGE_USAGE_STATUS.REFERENCED : KNOWLEDGE_USAGE_STATUS.NO_KNOWLEDGE,
    reason:
      entries.length > 0
        ? null
        : degraded
          ? KNOWLEDGE_USAGE_REASONS.KNOWLEDGE_SOURCE_DEGRADED
          : KNOWLEDGE_USAGE_REASONS.NO_READ_ENTRIES,
    workspace: nonEmptyString(usablePack.workspace) ? usablePack.workspace : null,
    project: nonEmptyString(usablePack.project) ? usablePack.project : null,
    topic: nonEmptyString(usablePack.topic) ? usablePack.topic : null,
    packStatus: usablePack.status === 'grounded' ? 'grounded' : 'degraded',
    degraded,
    packBuiltAt: nonEmptyString(usablePack.builtAt) ? usablePack.builtAt : null,
    entries,
    reads,
    unreadEntryCount,
    omittedCount: omitted,
    gaps,
    truncated: usablePack.truncated === true,
  }
  return { ...record, note: noteFor(record) }
}

/**
 * 任务/子任务视图里的知识使用摘要：字段与记录一致，只做防御性拷贝（不含文章正文）。
 * @param {object | null} record
 */
export function knowledgeUsageView(record) {
  if (!record || typeof record !== 'object') return null
  return {
    version: record.version ?? KNOWLEDGE_USAGE_VERSION,
    kind: record.kind ?? KNOWLEDGE_USAGE_KIND,
    status: record.status ?? KNOWLEDGE_USAGE_STATUS.NO_KNOWLEDGE,
    reason: record.reason ?? null,
    note: record.note ?? null,
    recordedAt: record.recordedAt ?? null,
    taskId: record.taskId ?? null,
    attemptId: record.attemptId ?? null,
    subtaskId: record.subtaskId ?? null,
    workspace: record.workspace ?? null,
    project: record.project ?? null,
    topic: record.topic ?? null,
    packStatus: record.packStatus ?? null,
    degraded: record.degraded === true,
    packBuiltAt: record.packBuiltAt ?? null,
    entries: (Array.isArray(record.entries) ? record.entries : []).map((entry) => ({
      id: entry?.id ?? null,
      title: entry?.title ?? null,
      scope: entry?.scope ?? 'global',
      project: entry?.project ?? null,
      sourcePath: entry?.sourcePath ?? null,
      path: entry?.path ?? null,
      readAt: entry?.readAt ?? null,
    })),
    reads: (Array.isArray(record.reads) ? record.reads : []).map((read) => ({
      step: read?.step ?? 'unknown',
      path: read?.path ?? null,
      readAt: read?.readAt ?? null,
      title: read?.title ?? null,
    })),
    unreadEntryCount: Number.isInteger(record.unreadEntryCount) ? record.unreadEntryCount : 0,
    omittedCount: Number.isInteger(record.omittedCount) ? record.omittedCount : 0,
    gaps: (Array.isArray(record.gaps) ? record.gaps : []).map((gap) => ({
      code: gap?.code ?? 'unknown',
      step: gap?.step ?? null,
      path: gap?.path ?? null,
      message: gap?.message ?? null,
    })),
    truncated: record.truncated === true,
  }
}
