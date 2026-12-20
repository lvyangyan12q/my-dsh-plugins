/**
 * 接缝：get_task 截断封套的「本次实施交付证据」（票 28 / task-delivery-evidence）。
 *
 * 全部离线：真实 CentralAgentService（临时目录 + fake gateway/git）+ 真实 hub-facade
 * → 真实工具层 renderResult。不接触真实任务、宿主、浏览器、工作树、集成、验收卡或 Vault；
 * 只读取持久记录的只读投影。
 *
 * 覆盖（主审退回 5 项）：
 * 1) 只有绑定到当前中枢会话的 get_task 才产生新证据；他人/未绑定/渲染前绑定被改动均无证据；
 * 2) preview 文本因转义膨胀被缩短时 truncated 必须为 true；
 * 3) accepted 分支集成缺失/非法不得标 accepted-not-integrated；验收补 taskId/planVersion 绑定；
 * 4) 重复 attempt id fail closed；selfReport.attemptId 与轮次不匹配不展示自报；
 *    无法证明当前身份时不输出旧 formalReview（只记 reviewRecorded）；
 * 5) 携带通道改为模块私有 WeakMap：仅真实门面 result 实例可读，外来对象/克隆/伪造字段无效。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createHarness,
  driveToAccepted,
  driveToCodeReviewed,
  driveToImplemented,
  implementationReportText,
} from './helpers.mjs'
import { createHubFacade } from '../src/hub-facade.js'
import { MAX_RESULT_CHARS, buildTruncationEnvelope, renderResult } from '../src/hub-apply.js'
import { HUB_TASK_EVIDENCE, TASK_EVIDENCE_SCHEMA } from '../src/task-evidence.js'

/** 交付证据 schema 版本（黑盒断言）。 */
const DELIVERY_SCHEMA = 'hub/implementation-delivery@1'
const MAX_TASK_STATE_CHARS = 3000
const MAX_DELIVERY_CHARS = 3000

function hubAgent(sessionId = 'hub-A') {
  return {
    id: sessionId,
    session: { id: sessionId, header: { id: sessionId, cwd: process.cwd() } },
  }
}

function facadeFor(service, agent) {
  return createHubFacade({
    resolveService: () => service,
    resolveAgent: (sessionId) => (sessionId === agent.session.id ? agent : null),
  })
}

/** 把任务绑定到指定中枢会话（持久绑定表的测试 fixture；不经过确认卡）。 */
async function bindTask(h, taskId, sessionId = 'hub-A') {
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[taskId] = { sessionId, boundAt: '2026-01-01T00:00:00.000Z' }
  })
}

/**
 * 无关历史膨胀：plan 在视图 key 顺序中早于 implementation/reviews，超过 128k 全局预算后
 * 后续键会被 boundedJson 丢弃；原结果必超 12k。
 */
async function bloatWithIrrelevantHistory(h, taskId) {
  await h.store.mutate((state) => {
    const task = state.tasks[taskId]
    const planVersion = task.plan?.version ?? 'plan-1'
    task.plan = {
      version: planVersion,
      sequence: 1,
      reportId: 'report-history',
      summary: 's'.repeat(4000),
      findings: Array.from({ length: 50 }, () => ({ issue: 'f'.repeat(3900), evidence: [] })),
      evidence: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    task.attention = {
      code: 'needs-human',
      message: 'm'.repeat(80_000),
      big: Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`f${index}`, 'v'.repeat(200)])),
    }
  })
}

/** 真实门面 get_task → 真实工具渲染；默认先把任务绑定到当前会话。 */
async function readThroughTool(h, agent, taskId, { bind = true, sessionId = agent.session.id } = {}) {
  if (bind) await bindTask(h, taskId, sessionId)
  const facade = facadeFor(h.service, agent)
  const got = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  assert.equal(got.ok, true, `get_task 应成功：${JSON.stringify(got).slice(0, 200)}`)
  const text = renderResult('get_task', got)
  const body = JSON.parse(text)
  return { facade, got, text, body }
}

function assertEnvelopeBudgets(text, body, maxChars) {
  assert.ok(text.length <= maxChars, `封套不得超过上限：${text.length} > ${maxChars}`)
  assert.equal(body.ok, false)
  assert.equal(body.code, 'hub/output-truncated')
  assert.equal(body.truncated, true)
  if (body.taskState !== undefined) {
    assert.ok(JSON.stringify(body.taskState).length <= MAX_TASK_STATE_CHARS, 'taskState <= 3000')
  }
  if (body.delivery !== undefined) {
    assert.ok(JSON.stringify(body.delivery).length <= MAX_DELIVERY_CHARS, 'delivery <= 3000')
  }
}

function requireDelivery(body) {
  const delivery = body.delivery
  assert.ok(delivery && typeof delivery === 'object', '截断封套必须保留本次实施交付证据')
  assert.equal(delivery.schema, DELIVERY_SCHEMA)
  assert.equal(delivery.truncated, true, '有界投影必须显式标注 truncated')
  return delivery
}

