/**
 * 整链集成（task-8）：真实 `CentralAgentService` / `TaskStore` + `createHubConfirmation`
 * + `createUserActionCapabilities`，**不 mock `approvePlan`**。
 *
 * 覆盖用户确认到批准落盘的完整链路，以及消费与写入之间的竞态：
 * - 正常批准通过（含 `source.hubSessionId` 审计与 ask 严格匹配断言）；
 * - consume 后、mutate 前 owner 被接管 → 拒绝且零写入；
 * - consume 后、mutate 前方案推进（recordPlan）→ 拒绝且零写入；
 * - consume 后、mutate 前停止栅栏生效 → 拒绝且零写入；
 * - 动作已被并发消费者消费 → 业务拒绝重试（approval-action-consumed）且零写入；
 * - 用户拒绝 / 自定义回答 → 不产生授权、零写入、不触达能力消费。
 *
 * 竞态通过**包装真实 resolver.consume**（消费成功后执行钩子）注入，不替换业务实现；
 * 用户回答由严格匹配的假 `ask` 提供（question id / plan-review intent / 单一 approve label）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { recordPlan } from '../src/approval.js'
import { createHubAdoptionConfirmation, createHubConfirmation } from '../src/hub-confirmation.js'
import { createUserActionCapabilities } from '../src/user-action-capability.js'
import { createHarness, driveToReviewed } from './helpers.mjs'
import { createHubFacade } from '../src/hub-facade.js'

const OWNER_SESSION = 'hub-A'
const BOUND_AT = '2026-01-01T00:00:00.000Z'

/** 包装真实 capability resolver：只在“真实消费成功之后”注入竞态，业务仍走真实 resolver.consume。 */
function wrapResolver(base, { afterConsume = null, reportConsumed = false } = {}) {
  const calls = []
  return {
    calls,
    resolver: {
      resolve: base.resolve.bind(base),
      async consume(request) {
        calls.push(structuredClone(request))
        if (reportConsumed) {
          // 模拟“并发消费者先赢”：先真实消费该动作，再向业务返回 already-consumed。
          const first = await base.consume(request)
          if (!first.ok) return first
          return { ok: false, reason: 'already-consumed' }
        }
        const result = await base.consume(request)
        if (result.ok && typeof afterConsume === 'function') await afterConsume(result)
        return result
      },
    },
  }
}

/**
 * 组装整链：真实 harness（真实 store/service）+ 真实 capability + 真实 confirmation。
 * @param {{ askModes?: string[], race?: Function | null, reportConsumed?: boolean, ownerSessionId?: string }} [options]
 */
