/**
 * 复盘草稿的纯函数（票 22）。
 *
 * 复盘只依据**不可变报告事件与审查结论**（`reports` / `reviews` / 实施审查轮次）与
 * 用户验收事实；不接收完整会话转录。草稿区分三层：
 * - `confirmedResults`：可确认结果（来自报告与审查结论的事实）；
 * - `causalHypotheses`：原因假设（推测，明确标注为假设）；
 * - `reusableCandidates`：可复用候选（知识提炼，政策可读时才保留）。
 *
 * 政策不可读时（`knowledge.status !== 'grounded'`）按契约 §5 降级：
 * 暂停知识提炼，丢弃原因假设与可复用候选（只保留计数），草稿标注
 * 「无知识依据，不可作为知识候选」；执行事实、审查结论与缺口说明照常保留。
 *
 * 本模块不触碰存储、会话或文件系统，便于单测与复用。
 */
import { createHash } from 'node:crypto'
import { parseJsonObjects } from './report-parser.js'

export const RETROSPECTIVE_DRAFT_VERSION = 1

const MAX_ITEMS = 12
const MAX_TEXT = 300
const MAX_GAPS = 10
const MAX_REF = 120

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

function truncate(value, limit = MAX_TEXT) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return ''
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function normalizeRef(value) {
  if (!nonEmptyString(value)) return null
  return truncate(value, MAX_REF)
}

function uniqueGaps(gaps) {
  const seen = new Set()
  const list = []
  for (const gap of gaps) {
    if (!gap || typeof gap !== 'object' || !nonEmptyString(gap.code)) continue
    const key = `${gap.code}:${String(gap.message ?? '')}`
    if (seen.has(key)) continue
    seen.add(key)
    list.push({
      code: gap.code.trim(),
      message: truncate(gap.message ?? '', 400),
      path: nonEmptyString(gap.path) ? gap.path : null,
    })
    if (list.length >= MAX_GAPS) break
  }
  return list
}

/**
 * 依据不可变事实构建复盘输入（只有引用与摘要，不含转录、正文或完整日志）。
 * @param {{ task: object, reports?: object[], reviews?: object[], implementationReview?: object | null }} input
 */
export function buildRetrospectiveFacts({ task, reports = [], reviews = [], implementationReview = null } = {}) {
  const facts = []
  for (const report of reports) {
    if (!report || !nonEmptyString(report.id)) continue
    facts.push({
      ref: `report:${report.id}`,
      type: 'report',
      kind: report.kind ?? null,
      summary: truncate(report.summary, 400),
      findings: (Array.isArray(report.findings) ? report.findings : []).slice(0, 8).map((item) => truncate(item, 200)),
      evidence: (Array.isArray(report.evidence) ? report.evidence : []).slice(0, 8).map((item) => ({
        path: item?.path ?? null,
        lineStart: Number.isInteger(item?.lineStart) ? item.lineStart : null,
        lineEnd: Number.isInteger(item?.lineEnd) ? item.lineEnd : null,
      })),
    })
  }
  for (const review of reviews) {
    if (!review || !nonEmptyString(review.id)) continue
    facts.push({
      ref: `review:${review.id}`,
      type: 'review',
      phase: review.phase ?? null,
      round: review.round ?? null,
      verdict: review.verdict ?? null,
      summary: truncate(review.summary, 400),
      blocking: (Array.isArray(review.blocking) ? review.blocking : []).slice(0, 8).map((item) => ({
        issue: truncate(item?.issue ?? '', 200),
        evidence: (Array.isArray(item?.evidence) ? item.evidence : []).slice(0, 5).map((path) => truncate(path, 200)),
      })),
      unverified: (Array.isArray(review.unverified) ? review.unverified : []).slice(0, 8).map((item) => truncate(item, 200)),
    })
  }
  for (const round of implementationReview?.rounds ?? []) {
    if (!round || !nonEmptyString(round.executionAttemptId)) continue
    facts.push({
      ref: `implementation:${round.executionAttemptId}`,
      type: 'implementation',
      round: round.round ?? null,
      selfReport: {
        status: round.selfReport?.status ?? null,
        summary: truncate(round.selfReport?.summary, 400),
        changeCount: (Array.isArray(round.selfReport?.changes) ? round.selfReport.changes : []).length,
        verificationCount: (Array.isArray(round.selfReport?.verification) ? round.selfReport.verification : []).length,
      },
      objectiveVerification: {
        status: round.objectiveVerification?.status ?? null,
        fileCount: (Array.isArray(round.objectiveVerification?.files) ? round.objectiveVerification.files : []).length,
      },
      unverified: (Array.isArray(round.unverified) ? round.unverified : []).slice(0, 8).map((item) => item?.code ?? null),
    })
  }
  if (task?.decision && nonEmptyString(task.decision.kind)) {
    facts.push({
      ref: `acceptance:${task.id}`,
      type: 'acceptance',
      kind: task.decision.kind,
      by: task.decision.by ?? null,
      note: truncate(task.decision.note, 300),
    })
  }
  return {
    version: RETROSPECTIVE_DRAFT_VERSION,
    task: {
      id: task?.id ?? null,
      title: task?.title ?? null,
      intent: task?.intent ?? null,
      status: task?.status ?? null,
    },
    facts,
    refs: facts.map((fact) => fact.ref),
  }
}

