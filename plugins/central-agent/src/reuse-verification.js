/**
 * 知识复用验证与效果记录（票 24）。
 *
 * 两个互相独立的事实，不互相替代：
 *
 * 1. **复用证据（读取级）**：`buildReuseVerification` 把「一次已应用的知识维护」与
 *    「其后的派发知识使用事实」（`task.knowledgeUsage` / `subtask.knowledgeUsage`）交叉比对，
 *    输出「被维护文件 → 引用它的任务/尝试/时间」映射。比对基于**实际读取的文件路径**
 *    （文章条目或政策/索引读取）与使用事实的落盘时间，不猜内容、不比对正文。
 *    只有维护已应用、知识源可用、且确实存在后续任务引用时才 `reuseVerified=true`；
 *    维护未应用、没有后续引用、知识源不可用时一律不宣称复用成功。
 *
 * 2. **效果记录**：`normalizeKnowledgeEffect` 校验用户/审查结果对「是否减少同类遗漏 /
 *    是否被纠正」的标注。标注是任务事实，不改任务状态；没有证据时明确 `unknown`。
 *    收益只来自效果记录，绝不以「新增/引用文章数」代替。
 *
 * 本模块不做存储写入、不调用会话、不读写知识文件；查询是纯函数，便于单测。
 */
import { randomUUID } from 'node:crypto'
import { BadRequestError, NotFoundError, ValidationError } from './errors.js'
import { appendHistory } from './history.js'
import { collectTaskKnowledgeEffects, knowledgeEffectView, normalizeKnowledgeEffect } from './knowledge-effect.js'

export const REUSE_VERIFICATION_VERSION = 1

export const REUSE_CLAIM_REASONS = Object.freeze({
  VERIFIED: 'verified',
  NO_APPLIED_MAINTENANCE: 'no-applied-maintenance',
  MAINTENANCE_NOT_APPLIED: 'maintenance-not-applied',
  NO_SUBSEQUENT_REFERENCE: 'no-subsequent-reference',
  KNOWLEDGE_SOURCE_DEGRADED: 'knowledge-source-degraded',
})

export const KNOWLEDGE_SOURCE_DEGRADED = 'knowledge-source-degraded'

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

