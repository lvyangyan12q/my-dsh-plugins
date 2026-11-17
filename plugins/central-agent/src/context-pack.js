/**
 * 最小知识背景包（票 21）。
 *
 * 读取链路固定为：知识政策 → 主索引 → 主题索引 → 文章。政策不可读即降级，
 * 不跳过索引直接塞正文；索引损坏只报告缺口，不自行修复、不猜测条目。
 * 背景包只保留**引用与摘要**（路径、读取时间、来源摘要、范围），不保存文章正文。
 *
 * 项目隔离：条目分 `global` 与 `project` 两类；项目条目只在 `project` 与当前
 * 工作区匹配时注入（按目录名或路径后缀匹配），无关项目的专属经验进入 `omitted`。
 *
 * 缺口码（对外契约）：`missingPolicy` / `missingIndex` / `missingArticle` / `parseError`。
 * 当前真实 Vault 的政策、索引格式与入口尚未确认，索引格式是本模块的**临时约定**
 * （见 `parseMarkdownIndex`），政策/索引就绪后应替换为真实解析器。
 *
 * 上限为工程默认值：`DEFAULT_KNOWLEDGE_LIMITS`，应随模型上下文窗口调整；
 * 超出时截图并在 `omitted`/`truncated` 中如实报告。
 */
import { basename } from 'node:path'
import { systemClock } from './clock.js'

export const CONTEXT_PACK_VERSION = 1

export const DEFAULT_KNOWLEDGE_LIMITS = Object.freeze({
  maxTopics: 3,
  maxEntries: 8,
  maxChars: 2000,
  maxSummaryChars: 240,
})

export const KNOWLEDGE_GAP_CODES = Object.freeze([
  'missingPolicy',
  'missingIndex',
  'missingArticle',
  'parseError',
])

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

const normalizeIdentifier = (value) => String(value ?? '').trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()

/** 工作区对应的项目标识：目录名（保留原始大小写；比较时忽略大小写）。 */
export function projectKey(workspace) {
  if (!nonEmptyString(workspace)) return null
  const trimmed = workspace.trim().replace(/[\\/]+$/, '')
  return basename(trimmed) || null
}

/** 项目标识是否匹配工作区：支持目录名、完整路径与路径后缀。 */
export function matchesProject(entryProject, workspace) {
  if (!nonEmptyString(entryProject) || !nonEmptyString(workspace)) return false
  const entry = normalizeIdentifier(entryProject)
  const full = normalizeIdentifier(workspace)
  const base = normalizeIdentifier(projectKey(workspace))
  return [full, base].some(
    (candidate) => entry === candidate || entry.endsWith(`/${candidate}`) || candidate.endsWith(`/${entry}`),
  )
}

/** 合并并校验上限；非法/缺失值回退到默认值。 */
export function normalizeLimits(overrides = null) {
  const limits = { ...DEFAULT_KNOWLEDGE_LIMITS }
  if (overrides && typeof overrides === 'object') {
    for (const [name, fallback] of Object.entries(DEFAULT_KNOWLEDGE_LIMITS)) {
      const value = overrides[name]
      if (Number.isFinite(value) && value > 0) limits[name] = Math.floor(value)
      else limits[name] = fallback
    }
  }
  return limits
}

/** 单行摘要（用于政策等整篇文档）：取第一个非标题段落，限制长度。 */
export function summarizeDocument(content, maxChars = DEFAULT_KNOWLEDGE_LIMITS.maxSummaryChars) {
  if (typeof content !== 'string') return ''
  const paragraph = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '' && !line.startsWith('#'))
  const source = paragraph ?? content.split(/\r?\n/).map((line) => line.trim()).find((line) => line.startsWith('#'))
  if (!source) return ''
  const clean = source.replace(/^#+\s*/, '')
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean
}