async function createChain(
  t,
  { askModes = ['approve'], race = null, reportConsumed = false, ownerSessionId = OWNER_SESSION, dropOwnerFromGrant = false } = {},
) {
  const capabilities = createUserActionCapabilities()
  const wrapped = wrapResolver(capabilities.resolver, {
    reportConsumed,
    afterConsume: race ? async (result) => race(result, chain) : null,
  })
  const h = createHarness(t, { userActionResolver: wrapped.resolver })
  const reviewed = await driveToReviewed(h)
  const taskId = reviewed.id
  const state = await h.store.read()
  const planSummary = state.tasks[taskId].plan.summary
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[taskId] = { sessionId: ownerSessionId, boundAt: BOUND_AT }
  })
  const agent = { session: { id: ownerSessionId, header: { origin: 'web' } } }
  const asked = []
  const modes = [...askModes]
  const approveLabel = `批准 ${reviewed.plan.version}（仅登记范围，不开始实施）`
  const modifyLabel = '需要修改 / 暂不批准'
  const ask = async ({ agent: askedAgent, signal, questions }) => {
    assert.equal(askedAgent, agent, 'ask 必须收到真实工具运行上下文里的 agent')
    assert.ok(Array.isArray(questions) && questions.length === 1, '一次确认只能有一个问题')
    const question = questions[0]
    assert.equal(question.intent, undefined, '普通 question：不使用 plan-review intent')
    assert.ok(question.id.startsWith('hub-plan-'), 'question id 必须是宿主自铸的卡身份')
    assert.ok(question.detail.includes(taskId), '卡片必须展示任务身份')
    assert.ok(question.detail.includes('不代表验收'), '卡片必须声明授权范围')
    assert.equal(Array.isArray(question.options) && question.options.length, 2, '确认卡必须给出批准/不批准两个选项')
    assert.equal(question.options[0].label, approveLabel, '精确批准标签原样展示')
    assert.equal(question.options[1].label, modifyLabel)
    asked.push({ question: structuredClone(question), signal })
    const mode = modes.length > 1 ? modes.shift() : modes[0]
    if (mode === 'approve') {
      return { answers: [{ id: question.id, selected: [approveLabel] }] }
    }
    if (mode === 'custom') {
      return { answers: [{ id: question.id, selected: [approveLabel], custom: '我自己改一下范围' }] }
    }
    if (mode === 'multi') {
      return { answers: [{ id: question.id, selected: [approveLabel, modifyLabel] }] }
    }
    return { answers: [{ id: question.id, selected: [modifyLabel] }] }
  }
  const confirmation = createHubConfirmation({
    resolveService: () => h.service,
    resolveAgent: (sessionId) => (sessionId === agent.session.id ? agent : null),
    ask,
    // 负向对照：模拟“确认模块忘了把已核验归属传进 runGranted”的接线回退。
    capabilities: dropOwnerFromGrant
      ? { runGranted: (binding, callback) => capabilities.runGranted(binding, callback) }
      : capabilities,
  })
  const chain = {
    h,
    capabilities,
    wrapped,
    reviewed,
    taskId,
    agent,
    asked,
    planSummary,
    requestApproval: (facts = {}) =>
      confirmation({
        agent,
        signal: undefined,
        callId: 'call-integration-1',
        facts: { taskId, planVersion: reviewed.plan.version, ...facts },
      }),
  }
  return chain
}

test('整链：用户批准 → 单次消费 → 原子写入批准（审计包含 hub owner 与绑定摘要）', async (t) => {
  const chain = await createChain(t)
  const result = await chain.requestApproval()

  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.outcome, 'approved')
  assert.equal(result.planVersion, chain.reviewed.plan.version)
  assert.equal(
    JSON.stringify(result).includes(chain.wrapped.calls[0].actionId),
    false,
    '能力 actionId 不得出现在工具结果里',
  )

  const state = await chain.h.store.read()
  const approvalIds = Object.keys(state.approvals)
  assert.equal(approvalIds.length, 1, '正常链路必须写入且只写入一条批准')
  const approval = state.approvals[approvalIds[0]]
  assert.equal(approval.taskId, chain.taskId)
  assert.equal(approval.planVersion, chain.reviewed.plan.version)
  assert.equal(approval.scopeSummary, chain.planSummary)
  assert.deepEqual(approval.workspaces, [chain.h.workspace])
  assert.equal(approval.source.kind, 'user-action')
  assert.equal(approval.source.consumption, 'capability')
  assert.equal(approval.source.hubSessionId, OWNER_SESSION, '审计必须记录确认时冻结的中枢归属')
  assert.match(approval.source.bindingDigest, /^[0-9a-f]{64}$/)
  assert.equal(state.tasks[chain.taskId].status, 'approved')

  assert.equal(chain.wrapped.calls.length, 1, '整条链路只消费一次')
  assert.equal(chain.asked.length, 1)
  assert.equal(chain.asked[0].question.intent, undefined, '普通 question，不使用 plan-review intent')
  assert.deepEqual(chain.asked[0].question.options.map((item) => item.label), [
    `批准 ${chain.reviewed.plan.version}（仅登记范围，不开始实施）`,
    '需要修改 / 暂不批准',
  ])
})

