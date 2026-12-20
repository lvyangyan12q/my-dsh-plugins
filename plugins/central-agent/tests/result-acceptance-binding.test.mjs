/**
 * task-64：结果验收 binding 的只读投影（纯函数）。
 *
 * 只用真实离线 harness 产生的持久化 state（fake gateway/git/clock），不操作真实任务；
 * 覆盖：
 * - 第一轮 passed 与返工第二轮 passed 的实际生产结构；
 * - 最新轮绝不回溯、必须与当前实施/审查/审批/方案/worktree/stop 一致；
 * - 缺失/陈旧/篡改负例；稳定摘要；只读不修改 state。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deriveResultAcceptanceBinding } from '../src/result-acceptance-binding.js'
import {
  createHarness,
  driveToImplemented,
  implementationReportText,
  reviewVerdictText,
} from './helpers.mjs'

const SCOPE = '只调整 src/index.js 的入口装配'

function implementationReviewAttempt(view) {
  return view.attempts.filter((attempt) => attempt.kind === 'review' && attempt.phase === 'implementation').at(-1) ?? null
}

async function reportImplementation(h, flow, overrides = {}) {
  return h.service.onSessionTurnEnd(flow.implSession, {
    requestId: flow.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(overrides),
  })
}

async function reportImplementationReview(h, task, overrides = {}) {
  const reviewAttempt = implementationReviewAttempt(task)
  assert.ok(reviewAttempt, '应有实施审查尝试')
  return h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(overrides),
  })
}

/** 第一轮实施 + 审查 passed 的真实持久化 state。 */
async function firstRoundPassed(t) {
  const h = createHarness(t)
  const flow = await driveToImplemented(h, { scopeSummary: SCOPE })
  await reportImplementation(h, flow)
  const pending = await h.service.getTask(flow.task.id)
  await reportImplementationReview(h, pending, { verdict: 'passed', summary: '通过' })
  const state = await h.store.read()
  return { h, flow, state, taskId: flow.task.id }
}

/** 第一轮 blocked → 自动返工 → 第二轮审查 passed 的真实持久化 state。 */
async function secondRoundPassed(t) {
  const h = createHarness(t)
  const flow = await driveToImplemented(h, { scopeSummary: SCOPE })
  await reportImplementation(h, flow)
  const pending = await h.service.getTask(flow.task.id)
  const blocked = await reportImplementationReview(h, pending, {
    verdict: 'blocked',
    blocking: [{ issue: '入口未按方案调整', evidence: ['src/index.js'] }],
  })
  const reworkAttempt = blocked.task.attempts.at(-1)
  assert.equal(reworkAttempt.kind, 'implementation')
  await h.service.onSessionTurnEnd(flow.implSession, {
    requestId: reworkAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText({ summary: '已按审查意见修复。' }),
  })
  const afterRework = await h.service.getTask(flow.task.id)
  await reportImplementationReview(h, afterRework, { verdict: 'passed', summary: '返工后通过' })
  const state = await h.store.read()
  return { h, flow, state, taskId: flow.task.id, reworkAttempt }
}

function expectCode(result, code) {
  assert.equal(result.ok, false, `应失败，实际：${JSON.stringify(result)}`)
  assert.equal(result.code, code, `错误码不符：${result.code} != ${code}`)
}

test('第一轮 passed：从真实 state 派生 binding，字段与摘要稳定且只读', async (t) => {
  const { state, taskId, flow } = await firstRoundPassed(t)
  const before = structuredClone(state)
  const result = deriveResultAcceptanceBinding(state, taskId)
  assert.equal(result.ok, true)
  const binding = result.binding
  const task = state.tasks[taskId]
  const fact = task.implementationReview
  const round = fact.rounds.at(-1)

  assert.equal(binding.kind, 'result-acceptance')
  assert.equal(binding.taskId, taskId)
  assert.equal(binding.workspace, task.workspace.path)
  assert.equal(binding.planVersion, task.plan.version)
  assert.equal(binding.approvalId, task.activeApprovalId)
  assert.equal(binding.implementationAttemptId, flow.implAttempt.id)
  assert.equal(binding.implementationAttemptId, round.executionAttemptId)
  assert.equal(binding.reviewAttemptId, round.reviewAttemptId)
  assert.equal(binding.reviewId, round.reviewId)
  assert.equal(binding.reviewRound, 1)
  assert.equal(binding.reviewedAt, round.reviewedAt)
  assert.equal(binding.verdict, 'passed')
  assert.equal(binding.stopEpoch, 0)
  assert.equal(binding.worktree.path, task.worktree.path)
  assert.equal(binding.worktree.branch, task.worktree.branch)
  assert.equal(binding.worktree.baseCommit, task.worktree.baseCommit)
  assert.match(binding.resultDigest, /^[a-f0-9]{64}$/)

  assert.equal(Object.isFrozen(binding), true, 'binding 应为只读')
  assert.equal(Object.isFrozen(binding.worktree), true, 'worktree 应为只读')
  assert.deepEqual(state, before, '派生不得修改 state')
  assert.deepEqual(deriveResultAcceptanceBinding(state, taskId).binding, binding, '同一 state 摘要稳定')
})

