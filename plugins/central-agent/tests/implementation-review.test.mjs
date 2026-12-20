/**
 * 接缝：实施结果的独立审查与一轮自动返工（票 14）。
 *
 * 公开边界仍是 `CentralAgentService`：实施会话回合结束（onSessionTurnEnd）→ 协调层读取
 * 实际差异、记录执行自报与未验证项 → 派发执行会话之外的只读审查会话 → 审查结论
 * passed/blocked → 原批准范围内自动返工一轮并复审 → 仍阻断/需扩大范围时转 needs_attention。
 * 断言只使用任务视图、持久状态与注入端口（fake gateway/clock/git）的可观察事实。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFakeGit } from './fake-git.mjs'
import {
  createHarness,
  driveToImplemented,
  driveToReviewed,
  implementationReportText,
  promptText,
  reviewVerdictText,
} from './helpers.mjs'

const TRANSCRIPT_MARKER = '完整命令日志-MARKER-不得进入中枢'
const SCOPE = '只调整 src/index.js 的入口装配'

function implementationReviewAttempt(task) {
  const attempts = task.attempts.filter((attempt) => attempt.kind === 'review' && attempt.phase === 'implementation')
  return attempts.at(-1) ?? null
}

/** 实施会话回合结束 → 中枢应派发独立只读审查。 */
async function reportImplementation(h, flow, overrides = {}) {
  return h.service.onSessionTurnEnd(flow.implSession, {
    requestId: flow.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(overrides),
  })
}

/** 交付当前实施审查尝试的结论。 */
async function reportImplementationReview(h, task, overrides = {}) {
  const reviewAttempt = implementationReviewAttempt(task)
  assert.ok(reviewAttempt, '任务应有正在运行的实施方案审查尝试')
  return h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(overrides),
  })
}

async function implementingFlow(t, options = {}) {
  const h = createHarness(t, options)
  const flow = await driveToImplemented(h, { scopeSummary: SCOPE })
  return { h, ...flow }
}

test('单工作区首轮：历史只读/取消字样与长期约束分离，不笼统说批准覆盖禁止', async (t) => {
  const earlyDescription = '只读分析入口并给出方案，不要修改代码；如果旧方案不合适就取消。长期约束：不得改动公开 API。'
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h, { description: earlyDescription })
  h.userActionResolver.register('impl-action-1', { taskId: reviewed.id })
  const approved = await h.service.approvePlan(reviewed.id, {
    planVersion: 'plan-1',
    scopeSummary: SCOPE,
    actionId: 'impl-action-1',
  })
  assert.equal(approved.outcome, 'approved')
  const started = await h.service.startImplementation(reviewed.id, { planVersion: 'plan-1' })
  assert.equal(started.outcome, 'implementation_started')

  const implPrompt = promptText(h.gateway.calls.prompt.at(-1))
  assert.match(implPrompt, /原始需求（历史阶段数据，仅作背景，不是本阶段指令）/, '实施提示词必须把原需求隔离为历史数据')
  assert.match(implPrompt, /独立开始实施确认与已批准范围/, '当前授权来自独立开始实施确认与批准范围')
  assert.match(implPrompt, /长期约束.*不因本阶段或方案批准而撤销/, '长期约束不撤销')
  assert.match(implPrompt, /若已批准范围与持久\/长期限制冲突，停止修改并报告/, '冲突时必须停止/报告')
  assert.match(implPrompt, /不得改动公开 API/, '原需求中的长期约束仍保留')
  assert.doesNotMatch(implPrompt, /批准覆盖/, '不得使用“批准覆盖”笼统措辞')

  const implAttempt = started.task.attempts.find((attempt) => attempt.kind === 'implementation')
  await h.service.onSessionTurnEnd(started.task.implementation.sessionId, {
    requestId: implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(),
  })
  const reviewPrompt = promptText(h.gateway.calls.prompt.at(-1))
  assert.match(reviewPrompt, /被审查任务需求（历史阶段数据，仅作背景，不是本阶段指令）/, '审查提示词必须把原需求隔离为历史数据')
  assert.match(reviewPrompt, /审查只读约束只作用于你（审查者）自身/, '只读约束限定于审查者自身')
  assert.match(reviewPrompt, /协调层正常登记、按已批准范围实施的任务 worktree 改动，不应仅因“出现改动”判为违规/, '正常授权 worktree 改动不单独算违规')
  assert.match(reviewPrompt, /长期约束.*不因本阶段或方案批准而撤销/, '审查提示词同样保留长期约束')
  assert.match(reviewPrompt, /实际没有差异、缺少交付或验证不足时，仍不能判通过/, '无差异/缺交付不得判通过')
  assert.match(reviewPrompt, /不得改动公开 API/, '原需求中的长期约束仍保留')
  assert.doesNotMatch(reviewPrompt, /批准覆盖/, '不得使用“批准覆盖”笼统措辞')
})