function persistedReviewBinding(state, task) {
  const fact = task.implementationReview
  const round = fact?.rounds?.at(-1) ?? null
  const review = round?.reviewId ? state.reviews?.[round.reviewId] ?? null : null
  return { fact, round, review }
}

test('真实门面→工具：无关历史使 get_task 截断时仍保留本次实施交付证据', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  const { round } = persistedReviewBinding(await h.store.read(), (await h.store.read()).tasks[taskId])
  assert.equal(flow.task.status, 'reviewed')
  assert.equal(round.round, 1)

  await bloatWithIrrelevantHistory(h, taskId)
  const { got, text, body } = await readThroughTool(h, agent, taskId)

  assert.equal(got.hubBinding, 'bound', '绑定会话读取必须是 bound')
  assert.equal(got.needsAdoption, false)
  assert.equal(JSON.stringify(got).includes(round.reviewId), false, '无关历史应把正式审查编号挤出原结果')
  assert.equal(got.task?.implementationReview, undefined)
  assert.ok(JSON.stringify(got).length > MAX_RESULT_CHARS)

  const delivery = requireDelivery(body)
  const reviewAttempt = flow.task.attempts.find((item) => item.id === round.reviewAttemptId)
  assert.equal(reviewAttempt.kind, 'review')
  assert.equal(reviewAttempt.phase, 'implementation')
  assert.equal(reviewAttempt.forAttemptId, flow.task.implementation.attemptId)
  assert.equal(reviewAttempt.reviewRound, 1)
  assert.equal(reviewAttempt.readOnlyEnforced, true)

  assert.equal(delivery.supported, true)
  assert.equal(delivery.scope, 'pending-acceptance')
  assert.equal(delivery.round, 1)
  assert.equal(delivery.status, 'reviewed')
  assert.equal(delivery.formalReview.id, round.reviewId)
  assert.equal(delivery.formalReview.attemptId, round.reviewAttemptId)
  assert.equal(delivery.formalReview.phase, 'implementation')
  assert.equal(delivery.formalReview.round, 1)
  assert.equal(delivery.formalReview.forAttemptId, flow.task.implementation.attemptId)
  assert.equal(delivery.formalReview.verdict, 'passed')
  assert.equal(delivery.formalReview.readOnlyEnforced, true)
  assert.equal(typeof delivery.formalReview.summaryPreview, 'string')
  assert.equal(typeof delivery.formalReview.summaryPreviewTruncated, 'boolean')
  assert.equal(delivery.objectiveDiff.status, 'available')
  assert.ok(delivery.objectiveDiff.files.items.some((file) => file.path === 'src/index.js'))
  assert.equal(delivery.executor.status, 'reported')
  assert.ok(delivery.executor.verification.items.some((item) => item.command.includes('node --test')))
  assert.ok(delivery.unverified.total >= 1)
  assert.equal(delivery.acceptance, null)
  assert.equal(delivery.integration, null)

  const deliveryText = JSON.stringify(delivery)
  assert.doesNotMatch(deliveryText, /outputRef|requestId|sessionId|actionId|grantedBy|"cwd"|"log/)
  assert.ok(!deliveryText.includes('host-'))

  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
  assert.equal(body.taskState.schema, TASK_EVIDENCE_SCHEMA)
  assert.equal(body.taskState.id, taskId)
})

test('绑定隔离：他人会话/未绑定会话不产生新证据；渲染前绑定改动同样不输出', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  await bloatWithIrrelevantHistory(h, taskId)

  // 1) 未绑定：读得到任务，但没有交付证据。
  const unbound = await readThroughTool(h, agent, taskId, { bind: false })
  assert.equal(unbound.got.hubBinding, 'unbound')
  assert.equal(unbound.got.needsAdoption, true)
  assert.equal(unbound.body.delivery, undefined, '未绑定会话不得获得交付证据')
  assertEnvelopeBudgets(unbound.text, unbound.body, MAX_RESULT_CHARS)

  // 2) 其他会话绑定：同样只有原有 taskState，没有新证据。
  await bindTask(h, taskId, 'hub-B')
  const other = await readThroughTool(h, agent, taskId, { bind: false })
  assert.equal(other.got.hubBinding, 'other-session')
  assert.equal(other.body.delivery, undefined, '他人绑定会话不得获得交付证据')
  assertEnvelopeBudgets(other.text, other.body, MAX_RESULT_CHARS)

  // 3) 渲染前绑定被改动：即使 result 实例已登记，工具层核对绑定后也不输出。
  const bound = await readThroughTool(h, agent, taskId, { bind: true })
  assert.ok(bound.body.delivery, '绑定会话正例应保留证据')
  const forgedBinding = { ...bound.got, hubBinding: 'other-session', needsAdoption: true, blob: 'b'.repeat(30_000) }
  const forgedText = renderResult('get_task', forgedBinding)
  const forgedBody = JSON.parse(forgedText)
  assertEnvelopeBudgets(forgedText, forgedBody, MAX_RESULT_CHARS)
  assert.equal(forgedBody.delivery, undefined, '绑定不是本会话时渲染层不得输出交付证据')
})