test('返工第二轮 passed：使用第二轮实施 attempt，不误用 task.implementation 的首次 attempt', async (t) => {
  const { state, taskId, flow } = await secondRoundPassed(t)
  const task = state.tasks[taskId]
  const fact = task.implementationReview
  const latest = fact.rounds.at(-1)
  const reworkAttempt = state.attempts[fact.rework.attemptId]

  // 真实生产结构核对：implementation 指向首次实施；返工 attempt 在 rework.attemptId。
  assert.equal(task.status, 'reviewed')
  assert.equal(task.implementation.attemptId, flow.implAttempt.id)
  assert.notEqual(task.implementation.attemptId, latest.executionAttemptId)
  assert.equal(fact.round, 2)
  assert.equal(fact.rounds.length, 2)
  assert.equal(fact.rework.round, 1)
  assert.equal(fact.rework.attemptId, latest.executionAttemptId)
  assert.equal(reworkAttempt.kind, 'implementation')
  assert.equal(reworkAttempt.reworkRound, 1)
  assert.equal(reworkAttempt.parentAttemptId, task.implementation.attemptId)
  assert.equal(latest.round, 2)
  assert.equal(latest.verdict, 'passed')
  assert.equal(fact.status, 'reviewed')
  assert.equal(task.currentAttemptId, latest.reviewAttemptId)
  const review = state.reviews[latest.reviewId]
  assert.equal(review.id, latest.reviewId)
  assert.equal(review.attemptId, latest.reviewAttemptId)
  assert.equal(review.reviewedAt, latest.reviewedAt)

  const result = deriveResultAcceptanceBinding(state, taskId)
  assert.equal(result.ok, true)
  assert.equal(result.binding.implementationAttemptId, reworkAttempt.id)
  assert.equal(result.binding.reviewRound, 2)
  assert.equal(result.binding.reviewId, latest.reviewId)
  assert.match(result.binding.resultDigest, /^[a-f0-9]{64}$/)
})

test('正式 review 与当前审查身份逐字段冲突必须拒绝', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)
  const task = state.tasks[taskId]
  const latest = task.implementationReview.rounds.at(-1)

  const cases = [
    ['review.attemptId', (draft) => { draft.reviews[latest.reviewId].attemptId = 'attempt-other' }],
    ['task.currentAttemptId', (draft) => { draft.tasks[taskId].currentAttemptId = 'attempt-other' }],
    ['review.id', (draft) => { draft.reviews[latest.reviewId].id = 'review-other' }],
    ['review.reviewedAt', (draft) => { draft.reviews[latest.reviewId].reviewedAt = '2000-01-01T00:00:00.000Z' }],
  ]
  for (const [label, mutate] of cases) {
    const tampered = structuredClone(state)
    mutate(tampered)
    const result = deriveResultAcceptanceBinding(tampered, taskId)
    assert.equal(result.ok, false, `${label} 冲突必须拒绝，实际：${JSON.stringify(result)}`)
    assert.equal(result.code, 'acceptance/review-mismatch', `${label} 错误码`)
  }
})

test('最新轮不是 passed 时拒绝，绝不回溯更早 passed 轮', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)
  const tampered = structuredClone(state)
  const fact = tampered.tasks[taskId].implementationReview
  // 伪造“更早轮 passed、最新轮 blocked”：必须拒绝，不能取 round 1。
  fact.rounds[0].verdict = 'passed'
  fact.rounds.at(-1).verdict = 'blocked'
  tampered.tasks[taskId].reviewVerdict = 'blocked'
  const result = deriveResultAcceptanceBinding(tampered, taskId)
  expectCode(result, 'acceptance/latest-review-not-passed')
})

