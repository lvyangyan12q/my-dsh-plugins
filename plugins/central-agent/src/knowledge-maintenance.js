/**
 * 受控知识维护编排（票 23）。
 *
 * 触发语义：**只有** `request()` 这个显式维护入口会调用知识写入端口；普通查询、审计、
 * 复盘确认、总结确认都不经过本模块。请求必须带请求者、任务、主题范围与依据引用。
 *
 * 执行顺序（政策前置）：
 * 1. 校验请求形状（纯校验，不碰文件）；
 * 2. 任务必须存在（维护记录挂到任务上，通知复用票 11 的 `taskId:type` 去重）；
 * 3. **先读知识政策**：不可读/为空 → `knowledge-policy-unavailable`（409），不写任何文件、
 *    不猜规则；
 * 4. 逐目标读取当前内容与哈希，与请求准备阶段的 `baseHash` 比对 → 任一不一致即
 *    `concurrent-edit`（409），**预检全部通过前不写任何文件**；
 * 5. 只按请求列明的对象逐个写入（路径必须落在注入的维护根内；端口没有删除动作）；
 * 6. 写入后校验索引与双链，失败则回滚已写文件并报告问题（不静默成功）；
 * 7. 成功回传修改文件清单、前后摘要/哈希与来源引用，并把维护记录、历史与关键事件通知
 *    原子落盘。
 *
 * 未知即不猜：真实知识政策内容、真实索引格式与主题→目录映射都未确认（见
 * `research/vault-readiness.md`）。本模块不会解释政策文本，也不会自动挑选主题/索引；
 * 索引校验使用可注入端口，默认实现是 `index-consistency.js` 的临时约定。
 */
import { nonEmptyString } from './util/strings.js'
import { randomUUID } from 'node:crypto'
import { summarizeDocument } from './context-pack.js'
import { HubError, ConflictError, NotFoundError, ValidationError } from './errors.js'
import { appendHistory } from './history.js'
import { createIndexConsistencyChecker } from './index-consistency.js'
import { contentHash } from './knowledge-writer.js'
import { DEFAULT_NOTIFICATION_MERGE_WINDOW_MS } from './notifications.js'

export const MAINTENANCE_VERSION = 1

export const MAINTENANCE_STATUS = Object.freeze({
  REJECTED: 'rejected',
  CONFLICT: 'conflict',
  APPLIED: 'applied',
  INCONSISTENT: 'inconsistent',
  FAILED: 'failed',
})

export const MAINTENANCE_ERROR_CODES = Object.freeze({
  POLICY_UNAVAILABLE: 'knowledge-policy-unavailable',
  CONCURRENT_EDIT: 'concurrent-edit',
  PATH_OUTSIDE_ROOT: 'knowledge-path-outside-root',
  TARGET_MISSING: 'knowledge-target-missing',
  READ_FAILED: 'knowledge-read-failed',
  WRITE_FAILED: 'knowledge-write-failed',
  CHECK_FAILED: 'knowledge-check-failed',
  NOT_CONFIGURED: 'knowledge-maintenance-unavailable',
  // 来源不可信由服务边界（hub-service）在进入维护流程前抛出，本协调器不会写任何记录。
  SOURCE_UNTRUSTED: 'knowledge-maintenance-source-untrusted',
})

const SUMMARY_CHARS = 160
const HEX64 = /^[0-9a-f]{64}$/i
const CHANGE_KINDS = new Set(['article', 'index'])

const clone = (value) => structuredClone(value)

/** 记录可信用户动作来源（由服务层注入；仅保留可追溯字段，不含凭据）。 */
function normalizeGrantedBy(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (!nonEmptyString(value.actionId)) return null
  return {
    kind: nonEmptyString(value.kind) ? value.kind.trim() : 'user-action',
    actionId: value.actionId.trim(),
    actor: nonEmptyString(value.actor) ? value.actor.trim() : null,
  }
}

function fieldError(code, message, field) {
  return new ValidationError(code, message, { details: { field } })
}

function normalizeStringList(value) {
  if (!Array.isArray(value)) return null
  const list = value.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
  return list.length === value.length ? list : null
}

