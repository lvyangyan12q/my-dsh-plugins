/**
 * task-73：同任务只读修订确认卡的离线端到端（真实门面 → 卡 → 协调层）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CentralAgentService } from '../src/index.js'
import { createAnalysisRevisionCapability } from '../src/analysis-revision.js'
import { createHubAnalysisRevisionConfirmation } from '../src/analysis-revision-confirmation.js'
import { createHubFacade } from '../src/hub-facade.js'
import { createCentralAgentTool } from '../src/hub-apply.js'
import { analysisReportText, createHarness, promptText, reviewVerdictText } from './helpers.mjs'

const HUB_BINDING = Object.freeze({ sessionId: 'hub-session-rev-card', boundAt: '2026-11-23T00:00:00.000Z' })
const AGENT = Object.freeze({ session: Object.freeze({ id: HUB_BINDING.sessionId }) })

function revisionService(h, resolver) {
  return new CentralAgentService({
    store: h.store,
    gateway: h.gateway,
    clock: h.clock,
    ids: h.ids,
    git: h.git,
    worktreeRoot: h.worktreeRoot,
    userActionResolver: h.userActionResolver,
    resultAcceptanceResolver: h.resultAcceptanceCapability?.resolver ?? null,
    analysisRevisionResolver: resolver,
  })
}

async function blockedSetup(t) {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '只读分析入口并给出方案' })
  const taskId = submitted.task.id
  await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, {
    requestId: submitted.task.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  let state = await h.store.read()
  const reviewAttempt = state.attempts && Object.values(state.attempts).find((item) => item.kind === 'review')
  assert.ok(reviewAttempt)
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({
      verdict: 'blocked',
      summary: '入口装配仍有阻断',
      blocking: [{ issue: '入口装配未完成', evidence: ['src/index.js'] }],
    }),
  })
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[taskId] = { ...HUB_BINDING }
  })
  state = await h.store.read()
  const capability = createAnalysisRevisionCapability()
  const service = revisionService(h, capability.resolver)
  const oldReportId = state.tasks[taskId].plan.reportId
  return { h, taskId, service, capability, oldReportId }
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

function facadeFor({ service, confirmation, ask }) {
  return createHubFacade({
    resolveService: () => service,
    resolveAgent: async () => AGENT,
    requestAnalysisRevision: confirmation,
  })
}

async function runRevisionTool(facade, taskId, callId = 'call-rev-1') {
  const tool = createCentralAgentTool({}, { facade })
  const text = await tool.execute(
    { operation: 'request_analysis_revision', taskId },
    { agent: AGENT, callId, signal: new AbortController().signal },
  )
  return { text, parsed: JSON.parse(text) }
}

test('真实门面→卡→协调层：同快照展示报告/阻断/版本，确认后派发一次', async (t) => {
  const { h, taskId, service, capability, oldReportId } = await blockedSetup(t)
  const { ask, calls } = askFor(0)
  const facade = (() => {
    const card = createHubAnalysisRevisionConfirmation({
      resolveService: () => service,
      resolveAgent: async () => AGENT,
      ask,
      capabilities: capability,
    })
    return createHubFacade({ resolveService: () => service, resolveAgent: async () => AGENT, requestAnalysisRevision: card })
  })()
  const beforePrompt = h.gateway.calls.prompt.length
  const { parsed } = await runRevisionTool(facade, taskId, 'call-rev-success')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.outcome, 'revision_dispatched')
  assert.ok(parsed.revisionId)
  assert.notEqual(parsed.revisionId, oldReportId, '成功 revisionId 不得用 sourceReportId 充数')
  assert.ok(parsed.attemptId)
  assert.ok(parsed.requestId)
  assert.equal(calls.length, 1)
  assert.match(calls[0].questions[0].detail, /入口装配未完成/)
  assert.match(calls[0].questions[0].detail, /plan-1/)
  assert.match(calls[0].questions[0].detail, /入口位于 src\/index\.js/)
  assert.equal(h.gateway.calls.prompt.length, beforePrompt + 1)
  const prompt = promptText(h.gateway.calls.prompt.at(-1))
  assert.match(prompt, /入口装配未完成/)
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].analysisRevision.status, 'running')
})

test('卡取消：零派发、零 attempt、零 prompt', async (t) => {
  const { h, taskId, service, capability } = await blockedSetup(t)
  const { ask } = askFor(1)
  const card = createHubAnalysisRevisionConfirmation({
    resolveService: () => service,
    resolveAgent: async () => AGENT,
    ask,
    capabilities: capability,
  })
  const facade = createHubFacade({ resolveService: () => service, resolveAgent: async () => AGENT, requestAnalysisRevision: card })
  const beforePrompt = h.gateway.calls.prompt.length
  const { parsed } = await runRevisionTool(facade, taskId, 'call-rev-cancel')
  assert.equal(parsed.ok, false)
  assert.equal(parsed.code, 'not-confirmed')
  assert.equal(h.gateway.calls.prompt.length, beforePrompt)
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].analysisRevision ?? null, null)
})

test('卡等待期间归属变化：拒绝且零派发', async (t) => {
  const { h, taskId, service, capability } = await blockedSetup(t)
  const { ask } = askFor(0, async () => {
    await h.store.mutate((draft) => {
      draft.hubBindings[taskId] = { ...HUB_BINDING, boundAt: '2026-11-23T00:00:09.000Z' }
    })
  })
  const card = createHubAnalysisRevisionConfirmation({
    resolveService: () => service,
    resolveAgent: async () => AGENT,
    ask,
    capabilities: capability,
  })
  const facade = createHubFacade({ resolveService: () => service, resolveAgent: async () => AGENT, requestAnalysisRevision: card })
  const beforePrompt = h.gateway.calls.prompt.length
  const { parsed } = await runRevisionTool(facade, taskId, 'call-rev-hub-change')
  assert.equal(parsed.ok, false)
  assert.equal(parsed.code, 'hub/binding-changed')
  assert.equal(h.gateway.calls.prompt.length, beforePrompt)
})

test('卡等待期间来源变化：拒绝且零派发', async (t) => {
  const { h, taskId, service, capability } = await blockedSetup(t)
  const { ask } = askFor(0, async () => {
    await h.store.mutate((draft) => {
      const reviewId = draft.tasks[taskId].reviewIds.at(-1)
      draft.reviews[reviewId].blocking = [{ issue: '来源在等待期间变化', evidence: [] }]
    })
  })
  const card = createHubAnalysisRevisionConfirmation({
    resolveService: () => service,
    resolveAgent: async () => AGENT,
    ask,
    capabilities: capability,
  })
  const facade = createHubFacade({ resolveService: () => service, resolveAgent: async () => AGENT, requestAnalysisRevision: card })
  const beforePrompt = h.gateway.calls.prompt.length
  const { parsed } = await runRevisionTool(facade, taskId, 'call-rev-source-change')
  assert.equal(parsed.ok, false)
  assert.equal(parsed.code, 'analysis-revision/source-changed')
  assert.equal(h.gateway.calls.prompt.length, beforePrompt)
})

test('未知投递不自动重试、needsVerification；异常与 details 不泄漏给工具', async (t) => {
  const { h, taskId, service, capability } = await blockedSetup(t)
  h.gateway.behavior.promptThrows = new Error('private-token-should-not-leak')
  const { ask } = askFor(0)
  const card = createHubAnalysisRevisionConfirmation({
    resolveService: () => service,
    resolveAgent: async () => AGENT,
    ask,
    capabilities: capability,
  })
  const facade = createHubFacade({ resolveService: () => service, resolveAgent: async () => AGENT, requestAnalysisRevision: card })
  const beforePrompt = h.gateway.calls.prompt.length
  const { text, parsed } = await runRevisionTool(facade, taskId, 'call-rev-unknown')
  assert.equal(parsed.ok, false)
  assert.equal(parsed.needsVerification, true)
  assert.equal(h.gateway.calls.prompt.length, beforePrompt + 1, '未知不得自动重试')
  assert.doesNotMatch(text, /private-token-should-not-leak/)

  // prepare 异常/任意 details 不进入工具结果。
  const secretService = {
    store: service.store,
    prepareAnalysisRevision: async () => {
      throw new Error('prepare-private-token')
    },
    startAnalysisRevision: async () => {
      throw new Error('start-private-token')
    },
  }
  const secretCard = createHubAnalysisRevisionConfirmation({
    resolveService: () => secretService,
    resolveAgent: async () => AGENT,
    ask,
    capabilities: capability,
  })
  const secretFacade = createHubFacade({ resolveService: () => secretService, resolveAgent: async () => AGENT, requestAnalysisRevision: secretCard })
  const secret = await runRevisionTool(secretFacade, taskId, 'call-rev-secret')
  assert.equal(secret.parsed.ok, false)
  assert.doesNotMatch(secret.text, /prepare-private-token|start-private-token/)

  const detailsService = {
    store: service.store,
    prepareAnalysisRevision: async () => ({
      ok: false,
      code: 'analysis-revision/state-not-eligible',
      message: '不可用',
      details: { privateDetails: 'should-not-leak' },
    }),
    startAnalysisRevision: async () => assert.fail('不应启动'),
  }
  const detailsCard = createHubAnalysisRevisionConfirmation({
    resolveService: () => detailsService,
    resolveAgent: async () => AGENT,
    ask,
    capabilities: capability,
  })
  const detailsFacade = createHubFacade({ resolveService: () => detailsService, resolveAgent: async () => AGENT, requestAnalysisRevision: detailsCard })
  const details = await runRevisionTool(detailsFacade, taskId, 'call-rev-details')
  assert.equal(details.parsed.ok, false)
  assert.doesNotMatch(details.text, /should-not-leak|privateDetails/)
})

test('缺少成功关键事实时不当作成功，标记需核实', async (t) => {
  const { taskId, service, capability } = await blockedSetup(t)
  service.startAnalysisRevision = async () => ({ ok: true, outcome: 'revision_dispatched', task: { analysisRevision: null } })
  const { ask } = askFor(0)
  const card = createHubAnalysisRevisionConfirmation({
    resolveService: () => service,
    resolveAgent: async () => AGENT,
    ask,
    capabilities: capability,
  })
  const facade = createHubFacade({ resolveService: () => service, resolveAgent: async () => AGENT, requestAnalysisRevision: card })
  const { parsed } = await runRevisionTool(facade, taskId, 'call-rev-missing-facts')
  assert.equal(parsed.ok, false)
  assert.equal(parsed.code, 'analysis-revision/outcome-unknown')
  assert.equal(parsed.needsVerification, true)
})