test('整链：consume 后 owner 被接管 → 拒绝且零写入', async (t) => {
  const chain = await createChain(t, {
    race: async (_result, self) => {
      await self.h.store.mutate((draft) => {
        draft.hubBindings[self.taskId] = { sessionId: 'hub-B', boundAt: '2026-01-01T00:00:09.000Z' }
      })
    },
  })
  const result = await chain.requestApproval()

  assert.equal(result.ok, false)
  assert.equal(result.code, 'approval-binding-mismatch', JSON.stringify(result))
  const state = await chain.h.store.read()
  assert.deepEqual(state.approvals, {}, '归属变化后不得写入批准')
  assert.equal(state.tasks[chain.taskId].status, 'reviewed')
  assert.equal(chain.wrapped.calls.length, 1, '竞态发生在真实消费之后')
})

test('整链：consume 后方案推进 → 拒绝且零写入', async (t) => {
  const chain = await createChain(t, {
    race: async (_result, self) => {
      await self.h.store.mutate((draft) => {
        recordPlan(
          draft.tasks[self.taskId],
          { id: 'report-v2', summary: '用户没看过的方案 v2', findings: [], evidence: [] },
          '2026-01-01T00:00:05.000Z',
        )
      })
    },
  })
  const result = await chain.requestApproval()

  assert.equal(result.ok, false)
  assert.equal(result.code, 'approval-binding-mismatch', JSON.stringify(result))
  const state = await chain.h.store.read()
  assert.deepEqual(state.approvals, {})
  assert.equal(state.tasks[chain.taskId].status, 'reviewed')
  assert.equal(state.tasks[chain.taskId].plan.version, 'plan-2', '竞态确实推进了方案版本')
})

test('整链：consume 后停止栅栏生效 → 拒绝且零写入', async (t) => {
  const chain = await createChain(t, {
    race: async (_result, self) => {
      await self.h.store.mutate((draft) => {
        draft.tasks[self.taskId].stop = { fence: true, status: 'stopping' }
      })
    },
  })
  const result = await chain.requestApproval()

  assert.equal(result.ok, false)
  assert.equal(result.code, 'task-stopping', JSON.stringify(result))
  const state = await chain.h.store.read()
  assert.deepEqual(state.approvals, {})
  assert.equal(state.tasks[chain.taskId].status, 'reviewed')
})

test('整链：动作已被并发消费者消费 → 业务拒绝重试（approval-action-consumed）且零写入', async (t) => {
  const chain = await createChain(t, { reportConsumed: true })
  const result = await chain.requestApproval()

  assert.equal(result.ok, false)
  assert.equal(result.code, 'approval-action-consumed', JSON.stringify(result))
  const state = await chain.h.store.read()
  assert.deepEqual(state.approvals, {}, '已消费动作不得产生批准')
  assert.equal(state.tasks[chain.taskId].status, 'reviewed')
})

test('整链：用户拒绝 → 不产生授权、零写入、不触达能力消费；随后仍可重新确认', async (t) => {
  const chain = await createChain(t, { askModes: ['deny', 'approve'] })
  const denied = await chain.requestApproval()

  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'not-approved', JSON.stringify(denied))
  let state = await chain.h.store.read()
  assert.deepEqual(state.approvals, {}, '拒绝不得写入批准')
  assert.equal(state.tasks[chain.taskId].status, 'reviewed')
  assert.equal(chain.wrapped.calls.length, 0, '拒绝必须不触达能力消费')

  // pending 已清理：重新确认（用户改主意）仍可走完整链路。
  const approved = await chain.requestApproval()
  assert.equal(approved.ok, true, JSON.stringify(approved))
  state = await chain.h.store.read()
  assert.equal(Object.keys(state.approvals).length, 1)
  assert.equal(state.tasks[chain.taskId].status, 'approved')
  assert.equal(chain.wrapped.calls.length, 1)
})