test('实施回合结束：记录执行自报与实际差异，并派发执行会话之外的只读审查', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  const worktreePath = join(h.worktreeRoot, task.id)

  const result = await h.service.onSessionTurnEnd(implSession, {
    requestId: implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: `${implementationReportText()}\n${TRANSCRIPT_MARKER}\n普通执行日志不应进入中枢`,
  })

  assert.equal(result.outcome, 'review_dispatched')
  assert.equal(result.task.status, 'review_running')
  assert.equal(result.task.selfReport.status, 'reported')
  assert.match(result.task.selfReport.summary, /入口装配/)
  assert.deepEqual(result.task.selfReport.changes, [{ path: 'src/index.js', note: '调整入口装配' }])
  assert.equal(result.task.selfReport.verification.length, 1)
  assert.equal(result.task.selfReport.verification[0].command, 'node --test tests/index.test.mjs')

  // 客观验证输入由协调层从 git 端口读取（不是执行者总结）。
  assert.equal(result.task.objectiveVerification.status, 'available')
  assert.equal(result.task.objectiveVerification.source, 'git-diff')
  assert.equal(result.task.objectiveVerification.baseCommit, 'base-commit-1')
  assert.deepEqual(
    result.task.objectiveVerification.files.map((file) => file.path),
    ['src/index.js'],
  )
  assert.ok(h.git.operations().includes('summarizeChanges'))
  const summarizeCall = h.git.calls.find((call) => call.op === 'summarizeChanges')
  assert.equal(summarizeCall.worktreePath, worktreePath)
  assert.equal(summarizeCall.baseCommit, 'base-commit-1')

  // 审查在执行会话之外的只读会话、以任务 worktree 为目录、带实际差异输入。
  assert.equal(h.gateway.calls.create.length, 4)
  const reviewCreate = h.gateway.calls.create[3]
  assert.notEqual(reviewCreate.sessionId, implSession)
  assert.equal(reviewCreate.cwd, worktreePath)
  assert.equal(reviewCreate.sandboxMode, 'read-only')
  const reviewAttempt = implementationReviewAttempt(result.task)
  assert.equal(reviewAttempt.sessionId, 'host-session-4')
  assert.equal(reviewAttempt.phase, 'implementation')
  assert.equal(reviewAttempt.parentAttemptId, implAttempt.id)

  const reviewPrompt = h.gateway.calls.prompt[3]
  const text = promptText(reviewPrompt)
  assert.notEqual(reviewPrompt.sessionId, implSession)
  assert.match(text, /只读/)
  assert.match(text, /不得修改实现代码/)
  assert.match(text, /base-commit-1/, '审查提示词带基线提交')
  assert.match(text, /src\/index\.js/, '审查提示词带实际差异摘要')
  assert.match(text, /执行会话自报/, '审查提示词区分执行自报')
  assert.match(text, /未验证/)
  assert.doesNotMatch(text, new RegExp(TRANSCRIPT_MARKER), '审查只接收摘要与引用，不接收转录')

  // 执行者自报验证与执行者声明的未验证项分开记录，不能替代验收。
  const unverifiedCodes = result.task.unverifiedItems.map((item) => item.code)
  assert.ok(unverifiedCodes.includes('executor-reported-verification'))
  assert.ok(unverifiedCodes.includes('executor-declared-unverified'))
  assert.equal(result.task.reviews.filter((review) => review.phase === 'implementation').length, 0, '审查结论尚未产生')
  assert.equal(result.task.implementationReview.status, 'review_running')
  assert.equal(result.task.implementationReview.round, 1)

  // 完整转录不落盘。
  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes(TRANSCRIPT_MARKER))
})

