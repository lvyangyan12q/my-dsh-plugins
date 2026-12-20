/**
 * 结果验收 binding 的只读投影（task-64）。
 *
 * 纯函数：只从实际持久化的 state/task 派生，不写 store、不消费动作、不接入口、不改变旧服务行为。
 * 目的：为后续“仅验收不合并”的对话确认提供可冻结、可精确比较的结果身份。
 *
 * 生产结构前提（已用离线 harness 核对返工第二轮）：
 * - 最新轮是 `task.implementationReview.rounds.at(-1)`，绝不向前搜索历史 passed 轮；
 * - 第一轮实施 attempt 在 `task.implementation.attemptId`；
 * - 返工第二轮的实施 attempt 在 `task.implementationReview.rework.attemptId`，且
 *   `task.implementation` 仍指向首次实施（不能误用）；
 * - 最新轮的 `executionAttemptId` 指向该轮实际实施 attempt，`reviewAttemptId` 指向审查 attempt，
 *   `reviewId` 指向 `state.reviews` 中的审查记录。
 *
 * @module result-acceptance-binding
 */
import { createHash } from 'node:crypto'

import { isCodeTask } from './acceptance.js'
import { currentStopEpoch, isStopFenced } from './stop-epoch.js'
import { nonEmptyString } from './util/strings.js'
import { pathKey } from './workspace.js'

export const RESULT_ACCEPTANCE_BINDING_KIND = 'result-acceptance'

