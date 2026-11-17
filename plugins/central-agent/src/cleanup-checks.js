/**
 * 任务环境安全清理的纯逻辑（票 16）：清理前置条件、单元安全边界、检查结果归一化、
 * 聚合状态与任务视图。这里不发 git 命令、不写存储；编排（先检查后删除、记录、通知）
 * 在 `cleanup-service.js`。
 *
 * 清理条件（执行契约 §7）：
 * 1. 集成验证成功且任务 `completed`；
 * 2. worktree 无未提交改动、任务分支无未合并提交；
 * 3. 必要证据/产物已保存到 worktree 之外（注入的 artifacts 端口或显式 `preservedRefs`）。
 *
 * 任一条件不满足即保留环境并给出缺失条件与检查依据，不做“尽力删除”。
 */
import { BadRequestError } from './errors.js'
import { isCrossWorkspaceTask } from './subtasks.js'
import { pathKey } from './workspace.js'

/** 清理事实的聚合状态（写入 `task.cleanup.status`）。 */
export const CLEANUP_STATUS = Object.freeze({
  CLEANED: 'cleaned',
  PARTIALLY_CLEANED: 'partially-cleaned',
  PRESERVED: 'preserved',
  FAILED: 'failed',
})

/** 清理动作对外的 outcome（额外两个非事实状态：幂等与不适用）。 */
export const CLEANUP_OUTCOME = Object.freeze({
  CLEANED: 'cleaned',
  PARTIALLY_CLEANED: 'partially-cleaned',
  PRESERVED: 'preserved',
  FAILED: 'failed',
  ALREADY_CLEANED: 'already-cleaned',
  NOT_APPLICABLE: 'not-applicable',
})

/** 保留原因码：报告缺失条件时使用稳定编码，便于客户端/恢复包展示。 */
export const CLEANUP_REASON = Object.freeze({
  TASK_NOT_COMPLETED: 'task-not-completed',
  INTEGRATION_NOT_COMPLETED: 'integration-not-completed',
  INTEGRATION_VERIFICATION_NOT_PASSED: 'integration-verification-not-passed',
  WORKTREE_RECORD_MISSING: 'worktree-record-missing',
  WORKTREE_PATH_UNSAFE: 'worktree-path-unsafe',
  WORKTREE_NOT_OWNED: 'worktree-not-owned',
  BRANCH_NOT_OWNED: 'branch-not-owned',
  BRANCH_NOT_TASK_BRANCH: 'branch-not-task-branch',
  BRANCH_IS_TARGET: 'branch-is-target',
  TARGET_BRANCH_MISSING: 'integration-target-branch-missing',
  WORKTREE_DIRTY: 'worktree-dirty',
  BRANCH_NOT_MERGED: 'branch-not-merged',
  WORKTREE_CHECK_FAILED: 'worktree-check-failed',
  EVIDENCE_NOT_PRESERVED: 'evidence-not-preserved',
})

const TASK_BRANCH_PREFIX = 'central-agent/'
const MAX_PRESERVED_REFS = 100
const MAX_REF_LENGTH = 500

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

function reason(code, message, basis = null) {
  return { code, message, basis: basis ?? null }
}

/**
 * 归一化显式 `preservedRefs` 声明：非空字符串数组、去重、限长。
 * 形状不合法直接 400，不静默忽略调用方的输入错误。
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizePreservedRefs(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new BadRequestError('preserved-refs-invalid', 'preservedRefs 必须是字符串数组', {
      details: { field: 'preservedRefs', received: typeof value },
    })
  }
  const refs = []
  const seen = new Set()
  for (const item of value) {
    if (!nonEmptyString(item)) {
      throw new BadRequestError('preserved-refs-invalid', 'preservedRefs 的每一项都必须是非空字符串', {
        details: { field: 'preservedRefs' },
      })
    }
    const ref = item.trim()
    if (ref.length > MAX_REF_LENGTH) {
      throw new BadRequestError('preserved-refs-invalid', `preservedRefs 单条不能超过 ${MAX_REF_LENGTH} 字符`, {
        details: { field: 'preservedRefs', length: ref.length },
      })
    }
    if (seen.has(ref)) continue
    seen.add(ref)
    refs.push(ref)
  }
  if (refs.length > MAX_PRESERVED_REFS) {
    throw new BadRequestError('preserved-refs-invalid', `preservedRefs 最多 ${MAX_PRESERVED_REFS} 条`, {
      details: { field: 'preservedRefs', count: refs.length },
    })
  }
  return refs
}

/** 清理目标分支：单任务与跨工作区都取本次集成批准的目标分支。 */
export function targetBranchOf(task) {
  const branch = task?.integration?.target?.branch
  return nonEmptyString(branch) ? branch.trim() : null
}