const LINK_ENTRY = /^\s{0,2}[-*+]\s+\[([^\]]+)\]\(([^)]+)\)\s*(?:(?:[—–-]|:|：)\s*(.*))?$/
const HEADING = /^(#{1,6})\s+(.+?)\s*$/
const BULLET = /^\s{0,2}[-*+]\s+/

/**
 * 解析索引 Markdown（临时约定；真实 Vault 格式待政策确认后替换）：
 * - `- [标题](相对路径.md) — 摘要`：一条索引项（摘要可省略）；
 * - 二级标题决定范围：`## 全局` → 全局条目；`## 项目：<key>` → 项目条目；
 *   其它二级标题下的条目范围未知，会被隔离为 `other`（不注入）；
 * - 没有范围标题时条目按全局条目处理；
 * - 无法解析的链接项、或整篇没有任何索引项，判为解析失败（`ok:false`）。
 * @param {string} content
 */
export function parseMarkdownIndex(content) {
  if (typeof content !== 'string') return { ok: false, message: '索引内容不是文本' }
  const entries = []
  const errors = []
  let title = null
  let section = { scope: 'global', project: null, label: null }
  const lines = content.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '') continue
    const heading = line.match(HEADING)
    if (heading) {
      const level = heading[1].length
      const text = heading[2].trim()
      if (level === 1 && title === null) {
        title = text
        continue
      }
      if (level >= 2) {
        section = parseSection(text)
        continue
      }
      continue
    }
    const match = line.match(LINK_ENTRY)
    if (match) {
      entries.push({
        title: match[1].trim(),
        path: match[2].trim(),
        summary: (match[3] ?? '').trim(),
        scope: section.scope,
        project: section.project,
        section: section.label,
        line: index + 1,
      })
      continue
    }
    if (BULLET.test(line) && (line.includes('[') || line.includes(']('))) {
      errors.push({ line: index + 1, text: line.trim() })
    }
  }
  if (errors.length > 0) {
    return {
      ok: false,
      message: `索引第 ${errors[0].line} 行不是合法条目（需为 - [标题](路径) 形式）`,
      line: errors[0].line,
      text: errors[0].text,
    }
  }
  if (entries.length === 0 && content.trim() !== '') {
    return { ok: false, message: '索引未解析出任何条目（需为 - [标题](路径) 形式）' }
  }
  return { ok: true, title, entries }
}

function parseSection(text) {
  if (/^(全局|global)$/i.test(text)) return { scope: 'global', project: null, label: text }
  const project = text.match(/^(?:项目|project)\s*[：:]\s*(.+)$/i)
  if (project) return { scope: 'project', project: project[1].trim(), label: text }
  return { scope: 'other', project: null, label: text }
}

