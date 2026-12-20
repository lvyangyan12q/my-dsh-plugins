/**
 * 接缝：中枢会话绑定与非授权业务门面（hub-facade）。
 *
 * 证明：身份只来自真实工具上下文的 agent（精确实例比对、拒绝 subagent），模型输入
 * 不能携带权威字段；绑定写入 `service.store.hubBindings`，修改类操作只允许绑定到当前
 * 中枢会话的任务；submit 后绑定写盘失败明确返回“未绑定/需接管”而不是整体成功；
 * adopt_hub 必须经注入的人类确认端口（缺失/未确认/异常一律 fail closed）；
 * 读接口不泄漏内部 actionId、输出有界且可 JSON 序列化；门面永不以抛错作为业务失败。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createHarness,
  createFakeClock,
  createFakeGateway,
  createFakeIds,
  createTempDir,
} from './helpers.mjs'
import { CentralAgentService } from '../src/hub-service.js'
import { createTaskStore } from '../src/task-store.js'
import { BOUNDED_JSON_LIMITS, boundedJson, createHubFacade, HUB_FACADE_OPERATIONS } from '../src/hub-facade.js'
import { HUB_TASK_EVIDENCE, TASK_EVIDENCE_SCHEMA } from '../src/task-evidence.js'
import { MAX_RESULT_CHARS, renderResult } from '../src/hub-apply.js'

/** 真实工具上下文里的 agent 形状（identity 只靠实例，不来自 input）。 */
function hubAgent(sessionId, headerPatch = {}) {
  return { id: sessionId, session: { id: sessionId, header: { id: sessionId, cwd: process.cwd(), ...headerPatch } } }
}

function facadeFor(service, { agents = new Map(), requestAdoption = null, requestPlanApproval = null, requestImplementationStart = null } = {}) {
  return createHubFacade({
    resolveService: () => service,
    resolveAgent: (sessionId) => agents.get(sessionId) ?? null,
    requestAdoption,
    requestPlanApproval,
    requestImplementationStart,
  })
}

function agentMap(...agents) {
  return new Map(agents.map((agent) => [agent.session.id, agent]))
}

/** 手动控制 resolve 的 promise：用于制造“等待确认期间”的并发窗口。 */
function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('未知 operation / 未就绪 / 取消：返回结构化 JSON 失败，不抛错', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-1')

  const unknown = await facadeFor(h.service, { agents: agentMap(agent) }).execute({
    operation: 'accept',
    input: {},
    agent,
  })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'hub/unknown-operation')
  assert.deepEqual(unknown.operations, [...HUB_FACADE_OPERATIONS])
  assert.ok(unknown.operations.includes('submit_analysis'))
  assert.ok(!unknown.operations.includes('accept'), '不得暴露未实现的授权类操作')

  const notReady = await createHubFacade({ resolveService: () => null, resolveAgent: () => agent }).execute({
    operation: 'list_tasks',
    input: {},
    agent,
  })
  assert.equal(notReady.ok, false)
  assert.equal(notReady.code, 'hub/not-ready')

  const noResolver = await createHubFacade({ resolveService: () => h.service }).execute({
    operation: 'list_tasks',
    input: {},
    agent,
  })
  assert.equal(noResolver.code, 'hub/not-ready')

  const aborted = await facadeFor(h.service, { agents: agentMap(agent) }).execute({
    operation: 'list_tasks',
    input: {},
    agent,
    signal: AbortSignal.abort(),
  })
  assert.equal(aborted.code, 'hub/aborted')
  assert.equal(h.gateway.calls.create.length, 0)
})

test('agent 身份校验：缺失/伪造/subagent/非存活会话都拒绝，且零业务调用', async (t) => {
  const h = createHarness(t)
  const real = hubAgent('hub-1')
  const forged = hubAgent('hub-1')

  const missing = await facadeFor(h.service, { agents: agentMap(real) }).execute({ operation: 'list_tasks', input: {} })
  assert.equal(missing.code, 'hub/agent-required')

  const subagent = hubAgent('hub-child', { origin: 'subagent' })
  const asSubagent = await facadeFor(h.service, {
    agents: agentMap(subagent, real),
  }).execute({ operation: 'list_tasks', input: {}, agent: subagent })
  assert.equal(asSubagent.code, 'hub/subagent-forbidden')

  const mismatch = await facadeFor(h.service, { agents: agentMap(real) }).execute({
    operation: 'list_tasks',
    input: {},
    agent: forged,
  })
  assert.equal(mismatch.code, 'hub/session-mismatch', '同 sessionId 的不同实例不是 live root')

  const notLive = await facadeFor(h.service, { agents: new Map() }).execute({
    operation: 'list_tasks',
    input: {},
    agent: real,
  })
  assert.equal(notLive.code, 'hub/session-not-live')

  const throwing = createHubFacade({
    resolveService: () => h.service,
    resolveAgent: () => {
      throw new Error('session disposed')
    },
  })
  const failed = await throwing.execute({ operation: 'list_tasks', input: {}, agent: real })
  assert.equal(failed.code, 'hub/session-not-live')

  assert.equal(h.gateway.calls.create.length, 0)
  assert.deepEqual((await h.store.read()).tasks, {})
})

test('模型输入拒绝权威字段与未知字段：不调用业务、不产生任务', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-1')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })

  for (const field of ['actionId', 'sessionId', 'by', 'grantedBy', 'agent', 'callId']) {
    const result = await facade.execute({ operation: 'submit_analysis', input: { [field]: 'forged', description: 'x' }, agent })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'hub/authority-field-forbidden', `${field} 必须被拒绝`)
    assert.equal(result.field, field)
  }

  const unknownField = await facade.execute({ operation: 'list_tasks', input: { limit: 1 }, agent })
  assert.equal(unknownField.code, 'hub/unknown-input-field')

  // request_plan_approval 不再接受模型提供的范围文案/工作区（只能作展示期望值的 planVersion）。
  for (const field of ['scopeSummary', 'workspaces', 'note']) {
    const result = await facade.execute({ operation: 'request_plan_approval', input: { taskId: 't', [field]: 'x' }, agent })
    assert.equal(result.code, 'hub/unknown-input-field', `${field} 必须被拒绝`)
  }

  assert.equal(h.gateway.calls.create.length, 0)
  assert.deepEqual((await h.store.read()).tasks, {})
})

test('submit_analysis 成功后写入持久绑定；list_tasks / get_task 只做有界读取', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })

  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
    callId: 'call-1',
  })
  assert.equal(submitted.ok, true)
  assert.equal(submitted.outcome, 'dispatched')
  assert.equal(submitted.binding.bound, true)
  assert.equal(h.gateway.calls.create.length, 1)

  const state = await h.store.read()
  assert.deepEqual(state.hubBindings[submitted.taskId].sessionId, 'hub-A')

  const listed = await facade.execute({ operation: 'list_tasks', input: {}, agent })
  assert.equal(listed.ok, true)
  assert.equal(listed.hubSessionId, 'hub-A')
  assert.equal(listed.tasks.length, 1)
  assert.equal(listed.tasks[0].hubBinding, 'bound')
  assert.equal(listed.truncated, false)

  const got = await facade.execute({ operation: 'get_task', input: { taskId: submitted.taskId }, agent })
  assert.equal(got.ok, true)
  assert.equal(got.hubBinding, 'bound')
  assert.equal(got.needsAdoption, false)
  assert.equal(got.task.id, submitted.taskId)
})

test('绑定跨会话：其他中枢会话与未绑定任务都拒绝修改，读可发现并提示接管', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const agentB = hubAgent('hub-B')
  const facade = facadeFor(h.service, { agents: agentMap(agentA, agentB) })

  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent: agentA,
  })
  const taskId = submitted.taskId

  const readByB = await facade.execute({ operation: 'get_task', input: { taskId }, agent: agentB })
  assert.equal(readByB.ok, true, '读接口可发现任务，不冒充不存在')
  assert.equal(readByB.hubBinding, 'other-session')
  assert.equal(readByB.needsAdoption, true)

  for (const [operation, input] of [
    ['followup', { taskId, content: '补充' }],
    ['stop', { taskId, reason: '用户停止' }],
    ['verify_stop', { taskId }],
  ]) {
    const denied = await facade.execute({ operation, input, agent: agentB })
    assert.equal(denied.ok, false, `${operation} 不能改他人绑定任务`)
    assert.equal(denied.code, 'hub/task-other-session')
    assert.equal(denied.needsAdoption, true)
  }

  // 去掉绑定后：未绑定任务同样拒绝修改。
  await h.store.mutate((state) => {
    delete state.hubBindings[taskId]
  })
  const unbound = await facade.execute({ operation: 'followup', input: { taskId, content: '补充' }, agent: agentA })
  assert.equal(unbound.ok, false)
  assert.equal(unbound.code, 'hub/task-unbound')
  assert.equal(unbound.needsAdoption, true)

  const unknown = await facade.execute({ operation: 'followup', input: { taskId: 'task-missing', content: 'x' }, agent: agentA })
  assert.equal(unknown.code, 'hub/task-not-found')

  // 恢复绑定（模拟用户确认接管后写入）后，同会话任务可以正常补充。
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[taskId] = { sessionId: 'hub-A', boundAt: '2026-01-01T00:00:00.000Z' }
  })
  const bound = await facade.execute({ operation: 'followup', input: { taskId, content: '检查配置' }, agent: agentA, callId: 'call-f' })
  assert.equal(bound.ok, true)
  assert.equal(bound.binding.bound, true)
  assert.equal(h.gateway.calls.prompt.at(-1).sessionId, submitted.task.analysis.sessionId)
  assert.equal(h.gateway.calls.prompt.at(-1).requestId, `${taskId}:followup:hub-call-f`, 'messageId 由 callId 派生')
})