/** 单个清理单元是否“本来就没有 worktree 可清理”（分析任务 / 已清理干净）。 */
export function hasCleanupTarget(unit) {
  return Boolean(unit?.worktree && nonEmptyString(unit.worktree.path))
}

/**
 * 任务级清理门禁：集成验证成功 + 任务 completed。
 * 跨工作区总任务要求每个子任务集成步骤 completed 且合并后验证 passed。
 * @param {object} task
 * @returns {{ ok: boolean, missing: object[] }}
 */
export function taskCleanupGate(task) {
  const missing = []
  if (task?.status !== 'completed') {
    missing.push(
      reason(CLEANUP_REASON.TASK_NOT_COMPLETED, `任务状态是 ${String(task?.status ?? '未知')}，只有 completed 任务才允许清理环境`, {
        status: task?.status ?? null,
      }),
    )
  }
  const integration = task?.integration ?? null
  if (!integration || integration.status !== 'completed') {
    missing.push(
      reason(CLEANUP_REASON.INTEGRATION_NOT_COMPLETED, '集成尚未完成（integration.status 不是 completed）；不清理环境', {
        integrationStatus: integration?.status ?? null,
      }),
    )
  } else if (isCrossWorkspaceTask(task) || integration.scope === 'cross-workspace') {
    const steps = Array.isArray(integration.subtasks) ? integration.subtasks : []
    if (steps.length === 0) {
      missing.push(
        reason(CLEANUP_REASON.INTEGRATION_VERIFICATION_NOT_PASSED, '跨工作区集成缺少逐子任务合并/验证记录；不清理环境', {
          reason: 'no-subtask-integration-steps',
        }),
      )
    }
    for (const step of steps) {
      if (step?.status !== 'completed' || step?.verification?.passed !== true) {
        missing.push(
          reason(
            CLEANUP_REASON.INTEGRATION_VERIFICATION_NOT_PASSED,
            `子任务 ${String(step?.subtaskId ?? '未知')} 的集成验证未通过；保留该子任务环境`,
            {
              subtaskId: step?.subtaskId ?? null,
              integrationStatus: step?.status ?? null,
              verification: step?.verification ?? null,
            },
          ),
        )
      }
    }
  } else if (integration.verification?.passed !== true) {
    missing.push(
      reason(CLEANUP_REASON.INTEGRATION_VERIFICATION_NOT_PASSED, '集成验证未通过（verification.passed 不是 true）；不清理环境', {
        verification: integration.verification ?? null,
      }),
    )
  }
  return { ok: missing.length === 0, missing }
}

/**
 * 收集本次清理覆盖的环境单元：单任务一个单元；跨工作区逐子任务一个单元。
 * 单元只来自任务记录（`task.worktree` / 子任务 `execution.worktree` / 集成记录的来源），
 * 调用方无法通过参数指定任意路径。
 * @param {object} state
 * @param {object} task
 */
export function collectCleanupUnits(state, task) {
  if (isCrossWorkspaceTask(task)) {
    const steps = Array.isArray(task?.integration?.subtasks) ? task.integration.subtasks : []
    const stepById = new Map(steps.map((step) => [step?.subtaskId, step]))
    const subtaskIds = Array.isArray(task.subtaskIds) ? task.subtaskIds : []
    const units = []
    const seen = new Set()
    for (const subtaskId of subtaskIds) {
      if (seen.has(subtaskId)) continue
      seen.add(subtaskId)
      const subtask = state?.subtasks?.[subtaskId] ?? null
      const step = stepById.get(subtaskId) ?? null
      const worktree = subtask?.execution?.worktree ?? null
      units.push({
        key: subtaskId,
        subtaskId,
        workspacePath: subtask?.workspace?.path ?? step?.workspace ?? null,
        worktree: worktree ? { ...worktree } : null,
        integrationStep: step,
      })
    }
    // 集成记录里有、子任务表里缺的步骤也要纳入：缺失如实报告，不静默漏清理。
    for (const step of steps) {
      const subtaskId = step?.subtaskId
      if (!nonEmptyString(subtaskId) || seen.has(subtaskId)) continue
      seen.add(subtaskId)
      const worktree =
        nonEmptyString(step.worktreePath) && nonEmptyString(step.sourceBranch)
          ? {
              path: step.worktreePath,
              branch: step.sourceBranch,
              repoPath: step.repoPath ?? null,
              baseCommit: step.baseCommit ?? null,
            }
          : null
      units.push({
        key: subtaskId,
        subtaskId,
        workspacePath: step.workspace ?? null,
        worktree,
        integrationStep: step,
      })
    }
    return units
  }
  if (task?.worktree || task?.implementation || task?.integration) {
    return [
      {
        key: task.id,
        subtaskId: null,
        workspacePath: task?.workspace?.path ?? null,
        worktree: task?.worktree ? { ...task.worktree } : null,
        integrationStep: task?.integration ?? null,
      },
    ]
  }
  return []
}

