/**
 * task-68：结果验收的独立确认卡 + 工具到真实服务端的离线验证。
 *
 * 不打开真实卡、不重启、不操作真实任务；使用 fake ask/fake host 与真实 CentralAgentService。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import {
  CentralAgentService,
  createService,
} from '../src/index.js'
import { createHubFacade } from '../src/hub-facade.js'
import { createCentralAgentTool } from '../src/hub-apply.js'
import { createResultAcceptanceCapability } from '../src/user-action-capability.js'
import { deriveResultAcceptanceBinding } from '../src/result-acceptance-binding.js'
import { createHubResultAcceptanceConfirmation } from '../src/result-acceptance-confirmation.js'
import {
  createHarness,
  driveToImplemented,
  implementationReportText,
  reviewVerdictText,
} from './helpers.mjs'

const HUB_BINDING = Object.freeze({
  sessionId: 'hub-session-1',
  boundAt: '2026-11-21T00:00:00.000Z',
})
const AGENT = Object.freeze({ session: Object.freeze({ id: HUB_BINDING.sessionId }) })

function serviceWithResolver(h, resolver) {
  return new CentralAgentService({
    store: h.store,
    gateway: h.gateway,
    clock: h.clock,
    ids: h.ids,
    git: h.git,
    worktreeRoot: h.worktreeRoot,
    userActionResolver: h.userActionResolver,
    resultAcceptanceResolver: resolver,
  })
}

async function reviewedCodeTask(t, { reviewUnverified = null } = {}) {
  const h = createHarness(t)
  const flow = await driveToImplemented(h, { scopeSummary: '只调整 src/index.js 的入口装配' })
  await h.service.onSessionTurnEnd(flow.implSession, {
    requestId: flow.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(),
  })
  const pending = await h.service.getTask(flow.task.id)
  const reviewAttempt = pending.attempts.filter((attempt) => attempt.kind === 'review' && attempt.phase === 'implementation').at(-1)
  assert.ok(reviewAttempt)
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({
      verdict: 'passed',
      summary: '通过',
      ...(reviewUnverified === null ? {} : { unverified: reviewUnverified }),
    }),
  })
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[flow.task.id] = { ...HUB_BINDING }
  })
  const state = await h.store.read()
  const derived = deriveResultAcceptanceBinding(state, flow.task.id)
  assert.equal(derived.ok, true)
  return { h, taskId: flow.task.id, binding: derived.binding, state }
}

function askFor(selectionIndex, onAsk = null) {
  const calls = []
  const ask = async (request) => {
    calls.push(request)
    if (onAsk) await onAsk(request)
    const question = request.questions[0]
    return { answers: [{ id: question.id, selected: [question.options[selectionIndex].label] }] }
  }
  return { ask, calls }
}

function confirmationFor(service, capability, ask) {
  return createHubResultAcceptanceConfirmation({
    resolveService: () => service,
    resolveAgent: async () => AGENT,
    ask,
    capabilities: capability,
  })
}

test('确认卡展示派生结果并确认后写验收；取消/超时零写入', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  const { ask, calls } = askFor(0)
  const confirmation = confirmationFor(service, capability, ask)

  const result = await confirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-1',
    facts: { taskId },
  })
  assert.equal(result.ok, true)
  assert.equal(result.accepted, true)
  assert.equal(result.outcome, 'accepted')
  assert.ok(result.acceptanceId)
  assert.equal(calls.length, 1)
  const detail = calls[0].questions[0].detail
  assert.match(detail, new RegExp(binding.workspace.replace(/\\/g, '\\\\')))
  assert.match(detail, new RegExp(binding.implementationAttemptId))
  assert.match(detail, new RegExp(`round ${binding.reviewRound}`))
  assert.match(detail, /未验证项/)
  assert.match(detail, /不合并、不集成、不推送、不部署/)
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].acceptance.resultDigest, binding.resultDigest)
  assert.deepEqual(state.tasks[taskId].acceptance.hubBinding, HUB_BINDING)

  // 取消：新任务，ask 选择取消；零写入。
  const second = await reviewedCodeTask(t)
  const cap2 = createResultAcceptanceCapability()
  const service2 = serviceWithResolver(second.h, cap2.resolver)
  const cancelAsk = askFor(1)
  const cancelConfirmation = confirmationFor(service2, cap2, cancelAsk.ask)
  const cancelled = await cancelConfirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-2',
    facts: { taskId: second.taskId },
  })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.code, 'not-confirmed')
  assert.equal((await second.h.store.read()).tasks[second.taskId].acceptance, undefined)

  // 超时/Abort：ask 抛 AbortError；零写入。
  const aborting = confirmationFor(service2, cap2, async () => {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' })
  })
  const aborted = await aborting({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-3',
    facts: { taskId: second.taskId },
  })
  assert.equal(aborted.ok, false)
  assert.equal(aborted.code, 'confirmation-aborted')
  assert.equal((await second.h.store.read()).tasks[second.taskId].acceptance, undefined)

  // 超时：ask 抛 TimeoutError；零写入。
  const timingOut = confirmationFor(service2, cap2, async () => {
    throw Object.assign(new Error('timeout'), { name: 'TimeoutError' })
  })
  const timedOut = await timingOut({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-4',
    facts: { taskId: second.taskId },
  })
  assert.equal(timedOut.ok, false)
  assert.equal(timedOut.code, 'confirmation-aborted')
  assert.equal((await second.h.store.read()).tasks[second.taskId].acceptance, undefined)
})

test('确认期间结果或 hubBinding 变化：拒绝且零写入', async (t) => {
  const { h, taskId } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)

  const changingAsk = askFor(0, async () => {
    await h.store.mutate((draft) => {
      draft.tasks[taskId].implementationReview.rounds.at(-1).reviewSummary = '确认期间变化'
    })
  })
  const confirmation = confirmationFor(service, capability, changingAsk.ask)
  const changed = await confirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-change',
    facts: { taskId },
  })
  assert.equal(changed.ok, false)
  assert.equal(changed.code, 'acceptance/result-changed')
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)

  const rebindingAsk = askFor(0, async () => {
    await h.store.mutate((draft) => {
      draft.hubBindings[taskId] = { ...HUB_BINDING, boundAt: '2026-11-21T00:00:01.000Z' }
    })
  })
  const confirmation2 = confirmationFor(service, capability, rebindingAsk.ask)
  const rebound = await confirmation2({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-rebind',
    facts: { taskId },
  })
  assert.equal(rebound.ok, false)
  assert.equal(rebound.code, 'hub/binding-changed')
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('前置已有验收：只报告历史事实，不打开卡、不认定本次成功', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  const { ask } = askFor(0)
  const confirmation = confirmationFor(service, capability, ask)
  const first = await confirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-first',
    facts: { taskId },
  })
  assert.equal(first.ok, true)
  assert.equal(first.accepted, true)

  const capability2 = createResultAcceptanceCapability()
  const service2 = serviceWithResolver(h, capability2.resolver)
  const { ask: ask2, calls: calls2 } = askFor(0)
  const confirmation2 = confirmationFor(service2, capability2, ask2)
  const second = await confirmation2({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-second',
    facts: { taskId },
  })
  assert.equal(second.ok, false)
  assert.equal(second.code, 'acceptance/already-accepted')
  assert.equal(second.accepted, false)
  assert.equal(second.alreadyAccepted, true)
  assert.equal(second.historical, true)
  assert.equal(calls2.length, 0, '前置已有验收不得再打开卡')
  assert.equal((await h.store.read()).tasks[taskId].acceptance.resultDigest, binding.resultDigest)
})

test('卡后竞态：只有记录 binding、记录 hubBinding、当前 binding 全精确匹配才 already_accepted', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)

  const exactAsk = askFor(0, async () => {
    await h.store.mutate((draft) => {
      draft.tasks[taskId].acceptance = {
        id: 'acceptance-race-exact',
        resultBinding: structuredClone(binding),
        resultDigest: binding.resultDigest,
        hubBinding: { ...HUB_BINDING },
      }
    })
  })
  const exactConfirmation = confirmationFor(service, capability, exactAsk.ask)
  const exact = await exactConfirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-race-exact',
    facts: { taskId },
  })
  assert.equal(exact.ok, true)
  assert.equal(exact.outcome, 'already_accepted')
  assert.equal(exact.acceptanceId, 'acceptance-race-exact')

  const { h: h2, taskId: taskId2, binding: binding2 } = await reviewedCodeTask(t)
  const cap2 = createResultAcceptanceCapability()
  const service2 = serviceWithResolver(h2, cap2.resolver)
  const otherAsk = askFor(0, async () => {
    await h2.store.mutate((draft) => {
      draft.tasks[taskId2].acceptance = {
        id: 'acceptance-race-other',
        resultBinding: { ...structuredClone(binding2), reviewId: 'review-other' },
        resultDigest: binding2.resultDigest,
        hubBinding: { ...HUB_BINDING },
      }
    })
  })
  const otherConfirmation = confirmationFor(service2, cap2, otherAsk.ask)
  const other = await otherConfirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-race-other',
    facts: { taskId: taskId2 },
  })
  assert.equal(other.ok, false)
  assert.equal(other.code, 'acceptance/already-accepted-other-result')
  assert.notEqual(other.accepted, true)

  const { h: h3, taskId: taskId3, binding: binding3 } = await reviewedCodeTask(t)
  const cap3 = createResultAcceptanceCapability()
  const service3 = serviceWithResolver(h3, cap3.resolver)
  const hubAsk = askFor(0, async () => {
    await h3.store.mutate((draft) => {
      draft.tasks[taskId3].acceptance = {
        id: 'acceptance-race-hub',
        resultBinding: structuredClone(binding3),
        resultDigest: binding3.resultDigest,
        hubBinding: { ...HUB_BINDING, boundAt: '2026-11-21T00:00:09.000Z' },
      }
    })
  })
  const hubConfirmation = confirmationFor(service3, cap3, hubAsk.ask)
  const hub = await hubConfirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-race-hub',
    facts: { taskId: taskId3 },
  })
  assert.equal(hub.ok, false)
  assert.equal(hub.code, 'hub/binding-changed')
  assert.notEqual(hub.accepted, true)
})

test('卡片与 frozen binding 同源：不调用第二次 getTask；未验证字段缺失显示未知而非“无”', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  let getTaskCalls = 0
  service.getTask = () => {
    getTaskCalls += 1
    throw new Error('确认卡不应第二次 getTask')
  }
  const { ask, calls } = askFor(0)
  const confirmation = confirmationFor(service, capability, ask)
  const result = await confirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-same-snapshot',
    facts: { taskId },
  })
  assert.equal(result.ok, true)
  assert.equal(getTaskCalls, 0, '卡片字段必须与 frozen binding 同源投影')
  assert.equal(calls[0].questions[0].detail.includes(binding.workspace), true)

  // 缺失未验证字段：明确“未知（未提供）”，不能显示“无”。
  const { h: h2, taskId: taskId2 } = await reviewedCodeTask(t)
  await h2.store.mutate((draft) => {
    const task = draft.tasks[taskId2]
    const round = task.implementationReview.rounds.at(-1)
    const review = draft.reviews[round.reviewId]
    delete round.unverified
    delete review.unverified
  })
  const cap2 = createResultAcceptanceCapability()
  const service2 = serviceWithResolver(h2, cap2.resolver)
  const { ask: ask2, calls: calls2 } = askFor(1)
  const confirmation2 = confirmationFor(service2, cap2, ask2)
  const cancelled = await confirmation2({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-missing-unverified',
    facts: { taskId: taskId2 },
  })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.code, 'not-confirmed')
  const detail = calls2[0].questions[0].detail
  assert.match(detail, /未知（未提供）/)
  assert.doesNotMatch(detail, /无（已记录为空）/)
})

test('合法审查报告 parser 的不同未验证字符串在卡上原样显示并只去重完全相同项', async (t) => {
  const { h, taskId } = await reviewedCodeTask(t, {
    reviewUnverified: ['未验证文本甲', '未验证文本甲', '未验证文本乙'],
  })
  const state = await h.store.read()
  const latest = state.tasks[taskId].implementationReview.rounds.at(-1)
  const review = state.reviews[latest.reviewId]
  assert.ok(Array.isArray(review.unverified), '正式 review.unverified 来自 report-parser 的 string[]')
  assert.deepEqual(review.unverified, ['未验证文本甲', '未验证文本甲', '未验证文本乙'])

  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  const { ask, calls } = askFor(1) // 取消，仅检查卡片展示
  const confirmation = confirmationFor(service, capability, ask)
  const result = await confirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-unverified-display',
    facts: { taskId },
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-confirmed')
  const detail = calls[0].questions[0].detail
  assert.match(detail, /未验证文本甲/)
  assert.match(detail, /未验证文本乙/)
  assert.equal((detail.match(/未验证文本甲/g) ?? []).length, 1, '相同文本只出现一次')
  assert.equal((detail.match(/未验证文本乙/g) ?? []).length, 1, '不同文本必须保留')
  assert.doesNotMatch(detail, /-\s*：/, '不得把字符串塌缩成空项')
})

test('卡后只变正式 review.unverified：拒绝旧卡，零写入', async (t) => {
  const { h, taskId } = await reviewedCodeTask(t, { reviewUnverified: ['旧未验证文本'] })
  const state = await h.store.read()
  const latest = state.tasks[taskId].implementationReview.rounds.at(-1)
  const reviewId = latest.reviewId
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  const changingAsk = askFor(0, async () => {
    await h.store.mutate((draft) => {
      draft.reviews[reviewId].unverified = ['新未验证文本']
    })
  })
  const confirmation = confirmationFor(service, capability, changingAsk.ask)
  const result = await confirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-unverified-changed',
    facts: { taskId },
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'acceptance/result-changed')
  assert.notEqual(result.accepted, true)
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('服务结果未知：确认卡不当作成功、needsVerification 且不重试', async (t) => {
  const { h, taskId } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const base = h.store
  const failingStore = {
    dir: base.dir,
    read: (...args) => base.read(...args),
    async mutate() {
      throw new Error('write-unknown')
    },
  }
  const service = new CentralAgentService({
    store: failingStore,
    gateway: h.gateway,
    clock: h.clock,
    ids: h.ids,
    git: h.git,
    worktreeRoot: h.worktreeRoot,
    userActionResolver: h.userActionResolver,
    resultAcceptanceResolver: capability.resolver,
  })
  const { ask } = askFor(0)
  const confirmation = confirmationFor(service, capability, ask)
  const result = await confirmation({
    agent: AGENT,
    signal: new AbortController().signal,
    callId: 'call-unknown',
    facts: { taskId },
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'acceptance/outcome-unknown')
  assert.equal(result.needsVerification, true)
  assert.equal(result.accepted, false)
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('工具 → 确认卡 → 真实服务端：request_result_acceptance 只传 taskId 并完成验收', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  const { ask, calls } = askFor(0)
  const confirmation = confirmationFor(service, capability, ask)
  const facade = createHubFacade({
    resolveService: () => service,
    resolveAgent: async () => AGENT,
    requestResultAcceptance: confirmation,
  })
  const tool = createCentralAgentTool({}, { facade })

  const text = await tool.execute(
    { operation: 'request_result_acceptance', taskId },
    { agent: AGENT, callId: 'tool-call-1', signal: new AbortController().signal },
  )
  const parsed = JSON.parse(text)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.accepted, true)
  assert.equal(parsed.outcome, 'accepted')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].questions[0].detail.includes(binding.workspace), true)
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].status, 'accepted')
  assert.equal(state.tasks[taskId].acceptance.resultDigest, binding.resultDigest)

  // 已验收后再次走工具：只报告历史事实，不打开卡、不认定本次成功。
  const cap2 = createResultAcceptanceCapability()
  const service2 = serviceWithResolver(h, cap2.resolver)
  const { ask: ask2, calls: calls2 } = askFor(0)
  const confirmation2 = confirmationFor(service2, cap2, ask2)
  const facade2 = createHubFacade({
    resolveService: () => service2,
    resolveAgent: async () => AGENT,
    requestResultAcceptance: confirmation2,
  })
  const tool2 = createCentralAgentTool({}, { facade: facade2 })
  const text2 = await tool2.execute(
    { operation: 'request_result_acceptance', taskId },
    { agent: AGENT, callId: 'tool-call-2', signal: new AbortController().signal },
  )
  const parsed2 = JSON.parse(text2)
  assert.equal(parsed2.ok, false)
  assert.equal(parsed2.code, 'acceptance/already-accepted')
  assert.equal(parsed2.alreadyAccepted, true)
  assert.equal(parsed2.accepted, false)
  assert.equal(parsed2.needsVerification, false)
  assert.equal(calls2.length, 0, '前置已有验收不得再打开卡')
})

test('生产装配证据：apply 注入独立 capability/resolver，且 createService 透传', async () => {
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
  assert.match(source, /createResultAcceptanceCapability/)
  assert.match(source, /resultAcceptanceResolver: resultAcceptanceCapability\.resolver/)
  assert.match(source, /requestResultAcceptance: resultAcceptanceConfirmation/)

  const h = createHarness({ after() {} })
  const capability = createResultAcceptanceCapability()
  const service = createService({
    store: h.store,
    gateway: h.gateway,
    resultAcceptanceResolver: capability.resolver,
  })
  assert.equal(service.integration.resultAcceptanceResolver, capability.resolver)
})
