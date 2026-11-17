/**
 * 实施结果的独立审查与一轮自动返工（票 14）。
 *
 * 编排边界（由 hub-service 的会话回报入口转入）：
 * - `onImplementationTurnEnd`：实施尝试回合结束 → 记录**执行自报**、由协调层读取**实际差异**
 *   （客观验证输入）与未验证项 → 派发执行会话之外的**只读审查会话**。
 * - `onImplementationReviewTurnEnd`：记录**独立审查结论**；passed 才算通过；blocked 且在原批准
 *   范围内自动把问题交回**原实施会话**返工（不新建会话、不换 worktree、不换批准），返工后复审；
 *   第二轮仍 blocked 或审查要求扩大范围 → `needs_attention`，不无限循环。
 * - 审查尝试固定 `read-only` sandbox，且报告若声称产生写入判为边界违例，不会解释为通过。
 *
 * 本模块只做编排与事实记录；停止在 stop-service.js（票 13）、清理在 cleanup-service.js
 * （票 16），均已实现，不在本模块重做。
 */
import { nonEmptyString } from './util/strings.js'
import { findApproval } from './approval.js'
import { appendHistory } from './history.js'
import { buildImplementationReviewPrompt, buildReworkPrompt } from './prompts.js'
import { READ_ONLY } from './read-only-policy.js'
import { parseImplementationReport, parseReviewVerdict } from './report-parser.js'
import {
  MAX_AUTOMATIC_REWORKS,
  buildUnverifiedItems,
  decideImplementationReviewOutcome,
  reviewAttention,
  reviewUnverifiedItems,
} from './review-outcome.js'
import { currentStopEpoch, isAttemptEpochCurrent, isStopFenced } from './stop-epoch.js'

export const IMPLEMENTATION_PHASE = 'implementation'
export const IMPLEMENTATION_REVIEW_SANDBOX_MODE = READ_ONLY
const IMPLEMENTATION_SANDBOX_MODE = 'workspace-write'
const MAX_DIFF_FILES = 200
const MAX_DIFF_SUMMARY = 4000

