/**
 * 同任务只读方案修订的纯协调事实（task-72 首阶段）。
 *
 * 本模块只做只读来源证明与摘要，不写 store、不调 gateway。
 * 首版仅允许单工作区、`review_blocked` 的分析任务；来源必须是：
 * 当前 plan 指向的报告 + 该报告的当前正式阻断审查（review 的 parentAttemptId
 * 必须等于报告的 analysis attempt），且报告/审查都只能唯一关联。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

import { currentStopEpoch, isStopFenced } from './stop-epoch.js'
import { isCrossWorkspaceTask } from './subtasks.js'
import { nonEmptyString } from './util/strings.js'

export const ANALYSIS_REVISION_KIND = 'analysis-revision'
export const ANALYSIS_REVISION_CAPABILITY_KIND = ANALYSIS_REVISION_KIND

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

function digest(value) {
  return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex')
}

function reportDigest(report) {
  return digest({
    id: report.id ?? null,
    taskId: report.taskId ?? null,
    attemptId: report.attemptId ?? null,
    kind: report.kind ?? null,
    summary: typeof report.summary === 'string' ? report.summary : null,
    findings: Array.isArray(report.findings) ? report.findings : null,
    evidence: Array.isArray(report.evidence) ? report.evidence : null,
    createdAt: report.createdAt ?? null,
  })
}

function reviewDigest(review) {
  return digest({
    id: review.id ?? null,
    taskId: review.taskId ?? null,
    attemptId: review.attemptId ?? null,
    parentAttemptId: review.parentAttemptId ?? null,
    phase: review.phase ?? null,
    verdict: review.verdict ?? null,
    summary: typeof review.summary === 'string' ? review.summary : null,
    blocking: Array.isArray(review.blocking) ? review.blocking : null,
    reviewedAt: review.reviewedAt ?? null,
  })
}

function planDigest(plan) {
  return digest({
    version: plan.version ?? null,
    sequence: plan.sequence ?? null,
    reportId: plan.reportId ?? null,
    summary: typeof plan.summary === 'string' ? plan.summary : null,
    findings: Array.isArray(plan.findings) ? plan.findings : null,
    evidence: Array.isArray(plan.evidence) ? plan.evidence : null,
    updatedAt: plan.updatedAt ?? null,
  })
}

function fail(code, message, details = {}) {
  return { ok: false, code, message, details }
}

/**
 * 只读证明修订来源并生成 canonical binding。
 * @param {object} state
 * @param {string} taskId
 */