test('正式审查绑定来自 implementationReview 轮次记录，而不是最新全局审查', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  const state = await h.store.read()
  const { round } = persistedReviewBinding(state, state.tasks[taskId])
  const analysisReview = flow.task.reviews.find((item) => item.phase === 'analysis')

  await h.store.mutate((draft) => {
    const ids = draft.tasks[taskId].reviewIds
    draft.tasks[taskId].reviewIds = [round.reviewId, ...ids.filter((id) => id !== round.reviewId)]
  })
  const reorderedView = await h.service.getTask(taskId)
  assert.equal(reorderedView.review.id, analysisReview.id, '最新全局审查应是分析审查')

  await bloatWithIrrelevantHistory(h, taskId)
  const { text, body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, true)
  assert.equal(delivery.formalReview.id, round.reviewId)
  assert.notEqual(delivery.formalReview.id, analysisReview.id)
  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
})

test('错绑：审查记录的尝试/阶段/轮次不一致时不冒充正式交付', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  const { round } = persistedReviewBinding(await h.store.read(), (await h.store.read()).tasks[taskId])

  await h.store.mutate((draft) => {
    draft.reviews[round.reviewId].forAttemptId = 'attempt-unrelated'
  })
  await bloatWithIrrelevantHistory(h, taskId)
  const { got, text, body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, false)
  assert.equal(delivery.scope, 'formal-review-mismatch')
  assert.equal(delivery.formalReview, undefined)
  assert.equal(delivery.reviewRecorded, undefined, '绑定未通过时不得声称审查记录已核实')
  assert.ok(!JSON.stringify(delivery).includes(round.reviewId))
  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
  assert.equal(got.ok, true)
})

test('重复 attempt id：身份不可证明时 fail closed，不猜第一个/最后一个', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  const state = await h.store.read()
  const task = state.tasks[taskId]
  const { round } = persistedReviewBinding(state, task)

  // 重复实施 attempt id：无法证明当前实施身份。
  await h.store.mutate((draft) => {
    draft.tasks[taskId].attemptIds = [...draft.tasks[taskId].attemptIds, task.implementation.attemptId]
  })
  await bloatWithIrrelevantHistory(h, taskId)
  const implDup = await readThroughTool(h, agent, taskId)
  const implDelivery = requireDelivery(implDup.body)
  assert.equal(implDelivery.supported, false)
  assert.equal(implDelivery.scope, 'implementation-not-current')
  assert.equal(implDelivery.formalReview, undefined)
  assertEnvelopeBudgets(implDup.text, implDup.body, MAX_RESULT_CHARS)

  // 重复审查 attempt id：正式审查身份不可证明。
  const h2 = createHarness(t)
  const agent2 = hubAgent()
  const flow2 = await driveToCodeReviewed(h2)
  const state2 = await h2.store.read()
  const round2 = persistedReviewBinding(state2, state2.tasks[flow2.task.id]).round
  await h2.store.mutate((draft) => {
    draft.tasks[flow2.task.id].attemptIds = [...draft.tasks[flow2.task.id].attemptIds, round2.reviewAttemptId]
  })
  await bloatWithIrrelevantHistory(h2, flow2.task.id)
  const reviewDup = await readThroughTool(h2, agent2, flow2.task.id)
  const reviewDelivery = requireDelivery(reviewDup.body)
  assert.equal(reviewDelivery.supported, false)
  assert.equal(reviewDelivery.scope, 'formal-review-mismatch')
  assert.equal(reviewDelivery.formalReview, undefined)
  assertEnvelopeBudgets(reviewDup.text, reviewDup.body, MAX_RESULT_CHARS)
})

test('selfReport.attemptId 与轮次不匹配：不展示执行自报（其余已核实事实保留）', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  await h.store.mutate((draft) => {
    draft.tasks[taskId].implementationReview.rounds[0].selfReport.attemptId = 'attempt-other-round'
  })
  await bloatWithIrrelevantHistory(h, taskId)
  const { text, body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, true, '审查绑定仍成立时交付证据可保留')
  assert.equal(delivery.executor, undefined, '轮次不匹配的自报不得展示')
  assert.ok((delivery.unavailable ?? []).includes('executor.attemptId'))
  assert.equal(delivery.formalReview.id, persistedReviewBinding(await h.store.read(), (await h.store.read()).tasks[taskId]).round.reviewId)
  assert.equal(delivery.objectiveDiff.status, 'available')
  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
})

test('无当前身份：不输出旧 formalReview，只标注存在已核实审查记录', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  const { round } = persistedReviewBinding(await h.store.read(), (await h.store.read()).tasks[taskId])
  await h.store.mutate((draft) => {
    draft.tasks[taskId].currentAttemptId = 'attempt-newer'
  })
  await bloatWithIrrelevantHistory(h, taskId)
  const { text, body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, false)
  assert.equal(delivery.scope, 'result-not-current')
  assert.equal(delivery.formalReview, undefined, '无当前身份时不得先输出旧正式审查对象')
  assert.equal(delivery.objectiveDiff, undefined)
  assert.equal(delivery.executor, undefined)
  assert.equal(delivery.reviewRecorded, true, '不把缺项说成从未审查')
  assert.ok(!JSON.stringify(delivery).includes(round.reviewId))
  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
})