function implementationReviewTitle(title) {
  const text = `实施审查：${String(title ?? '')}`.trim()
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

function truncate(value, limit) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function normalizeVerification(value, fallback = {}) {
  if (!value || typeof value !== 'object') {
    return {
      status: 'unavailable',
      code: fallback.code ?? 'change-set-unavailable',
      message: fallback.message ?? '未能读取实际差异',
      capturedAt: fallback.capturedAt ?? null,
    }
  }
  return {
    status: 'available',
    source: nonEmptyString(value.source) ? value.source.trim() : 'git-diff',
    baseCommit: nonEmptyString(value.baseCommit) ? value.baseCommit.trim() : (fallback.baseCommit ?? null),
    headCommit: nonEmptyString(value.headCommit) ? value.headCommit.trim() : null,
    files: (Array.isArray(value.files) ? value.files : [])
      .slice(0, MAX_DIFF_FILES)
      .filter((file) => file && typeof file === 'object' && nonEmptyString(file.path))
      .map((file) => ({
        path: String(file.path).trim().replace(/\\/g, '/'),
        status: nonEmptyString(file.status) ? file.status.trim() : 'modified',
        additions: Number.isInteger(file.additions) ? file.additions : null,
        deletions: Number.isInteger(file.deletions) ? file.deletions : null,
      })),
    summary: truncate(value.summary, MAX_DIFF_SUMMARY),
    capturedAt: fallback.capturedAt ?? null,
  }
}

export class ImplementationReviewCoordinator {
  /**
   * @param {object} options
   * @param {object} options.store 任务存储
   * @param {object} options.gateway 会话网关（createSession/prompt）
   * @param {object} options.clock 时钟
   * @param {object} options.ids 标识生成
   * @param {object | null} [options.git] git 端口；有 `summarizeChanges` 时读取实际差异
   * @param {string} [options.reviewSandboxMode] 审查会话 sandbox（固定 read-only）
   * @param {number} [options.maxReworks] 原批准范围内自动返工轮数上限（首版 1）
   * @param {Function | null} [options.notify] 关键事件通知端口（票 11）：(stateDraft, event) => void
   * @param {Function | null} [options.scheduleRetrospective] 复盘登记端口（票 22）：
   *   (stateDraft, event) => { scheduled, retrospectiveId? }；只登记待派发，不创建会话
   */
  constructor({
    store,
    gateway,
    clock,
    ids,
    git = null,
    reviewSandboxMode = IMPLEMENTATION_REVIEW_SANDBOX_MODE,
    maxReworks = MAX_AUTOMATIC_REWORKS,
    notify = null,
    scheduleRetrospective = null,
  } = {}) {
    if (!store) throw new Error('ImplementationReviewCoordinator 需要任务存储（store）')
    if (!gateway) throw new Error('ImplementationReviewCoordinator 需要会话网关（gateway）')
    this.store = store
    this.gateway = gateway
    this.clock = clock
    this.ids = ids
    this.git = git
    this.notify = typeof notify === 'function' ? notify : null
    this.scheduleRetrospective = typeof scheduleRetrospective === 'function' ? scheduleRetrospective : null
    this.reviewSandboxMode = nonEmptyString(reviewSandboxMode) ? reviewSandboxMode.trim() : READ_ONLY
    const parsedMax = Number(maxReworks)
    this.maxReworks = Number.isInteger(parsedMax) && parsedMax >= 0 ? parsedMax : MAX_AUTOMATIC_REWORKS
  }

  // ---------------------------------------------------------------- 实施回合结束

  /**
   * 实施尝试回合结束：记录自报/实际差异/未验证项，并派发独立只读审查。
   * 重复或旧尝试的回报只进历史。
   * @param {object} attempt 已被协调层原子认领的实施尝试
   * @param {{ finalText?: string }} payload
   */
  async onImplementationTurnEnd(attempt, payload = {}) {
    const finalText = typeof payload.finalText === 'string' ? payload.finalText : ''
    const state = await this.store.read()
    const task = state.tasks[attempt.taskId]
    if (!task) return { outcome: 'ignored', reason: 'unknown-task' }
    if (task.currentAttemptId !== attempt.id) {
      await this.#recordHistory({
        kind: 'stale-implementation-report',
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId,
        requestId: attempt.requestId,
      })
      await this.#markAttempt(attempt.id, 'superseded')
      return { outcome: 'ignored', reason: 'stale-implementation-attempt' }
    }
    if (task.status !== 'implementing') {
      await this.#recordHistory({
        kind: 'stale-implementation-report',
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId,
        requestId: attempt.requestId,
        summary: `任务状态不是 implementing：${task.status}`,
      })
      await this.#markAttempt(attempt.id, 'superseded')
      return { outcome: 'ignored', reason: 'task-not-implementing' }
    }
    const fact = task.implementationReview ?? null
    if ((fact?.rounds ?? []).some((round) => round.executionAttemptId === attempt.id)) {
      await this.#recordHistory({
        kind: 'duplicate-implementation-report',
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId,
        requestId: attempt.requestId,
      })
      await this.#markAttempt(attempt.id, 'superseded')
      return { outcome: 'ignored', reason: 'implementation-already-reported' }
    }
    const round = (fact?.round ?? 0) + 1
    if (round > this.maxReworks + 1) {
      return this.#attention(attempt.taskId, attempt.id, {
        code: 'review-round-limit-exceeded',
        message: '实施审查轮次超过自动返工上限；等待用户决定，不再自动派发',
      })
    }

    const at = this.clock.now()
    const parsed = parseImplementationReport(finalText)
    const selfReport = parsed.ok
      ? {
          status: 'reported',
          attemptId: attempt.id,
          round,
          reportedAt: at,
          summary: parsed.report.summary,
          changes: parsed.report.changes,
          verification: parsed.report.verification,
          declaredUnverified: parsed.report.declaredUnverified,
          evidence: parsed.report.evidence,
        }
      : {
          status: 'unstructured',
          attemptId: attempt.id,
          round,
          reportedAt: at,
          summary: null,
          code: parsed.code,
          message: parsed.message,
          changes: [],
          verification: [],
          declaredUnverified: [],
          evidence: [],
        }
    const objectiveVerification = await this.#collectObjectiveVerification(task, { at })
    const unverified = buildUnverifiedItems({ selfReport, objectiveVerification })

    const roundRecord = {
      round,
      executionAttemptId: attempt.id,
      sessionId: attempt.sessionId,
      reportedAt: at,
      selfReport,
      objectiveVerification,
      unverified,
      reviewAttemptId: null,
      reviewId: null,
      verdict: null,
      blocking: [],
      scopeExpansion: false,
      reviewSummary: null,
      reviewedAt: null,
    }
    await this.store.mutate((draft) => {
      const target = draft.tasks[attempt.taskId]
      const currentAttempt = draft.attempts[attempt.id]
      if (!target || !currentAttempt) return
      currentAttempt.status = 'reported'
      currentAttempt.endedAt = at
      const review = target.implementationReview ?? {
        phase: IMPLEMENTATION_PHASE,
        round: 0,
        maxReworks: this.maxReworks,
        status: 'review_pending',
        rounds: [],
        rework: null,
      }
      review.round = round
      review.status = 'review_pending'
      review.rounds.push(roundRecord)
      target.implementationReview = review
      target.status = 'review_pending'
      target.updatedAt = at
    })
    return this.#dispatchReview({ taskId: attempt.taskId, executionAttemptId: attempt.id, round })
  }

  // ---------------------------------------------------------------- 实施审查结论

  /**
   * 实施审查尝试回合结束：记录审查结论并决定 通过 / 自动返工 / 交回用户。
   * @param {object} attempt 已被协调层原子认领的审查尝试
   * @param {{ finalText?: string }} payload
   */
  async onImplementationReviewTurnEnd(attempt, payload = {}) {
    const finalText = typeof payload.finalText === 'string' ? payload.finalText : ''
    const state = await this.store.read()
    const task = state.tasks[attempt.taskId]
    if (!task) return { outcome: 'ignored', reason: 'unknown-task' }
    const fact = task.implementationReview ?? null
    const roundRecord = (fact?.rounds ?? []).find((round) => round.reviewAttemptId === attempt.id) ?? null
    if (!roundRecord || fact.status !== 'review_running' || task.status !== 'review_running') {
      await this.#recordHistory({
        kind: 'stale-implementation-review',
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId,
        requestId: attempt.requestId,
        summary: this.#verdictSummary(finalText),
      })
      await this.#markAttempt(attempt.id, 'superseded')
      return { outcome: 'ignored', reason: 'stale-implementation-review' }
    }

    const parsed = parseReviewVerdict(finalText)
    if (!parsed.ok) {
      if (parsed.code === 'review-write-violation') {
        await this.#recordHistory({
          kind: 'review-write-violation',
          taskId: attempt.taskId,
          attemptId: attempt.id,
          sessionId: attempt.sessionId,
          requestId: attempt.requestId,
          summary: parsed.message,
        })
        return this.#attention(attempt.taskId, attempt.id, {
          code: 'review-write-violation',
          message: parsed.message,
          attemptStatus: 'read_only_violation',
        })
      }
      return this.#attention(attempt.taskId, attempt.id, {
        code: parsed.code,
        message: parsed.message,
      })
    }
    const verdict = parsed.verdict
    const round = roundRecord.round
    const decision = decideImplementationReviewOutcome({ verdict, round, maxReworks: this.maxReworks })
    const reviewId = this.ids.review()
    const at = this.clock.now()
    const reviewUnverified = reviewUnverifiedItems(verdict.unverified)
    const combinedUnverified = [...roundRecord.unverified, ...reviewUnverified]
    let retrospectiveScheduled = false

    await this.store.mutate((draft) => {
      const target = draft.tasks[attempt.taskId]
      const currentAttempt = draft.attempts[attempt.id]
      if (!target || !currentAttempt) return
      const current = target.implementationReview
      const record = current.rounds.find((item) => item.reviewAttemptId === attempt.id)
      currentAttempt.status = verdict.verdict
      currentAttempt.endedAt = at
      draft.reviews[reviewId] = {
        id: reviewId,
        taskId: attempt.taskId,
        attemptId: attempt.id,
        sessionId: attempt.sessionId,
        phase: IMPLEMENTATION_PHASE,
        round,
        forAttemptId: record.executionAttemptId,
        parentAttemptId: attempt.parentAttemptId ?? null,
        verdict: verdict.verdict,
        summary: verdict.summary,
        blocking: verdict.blocking,
        scopeExpansion: verdict.scopeExpansion === true,
        unverified: verdict.unverified,
        reviewedAt: at,
      }
      target.reviewIds.push(reviewId)
      target.reviewVerdict = verdict.verdict
      record.reviewId = reviewId
      record.verdict = verdict.verdict
      record.blocking = verdict.blocking
      record.scopeExpansion = verdict.scopeExpansion === true
      record.reviewSummary = verdict.summary
      record.reviewedAt = at
      record.unverified = combinedUnverified
      target.updatedAt = at

      if (decision.action === 'passed') {
        target.status = 'reviewed'
        current.status = 'reviewed'
        this.#notifyEvent(draft, {
          taskId: attempt.taskId,
          attemptId: attempt.id,
          type: 'delivery',
          kind: 'implementation-review-passed',
          title: target.title,
          detail: verdict.summary,
          at,
        })
        // 票 22：审查通过后只登记复盘待派发（同步、不建会话），不阻塞结果回传。
        retrospectiveScheduled = this.#scheduleRetrospective(draft, {
          taskId: attempt.taskId,
          trigger: 'implementation-review',
          phase: IMPLEMENTATION_PHASE,
          round,
          reviewId,
          attemptId: attempt.id,
        }).scheduled
        return
      }
      if (decision.action === 'rework') {
        target.status = 'implementing'
        current.status = 'rework_pending'
        return
      }
      const attention = reviewAttention({ reason: decision.reason, blocking: verdict.blocking })
      target.status = 'needs_attention'
      target.attention = {
        code: attention.code,
        message: attention.message,
        askedAt: at,
        details: { reviewId, round, blocking: verdict.blocking },
      }
      current.status = 'needs_attention'
      this.#notifyEvent(draft, {
        taskId: attempt.taskId,
        attemptId: attempt.id,
        type: 'decision',
        kind: attention.code,
        title: target.title,
        detail: attention.message,
        at,
      })
    })

    if (decision.action === 'needs_attention') {
      const next = await this.store.read()
      return { outcome: 'attention_required', taskId: attempt.taskId, error: next.tasks[attempt.taskId]?.attention ?? null }
    }
    if (decision.action === 'passed') {
      return { outcome: 'review_recorded', taskId: attempt.taskId, reviewId, retrospectiveScheduled }
    }
    return this.#dispatchRework({ taskId: attempt.taskId, round, reviewId })
  }

  // ---------------------------------------------------------------- 内部

  async #collectObjectiveVerification(task, { at }) {
    const worktree = task.worktree
    if (!worktree || !nonEmptyString(worktree.path)) {
      return {
        status: 'unavailable',
        code: 'worktree-missing',
        message: '任务没有 worktree，无法读取实际差异',
        capturedAt: at,
      }
    }
    if (!this.git || typeof this.git.summarizeChanges !== 'function') {
      return {
        status: 'unavailable',
        code: 'change-inspector-missing',
        message: '未配置实际差异读取端口；未能读取实际差异',
        capturedAt: at,
      }
    }
    try {
      const value = await this.git.summarizeChanges({
        repoPath: worktree.repoPath ?? null,
        worktreePath: worktree.path,
        baseCommit: worktree.baseCommit ?? null,
      })
      if (!value || value.status === 'unavailable') {
        return {
          status: 'unavailable',
          code: value?.code ?? 'change-set-unavailable',
          message: value?.message ?? '未能读取实际差异',
          capturedAt: at,
        }
      }
      return normalizeVerification(value, { baseCommit: worktree.baseCommit ?? null, capturedAt: at })
    } catch (error) {
      return {
        status: 'unavailable',
        code: 'change-set-read-failed',
        message: `读取实际差异失败：${String(error?.message ?? error)}`,
        capturedAt: at,
      }
    }
  }

  async #dispatchReview({ taskId, executionAttemptId, round }) {
    const state = await this.store.read()
    const task = state.tasks[taskId]
    if (!task) return { outcome: 'ignored', reason: 'unknown-task' }
    // 票 13：停止栅栏或停止代次推进后不派发审查，迟到报告只进历史。
    if (isStopFenced(task) || !isAttemptEpochCurrent(task, state.attempts[executionAttemptId])) {
      await this.#recordHistory({
        kind: 'late-report-after-stop',
        taskId,
        attemptId: executionAttemptId,
        summary: '停止后不派发实施审查',
      })
      return { outcome: 'ignored', reason: 'stopped' }
    }
    const dispatchEpoch = currentStopEpoch(task)
    const fact = task.implementationReview ?? null
    const roundRecord =
      (fact?.rounds ?? []).find((item) => item.round === round && item.executionAttemptId === executionAttemptId) ?? null
    if (!roundRecord) return { outcome: 'ignored', reason: 'unknown-review-round' }
    if (roundRecord.reviewAttemptId) return { outcome: 'ignored', reason: 'review-already-dispatched' }
    const worktree = task.worktree
    if (!worktree || !nonEmptyString(worktree.path)) {
      return this.#attention(taskId, null, {
        code: 'worktree-missing',
        message: '任务没有 worktree，无法安排实施结果审查',
      })
    }
    const approval = findApproval(state, task)
    if (!approval) {
      return this.#attention(taskId, null, {
        code: 'approval-required',
        message: '任务没有生效中的批准，无法审查实施结果',
      })
    }
    const startedAt = this.clock.now()
    const reviewAttemptId = this.ids.attempt()
    const requestedSessionId = this.ids.session()
    const requestId = `${taskId}:review:${IMPLEMENTATION_PHASE}:${round}`

    const createdAttempt = await this.store.mutate((draft) => {
      const target = draft.tasks[taskId]
      if (!target || isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      target.status = 'review_running'
      target.currentAttemptId = reviewAttemptId
      target.attemptIds.push(reviewAttemptId)
      target.updatedAt = startedAt
      draft.attempts[reviewAttemptId] = {
        id: reviewAttemptId,
        taskId,
        kind: 'review',
        phase: IMPLEMENTATION_PHASE,
        reviewRound: round,
        forAttemptId: executionAttemptId,
        parentAttemptId: executionAttemptId,
        approvalId: approval.id,
        planVersion: approval.planVersion,
        status: 'dispatching',
        requestedSessionId,
        sessionId: null,
        workspaceId: null,
        sandboxMode: this.reviewSandboxMode,
        readOnlyEnforced: null,
        requestId,
        stopEpoch: dispatchEpoch,
        cwd: worktree.path,
        startedAt,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
      const current = target.implementationReview
      current.status = 'review_running'
      const record = current.rounds.find((item) => item.round === round)
      record.reviewAttemptId = reviewAttemptId
      record.reviewRequestedAt = startedAt
      return true
    })
    if (!createdAttempt) {
      await this.#recordHistory({
        kind: 'late-report-after-stop',
        taskId,
        attemptId: executionAttemptId,
        summary: '停止后不派发实施审查',
      })
      return { outcome: 'ignored', reason: 'stopped' }
    }

    let created
    try {
      created = await this.gateway.createSession({
        cwd: worktree.path,
        sessionId: requestedSessionId,
        title: implementationReviewTitle(task.title),
        sandboxMode: this.reviewSandboxMode,
      })
    } catch (error) {
      return this.#attention(taskId, reviewAttemptId, {
        code: 'review-session-create-failed',
        message: `创建实施结果审查会话失败：${String(error?.message ?? error)}`,
      })
    }
    const actualSessionId = nonEmptyString(created?.sessionId) ? created.sessionId.trim() : ''
    if (actualSessionId === '') {
      return this.#attention(taskId, reviewAttemptId, {
        code: 'session-id-missing',
        message: '宿主未返回审查会话身份；不假定请求值已生效',
      })
    }
    if (created.readOnlyEnforced !== true) {
      await this.store.mutate((draft) => {
        const reviewAttempt = draft.attempts[reviewAttemptId]
        if (!reviewAttempt) return
        reviewAttempt.sessionId = actualSessionId
        reviewAttempt.workspaceId = created.workspaceId ?? null
        reviewAttempt.readOnlyEnforced = false
        reviewAttempt.error = { code: 'read-only-not-enforced', message: '宿主未确认审查会话 read-only 生效' }
      })
      return this.#attention(taskId, reviewAttemptId, {
        code: 'read-only-not-enforced',
        message: '宿主未确认实施审查会话的 read-only 沙箱生效；未投递审查请求',
      })
    }
    await this.store.mutate((draft) => {
      const reviewAttempt = draft.attempts[reviewAttemptId]
      if (!reviewAttempt) return
      reviewAttempt.sessionId = actualSessionId
      reviewAttempt.workspaceId = created.workspaceId ?? null
      reviewAttempt.readOnlyEnforced = true
    })

    // 停止可能落在会话创建期间：投递前再核对栅栏与代次。
    const beforePrompt = await this.store.read()
    if (
      isStopFenced(beforePrompt.tasks[taskId]) ||
      currentStopEpoch(beforePrompt.tasks[taskId]) !== dispatchEpoch
    ) {
      return this.#abortDispatchAfterStop({
        taskId,
        attemptId: reviewAttemptId,
        sessionId: actualSessionId,
        requestId,
      })
    }

    const previousReview =
      round > 1 ? (fact.rounds.find((item) => item.round === round - 1) ?? null) : null
    let accepted = false
    let promptError = null
    try {
      const value = await this.gateway.prompt({
        sessionId: actualSessionId,
        requestId,
        mode: 'queue',
        content: [
          {
            type: 'text',
            text: buildImplementationReviewPrompt({
              description: task.description,
              workspace: task.workspace?.path ?? null,
              worktree,
              approval,
              selfReport: roundRecord.selfReport,
              objectiveVerification: roundRecord.objectiveVerification,
              unverified: roundRecord.unverified,
              round,
              maxReworks: this.maxReworks,
              previousReview,
            }),
          },
        ],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      return this.#attention(taskId, reviewAttemptId, {
        code: 'prompt-not-accepted',
        message: `宿主未接纳实施审查请求：${String(promptError?.message ?? 'accepted=false')}`,
      })
    }

    const dispatchedAt = this.clock.now()
    const messageId = this.ids.message()
    const committed = await this.store.mutate((draft) => {
      const target = draft.tasks[taskId]
      if (!target || isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      const reviewAttempt = draft.attempts[reviewAttemptId]
      if (reviewAttempt) {
        reviewAttempt.status = 'running'
        reviewAttempt.dispatchedAt = dispatchedAt
      }
      draft.messages[messageId] = {
        id: messageId,
        taskId,
        attemptId: reviewAttemptId,
        direction: 'outbound',
        kind: 'implementation-review-prompt',
        status: 'accepted',
        requestId,
        sessionId: actualSessionId,
        createdAt: dispatchedAt,
      }
      if (target) target.updatedAt = dispatchedAt
      return true
    })
    if (!committed) {
      return this.#abortDispatchAfterStop({
        taskId,
        attemptId: reviewAttemptId,
        sessionId: actualSessionId,
        requestId,
      })
    }
    return { outcome: 'review_dispatched', taskId }
  }

  async #dispatchRework({ taskId, round, reviewId }) {
    const state = await this.store.read()
    const task = state.tasks[taskId]
    if (!task) return { outcome: 'ignored', reason: 'unknown-task' }
    // 票 13：停止后不自动返工（返工也是新派发），停止代次推进同理。
    if (isStopFenced(task) || !isAttemptEpochCurrent(task, state.attempts[task.currentAttemptId])) {
      await this.#recordHistory({
        kind: 'rework-blocked-by-stop',
        taskId,
        summary: '停止后不自动返工',
      })
      return { outcome: 'ignored', reason: 'stopped' }
    }
    const dispatchEpoch = currentStopEpoch(task)
    const fact = task.implementationReview ?? null
    const record = (fact?.rounds ?? []).find((item) => item.round === round) ?? null
    if (!record) return { outcome: 'ignored', reason: 'unknown-review-round' }
    if (fact.rework && fact.rework.round === round) {
      return { outcome: 'ignored', reason: 'rework-already-dispatched', taskId }
    }
    const approval = findApproval(state, task)
    if (!approval) {
      return this.#attention(taskId, null, {
        code: 'approval-required',
        message: '自动返工需要生效中的原批准；已停止自动派发，等待用户决定',
      })
    }
    const implementation = task.implementation ?? null
    const sessionId = nonEmptyString(implementation?.sessionId)
      ? implementation.sessionId
      : (record.sessionId ?? '')
    if (!sessionId) {
      return this.#attention(taskId, null, {
        code: 'implementation-session-missing',
        message: '找不到原实施会话，无法把审查问题交回返工',
      })
    }
    if (!task.worktree || !nonEmptyString(task.worktree.path)) {
      return this.#attention(taskId, null, {
        code: 'worktree-missing',
        message: '任务没有 worktree，无法返工',
      })
    }
    const attemptId = this.ids.attempt()
    const requestId = `${taskId}:rework:${round}`
    const at = this.clock.now()
    const createdAttempt = await this.store.mutate((draft) => {
      const target = draft.tasks[taskId]
      if (!target || isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      const current = target.implementationReview
      target.status = 'implementing'
      target.currentAttemptId = attemptId
      target.attemptIds.push(attemptId)
      target.updatedAt = at
      draft.attempts[attemptId] = {
        id: attemptId,
        taskId,
        kind: 'implementation',
        reworkRound: round,
        parentAttemptId: implementation?.attemptId ?? record.executionAttemptId,
        approvalId: approval.id,
        planVersion: approval.planVersion,
        status: 'dispatching',
        requestedSessionId: null,
        sessionId,
        workspaceId: implementation?.workspaceId ?? null,
        sandboxMode: implementation?.sandboxMode ?? IMPLEMENTATION_SANDBOX_MODE,
        sandboxEnforced: implementation?.sandboxEnforced ?? true,
        requestId,
        stopEpoch: dispatchEpoch,
        cwd: target.worktree.path,
        startedAt: at,
        dispatchedAt: null,
        endedAt: null,
        error: null,
      }
      current.status = 'rework_running'
      current.rework = {
        round,
        attemptId,
        requestId,
        sessionId,
        reviewId,
        issues: record.blocking,
        maxRounds: this.maxReworks,
        createdAt: at,
        dispatchedAt: null,
      }
      return true
    })
    if (!createdAttempt) {
      await this.#recordHistory({ kind: 'rework-blocked-by-stop', taskId, summary: '停止后不自动返工' })
      return { outcome: 'ignored', reason: 'stopped' }
    }

    // 停止可能落在入队与投递之间：投递前再核对栅栏与代次。
    const beforePrompt = await this.store.read()
    if (
      isStopFenced(beforePrompt.tasks[taskId]) ||
      currentStopEpoch(beforePrompt.tasks[taskId]) !== dispatchEpoch
    ) {
      return this.#abortDispatchAfterStop({ taskId, attemptId, sessionId, requestId })
    }

    let accepted = false
    let promptError = null
    try {
      const value = await this.gateway.prompt({
        sessionId,
        requestId,
        mode: 'queue',
        content: [
          {
            type: 'text',
            text: buildReworkPrompt({
              description: task.description,
              worktree: task.worktree,
              approval,
              issues: record.blocking,
              round,
              maxReworks: this.maxReworks,
            }),
          },
        ],
      })
      accepted = value?.accepted === true
    } catch (error) {
      promptError = error
    }
    if (!accepted) {
      return this.#attention(taskId, attemptId, {
        code: 'rework-prompt-not-accepted',
        message: `宿主未接纳返工请求：${String(promptError?.message ?? 'accepted=false')}`,
      })
    }

    const dispatchedAt = this.clock.now()
    const messageId = this.ids.message()
    const committed = await this.store.mutate((draft) => {
      const target = draft.tasks[taskId]
      if (!target || isStopFenced(target) || currentStopEpoch(target) !== dispatchEpoch) return false
      const currentAttempt = draft.attempts[attemptId]
      if (currentAttempt) {
        currentAttempt.status = 'running'
        currentAttempt.dispatchedAt = dispatchedAt
      }
      if (target.implementationReview?.rework) {
        target.implementationReview.rework.dispatchedAt = dispatchedAt
      }
      draft.messages[messageId] = {
        id: messageId,
        taskId,
        attemptId,
        direction: 'outbound',
        kind: 'implementation-rework-prompt',
        status: 'accepted',
        requestId,
        sessionId,
        createdAt: dispatchedAt,
      }
      if (target) target.updatedAt = dispatchedAt
      return true
    })
    if (!committed) {
      return this.#abortDispatchAfterStop({ taskId, attemptId, sessionId, requestId })
    }
    return { outcome: 'rework_dispatched', taskId, attemptId }
  }

  /**
   * 停止落在审查/返工派发之后时的收口：取消刚创建/刚投递的会话，把尝试标为已停止，
   * 记录历史；不覆盖停止流程拥有的任务状态。
   */
  async #abortDispatchAfterStop({ taskId, attemptId, sessionId, requestId }) {
    if (sessionId && typeof this.gateway.cancelSession === 'function') {
      try {
        await this.gateway.cancelSession({ sessionId })
      } catch {
        // 取消结果由停止流程核实；这里只做尽力收口。
      }
    }
    const at = this.clock.now()
    await this.store.mutate((draft) => {
      const attempt = draft.attempts[attemptId]
      if (attempt && attempt.status !== 'stopped' && attempt.status !== 'stop_failed') {
        attempt.status = 'stopped'
        attempt.endedAt = at
        attempt.error = { code: 'dispatch-aborted-by-stop', message: '停止请求先于投递完成；未继续执行' }
      }
    })
    await this.#recordHistory({
      kind: 'dispatch-aborted-by-stop',
      taskId,
      attemptId,
      sessionId: sessionId ?? null,
      requestId,
      summary: '停止后未继续派发审查/返工请求',
    })
    return { outcome: 'ignored', reason: 'stopped' }
  }

  async #attention(taskId, attemptId, { code, message, attemptStatus = 'failed' }) {
    const at = this.clock.now()
    await this.store.mutate((draft) => {
      const task = draft.tasks[taskId]
      const fenced = isStopFenced(task)
      if (attemptId) {
        const attempt = draft.attempts[attemptId]
        if (attempt) {
          attempt.status = fenced ? 'stopped' : attemptStatus
          attempt.endedAt = at
          attempt.error = { code, message }
        }
      }
      if (!task) return
      if (fenced) {
        // 停止栅栏生效后不再改任务状态、不发失败通知：停止流程拥有任务状态。
        appendHistory(draft, {
          id: typeof this.ids?.history === 'function' ? this.ids.history() : null,
          kind: 'attention-ignored-after-stop',
          taskId,
          attemptId,
          at,
          summary: `${code}: ${message}`,
        })
        return
      }
      task.status = 'needs_attention'
      task.attention = { code, message, askedAt: at }
      if (task.implementationReview) task.implementationReview.status = 'needs_attention'
      task.updatedAt = at
      this.#notifyEvent(draft, {
        taskId,
        attemptId,
        type: 'failure',
        kind: code,
        title: task.title,
        detail: message,
        at,
      })
    })
    return { outcome: 'attention_required', taskId, error: { code, message } }
  }

  /** 关键事件写入持久通知（票 11）；端口未注入时静默跳过，不影响本票行为。 */
  #notifyEvent(draft, event) {
    if (!this.notify) return
    try {
      this.notify(draft, event)
    } catch {
      // 通知是旁路事实：失败不回滚审查/返工业务状态。
    }
  }

  /**
   * 登记复盘待派发（票 22）；端口未注入或登记失败时静默跳过，不影响审查结果。
   * 只写状态草稿（由调用方在同一事务里落盘），不创建会话。
   */
  #scheduleRetrospective(draft, event) {
    if (!this.scheduleRetrospective) return { scheduled: false, reason: 'port-missing' }
    try {
      return this.scheduleRetrospective(draft, event) ?? { scheduled: false }
    } catch {
      return { scheduled: false, reason: 'scheduling-failed' }
    }
  }

  async #markAttempt(attemptId, status, at = null) {
    const endedAt = at ?? this.clock.now()
    await this.store.mutate((draft) => {
      const attempt = draft.attempts[attemptId]
      if (!attempt) return
      if (['running', 'dispatching', 'processing', 'reported'].includes(attempt.status)) {
        attempt.status = status
        attempt.endedAt = endedAt
      }
    })
  }

  #verdictSummary(finalText) {
    if (typeof finalText !== 'string' || finalText.trim() === '') return null
    try {
      const parsed = parseReviewVerdict(finalText)
      return parsed.ok ? parsed.verdict.summary : null
    } catch {
      return null
    }
  }

  async #recordHistory(fields) {
    const at = this.clock.now()
    const id = typeof this.ids?.history === 'function' ? this.ids.history() : this.ids?.message?.()
    if (!id) return
    await this.store.mutate((draft) => {
      appendHistory(draft, { id, at, ...fields })
    })
  }
}