test('submit 后绑定写盘失败：明确返回未绑定/需接管，不宣称整体成功（记录先派发后绑定的顺序风险）', async (t) => {
  const dataDir = createTempDir(t, 'ca-hub-binding-fail-')
  const realStore = createTaskStore({ dir: dataDir })
  // 只让“写 hubBindings”的 mutate 失败：模拟持久绑定写盘失败。
  const failingStore = {
    read: () => realStore.read(),
    flush: () => realStore.flush(),
    mutate: (mutator) =>
      realStore.mutate((draft) => {
        const result = mutator(draft)
        if (draft.hubBindings !== undefined) {
          throw Object.assign(new Error('bind write failed'), { code: 'EIO' })
        }
        return result
      }),
  }
  const gateway = createFakeGateway()
  const service = new CentralAgentService({
    store: failingStore,
    gateway,
    clock: createFakeClock(),
    ids: createFakeIds(),
  })
  const agent = hubAgent('hub-A')
  const facade = createHubFacade({ resolveService: () => service, resolveAgent: () => agent })

  const result = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: createTempDir(t, 'ca-hub-workspace-'), description: '分析入口文件' },
    agent,
  })
  assert.equal(result.ok, false, '绑定失败时不得宣称整体成功')
  assert.equal(result.code, 'hub/binding-failed')
  assert.equal(result.taskId !== null, true)
  assert.equal(result.dispatched, true, '业务服务已经先创建/派发')
  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.binding.bound, false)
  assert.equal(result.needsAdoption, true)

  const persisted = await realStore.read()
  assert.ok(persisted.tasks[result.taskId], '任务已落盘（先派发）')
  assert.equal(persisted.hubBindings, undefined, '绑定写盘失败不得留下绑定')
  // 顺序风险：执行会话已创建，但任务未绑定 → 只能由用户确认接管，不能重试 submit（会二次派发）。
  assert.equal(gateway.calls.create.length, 1)
})

test('adopt_hub 必须经人类确认端口：缺失/未确认/异常都 fail closed，确认后才绑定', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const submitted = await facadeFor(h.service, { agents: agentMap(agent) }).execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId
  await h.store.mutate((state) => {
    delete state.hubBindings[taskId]
  })

  const noPort = await facadeFor(h.service, { agents: agentMap(agent) }).execute({
    operation: 'adopt_hub',
    input: { taskId },
    agent,
  })
  assert.equal(noPort.ok, false)
  assert.equal(noPort.code, 'hub/human-confirmation-unavailable')
  assert.equal((await h.store.read()).hubBindings?.[taskId], undefined, '无端口不得绑定')

  const rejected = await facadeFor(h.service, {
    agents: agentMap(agent),
    requestAdoption: () => ({ confirmed: false }),
  }).execute({ operation: 'adopt_hub', input: { taskId }, agent })
  assert.equal(rejected.code, 'hub/adoption-not-confirmed')

  const brokenPort = await facadeFor(h.service, {
    agents: agentMap(agent),
    requestAdoption: () => {
      throw new Error('confirm UI crashed')
    },
  }).execute({ operation: 'adopt_hub', input: { taskId }, agent })
  assert.equal(brokenPort.code, 'hub/human-confirmation-failed')

  let confirmCalls = 0
  const confirming = facadeFor(h.service, {
    agents: agentMap(agent),
    requestAdoption: () => {
      confirmCalls += 1
      return { confirmed: true }
    },
  })
  const adopted = await confirming.execute({ operation: 'adopt_hub', input: { taskId }, agent })
  assert.equal(adopted.ok, true)
  assert.equal(adopted.adopted, true)
  assert.equal(adopted.binding.bound, true)
  assert.equal(confirmCalls, 1)
  assert.equal((await h.store.read()).hubBindings[taskId].sessionId, 'hub-A')

  // 已绑定任务再次 adopt 幂等，且不再要求确认端口。
  const again = await confirming.execute({ operation: 'adopt_hub', input: { taskId }, agent })
  assert.equal(again.ok, true)
  assert.equal(again.adopted, false)
  assert.equal(again.alreadyBound, true)
  assert.equal(confirmCalls, 1)
})

test('request_implementation_start：缺失端口 fail closed；只传 taskId；固定字段投影且保留真实事实', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const base = facadeFor(h.service, { agents: agentMap(agent) })
  const noPort = await base.execute({ operation: 'request_implementation_start', input: { taskId: 't1' }, agent })
  assert.equal(noPort.ok, false)
  assert.equal(noPort.code, 'hub/implementation-confirmation-unavailable')
  assert.equal(noPort.needsAdoption, false)

  const calls = []
  const portResult = {
    ok: false,
    code: 'implementation/start-rejected',
    message: '任意模块 message 不直接透出',
    accepted: false,
    started: null,
    outcome: 'attention_required',
    dispatched: null,
    delivery: { promptAccepted: null, factPersisted: false, uncertain: true },
    error: { code: 'worktree-create-failed', message: 'raw', cause: 'secret' },
    needsAdoption: true,
    bindingUnverified: false,
    needsVerification: true,
    uncertain: true,
    actionId: 'secret-action',
  }
  const facade = facadeFor(h.service, {
    agents: agentMap(agent),
    requestImplementationStart: (request) => {
      calls.push(request)
      return portResult
    },
  })
  const result = await facade.execute({
    operation: 'request_implementation_start',
    input: { taskId: 't1' },
    agent,
    callId: 'call-start',
    signal: new AbortController().signal,
  })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].facts, { taskId: 't1' })
  assert.equal('input' in calls[0], false)
  assert.equal(calls[0].callId, 'call-start')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'implementation/start-rejected')
  assert.equal(result.accepted, false, 'false 必须保留')
  assert.equal(result.started, null, 'null 必须保留')
  assert.equal(result.dispatched, null)
  assert.equal(result.needsAdoption, true)
  assert.equal(result.bindingUnverified, false)
  assert.equal(result.needsVerification, true)
  assert.equal(result.uncertain, true)
  assert.equal(result.delivery?.promptAccepted, null)
  assert.equal(result.delivery?.uncertain, true)
  assert.equal(JSON.stringify(result).includes('secret-action'), false)
  assert.equal(JSON.stringify(result).includes('cause'), false)
  assert.doesNotMatch(result.message, /任意模块 message/u, 'message 使用固定安全文案')
})

test('request_implementation_start：端口抛错按 unknown 处理，不声称无副作用', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, {
    agents: agentMap(agent),
    requestImplementationStart: () => {
      throw new Error('service side effect may have happened')
    },
  })
  const result = await facade.execute({ operation: 'request_implementation_start', input: { taskId: 't1' }, agent })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'implementation/start-outcome-unknown')
  assert.equal(result.accepted, null)
  assert.equal(result.started, null)
  assert.equal(result.needsVerification, true)
  assert.equal(result.uncertain, true)
  assert.match(result.message, /结果未知|人工核对/u)
  assert.doesNotMatch(result.message, /未产生/u)
})