test('审查运行中 / 已宣布返工：不用旧审查结论充当当前交付', async (t) => {
  const pendingHarness = createHarness(t)
  const pendingAgent = hubAgent()
  const impl = await driveToImplemented(pendingHarness)
  await pendingHarness.service.onSessionTurnEnd(impl.implSession, {
    requestId: impl.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(),
  })
  const pendingView = await pendingHarness.service.getTask(impl.task.id)
  assert.equal(pendingView.implementationReview.status, 'review_running')
  assert.equal(pendingView.implementationReview.rounds[0].verdict, null)
  await bloatWithIrrelevantHistory(pendingHarness, impl.task.id)
  const pendingRead = await readThroughTool(pendingHarness, pendingAgent, impl.task.id)
  const pendingDelivery = requireDelivery(pendingRead.body)
  assert.equal(pendingDelivery.supported, false)
  assert.equal(pendingDelivery.scope, 'review-pending')
  assert.equal(pendingDelivery.formalReview, undefined)
  assert.equal(pendingDelivery.reviewRecorded, undefined)
  assert.ok(!JSON.stringify(pendingDelivery).includes('"verdict":"passed"'))
  assertEnvelopeBudgets(pendingRead.text, pendingRead.body, MAX_RESULT_CHARS)

  const reworkHarness = createHarness(t)
  const reworkAgent = hubAgent()
  const blocked = await driveToCodeReviewed(reworkHarness, { verdict: 'blocked' })
  const reworkState = await reworkHarness.store.read()
  const reworkTask = reworkState.tasks[blocked.task.id]
  assert.equal(reworkTask.status, 'implementing')
  assert.ok(reworkTask.implementationReview.rework)
  const firstRoundReviewId = reworkTask.implementationReview.rounds[0].reviewId
  await bloatWithIrrelevantHistory(reworkHarness, blocked.task.id)
  const reworkRead = await readThroughTool(reworkHarness, reworkAgent, blocked.task.id)
  const reworkDelivery = requireDelivery(reworkRead.body)
  assert.equal(reworkDelivery.supported, false)
  assert.equal(reworkDelivery.scope, 'rework-pending')
  assert.equal(reworkDelivery.formalReview, undefined)
  assert.ok(!JSON.stringify(reworkDelivery).includes(firstRoundReviewId))
  assertEnvelopeBudgets(reworkRead.text, reworkRead.body, MAX_RESULT_CHARS)

  // C) 首轮 blocked 且未宣布返工（例如返工已用尽/需用户决定）：明确排除，不输出正式审查内容。
  const blockedHarness = createHarness(t)
  const blockedAgent = hubAgent()
  const blockedFlow = await driveToCodeReviewed(blockedHarness, { verdict: 'blocked' })
  await blockedHarness.store.mutate((draft) => {
    const task = draft.tasks[blockedFlow.task.id]
    task.implementationReview.rework = null
    task.implementationReview.status = 'needs_attention'
    task.status = 'needs_attention'
  })
  await bloatWithIrrelevantHistory(blockedHarness, blockedFlow.task.id)
  const blockedRead = await readThroughTool(blockedHarness, blockedAgent, blockedFlow.task.id)
  const blockedDelivery = requireDelivery(blockedRead.body)
  assert.equal(blockedDelivery.supported, false)
  assert.equal(blockedDelivery.scope, 'review-not-passed', '非 passed 必须明确排除，不得冒充通过')
  assert.equal(blockedDelivery.formalReview, undefined, '非 passed 不输出正式审查内容')
  assert.equal(blockedDelivery.reviewRecorded, undefined)
  assert.ok(!JSON.stringify(blockedDelivery).includes('"verdict":"blocked"'))
  assertEnvelopeBudgets(blockedRead.text, blockedRead.body, MAX_RESULT_CHARS)
})