export function deriveAnalysisRevisionSource(state, taskId) {
  if (!nonEmptyString(taskId)) return fail('analysis-revision/task-required', '修订来源缺少 taskId')
  const task = state?.tasks?.[taskId]
  if (!task) return fail('analysis-revision/task-not-found', '未知任务', { taskId })
  if (isCrossWorkspaceTask(task)) {
    return fail('analysis-revision/cross-workspace', '首版只支持单工作区分析任务', { taskId })
  }
  if (task.status !== 'review_blocked') {
    return fail('analysis-revision/state-not-eligible', '首版只允许审查阻断的单工作区分析任务修订', {
      taskId,
      status: task.status ?? null,
    })
  }
  if (nonEmptyString(task.activeApprovalId)) {
    return fail('analysis-revision/approval-active', '任务已有生效批准；不把只读修订当作重新批准', { taskId })
  }
  if (task.worktree || task.implementation || task.acceptance) {
    return fail('analysis-revision/implementation-present', '任务已有实施/验收事实；不能走只读修订', { taskId })
  }
  if (isStopFenced(task)) return fail('analysis-revision/stopped', '任务处于停止栅栏；不能发起修订', { taskId })

  const plan = task.plan
  if (!plan || !nonEmptyString(plan.version) || !nonEmptyString(plan.reportId)) {
    return fail('analysis-revision/plan-missing', '任务缺少当前方案或方案指向的报告', { taskId })
  }
  if (!Array.isArray(task.reportIds) || !Array.isArray(task.reviewIds)) {
    return fail('analysis-revision/source-missing', '任务缺少报告/审查索引', { taskId })
  }
  const reportOccurrences = task.reportIds.filter((id) => id === plan.reportId).length
  if (reportOccurrences !== 1) {
    return fail('analysis-revision/report-ambiguous', '当前方案指向的报告不能唯一关联', {
      taskId,
      reportId: plan.reportId,
      occurrences: reportOccurrences,
    })
  }
  const report = state?.reports?.[plan.reportId]
  if (!report) return fail('analysis-revision/report-missing', '当前方案指向的报告不存在', { taskId })
  if (report.taskId !== taskId || report.kind !== 'analysis' || !nonEmptyString(report.attemptId)) {
    return fail('analysis-revision/report-invalid', '报告与任务/分析 attempt 的关联不成立', { taskId })
  }

  const reviewCandidates = task.reviewIds
    .map((id) => state?.reviews?.[id])
    .filter((review) => review
      && review.taskId === taskId
      && review.phase === 'analysis'
      && review.verdict === 'blocked')
  if (reviewCandidates.length === 0) {
    return fail('analysis-revision/review-missing', '没有可证明的正式阻断审查', { taskId })
  }
  if (reviewCandidates.length > 1) {
    return fail('analysis-revision/review-ambiguous', '正式阻断审查不能唯一定位', {
      taskId,
      reviewIds: reviewCandidates.map((review) => review.id),
    })
  }
  const review = reviewCandidates[0]
  if (!nonEmptyString(review.id) || !nonEmptyString(review.attemptId) || !nonEmptyString(review.parentAttemptId)) {
    return fail('analysis-revision/review-invalid', '审查缺少审查 attempt 或父分析 attempt', { taskId })
  }
  if (review.parentAttemptId !== report.attemptId) {
    return fail('analysis-revision/review-parent-mismatch', '审查的父分析 attempt 与报告 attempt 不一致', {
      taskId,
      reportAttemptId: report.attemptId,
      reviewParentAttemptId: review.parentAttemptId,
    })
  }
  if (task.currentAttemptId !== review.attemptId) {
    return fail('analysis-revision/current-attempt-mismatch', '任务当前 attempt 不是该正式阻断审查 attempt', {
      taskId,
      currentAttemptId: task.currentAttemptId ?? null,
      reviewAttemptId: review.attemptId,
    })
  }
  if (task.reviewVerdict !== 'blocked') {
    return fail('analysis-revision/review-not-current', '任务当前审查结论不是 blocked', { taskId })
  }
  if (task.integration) {
    return fail('analysis-revision/integration-present', '任务已有持久集成事实；不能走只读修订', { taskId })
  }

  const revisions = Array.isArray(task.analysisRevisions) ? task.analysisRevisions : []
  if (task.analysisRevision || revisions.some((item) => item?.sourceReportId === report.id)) {
    return fail('analysis-revision/already-dispatched', '该来源报告已有修订记录；同报告只允许一次修订', {
      taskId,
      sourceReportId: report.id,
    })
  }

  const stopEpoch = currentStopEpoch(task)
  if (!Number.isSafeInteger(stopEpoch) || stopEpoch < 0) {
    return fail('analysis-revision/stop-epoch-invalid', '任务停止代次非法', { taskId })
  }

  const binding = Object.freeze({
    kind: ANALYSIS_REVISION_KIND,
    taskId,
    sourceTaskStatus: task.status,
    sourceReportId: report.id,
    sourceReportAttemptId: report.attemptId,
    sourceReportDigest: reportDigest(report),
    sourceReportCreatedAt: report.createdAt ?? null,
    sourceReviewId: review.id,
    sourceReviewAttemptId: review.attemptId,
    sourceReviewParentAttemptId: review.parentAttemptId,
    sourceReviewVerdict: review.verdict,
    sourceReviewReviewedAt: review.reviewedAt ?? null,
    sourceReviewDigest: reviewDigest(review),
    sourcePlanVersion: plan.version,
    sourcePlanSequence: Number.isSafeInteger(plan.sequence) ? plan.sequence : null,
    sourcePlanReportId: plan.reportId,
    sourcePlanDigest: planDigest(plan),
    sourceStopEpoch: stopEpoch,
  })

  return {
    ok: true,
    task,
    report,
    review,
    plan,
    binding,
    display: {
      taskId,
      title: task.title ?? null,
      workspace: task.workspace?.path ?? null,
      reportId: report.id,
      reportSummary: report.summary ?? null,
      reportCreatedAt: report.createdAt ?? null,
      reportFindings: Array.isArray(report.findings) ? report.findings.slice(0, 20) : [],
      reviewId: review.id,
      reviewVerdict: review.verdict,
      reviewSummary: review.summary ?? null,
      reviewReviewedAt: review.reviewedAt ?? null,
      blocking: Array.isArray(review.blocking)
        ? review.blocking.slice(0, 20).map((item) => ({
            issue: String(item?.issue ?? '').slice(0, 400),
            evidence: Array.isArray(item?.evidence)
              ? item.evidence.slice(0, 20).map((entry) => String(entry).slice(0, 200))
              : [],
          }))
        : [],
      planVersion: plan.version,
      planSummary: plan.summary ?? null,
    },
  }
}

/** 来源事实精确比较；只比较业务绑定，不比较 owner。 */
export function sameAnalysisRevisionBinding(left, right) {
  return isDeepStrictEqual(left, right)
}

/** 修订分析提示词/尝试的稳定业务键；请求 ID 由它派生，不复用首次分析固定键。 */
export function analysisRevisionRequestId(taskId, revisionId) {
  return `${taskId}:analysis-revision:${revisionId}`
}