function validateChange(change, index) {
  if (!change || typeof change !== 'object' || Array.isArray(change)) {
    throw fieldError('knowledge-maintenance-change-invalid', `第 ${index + 1} 个变更不是对象`, 'changes')
  }
  if (!nonEmptyString(change.path)) {
    throw fieldError('knowledge-maintenance-change-path-required', `第 ${index + 1} 个变更缺少 path`, 'changes')
  }
  if (!CHANGE_KINDS.has(change.kind)) {
    throw fieldError(
      'knowledge-maintenance-change-kind-invalid',
      `第 ${index + 1} 个变更的 kind 必须是 article 或 index`,
      'changes',
    )
  }
  if (!nonEmptyString(change.baseHash)) {
    throw fieldError('knowledge-maintenance-base-hash-required', `第 ${index + 1} 个变更缺少 baseHash`, 'changes')
  }
  if (!HEX64.test(change.baseHash.trim())) {
    throw fieldError('knowledge-maintenance-base-hash-invalid', 'baseHash 必须是 sha256 十六进制', 'changes')
  }
  if (typeof change.content !== 'string' || change.content.trim() === '') {
    throw fieldError(
      'knowledge-maintenance-content-required',
      '维护只更新内容，不接受空内容（不删除文件）',
      'changes',
    )
  }
  if (change.kind === 'article' && !nonEmptyString(change.index)) {
    throw fieldError(
      'knowledge-maintenance-index-reference-required',
      '文章变更必须给出其所属索引路径（index），用于写入后一致性校验',
      'changes',
    )
  }
  return {
    kind: change.kind,
    path: change.path.trim().replace(/\\/g, '/'),
    index: nonEmptyString(change.index) ? change.index.trim().replace(/\\/g, '/') : null,
    baseHash: change.baseHash.trim().toLowerCase(),
    content: change.content,
  }
}

/** 校验请求形状；返回规范化请求。不读取文件、不写存储。 */
export function normalizeKnowledgeMaintenanceRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fieldError('knowledge-maintenance-invalid', '知识维护请求必须是 JSON 对象', 'request')
  }
  if (!nonEmptyString(input.taskId)) {
    throw fieldError('knowledge-maintenance-task-id-required', '知识维护请求缺少 taskId', 'taskId')
  }
  if (!nonEmptyString(input.requester)) {
    throw fieldError('knowledge-maintenance-requester-required', '知识维护请求缺少请求者 requester', 'requester')
  }
  if (!input.scope || typeof input.scope !== 'object' || Array.isArray(input.scope)) {
    throw fieldError('knowledge-maintenance-scope-required', '知识维护请求缺少范围 scope', 'scope')
  }
  const topics = normalizeStringList(input.scope.topics)
  if (topics === null || topics.length === 0) {
    throw fieldError('knowledge-maintenance-scope-required', 'scope.topics 必须是非空字符串数组', 'scope.topics')
  }
  let paths = null
  if (input.scope.paths !== undefined && input.scope.paths !== null) {
    paths = normalizeStringList(input.scope.paths)
    if (paths === null || paths.length === 0) {
      throw fieldError('knowledge-maintenance-scope-paths-invalid', 'scope.paths 必须是非空字符串数组', 'scope.paths')
    }
  }
  if (!Array.isArray(input.basis) || input.basis.length === 0) {
    throw fieldError('knowledge-maintenance-basis-required', '知识维护请求必须给出依据引用 basis', 'basis')
  }
  const basis = input.basis.map((item, index) => {
    if (!item || typeof item !== 'object' || !nonEmptyString(item.ref)) {
      throw fieldError(
        'knowledge-maintenance-basis-required',
        `第 ${index + 1} 条依据缺少 ref（报告/审查/复盘引用）`,
        'basis',
      )
    }
    return {
      kind: nonEmptyString(item.kind) ? item.kind.trim() : 'reference',
      ref: item.ref.trim(),
      ...(nonEmptyString(item.summary) ? { summary: item.summary.trim() } : {}),
    }
  })
  if (!Array.isArray(input.changes) || input.changes.length === 0) {
    throw fieldError('knowledge-maintenance-changes-required', '知识维护请求必须列明受影响对象 changes', 'changes')
  }
  const changes = input.changes.map((change, index) => validateChange(change, index))
  const seen = new Set()
  for (const change of changes) {
    const key = change.path.toLowerCase()
    if (seen.has(key)) {
      throw fieldError('knowledge-maintenance-duplicate-path', `受影响对象重复列明：${change.path}`, 'changes')
    }
    seen.add(key)
  }
  if (paths !== null) {
    const allowed = new Set(paths.map((path) => path.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()))
    for (const change of changes) {
      const key = change.path.replace(/^\.\//, '').toLowerCase()
      if (!allowed.has(key)) {
        throw fieldError(
          'knowledge-path-outside-scope',
          `受影响对象不在 scope.paths 授权范围内：${change.path}`,
          'changes',
        )
      }
    }
  }
  return {
    taskId: input.taskId.trim(),
    requester: input.requester.trim(),
    reason: nonEmptyString(input.reason) ? input.reason.trim() : null,
    // 服务边界注入的可信用户动作来源（直接调用协调器时为 null，仅作审计留痕）。
    source: normalizeGrantedBy(input.grantedBy),
    scope: { topics, paths },
    basis,
    changes,
  }
}