test('返工第二轮 / 跨工作区：身份未验证时不回落首轮', async (t) => {
  const secondHarness = createHarness(t)
  const secondAgent = hubAgent()
  const first = await driveToCodeReviewed(secondHarness)
  const firstRoundReviewId = first.task.implementationReview.rounds[0].reviewId
  await secondHarness.store.mutate((draft) => {
    const task = draft.tasks[first.task.id]
    const fact = task.implementationReview
    fact.rounds.push({
      round: 2,
      executionAttemptId: 'attempt-rework-2',
      sessionId: 'host-rework',
      reportedAt: '2026-01-01T00:01:00.000Z',
      selfReport: { status: 'unstructured', summary: null, changes: [], verification: [], declaredUnverified: [] },
      objectiveVerification: { status: 'unavailable', code: 'worktree-missing', message: 'x' },
      unverified: [],
      reviewAttemptId: 'attempt-review-2',
      reviewId: null,
      verdict: null,
      blocking: [],
      scopeExpansion: false,
      reviewSummary: null,
      reviewedAt: null,
    })
    fact.round = 2
    fact.status = 'review_running'
    fact.rework = {
      round: 1,
      attemptId: 'attempt-rework-2',
      sessionId: 'host-rework',
      reviewId: firstRoundReviewId,
      maxRounds: 1,
      issues: [],
      createdAt: '2026-01-01T00:01:00.000Z',
      dispatchedAt: '2026-01-01T00:01:00.000Z',
    }
    task.status = 'review_running'
  })
  await bloatWithIrrelevantHistory(secondHarness, first.task.id)
  const secondRead = await readThroughTool(secondHarness, secondAgent, first.task.id)
  const secondDelivery = requireDelivery(secondRead.body)
  assert.equal(secondDelivery.supported, false)
  assert.equal(secondDelivery.scope, 'rework-round-unsupported')
  assert.equal(secondDelivery.formalReview, undefined)
  assert.ok(!JSON.stringify(secondDelivery).includes(firstRoundReviewId))
  assertEnvelopeBudgets(secondRead.text, secondRead.body, MAX_RESULT_CHARS)

  const crossHarness = createHarness(t)
  const crossAgent = hubAgent()
  const cross = await driveToCodeReviewed(crossHarness)
  const crossRoundReviewId = cross.task.implementationReview.rounds[0].reviewId
  await crossHarness.store.mutate((draft) => {
    draft.tasks[cross.task.id].kind = 'cross-workspace'
  })
  await bloatWithIrrelevantHistory(crossHarness, cross.task.id)
  const crossRead = await readThroughTool(crossHarness, crossAgent, cross.task.id)
  const crossDelivery = requireDelivery(crossRead.body)
  assert.equal(crossDelivery.supported, false)
  assert.equal(crossDelivery.scope, 'cross-workspace-unsupported')
  assert.equal(crossDelivery.formalReview, undefined)
  assert.ok(!JSON.stringify(crossDelivery).includes(crossRoundReviewId))
  assertEnvelopeBudgets(crossRead.text, crossRead.body, MAX_RESULT_CHARS)
})

test('已验收未集成：验收按同一交付（含 taskId/planVersion）校验；集成未开始显式 null', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToAccepted(h)
  const taskId = flow.task.id
  const state = await h.store.read()
  const task = state.tasks[taskId]
  assert.equal(task.status, 'accepted')
  assert.ok(task.acceptance)
  const { round } = persistedReviewBinding(state, task)
  assert.equal(task.integration ?? null, null)

  await bloatWithIrrelevantHistory(h, taskId)
  const { text, body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, true)
  assert.equal(delivery.scope, 'accepted-not-integrated')
  assert.equal(delivery.acceptance.id, task.acceptance.id)
  assert.equal(delivery.acceptance.taskId, taskId, '验收对象必须绑定同一任务')
  assert.equal(delivery.acceptance.planVersion, task.plan.version, '验收必须绑定当前方案版本')
  assert.equal(delivery.acceptance.reviewId, round.reviewId)
  assert.equal(delivery.acceptance.reviewAttemptId, round.reviewAttemptId)
  assert.equal(delivery.acceptance.reviewRound, 1)
  assert.equal(typeof delivery.acceptance.acceptedAt, 'string')
  assert.equal(delivery.integration, null)
  assert.deepEqual(
    Object.keys(delivery.acceptance).sort(),
    ['acceptedAt', 'executionAttemptId', 'id', 'planVersion', 'reviewAttemptId', 'reviewId', 'reviewRound', 'taskId'],
    '验收事实只保留白名单字段（不含 by/source/actionId 等授权信息）',
  )
  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
})

test('验收不绑定同一交付：明确不证实，而不是当作无记录', async (t) => {
  // A) 审查引用不同交付。
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToAccepted(h)
  const taskId = flow.task.id
  await h.store.mutate((draft) => {
    draft.tasks[taskId].acceptance.reviewId = 'review-other-delivery'
  })
  await bloatWithIrrelevantHistory(h, taskId)
  const mismatchRead = await readThroughTool(h, agent, taskId)
  const mismatch = requireDelivery(mismatchRead.body)
  assert.equal(mismatch.supported, false)
  assert.equal(mismatch.scope, 'acceptance-mismatch')
  assert.equal(mismatch.acceptance, undefined)
  assert.equal(mismatch.reviewRecorded, true)
  assertEnvelopeBudgets(mismatchRead.text, mismatchRead.body, MAX_RESULT_CHARS)

  // B) taskId 不同交付。
  const h2 = createHarness(t)
  const agent2 = hubAgent()
  const flow2 = await driveToAccepted(h2)
  await h2.store.mutate((draft) => {
    draft.tasks[flow2.task.id].acceptance.taskId = 'task-other'
  })
  await bloatWithIrrelevantHistory(h2, flow2.task.id)
  const taskRead = await readThroughTool(h2, agent2, flow2.task.id)
  const taskMismatch = requireDelivery(taskRead.body)
  assert.equal(taskMismatch.supported, false)
  assert.equal(taskMismatch.scope, 'acceptance-mismatch')
  assertEnvelopeBudgets(taskRead.text, taskRead.body, MAX_RESULT_CHARS)

  // C) planVersion 不同交付。
  const h3 = createHarness(t)
  const agent3 = hubAgent()
  const flow3 = await driveToAccepted(h3)
  await h3.store.mutate((draft) => {
    draft.tasks[flow3.task.id].acceptance.planVersion = 'plan-other'
  })
  await bloatWithIrrelevantHistory(h3, flow3.task.id)
  const planRead = await readThroughTool(h3, agent3, flow3.task.id)
  const planMismatch = requireDelivery(planRead.body)
  assert.equal(planMismatch.supported, false)
  assert.equal(planMismatch.scope, 'acceptance-mismatch')
  assertEnvelopeBudgets(planRead.text, planRead.body, MAX_RESULT_CHARS)
})

