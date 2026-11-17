/**
 * 任务环境安全清理编排（票 16）。
 *
 * 职责边界（执行契约 §7 / §11）：
 * - 只有集成验证成功、任务 `completed`、worktree 干净、任务分支已合入目标分支、
 *   必要证据已保存到 worktree 之外时，才删除**任务记录中**的 worktree 与已合并的本地
 *   `central-agent/` 任务分支；任一条件不满足 → 保留环境、报告缺失条件与检查依据、
 *   产生 `decision` 通知，绝不“尽力删除”。
 * - 删除动作只经注入的 git 端口：先 `inspectWorktree` 检查，再 `removeWorktree`，
 *   最后 `deleteMergedBranch`。删除失败如实报告部分完成，不宣称成功。
 * - 安全边界：不删除原工作区/仓库根、目标分支、其他任务的 worktree/分支、远程分支；
 *   拒绝不在任务记录中的路径；清理幂等（重复调用返回 `already-cleaned`）。
 * - 跨工作区逐子任务检查与清理：部分子任务不满足时保留该子任务环境，其余可清理，
 *   总任务标记 `partially-cleaned`。
 * - 清理结果写入任务事实 `task.cleanup`（时间、范围、保留原因、证据引用），
 *   写 history 并按票 11 记录关键事件通知。
 *
 * 崩溃对账（18）、循环重试与客户端面板不在本模块。
 */
import { appendHistory } from './history.js'
import { BadRequestError, HubError, NotFoundError } from './errors.js'
import { DEFAULT_NOTIFICATION_MERGE_WINDOW_MS, recordNotification } from './notifications.js'
import {
  CLEANUP_OUTCOME,
  CLEANUP_REASON,
  CLEANUP_STATUS,
  cleanupView,
  collectCleanupUnits,
  evaluateInspectedUnit,
  evaluateUnitSafety,
  normalizePreservedRefs,
  summarizeCleanupStatus,
  targetBranchOf,
  taskCleanupGate,
} from './cleanup-checks.js'

const CLEANUP_FACT_VERSION = 1

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''
const clone = (value) => structuredClone(value)

function requireTaskId(taskId) {
  if (!nonEmptyString(taskId)) {
    throw new BadRequestError('task-id-required', '需要 taskId', { details: { field: 'taskId' } })
  }
  return taskId.trim()
}

/** 清理需要的 git 端口能力：缺任何一个都 fail closed（不先删再发现无法检查）。 */
export function hasCleanupPorts(git) {
  return Boolean(
    git &&
      typeof git.inspectWorktree === 'function' &&
      typeof git.removeWorktree === 'function' &&
      typeof git.deleteMergedBranch === 'function',
  )
}

/** artifacts 端口：函数或带 `verify` 方法的对象。 */
function resolveArtifactsPort(artifacts) {
  if (typeof artifacts === 'function') return { verify: artifacts }
  if (artifacts && typeof artifacts.verify === 'function') return artifacts
  return null
}

function reason(code, message, basis = null) {
  return { code, message, basis: basis ?? null }
}

/** 汇总通知的事件类型与摘要（完成/保留/失败都是关键事件）。 */
function notificationFor(fact) {
  const counts = fact.counts ?? {}
  const codes = [...new Set((fact.preservedReasons ?? []).map((item) => item.code))]
  if (fact.status === CLEANUP_STATUS.CLEANED) {
    return {
      type: 'delivery',
      kind: 'cleanup-completed',
      detail: `已清理 ${counts.cleaned ?? 0} 个任务 worktree 与已合并本地任务分支`,
    }
  }
  if (fact.status === CLEANUP_STATUS.FAILED) {
    const errors = (fact.units ?? []).map((unit) => unit.error?.code).filter(Boolean)
    return {
      type: 'failure',
      kind: 'cleanup-failed',
      detail: `清理未能完成：${[...new Set(errors)].join('、') || '删除失败'}；已如实记录部分完成状态`,
    }
  }
  if (fact.status === CLEANUP_STATUS.PARTIALLY_CLEANED) {
    return {
      type: 'decision',
      kind: 'cleanup-partial',
      detail: `已清理 ${counts.cleaned ?? 0} 个、保留 ${counts.preserved ?? 0} 个任务环境；保留原因：${codes.join('、') || '条件未满足'}`,
    }
  }
  return {
    type: 'decision',
    kind: 'cleanup-preserved',
    detail: `保留任务环境；缺失条件：${codes.join('、') || '条件未满足'}`,
  }
}