/** 持久记录视图（对外返回；不包含政策正文/文件正文）。 */
export function knowledgeMaintenanceView(record) {
  if (!record || typeof record !== 'object') return null
  return clone(record)
}

export class KnowledgeMaintenanceCoordinator {
  /**
   * @param {object} options
   * @param {object} options.store 任务存储
   * @param {{ now: () => string }} options.clock 时钟
   * @param {object} options.ids 标识生成（`knowledgeMaintenance` / `history` / `notification`）
   * @param {{ source?: object | null } | null} [options.knowledge] 知识接入（只用于读政策）
   * @param {{ root: string, read: Function, write: Function } | null} [options.writer] 写入端口
   * @param {Function | null} [options.checker] 索引/双链校验端口；缺省用临时约定实现
   * @param {Function | null} [options.notify] 关键事件通知端口：(stateDraft, event) => void
   * @param {number} [options.mergeWindowMs] 通知合并窗口
   */
  constructor({ store, clock, ids, knowledge = null, writer = null, checker = null, notify = null, mergeWindowMs } = {}) {
    if (!store) throw new Error('KnowledgeMaintenanceCoordinator 需要任务存储（store）')
    this.store = store
    this.clock = clock
    this.ids = ids ?? {}
    this.source = knowledge && typeof knowledge.source === 'object' ? knowledge.source : null
    this.writer = writer && typeof writer.read === 'function' && typeof writer.write === 'function' ? writer : null
    this.checker = typeof checker === 'function' ? checker : null
    this.notify = typeof notify === 'function' ? notify : null
    this.mergeWindowMs =
      Number.isFinite(mergeWindowMs) && mergeWindowMs >= 0 ? mergeWindowMs : DEFAULT_NOTIFICATION_MERGE_WINDOW_MS
    this.queue = Promise.resolve()
  }