test('accepted 分支集成记录缺失/非法：不得标成 accepted-not-integrated', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToAccepted(h)
  const taskId = flow.task.id
  // 非法集成事实：视图仍会给出 integration 对象，但状态不可证据化（未知，不是“未集成”）。
  await h.store.mutate((draft) => {
    draft.tasks[taskId].integration = 'not-an-integration-fact'
  })
  await bloatWithIrrelevantHistory(h, taskId)
  const { text, body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, false)
  assert.equal(delivery.scope, 'integration-unknown')
  assert.notEqual(delivery.scope, 'accepted-not-integrated')
  assert.equal(delivery.reviewRecorded, true)
  assert.equal(delivery.acceptance.id, flow.task.acceptance?.id ?? delivery.acceptance.id)
  assert.equal(delivery.integration, undefined, '非法集成事实只能标未知')
  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
})

test('任务已进入集成：不声称从未审查，首版明确声明超出可证范围', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToAccepted(h)
  const taskId = flow.task.id
  const state = await h.store.read()
  const acceptanceId = state.tasks[taskId].acceptance.id
  await h.store.mutate((draft) => {
    const task = draft.tasks[taskId]
    task.status = 'integrating'
    task.currentAttemptId = 'attempt-integration-1'
    task.integration = {
      scope: 'single',
      status: 'verifying',
      approvalId: 'approval-integration-secret',
      target: { repoPath: '/repo', branch: 'main', commit: 'target-commit-1' },
      source: { branch: 'central-agent/task', commit: null },
      sources: [],
      subtasks: [],
      runs: [],
      merge: { status: 'merged', commit: 'merge-commit-1' },
      verification: { passed: true, summary: '集成后验证通过' },
      evidence: null,
      createdAt: '2026-01-01T00:02:00.000Z',
      updatedAt: '2026-01-01T00:02:00.000Z',
    }
  })
  await bloatWithIrrelevantHistory(h, taskId)
  const { text, body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, false)
  assert.equal(delivery.scope, 'integration-started')
  assert.equal(delivery.status, 'integrating')
  assert.equal(delivery.formalReview, undefined, '当前身份不可证时不得输出旧正式审查对象')
  assert.equal(delivery.reviewRecorded, true, '不得声称从未审查')
  assert.equal(delivery.acceptance.id, acceptanceId)
  assert.equal(delivery.integration.status, 'verifying')
  assert.equal(delivery.integration.verificationPassed, true)
  const deliveryText = JSON.stringify(delivery)
  assert.ok(!deliveryText.includes('approval-integration-secret'))
  assert.ok(!deliveryText.includes('/repo'))
  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
})