test('request_implementation_start：ok:true 仅 accepted+started 均为 true；事实投影不外泄 actionId', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const startFacade = (portResult) => facadeFor(h.service, {
    agents: agentMap(agent),
    requestImplementationStart: () => portResult,
  })
  const invalidSuccess = await startFacade({
    ok: true,
    accepted: true,
    started: false,
    outcome: 'attention_required',
    dispatched: false,
    delivery: { promptAccepted: false, factPersisted: false, uncertain: false },
    actionId: 'secret',
  }).execute({ operation: 'request_implementation_start', input: { taskId: 't1' }, agent })
  assert.equal(invalidSuccess.ok, false, 'accepted 但未 started 不得包成功')
  assert.equal(invalidSuccess.accepted, true)
  assert.equal(invalidSuccess.started, false)

  const success = await startFacade({
    ok: true,
    accepted: true,
    started: true,
    outcome: 'implementation_started',
    dispatched: true,
    delivery: { promptAccepted: true, factPersisted: true, uncertain: false },
    actionId: 'secret',
  }).execute({ operation: 'request_implementation_start', input: { taskId: 't1' }, agent })
  assert.equal(success.ok, true)
  assert.equal(success.accepted, true)
  assert.equal(success.started, true)
  assert.equal(JSON.stringify(success).includes('secret'), false)
})

test('request_plan_approval：缺失端口 fail closed；卡片事实来自 service，模型文案不进批准', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId

  const noPort = await facade.execute({ operation: 'request_plan_approval', input: { taskId }, agent })
  assert.equal(noPort.code, 'hub/approval-unavailable')

  const noPlan = await facadeFor(h.service, {
    agents: agentMap(agent),
    requestPlanApproval: () => assert.fail('没有方案时不应调用确认端口'),
  }).execute({ operation: 'request_plan_approval', input: { taskId }, agent })
  assert.equal(noPlan.code, 'hub/approval-plan-unavailable')

  await h.store.mutate((state) => {
    state.tasks[taskId].plan = {
      version: 'plan-1',
      sequence: 1,
      reportId: 'report-x',
      summary: '服务端方案摘要',
      findings: [],
      evidence: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
  })

  const calls = []
  const withPort = facadeFor(h.service, {
    agents: agentMap(agent),
    requestPlanApproval: (request) => {
      calls.push(request)
      return { confirmed: false, card: 'rendered-by-ui' }
    },
  })

  const mismatch = await withPort.execute({
    operation: 'request_plan_approval',
    input: { taskId, planVersion: 'plan-old' },
    agent,
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.code, 'hub/approval-plan-mismatch')
  assert.equal(mismatch.planVersion, 'plan-1')
  assert.equal(calls.length, 0, '版本不一致不得打开确认卡片')

  const approved = await withPort.execute({
    operation: 'request_plan_approval',
    input: { taskId, planVersion: 'plan-1' },
    agent,
    callId: 'call-approve',
  })
  assert.equal(approved.ok, true)
  assert.equal(approved.planVersion, 'plan-1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].facts.source, 'service')
  assert.equal(calls[0].facts.displayOnly, true, 'facts 只是有界展示上下文，不是批准真相')
  assert.equal(calls[0].facts.planVersion, 'plan-1')
  assert.equal(calls[0].facts.plan.summary, '服务端方案摘要')
  assert.equal('input' in calls[0], false, '不把模型 input 原样转发给确认端口')
  assert.equal(calls[0].callId, 'call-approve')

  const broken = await facadeFor(h.service, {
    agents: agentMap(agent),
    requestPlanApproval: () => {
      throw new Error('ui down')
    },
  }).execute({ operation: 'request_plan_approval', input: { taskId }, agent })
  assert.equal(broken.code, 'hub/approval-failed')
})

test('读接口不泄漏内部 actionId，且输出有界、可 JSON 序列化', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId

  await h.store.mutate((state) => {
    state.tasks[taskId].plan = {
      version: 'plan-1',
      sequence: 1,
      reportId: 'report-x',
      summary: 's',
      findings: [],
      evidence: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    state.approvals['approval-x'] = {
      id: 'approval-x',
      taskId,
      planVersion: 'plan-1',
      workspaces: [h.workspace],
      scopeSummary: 'scope',
      grantedBy: { kind: 'user', actionId: 'SECRET-ACTION-ID', actor: 'alice' },
      source: { kind: 'user', actionId: 'SECRET-ACTION-ID', actor: 'alice' },
      grantedAt: '2026-01-01T00:00:00.000Z',
    }
    state.tasks[taskId].activeApprovalId = 'approval-x'
  })

  const got = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  assert.equal(got.ok, true)
  const gotText = JSON.stringify(got)
  assert.ok(!gotText.includes('SECRET-ACTION-ID'), '读接口不得泄漏内部 actionId')
  assert.equal(got.task.approval.grantedBy.actionId, undefined)
  assert.equal(got.task.approval.grantedBy.actor, 'alice')

  const recovery = await facade.execute({ operation: 'recovery', input: {}, agent })
  assert.equal(recovery.ok, true)
  assert.ok(JSON.stringify(recovery).length > 0)
  assert.ok(!JSON.stringify(recovery).includes('SECRET-ACTION-ID'))
  assert.deepEqual(recovery.hub.boundTaskIds, [taskId])
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(recovery)))

  // 有界：超长字符串/超长数组被截断，但结果仍是合法 JSON。
  const bounded = boundedJson({
    text: 'x'.repeat(5000),
    list: Array.from({ length: 120 }, (_, index) => index),
    deep: { a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } },
  })
  assert.equal(typeof bounded.text, 'string')
  assert.ok(bounded.text.length < 5000)
  assert.ok(bounded.text.endsWith('[truncated]'))
  assert.equal(bounded.list.length, 50)
  assert.doesNotThrow(() => JSON.stringify(bounded))
})

test('recovery 与 stop/verify_stop 成功路径：绑定任务可操作，结果仍是普通 JSON', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId

  const stopped = await facade.execute({
    operation: 'stop',
    input: { taskId, reason: '用户停止分析' },
    agent,
  })
  assert.equal(stopped.ok, true)
  assert.equal(['stopped', 'stopping', 'stop_failed'].includes(stopped.outcome), true)
  assert.equal(stopped.binding.bound, true)
  assert.doesNotThrow(() => JSON.stringify(stopped))

  const verified = await facade.execute({ operation: 'verify_stop', input: { taskId }, agent })
  assert.equal(verified.ok, true)
  assert.doesNotThrow(() => JSON.stringify(verified))

  const recovery = await facade.execute({ operation: 'recovery', input: {}, agent })
  assert.equal(recovery.ok, true)
  assert.ok(recovery.recovery && typeof recovery.recovery === 'object')
})

test('request_plan_approval 必须先绑定：未绑定/其他会话零 callback；回调 {ok:false} 保持失败语义', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const agentB = hubAgent('hub-B')
  const submitted = await facadeFor(h.service, { agents: agentMap(agentA, agentB) }).execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口' },
    agent: agentA,
  })
  const taskId = submitted.taskId
  await h.store.mutate((state) => {
    state.tasks[taskId].plan = {
      version: 'plan-1',
      sequence: 1,
      reportId: 'report-x',
      summary: 's',
      findings: [],
      evidence: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
  })

  let callbackCalls = 0
  const withPort = facadeFor(h.service, {
    agents: agentMap(agentA, agentB),
    requestPlanApproval: () => {
      callbackCalls += 1
      return { confirmed: true }
    },
  })

  await h.store.mutate((state) => {
    delete state.hubBindings[taskId]
  })
  const unbound = await withPort.execute({ operation: 'request_plan_approval', input: { taskId }, agent: agentA })
  assert.equal(unbound.ok, false)
  assert.equal(unbound.code, 'hub/task-unbound')
  assert.equal(callbackCalls, 0, '未绑定任务不得打开确认卡片')

  await h.store.mutate((state) => {
    state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'b' }
  })
  const other = await withPort.execute({ operation: 'request_plan_approval', input: { taskId }, agent: agentA })
  assert.equal(other.ok, false)
  assert.equal(other.code, 'hub/task-other-session')
  assert.equal(callbackCalls, 0, '其他会话的绑定任务不得打开确认卡片')

  // 恢复本会话绑定后：委托端返回 {ok:false} 必须保持外层失败语义，不得包成 ok:true。
  await h.store.mutate((state) => {
    state.hubBindings[taskId] = { sessionId: 'hub-A', boundAt: 'a' }
  })
  const rejecting = facadeFor(h.service, {
    agents: agentMap(agentA),
    requestPlanApproval: () => ({ ok: false, code: 'approval/user-rejected', message: '用户拒绝方案' }),
  })
  const rejected = await rejecting.execute({ operation: 'request_plan_approval', input: { taskId }, agent: agentA })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'approval/user-rejected')
  assert.equal(rejected.message, '用户拒绝方案')
  assert.equal(rejected.approval.ok, false)
})