/** 收集状态中所有任务/子任务名下的 worktree 路径与分支，用于“不得动其他任务环境”判断。 */
function collectRecordedEnvironments(state, { excludeTaskId = null } = {}) {
  const paths = new Map()
  const branches = new Map()
  const add = (path, branch, taskId) => {
    if (nonEmptyString(path)) paths.set(pathKey(path), taskId)
    if (nonEmptyString(branch)) branches.set(branch, taskId)
  }
  for (const task of Object.values(state?.tasks ?? {})) {
    if (!task || task.id === excludeTaskId) continue
    add(task.worktree?.path, task.worktree?.branch, task.id)
    for (const entry of Object.values(task.crossWorkspaceExecution?.subtasks ?? {})) {
      add(entry?.worktree?.path, entry?.worktree?.branch, task.id)
    }
  }
  for (const subtask of Object.values(state?.subtasks ?? {})) {
    if (!subtask || subtask.taskId === excludeTaskId) continue
    add(subtask.execution?.worktree?.path, subtask.execution?.worktree?.branch, subtask.taskId)
  }
  return { paths, branches }
}

function unsafePathsFor(task, unit, worktree) {
  const candidates = []
  if (nonEmptyString(task?.workspace?.path)) candidates.push(task.workspace.path)
  for (const item of task?.workspaces ?? []) {
    if (nonEmptyString(item?.path)) candidates.push(item.path)
  }
  if (nonEmptyString(unit?.workspacePath)) candidates.push(unit.workspacePath)
  if (nonEmptyString(worktree?.repoPath)) candidates.push(worktree.repoPath)
  return candidates
}

/**
 * 删除前的安全边界检查：只允许删除任务记录里、属于本任务、且不是原工作区/仓库根/
 * 目标分支的 worktree 与本地任务分支。
 * @param {{ task: object, unit: object, targetBranch: string | null, state: object }} input
 * @returns {object[]} 缺失/拒绝原因
 */
export function evaluateUnitSafety({ task, unit, targetBranch = null, state = null }) {
  const worktree = unit?.worktree ?? null
  const missing = []
  if (!worktree || !nonEmptyString(worktree.path) || !nonEmptyString(worktree.branch)) {
    missing.push(
      reason(CLEANUP_REASON.WORKTREE_RECORD_MISSING, '任务记录缺少 worktree 路径或分支，无法确认清理对象', {
        subtaskId: unit?.subtaskId ?? null,
        worktree: worktree ?? null,
      }),
    )
    return missing
  }
  if (!nonEmptyString(worktree.repoPath)) {
    missing.push(
      reason(CLEANUP_REASON.WORKTREE_RECORD_MISSING, '任务记录缺少 worktree 所属仓库路径，无法确认清理对象', {
        subtaskId: unit?.subtaskId ?? null,
        worktreePath: worktree.path,
      }),
    )
    return missing
  }

  const worktreeKey = pathKey(worktree.path)
  for (const candidate of unsafePathsFor(task, unit, worktree)) {
    if (pathKey(candidate) === worktreeKey) {
      missing.push(
        reason(CLEANUP_REASON.WORKTREE_PATH_UNSAFE, 'worktree 路径等于原工作区/仓库根；绝不删除原工作区', {
          worktreePath: worktree.path,
          originalPath: candidate,
        }),
      )
      return missing
    }
  }

  const recorded = collectRecordedEnvironments(state, { excludeTaskId: task?.id ?? null })
  if (recorded.paths.has(worktreeKey)) {
    missing.push(
      reason(CLEANUP_REASON.WORKTREE_NOT_OWNED, '该 worktree 路径同时登记在其他任务名下；不清理其他任务环境', {
        worktreePath: worktree.path,
        ownerTaskId: recorded.paths.get(worktreeKey) ?? null,
      }),
    )
  }
  if (recorded.branches.has(worktree.branch)) {
    missing.push(
      reason(CLEANUP_REASON.BRANCH_NOT_OWNED, '该分支同时登记在其他任务名下；不清理其他任务分支', {
        branch: worktree.branch,
        ownerTaskId: recorded.branches.get(worktree.branch) ?? null,
      }),
    )
  }

  if (nonEmptyString(targetBranch) && worktree.branch === targetBranch) {
    missing.push(
      reason(CLEANUP_REASON.BRANCH_IS_TARGET, '任务分支等于集成目标分支；绝不删除目标分支本身', {
        branch: worktree.branch,
        targetBranch,
      }),
    )
  }
  if (!worktree.branch.startsWith(TASK_BRANCH_PREFIX)) {
    missing.push(
      reason(CLEANUP_REASON.BRANCH_NOT_TASK_BRANCH, `只清理 ${TASK_BRANCH_PREFIX} 前缀的任务分支`, {
        branch: worktree.branch,
        expectedPrefix: TASK_BRANCH_PREFIX,
      }),
    )
  }
  return missing
}