function buildCleanupFact({ task, unitResults, preservedRefs, artifacts, targetBranch, by, note, requestedAt, cleanedAt }) {
  const units = unitResults.map((result) => ({
    subtaskId: result.unit?.subtaskId ?? null,
    workspace: result.unit?.workspacePath ?? null,
    worktreePath: result.unit?.worktree?.path ?? null,
    branch: result.unit?.worktree?.branch ?? null,
    repoPath: result.unit?.worktree?.repoPath ?? null,
    outcome: result.outcome,
    removedWorktree: result.removedWorktree === true,
    deletedBranch: result.deletedBranch === true,
    preservedRefs: [...(result.preservedRefs ?? [])],
    artifactRefs: [...(result.artifactRefs ?? [])],
    reasons: clone(result.reasons ?? []),
    error: result.error ? clone(result.error) : null,
    checkedAt: result.checkedAt ?? null,
  }))
  const status = summarizeCleanupStatus(units.map((unit) => unit.outcome))
  const counts = {
    units: units.length,
    cleaned: units.filter((unit) => unit.outcome === 'cleaned' || unit.outcome === 'already-cleaned').length,
    preserved: units.filter((unit) => unit.outcome === 'preserved').length,
    failed: units.filter((unit) => unit.outcome === 'partial' || unit.outcome === 'failed').length,
  }
  const preservedReasons = []
  for (const unit of units) {
    for (const item of unit.reasons) {
      preservedReasons.push({
        subtaskId: unit.subtaskId,
        code: item.code,
        message: item.message,
        basis: item.basis ?? null,
      })
    }
  }
  return {
    version: CLEANUP_FACT_VERSION,
    status,
    scope: task.kind === 'cross-workspace' ? 'cross-workspace' : 'task',
    taskId: task.id,
    targetBranch,
    requestedBy: by,
    note: nonEmptyString(note) ? note.trim().slice(0, 1000) : null,
    requestedAt,
    cleanedAt,
    updatedAt: cleanedAt,
    units,
    preservedReasons,
    evidence: {
      preservedRefs: [...preservedRefs],
      artifacts: clone(artifacts),
    },
    counts,
  }
}

export class CleanupCoordinator {
  /**
   * @param {object} options
   * @param {object} options.store 任务存储
   * @param {object} options.clock 时钟
   * @param {object} options.ids 标识生成
   * @param {object | null} [options.git] git 端口，需要 `inspectWorktree` / `removeWorktree` / `deleteMergedBranch`
   * @param {object | Function | null} [options.artifacts] 产物保存校验端口：`verify(request)`
   * @param {Function | null} [options.notify] 关键事件通知端口：(stateDraft, event) => void
   * @param {number} [options.mergeWindowMs] 通知合并窗口
   */
  constructor({ store, clock, ids, git = null, artifacts = null, notify = null, mergeWindowMs } = {}) {
    if (!store) throw new Error('CleanupCoordinator 需要任务存储（store）')
    this.store = store
    this.clock = clock
    this.ids = ids
    this.git = git
    this.artifacts = resolveArtifactsPort(artifacts)
    this.notify = typeof notify === 'function' ? notify : null
    this.mergeWindowMs =
      Number.isFinite(mergeWindowMs) && mergeWindowMs >= 0 ? mergeWindowMs : DEFAULT_NOTIFICATION_MERGE_WINDOW_MS
  }

  /**
   * 自动清理入口：只在注入 artifacts 端口（能证明产物已保存）且 git 清理端口就绪时尝试。
   * 缺任一前提返回 `skipped`，不写保留事实、不产生“条件不满足”的噪声通知；
   * 显式清理仍走 `clean()` 并可携带 `preservedRefs` 声明。
   * @param {string} taskId
   */
  async autoClean(taskId) {
    if (!this.artifacts) return { outcome: 'skipped', reason: 'artifacts-port-missing', taskId }
    if (!hasCleanupPorts(this.git)) return { outcome: 'skipped', reason: 'cleanup-ports-missing', taskId }
    return this.clean(taskId)
  }