test('整链：approve label + custom 自由文本 → 视为未授权、零写入', async (t) => {
  const chain = await createChain(t, { askModes: ['custom'] })
  const result = await chain.requestApproval()

  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-approved', JSON.stringify(result))
  const state = await chain.h.store.read()
  assert.deepEqual(state.approvals, {})
  assert.equal(state.tasks[chain.taskId].status, 'reviewed')
  assert.equal(chain.wrapped.calls.length, 0)
})

test('整链：多选（approve + 拒绝）→ 视为未授权、零写入', async (t) => {
  const chain = await createChain(t, { askModes: ['multi'] })
  const result = await chain.requestApproval()

  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-approved', JSON.stringify(result))
  assert.deepEqual((await chain.h.store.read()).approvals, {})
  assert.equal(chain.wrapped.calls.length, 0)
})

test('整链负向对照：确认模块未把已核验归属传给 runGranted → 业务拒绝且零写入', async (t) => {
  const chain = await createChain(t, { dropOwnerFromGrant: true })
  const result = await chain.requestApproval()

  assert.equal(result.ok, false)
  assert.equal(result.code, 'approval-binding-mismatch', JSON.stringify(result))
  const state = await chain.h.store.read()
  assert.deepEqual(state.approvals, {}, '没有冻结归属时不得写入批准')
  assert.equal(state.tasks[chain.taskId].status, 'reviewed')
  assert.equal(chain.wrapped.calls.length, 1, '动作已被消费，但没有产生批准')
})

// ---------------------------------------------------------------- adopt_hub 接管确认（真实 service/store 整链）

const OWNER = 'hub-B'
const TARGET = 'hub-A'
const boundAt = '2026-01-01T00:00:00.000Z'

function adoptionAgent(sessionId) {
  return { session: { id: sessionId, header: {} } }
}

/** 造一个待接管任务：真实 submit 后手工绑定到 hub-B。 */
async function adoptedTask(h) {
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口' })
  const taskId = submitted.task.id
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[taskId] = { sessionId: OWNER, boundAt }
  })
  return taskId
}

function buildAdoptionFacade(h, { agents, ask, lifetime = null, isCurrentService = null, service = null } = {}) {
  const active = service ?? h.service
  const resolveService = () => active
  const resolveAgent = (id) => agents.get(id) ?? null
  return createHubFacade({
    resolveService,
    resolveAgent,
    requestAdoption: createHubAdoptionConfirmation({ resolveService, resolveAgent, ask }),
    isCurrentService: isCurrentService ?? (() => true),
    lifetimeSignal: lifetime?.signal ?? null,
  })
}

function approveAdoption(request) {
  const q = request.questions[0]
  return { answers: [{ id: q.id, selected: ['接管到当前会话'] }] }
}

async function waitingStoreGate(h) {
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
          await gate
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
  return { service, entered, release: () => releaseGate() }
}

test('adopt_hub 整链：用户确认后 CAS 落盘，卡片展示精确原/目标会话', async (t) => {
  const h = createHarness(t)
  const taskId = await adoptedTask(h)
  const agentA = adoptionAgent(TARGET)
  const asked = []
  const facade = buildAdoptionFacade(h, {
    agents: new Map([[TARGET, agentA]]),
    ask: async (request) => {
      asked.push(request)
      return approveAdoption(request)
    },
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId }, agent: agentA })
  assert.equal(result.ok, true)
  assert.equal(result.adopted, true)
  assert.equal(result.replaced, true)
  const state = await h.store.read()
  assert.equal(state.hubBindings[taskId].sessionId, TARGET)
  assert.equal(asked.length, 1)
  assert.equal(asked[0].agent, agentA)
  const q = asked[0].questions[0]
  assert.ok(q.question.includes(OWNER), '卡片展示旧会话')
  assert.ok(q.question.includes(TARGET), '卡片展示目标会话')
  assert.ok(q.detail.includes('原归属：'))
  assert.ok(q.detail.includes(`中枢会话 ${OWNER}`))
})