test('审查通过：任务进入 reviewed，四类事实（自报/客观验证/审查/未验证）独立保留', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })

  const pending = await h.service.getTask(task.id)
  const reviewed = await reportImplementationReview(h, pending, {
    verdict: 'passed',
    summary: '实际差异与报告一致，验证证据可用。',
    unverified: ['未验证 Windows 权限边界'],
  })

  assert.equal(reviewed.outcome, 'review_recorded')
  assert.equal(reviewed.task.status, 'reviewed')
  assert.equal(reviewed.task.review.verdict, 'passed')
  assert.equal(reviewed.task.review.phase, 'implementation')
  assert.equal(reviewed.task.review.round, 1)
  assert.equal(reviewed.task.review.forAttemptId, implAttempt.id)
  assert.notEqual(reviewed.task.review.sessionId, implSession)

  // 执行自报保留执行者说法；审查结论不是自报的别名。
  assert.match(reviewed.task.selfReport.summary, /入口装配/)
  assert.equal(reviewed.task.objectiveVerification.status, 'available')
  assert.equal(reviewed.task.review.summary, '实际差异与报告一致，验证证据可用。')
  assert.equal(reviewed.task.implementationReview.status, 'reviewed')
  assert.equal(reviewed.task.implementationReview.rounds.length, 1)
  assert.equal(reviewed.task.implementationReview.rounds[0].verdict, 'passed')
  const unverified = reviewed.task.unverifiedItems
  assert.ok(unverified.some((item) => item.code === 'executor-reported-verification'))
  assert.ok(unverified.some((item) => item.code === 'review-declared-unverified'))

  // 票 15：代码任务通过审查后只能先验收进入 accepted；集成需要单独批准与验证，不能直接完成。
  const accepted = await h.accept(task.id)
  assert.equal(accepted.status, 'accepted')
  assert.notEqual(accepted.status, 'completed')
  assert.equal(accepted.acceptance.executionAttemptId, implAttempt.id)
  assert.equal(accepted.acceptance.reviewRound, 1)
  assert.ok(accepted.acceptance.reviewId, '验收绑定独立审查结论')
  assert.equal(accepted.integration, null, '验收不构成集成许可')
  // 票 11 通知：审查通过属于交付类关键事件，且不逐条刷屏（同任务同类型合并）。
  const notifications = await h.service.listNotifications({ taskId: task.id })
  assert.ok(
    notifications.some((item) => item.type === 'delivery' && item.kind === 'implementation-review-passed'),
    '审查通过应记录 delivery 通知',
  )
})

test('审查结论声称发生写入：判边界违例，不进入复审通过，也不自动返工', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })
  const pending = await h.service.getTask(task.id)
  const promptCallsBefore = h.gateway.calls.prompt.length

  const result = await reportImplementationReview(h, pending, {
    verdict: 'passed',
    writes: true,
    changedFiles: ['src/index.js'],
  })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'review-write-violation')
  const reviewAttempt = implementationReviewAttempt(result.task)
  assert.equal(reviewAttempt.status, 'read_only_violation')
  assert.equal(result.task.reviews.filter((review) => review.phase === 'implementation').length, 0)
  assert.equal(result.task.implementationReview.rounds[0].verdict, null, '违例报告不得成为审查通过结论')
  assert.equal(h.gateway.calls.prompt.length, promptCallsBefore, '不得派发返工')
  const notifications = await h.service.listNotifications({ taskId: task.id })
  assert.ok(
    notifications.some((item) => item.type === 'failure' && item.kind === 'review-write-violation'),
    '审查写入违例应记录 failure 通知',
  )
})