  /**
   * 安全清理任务环境。先检查后删除；任何条件不满足只保留并报告。
   * @param {string} taskId
   * @param {{ preservedRefs?: string[], by?: string, note?: string | null }} [options]
   */
  async clean(taskId, { preservedRefs = [], by = 'user', note = null } = {}) {
    const id = requireTaskId(taskId)
    const refs = normalizePreservedRefs(preservedRefs)
    const state = await this.store.read()
    const task = state.tasks?.[id] ?? null
    if (!task) throw new NotFoundError('task-not-found', `未知任务：${id}`)
    // 幂等：已完整清理的任务不再重新检查/删除。
    if (task.cleanup?.status === CLEANUP_STATUS.CLEANED) {
      return { outcome: CLEANUP_OUTCOME.ALREADY_CLEANED, taskId: id, cleanup: cleanupView(task.cleanup) }
    }

    const units = collectCleanupUnits(state, task)
    if (units.length === 0) {
      return { outcome: CLEANUP_OUTCOME.NOT_APPLICABLE, taskId: id, reason: 'no-worktree', cleanup: cleanupView(task.cleanup) }
    }

    const requestedAt = this.clock.now()
    const targetBranch = targetBranchOf(task)
    const gate = taskCleanupGate(task)

    // 缺端口时 fail closed：不检查、不删除、不写“已清理”事实。
    if (gate.ok && !hasCleanupPorts(this.git)) {
      throw new HubError('cleanup-ports-missing', '未配置清理 git 端口（inspectWorktree/removeWorktree/deleteMergedBranch）；不执行清理', {
        status: 500,
        details: { taskId: id },
      })
    }

    const unitResults = []
    const artifacts = []
    if (!gate.ok) {
      // 任务级条件不满足：所有单元都保留，不触发任何 git 操作。
      // 逐子任务验证失败的依据只挂在对应子任务上，其余任务级依据对所有单元生效。
      for (const unit of units) {
        const reasons = gate.missing
          .filter((item) => {
            const owner = item?.basis?.subtaskId ?? null
            return owner === null || owner === unit.subtaskId
          })
          .map((item) => ({ ...item, subtaskId: unit.subtaskId ?? null }))
        unitResults.push({
          unit,
          outcome: 'preserved',
          removedWorktree: false,
          deletedBranch: false,
          preservedRefs: [...refs],
          artifactRefs: [],
          reasons,
          error: null,
          checkedAt: requestedAt,
        })
      }
    } else {
      for (const unit of units) {
        const result = await this.#cleanUnit({ task, state, unit, targetBranch, refs })
        unitResults.push(result)
        if (result.artifactRefs.length > 0) {
          artifacts.push({ subtaskId: unit.subtaskId ?? null, refs: [...result.artifactRefs] })
        }
      }
    }

    const cleanedAt = this.clock.now()
    const fact = buildCleanupFact({
      task,
      unitResults,
      preservedRefs: refs,
      artifacts,
      targetBranch,
      by,
      note,
      requestedAt,
      cleanedAt,
    })

    const notification = notificationFor(fact)
    const recorded = await this.store.mutate((draft) => {
      const current = draft.tasks?.[id] ?? null
      if (!current) return false
      if (current.cleanup?.status === CLEANUP_STATUS.CLEANED) return false
      current.cleanup = fact
      current.updatedAt = cleanedAt
      appendHistory(draft, {
        id: this.#newId('history', 'history'),
        kind: 'environment-cleanup',
        taskId: id,
        at: cleanedAt,
        summary:
          fact.status === CLEANUP_STATUS.CLEANED
            ? `已清理 ${fact.counts.cleaned} 个任务环境`
            : `环境清理结果：${fact.status}（保留 ${fact.counts.preserved}，失败 ${fact.counts.failed}）`,
      })
      this.#notify(draft, {
        taskId: id,
        type: notification.type,
        kind: notification.kind,
        title: current.title ?? null,
        detail: notification.detail,
        at: cleanedAt,
      })
      return true
    })
    if (!recorded) {
      // 并发清理：以已落盘的第一份事实为准。
      const next = await this.store.read()
      return {
        outcome: CLEANUP_OUTCOME.ALREADY_CLEANED,
        taskId: id,
        cleanup: cleanupView(next.tasks?.[id]?.cleanup ?? fact),
      }
    }
    return {
      outcome: fact.status,
      taskId: id,
      cleanup: cleanupView(fact),
      preservedReasons: clone(fact.preservedReasons),
    }
  }

  // ---------------------------------------------------------------- 内部

  async #cleanUnit({ task, state, unit, targetBranch, refs }) {
    const checkedAt = this.clock.now()
    const safety = evaluateUnitSafety({ task, unit, targetBranch, state })
    if (safety.length > 0) {
      return this.#preserved(unit, safety, refs, checkedAt)
    }

    const worktree = unit.worktree
    let gitFact
    try {
      gitFact = await this.git.inspectWorktree({
        repoPath: worktree.repoPath,
        worktreePath: worktree.path,
        branch: worktree.branch,
        targetBranch,
      })
    } catch (error) {
      return this.#preserved(
        unit,
        [
          reason(CLEANUP_REASON.WORKTREE_CHECK_FAILED, '读取 worktree 清理前置事实失败；按未满足清理条件处理', {
            subtaskId: unit.subtaskId ?? null,
            error: { code: error?.code ?? null, message: String(error?.message ?? error) },
          }),
        ],
        refs,
        checkedAt,
      )
    }

    const inspected = evaluateInspectedUnit({ unit, gitFact, targetBranch })
    if (inspected.missing.length > 0) {
      return this.#preserved(unit, inspected.missing, refs, checkedAt)
    }

    const evidence = await this.#checkEvidence({ task, unit, gitFact, refs })
    if (!evidence.ok) {
      return this.#preserved(unit, evidence.reasons, refs, checkedAt, evidence.refs)
    }
    if (inspected.alreadyGone) {
      return {
        unit,
        outcome: 'already-cleaned',
        removedWorktree: false,
        deletedBranch: false,
        preservedRefs: [...refs],
        artifactRefs: evidence.refs,
        reasons: [],
        error: null,
        checkedAt,
      }
    }

    // 1) 删除 worktree；失败则保留分支，如实报告未完成。
    let removedWorktree = false
    if (gitFact.exists === true) {
      try {
        const removed = await this.git.removeWorktree({
          repoPath: worktree.repoPath,
          worktreePath: worktree.path,
          branch: worktree.branch,
        })
        removedWorktree = removed?.removed === true || removed?.alreadyAbsent === true
      } catch (error) {
        return {
          unit,
          outcome: 'failed',
          removedWorktree: false,
          deletedBranch: false,
          preservedRefs: [...refs],
          artifactRefs: evidence.refs,
          reasons: [],
          error: {
            code: nonEmptyString(error?.code) ? error.code : 'worktree-remove-failed',
            message: String(error?.message ?? error),
          },
          checkedAt,
        }
      }
    }

    // 2) 删除已合并的本地任务分支；失败则记录部分完成（worktree 已删、分支仍在）。
    let deletedBranch = false
    if (gitFact.branchExists !== false) {
      try {
        const deleted = await this.git.deleteMergedBranch({
          repoPath: worktree.repoPath,
          branch: worktree.branch,
          targetBranch,
        })
        deletedBranch = deleted?.deleted === true || deleted?.alreadyAbsent === true
      } catch (error) {
        return {
          unit,
          outcome: 'partial',
          removedWorktree,
          deletedBranch: false,
          preservedRefs: [...refs],
          artifactRefs: evidence.refs,
          reasons: [],
          error: {
            code: nonEmptyString(error?.code) ? error.code : 'branch-delete-failed',
            message: String(error?.message ?? error),
          },
          checkedAt,
        }
      }
    }

    return {
      unit,
      outcome: 'cleaned',
      removedWorktree,
      deletedBranch,
      preservedRefs: [...refs],
      artifactRefs: evidence.refs,
      reasons: [],
      error: null,
      checkedAt,
    }
  }

  #preserved(unit, reasons, refs, checkedAt, artifactRefs = []) {
    return {
      unit,
      outcome: 'preserved',
      removedWorktree: false,
      deletedBranch: false,
      preservedRefs: [...refs],
      artifactRefs: [...artifactRefs],
      reasons: clone(reasons).map((item) => ({ ...item, subtaskId: item.subtaskId ?? unit.subtaskId ?? null })),
      error: null,
      checkedAt,
    }
  }

  /**
   * 证据条件：显式 `preservedRefs` 或 artifacts 端口确认产物已保存到 worktree 之外。
   * 端口抛错/返回非 preserved 一律按未保留处理（fail closed）。
   */
  async #checkEvidence({ task, unit, gitFact, refs }) {
    const worktree = unit.worktree
    const request = {
      taskId: task.id,
      subtaskId: unit.subtaskId ?? null,
      worktreePath: worktree.path,
      branch: worktree.branch,
      repoPath: worktree.repoPath,
      targetBranch: targetBranchOf(task),
      acceptanceId: task.acceptance?.id ?? null,
      integrationCommit: gitFact?.head ?? null,
    }
    if (refs.length > 0) {
      const artifactRefs = []
      if (this.artifacts) {
        // 显式声明已满足条件；端口结果只用于补充证据引用，不反向阻断。
        try {
          const value = await this.artifacts.verify(request)
          artifactRefs.push(...normalizeArtifactRefs(value?.refs))
        } catch {
          // 显式声明仍然有效。
        }
      }
      return { ok: true, refs: artifactRefs }
    }
    if (!this.artifacts) {
      return {
        ok: false,
        refs: [],
        reasons: [
          reason(
            CLEANUP_REASON.EVIDENCE_NOT_PRESERVED,
            '未注入 artifacts 端口且未显式声明 preservedRefs；无法确认必要证据/产物已保存到 worktree 之外',
            { subtaskId: unit.subtaskId ?? null, artifactsPort: 'missing', preservedRefs: 0 },
          ),
        ],
      }
    }
    try {
      const value = await this.artifacts.verify(request)
      if (value && value.preserved === true) {
        return { ok: true, refs: normalizeArtifactRefs(value.refs) }
      }
      return {
        ok: false,
        refs: [],
        reasons: [
          reason(
            CLEANUP_REASON.EVIDENCE_NOT_PRESERVED,
            'artifacts 端口没有确认必要证据/产物已保存到 worktree 之外；保留环境',
            {
              subtaskId: unit.subtaskId ?? null,
              artifactsPort: 'present',
              missing: Array.isArray(value?.missing) ? clone(value.missing) : [],
              detail: nonEmptyString(value?.message) ? value.message : null,
            },
          ),
        ],
      }
    } catch (error) {
      return {
        ok: false,
        refs: [],
        reasons: [
          reason(CLEANUP_REASON.EVIDENCE_NOT_PRESERVED, 'artifacts 端口检查失败；按未保留处理', {
            subtaskId: unit.subtaskId ?? null,
            error: { code: error?.code ?? null, message: String(error?.message ?? error) },
          }),
        ],
      }
    }
  }

  #newId(kind, fallbackPrefix) {
    const factory = this.ids?.[kind]
    if (typeof factory === 'function') return factory()
    return `${fallbackPrefix}-${Math.random().toString(36).slice(2, 12)}`
  }

  /** 关键事件写入持久通知（票 11）；端口未注入时按本模块的合并窗口直接记录。 */
  #notify(draft, event) {
    if (this.notify) {
      try {
        this.notify(draft, event)
      } catch {
        // 通知是旁路事实：失败不回滚清理记录。
      }
      return
    }
    try {
      recordNotification(draft, {
        id: this.#newId('notification', 'notification'),
        taskId: event.taskId,
        type: event.type,
        kind: event.kind,
        title: event.title,
        detail: event.detail,
        at: event.at,
        mergeWindowMs: this.mergeWindowMs,
      })
    } catch {
      // 通知是旁路事实：失败不回滚清理记录。
    }
  }
}

function normalizeArtifactRefs(value) {
  if (!Array.isArray(value)) return []
  const refs = []
  for (const item of value) {
    if (nonEmptyString(item)) refs.push(item.trim())
  }
  return refs
}