test('adopt_hub 等待确认期间：并发接管/取消/会话失效都不写绑定（CAS + 重验）', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const agentB = hubAgent('hub-B')
  const submitted = await facadeFor(h.service, { agents: agentMap(agentA, agentB) }).execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口' },
    agent: agentA,
  })
  const taskId = submitted.taskId
  await h.store.mutate((state) => {
    delete state.hubBindings[taskId]
  })

  /** 进入“等待用户确认”时通知测试；返回可手动 resolve 的确认结果。 */
  function waitingFacade(agents, gate, signalTag = null) {
    let entered
    const enteredPromise = new Promise((resolve) => {
      entered = resolve
    })
    const facade = createHubFacade({
      resolveService: () => h.service,
      resolveAgent: (sessionId) => agents.get(sessionId) ?? null,
      requestAdoption: () => {
        entered()
        return gate.promise
      },
    })
    return { facade, enteredPromise, signalTag }
  }

  // 1) 等待期间另一会话接管 → CAS 失败，不覆盖对方绑定。
  const gate1 = deferred()
  const first = waitingFacade(agentMap(agentA, agentB), gate1)
  const pending1 = first.facade.execute({ operation: 'adopt_hub', input: { taskId }, agent: agentA })
  await first.enteredPromise
  await h.store.mutate((state) => {
    state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'taken-by-B' }
  })
  gate1.resolve({ confirmed: true })
  const raced = await pending1
  assert.equal(raced.ok, false)
  assert.equal(raced.code, 'hub/binding-changed')
  assert.equal((await h.store.read()).hubBindings[taskId].sessionId, 'hub-B', '不得覆盖并发接管方')

  // 2) 等待期间记录被同会话改写（boundAt 变化）→ 精确比较失败。
  await h.store.mutate((state) => {
    delete state.hubBindings[taskId]
  })
  const gate2 = deferred()
  const second = waitingFacade(agentMap(agentA, agentB), gate2)
  const pending2 = second.facade.execute({ operation: 'adopt_hub', input: { taskId }, agent: agentA })
  await second.enteredPromise
  await h.store.mutate((state) => {
    state.hubBindings[taskId] = { sessionId: 'hub-A', boundAt: 'changed-during-wait' }
  })
  gate2.resolve(true)
  const sameSession = await pending2
  assert.equal(sameSession.ok, false)
  assert.equal(sameSession.code, 'hub/binding-changed', '同一会话但记录被改写也宁可失败')

  // 3) 等待期间调用被取消 → hub/aborted，不写绑定。
  await h.store.mutate((state) => {
    delete state.hubBindings[taskId]
  })
  const gate3 = deferred()
  const controller = new AbortController()
  const third = waitingFacade(agentMap(agentA, agentB), gate3)
  const pending3 = third.facade.execute({
    operation: 'adopt_hub',
    input: { taskId },
    agent: agentA,
    signal: controller.signal,
  })
  await third.enteredPromise
  controller.abort()
  gate3.resolve(true)
  const aborted = await pending3
  assert.equal(aborted.code, 'hub/aborted')
  assert.equal((await h.store.read()).hubBindings?.[taskId], undefined, '取消后不得写绑定')

  // 4) 等待期间会话失效 → session-not-live，不写绑定。
  const gate4 = deferred()
  const agents = agentMap(agentA, agentB)
  const fourth = waitingFacade(agents, gate4)
  const pending4 = fourth.facade.execute({ operation: 'adopt_hub', input: { taskId }, agent: agentA })
  await fourth.enteredPromise
  agents.delete('hub-A')
  gate4.resolve(true)
  const dead = await pending4
  assert.equal(dead.code, 'hub/session-not-live')
  assert.equal((await h.store.read()).hubBindings?.[taskId], undefined, '会话失效后不得写绑定')
})

test('submit_analysis 绑定 CAS：异步 submit 期间被抢占时不覆盖绑定（新任务/既有任务/同会话记录变化）', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const agentB = hubAgent('hub-B')
  const agentC = hubAgent('hub-C')

  // Proxy 转发其余成员到真实 service（绑定 this 才能通过 CentralAgentService 的私有字段校验），
  // 只替换 submit 以模拟“异步 submit 期间发生的并发写”。
  function racingService(submitOverride) {
    return new Proxy(h.service, {
      get(target, prop) {
        if (prop === 'submit') return submitOverride
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }

  // 1) 新任务：submit 返回后、门面绑定前被另一会话抢占。
  const racingNew = racingService(async (input) => {
    const result = await h.service.submit(input)
    const id = result?.task?.id
    if (id) {
      await h.store.mutate((state) => {
        state.hubBindings ??= {}
        state.hubBindings[id] = { sessionId: 'hub-B', boundAt: 'raced-new' }
      })
    }
    return result
  })
  const newFacade = createHubFacade({
    resolveService: () => racingNew,
    resolveAgent: (sessionId) => (sessionId === 'hub-A' ? agentA : null),
  })
  const racedNew = await newFacade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口' },
    agent: agentA,
  })
  assert.equal(racedNew.ok, false)
  assert.equal(racedNew.code, 'hub/binding-changed')
  assert.equal(racedNew.dispatched, true)
  assert.equal((await h.store.read()).hubBindings[racedNew.taskId].sessionId, 'hub-B')
  assert.equal(h.gateway.calls.create.length, 1, '业务服务已派发，但门面不宣称成功')

  // 2) 既有任务（澄清任务已绑定 A）：异步 submit 期间被其他会话接管 → 不抢回。
  const facadeC = facadeFor(h.service, { agents: agentMap(agentA, agentC) })
  const clarified = await facadeC.execute({
    operation: 'submit_analysis',
    input: { description: '分析入口' },
    agent: agentA,
  })
  assert.equal(clarified.ok, true)
  assert.equal(clarified.outcome, 'clarification_required')
  const existingId = clarified.taskId

  const racingExisting = racingService(async (input) => {
    await h.store.mutate((state) => {
      state.hubBindings[input.taskId] = { sessionId: 'hub-C', boundAt: 'raced-existing' }
    })
    return h.service.submit(input)
  })
  const existingFacade = createHubFacade({
    resolveService: () => racingExisting,
    resolveAgent: (sessionId) => (sessionId === 'hub-A' ? agentA : sessionId === 'hub-C' ? agentC : null),
  })
  const reGrab = await existingFacade.execute({
    operation: 'submit_analysis',
    input: { taskId: existingId, workspace: h.workspace, description: '分析入口' },
    agent: agentA,
  })
  assert.equal(reGrab.ok, false)
  assert.equal(reGrab.code, 'hub/binding-changed', JSON.stringify(reGrab))
  assert.equal((await h.store.read()).hubBindings[existingId].sessionId, 'hub-C', '不得把绑定抢回 A')

  // 3) 既有任务：等待期间同会话记录被改写（boundAt 变化）→ 精确比较失败，不重写绑定。
  const clarified2 = await facadeC.execute({
    operation: 'submit_analysis',
    input: { description: '第二个分析入口' },
    agent: agentA,
  })
  const existingId2 = clarified2.taskId
  const racingSame = racingService(async (input) => {
    await h.store.mutate((state) => {
      state.hubBindings[input.taskId] = { sessionId: 'hub-A', boundAt: 'rewritten-same-session' }
    })
    return h.service.submit(input)
  })
  const sameFacade = createHubFacade({ resolveService: () => racingSame, resolveAgent: () => agentA })
  const rewritten = await sameFacade.execute({
    operation: 'submit_analysis',
    input: { taskId: existingId2, workspace: h.workspace, description: '第二个分析入口' },
    agent: agentA,
  })
  assert.equal(rewritten.ok, false)
  assert.equal(rewritten.code, 'hub/binding-changed')
  assert.equal((await h.store.read()).hubBindings[existingId2].boundAt, 'rewritten-same-session')
})

test('boundedJson 全局预算：对象 key 数/节点数/总字符都有上界，且始终是合法 JSON', async () => {
  // 1) 对象 key 数预算：宽对象只保留前 N 个 key。
  const wide = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`k${index}`, index]))
  const boundedWide = boundedJson(wide)
  assert.equal(Object.keys(boundedWide).length, BOUNDED_JSON_LIMITS.keys)

  // 2) 总字符预算：大量长字符串不能让输出无界。
  const chatty = Object.fromEntries(
    Array.from({ length: 100 }, (_, index) => [`s${index}`, 'x'.repeat(BOUNDED_JSON_LIMITS.string)]),
  )
  const chattyText = JSON.stringify(boundedJson(chatty))
  const budgetBound = BOUNDED_JSON_LIMITS.chars + BOUNDED_JSON_LIMITS.nodes * 4 + 4096
  assert.ok(chattyText.length <= budgetBound, `总字符预算：${chattyText.length} > ${budgetBound}`)
  assert.doesNotThrow(() => JSON.parse(chattyText))

  // 3) 节点预算：大数组树超出节点预算后出现截断标记，输出仍有界。
  const deepTree = {
    list: Array.from({ length: BOUNDED_JSON_LIMITS.array }, () =>
      Array.from({ length: BOUNDED_JSON_LIMITS.array }, (_, index) => ({
        index,
        text: 'y'.repeat(100),
      })),
    ),
  }
  const treeText = JSON.stringify(boundedJson(deepTree))
  assert.ok(treeText.length <= budgetBound, `节点预算：${treeText.length} > ${budgetBound}`)
  assert.ok(treeText.includes('[truncated]'), '超出预算应产生截断标记')
  assert.doesNotThrow(() => JSON.parse(treeText))

  // 4) 小对象不受预算影响；内部 actionId 依旧被剥离。
  assert.deepEqual(boundedJson({ a: 1, b: ['x', true, null] }), { a: 1, b: ['x', true, null] })
  assert.deepEqual(boundedJson({ id: 'x', actionId: 'secret' }), { id: 'x' })
})

