/**
 * 结构化报告解析：中枢只接收执行/审查会话最后一条消息里的 JSON 结论，
 * 提取摘要、发现与证据引用；完整转录不进入存储。
 *
 * 三种报告：
 * - 分析报告：{ kind:'analysis', summary, findings, evidence[] }
 * - 实施报告：{ kind:'implementation', summary, changes[], verification[], unverified[] }
 * - 审查结论：{ kind:'review', verdict:'passed'|'blocked', summary, blocking[], scopeExpansion?, unverified?[] }
 */
import { isAbsolute } from 'node:path'

const MAX_SUMMARY = 4000
const MAX_FINDINGS = 20
const MAX_FINDING_LENGTH = 500
const MAX_EVIDENCE = 50
const MAX_QUOTE = 1000
const MAX_CHANGES = 100
const MAX_VERIFICATION = 20

const fencePattern = /```(?:json)?\s*([\s\S]*?)```/gi

function extractJsonCandidates(text) {
  const candidates = []
  let match
  fencePattern.lastIndex = 0
  while ((match = fencePattern.exec(text)) !== null) {
    const body = match[1].trim()
    if (body !== '') candidates.push(body)
  }
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) candidates.push(trimmed)
  if (candidates.length === 0) {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1))
  }
  return candidates
}

/** 提取文本中的所有 JSON 对象候选（供报告、补充回执与提问共用的解析基础）。 */
export function parseJsonObjects(text) {
  if (typeof text !== 'string' || text.trim() === '') return []
  const objects = []
  for (const candidate of extractJsonCandidates(text)) {
    try {
      const value = JSON.parse(candidate)
      if (value && typeof value === 'object' && !Array.isArray(value)) objects.push(value)
    } catch {
      // 不是完整 JSON 的报告片段直接跳过；调用方会得到“无法解析”。
    }
  }
  return objects
}

function truncate(value, limit) {
  const text = String(value).trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/**
 * 规范化工作区相对路径（证据引用与修改范围共用）：拒绝绝对路径与 `..` 逃逸。
 * @param {unknown} rawPath
 * @returns {{ path: string } | { error: string }}
 */
export function normalizeWorkspaceRelativePath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return { error: 'path-missing' }
  const raw = rawPath.trim()
  const normalized = raw.replace(/\\/g, '/')
  if (isAbsolute(raw) || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('/')) {
    return { error: 'path-not-relative' }
  }
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '..' || segment === '')) return { error: 'path-escapes-workspace' }
  return { path: segments.join('/') }
}

function normalizePath(rawPath) {
  return normalizeWorkspaceRelativePath(rawPath)
}

/**
 * @param {unknown} list
 * @returns {{ ok: true, evidence: object[] } | { ok: false, code: string, message: string, details?: object }}
 */
export function normalizeEvidence(list) {
  if (list === undefined || list === null) return { ok: true, evidence: [] }
  if (!Array.isArray(list)) {
    return { ok: false, code: 'invalid-evidence', message: 'evidence 必须是数组' }
  }
  if (list.length > MAX_EVIDENCE) {
    return { ok: false, code: 'invalid-evidence', message: `证据引用过多（上限 ${MAX_EVIDENCE} 条）` }
  }
  const evidence = []
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, code: 'invalid-evidence', message: `第 ${index + 1} 条证据不是对象`, details: { index } }
    }
    const resolved = normalizePath(item.path)
    if (resolved.error) {
      return {
        ok: false,
        code: 'invalid-evidence',
        message: `第 ${index + 1} 条证据路径不合法（${resolved.error}）`,
        details: { index, path: item.path ?? null },
      }
    }
    const entry = { path: resolved.path }
    if (item.lineStart !== undefined && item.lineStart !== null) {
      if (!Number.isInteger(item.lineStart) || item.lineStart < 1) {
        return { ok: false, code: 'invalid-evidence', message: `第 ${index + 1} 条证据行号不合法`, details: { index } }
      }
      entry.lineStart = item.lineStart
    }
    if (item.lineEnd !== undefined && item.lineEnd !== null) {
      if (!Number.isInteger(item.lineEnd) || item.lineEnd < 1) {
        return { ok: false, code: 'invalid-evidence', message: `第 ${index + 1} 条证据行号不合法`, details: { index } }
      }
      entry.lineEnd = item.lineEnd
    }
    if (entry.lineStart !== undefined && entry.lineEnd !== undefined && entry.lineEnd < entry.lineStart) {
      return { ok: false, code: 'invalid-evidence', message: `第 ${index + 1} 条证据行号区间倒置`, details: { index } }
    }
    if (item.quote !== undefined && item.quote !== null) {
      if (typeof item.quote !== 'string') {
        return { ok: false, code: 'invalid-evidence', message: `第 ${index + 1} 条证据引用不是字符串`, details: { index } }
      }
      entry.quote = truncate(item.quote, MAX_QUOTE)
    }
    if (item.note !== undefined && item.note !== null && typeof item.note === 'string') {
      entry.note = truncate(item.note, MAX_FINDING_LENGTH)
    }
    evidence.push(entry)
  }
  return { ok: true, evidence }
}