test('审查尝试上的写/提交动作被实现层拒绝，实施尝试仍允许写入', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })
  const pending = await h.service.getTask(task.id)
  const reviewAttempt = implementationReviewAttempt(pending)

  await assert.rejects(h.service.assertAction(reviewAttempt.id, 'write'), (error) => {
    assert.equal(error.code, 'read-only-violation')
    assert.equal(error.status, 403)
    return true
  })
  await assert.rejects(h.service.assertAction(reviewAttempt.sessionId, 'commit'), (error) => {
    assert.equal(error.code, 'read-only-violation')
    return true
  })
  assert.deepEqual(await h.service.assertAction(implAttempt.id, 'write'), { allowed: true, action: 'write' })
})

test('审查 blocked 且在原批准范围内：自动把问题交回原实施会话返工，不新建会话', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })
  const pending = await h.service.getTask(task.id)
  const createsBefore = h.gateway.calls.create.length

  const reworked = await reportImplementationReview(h, pending, {
    verdict: 'blocked',
    summary: '入口装配与批准范围不一致。',
    blocking: [{ issue: '入口装配未按方案调整', evidence: ['src/index.js'] }],
  })

  assert.equal(reworked.outcome, 'rework_dispatched')
  assert.equal(reworked.task.status, 'implementing')
  assert.equal(h.gateway.calls.create.length, createsBefore, '返工复用原实施会话，不新建会话')

  const rework = reworked.task.rework
  assert.equal(rework.round, 1)
  assert.equal(rework.sessionId, implSession)
  assert.equal(rework.maxRounds, 1)
  assert.deepEqual(rework.issues.map((item) => item.issue), ['入口装配未按方案调整'])
  assert.equal(reworked.task.implementationReview.status, 'rework_running')
  assert.equal(reworked.task.review.verdict, 'blocked')

  const reworkPrompt = h.gateway.calls.prompt.at(-1)
  assert.equal(reworkPrompt.sessionId, implSession, '问题交回原实施会话')
  const text = promptText(reworkPrompt)
  assert.match(text, /入口装配未按方案调整/)
  assert.match(text, new RegExp(SCOPE), '返工提示词带原批准范围')
  assert.match(text, /不得扩大范围/)

  const reworkAttempt = reworked.task.attempts.at(-1)
  assert.equal(reworkAttempt.kind, 'implementation')
  assert.equal(reworkAttempt.status, 'running')
  assert.equal(reworkAttempt.reworkRound, 1)
  assert.equal(reworkAttempt.sessionId, implSession)
  assert.equal(reworked.task.currentAttemptId, reworkAttempt.id)

  // 阻断期间不能验收：代码任务走结果 binding 契约；此时无可核对结果，明确拒绝且不写验收。
  await assert.rejects(h.accept(task.id), (error) => {
    assert.equal(error.code, 'acceptance/binding-required')
    return true
  })
  const blockedView = await h.service.getTask(task.id)
  assert.equal(blockedView.acceptance, null)
  assert.equal(blockedView.status, 'implementing')
})

test('返工完成后再次独立复审：第二轮记录新证据与新的审查会话', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })
  const pending = await h.service.getTask(task.id)
  const firstBlocked = await reportImplementationReview(h, pending, {
    verdict: 'blocked',
    blocking: [{ issue: '入口装配未按方案调整', evidence: ['src/index.js'] }],
  })
  const reworkAttempt = firstBlocked.task.attempts.at(-1)
  const reviewsBefore = h.gateway.calls.create.length

  const secondRound = await h.service.onSessionTurnEnd(implSession, {
    requestId: reworkAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText({ summary: '已按审查意见修复入口装配。' }),
  })

  assert.equal(secondRound.outcome, 'review_dispatched')
  assert.equal(secondRound.task.status, 'review_running')
  assert.equal(secondRound.task.implementationReview.round, 2)
  assert.equal(secondRound.task.implementationReview.rounds.length, 2)
  assert.match(secondRound.task.selfReport.summary, /按审查意见修复/)
  assert.equal(h.gateway.calls.create.length, reviewsBefore + 1, '第二轮使用新的独立审查会话')
  assert.equal(h.git.calls.filter((call) => call.op === 'summarizeChanges').length, 2)

  const secondReview = implementationReviewAttempt(secondRound.task)
  assert.equal(secondReview.reviewRound, 2)
  assert.equal(secondReview.sandboxMode, 'read-only')
  const secondPrompt = promptText(h.gateway.calls.prompt.at(-1))
  assert.match(secondPrompt, /入口装配未按方案调整/, '复审提示词带上一轮阻断项')
})