/** 文档一级标题（用于政策等非索引文档的展示）。 */
export function documentTitle(content) {
  if (typeof content !== 'string') return null
  for (const line of content.split(/\r?\n/)) {
    const heading = line.match(/^#\s+(.+?)\s*$/)
    if (heading) return heading[1].trim()
  }
  return null
}

/** 主题标识候选：标题、`_index` 所在目录名、索引路径。 */
function topicAliases(entry) {
  const aliases = new Set()
  if (nonEmptyString(entry.title)) aliases.add(normalizeIdentifier(entry.title))
  const path = normalizeIdentifier(entry.path)
  if (path) {
    aliases.add(path)
    const parts = path.split('/')
    if (parts.length >= 2) aliases.add(parts[parts.length - 2])
  }
  return aliases
}

function matchesTopic(entry, topic) {
  if (!nonEmptyString(topic)) return false
  const wanted = normalizeIdentifier(topic)
  return topicAliases(entry).has(wanted)
}

function truncateSummary(summary, maxChars) {
  const text = typeof summary === 'string' ? summary.trim() : ''
  if (text === '') return ''
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
}

function omitReasonItem(entry, reason) {
  return { title: entry.title, path: entry.path, reason }
}

function createBasePack({ workspace, topic, limits, builtAt }) {
  return {
    version: CONTEXT_PACK_VERSION,
    status: 'degraded',
    degraded: true,
    note: null,
    workspace: nonEmptyString(workspace) ? workspace.trim() : null,
    project: projectKey(workspace),
    topic: nonEmptyString(topic) ? topic.trim() : null,
    builtAt,
    policy: null,
    trace: [],
    entries: [],
    groups: { global: [], project: [] },
    omitted: [],
    gaps: [],
    selectedTopics: [],
    omittedTopics: [],
    limits,
    truncated: false,
  }
}

function degradedNote(gaps) {
  const reasons = gaps
    .slice(0, 4)
    .map((gap) => `${gap.code}：${String(gap.message ?? '').slice(0, 80)}`)
    .join('；')
  return `无知识依据：${reasons || '知识入口不可读'}。任务可继续，但不得把未读到的知识当作约束，不得编造内容或自行修复索引。`
}

/**
 * 从可注入知识源构建当前任务的最小背景包。不会抛异常：任何读取/解析失败都变成缺口，
 * 任务派发继续（按契约降级）。
 * @param {{ source?: object | null, workspace: string, topic?: string | null,
 *   limits?: object | null, clock?: { now: () => string } }} options
 */
export async function buildKnowledgeContext({
  source = null,
  workspace,
  topic = null,
  limits = null,
  clock = systemClock,
} = {}) {
  const normalized = normalizeLimits(limits)
  let builtAt
  try {
    builtAt = typeof clock?.now === 'function' ? clock.now() : new Date().toISOString()
  } catch {
    builtAt = new Date().toISOString()
  }
  const pack = createBasePack({ workspace, topic, limits: normalized, builtAt })
  let usable = false
  try {
    usable = await fillPack(pack, { source, workspace, topic, clock })
  } catch (error) {
    pack.gaps.push({ code: 'parseError', step: 'unknown', path: null, message: `构建背景包失败：${String(error?.message ?? error)}` })
    usable = false
  }
  pack.degraded = usable !== true
  if (pack.degraded) {
    pack.status = 'degraded'
    pack.note = degradedNote(pack.gaps)
  } else {
    pack.status = 'grounded'
    pack.note = null
  }
  return pack
}

async function callSource(source, method, argument, label) {
  if (!source || typeof source[method] !== 'function') {
    return { ok: false, code: 'parseError', path: null, message: `知识源缺少端口方法 ${method}（${label}）` }
  }
  try {
    const result = await source[method](argument)
    if (!result || typeof result !== 'object') {
      return { ok: false, code: 'parseError', path: null, message: `${method} 未返回结构化结果` }
    }
    return result
  } catch (error) {
    return { ok: false, code: 'parseError', path: null, message: `${method} 读取失败：${String(error?.message ?? error)}` }
  }
}

function recordTrace(pack, { step, path = null, readAt = null, outcome = 'read', title = null }) {
  pack.trace.push({ step, path, readAt, outcome, title })
}

async function fillPack(pack, { source, workspace, topic, clock }) {
  if (!source) {
    pack.gaps.push({ code: 'missingPolicy', step: 'policy', path: null, message: '未接入知识源，知识政策不可读' })
    return false
  }

  // 1. 政策：政策不可读 → 不读索引，直接降级。
  const policyResult = await callSource(source, 'readPolicy', undefined, '知识政策')
  if (policyResult.ok !== true) {
    pack.gaps.push({
      code: policyResult.code === 'missingPolicy' ? 'missingPolicy' : 'parseError',
      step: 'policy',
      path: policyResult.path ?? null,
      message: policyResult.message ?? '知识政策不可读',
    })
    return false
  }
  const policySummary = summarizeDocument(policyResult.content, pack.limits.maxSummaryChars)
  pack.policy = {
    path: policyResult.path ?? null,
    readAt: policyResult.readAt ?? null,
    title: documentTitle(policyResult.content),
    summary: policySummary,
  }
  recordTrace(pack, {
    step: 'policy',
    path: pack.policy.path,
    readAt: pack.policy.readAt,
    outcome: 'read',
    title: pack.policy.title,
  })

  // 2. 主索引。
  const masterResult = await callSource(source, 'readMasterIndex', undefined, '主索引')
  if (masterResult.ok !== true) {
    const degradedByRead = masterResult.code === 'missingIndex'
    pack.gaps.push({
      code: degradedByRead ? 'missingIndex' : 'parseError',
      step: 'master-index',
      path: masterResult.path ?? null,
      message: masterResult.message ?? '主索引不可读',
    })
    recordTrace(pack, {
      step: 'master-index',
      path: masterResult.path ?? null,
      readAt: masterResult.readAt ?? null,
      outcome: degradedByRead ? 'missing' : 'parse-error',
    })
    return false
  }
  const masterParsed = parseMarkdownIndex(masterResult.content)
  if (!masterParsed.ok) {
    pack.gaps.push({
      code: 'parseError',
      step: 'master-index',
      path: masterResult.path ?? null,
      message: masterParsed.message,
    })
    recordTrace(pack, {
      step: 'master-index',
      path: masterResult.path ?? null,
      readAt: masterResult.readAt ?? null,
      outcome: 'parse-error',
    })
    return false
  }
  recordTrace(pack, {
    step: 'master-index',
    path: masterResult.path ?? null,
    readAt: masterResult.readAt ?? null,
    outcome: 'read',
    title: masterParsed.title,
  })

  // 3. 选择主题：显式主题优先；否则按项目范围选择，最多 maxTopics 个。
  const topicEntries = masterParsed.entries.filter((entry) => {
    if (entry.scope === 'other') {
      pack.omittedTopics.push({ title: entry.title, path: entry.path, reason: 'scope-unknown' })
      return false
    }
    if (entry.scope === 'project' && !matchesProject(entry.project, workspace)) {
      pack.omittedTopics.push({ title: entry.title, path: entry.path, reason: 'project-mismatch' })
      return false
    }
    return true
  })

  let wantedTopics
  if (nonEmptyString(topic)) {
    wantedTopics = topicEntries.filter((entry) => matchesTopic(entry, topic))
    if (wantedTopics.length === 0) {
      pack.gaps.push({
        code: 'missingIndex',
        step: 'master-index',
        path: masterResult.path ?? null,
        message: `主索引中没有与主题匹配的索引：${topic}`,
      })
      return false
    }
  } else {
    wantedTopics = topicEntries
  }

  if (wantedTopics.length === 0) {
    pack.gaps.push({
      code: 'missingIndex',
      step: 'master-index',
      path: masterResult.path ?? null,
      message: '主索引中没有与当前项目匹配的主题索引',
    })
    return false
  }

  const selected = wantedTopics.slice(0, pack.limits.maxTopics)
  for (const entry of wantedTopics.slice(pack.limits.maxTopics)) {
    pack.omittedTopics.push({ title: entry.title, path: entry.path, reason: 'topic-limit' })
    pack.truncated = true
  }

  // 4. 主题索引 → 收集候选条目（先做项目隔离，再套上限，避免无谓读取）。
  const candidates = []
  let readableTopics = 0
  for (const entry of selected) {
    const result = await callSource(source, 'readTopicIndex', { topic: entry.title, path: entry.path }, '主题索引')
    const indexPath = result.path ?? entry.path ?? null
    if (result.ok !== true) {
      const code = result.code === 'missingIndex' ? 'missingIndex' : 'parseError'
      pack.gaps.push({ code, step: 'topic-index', path: indexPath, message: result.message ?? '主题索引不可读' })
      recordTrace(pack, {
        step: 'topic-index',
        path: indexPath,
        readAt: result.readAt ?? null,
        outcome: code === 'missingIndex' ? 'missing' : 'parse-error',
        title: entry.title,
      })
      continue
    }
    const parsed = parseMarkdownIndex(result.content)
    if (!parsed.ok) {
      pack.gaps.push({ code: 'parseError', step: 'topic-index', path: indexPath, message: parsed.message })
      recordTrace(pack, {
        step: 'topic-index',
        path: indexPath,
        readAt: result.readAt ?? null,
        outcome: 'parse-error',
        title: entry.title,
      })
      continue
    }
    readableTopics += 1
    recordTrace(pack, {
      step: 'topic-index',
      path: indexPath,
      readAt: result.readAt ?? null,
      outcome: 'read',
      title: parsed.title ?? entry.title,
    })
    pack.selectedTopics.push({ title: parsed.title ?? entry.title, path: indexPath })
    for (const item of parsed.entries) {
      if (item.scope === 'other') {
        pack.omitted.push(omitReasonItem(item, 'scope-unknown'))
        continue
      }
      if (item.scope === 'project' && !matchesProject(item.project, workspace)) {
        pack.omitted.push(omitReasonItem(item, 'project-mismatch'))
        continue
      }
      candidates.push({ ...item, sourcePath: indexPath })
    }
  }

  if (readableTopics === 0) return false

  // 5. 上限：条数与字符数；超出部分明确截断。
  let chars = 0
  for (const candidate of candidates) {
    if (pack.entries.length >= pack.limits.maxEntries) {
      pack.omitted.push(omitReasonItem(candidate, 'entry-limit'))
      pack.truncated = true
      continue
    }
    const summary = truncateSummary(candidate.summary, pack.limits.maxSummaryChars)
    if (summary !== '' && chars + summary.length > pack.limits.maxChars) {
      pack.omitted.push(omitReasonItem(candidate, 'char-limit'))
      pack.truncated = true
      continue
    }
    chars += summary.length

    const id = `k${pack.entries.length + 1}`
    const entry = {
      id,
      scope: candidate.scope,
      project: candidate.scope === 'project' ? candidate.project : null,
      title: candidate.title,
      path: null,
      sourcePath: candidate.sourcePath,
      summary,
      chars: summary.length,
      read: false,
      readAt: null,
    }
    const article = await callSource(source, 'readArticle', candidate.path, '文章')
    if (article.ok === true) {
      entry.path = article.path ?? candidate.path
      entry.read = true
      entry.readAt = article.readAt ?? null
      recordTrace(pack, { step: 'article', path: entry.path, readAt: entry.readAt, outcome: 'read', title: candidate.title })
    } else {
      entry.path = article.path ?? candidate.path
      const code = article.code === 'missingArticle' ? 'missingArticle' : 'parseError'
      pack.gaps.push({ code, step: 'article', path: entry.path, message: article.message ?? '文章不可读' })
      recordTrace(pack, {
        step: 'article',
        path: entry.path,
        readAt: null,
        outcome: code === 'missingArticle' ? 'missing' : 'parse-error',
        title: candidate.title,
      })
    }
    pack.entries.push(entry)
    pack.groups[candidate.scope === 'project' ? 'project' : 'global'].push(id)
  }
  return true
}
