/**
 * 用户验收（票 15）：记录「用户接受这个结果」，**不构成集成许可**。
 *
 * 验收记录绑定任务、执行尝试、独立审查尝试与审查轮次，另带方案版本与批准引用；
 * 代码任务验收后进入 `accepted`，仍需单独的集成批准与集成验证；纯分析任务验收即完成。
 * 这里只放纯逻辑，状态落盘与通知在 `integration-service.js`。
 */
import { nonEmptyString } from './util/strings.js'
import { ConflictError } from './errors.js'

const MAX_NOTE = 1000

/** 是否为代码任务（有 worktree 或实施尝试），需要集成。 */
export function isCodeTask(task) {
  return Boolean(task?.worktree || task?.implementation)
}

/**
 * 代码任务的验收证据：最近一轮 `passed` 的实施审查，绑定哪次实施尝试与哪份审查结论。
 * 找不到审查通过证据时拒绝验收，不凭任务状态猜测。
 * @param {object} task
 */
export function codeTaskAcceptanceEvidence(task) {
  const rounds = Array.isArray(task?.implementationReview?.rounds) ? task.implementationReview.rounds : []
  const round =
    [...rounds].reverse().find((item) => item?.verdict === 'passed' && nonEmptyString(item.reviewId)) ?? null
  if (!round) {
    throw new ConflictError('acceptance-evidence-missing', '任务没有可绑定的实施审查通过结论；不能记录验收', {
      details: { taskId: task?.id ?? null, status: task?.status ?? null },
    })
  }
  return {
    executionAttemptId: round.executionAttemptId ?? null,
    reviewAttemptId: round.reviewAttemptId ?? null,
    reviewId: round.reviewId ?? null,
    reviewRound: Number.isInteger(round.round) ? round.round : null,
  }
}

/**
 * 纯分析任务的验收证据：最后一次分析报告与最后一次分析审查。
 * @param {object} state 状态快照
 * @param {object} task
 */
export function analysisAcceptanceEvidence(state, task) {
  const latestReport =
    [...(task?.reportIds ?? [])].map((id) => state?.reports?.[id]).filter(Boolean).at(-1) ?? null
  const latestReview =
    [...(task?.reviewIds ?? [])].map((id) => state?.reviews?.[id]).filter(Boolean).at(-1) ?? null
  return {
    executionAttemptId: latestReport?.attemptId ?? null,
    reviewAttemptId: latestReview?.attemptId ?? null,
    reviewId: latestReview?.id ?? null,
    reviewRound: null,
  }
}

/**
 * 构造验收记录（未持久化）。
 * 验收来源必须由调用方传入**已校验**的可信用户动作 `grantedBy`（来自
 * `resolveUserActionSource({ kind:'acceptance' })`）；不再接受调用方自报的 `by` 作为授权依据。
 * 跨工作区总任务（票 20）额外绑定各子任务的实施尝试/审查轮次与联调证据摘要；
 * 单工作区任务保持既有字段不变（`subtaskEvidence` 为空数组）。
 * @param {{ id: string, task: object, evidence: object, grantedBy: object, note?: string | null, at: string,
 *   subtaskEvidence?: object[], jointVerification?: object | null }} input
 */
export function buildAcceptance({
  id,
  task,
  evidence,
  grantedBy,
  note = null,
  at,
  subtaskEvidence = [],
  jointVerification = null,
}) {
  const actor = nonEmptyString(grantedBy?.actor) ? grantedBy.actor.trim() : null
  return {
    id,
    taskId: task.id,
    intent: task.intent ?? 'analysis',
    executionAttemptId: evidence.executionAttemptId ?? null,
    reviewAttemptId: evidence.reviewAttemptId ?? null,
    reviewId: evidence.reviewId ?? null,
    reviewRound: evidence.reviewRound ?? null,
    planVersion: task.plan?.version ?? null,
    approvalId: task.activeApprovalId ?? null,
    // 验收人来自可信用户动作（无 actor 时只保留来源动作，不伪装成某个用户）。
    by: actor ?? (nonEmptyString(grantedBy?.actionId) ? `action:${grantedBy.actionId.trim()}` : 'user'),
    source: grantedBy
      ? {
          kind: grantedBy.kind ?? 'user-action',
          actionId: grantedBy.actionId ?? null,
          actor,
        }
      : null,
    note: typeof note === 'string' && note.trim() !== '' ? note.trim().slice(0, MAX_NOTE) : null,
    acceptedAt: at,
    // 票 20：跨工作区总任务绑定各子任务尝试/审查轮次与联调证据；单任务为空。
    subtaskEvidence: (Array.isArray(subtaskEvidence) ? subtaskEvidence : []).map((item) => ({
      subtaskId: item.subtaskId ?? null,
      workspace: item.workspace ?? null,
      executionAttemptId: item.executionAttemptId ?? null,
      reviewAttemptId: item.reviewAttemptId ?? null,
      reviewId: item.reviewId ?? null,
      reviewRound: Number.isInteger(item.reviewRound) ? item.reviewRound : null,
      worktree: item.worktree ? { ...item.worktree } : null,
    })),
    jointVerification: jointVerification
      ? {
          status: jointVerification.status ?? null,
          verifiedAt: jointVerification.verifiedAt ?? null,
          summary: jointVerification.summary ?? null,
          evidenceCount: Number.isInteger(jointVerification.evidenceCount)
            ? jointVerification.evidenceCount
            : 0,
        }
      : null,
  }
}

/** 验收记录的对外视图（只暴露绑定与来源，不含无关正文）。 */
export function acceptanceView(acceptance) {
  if (!acceptance) return null
  return {
    id: acceptance.id,
    taskId: acceptance.taskId,
    intent: acceptance.intent,
    executionAttemptId: acceptance.executionAttemptId ?? null,
    reviewAttemptId: acceptance.reviewAttemptId ?? null,
    reviewId: acceptance.reviewId ?? null,
    reviewRound: acceptance.reviewRound ?? null,
    planVersion: acceptance.planVersion ?? null,
    approvalId: acceptance.approvalId ?? null,
    by: acceptance.by ?? null,
    source: acceptance.source ? { ...acceptance.source } : null,
    note: acceptance.note ?? null,
    acceptedAt: acceptance.acceptedAt ?? null,
    subtaskEvidence: (acceptance.subtaskEvidence ?? []).map((item) => ({
      subtaskId: item.subtaskId ?? null,
      workspace: item.workspace ?? null,
      executionAttemptId: item.executionAttemptId ?? null,
      reviewAttemptId: item.reviewAttemptId ?? null,
      reviewId: item.reviewId ?? null,
      reviewRound: item.reviewRound ?? null,
      worktree: item.worktree ? { ...item.worktree } : null,
    })),
    jointVerification: acceptance.jointVerification ? { ...acceptance.jointVerification } : null,
  }
}