function fail(code, message, details = {}) {
  return { ok: false, code, message, details }
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 稳定序列化：对象键排序、数组保序；只用于摘要，不用于展示。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

function formalReviewDigestFields(review) {
  if (!review || typeof review !== 'object') return null
  return {
    id: review.id ?? null,
    attemptId: review.attemptId ?? null,
    round: Number.isInteger(review.round) ? review.round : null,
    forAttemptId: review.forAttemptId ?? null,
    verdict: review.verdict ?? null,
    summary: typeof review.summary === 'string' ? review.summary : null,
    blocking: Array.isArray(review.blocking) ? review.blocking : null,
    // 保留缺失（null）/空数组（[]）/实际值的区别；确认卡展示依赖该字段。
    unverified: Array.isArray(review.unverified) ? review.unverified : null,
    reviewedAt: typeof review.reviewedAt === 'string' ? review.reviewedAt : null,
    scopeExpansion: review.scopeExpansion === true,
  }
}

function bindingDigest(binding, latest, review) {
  return sha256(stableStringify({
    ...binding,
    reviewSummary: typeof latest.reviewSummary === 'string' ? latest.reviewSummary : '',
    blocking: Array.isArray(latest.blocking) ? latest.blocking : [],
    unverified: Array.isArray(latest.unverified) ? latest.unverified : [],
    // 正式审查记录决定卡片展示内容；必须进入共享结果身份摘要，
    // 覆盖确认卡最后快照之后、写入之前只改正式 review.unverified 的窗口。
    formalReview: formalReviewDigestFields(review),
  }))
}

/**
 * 从持久化 state 派生当前单工作区实施结果的只读验收 binding。
 *
 * @param {object} state 任务存储快照（tasks/attempts/reviews/approvals）
 * @param {string} taskId 任务 ID
 * @returns {{ ok: true, binding: object } | { ok: false, code: string, message: string, details?: object }}
 */
export function deriveResultAcceptanceBinding(state, taskId) {
  if (!state || typeof state !== 'object' || !nonEmptyString(taskId)) {
    return fail('acceptance/invalid-input', '需要 state 与 taskId')
  }
  const id = taskId.trim()
  const task = state.tasks?.[id]
  if (!task || typeof task !== 'object') return fail('acceptance/task-missing', `未知任务：${id}`, { taskId: id })
  if (task.kind === 'cross-workspace' || nonEmptyString(task.subtaskId) || !isCodeTask(task)) {
    return fail('acceptance/unsupported-task', '仅支持单工作区实施结果验收', { taskId: id })
  }
  if (task.acceptance) {
    return fail('acceptance/already-accepted', '任务已有验收记录；不能再派生新的结果 binding', { taskId: id })
  }
  if (task.status !== 'reviewed') {
    return fail('acceptance/not-reviewed', `任务状态不是 reviewed：${String(task.status)}`, { taskId: id })
  }

  const fact = task.implementationReview
  if (!fact || !Array.isArray(fact.rounds) || fact.rounds.length === 0) {
    return fail('acceptance/review-missing', '任务没有实施审查轮次', { taskId: id })
  }
  const latest = fact.rounds.at(-1)
  if (!latest || typeof latest !== 'object') {
    return fail('acceptance/review-missing', '最新实施审查轮缺失', { taskId: id })
  }
  if (!Number.isSafeInteger(latest.round) || latest.round < 1) {
    return fail('acceptance/rounds-malformed', '最新审查轮 round 非正整数', { taskId: id })
  }
  // 轮次必须从 1 连续递增且与 fact.round 一致；不做历史搜索。
  for (let index = 0; index < fact.rounds.length; index += 1) {
    if (!fact.rounds[index] || fact.rounds[index].round !== index + 1) {
      return fail('acceptance/rounds-malformed', '审查轮次不连续', { taskId: id, index })
    }
  }
  if (fact.round !== latest.round || fact.rounds.length !== latest.round) {
    return fail('acceptance/rounds-malformed', '审查轮次与最新轮不一致', { taskId: id })
  }
  if (latest.verdict !== 'passed') {
    return fail('acceptance/latest-review-not-passed', '最新审查轮不是 passed；不回溯更早轮次', {
      taskId: id,
      round: latest.round,
      verdict: latest.verdict ?? null,
    })
  }
  if (fact.status !== 'reviewed' || task.reviewVerdict !== 'passed') {
    return fail('acceptance/review-not-passed', '最新审查未以 passed 结束', {
      taskId: id,
      reviewStatus: fact.status ?? null,
      reviewVerdict: task.reviewVerdict ?? null,
    })
  }
  if (
    !nonEmptyString(latest.reviewId)
    || !nonEmptyString(latest.reviewAttemptId)
    || !nonEmptyString(latest.reviewedAt)
  ) {
    return fail('acceptance/latest-review-malformed', '最新审查轮缺少 reviewId/reviewAttemptId/reviewedAt', {
      taskId: id,
    })
  }

  const implementation = task.implementation
  if (!implementation || !nonEmptyString(implementation.attemptId)) {
    return fail('acceptance/implementation-missing', '任务没有首次实施事实', { taskId: id })
  }
  let expectedImplementationAttemptId = null
  if (latest.round === 1) {
    if (fact.rework) {
      return fail('acceptance/result-not-current', '第一轮 passed 但存在返工记录；结果身份不一致', { taskId: id })
    }
    expectedImplementationAttemptId = implementation.attemptId
  } else if (latest.round === 2) {
    const rework = fact.rework
    if (
      !rework
      || rework.round !== 1
      || !nonEmptyString(rework.attemptId)
      || rework.attemptId !== latest.executionAttemptId
    ) {
      return fail('acceptance/result-not-current', '返工第二轮的实施 attempt 与最新轮不一致', {
        taskId: id,
        latestExecutionAttemptId: latest.executionAttemptId ?? null,
        reworkAttemptId: rework?.attemptId ?? null,
      })
    }
    expectedImplementationAttemptId = rework.attemptId
  } else {
    return fail('acceptance/unsupported-round', '当前仅支持首轮或一次返工后的结果', { taskId: id, round: latest.round })
  }
  if (latest.executionAttemptId !== expectedImplementationAttemptId) {
    return fail('acceptance/result-not-current', '最新轮 executionAttemptId 不是当前实施 attempt', {
      taskId: id,
      expectedImplementationAttemptId,
      latestExecutionAttemptId: latest.executionAttemptId ?? null,
    })
  }

  const implAttempt = state.attempts?.[expectedImplementationAttemptId]
  if (!implAttempt || typeof implAttempt !== 'object') {
    return fail('acceptance/attempt-missing', '当前实施 attempt 缺失', {
      taskId: id,
      attemptId: expectedImplementationAttemptId,
    })
  }
  if (implAttempt.taskId !== id || implAttempt.kind !== 'implementation') {
    return fail('acceptance/result-not-current', '当前实施 attempt 不属于该任务或类型不符', {
      taskId: id,
      attemptId: expectedImplementationAttemptId,
    })
  }
  if (implAttempt.status !== 'reported') {
    return fail('acceptance/result-not-current', `当前实施 attempt 状态不是 reported：${String(implAttempt.status)}`, {
      taskId: id,
      attemptId: expectedImplementationAttemptId,
    })
  }
  if (latest.round === 2) {
    if (implAttempt.reworkRound !== 1 || implAttempt.parentAttemptId !== implementation.attemptId) {
      return fail('acceptance/result-not-current', '返工实施 attempt 的轮次/父 attempt 不一致', {
        taskId: id,
        attemptId: expectedImplementationAttemptId,
      })
    }
  } else if (implAttempt.reworkRound !== undefined && implAttempt.reworkRound !== null) {
    return fail('acceptance/result-not-current', '首轮实施 attempt 带有返工轮次', {
      taskId: id,
      attemptId: expectedImplementationAttemptId,
    })
  }

  const reviewAttempt = state.attempts?.[latest.reviewAttemptId]
  if (!reviewAttempt || typeof reviewAttempt !== 'object') {
    return fail('acceptance/review-attempt-missing', '审查 attempt 缺失', {
      taskId: id,
      reviewAttemptId: latest.reviewAttemptId,
    })
  }
  if (
    reviewAttempt.taskId !== id
    || reviewAttempt.kind !== 'review'
    || reviewAttempt.phase !== 'implementation'
  ) {
    return fail('acceptance/review-mismatch', '审查 attempt 类型/阶段不符', {
      taskId: id,
      reviewAttemptId: latest.reviewAttemptId,
    })
  }
  if (reviewAttempt.status !== 'passed') {
    return fail('acceptance/review-not-passed', `审查 attempt 状态不是 passed：${String(reviewAttempt.status)}`, {
      taskId: id,
      reviewAttemptId: latest.reviewAttemptId,
    })
  }
  if (
    reviewAttempt.forAttemptId !== expectedImplementationAttemptId
    || reviewAttempt.reviewRound !== latest.round
  ) {
    return fail('acceptance/review-mismatch', '审查 attempt 与最新轮/实施 attempt 不匹配', {
      taskId: id,
      reviewAttemptId: latest.reviewAttemptId,
    })
  }

  const review = state.reviews?.[latest.reviewId]
  if (!review || typeof review !== 'object') {
    return fail('acceptance/review-missing', '审查记录缺失', { taskId: id, reviewId: latest.reviewId })
  }
  if (
    review.taskId !== id
    || review.id !== latest.reviewId
    || review.attemptId !== latest.reviewAttemptId
    || review.phase !== 'implementation'
    || review.round !== latest.round
    || review.forAttemptId !== expectedImplementationAttemptId
    || review.reviewedAt !== latest.reviewedAt
    || review.verdict !== 'passed'
  ) {
    return fail('acceptance/review-mismatch', '审查记录与最新轮/实施 attempt 不匹配', {
      taskId: id,
      reviewId: latest.reviewId,
    })
  }
  // 当前 attempt 必须是最新轮正式审查 attempt；不能只核 review 记录。
  if (task.currentAttemptId !== latest.reviewAttemptId) {
    return fail('acceptance/review-mismatch', '任务当前 attempt 不是最新审查 attempt', {
      taskId: id,
      currentAttemptId: task.currentAttemptId ?? null,
      reviewAttemptId: latest.reviewAttemptId,
    })
  }

  if (!nonEmptyString(task.workspace?.path)) {
    return fail('acceptance/workspace-missing', '任务缺少单工作区路径', { taskId: id })
  }
  if (!nonEmptyString(task.plan?.version)) {
    return fail('acceptance/plan-missing', '任务缺少方案版本', { taskId: id })
  }
  if (!nonEmptyString(task.activeApprovalId)) {
    return fail('acceptance/approval-missing', '任务没有生效中的批准', { taskId: id })
  }
  const approval = state.approvals?.[task.activeApprovalId]
  if (!approval || typeof approval !== 'object' || approval.taskId !== id) {
    return fail('acceptance/approval-missing', '批准记录缺失或不属于该任务', {
      taskId: id,
      approvalId: task.activeApprovalId,
    })
  }
  if (approval.planVersion !== task.plan?.version) {
    return fail('acceptance/approval-mismatch', '批准绑定的方案版本与任务当前方案不一致', {
      taskId: id,
      approvalPlanVersion: approval.planVersion ?? null,
      planVersion: task.plan?.version ?? null,
    })
  }
  const approvedWorkspaces = Array.isArray(approval.workspaces) ? approval.workspaces : []
  if (!approvedWorkspaces.some((path) => pathKey(path) === pathKey(task.workspace.path))) {
    return fail('acceptance/approval-mismatch', '任务工作区不在批准范围内', {
      taskId: id,
      workspace: task.workspace.path,
    })
  }
  if (implAttempt.approvalId !== task.activeApprovalId) {
    return fail('acceptance/approval-mismatch', '实施 attempt 的批准引用与任务当前批准不一致', {
      taskId: id,
      attemptApprovalId: implAttempt.approvalId ?? null,
      activeApprovalId: task.activeApprovalId,
    })
  }
  if (implAttempt.planVersion !== task.plan.version) {
    return fail('acceptance/plan-mismatch', '实施 attempt 的方案版本与任务当前方案不一致', {
      taskId: id,
      attemptPlanVersion: implAttempt.planVersion ?? null,
      planVersion: task.plan.version,
    })
  }

  const worktree = task.worktree
  if (
    !worktree
    || !nonEmptyString(worktree.path)
    || !nonEmptyString(worktree.branch)
    || !nonEmptyString(worktree.baseCommit)
  ) {
    return fail('acceptance/worktree-missing', '任务缺少完整的 worktree 身份', { taskId: id })
  }
  if (worktree.approvalId !== task.activeApprovalId || worktree.planVersion !== task.plan.version) {
    return fail('acceptance/worktree-mismatch', 'worktree 的批准/方案引用与当前不一致', {
      taskId: id,
      worktreeApprovalId: worktree.approvalId ?? null,
      worktreePlanVersion: worktree.planVersion ?? null,
    })
  }

  if (isStopFenced(task)) {
    return fail('acceptance/stopped', '任务处于停止栅栏；不能派生验收 binding', { taskId: id, status: task.status })
  }
  const stopEpoch = currentStopEpoch(task)
  if (!Number.isSafeInteger(implAttempt.stopEpoch) || implAttempt.stopEpoch !== stopEpoch) {
    return fail('acceptance/stop-epoch-changed', '停止代次与当前实施 attempt 不一致', {
      taskId: id,
      stopEpoch,
      attemptStopEpoch: implAttempt.stopEpoch ?? null,
    })
  }

  const binding = {
    kind: RESULT_ACCEPTANCE_BINDING_KIND,
    taskId: id,
    workspace: task.workspace.path,
    planVersion: task.plan.version,
    approvalId: task.activeApprovalId,
    implementationAttemptId: expectedImplementationAttemptId,
    reviewAttemptId: latest.reviewAttemptId,
    reviewId: latest.reviewId,
    reviewRound: latest.round,
    reviewedAt: latest.reviewedAt,
    verdict: 'passed',
    stopEpoch,
    worktree: Object.freeze({
      path: worktree.path,
      branch: worktree.branch,
      baseCommit: worktree.baseCommit,
    }),
  }
  binding.resultDigest = bindingDigest(binding, latest, review)
  return { ok: true, binding: Object.freeze(binding) }
}