/**
 * 归一化 git 端口检查结果：worktree 是否干净、任务分支是否已合入目标分支。
 * 读取失败（`dirty`/`merged` 为 null）按未满足处理，不把“读不到”当“干净/已合并”。
 * @param {{ unit: object, gitFact: object, targetBranch: string | null }} input
 * @returns {{ missing: object[], alreadyGone: boolean }}
 */
export function evaluateInspectedUnit({ unit, gitFact, targetBranch = null }) {
  const missing = []
  const fact = gitFact ?? {}
  if (fact.error) {
    missing.push(
      reason(CLEANUP_REASON.WORKTREE_CHECK_FAILED, '无法读取 worktree 状态；按未满足清理条件处理', {
        subtaskId: unit?.subtaskId ?? null,
        error: fact.error,
      }),
    )
    return { missing, alreadyGone: false }
  }
  const exists = fact.exists === true
  const branchExists = fact.branchExists !== false
  const alreadyGone = !exists && !branchExists
  if (alreadyGone) return { missing, alreadyGone }

  if (nonEmptyString(targetBranch) && fact.targetBranchExists === false) {
    missing.push(
      reason(CLEANUP_REASON.TARGET_BRANCH_MISSING, `仓库中不存在集成目标分支 ${targetBranch}；无法确认任务分支已合并`, {
        subtaskId: unit?.subtaskId ?? null,
        targetBranch,
        repoPath: fact.repoPath ?? null,
      }),
    )
  }
  if (exists) {
    if (fact.dirty !== false) {
      missing.push(
        reason(CLEANUP_REASON.WORKTREE_DIRTY, 'worktree 有未提交改动；保留环境，避免丢失未保存内容', {
          subtaskId: unit?.subtaskId ?? null,
          changes: Array.isArray(fact.changes) ? fact.changes : [],
        }),
      )
    }
    if (fact.merged === false) {
      missing.push(
        reason(CLEANUP_REASON.BRANCH_NOT_MERGED, '任务分支还有未合并到目标分支的提交；保留 worktree 与分支', {
          subtaskId: unit?.subtaskId ?? null,
          unmergedCommits: Array.isArray(fact.unmergedCommits) ? fact.unmergedCommits : [],
          targetBranch,
        }),
      )
    } else if (fact.merged === null) {
      missing.push(
        reason(CLEANUP_REASON.WORKTREE_CHECK_FAILED, '无法判定任务分支是否已合入目标分支；按未满足处理', {
          subtaskId: unit?.subtaskId ?? null,
          targetBranch,
        }),
      )
    }
  } else if (branchExists) {
    // worktree 已不在但分支仍在：只允许删除已合并分支。
    if (fact.merged === false) {
      missing.push(
        reason(CLEANUP_REASON.BRANCH_NOT_MERGED, '任务分支还有未合并提交；保留分支', {
          subtaskId: unit?.subtaskId ?? null,
          unmergedCommits: Array.isArray(fact.unmergedCommits) ? fact.unmergedCommits : [],
          targetBranch,
        }),
      )
    } else if (fact.merged === null) {
      missing.push(
        reason(CLEANUP_REASON.WORKTREE_CHECK_FAILED, '无法判定任务分支是否已合入目标分支；按未满足处理', {
          subtaskId: unit?.subtaskId ?? null,
          targetBranch,
        }),
      )
    }
  }
  return { missing, alreadyGone }
}

/** 由单元结果聚合任务级清理状态。 */
export function summarizeCleanupStatus(outcomes = []) {
  const total = outcomes.length
  if (total === 0) return CLEANUP_STATUS.PRESERVED
  const cleaned = outcomes.filter((outcome) => outcome === 'cleaned' || outcome === 'already-cleaned').length
  const failed = outcomes.filter((outcome) => outcome === 'partial' || outcome === 'failed').length
  if (cleaned === total) return CLEANUP_STATUS.CLEANED
  if (cleaned > 0) return CLEANUP_STATUS.PARTIALLY_CLEANED
  if (failed > 0) return CLEANUP_STATUS.FAILED
  return CLEANUP_STATUS.PRESERVED
}

/** 清理事实的对外视图：只暴露绑定、结果、保留原因与证据引用。 */
export function cleanupView(fact) {
  if (!fact || typeof fact !== 'object') return null
  return structuredClone(fact)
}