test('预算：注入小上限不超限，先丢 preview、后丢新交付，绝不删旧 taskState', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  await bloatWithIrrelevantHistory(h, taskId)
  const { got } = await readThroughTool(h, agent, taskId)
  const bare = { ...got } // 浅拷贝未登记 WeakMap：无交付证据的基线结果
  assert.equal(renderResult('get_task', bare).includes('"delivery"'), false)

  for (const budget of [700, 900, 1200, 2000, 3000, 6000]) {
    const withText = JSON.stringify(buildTruncationEnvelope('get_task', got, 99_999, { maxResultChars: budget }))
    const bareText = JSON.stringify(buildTruncationEnvelope('get_task', bare, 99_999, { maxResultChars: budget }))
    const withEnvelope = JSON.parse(withText)
    const bareEnvelope = JSON.parse(bareText)
    assertEnvelopeBudgets(withText, withEnvelope, budget)
    assertEnvelopeBudgets(bareText, bareEnvelope, budget)
    if (bareEnvelope.taskState !== undefined && withEnvelope.delivery !== undefined) {
      assert.notEqual(withEnvelope.taskState, undefined, `预算 ${budget}：保留新证据时不得删除旧 taskState`)
    }
    if (withEnvelope.delivery !== undefined) assert.equal(withEnvelope.delivery.schema, DELIVERY_SCHEMA)
  }

  const withText = renderResult('get_task', got)
  const bareText = renderResult('get_task', bare)
  const withEnvelope = JSON.parse(withText)
  const bareEnvelope = JSON.parse(bareText)
  assert.ok(withEnvelope.delivery)
  assert.ok(bareEnvelope.delivery === undefined)
  assert.ok(withEnvelope.preview.length < bareEnvelope.preview.length, '必须优先压缩 preview')
  assert.deepEqual(
    withEnvelope.taskState,
    JSON.parse(JSON.stringify(got[HUB_TASK_EVIDENCE])),
    'taskState 必须仍是原始视图的有界任务状态证据',
  )
  assert.ok(withEnvelope.taskState.attempts.total >= 1)
  assertEnvelopeBudgets(withText, withEnvelope, MAX_RESULT_CHARS)

  // 极小预算压缩必须终止且有硬 cap：固定有限省略序列 + tiny 占位，不空转、不超上限。
  const { compactDeliveryEvidence } = await import('../src/task-delivery-evidence.js')
  const polluted = {
    ...withEnvelope.delivery,
    junk: 'x'.repeat(5000),
    acceptance: { id: 'acceptance-x', ...(withEnvelope.delivery.acceptance ?? {}) },
  }
  for (const budget of [700, 900]) {
    const compacted = compactDeliveryEvidence(polluted, budget)
    const compactedText = JSON.stringify(compacted)
    assert.ok(compactedText.length <= budget, `压缩后必须 <= ${budget}：${compactedText.length}`)
    assert.ok(!compactedText.includes('junk'), '极端预算下只保留白名单字段')
    assert.doesNotThrow(() => JSON.parse(compactedText))
  }
})

test('超长/转义/控制字符/日志字段：交付证据有界且不泄漏输出引用', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  const state = await h.store.read()
  const task = state.tasks[taskId]
  const { round } = persistedReviewBinding(state, task)
  const hostile = `"\\\u0000\u001f\u2028${'x'.repeat(200_000)}`
  await h.store.mutate((draft) => {
    const current = draft.tasks[taskId]
    const currentRound = current.implementationReview.rounds[0]
    draft.reviews[round.reviewId].summary = hostile
    draft.reviews[round.reviewId].unverified = [hostile, '第二项']
    draft.reviews[round.reviewId].blocking = [{ issue: hostile, evidence: [] }]
    currentRound.reviewSummary = hostile
    currentRound.selfReport.summary = hostile
    currentRound.selfReport.changes = Array.from({ length: 40 }, (_, index) => ({
      path: `src/file-${index}.js`,
      note: 'n'.repeat(500),
    }))
    currentRound.selfReport.verification = [
      { command: `node --test tests/x.test.mjs${'q'.repeat(3000)}`, result: 'passed', outputRef: 'OUTPUT-REF-SECRET' },
    ]
    currentRound.objectiveVerification.files = Array.from({ length: 300 }, (_, index) => ({
      path: `src/generated-${index}.js`,
      status: 'modified',
      additions: index,
      deletions: index,
    }))
    draft.reviews[round.reviewId].logText = 'L'.repeat(100_000)
    draft.reviews[round.reviewId].rawObject = { token: 'SECRET-TOKEN' }
  })

  await bloatWithIrrelevantHistory(h, taskId)
  const { text, body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, true)
  assert.equal(delivery.formalReview.summaryPreviewTruncated, true)
  assert.ok(delivery.formalReview.summaryPreview.length <= 400)
  assertEnvelopeBudgets(text, body, MAX_RESULT_CHARS)
  const deliveryText = JSON.stringify(delivery)
  assert.ok(!deliveryText.includes('OUTPUT-REF-SECRET'), '不得复制执行者输出引用')
  assert.ok(!deliveryText.includes('SECRET-TOKEN'), '不得复制额外原始字段')
  assert.ok(!deliveryText.includes('"logText"'))
  assert.ok(!deliveryText.includes('rawObject'))
  assert.ok(JSON.stringify(delivery.objectiveDiff.files).length <= 1600)
  assert.equal(delivery.objectiveDiff.files.truncated, true)
  assert.ok(delivery.objectiveDiff.files.items.length <= 8)
})

test('preview 因转义膨胀被缩短时 truncated 必须为 true', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  const state = await h.store.read()
  const { round } = persistedReviewBinding(state, state.tasks[taskId])
  // 150 个双引号：清洗后字符数 < 200 上限，但 JSON 转义后长度超限，必须循环缩短并标 truncated。
  await h.store.mutate((draft) => {
    draft.reviews[round.reviewId].summary = '"'.repeat(150)
  })
  await bloatWithIrrelevantHistory(h, taskId)
  const { body } = await readThroughTool(h, agent, taskId)
  const delivery = requireDelivery(body)
  assert.equal(delivery.supported, true)
  assert.equal(delivery.formalReview.summaryPreviewTruncated, true, '转义膨胀缩短后必须标截断')
  assert.ok(delivery.formalReview.summaryPreview.length < 150)
  assert.ok(JSON.stringify(delivery.formalReview).length <= MAX_DELIVERY_CHARS)
})