export function isAnalysisRevisionAttempt(attempt) {
  return Boolean(attempt && (nonEmptyString(attempt.revisionId) || nonEmptyString(attempt.revisionOfReportId)))
}

function normalizeHubBinding(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  if (!nonEmptyString(entry.sessionId)) return null
  return { sessionId: entry.sessionId.trim(), boundAt: entry.boundAt ?? null }
}

function validateCapabilityBinding(binding) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return false
  return binding.kind === ANALYSIS_REVISION_KIND
    && nonEmptyString(binding.taskId)
    && nonEmptyString(binding.sourceReportId)
    && nonEmptyString(binding.sourceReviewId)
    && typeof binding.sourceReviewDigest === 'string'
    && typeof binding.sourceReportDigest === 'string'
    && typeof binding.sourcePlanDigest === 'string'
    && Number.isSafeInteger(binding.sourceStopEpoch)
    && binding.sourceStopEpoch >= 0
}

/**
 * 修订动作的进程内单次授权（task-72 返修）。
 *
 * 只有 `runGranted` 的 ALS 回调内拿到的随机 actionId 能被 resolver.consume；
 * 普通调用方即使持有 prepare 派生出的完整 binding/hubBinding 也无法伪造授权。
 */
export function createAnalysisRevisionCapability({ now = Date.now, ttlMs = 60_000 } = {}) {
  const frames = new AsyncLocalStorage()
  const entries = new Map()
  const pending = new Set()
  let disposed = false

  const resolver = {
    resolve: async () => ({ ok: false, reason: 'confirmation-required' }),
    async consume(input = {}) {
      const { actionId, taskId, kind, binding, hubSessionId, hubBinding: rawHubBinding } = input ?? {}
      if (!nonEmptyString(actionId)) return { ok: false, reason: 'action-id-missing' }
      const entry = entries.get(actionId.trim())
      if (!entry || frames.getStore() !== entry) return { ok: false, reason: 'not-trusted' }
      if (entry.used) return { ok: false, reason: 'already-consumed' }
      if (now() >= entry.expiresAt) return { ok: false, reason: 'expired' }
      if (kind !== ANALYSIS_REVISION_KIND || !validateCapabilityBinding(binding)) {
        return { ok: false, reason: 'unsupported-kind-or-binding' }
      }
      const hubBinding = normalizeHubBinding(rawHubBinding)
      if (!nonEmptyString(hubSessionId)) return { ok: false, reason: 'hub-session-missing' }
      if (!hubBinding) return { ok: false, reason: 'hub-binding-missing' }
      if (hubBinding.sessionId !== hubSessionId.trim() || hubBinding.sessionId !== entry.hubSessionId) {
        return { ok: false, reason: 'hub-session-mismatch' }
      }
      if (!isDeepStrictEqual(hubBinding, entry.hubBinding)) return { ok: false, reason: 'hub-binding-mismatch' }
      if (taskId !== entry.binding.taskId || !isDeepStrictEqual(binding, entry.binding)) {
        return { ok: false, reason: 'binding-mismatch' }
      }
      entry.used = true
      return {
        ok: true,
        actor: 'local-client',
        binding: structuredClone(entry.binding),
        hubSessionId: entry.hubSessionId,
        hubBinding: structuredClone(entry.hubBinding),
        consumedAt: new Date(now()).toISOString(),
      }
    },
  }

  return {
    kind: ANALYSIS_REVISION_KIND,
    resolver,
    dispose() {
      disposed = true
      entries.clear()
      pending.clear()
    },
    async runGranted(binding, callback, options = {}) {
      if (disposed) throw new Error('analysis revision capability disposed')
      if (!validateCapabilityBinding(binding)) throw new Error('invalid analysis revision binding')
      const hubBinding = normalizeHubBinding(options?.hubBinding)
      if (!nonEmptyString(options?.hubSessionId) || !hubBinding) {
        throw new Error('analysis revision capability requires hub binding')
      }
      if (hubBinding.sessionId !== options.hubSessionId.trim()) {
        throw new Error('analysis revision capability hub session mismatch')
      }
      const key = `${ANALYSIS_REVISION_KIND}:${binding.taskId}`
      if (pending.has(key)) throw new Error('analysis revision confirmation already in progress')
      const actionId = randomUUID()
      const entry = {
        binding: structuredClone(binding),
        hubSessionId: hubBinding.sessionId,
        hubBinding,
        used: false,
        expiresAt: now() + ttlMs,
      }
      pending.add(key)
      entries.set(actionId, entry)
      try {
        return await frames.run(entry, () => callback(actionId))
      } finally {
        entries.delete(actionId)
        pending.delete(key)
      }
    },
  }
}