/** 归一化路径用于比对：分隔符统一、去掉 `./` 与尾斜杠、忽略大小写。 */
export function normalizeReusePath(value) {
  return String(value ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/** 使用事实里记录的路径是否指向被维护文件（绝对路径按后缀匹配相对维护文件）。 */
export function matchesMaintainedFile(modifiedFile, candidatePath) {
  const file = normalizeReusePath(modifiedFile)
  const candidate = normalizeReusePath(candidatePath)
  if (file === '' || candidate === '') return false
  return candidate === file || candidate.endsWith(`/${file}`)
}

function timeMs(value) {
  const parsed = Date.parse(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : null
}

function isAtOrAfter(value, reference) {
  if (reference === null || reference === undefined || reference === '') return true
  const a = timeMs(value)
  const b = timeMs(reference)
  if (a !== null && b !== null) return a >= b
  return String(value ?? '') >= String(reference)
}

function latestEffectForTask(state, taskId) {
  const task = state?.tasks?.[taskId] ?? null
  const ids = Array.isArray(task?.knowledgeEffectIds) ? task.knowledgeEffectIds : []
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    const record = state?.knowledgeEffects?.[ids[index]]
    if (record) return knowledgeEffectView(record)
  }
  return null
}

/**
 * 收集所有任务/子任务上的知识使用事实。
 * @param {object} state
 */
export function collectKnowledgeUsageFacts(state) {
  const facts = []
  for (const task of Object.values(state?.tasks ?? {})) {
    if (!task || typeof task !== 'object' || !task.knowledgeUsage) continue
    facts.push({
      taskId: task.id,
      taskTitle: task.title ?? null,
      taskStatus: task.status ?? null,
      subtaskId: null,
      subtaskStatus: null,
      attempt: state?.attempts?.[task.knowledgeUsage.attemptId] ?? null,
      usage: task.knowledgeUsage,
    })
  }
  for (const subtask of Object.values(state?.subtasks ?? {})) {
    if (!subtask || typeof subtask !== 'object' || !subtask.knowledgeUsage) continue
    const task = state?.tasks?.[subtask.taskId] ?? null
    facts.push({
      taskId: subtask.taskId,
      taskTitle: task?.title ?? null,
      taskStatus: task?.status ?? null,
      subtaskId: subtask.id,
      subtaskStatus: subtask.status ?? null,
      attempt: state?.attempts?.[subtask.knowledgeUsage.attemptId] ?? null,
      usage: subtask.knowledgeUsage,
    })
  }
  return facts
}

function emptyResult({ maintenance, now, knowledgeSource, reason, message }) {
  const connected = knowledgeSource?.connected === true
  return {
    version: REUSE_VERIFICATION_VERSION,
    generatedAt: now ?? null,
    maintenance: maintenance
      ? {
          id: maintenance.id ?? null,
          taskId: maintenance.taskId ?? null,
          status: maintenance.status ?? null,
          appliedAt: maintenance.appliedAt ?? null,
          modifiedFiles: [...(maintenance.modifiedFiles ?? [])],
          scope: maintenance.scope ? structuredClone(maintenance.scope) : null,
          basis: (maintenance.basis ?? []).map((item) => ({ ...item })),
        }
      : null,
    window: { after: maintenance?.appliedAt ?? null, usageRecords: 0, subsequentTasks: 0 },
    knowledgeSource: connected
      ? { connected: true, status: 'grounded', code: null, message: null, groundedRecords: 0, degradedRecords: 0 }
      : {
          connected: false,
          status: 'degraded',
          code: KNOWLEDGE_SOURCE_DEGRADED,
          message: '未接入真实知识源（Vault），无法验证真实复用',
          groundedRecords: 0,
          degradedRecords: 0,
        },
    references: {},
    summary: {
      modifiedFiles: maintenance?.modifiedFiles?.length ?? 0,
      referencedFiles: 0,
      unreferencedFiles: [...(maintenance?.modifiedFiles ?? [])],
      referenceCount: 0,
      subsequentTasks: 0,
      referencingTasks: 0,
      unreferencedTaskIds: [],
      unreferencedTaskCount: 0,
    },
    effects: { referencingTasks: 0, recorded: 0, evaluated: 0, unknown: 0, reducedOmission: 0, notReduced: 0, corrected: 0 },
    benefit: { assessed: false, reason: 'no-effect-record', note: '没有效果记录：收益未知（不以新增/引用文章数代替收益）' },
    claims: {
      reuseVerified: false,
      level: 'none',
      reason,
      message,
      fullLoopVerified: false,
    },
    note: message,
  }
}

/**
 * 构建复用验证结果（纯查询）。
 *
 * @param {object} state 任务存储快照
 * @param {{ maintenance?: object | null, now?: string | null,
 *   knowledgeSource?: { connected?: boolean } | null, threshold?: number }} [options]
 *   `knowledgeSource.connected` 反映**当前**是否接入真实知识源；未接入时结论一律降级。
 * @returns {object}
 */
export function buildReuseVerification(state, { maintenance = null, now = null, knowledgeSource = null } = {}) {
  const connected = knowledgeSource?.connected === true
  if (!maintenance || typeof maintenance !== 'object') {
    return emptyResult({
      maintenance: null,
      now,
      knowledgeSource,
      reason: REUSE_CLAIM_REASONS.NO_APPLIED_MAINTENANCE,
      message: '该任务还没有应用过的知识维护记录，没有可验证的复用起点；不宣称复用成功。',
    })
  }
  const applied = maintenance.status === 'applied'
  const appliedAt = maintenance.appliedAt ?? null
  const modifiedFiles = applied ? [...(maintenance.modifiedFiles ?? [])] : []
  const facts = collectKnowledgeUsageFacts(state).filter((fact) =>
    isAtOrAfter(fact.usage.recordedAt, appliedAt),
  )
  const subsequentTaskIds = [...new Set(facts.map((fact) => fact.taskId))]
  const references = {}
  const seen = new Set()
  const referencingTaskIds = new Set()
  const effectByTask = new Map()

  for (const fact of facts) {
    const usage = fact.usage
    const base = {
      taskId: fact.taskId,
      taskTitle: fact.taskTitle,
      taskStatus: fact.taskStatus,
      subtaskId: fact.subtaskId,
      subtaskStatus: fact.subtaskStatus,
      attemptId: usage.attemptId ?? fact.attempt?.id ?? null,
      attemptStatus: fact.attempt?.status ?? null,
      attemptKind: fact.attempt?.kind ?? null,
      recordedAt: usage.recordedAt ?? null,
      sameTask: fact.taskId === maintenance.taskId,
    }
    const pushReference = (file, ref) => {
      const key = `${fact.taskId}|${fact.subtaskId ?? ''}|${usage.attemptId ?? ''}|${file}|${normalizeReusePath(ref.path)}`
      if (seen.has(key)) return
      seen.add(key)
      if (!effectByTask.has(fact.taskId)) effectByTask.set(fact.taskId, latestEffectForTask(state, fact.taskId))
      const effect = effectByTask.get(fact.taskId)
      references[file] ??= []
      references[file].push({ ...base, ...ref, effect })
      referencingTaskIds.add(fact.taskId)
    }
    for (const entry of Array.isArray(usage.entries) ? usage.entries : []) {
      for (const file of modifiedFiles) {
        if (!matchesMaintainedFile(file, entry?.path)) continue
        pushReference(file, {
          via: 'entry',
          entryId: entry?.id ?? null,
          title: entry?.title ?? null,
          path: entry?.path ?? null,
          readAt: entry?.readAt ?? null,
        })
      }
    }
    for (const read of Array.isArray(usage.reads) ? usage.reads : []) {
      for (const file of modifiedFiles) {
        if (!matchesMaintainedFile(file, read?.path)) continue
        pushReference(file, {
          via: `read:${read?.step ?? 'unknown'}`,
          entryId: null,
          title: read?.title ?? null,
          path: read?.path ?? null,
          readAt: read?.readAt ?? null,
        })
      }
    }
  }

  // 按读取时间排序，方便「最早/最晚被复用」的核对。
  for (const list of Object.values(references)) {
    list.sort((a, b) => String(a.readAt ?? '').localeCompare(String(b.readAt ?? '')))
  }
  const referenceCount = Object.values(references).reduce((sum, list) => sum + list.length, 0)
  const unreferencedFiles = modifiedFiles.filter((file) => !(references[file]?.length > 0))
  const unreferencedTaskIds = subsequentTaskIds.filter((taskId) => !referencingTaskIds.has(taskId))

  const groundedRecords = facts.filter((fact) => fact.usage.degraded !== true).length
  const degradedRecords = facts.length - groundedRecords
  let sourceStatus = 'grounded'
  let sourceMessage = null
  if (!connected) {
    sourceStatus = 'degraded'
    sourceMessage = '未接入真实知识源（Vault），无法验证真实复用'
  } else if (facts.length > 0 && groundedRecords === 0) {
    sourceStatus = 'degraded'
    sourceMessage = '后续任务的背景包全部降级（知识政策/索引不可读），无法验证真实复用'
  }

  let claims
  if (!applied) {
    claims = {
      reuseVerified: false,
      level: 'none',
      reason: REUSE_CLAIM_REASONS.MAINTENANCE_NOT_APPLIED,
      message: `该维护请求未成功应用（状态：${maintenance.status ?? 'unknown'}），没有可验证的知识更新；不宣称真实知识闭环通过。`,
      fullLoopVerified: false,
    }
  } else if (sourceStatus === 'degraded') {
    claims = {
      reuseVerified: false,
      level: 'none',
      reason: REUSE_CLAIM_REASONS.KNOWLEDGE_SOURCE_DEGRADED,
      message: `${sourceMessage}；查询只列出历史使用事实，不宣称复用成功。`,
      fullLoopVerified: false,
    }
  } else if (referenceCount === 0) {
    claims = {
      reuseVerified: false,
      level: 'none',
      reason: REUSE_CLAIM_REASONS.NO_SUBSEQUENT_REFERENCE,
      message:
        subsequentTaskIds.length === 0
          ? '维护后没有任何后续任务的知识使用记录；不宣称复用成功。'
          : `维护后 ${subsequentTaskIds.length} 个后续任务均未引用被更新文件；不宣称复用成功。`,
      fullLoopVerified: false,
    }
  } else {
    const firstReadAt = Object.values(references)
      .flat()
      .map((ref) => ref.readAt)
      .filter(nonEmptyString)
      .sort()[0]
    claims = {
      reuseVerified: true,
      level: 'read-reference',
      reason: REUSE_CLAIM_REASONS.VERIFIED,
      message: `维护后有 ${referencingTaskIds.size} 个后续任务读取并引用了 ${modifiedFiles.length - unreferencedFiles.length} 个被更新文件（首次读取于 ${firstReadAt ?? '未知时间'}）。这是读取级证据，不等于知识已产生效果；收益另见效果记录。`,
      fullLoopVerified: false,
    }
  }

  // 效果记录：只聚合“引用了被维护文件”的任务（无引用就没有可归因的效果）。
  const effectTasks = [...referencingTaskIds].sort()
  const effects = {
    referencingTasks: effectTasks.length,
    recorded: 0,
    evaluated: 0,
    unknown: 0,
    reducedOmission: 0,
    notReduced: 0,
    corrected: 0,
  }
  for (const taskId of effectTasks) {
    const effect = latestEffectForTask(state, taskId)
    if (!effect) {
      effects.unknown += 1
      continue
    }
    effects.recorded += 1
    if (effect.outcome === 'unknown') {
      effects.unknown += 1
      continue
    }
    effects.evaluated += 1
    if (effect.outcome === 'reduced-omission') effects.reducedOmission += 1
    if (effect.outcome === 'not-reduced') effects.notReduced += 1
    if (effect.corrected === true) effects.corrected += 1
  }
  const benefit = {
    assessed: effects.evaluated > 0,
    reason: effects.evaluated > 0 ? null : 'no-effect-record',
    note:
      effects.evaluated > 0
        ? '收益来自用户/审查的效果标注；文件数与引用条数不是收益。'
        : '没有效果记录：收益未知（不以新增/引用文章数代替收益）。',
    counts: { ...effects },
  }

  return {
    version: REUSE_VERIFICATION_VERSION,
    generatedAt: now ?? null,
    maintenance: {
      id: maintenance.id ?? null,
      taskId: maintenance.taskId ?? null,
      status: maintenance.status ?? null,
      appliedAt,
      modifiedFiles,
      scope: maintenance.scope ? structuredClone(maintenance.scope) : null,
      basis: (maintenance.basis ?? []).map((item) => ({ ...item })),
    },
    window: {
      after: appliedAt,
      usageRecords: facts.length,
      subsequentTasks: subsequentTaskIds.length,
    },
    knowledgeSource: {
      connected,
      status: sourceStatus,
      code: sourceStatus === 'degraded' ? KNOWLEDGE_SOURCE_DEGRADED : null,
      message: sourceMessage,
      groundedRecords,
      degradedRecords,
    },
    references,
    summary: {
      modifiedFiles: modifiedFiles.length,
      referencedFiles: modifiedFiles.length - unreferencedFiles.length,
      unreferencedFiles,
      referenceCount,
      subsequentTasks: subsequentTaskIds.length,
      referencingTasks: referencingTaskIds.size,
      unreferencedTaskIds,
      unreferencedTaskCount: unreferencedTaskIds.length,
    },
    effects,
    benefit,
    claims,
    note: claims.message,
  }
}

/** 效果记录校验用常量见 `knowledge-effect.js`；这里只做查询侧重导出，避免调用方多一个 import。 */
export { KNOWLEDGE_EFFECT_OUTCOMES, KNOWLEDGE_EFFECT_SOURCES, normalizeKnowledgeEffect } from './knowledge-effect.js'
export { collectTaskKnowledgeEffects } from './knowledge-effect.js'

/** 供服务层判断：维护记录是否「可验证的已应用维护」。 */
export function isAppliedMaintenance(record) {
  return Boolean(record && typeof record === 'object' && record.status === 'applied')
}

/** 解析查询目标：优先显式 maintenanceId，否则用任务的最近一次已应用维护。 */
export function pickMaintenanceRecord(state, { maintenanceId = null, taskId = null } = {}) {
  if (nonEmptyString(maintenanceId)) {
    return state?.knowledgeMaintenance?.[maintenanceId.trim()] ?? null
  }
  if (!nonEmptyString(taskId)) return null
  const records = Object.values(state?.knowledgeMaintenance ?? {}).filter(
    (record) => record && typeof record === 'object' && record.taskId === taskId.trim(),
  )
  const applied = records
    .filter((record) => isAppliedMaintenance(record))
    .sort((a, b) => String(b.appliedAt ?? '').localeCompare(String(a.appliedAt ?? '')))
  if (applied.length > 0) return applied[0]
  return records.sort((a, b) => String(b.requestedAt ?? '').localeCompare(String(a.requestedAt ?? '')))[0] ?? null
}

/**
 * 知识复用编排（票 24）：查询、可选提醒与效果标注的存储边界。
 *
 * 只做「读存储 → 纯函数 → 必要时追加任务事实/通知」；任务视图组装仍由 hub-service 负责，
 * 这样可以保持 `hub-service.js` 只做应用边界。所有写入都**不改任务业务状态**：
 * - 效果标注只追加 `knowledgeEffects` 表、`task.knowledgeEffectIds` 与一条 history；
 * - 复用提醒只追加一条 `decision` 通知（复用票 11 的 `taskId:type` 窗口去重）。
 */
export class KnowledgeReuseCoordinator {
  /**
   * @param {object} options
   * @param {object} options.store 任务存储
   * @param {{ now: () => string }} options.clock 时钟
   * @param {object} [options.ids] 标识生成（`knowledgeEffect` / `history`）
   * @param {{ source?: object | null } | null} [options.knowledge] 知识接入（用于判断知识源是否可用）
   * @param {Function | null} [options.notify] 关键事件通知端口：(stateDraft, event) => void
   */
  constructor({ store, clock, ids, knowledge = null, notify = null } = {}) {
    if (!store) throw new Error('KnowledgeReuseCoordinator 需要任务存储（store）')
    this.store = store
    this.clock = clock
    this.ids = ids ?? {}
    this.source = knowledge && typeof knowledge.source === 'object' ? knowledge.source : null
    this.notify = typeof notify === 'function' ? notify : null
  }

  /** 知识复用查询（只读；未知任务/维护记录 404，缺查询目标 400）。 */
  async getReuse({ taskId = null, maintenanceId = null } = {}) {
    const state = await this.store.read()
    const cleanTaskId = nonEmptyString(taskId) ? taskId.trim() : null
    const cleanMaintenanceId = nonEmptyString(maintenanceId) ? maintenanceId.trim() : null
    if (cleanTaskId === null && cleanMaintenanceId === null) {
      throw new BadRequestError('knowledge-reuse-target-required', '查询知识复用需要 taskId 或 maintenanceId', {
        details: { field: 'taskId' },
      })
    }
    if (cleanTaskId !== null && !state.tasks?.[cleanTaskId]) {
      throw new NotFoundError('task-not-found', `未知任务：${cleanTaskId}`)
    }
    if (cleanMaintenanceId !== null && !state.knowledgeMaintenance?.[cleanMaintenanceId]) {
      throw new NotFoundError('knowledge-maintenance-not-found', `未知知识维护记录：${cleanMaintenanceId}`)
    }
    const maintenance =
      cleanMaintenanceId !== null
        ? state.knowledgeMaintenance[cleanMaintenanceId]
        : pickMaintenanceRecord(state, { taskId: cleanTaskId })
    return buildReuseVerification(state, {
      maintenance,
      now: this.clock.now(),
      knowledgeSource: { connected: Boolean(this.source) },
    })
  }

  /**
   * 复用提醒（只读查询 + 一条 decision 通知）：维护后未引用任务数达到阈值时提醒。
   * 知识源降级或维护未应用时不提醒（查询结果已如实报告缺口）。
   */
  async check({ taskId = null, maintenanceId = null, threshold = 3 } = {}) {
    const verification = await this.getReuse({ taskId, maintenanceId })
    const limit = Number.isFinite(threshold) && threshold >= 1 ? Math.floor(threshold) : 3
    const unreferenced = verification.summary.unreferencedTaskCount
    if (verification.claims.reason !== 'no-subsequent-reference' || unreferenced < limit || !this.notify) {
      return { verification, notification: null }
    }
    const at = this.clock.now()
    let notificationId = null
    await this.store.mutate((state) => {
      const result = this.notify(state, {
        taskId: verification.maintenance.taskId,
        type: 'decision',
        kind: 'knowledge-reuse-not-observed',
        title: '知识维护后未观察到后续复用',
        detail: `维护后 ${unreferenced} 个任务均未引用被更新文件：${verification.maintenance.modifiedFiles
          .slice(0, 3)
          .join('、')}；未宣称复用成功，不自动重试、不修改知识。`,
        at,
      })
      notificationId = result?.notificationId ?? null
    })
    return {
      verification,
      notification: {
        kind: 'knowledge-reuse-not-observed',
        taskId: verification.maintenance.taskId,
        notificationId,
        unreferencedTaskCount: unreferenced,
      },
    }
  }

  /**
   * 记录效果标注：只追加任务事实（不改任务状态与更新时间）；返回 `{ effect, taskId }`。
   * 非 `unknown` 结论必须有证据；`maintenanceIds[]` 必须指向已存在的维护记录。
   */
  async recordEffect(taskId, input = {}) {
    if (!nonEmptyString(taskId)) {
      throw new BadRequestError('task-id-required', '记录知识效果需要 taskId', { details: { field: 'taskId' } })
    }
    const cleanTaskId = taskId.trim()
    const state = await this.store.read()
    if (!state.tasks?.[cleanTaskId]) throw new NotFoundError('task-not-found', `未知任务：${cleanTaskId}`)
    const normalized = normalizeKnowledgeEffect({ ...input, taskId: cleanTaskId })
    for (const maintenanceId of normalized.maintenanceIds) {
      if (!state.knowledgeMaintenance?.[maintenanceId]) {
        throw new ValidationError(
          'knowledge-effect-maintenance-not-found',
          `效果记录引用了未知知识维护记录：${maintenanceId}`,
          { details: { field: 'maintenanceIds', maintenanceId } },
        )
      }
    }
    const at = this.clock.now()
    const id =
      typeof this.ids?.knowledgeEffect === 'function' ? this.ids.knowledgeEffect() : `knowledge-effect-${randomUUID()}`
    await this.store.mutate((draft) => {
      const current = draft.tasks[cleanTaskId]
      if (!current) return
      draft.knowledgeEffects ??= {}
      draft.knowledgeEffects[id] = { ...normalized, id, at }
      current.knowledgeEffectIds ??= []
      current.knowledgeEffectIds.push(id)
      appendHistory(draft, {
        id: typeof this.ids?.history === 'function' ? this.ids.history() : `history-${randomUUID()}`,
        kind: 'knowledge-effect-recorded',
        taskId: cleanTaskId,
        at,
        summary: `效果标注：${normalized.outcome}（来源 ${normalized.source}，证据 ${normalized.evidence.length} 条）`,
      })
    })
    const next = await this.store.read()
    return { effect: knowledgeEffectView(next.knowledgeEffects?.[id] ?? null), taskId: cleanTaskId }
  }

  /** 任务效果记录汇总（只读；未知任务 404）。 */
  async getEffect(taskId) {
    if (!nonEmptyString(taskId)) {
      throw new BadRequestError('task-id-required', '查询知识效果需要 taskId', { details: { field: 'taskId' } })
    }
    const cleanTaskId = taskId.trim()
    const state = await this.store.read()
    const task = state.tasks?.[cleanTaskId]
    if (!task) throw new NotFoundError('task-not-found', `未知任务：${cleanTaskId}`)
    return collectTaskKnowledgeEffects(state, task)
  }
}