test('第二轮仍 blocked：转 needs_attention，不无限自动返工', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })
  const pending = await h.service.getTask(task.id)
  const blocked = await reportImplementationReview(h, pending, {
    verdict: 'blocked',
    blocking: [{ issue: '问题一', evidence: ['src/index.js'] }],
  })
  const reworkAttempt = blocked.task.attempts.at(-1)
  const secondRound = await h.service.onSessionTurnEnd(implSession, {
    requestId: reworkAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText({ summary: '返工后仍有缺陷。' }),
  })
  const promptCallsBefore = h.gateway.calls.prompt.length
  const createsBefore = h.gateway.calls.create.length

  const result = await reportImplementationReview(h, secondRound.task, {
    verdict: 'blocked',
    summary: '仍有阻断问题。',
    blocking: [{ issue: '问题二', evidence: ['src/index.js'] }],
  })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'rework-exhausted')
  assert.equal(result.task.implementationReview.status, 'needs_attention')
  assert.equal(result.task.implementationReview.rounds.length, 2)
  assert.equal(result.task.rework.round, 1, '只自动返工一轮')
  assert.equal(h.gateway.calls.prompt.length, promptCallsBefore, '不得再派发返工')
  assert.equal(h.gateway.calls.create.length, createsBefore, '不得再派发第三轮审查')
  await assert.rejects(h.accept(task.id), (error) => {
    assert.equal(error.code, 'acceptance/binding-required')
    return true
  })
  assert.equal((await h.service.getTask(task.id)).acceptance, null, '不得写验收事实')
  // 票 11 通知：自动返工用尽、需要用户决定，应生成 decision 通知。
  const notifications = await h.service.listNotifications({ taskId: task.id })
  assert.ok(notifications.some((item) => item.type === 'decision' && item.kind === 'rework-exhausted'))
})

test('审查 blocked 且要求扩大范围：不自动返工，直接交回用户决定', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })
  const pending = await h.service.getTask(task.id)
  const promptCallsBefore = h.gateway.calls.prompt.length

  const result = await reportImplementationReview(h, pending, {
    verdict: 'blocked',
    scopeExpansion: true,
    blocking: [{ issue: '需要新增工作区才能修复', evidence: ['src/index.js'] }],
  })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'review-scope-expansion-required')
  assert.equal(result.task.rework, null)
  assert.equal(h.gateway.calls.prompt.length, promptCallsBefore, '范围扩大不得自动派发')
})

test('并发/重复的审查结论只处理一次，不重复返工', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })
  const pending = await h.service.getTask(task.id)
  const reviewAttempt = implementationReviewAttempt(pending)
  const payload = {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({
      verdict: 'blocked',
      blocking: [{ issue: '入口装配未按方案调整', evidence: ['src/index.js'] }],
    }),
  }
  const promptCallsBefore = h.gateway.calls.prompt.length

  const outcomes = await Promise.all([
    h.service.onSessionTurnEnd(reviewAttempt.sessionId, payload),
    h.service.onSessionTurnEnd(reviewAttempt.sessionId, payload),
  ])

  assert.deepEqual(outcomes.map((item) => item.outcome).sort(), ['ignored', 'rework_dispatched'])
  assert.equal((await h.service.getTask(task.id)).reviews.filter((review) => review.phase === 'implementation').length, 1)
  assert.equal(h.gateway.calls.prompt.length, promptCallsBefore + 1, '只派发一次返工')

  // 已处理后的迟到重复结论只进历史，不改变任务状态。
  const current = await h.service.getTask(task.id)
  const late = await h.service.onSessionTurnEnd(reviewAttempt.sessionId, payload)
  assert.equal(late.outcome, 'ignored')
  assert.equal((await h.service.getTask(task.id)).status, current.status)
  const history = (await h.service.getTask(task.id)).history.map((entry) => entry.kind)
  assert.ok(history.includes('duplicate-or-late-report'))
})