  /**
   * 显式知识维护请求。并发调用串行化（避免两个请求交错预检/写入同一文件）。
   * @param {object} input
   * @returns {Promise<{ outcome: 'applied' | 'inconsistent' | 'failed', maintenance: object }>}
   */
  request(input) {
    const run = this.queue.then(() => this.#request(input))
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** 任务的知识维护记录（按时间倒序）。未知任务 404。 */
  async list(taskId) {
    if (!nonEmptyString(taskId)) {
      throw fieldError('knowledge-maintenance-task-id-required', '查询知识维护记录需要 taskId', 'taskId')
    }
    const state = await this.store.read()
    if (!state.tasks?.[taskId.trim()]) {
      throw new NotFoundError('task-not-found', `未知任务：${taskId.trim()}`)
    }
    return Object.values(state.knowledgeMaintenance ?? {})
      .filter((record) => record && typeof record === 'object' && record.taskId === taskId.trim())
      .sort((a, b) => String(b.requestedAt ?? '').localeCompare(String(a.requestedAt ?? '')))
      .map(knowledgeMaintenanceView)
  }

  // ---------------------------------------------------------------- 主流程

  async #request(input) {
    const request = normalizeKnowledgeMaintenanceRequest(input)
    const state = await this.store.read()
    const task = state.tasks?.[request.taskId]
    if (!task) throw new NotFoundError('task-not-found', `未知任务：${request.taskId}`)

    const at = this.clock.now()
    const record = {
      version: MAINTENANCE_VERSION,
      id: this.#nextId('knowledgeMaintenance'),
      taskId: request.taskId,
      requester: request.requester,
      source: request.source,
      reason: request.reason,
      status: MAINTENANCE_STATUS.REJECTED,
      requestedAt: at,
      updatedAt: at,
      appliedAt: null,
      policy: null,
      scope: request.scope,
      basis: request.basis,
      changes: [],
      modifiedFiles: [],
      checked: null,
      problems: [],
      restored: false,
      error: null,
    }

    // 1. 政策前置：不可读即拒绝，不触碰写入端口。
    const policy = await this.#readPolicy(at)
    if (policy.ok !== true) {
      record.error = {
        code: MAINTENANCE_ERROR_CODES.POLICY_UNAVAILABLE,
        message: policy.message,
        policyCode: policy.code ?? 'missingPolicy',
      }
      await this.#persist(record)
      throw new ConflictError(MAINTENANCE_ERROR_CODES.POLICY_UNAVAILABLE, policy.message, {
        details: { policy: { code: policy.code ?? 'missingPolicy', path: policy.path ?? null, tried: policy.tried ?? [] } },
      })
    }
    record.policy = { path: policy.path, readAt: policy.readAt }

    // 2. 写入端口/校验端口就绪。
    if (!this.writer) {
      record.error = {
        code: MAINTENANCE_ERROR_CODES.NOT_CONFIGURED,
        message: '未配置知识写入端口（维护根），拒绝写入',
      }
      await this.#persist(record)
      throw new HubError(MAINTENANCE_ERROR_CODES.NOT_CONFIGURED, record.error.message, {
        status: 503,
        details: { maintenance: knowledgeMaintenanceView(record) },
      })
    }
    const checker = this.checker ?? createIndexConsistencyChecker({ read: (path) => this.writer.read(path) })

    // 3. 并发编辑预检：全部读完再决定是否写入。
    const conflicts = []
    const preflight = []
    for (const change of request.changes) {
      const current = await this.writer.read(change.path)
      if (!current || current.ok !== true) {
        if (current?.code === 'outside-root') {
          throw new ValidationError(
            MAINTENANCE_ERROR_CODES.PATH_OUTSIDE_ROOT,
            `目标路径不在维护根内：${change.path}`,
            { details: { field: 'changes', path: change.path } },
          )
        }
        if (current?.code === 'missing') {
          throw new ValidationError(
            MAINTENANCE_ERROR_CODES.TARGET_MISSING,
            `目标对象不存在，不新建文件：${change.path}`,
            { details: { field: 'changes', path: change.path } },
          )
        }
        throw new HubError(MAINTENANCE_ERROR_CODES.READ_FAILED, `读取目标失败：${change.path}`, {
          status: 500,
          details: { path: change.path, message: current?.message ?? null },
        })
      }
      const actualHash = current.hash ?? contentHash(current.content)
      preflight.push({ change, content: current.content, hash: actualHash, bytes: current.bytes })
      if (actualHash !== change.baseHash) {
        conflicts.push({ path: change.path, expectedHash: change.baseHash, actualHash })
      }
    }
    if (conflicts.length > 0) {
      record.status = MAINTENANCE_STATUS.CONFLICT
      record.changes = preflight.map((item) => this.#changeView(item.change, item, null))
      record.error = {
        code: MAINTENANCE_ERROR_CODES.CONCURRENT_EDIT,
        message: '目标内容与请求准备时不一致，未覆盖；请重新读取后再提交',
      }
      record.problems = conflicts.map((conflict) => ({ code: 'concurrent-edit', ...conflict }))
      await this.#persist(record)
      throw new ConflictError(MAINTENANCE_ERROR_CODES.CONCURRENT_EDIT, record.error.message, {
        details: { conflicts, maintenanceId: record.id },
      })
    }

    // 4. 写入列明对象；失败则回滚已写文件。
    record.changes = preflight.map((item) => this.#changeView(item.change, item, null))
    const written = []
    for (let index = 0; index < preflight.length; index += 1) {
      const item = preflight[index]
      const writtenResult = await this.writer.write(item.change.path, item.change.content)
      if (!writtenResult || writtenResult.ok !== true) {
        const rollback = await this.#rollback(written)
        record.status = MAINTENANCE_STATUS.FAILED
        record.error = {
          code: MAINTENANCE_ERROR_CODES.WRITE_FAILED,
          message: `写入失败：${item.change.path}：${writtenResult?.message ?? '未知原因'}`,
        }
        record.problems = rollback.problems
        record.restored = rollback.restored
        record.updatedAt = this.clock.now()
        await this.#persist(record)
        return { outcome: 'failed', maintenance: knowledgeMaintenanceView(record) }
      }
      written.push({ path: item.change.path, content: item.content })
      record.changes[index] = {
        ...record.changes[index],
        afterHash: writtenResult.hash ?? contentHash(item.change.content),
        afterSummary: summarizeDocument(item.change.content, SUMMARY_CHARS),
        bytesAfter: writtenResult.bytes ?? Buffer.byteLength(item.change.content, 'utf8'),
        status: 'written',
      }
    }

    // 5. 写入后一致性校验：不通过则回滚，不静默成功。
    let checked = { indexes: 0, articles: 0, entries: 0, links: 0 }
    let checkResult
    try {
      checkResult = await checker({
        changes: record.changes.map((change) => ({ path: change.path, kind: change.kind, index: change.index })),
      })
      if (checkResult && typeof checkResult === 'object' && checkResult.checked) checked = checkResult.checked
    } catch (error) {
      checkResult = {
        ok: false,
        error: MAINTENANCE_ERROR_CODES.CHECK_FAILED,
        problems: [{ code: 'knowledge-check-failed', message: String(error?.message ?? error) }],
      }
    }
    if (!checkResult || checkResult.ok !== true) {
      const rollback = await this.#rollback(written)
      const checkErrored = checkResult?.error === MAINTENANCE_ERROR_CODES.CHECK_FAILED
      record.status = checkErrored ? MAINTENANCE_STATUS.FAILED : MAINTENANCE_STATUS.INCONSISTENT
      record.error = checkErrored
        ? { code: MAINTENANCE_ERROR_CODES.CHECK_FAILED, message: '写入后一致性校验失败（校验器异常）' }
        : null
      record.problems = [...(checkResult?.problems ?? []), ...rollback.problems]
      record.restored = rollback.restored
      record.checked = checked
      record.updatedAt = this.clock.now()
      await this.#persist(record)
      return { outcome: checkErrored ? 'failed' : 'inconsistent', maintenance: knowledgeMaintenanceView(record) }
    }

    record.status = MAINTENANCE_STATUS.APPLIED
    record.appliedAt = this.clock.now()
    record.updatedAt = record.appliedAt
    record.checked = checked
    record.modifiedFiles = record.changes.map((change) => change.path)
    record.restored = false
    await this.#persist(record)
    return { outcome: 'applied', maintenance: knowledgeMaintenanceView(record) }
  }

  // ---------------------------------------------------------------- 内部

  #changeView(change, before, after) {
    return {
      kind: change.kind,
      path: change.path,
      index: change.index,
      baseHash: change.baseHash,
      beforeHash: before?.hash ?? null,
      afterHash: after?.hash ?? null,
      beforeSummary: before ? summarizeDocument(before.content, SUMMARY_CHARS) : null,
      afterSummary: after ? summarizeDocument(after.content, SUMMARY_CHARS) : null,
      bytesBefore: before?.bytes ?? null,
      bytesAfter: after?.bytes ?? null,
      status: 'prepared',
    }
  }

  async #readPolicy(at) {
    const source = this.source
    if (!source || typeof source.readPolicy !== 'function') {
      return { ok: false, code: 'missingPolicy', path: null, message: '未接入知识源，知识政策不可读', tried: [] }
    }
    try {
      const result = await source.readPolicy()
      if (result?.ok === true && nonEmptyString(result.content)) {
        return {
          ok: true,
          path: result.path ?? null,
          readAt: result.readAt ?? at,
          content: result.content,
        }
      }
      return {
        ok: false,
        code: result?.code ?? 'missingPolicy',
        path: result?.path ?? null,
        tried: Array.isArray(result?.tried) ? result.tried : [],
        message: result?.message ?? '知识政策不可读（内容为空或未找到）',
      }
    } catch (error) {
      return {
        ok: false,
        code: 'parseError',
        path: null,
        tried: [],
        message: `读取知识政策失败：${String(error?.message ?? error)}`,
      }
    }
  }

  async #rollback(written) {
    const problems = []
    for (const item of [...written].reverse()) {
      try {
        const result = await this.writer.write(item.path, item.content)
        if (!result || result.ok !== true) {
          problems.push({
            code: 'rollback-failed',
            path: item.path,
            message: result?.message ?? '回滚写入失败',
          })
        }
      } catch (error) {
        problems.push({ code: 'rollback-failed', path: item.path, message: String(error?.message ?? error) })
      }
    }
    return { restored: problems.length === 0, problems }
  }