test('读接口遇到超大字段：外层 ok/operation/hubBinding/needsAdoption 保留且总大小有界', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId
  await h.store.mutate((state) => {
    state.tasks[taskId].description = 'd'.repeat(200_000)
    state.tasks[taskId].attention = {
      code: 'needs-human',
      message: 'm'.repeat(200_000),
      big: Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`f${index}`, 'v'.repeat(200)])),
    }
  })

  const got = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  assert.equal(got.ok, true, '外层 ok 不因 payload 被裁剪而丢失')
  assert.equal(got.operation, 'get_task')
  assert.equal(got.hubBinding, 'bound')
  assert.equal(got.needsAdoption, false)
  const text = JSON.stringify(got)
  const budgetBound = BOUNDED_JSON_LIMITS.chars + BOUNDED_JSON_LIMITS.nodes * 4 + 4096
  assert.ok(text.length <= budgetBound, `输出总大小有界：${text.length} > ${budgetBound}`)
  assert.ok(
    got.task.description.length <= BOUNDED_JSON_LIMITS.string + '…[truncated]'.length,
    '单字段仍受字符串上限约束',
  )
  assert.doesNotThrow(() => JSON.parse(text))

  // 失败信封同样保留 code/message/operation。
  const failed = await facade.execute({ operation: 'get_task', input: {}, agent })
  assert.equal(failed.ok, false)
  assert.equal(failed.operation, 'get_task')
  assert.equal(failed.code, 'hub/task-required')
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(failed)))
})

test('get_task 完整结果不新增可枚举字段；原始视图证据经非枚举 symbol 携带', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId

  const got = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  assert.equal(got.ok, true)
  assert.equal(Object.prototype.hasOwnProperty.call(got, 'taskState'), false, '完整结果不得新增可枚举字段')
  assert.equal(Object.prototype.propertyIsEnumerable.call(got, HUB_TASK_EVIDENCE), false, '证据必须是非枚举 symbol')
  assert.equal(JSON.stringify(got).includes('taskState'), false, 'symbol 不得进入完整 JSON')

  const evidence = got[HUB_TASK_EVIDENCE]
  assert.ok(evidence && typeof evidence === 'object')
  assert.equal(evidence.id, taskId)
  assert.equal(evidence.status, got.task.status)
  assert.equal(evidence.approval, null, '未批准时显式保留 null')
  assert.equal(evidence.worktree, null)
  assert.equal(evidence.implementation, null)
  assert.equal(evidence.attempts.total, got.task.attempts.length)
})

test('get_task 证据来自 boundedJson 之前的原始视图：128k 预算耗尽仍保留 approval', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId

  await h.store.mutate((state) => {
    // plan 在视图 key 顺序中先于 approval；>128k 会耗尽 boundedJson 字符预算。
    state.tasks[taskId].plan = {
      version: 'plan-1',
      sequence: 1,
      reportId: 'report-x',
      summary: 's'.repeat(4000),
      findings: Array.from({ length: 50 }, () => ({ issue: 'f'.repeat(3900), evidence: [] })),
      evidence: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    state.approvals['approval-x'] = {
      id: 'approval-x',
      taskId,
      planVersion: 'plan-1',
      workspaces: [h.workspace],
      scopeSummary: 'scope',
      grantedBy: { kind: 'user', actionId: 'SECRET-ACTION-ID', actor: 'alice' },
      source: { kind: 'user', actionId: 'SECRET-ACTION-ID', actor: 'alice' },
      grantedAt: '2026-01-01T00:00:00.000Z',
    }
    state.tasks[taskId].activeApprovalId = 'approval-x'
  })

  const got = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  assert.equal(got.ok, true)
  assert.equal(got.task.approval, undefined, '已裁剪视图不再包含 approval（证明不能只从 task 反推证据）')

  const evidence = got[HUB_TASK_EVIDENCE]
  assert.ok(evidence && typeof evidence === 'object')
  assert.equal(evidence.planVersion, 'plan-1')
  assert.equal(evidence.approval.id, 'approval-x')
  assert.equal(evidence.approval.planVersion, 'plan-1')
  assert.ok(!JSON.stringify(evidence).includes('SECRET-ACTION-ID'), '证据不得复制 actionId')
})

test('get_task 超长批准身份不伪装：approval 省略且 unavailable 标明 approval.id', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId
  const longApprovalId = `approval-${'x'.repeat(200)}`

  await h.store.mutate((state) => {
    state.approvals[longApprovalId] = {
      id: longApprovalId,
      taskId,
      planVersion: 'plan-1',
      workspaces: [h.workspace],
      grantedAt: '2026-01-01T00:00:00.000Z',
    }
    state.tasks[taskId].activeApprovalId = longApprovalId
  })

  const got = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  const evidence = got[HUB_TASK_EVIDENCE]
  assert.ok(evidence)
  assert.equal(Object.prototype.hasOwnProperty.call(evidence, 'approval'), false, '超长批准身份不得被截成看似有效')
  assert.ok(evidence.unavailable.includes('approval.id'))
  assert.equal(Object.prototype.hasOwnProperty.call(evidence, 'activeApprovalId'), false)
  assert.ok(evidence.unavailable.includes('activeApprovalId'))
  assert.ok(!JSON.stringify(evidence).includes(longApprovalId.slice(0, 40)))
})

test('get_task 证据保留真实视图 nullable：运行中 attempt 的 endedAt:null / implementation/stop 的 null 字段', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId

  await h.store.mutate((state) => {
    const attemptId = state.tasks[taskId].attemptIds[0]
    const attempt = state.attempts[attemptId]
    attempt.status = 'dispatching'
    attempt.sessionId = null
    attempt.endedAt = null
    state.tasks[taskId].implementation = {
      attemptId: 'attempt-missing',
      sessionId: null,
      requestedSessionId: null,
      sandboxMode: null,
      sandboxEnforced: null,
      approvalId: null,
      planVersion: null,
      handoffReason: null,
      startedAt: null,
    }
    state.tasks[taskId].stop = { stopEpoch: null, status: null, fence: false }
  })

  const got = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  const evidence = got[HUB_TASK_EVIDENCE]
  assert.ok(evidence)
  assert.equal(evidence.attempts.items[0].endedAt, null, '运行中 attempt 的 endedAt:null 必须保留')
  assert.equal(evidence.implementation.status, null)
  assert.equal(evidence.implementation.sandboxMode, null)
  assert.equal(evidence.implementation.startedAt, null)
  assert.equal(evidence.stop.status, null)
  assert.equal(evidence.stop.stopEpoch, null)
  const unavailable = evidence.unavailable ?? []
  for (const path of ['attempts[].endedAt', 'implementation.status', 'implementation.sandboxMode', 'implementation.startedAt', 'stop.status', 'stop.stopEpoch']) {
    assert.ok(!unavailable.includes(path), `真实 nullable null 不应标 unavailable：${path}`)
  }
})

test('真实 facade get_task → renderResult 超12k 接缝：封套保留 taskState，完整结果不变', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口文件' },
    agent,
  })
  const taskId = submitted.taskId

  const small = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  assert.equal(renderResult('get_task', small), JSON.stringify(small), '≤12k 完整结果必须字节不变')

  await h.store.mutate((state) => {
    state.tasks[taskId].description = 'd'.repeat(200_000)
    state.tasks[taskId].attention = {
      code: 'needs-human',
      message: 'm'.repeat(200_000),
      big: Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`f${index}`, 'v'.repeat(200)])),
    }
  })
  const got = await facade.execute({ operation: 'get_task', input: { taskId }, agent })
  const text = renderResult('get_task', got)
  assert.ok(text.length <= MAX_RESULT_CHARS, `封套不得超过上限：${text.length}`)
  const body = JSON.parse(text)
  assert.equal(body.code, 'hub/output-truncated')
  assert.equal(body.originalOk, true)
  assert.equal(body.taskId, taskId)
  assert.equal(body.taskState.id, taskId)
  assert.equal(body.taskState.schema, TASK_EVIDENCE_SCHEMA)
  assert.equal(body.taskState.status, got.task.status)
})