test('最新轮与当前实施不匹配时拒绝（返工 attempt 被篡改/缺失）', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)
  const tampered = structuredClone(state)
  const task = tampered.tasks[taskId]
  const latest = task.implementationReview.rounds.at(-1)
  latest.executionAttemptId = task.implementation.attemptId
  expectCode(deriveResultAcceptanceBinding(tampered, taskId), 'acceptance/result-not-current')

  const missingAttempt = structuredClone(state)
  const missingLatest = missingAttempt.tasks[taskId].implementationReview.rounds.at(-1)
  delete missingAttempt.attempts[missingLatest.executionAttemptId]
  expectCode(deriveResultAcceptanceBinding(missingAttempt, taskId), 'acceptance/attempt-missing')
})

test('审查 attempt / review 记录缺失或与轮次不一致时拒绝', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)
  const task = state.tasks[taskId]
  const latest = task.implementationReview.rounds.at(-1)

  const missingReview = structuredClone(state)
  delete missingReview.reviews[latest.reviewId]
  expectCode(deriveResultAcceptanceBinding(missingReview, taskId), 'acceptance/review-missing')

  const missingReviewAttempt = structuredClone(state)
  delete missingReviewAttempt.attempts[latest.reviewAttemptId]
  expectCode(deriveResultAcceptanceBinding(missingReviewAttempt, taskId), 'acceptance/review-attempt-missing')

  const badReviewAttempt = structuredClone(state)
  badReviewAttempt.attempts[latest.reviewAttemptId].status = 'blocked'
  expectCode(deriveResultAcceptanceBinding(badReviewAttempt, taskId), 'acceptance/review-not-passed')

  const badReview = structuredClone(state)
  badReview.reviews[latest.reviewId].forAttemptId = 'attempt-other'
  expectCode(deriveResultAcceptanceBinding(badReview, taskId), 'acceptance/review-mismatch')
})

test('审批/方案/工作树/停止与当前实施不一致时拒绝', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)
  const task = state.tasks[taskId]

  const noApproval = structuredClone(state)
  noApproval.tasks[taskId].activeApprovalId = null
  expectCode(deriveResultAcceptanceBinding(noApproval, taskId), 'acceptance/approval-missing')

  const badApproval = structuredClone(state)
  badApproval.approvals[task.activeApprovalId].planVersion = 'plan-2'
  expectCode(deriveResultAcceptanceBinding(badApproval, taskId), 'acceptance/approval-mismatch')

  const noPlan = structuredClone(state)
  delete noPlan.tasks[taskId].plan
  expectCode(deriveResultAcceptanceBinding(noPlan, taskId), 'acceptance/plan-missing')

  const badPlan = structuredClone(state)
  badPlan.tasks[taskId].plan.version = 'plan-2'
  badPlan.approvals[task.activeApprovalId].planVersion = 'plan-2'
  expectCode(deriveResultAcceptanceBinding(badPlan, taskId), 'acceptance/plan-mismatch')

  const noWorktree = structuredClone(state)
  delete noWorktree.tasks[taskId].worktree
  expectCode(deriveResultAcceptanceBinding(noWorktree, taskId), 'acceptance/worktree-missing')

  const badWorktree = structuredClone(state)
  badWorktree.tasks[taskId].worktree.approvalId = 'approval-other'
  expectCode(deriveResultAcceptanceBinding(badWorktree, taskId), 'acceptance/worktree-mismatch')

  const stopped = structuredClone(state)
  stopped.tasks[taskId].stop = { fence: true, status: 'stopping' }
  expectCode(deriveResultAcceptanceBinding(stopped, taskId), 'acceptance/stopped')

  const stopEpochChanged = structuredClone(state)
  stopEpochChanged.tasks[taskId].stopEpoch = 1
  expectCode(deriveResultAcceptanceBinding(stopEpochChanged, taskId), 'acceptance/stop-epoch-changed')
})

test('已验收、非 reviewed、跨工作区、轮次缺失/乱序均拒绝', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)

  const accepted = structuredClone(state)
  accepted.tasks[taskId].acceptance = { id: 'acceptance-1' }
  expectCode(deriveResultAcceptanceBinding(accepted, taskId), 'acceptance/already-accepted')

  const notReviewed = structuredClone(state)
  notReviewed.tasks[taskId].status = 'implementing'
  expectCode(deriveResultAcceptanceBinding(notReviewed, taskId), 'acceptance/not-reviewed')

  const crossWorkspace = structuredClone(state)
  crossWorkspace.tasks[taskId].kind = 'cross-workspace'
  expectCode(deriveResultAcceptanceBinding(crossWorkspace, taskId), 'acceptance/unsupported-task')

  const noRounds = structuredClone(state)
  noRounds.tasks[taskId].implementationReview.rounds = []
  expectCode(deriveResultAcceptanceBinding(noRounds, taskId), 'acceptance/review-missing')

  const malformedRounds = structuredClone(state)
  malformedRounds.tasks[taskId].implementationReview.round = 3
  expectCode(deriveResultAcceptanceBinding(malformedRounds, taskId), 'acceptance/rounds-malformed')

  const missingRound = structuredClone(state)
  delete missingRound.tasks[taskId].implementationReview.rounds
  expectCode(deriveResultAcceptanceBinding(missingRound, taskId), 'acceptance/review-missing')
})