  async #persist(record) {
    const at = record.updatedAt ?? this.clock.now()
    await this.store.mutate((draft) => {
      draft.knowledgeMaintenance ??= {}
      draft.knowledgeMaintenance[record.id] = clone(record)
      const historyId = this.#nextId('history')
      appendHistory(draft, {
        id: historyId,
        kind: `knowledge-maintenance-${record.status}`,
        taskId: record.taskId,
        at,
        summary: this.#historySummary(record),
      })
      this.#notifyEvent(draft, record)
    })
  }

  #historySummary(record) {
    if (record.status === MAINTENANCE_STATUS.APPLIED) {
      return `知识维护已应用：${record.modifiedFiles.join(', ')}（依据 ${record.basis.length} 条）`
    }
    if (record.error) return `知识维护 ${record.status}：${record.error.code}（${record.error.message}）`
    return `知识维护 ${record.status}：${record.problems.map((item) => item.code).join(', ')}`
  }

  #notifyEvent(draft, record) {
    if (!this.notify) return
    const mapping = {
      [MAINTENANCE_STATUS.APPLIED]: { type: 'delivery', kind: 'knowledge-maintenance-applied', title: '知识维护已应用' },
      [MAINTENANCE_STATUS.CONFLICT]: {
        type: 'decision',
        kind: 'knowledge-maintenance-conflict',
        title: '知识维护冲突：目标已被并发修改',
      },
      [MAINTENANCE_STATUS.INCONSISTENT]: {
        type: 'decision',
        kind: 'knowledge-maintenance-inconsistent',
        title: '知识维护未通过一致性校验（已回滚）',
      },
      [MAINTENANCE_STATUS.FAILED]: { type: 'failure', kind: 'knowledge-maintenance-failed', title: '知识维护失败' },
      [MAINTENANCE_STATUS.REJECTED]: {
        type: 'failure',
        kind: record.error?.code ?? 'knowledge-maintenance-rejected',
        title: '知识维护被拒绝',
      },
    }
    const mapped = mapping[record.status]
    if (!mapped) return
    const detail = this.#historySummary(record)
    try {
      this.notify(draft, {
        taskId: record.taskId,
        type: mapped.type,
        kind: mapped.kind,
        title: mapped.title,
        detail,
        at: record.updatedAt ?? record.requestedAt,
        mergeWindowMs: this.mergeWindowMs,
      })
    } catch {
      // 通知是旁路事实：失败不回滚维护记录。
    }
  }

  #nextId(kind) {
    const factory = this.ids?.[kind]
    if (typeof factory === 'function') return factory()
    return `${kind === 'history' ? 'history' : 'maintenance'}-${randomUUID()}`
  }
}