/** 只读尝试上出现写结果：属于边界违例，不是普通报告解析失败。 */
function detectImplementationClaim(value) {
  if (!value || typeof value !== 'object') return null
  if (value.kind === 'implementation' || value.kind === 'changes') return '报告声明为实施结果'
  if (value.writes === true) return '报告声明执行了写入'
  for (const key of ['changedFiles', 'modifiedFiles', 'createdFiles', 'deletedFiles']) {
    const list = value[key]
    if (Array.isArray(list) && list.length > 0) return `报告包含 ${key}`
  }
  return null
}

/**
 * @param {string} text
 * @returns {{ ok: true, report: object } | { ok: false, code: string, message: string, details?: object }}
 */
export function parseAnalysisReport(text) {
  const objects = parseJsonObjects(text)
  if (objects.length === 0) {
    return { ok: false, code: 'report-unstructured', message: '执行会话没有输出结构化分析报告（JSON 代码块）' }
  }
  let selected = objects.find((value) => value.kind === 'analysis')
  if (!selected) selected = objects.find((value) => value.kind === undefined && value.verdict === undefined)
  if (!selected) {
    return { ok: false, code: 'report-unstructured', message: '执行会话输出的 JSON 不是分析报告（缺少 kind:analysis）' }
  }
  const implementationClaim = detectImplementationClaim(selected)
  if (implementationClaim) {
    return {
      ok: false,
      code: 'read-only-violation',
      message: `只读尝试的报告声称产生了写结果：${implementationClaim}`,
      details: { claim: implementationClaim },
    }
  }
  const summary = typeof selected.summary === 'string' ? selected.summary.trim() : ''
  if (summary === '') {
    return { ok: false, code: 'report-unstructured', message: '分析报告缺少 summary' }
  }
  const evidenceResult = normalizeEvidence(selected.evidence)
  if (!evidenceResult.ok) return evidenceResult

  const findings = []
  if (selected.findings !== undefined && selected.findings !== null) {
    if (!Array.isArray(selected.findings)) {
      return { ok: false, code: 'report-unstructured', message: '分析报告 findings 必须是数组' }
    }
    for (const finding of selected.findings.slice(0, MAX_FINDINGS)) {
      if (typeof finding === 'string' && finding.trim() !== '') findings.push(truncate(finding, MAX_FINDING_LENGTH))
    }
  }
  return {
    ok: true,
    report: {
      kind: 'analysis',
      summary: truncate(summary, MAX_SUMMARY),
      findings,
      evidence: evidenceResult.evidence,
    },
  }
}

/**
 * 实施报告（执行自报）：中枢只保留摘要、改动路径、验证引用与执行者自己声明的未验证项。
 * 它不是验收证据：审查会话会再读取实际差异核对。
 * @param {string} text
 * @returns {{ ok: true, report: object } | { ok: false, code: string, message: string }}
 */