function normalizeSection(list, section, { withRef = false, withBasis = false, withScope = false } = {}) {
  if (list === undefined || list === null) return []
  if (!Array.isArray(list)) {
    return { error: { code: 'retrospective-invalid', message: `${section} 必须是数组` } }
  }
  const entries = []
  for (const item of list) {
    if (entries.length >= MAX_ITEMS) break
    if (typeof item === 'string') {
      const text = truncate(item)
      if (text === '') continue
      entries.push({ text })
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const text = truncate(item.text ?? item.result ?? item.summary)
    if (text === '') continue
    const entry = { text }
    if (withRef) entry.ref = normalizeRef(item.ref ?? item.sourceRef)
    if (withBasis) entry.basis = truncate(item.basis ?? item.reason, 200) || null
    if (withScope) entry.scope = item.scope === 'project' ? 'project' : 'global'
    entries.push(entry)
  }
  return entries
}

/**
 * 解析复盘会话输出：只接受结构化 JSON（`kind:'retrospective'`），不推断结论。
 * @param {string} text
 * @returns {{ ok: true, draft: object } | { ok: false, code: string, message: string }}
 */
export function parseRetrospectiveDraft(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, code: 'retrospective-unstructured', message: '复盘会话没有输出内容' }
  }
  const objects = parseJsonObjects(text)
  const selected =
    objects.find((value) => value.kind === 'retrospective') ??
    objects.find(
      (value) =>
        Array.isArray(value.confirmedResults) ||
        Array.isArray(value.causalHypotheses) ||
        Array.isArray(value.reusableCandidates),
    )
  if (!selected) {
    return {
      ok: false,
      code: 'retrospective-unstructured',
      message: '复盘会话没有输出结构化复盘草稿（缺少 kind:retrospective）',
    }
  }
  const confirmedResults = normalizeSection(selected.confirmedResults, 'confirmedResults', { withRef: true })
  if (confirmedResults.error) return { ok: false, ...confirmedResults.error }
  const causalHypotheses = normalizeSection(selected.causalHypotheses, 'causalHypotheses', { withBasis: true })
  if (causalHypotheses.error) return { ok: false, ...causalHypotheses.error }
  const reusableCandidates = normalizeSection(selected.reusableCandidates, 'reusableCandidates', {
    withRef: true,
    withScope: true,
  })
  if (reusableCandidates.error) return { ok: false, ...reusableCandidates.error }
  const gaps = Array.isArray(selected.gaps)
    ? selected.gaps.filter((item) => typeof item === 'string' && item.trim() !== '').slice(0, MAX_GAPS)
    : []
  return {
    ok: true,
    draft: {
      confirmedResults,
      causalHypotheses,
      reusableCandidates,
      gaps: gaps.map((item) => truncate(item, 400)),
    },
  }
}

/**
 * 草稿内容哈希：用户确认时记录的就是这个哈希（只覆盖草稿内容与知识依据状态）。
 */