test('携带通道私有：伪造字段/浅拷贝/JSON 克隆/外部对象一律不产生交付证据', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  const taskId = flow.task.id
  await bloatWithIrrelevantHistory(h, taskId)
  const { got } = await readThroughTool(h, agent, taskId)
  assert.ok(JSON.parse(renderResult('get_task', got)).delivery, '真实 result 实例应有证据')

  // 1) 浅拷贝：未登记 WeakMap。
  const shallow = { ...got, blob: 'b'.repeat(30_000) }
  const shallowBody = JSON.parse(renderResult('get_task', shallow))
  assertEnvelopeBudgets(JSON.stringify(shallowBody), shallowBody, MAX_RESULT_CHARS)
  assert.equal(shallowBody.delivery, undefined, '浅拷贝不得继承交付证据')

  // 2) JSON 克隆（最接近“外来对象”的伪造）：同样未登记。
  const cloned = JSON.parse(JSON.stringify(got))
  cloned.blob = 'b'.repeat(30_000)
  const clonedBody = JSON.parse(renderResult('get_task', cloned))
  assertEnvelopeBudgets(JSON.stringify(clonedBody), clonedBody, MAX_RESULT_CHARS)
  assert.equal(clonedBody.delivery, undefined, 'JSON 克隆不得获得交付证据')

  // 3) 普通对象注入同名 delivery/deliveryState 字段（含伪造通过结论）：不得被消费。
  const injected = {
    ok: true,
    operation: 'get_task',
    hubBinding: 'bound',
    needsAdoption: false,
    delivery: { schema: DELIVERY_SCHEMA, truncated: true, supported: true, formalReview: { id: 'review-fake', verdict: 'passed' } },
    deliveryState: { supported: true, formalReview: { id: 'review-fake' } },
    blob: 'b'.repeat(30_000),
  }
  const injectedBody = JSON.parse(renderResult('get_task', injected))
  assertEnvelopeBudgets(JSON.stringify(injectedBody), injectedBody, MAX_RESULT_CHARS)
  assert.equal(injectedBody.delivery, undefined, '注入的同名字段不得被当成交付证据')

  // 4) 未登记对象即使带全部“正确”字段也不泄漏其内容到 delivery。
  const fullForged = {
    ok: true,
    operation: 'get_task',
    hubBinding: 'bound',
    needsAdoption: false,
    delivery: {
      schema: DELIVERY_SCHEMA,
      truncated: true,
      supported: true,
      scope: 'pending-acceptance',
      formalReview: { id: 'review-evil', verdict: 'passed' },
      secretToken: 'SECRET-CARRIED',
    },
    blob: 'b'.repeat(30_000),
  }
  const forgedBody = JSON.parse(renderResult('get_task', fullForged))
  assertEnvelopeBudgets(JSON.stringify(forgedBody), forgedBody, MAX_RESULT_CHARS)
  assert.equal(forgedBody.delivery, undefined)
})

test('正常结果不变：≤12k 时字节一致，且不新增可枚举字段', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const flow = await driveToCodeReviewed(h)
  await bindTask(h, flow.task.id)
  const got = await facadeFor(h.service, agent).execute({
    operation: 'get_task',
    input: { taskId: flow.task.id },
    agent,
  })
  assert.equal(renderResult('get_task', got), JSON.stringify(got), '≤12k 完整结果必须字节不变')
  assert.equal(Object.prototype.hasOwnProperty.call(got, 'delivery'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(got, 'deliveryState'), false)
  assert.equal(JSON.stringify(got).includes('implementation-delivery'), false)
  assert.equal(JSON.stringify(got).includes('taskState'), false)
})

test('无实施事实/非 get_task：不硬塞交付证据，封套语义与预算不变', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent()
  const submitted = await h.service.submit({ workspace: h.workspace, description: '只读分析' })
  const taskId = submitted.task.id
  await bloatWithIrrelevantHistory(h, taskId)
  const analysisRead = await readThroughTool(h, agent, taskId)
  assert.equal(analysisRead.body.delivery, undefined)
  assertEnvelopeBudgets(analysisRead.text, analysisRead.body, MAX_RESULT_CHARS)
  assert.equal(analysisRead.body.taskState.id, taskId)

  const reviewed = await driveToCodeReviewed(h)
  await bloatWithIrrelevantHistory(h, reviewed.task.id)
  await bindTask(h, reviewed.task.id)
  const got = await facadeFor(h.service, agent).execute({
    operation: 'get_task',
    input: { taskId: reviewed.task.id },
    agent,
  })
  const stopText = JSON.stringify(buildTruncationEnvelope('stop', got, 99_999))
  const stopBody = JSON.parse(stopText)
  assertEnvelopeBudgets(stopText, stopBody, MAX_RESULT_CHARS)
  assert.equal(stopBody.delivery, undefined)
  assert.equal(stopBody.taskState, undefined)
})