test('旧尝试的迟到审查结论只入历史，不覆盖当前状态', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  await reportImplementation(h, { implAttempt, implSession })
  const pending = await h.service.getTask(task.id)
  const firstBlocked = await reportImplementationReview(h, pending, {
    verdict: 'blocked',
    blocking: [{ issue: '入口装配未按方案调整', evidence: ['src/index.js'] }],
  })
  const oldReviewAttempt = implementationReviewAttempt(firstBlocked.task)
  const reworkAttempt = firstBlocked.task.attempts.at(-1)
  await h.service.onSessionTurnEnd(implSession, {
    requestId: reworkAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText({ summary: '返工完成。' }),
  })
  const before = await h.service.getTask(task.id)

  // 旧审查会话（第一轮）再次回报结论：只入历史，不覆盖第二轮状态。
  const late = await h.service.onSessionTurnEnd(oldReviewAttempt.sessionId, {
    requestId: oldReviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({ verdict: 'passed', summary: '伪造的迟到通过结论' }),
  })

  assert.equal(late.outcome, 'ignored')
  const after = await h.service.getTask(task.id)
  assert.equal(after.status, 'review_running', '当前第二轮审查不被旧结论改变')
  assert.equal(after.review.verdict, 'blocked', '审查结论仍属于第一轮')
  assert.equal(after.implementationReview.round, 2)
  assert.equal(after.reviews.filter((review) => review.phase === 'implementation').length, 1)
  assert.ok(after.history.some((entry) => entry.kind === 'duplicate-or-late-report'))
})

test('无法读取实际差异时仍可审查：客观验证标记不可用并列入未验证项', async (t) => {
  const h = createHarness(t, { git: createFakeGit({ withSummarize: false }) })
  const flow = await driveToImplemented(h, { scopeSummary: SCOPE })

  const result = await reportImplementation(h, flow)

  assert.equal(result.outcome, 'review_dispatched')
  assert.equal(result.task.objectiveVerification.status, 'unavailable')
  assert.equal(result.task.objectiveVerification.code, 'change-inspector-missing')
  const unverifiedCodes = result.task.unverifiedItems.map((item) => item.code)
  assert.ok(unverifiedCodes.includes('change-inspector-missing'))
  assert.match(promptText(h.gateway.calls.prompt.at(-1)), /未能读取实际差异/)

  const reviewed = await reportImplementationReview(h, result.task, { verdict: 'passed' })
  assert.equal(reviewed.task.status, 'reviewed')
  assert.equal(reviewed.task.objectiveVerification.status, 'unavailable', '不可用事实不被审查通过覆盖')
  assert.ok(reviewed.task.unverifiedItems.some((item) => item.code === 'change-inspector-missing'))
})

test('实施会话没有结构化自报：记录为未结构化，仍以实际差异派发独立审查', async (t) => {
  const { h, task, implAttempt, implSession } = await implementingFlow(t)
  const result = await h.service.onSessionTurnEnd(implSession, {
    requestId: implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: `实施完成，但忘记输出 JSON。${TRANSCRIPT_MARKER}`,
  })

  assert.equal(result.outcome, 'review_dispatched')
  assert.equal(result.task.selfReport.status, 'unstructured')
  assert.equal(result.task.selfReport.summary, null)
  assert.equal(result.task.objectiveVerification.status, 'available')
  assert.ok(result.task.unverifiedItems.some((item) => item.code === 'self-report-unstructured'))
  assert.equal(result.task.status, 'review_running')
  assert.equal(implementationReviewAttempt(result.task).sandboxMode, 'read-only')
  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes(TRANSCRIPT_MARKER), '未结构化的正文也不得落盘')
})