export function retrospectiveContentHash({ sections, knowledge, note }) {
  const payload = {
    version: RETROSPECTIVE_DRAFT_VERSION,
    confirmedResults: (sections?.confirmedResults ?? []).map((item) => item.text),
    causalHypotheses: (sections?.causalHypotheses ?? []).map((item) => item.text),
    reusableCandidates: (sections?.reusableCandidates ?? []).map((item) => item.text),
    knowledge: {
      status: knowledge?.status ?? 'degraded',
      policyPath: knowledge?.policy?.path ?? null,
    },
    note: note ?? null,
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

/** 规范化知识政策读取结果（缺省即降级）。 */
export function normalizeKnowledgeBasis(value) {
  if (!value || typeof value !== 'object') {
    return {
      status: 'degraded',
      policy: null,
      gaps: [{ code: 'missingPolicy', message: '未接入知识源，知识政策不可读', path: null }],
    }
  }
  const status = value.status === 'grounded' ? 'grounded' : 'degraded'
  return {
    status,
    policy: status === 'grounded' && value.policy ? { ...value.policy } : null,
    gaps: Array.isArray(value.gaps) ? uniqueGaps(value.gaps) : [],
  }
}

/**
 * 把解析出的草稿与知识依据合成为持久复盘记录（含降级过滤、引用校验与内容哈希）。
 * @param {{ taskId: string, eventKey: string, trigger: string, parsed: object, knowledge: object,
 *   knownRefs?: string[], source?: object | null, generatedAt: string }} input
 */
export function composeRetrospectiveRecord({
  taskId,
  eventKey,
  trigger,
  parsed,
  knowledge,
  knownRefs = [],
  source = null,
  generatedAt,
} = {}) {
  const basis = normalizeKnowledgeBasis(knowledge)
  const known = new Set(Array.isArray(knownRefs) ? knownRefs : [])
  const gaps = []
  const sections = {
    confirmedResults: (parsed?.confirmedResults ?? []).map((item) => ({ ...item })),
    causalHypotheses: (parsed?.causalHypotheses ?? []).map((item) => ({ ...item })),
    reusableCandidates: (parsed?.reusableCandidates ?? []).map((item) => ({ ...item })),
  }
  for (const section of ['confirmedResults', 'reusableCandidates']) {
    for (const entry of sections[section]) {
      if (entry.ref && !known.has(entry.ref)) {
        entry.refVerified = false
        gaps.push({ code: 'unverified-ref', message: `复盘条目引用了未提供的引用：${entry.ref}`, path: null })
      } else if (entry.ref) {
        entry.refVerified = true
      }
    }
  }
  for (const gap of basis.gaps) gaps.push({ ...gap })
  for (const text of parsed?.gaps ?? []) gaps.push({ code: 'reported-gap', message: text, path: null })

  const degraded = basis.status !== 'grounded'
  let note = null
  let pausedExtraction = null
  if (degraded) {
    pausedExtraction = {
      causalHypotheses: sections.causalHypotheses.length,
      reusableCandidates: sections.reusableCandidates.length,
    }
    sections.causalHypotheses = []
    sections.reusableCandidates = []
    gaps.unshift({ code: 'knowledgePolicyUnavailable', message: '知识政策不可读，已暂停知识提炼', path: null })
    note = '无知识依据，不可作为知识候选：知识政策不可读，已暂停知识提炼；仅保留执行事实、审查结论与缺口说明。'
  }
  const normalizedGaps = uniqueGaps(gaps)
  const contentHash = retrospectiveContentHash({ sections, knowledge: basis, note })
  return {
    taskId,
    eventKey,
    trigger,
    version: RETROSPECTIVE_DRAFT_VERSION,
    generatedAt,
    source: source ? { ...source } : null,
    knowledge: basis,
    sections,
    gaps: normalizedGaps,
    note,
    pausedExtraction,
    contentHash,
  }
}

/** 任务视图里的复盘摘要：草稿、知识依据、确认状态与失败原因；不含转录。 */
export function retrospectiveView(record) {
  if (!record || typeof record !== 'object') return null
  return {
    id: record.id,
    taskId: record.taskId ?? null,
    eventKey: record.eventKey ?? record.id ?? null,
    trigger: record.trigger ?? null,
    phase: record.phase ?? null,
    round: record.round ?? null,
    status: record.status ?? null,
    createdAt: record.createdAt ?? null,
    updatedAt: record.updatedAt ?? null,
    queuedAt: record.queuedAt ?? null,
    dispatchedAt: record.dispatchedAt ?? null,
    readyAt: record.readyAt ?? null,
    attemptId: record.attemptId ?? null,
    sessionId: record.sessionId ?? null,
    sandboxMode: record.sandboxMode ?? null,
    factRefs: Array.isArray(record.factRefs) ? [...record.factRefs] : [],
    knowledge: record.knowledge ?? null,
    note: record.note ?? null,
    contentHash: record.contentHash ?? null,
    sections: record.sections ? { ...record.sections } : null,
    gaps: (record.gaps ?? []).map((gap) => ({ ...gap })),
    pausedExtraction: record.pausedExtraction ?? null,
    error: record.error ?? null,
    confirmations: (record.confirmations ?? []).map((item) => ({ ...item })),
  }
}