// ---------------------------------------------------------------- 真实 Cordis：centralAgent 提供与作用域可见性
// 解析约定与 tests/plugin-lifecycle.test.mjs 一致：DSH_CORDIS_ENTRY（file URL）→ 裸
// @deepseek-ai/cordis；都没有时 skip，设置 DSH_REQUIRE_CORDIS_CONTRACT=1 改为加载期失败。
// 本用例只做只读装配（真实 Context + 真实 apply），不启停任何服务、不写文件。
const CORDIS_SPECIFIER = process.env.DSH_CORDIS_ENTRY?.trim() || '@deepseek-ai/cordis'
let realCordis = null
let realCordisLoadError = null
try {
  realCordis = await import(CORDIS_SPECIFIER)
} catch (error) {
  realCordisLoadError = error
}
if (!realCordis && process.env.DSH_REQUIRE_CORDIS_CONTRACT === '1') {
  throw new Error(
    `DSH_REQUIRE_CORDIS_CONTRACT=1 但无法加载真实 Cordis（${CORDIS_SPECIFIER}）：`
      + `${realCordisLoadError?.message ?? 'unknown'}`,
  )
}
const realCordisSkipReason = realCordis
  ? false
  : `未安装 ${CORDIS_SPECIFIER}（${realCordisLoadError?.code ?? 'load-failed'}）：请 pnpm install，`
    + '或设置 DSH_CORDIS_ENTRY=file:///…/vendor/cordis/lib/index.js；'
    + '设置 DSH_REQUIRE_CORDIS_CONTRACT=1 可把此跳过改为失败。'
const realCordisTest = realCordis
  ? (name, fn) => test(name, fn)
  : (name, fn) => test(name, { skip: realCordisSkipReason }, fn)

realCordisTest('真实 Cordis：index 提供的 centralAgent 可从 preset 式子作用域读取（只读装配）', async () => {
  const cordis = realCordis
  const plugin = await import('../src/index.js')
  const root = new cordis.Context()
  const entry = root.extend({}) // loader 给插件入口的 scope
  plugin.apply(entry, {})
  const facade = entry.get('centralAgent')
  assert.equal(typeof facade?.execute, 'function', 'index 必须同步 provide centralAgent facade')
  assert.equal(root.get('centralAgent'), facade, 'root 与入口 scope 读取同一 facade')
  assert.ok(Array.isArray(facade.operations) && facade.operations.length > 0)

  // 与 agent-preset-registry index.ts:124 `scope.ctx.extend({...})` 同构的 preset 声明 scope。
  const realm = root.extend({})
  let fromRealm
  let fromRow
  await realm.inject([], (scope) => {
    fromRealm = scope.get('centralAgent')
    scope.inject([], (row) => {
      fromRow = row.get('centralAgent')
    })
  })
  assert.equal(fromRealm, facade, 'preset 声明 scope 必须能读到 Host 提供的 facade')
  assert.equal(fromRow, facade, 'preset 内工具行 scope 必须能读到同一 facade')

  // 未提供时 fail-closed：真实 Cordis 下 get 返回 undefined（不抛错）。
  assert.equal(new cordis.Context().get('centralAgent'), undefined)

  // 提供的对象可直接 execute：未注入 agent/服务时返回结构化失败，而不是抛错。
  const result = await facade.execute({ operation: 'list_tasks', input: {} })
  assert.equal(result?.ok, false)
  assert.equal(result?.code, 'hub/agent-required')
})

test('入口 guard 拒绝（requireBound 后被接管）：ok:false + dispatched:false + needsAdoption，零 gateway 副作用', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const realFacade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await realFacade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口' },
    agent,
  })
  const taskId = submitted.taskId
  const binding = (await h.store.read()).hubBindings[taskId]

  // 模拟门面 requireBound 之后、service 首写之前被接管：service 的原子 guard 必须拒绝。
  const serviceCalls = []
  const racing = new Proxy(h.service, {
    get(target, prop) {
      if (prop === 'addFollowup' || prop === 'stopTask' || prop === 'verifyStop') {
        return async (...args) => {
          serviceCalls.push({ method: prop, expected: args[2]?.expectedHubBinding })
          await h.store.mutate((state) => {
            state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'taken-over' }
          })
          return Reflect.get(target, prop, target).call(target, ...args)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const facade = createHubFacade({
    resolveService: () => racing,
    resolveAgent: (sessionId) => (sessionId === 'hub-A' ? agent : null),
  })

  const prompts = h.gateway.calls.prompt.length
  const follow = await facade.execute({ operation: 'followup', input: { taskId, content: '补充' }, agent, callId: 'guard-1' })
  assert.equal(follow.ok, false)
  assert.equal(follow.code, 'hub/binding-changed')
  assert.equal(follow.dispatched, false, '入口 guard 拒绝 = 零副作用')
  assert.equal(follow.accepted, false, '入口 guard 拒绝 = 命令未被接纳')
  assert.equal(follow.needsAdoption, true)
  assert.equal(h.gateway.calls.prompt.length, prompts, '入口拒绝不得投递')
  assert.deepEqual(serviceCalls[0].expected, binding, 'service 必须收到冻结快照')

  // 恢复原绑定，验证 stop 的入口拒绝同样零取消副作用。
  await h.store.mutate((state) => {
    state.hubBindings[taskId] = binding
  })
  const cancels = h.gateway.calls.cancel.length
  const stop = await facade.execute({ operation: 'stop', input: { taskId, reason: '用户停止' }, agent })
  assert.equal(stop.code, 'hub/binding-changed')
  assert.equal(stop.dispatched, false)
  assert.equal(h.gateway.calls.cancel.length, cancels, '入口拒绝不得取消')
})

test('事后发现 binding changed：ok:false + dispatched:true，保留真实结果，不暗示零副作用', async (t) => {
  const gateway = createFakeGateway()
  const h = createHarness(t, { gateway })
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口' },
    agent,
  })
  const taskId = submitted.taskId

  // 1) followup：宿主投递期间接管 → 命令已接纳，门面降级但不回滚。
  const realPrompt = gateway.prompt.bind(gateway)
  gateway.prompt = async (request) => {
    await h.store.mutate((state) => {
      state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'race-followup' }
    })
    return realPrompt(request)
  }
  const follow = await facade.execute({ operation: 'followup', input: { taskId, content: '补充' }, agent, callId: 'race-followup' })
  assert.equal(follow.ok, false)
  assert.equal(follow.code, 'hub/binding-changed')
  assert.equal(follow.accepted, true, '命令已接纳')
  assert.equal(follow.dispatched, true, '确已接纳 → dispatched:true')
  assert.equal(follow.outcome, 'admitted', '保留真实结果')
  assert.equal(follow.result.outcome, 'admitted')
  assert.equal(follow.followupMessage.id, 'hub-race-followup', '业务消息放 followupMessage 字段')
  assert.equal(typeof follow.message, 'string', '顶层 message 保持可读中文解释')
  assert.ok(!follow.message.includes('[object'))
  assert.equal(follow.needsAdoption, true)
  assert.equal((await h.store.read()).messages['hub-race-followup'].status, 'admitted', '延续事实落盘')

  // 2) stop：取消期间接管 → 停止命令已接纳，结果落盘但门面降级。
  await h.store.mutate((state) => {
    state.hubBindings[taskId] = { sessionId: 'hub-A', boundAt: 'reset-a' }
  })
  const realCancel = gateway.cancelSession.bind(gateway)
  gateway.cancelSession = async (request) => {
    await h.store.mutate((state) => {
      state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'race-stop' }
    })
    return realCancel(request)
  }
  const stop = await facade.execute({ operation: 'stop', input: { taskId, reason: '用户停止' }, agent })
  assert.equal(stop.ok, false)
  assert.equal(stop.code, 'hub/binding-changed')
  assert.equal(stop.accepted, true)
  assert.equal(stop.dispatched, true)
  assert.equal(typeof stop.message, 'string')
  assert.ok(!stop.message.includes('已发起取消'), '不得声称必已取消')
  assert.ok(['stopped', 'stopping', 'stop_failed'].includes(stop.outcome))
  assert.ok(stop.stop && typeof stop.stop === 'object', '保留真实 stop 结果')
  assert.equal((await h.store.read()).tasks[taskId].status, stop.outcome, '停止结果延续事实必须落盘')
})