test('adopt_hub：CAS mutate 排队期间 dispose（lifetime abort）由同步 guard 拒绝，零落盘', async (t) => {
  const h = createHarness(t)
  const taskId = await adoptedTask(h)
  const agentA = adoptionAgent(TARGET)
  const lifetime = new AbortController()
  const gate = await waitingStoreGate(h)
  const facade = buildAdoptionFacade(h, {
    agents: new Map([[TARGET, agentA]]),
    ask: async (request) => approveAdoption(request),
    lifetime,
    service: gate.service,
  })
  const pending = facade.execute({ operation: 'adopt_hub', input: { taskId }, agent: agentA })
  await gate.entered // CAS mutate 已排队
  lifetime.abort()
  gate.release()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/aborted')
  const state = await h.store.read()
  assert.equal(state.hubBindings[taskId].sessionId, OWNER, 'dispose 后不得写旧 store')
})

test('adopt_hub：CAS mutate 排队期间 service reload 由同步 guard 拒绝，零落盘', async (t) => {
  const h = createHarness(t)
  const taskId = await adoptedTask(h)
  const agentA = adoptionAgent(TARGET)
  const gate = await waitingStoreGate(h)
  let active = gate.service
  const facade = buildAdoptionFacade(h, {
    agents: new Map([[TARGET, agentA]]),
    ask: async (request) => approveAdoption(request),
    service: gate.service,
    isCurrentService: (service) => active === service,
  })
  // buildAdoptionFacade 内部 resolveService 固定为传入 service；用外部可变量模拟重新加载。
  const pending = facade.execute({ operation: 'adopt_hub', input: { taskId }, agent: agentA })
  await gate.entered
  active = null // activeService 被替换/卸载
  gate.release()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/service-reloaded')
  assert.equal((await h.store.read()).hubBindings[taskId].sessionId, OWNER, 'reload 后不得写旧 store')
})

test('adopt_hub：写后身份变化返回 binding-unverified，写入事实保留不回滚', async (t) => {
  const h = createHarness(t)
  const taskId = await adoptedTask(h)
  const agentA = adoptionAgent(TARGET)
  const realStore = h.service.store
  const wrappedStore = new Proxy(realStore, {
    get(target, prop) {
      if (prop === 'mutate') {
        return async (mutator) => {
          const result = await target.mutate(mutator)
          active = null // 写入后 service 被替换
          return result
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
  let active = service
  const facade = buildAdoptionFacade(h, {
    agents: new Map([[TARGET, agentA]]),
    ask: async (request) => approveAdoption(request),
    service,
    isCurrentService: (current) => active === current,
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId }, agent: agentA })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/service-reloaded')
  assert.equal(result.accepted, true, '写入已发生')
  assert.equal(result.bindingCommitted, true)
  assert.equal(result.binding.bound, null, '已提交但身份不确定：不得宣称未绑定')
  const state = await h.store.read()
  assert.equal(state.hubBindings[taskId].sessionId, TARGET, '写入事实保留，不自动回滚')
})

test('adopt_hub：确认等待期间被其他会话接管 → hub/binding-changed，原绑定不被覆盖', async (t) => {
  const h = createHarness(t)
  const taskId = await adoptedTask(h)
  const agentA = adoptionAgent(TARGET)
  const facade = buildAdoptionFacade(h, {
    agents: new Map([[TARGET, agentA]]),
    ask: async (request) => {
      await h.store.mutate((state) => {
        state.hubBindings[taskId] = { sessionId: 'hub-C', boundAt: 'race' }
      })
      return approveAdoption(request)
    },
  })
  const result = await facade.execute({ operation: 'adopt_hub', input: { taskId }, agent: agentA })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'hub/binding-changed')
  assert.equal((await h.store.read()).hubBindings[taskId].sessionId, 'hub-C', '不覆盖并发接管方')
})