export function parseImplementationReport(text) {
  const objects = parseJsonObjects(text)
  if (objects.length === 0) {
    return {
      ok: false,
      code: 'implementation-report-unstructured',
      message: '执行会话没有输出结构化实施报告（JSON 代码块）',
    }
  }
  let selected = objects.find((value) => value.kind === 'implementation')
  if (!selected) {
    selected = objects.find(
      (value) =>
        value.kind === undefined &&
        typeof value.summary === 'string' &&
        (Array.isArray(value.changes) || Array.isArray(value.verification)),
    )
  }
  if (!selected) {
    return {
      ok: false,
      code: 'implementation-report-unstructured',
      message: '执行会话输出的 JSON 不是实施报告（缺少 kind:implementation / changes）',
    }
  }
  const summary = typeof selected.summary === 'string' ? selected.summary.trim() : ''
  if (summary === '') {
    return { ok: false, code: 'implementation-report-unstructured', message: '实施报告缺少 summary' }
  }

  const declaredUnverified = []
  const changes = []
  if (selected.changes !== undefined && selected.changes !== null) {
    if (!Array.isArray(selected.changes)) {
      return { ok: false, code: 'implementation-report-invalid', message: '实施报告 changes 必须是数组' }
    }
    for (const item of selected.changes.slice(0, MAX_CHANGES)) {
      const rawPath = typeof item === 'string' ? item : item?.path
      const resolved = normalizePath(rawPath)
      if (resolved.error) {
        declaredUnverified.push(`无法定位的改动路径（${resolved.error}）：${String(rawPath ?? '')}`)
        continue
      }
      const entry = { path: resolved.path }
      if (item && typeof item === 'object' && typeof item.note === 'string' && item.note.trim() !== '') {
        entry.note = truncate(item.note, MAX_FINDING_LENGTH)
      }
      changes.push(entry)
    }
  }

  const verification = []
  if (selected.verification !== undefined && selected.verification !== null) {
    if (!Array.isArray(selected.verification)) {
      return { ok: false, code: 'implementation-report-invalid', message: '实施报告 verification 必须是数组' }
    }
    for (const item of selected.verification.slice(0, MAX_VERIFICATION)) {
      if (typeof item === 'string' && item.trim() !== '') {
        verification.push({ command: truncate(item, MAX_FINDING_LENGTH), result: null, outputRef: null })
        continue
      }
      if (!item || typeof item !== 'object' || typeof item.command !== 'string' || item.command.trim() === '') continue
      verification.push({
        command: truncate(item.command, MAX_FINDING_LENGTH),
        result: typeof item.result === 'string' ? truncate(item.result, MAX_FINDING_LENGTH) : null,
        outputRef: typeof item.outputRef === 'string' ? truncate(item.outputRef, MAX_FINDING_LENGTH) : null,
      })
    }
  }

  if (selected.unverified !== undefined && selected.unverified !== null) {
    if (!Array.isArray(selected.unverified)) {
      return { ok: false, code: 'implementation-report-invalid', message: '实施报告 unverified 必须是数组' }
    }
    for (const item of selected.unverified.slice(0, MAX_VERIFICATION)) {
      if (typeof item === 'string' && item.trim() !== '') declaredUnverified.push(truncate(item, MAX_FINDING_LENGTH))
    }
  }

  const evidenceResult = normalizeEvidence(selected.evidence)
  if (!evidenceResult.ok) return evidenceResult

  return {
    ok: true,
    report: {
      kind: 'implementation',
      summary: truncate(summary, MAX_SUMMARY),
      changes,
      verification,
      declaredUnverified,
      evidence: evidenceResult.evidence,
    },
  }
}

function normalizeBlocking(list) {
  if (!Array.isArray(list)) return []
  const blocking = []
  for (const item of list.slice(0, MAX_FINDINGS)) {
    if (typeof item === 'string' && item.trim() !== '') {
      blocking.push({ issue: truncate(item, MAX_FINDING_LENGTH), evidence: [] })
      continue
    }
    if (item && typeof item === 'object' && typeof item.issue === 'string' && item.issue.trim() !== '') {
      const evidence = Array.isArray(item.evidence)
        ? item.evidence.filter((path) => typeof path === 'string' && path.trim() !== '').slice(0, MAX_EVIDENCE)
        : []
      blocking.push({ issue: truncate(item.issue, MAX_FINDING_LENGTH), evidence })
    }
  }
  return blocking
}

/**
 * @param {string} text
 * @returns {{ ok: true, verdict: object } | { ok: false, code: string, message: string, details?: object }}
 */
export function parseReviewVerdict(text) {
  const objects = parseJsonObjects(text)
  const selected = objects.find((value) => typeof value.verdict === 'string')
  if (!selected) {
    return { ok: false, code: 'review-unstructured', message: '审查会话没有输出结构化审查结论（verdict）' }
  }
  // 审查会话是只读上下文：报告声称产生写结果即边界违例，不能解释为通过。
  const writeClaim = detectImplementationClaim(selected)
  if (writeClaim) {
    return {
      ok: false,
      code: 'review-write-violation',
      message: `审查报告声称修改了实现代码：${writeClaim}`,
      details: { claim: writeClaim },
    }
  }
  const verdict = selected.verdict.trim().toLowerCase()
  if (verdict !== 'passed' && verdict !== 'blocked') {
    return { ok: false, code: 'review-verdict-invalid', message: `审查结论只能是 passed 或 blocked：${selected.verdict}` }
  }
  const blocking = normalizeBlocking(selected.blocking)
  if (verdict === 'passed' && blocking.length > 0) {
    return {
      ok: false,
      code: 'review-verdict-inconsistent',
      message: '审查结论为 passed 但仍有阻断项；不解释为通过',
      details: { blockingCount: blocking.length },
    }
  }
  const scopeExpansion =
    selected.scopeExpansion === true ||
    (Array.isArray(selected.blocking) &&
      selected.blocking.some(
        (item) =>
          item &&
          typeof item === 'object' &&
          (item.scopeExpansion === true ||
            item.requiresScopeExpansion === true ||
            item.needsScopeExpansion === true),
      ))
  const unverified = Array.isArray(selected.unverified)
    ? selected.unverified
        .filter((item) => typeof item === 'string' && item.trim() !== '')
        .slice(0, MAX_VERIFICATION)
        .map((item) => truncate(item, MAX_FINDING_LENGTH))
    : []
  const summary = typeof selected.summary === 'string' ? truncate(selected.summary, MAX_SUMMARY) : ''
  return {
    ok: true,
    verdict: {
      kind: 'review',
      verdict,
      summary,
      blocking,
      scopeExpansion,
      unverified,
    },
  }
}