test('verify_stop 事后接管：ok:false + dispatched:true，核实结果照常落盘', async (t) => {
  const gateway = createFakeGateway()
  gateway.behavior.cancelLeavesRunning = true
  const h = createHarness(t, { gateway })
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口' },
    agent,
  })
  const taskId = submitted.taskId
  const stop = await facade.execute({ operation: 'stop', input: { taskId, reason: '用户停止' }, agent })
  assert.equal(stop.ok, true, '首次停止未发生接管，正常成功')
  assert.equal(stop.outcome, 'stopping')

  // verify 的取消/核实期间接管。
  const realCancel = gateway.cancelSession.bind(gateway)
  gateway.cancelSession = async (request) => {
    await h.store.mutate((state) => {
      state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'race-verify' }
    })
    return realCancel(request)
  }
  const verified = await facade.execute({ operation: 'verify_stop', input: { taskId }, agent })
  assert.equal(verified.ok, false)
  assert.equal(verified.code, 'hub/binding-changed')
  assert.equal(verified.accepted, true)
  assert.equal(verified.dispatched, true)
  assert.equal(typeof verified.message, 'string')
  assert.ok(!verified.message.includes('已发起取消'))
  assert.ok(['stopped', 'stopping', 'stop_failed'].includes(verified.outcome))
  assert.ok(verified.stop && typeof verified.stop === 'object', '保留真实核实结果')
})

test('followup 事后接管 + 投递失败：accepted:true + dispatched:true，outcome 保留 delivery_failed', async (t) => {
  const gateway = createFakeGateway()
  const h = createHarness(t, { gateway })
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口' },
    agent,
  })
  const taskId = submitted.taskId
  // 宿主拒绝投递：消息已落盘、prompt 已调用但失败；同时发生接管。
  gateway.prompt = async () => {
    await h.store.mutate((state) => {
      state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'race-fail' }
    })
    throw new Error('host rejected prompt')
  }
  const failed = await facade.execute({
    operation: 'followup',
    input: { taskId, content: '补充：投递失败也要如实。' },
    agent,
    callId: 'race-fail',
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'hub/binding-changed')
  assert.equal(failed.accepted, true, '命令已接纳（消息已落盘）')
  assert.equal(failed.dispatched, true, '不得被读成零副作用')
  assert.equal(failed.outcome, 'delivery_failed', '保留真实投递失败结果')
  assert.equal(typeof failed.message, 'string', '顶层 message 是可读中文解释')
  assert.ok(!failed.message.includes('[object'))
  assert.equal(failed.followupMessage.id, 'hub-race-fail', '业务消息对象放 followupMessage')
  assert.equal(failed.result.outcome, 'delivery_failed')
  const state = await h.store.read()
  assert.equal(state.messages['hub-race-fail'].status, 'failed', '失败延续事实必须落盘')
})

test('already-stopped 早返后接管：stop/verify 不声称必已取消，以真实 outcome 为准', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const submitted = await facade.execute({
    operation: 'submit_analysis',
    input: { workspace: h.workspace, description: '分析入口' },
    agent,
  })
  const taskId = submitted.taskId
  const stopped = await facade.execute({ operation: 'stop', input: { taskId, reason: '用户停止' }, agent })
  assert.equal(stopped.ok, true)
  assert.equal(stopped.outcome, 'stopped')
  const cancelsBefore = h.gateway.calls.cancel.length

  // already-stopped 早返不会再调用 cancel；service 返回后再模拟接管，门面按事后比较降级。
  const racing = new Proxy(h.service, {
    get(target, prop) {
      if (prop === 'verifyStop') {
        return async (...args) => {
          const result = await Reflect.get(target, prop, target).call(target, ...args)
          await h.store.mutate((state) => {
            state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'after-stopped' }
          })
          return result
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const racingFacade = createHubFacade({
    resolveService: () => racing,
    resolveAgent: (sessionId) => (sessionId === 'hub-A' ? agent : null),
  })
  const verified = await racingFacade.execute({ operation: 'verify_stop', input: { taskId }, agent })
  assert.equal(verified.ok, false)
  assert.equal(verified.code, 'hub/binding-changed')
  assert.equal(verified.accepted, true)
  assert.equal(verified.dispatched, true)
  assert.equal(verified.outcome, 'stopped', 'already-stopped 幂等：以真实 outcome 为准')
  assert.equal(h.gateway.calls.cancel.length, cancelsBefore, 'already-stopped 早返不应再 cancel')
  assert.ok(!verified.message.includes('已发起取消'), '不得声称必已取消')
  assert.ok(verified.message.includes('outcome'), '提示真实结果以 outcome 为准')
  assert.ok(verified.message.includes('受理'), '早返只会受理命令，不代表重新核实')
  assert.ok(!verified.message.includes('已核实'), '不得声称已重新核实')
})

test('submit 既有任务入口 guard：requireBound 后改 owner → accepted:false/dispatched:false，零 attempt/零 gateway', async (t) => {
  const h = createHarness(t)
  const agent = hubAgent('hub-A')
  const clarified = await h.service.submit({ description: '先记录待澄清需求' })
  const taskId = clarified.task.id
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[taskId] = { sessionId: 'hub-A', boundAt: 'b1' }
  })

  // 模拟门面 requireBound 之后、service 首写之前被接管：service guard 必须拒绝。
  const seen = []
  const racing = new Proxy(h.service, {
    get(target, prop) {
      if (prop === 'submit') {
        return async (...args) => {
          seen.push({ options: args[1] })
          await h.store.mutate((state) => {
            state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'taken-over' }
          })
          return Reflect.get(target, prop, target).call(target, ...args)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const facade = createHubFacade({
    resolveService: () => racing,
    resolveAgent: (sessionId) => (sessionId === 'hub-A' ? agent : null),
  })
  const createsBefore = h.gateway.calls.create.length
  const attemptsBefore = JSON.stringify((await h.store.read()).attempts ?? {})
  const result = await facade.execute({
    operation: 'submit_analysis',
    input: { taskId, description: '澄清后派发', workspace: h.workspace },
    agent,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/binding-changed')
  assert.equal(result.accepted, false, '入口 guard 拒绝 = 命令未被接纳')
  assert.equal(result.dispatched, false, '入口 guard 拒绝 = 零副作用')
  assert.equal(result.needsAdoption, true)
  assert.equal(h.gateway.calls.create.length, createsBefore, '零 gateway 副作用')
  assert.equal(JSON.stringify((await h.store.read()).attempts ?? {}), attemptsBefore, '零 attempt')
  assert.deepEqual(seen[0].options, { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b1' } }, 'service 收到冻结快照')
})

test('submit 既有任务事后接管：accepted:true + dispatched:true，保留并落盘实际结果', async (t) => {
  const gateway = createFakeGateway()
  const h = createHarness(t, { gateway })
  const agent = hubAgent('hub-A')
  const clarified = await h.service.submit({ description: '先记录待澄清需求' })
  const taskId = clarified.task.id
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[taskId] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  // guard 通过后、会话创建期间被接管：已接纳命令不撤销，事实照常落盘。
  const realCreate = gateway.createSession.bind(gateway)
  gateway.createSession = async (request) => {
    await h.store.mutate((state) => {
      state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'race-submit' }
    })
    return realCreate(request)
  }
  const facade = facadeFor(h.service, { agents: agentMap(agent) })
  const result = await facade.execute({
    operation: 'submit_analysis',
    input: { taskId, description: '澄清后派发', workspace: h.workspace },
    agent,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/binding-changed')
  assert.equal(result.accepted, true)
  assert.equal(result.dispatched, true, '派发已发生，不得暗示零副作用')
  assert.equal(result.outcome, 'dispatched', '保留实际结果')
  assert.equal(result.task.id, taskId)
  assert.equal(typeof result.message, 'string')
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].status, 'analysis_running', '派发延续事实必须落盘')
  assert.equal(state.hubBindings[taskId].sessionId, 'hub-B', '不覆盖接管方绑定')
})

// ---------------------------------------------------------------- adopt_hub 生产接线（确认上下文/lifetime/同步 guard）

test('adopt_hub 传给确认端可信上下文：service 身份、冻结绑定、精确原/目标会话', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const agentB = hubAgent('hub-B')
  const agents = agentMap(agentA, agentB)
  const task = (await h.service.submit({ workspace: h.workspace, description: '分析入口' })).task
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[task.id] = { sessionId: 'hub-B', boundAt: 'b1' }
  })
  let captured = null
  const lifetime = new AbortController()
  const facade = createHubFacade({
    resolveService: () => h.service,
    resolveAgent: (id) => agents.get(id) ?? null,
    requestAdoption: (context) => {
      captured = context
      return { confirmed: true }
    },
    lifetimeSignal: lifetime.signal,
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId: task.id }, agent: agentA, callId: 'adopt-1' })
  assert.equal(result.ok, true)
  assert.equal(result.adopted, true)
  assert.equal(result.replaced, true)
  assert.equal(captured.service, h.service, '确认端收到 service 身份实例')
  assert.deepEqual(captured.frozenBinding, { sessionId: 'hub-B', boundAt: 'b1' }, '确认端收到冻结的原绑定')
  assert.equal(captured.from, 'other-session')
  assert.equal(captured.fromSessionId, 'hub-B')
  assert.equal(captured.toSessionId, 'hub-A')
  assert.equal(captured.taskSummary.id, task.id)
  assert.equal(captured.operation, 'adopt_hub')
  assert.ok(captured.signal, '确认端收到已合并生命周期的 signal')
  const stored = (await h.store.read()).hubBindings[task.id]
  assert.deepEqual(result.binding, { bound: true, taskId: task.id, sessionId: 'hub-A', boundAt: stored.boundAt }, '返回实际写入的 binding（不另造 boundAt）')
})

test('adopt_hub：生命周期 abort 合并进确认与 CAS signal（callback 返回后仍受保护）', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const task = (await h.service.submit({ workspace: h.workspace, description: '分析入口' })).task
  const lifetime = new AbortController()
  const facade = createHubFacade({
    resolveService: () => h.service,
    resolveAgent: () => agentA,
    requestAdoption: async () => {
      lifetime.abort() // 确认等待后插件卸载
      return { confirmed: true }
    },
    lifetimeSignal: lifetime.signal,
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId: task.id }, agent: agentA })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/aborted')
  assert.equal((await h.store.read()).hubBindings?.[task.id], undefined, 'abort 后不写绑定')
})

test('adopt_hub：CAS mutate 内同步 isCurrentService guard 拒绝旧 service 写入', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const task = (await h.service.submit({ workspace: h.workspace, description: '分析入口' })).task
  const facade = createHubFacade({
    resolveService: () => h.service,
    resolveAgent: () => agentA,
    requestAdoption: () => ({ confirmed: true }),
    isCurrentService: () => false, // 模拟 mutation 执行时 activeService 已替换
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId: task.id }, agent: agentA })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/service-reloaded')
  assert.equal((await h.store.read()).hubBindings?.[task.id], undefined, '同步 guard 拒绝时零落盘')
})

