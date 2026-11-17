/**
 * 知识复用效果记录（票 24）。
 *
 * 效果是**标注事实**，不是由文件数/文章数推导出来的指标：用户或审查结果显式标注
 * 「本次是否减少同类遗漏 / 是否被纠正」，带证据引用；没有证据就只能是 `unknown`。
 *
 * 记录挂在任务上（`task.knowledgeEffectIds`）并追加到 `knowledgeEffects` 表：
 * - 不改任务业务状态、不改 `task.updatedAt`（它不是状态迁移）；
 * - 非 `unknown` 结论必须给出证据引用（`evidence[]`），否则拒绝——不伪造收益；
 * - 可关联知识维护记录（`maintenanceIds[]`），让「复用来源 ↔ 维护记录」可相互追溯。
 *
 * 本模块只做纯校验/视图转换，不碰存储与会话。
 */
import { ValidationError } from './errors.js'

export const KNOWLEDGE_EFFECT_VERSION = 1
export const KNOWLEDGE_EFFECT_KIND = 'knowledge-effect'

export const KNOWLEDGE_EFFECT_OUTCOMES = Object.freeze(['reduced-omission', 'not-reduced', 'unknown'])
export const KNOWLEDGE_EFFECT_SOURCES = Object.freeze(['user', 'review'])

const MAX_NOTE = 1000
const MAX_EVIDENCE = 20
const MAX_EVIDENCE_ITEM = 240

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

function fieldError(code, message, field) {
  return new ValidationError(code, message, { details: { field } })
}

function truncate(value, limit) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function normalizeStringList(value, { field, code, max, maxItem }) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw fieldError(code, `${field} 必须是字符串数组`, field)
  }
  const list = []
  for (const item of value) {
    if (!nonEmptyString(item)) {
      throw fieldError(code, `${field} 只能包含非空字符串引用`, field)
    }
    const text = truncate(item, maxItem)
    if (!list.includes(text)) list.push(text)
    if (list.length >= max) break
  }
  return list
}

/**
 * 校验并归一化一条效果标注（不读存储、不判任务是否存在）。
 *
 * 语义：
 * - `outcome`：`reduced-omission`（减少了同类遗漏）/ `not-reduced`（没有减少或无法归因）/
 *   `unknown`（默认，没有证据）；
 * - `corrected`：本次结果是否被纠正（`true` / `false` / `null` 未知）；
 * - `source`：`user`（用户标注）或 `review`（审查结果标注）；
 * - 非 `unknown` 结论必须带 `evidence[]`（如 `review:<id>`、`history:<id>`、`report:<id>`）。
 *
 * @param {object} input
 * @returns {object} 持久化用的效果记录（不含 id / at）
 */
export function normalizeKnowledgeEffect(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fieldError('knowledge-effect-invalid', '效果记录必须是 JSON 对象', 'effect')
  }
  if (!nonEmptyString(input.taskId)) {
    throw fieldError('knowledge-effect-task-id-required', '效果记录缺少 taskId', 'taskId')
  }
  const source = nonEmptyString(input.source) ? input.source.trim() : 'user'
  if (!KNOWLEDGE_EFFECT_SOURCES.includes(source)) {
    throw fieldError(
      'knowledge-effect-source-invalid',
      `不支持的效果来源：${source}`,
      'source',
    )
  }
  const outcome = nonEmptyString(input.outcome) ? input.outcome.trim() : 'unknown'
  if (!KNOWLEDGE_EFFECT_OUTCOMES.includes(outcome)) {
    throw fieldError(
      'knowledge-effect-outcome-invalid',
      `不支持的效果结论：${outcome}（应为 reduced-omission / not-reduced / unknown）`,
      'outcome',
    )
  }
  let corrected = null
  if (input.corrected !== undefined && input.corrected !== null) {
    if (typeof input.corrected !== 'boolean') {
      throw fieldError('knowledge-effect-corrected-invalid', 'corrected 必须是布尔值或 null', 'corrected')
    }
    corrected = input.corrected
  }
  const evidence = normalizeStringList(input.evidence, {
    field: 'evidence',
    code: 'knowledge-effect-evidence-invalid',
    max: MAX_EVIDENCE,
    maxItem: MAX_EVIDENCE_ITEM,
  })
  if (outcome !== 'unknown' && evidence.length === 0) {
    throw fieldError(
      'knowledge-effect-evidence-required',
      '非 unknown 的效果结论必须给出证据引用；没有证据时请标注 unknown',
      'evidence',
    )
  }
  const maintenanceIds = normalizeStringList(input.maintenanceIds, {
    field: 'maintenanceIds',
    code: 'knowledge-effect-maintenance-invalid',
    max: 20,
    maxItem: 200,
  })
  return {
    version: KNOWLEDGE_EFFECT_VERSION,
    kind: KNOWLEDGE_EFFECT_KIND,
    taskId: input.taskId.trim(),
    by: nonEmptyString(input.by) ? input.by.trim() : 'user',
    source,
    outcome,
    corrected,
    evidence,
    maintenanceIds,
    note: truncate(input.note, MAX_NOTE),
  }
}

/** 单条效果记录视图（不含任何知识正文）。 */
export function knowledgeEffectView(record) {
  if (!record || typeof record !== 'object') return null
  return {
    id: record.id ?? null,
    taskId: record.taskId ?? null,
    version: record.version ?? KNOWLEDGE_EFFECT_VERSION,
    kind: record.kind ?? KNOWLEDGE_EFFECT_KIND,
    by: record.by ?? 'user',
    source: record.source ?? 'user',
    outcome: record.outcome ?? 'unknown',
    corrected: typeof record.corrected === 'boolean' ? record.corrected : null,
    evidence: Array.isArray(record.evidence) ? [...record.evidence] : [],
    maintenanceIds: Array.isArray(record.maintenanceIds) ? [...record.maintenanceIds] : [],
    note: record.note ?? null,
    at: record.at ?? null,
  }
}

/**
 * 任务的效果记录汇总：最新一条、全部记录、是否已有可评估结论。
 * 没有记录时 `status='unknown'` 并说明「收益未知」。
 * @param {object} state
 * @param {object | null} task
 */
export function collectTaskKnowledgeEffects(state, task) {
  const ids = Array.isArray(task?.knowledgeEffectIds) ? task.knowledgeEffectIds : []
  const records = ids
    .map((id) => state?.knowledgeEffects?.[id] ?? null)
    .filter(Boolean)
    .map(knowledgeEffectView)
  const latest = records.at(-1) ?? null
  const evaluated = records.some((record) => record.outcome !== 'unknown')
  return {
    taskId: task?.id ?? null,
    latest,
    records,
    evaluated,
    status: evaluated ? 'recorded' : 'unknown',
    note:
      records.length === 0
        ? '暂无效果记录：收益未知（不以新增/引用文章数代替收益）。'
        : evaluated
          ? null
          : '效果记录明确为 unknown：没有证据，不宣称减少同类遗漏。',
  }
}