test('正式 review.unverified 缺失/空/实际值必须进入 digest 且三者不同', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)
  const task = state.tasks[taskId]
  const latest = task.implementationReview.rounds.at(-1)

  const missing = structuredClone(state)
  delete missing.reviews[latest.reviewId].unverified
  const empty = structuredClone(state)
  empty.reviews[latest.reviewId].unverified = []
  const actual = structuredClone(state)
  actual.reviews[latest.reviewId].unverified = ['限制甲', '限制乙']

  const a = deriveResultAcceptanceBinding(missing, taskId)
  const b = deriveResultAcceptanceBinding(empty, taskId)
  const c = deriveResultAcceptanceBinding(actual, taskId)
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(c.ok, true)
  assert.notEqual(a.binding.resultDigest, b.binding.resultDigest, '缺失与空数组不能同 digest')
  assert.notEqual(b.binding.resultDigest, c.binding.resultDigest, '空数组与实际限制不能同 digest')
  assert.notEqual(a.binding.resultDigest, c.binding.resultDigest, '缺失与实际限制不能同 digest')

  // 只改正式 review.unverified（round.unverified 不变）也必须改变 digest。
  const changed = structuredClone(state)
  changed.reviews[latest.reviewId].unverified = ['卡后新限制']
  const changedBinding = deriveResultAcceptanceBinding(changed, taskId)
  assert.equal(changedBinding.ok, true)
  assert.notEqual(changedBinding.binding.resultDigest, deriveResultAcceptanceBinding(state, taskId).binding.resultDigest)
})

test('正式 review 的 summary/blocking 也进入 digest（展示依赖字段）', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)
  const latest = state.tasks[taskId].implementationReview.rounds.at(-1)
  const baseline = deriveResultAcceptanceBinding(state, taskId)
  assert.equal(baseline.ok, true)

  const summaryChanged = structuredClone(state)
  summaryChanged.reviews[latest.reviewId].summary = '正式审查摘要变化'
  const summaryResult = deriveResultAcceptanceBinding(summaryChanged, taskId)
  assert.equal(summaryResult.ok, true)
  assert.notEqual(summaryResult.binding.resultDigest, baseline.binding.resultDigest)

  const blockingChanged = structuredClone(state)
  blockingChanged.reviews[latest.reviewId].blocking = [{ issue: '正式阻断项变化' }]
  const blockingResult = deriveResultAcceptanceBinding(blockingChanged, taskId)
  assert.equal(blockingResult.ok, true)
  assert.notEqual(blockingResult.binding.resultDigest, baseline.binding.resultDigest)
})

test('篡改摘要覆盖字段会改变 resultDigest；输入畸形返回稳定错误', async (t) => {
  const { state, taskId } = await secondRoundPassed(t)
  const original = deriveResultAcceptanceBinding(state, taskId)
  assert.equal(original.ok, true)

  const tampered = structuredClone(state)
  tampered.tasks[taskId].implementationReview.rounds.at(-1).reviewSummary = '被篡改的审查摘要'
  const changed = deriveResultAcceptanceBinding(tampered, taskId)
  assert.equal(changed.ok, true)
  assert.notEqual(changed.binding.resultDigest, original.binding.resultDigest)

  const tamperedWorktree = structuredClone(state)
  tamperedWorktree.tasks[taskId].worktree.branch = 'central-agent/other'
  const changedWorktree = deriveResultAcceptanceBinding(tamperedWorktree, taskId)
  assert.equal(changedWorktree.ok, true)
  assert.notEqual(changedWorktree.binding.resultDigest, original.binding.resultDigest)

  expectCode(deriveResultAcceptanceBinding(null, taskId), 'acceptance/invalid-input')
  expectCode(deriveResultAcceptanceBinding(state, ''), 'acceptance/invalid-input')
  expectCode(deriveResultAcceptanceBinding(state, 'task-missing'), 'acceptance/task-missing')
})