test('adopt_hub：CAS 排队期间 abort 由 mutator 内同步 guard 拒绝（零落盘）', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const task = (await h.service.submit({ workspace: h.workspace, description: '分析入口' })).task
  const lifetime = new AbortController()
  let enteredResolve
  const entered = new Promise((resolve) => { enteredResolve = resolve })
  let releaseGate
  const gate = new Promise((resolve) => { releaseGate = resolve })
  const realStore = h.service.store
  const wrappedStore = new Proxy(realStore, {
    get(target, prop) {
      if (prop === 'mutate') {
        return async (mutator) => {
          enteredResolve()
          await gate // 模拟 mutate 排队
          return target.mutate(mutator)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const service = new Proxy(h.service, {
    get(target, prop) {
      if (prop === 'store') return wrappedStore
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const facade = createHubFacade({
    resolveService: () => service,
    resolveAgent: () => agentA,
    requestAdoption: () => ({ confirmed: true }),
    lifetimeSignal: lifetime.signal,
  })
  const pending = facade.execute({ operation: 'adopt_hub', input: { taskId: task.id }, agent: agentA })
  await entered // CAS mutate 已排队
  lifetime.abort() // 排队期间插件卸载/reload
  releaseGate()
  const result = await pending
  assert.equal(result.ok, false)
  assert.ok(['hub/aborted', 'hub/service-reloaded'].includes(result.code))
  assert.equal((await h.store.read()).hubBindings?.[task.id], undefined, '排队期间 abort 后不得落盘')
})

test('adopt_hub：写后身份变化返回 binding-unverified（事实保留、不回滚）', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const task = (await h.service.submit({ workspace: h.workspace, description: '分析入口' })).task
  let checks = 0
  const facade = createHubFacade({
    resolveService: () => h.service,
    resolveAgent: () => agentA,
    requestAdoption: () => ({ confirmed: true }),
    // beforeCommit guard 第一次为 true（允许写）；写后复验第二次为 false（身份已变）。
    isCurrentService: () => {
      checks += 1
      return checks === 1
    },
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId: task.id }, agent: agentA })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/service-reloaded')
  assert.equal(result.needsAdoption, true)
  assert.equal(result.accepted, true, '写入已发生：命令确已接纳')
  assert.equal(result.bindingCommitted, true, '写入已发生：绑定已提交')
  assert.equal(result.binding.bound, null, '已写不能宣称未绑定')
  assert.deepEqual(result.settledBinding, { sessionId: 'hub-A', boundAt: result.settledBinding.boundAt })
  const state = await h.store.read()
  assert.equal(state.hubBindings?.[task.id]?.sessionId, 'hub-A', '写后事实保留，不自动回滚')
})

test('adopt_hub：写后 live 复验期间 reload → 最终同步检查拒绝，binding unknown', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const task = (await h.service.submit({ workspace: h.workspace, description: '分析入口' })).task
  let reloaded = false
  let agentResolves = 0
  const facade = createHubFacade({
    resolveService: () => h.service,
    resolveAgent: () => {
      agentResolves += 1
      // 第 2 次 resolveAgent 是写后复验：此刻插件 reload（activeService 被替换）。
      if (agentResolves >= 3) reloaded = true
      return agentA
    },
    requestAdoption: () => ({ confirmed: true }),
    isCurrentService: () => !reloaded,
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId: task.id }, agent: agentA })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/service-reloaded')
  assert.equal(result.accepted, true)
  assert.equal(result.bindingCommitted, true)
  assert.equal(result.binding.bound, null, '已提交但身份不确定：binding 必须为 unknown')
  assert.equal((await h.store.read()).hubBindings?.[task.id]?.sessionId, 'hub-A', '写入事实保留')
})

test('adopt_hub：写后 getTask 期间 abort → hub/aborted，binding unknown 且写入事实保留', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const task = (await h.service.submit({ workspace: h.workspace, description: '分析入口' })).task
  const lifetime = new AbortController()
  let getTaskCalls = 0
  const service = new Proxy(h.service, {
    get(target, prop) {
      if (prop === 'getTask') {
        return async (...args) => {
          getTaskCalls += 1
          if (getTaskCalls >= 2) lifetime.abort() // 写后读视图期间插件卸载
          return Reflect.get(target, prop, target).call(target, ...args)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const facade = createHubFacade({
    resolveService: () => service,
    resolveAgent: () => agentA,
    requestAdoption: () => ({ confirmed: true }),
    lifetimeSignal: lifetime.signal,
    isCurrentService: () => true,
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId: task.id }, agent: agentA })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/aborted')
  assert.equal(result.accepted, true)
  assert.equal(result.bindingCommitted, true)
  assert.equal(result.binding.bound, null)
  assert.equal((await h.store.read()).hubBindings?.[task.id]?.sessionId, 'hub-A', '写入事实保留')
})

test('adopt_hub：写后 CAS 被另一会话接管 → binding-changed + needsAdoption，保留真实事实', async (t) => {
  const h = createHarness(t)
  const agentA = hubAgent('hub-A')
  const task = (await h.service.submit({ workspace: h.workspace, description: '分析入口' })).task
  let getTaskCalls = 0
  const service = new Proxy(h.service, {
    get(target, prop) {
      if (prop === 'getTask') {
        return async (...args) => {
          getTaskCalls += 1
          if (getTaskCalls >= 2) {
            // 写后复验读取视图期间，另一会话完成接管。
            await h.store.mutate((state) => {
              state.hubBindings ??= {}
              state.hubBindings[task.id] = { sessionId: 'hub-C', boundAt: 'race-after-write' }
            })
          }
          return Reflect.get(target, prop, target).call(target, ...args)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const facade = createHubFacade({
    resolveService: () => service,
    resolveAgent: () => agentA,
    requestAdoption: () => ({ confirmed: true }),
    isCurrentService: () => true,
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId: task.id }, agent: agentA })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/binding-changed')
  assert.equal(result.needsAdoption, true)
  assert.equal(result.accepted, true)
  assert.equal(result.bindingCommitted, true)
  assert.equal(result.binding.bound, false, '已被他人接管：不是当前会话绑定')
  assert.equal(result.task.id, task.id, '保留真实任务事实')
  assert.equal((await h.store.read()).hubBindings[task.id].sessionId, 'hub-C', '不覆盖并发接管方')
})