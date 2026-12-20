/**
 * 独立开始实施确认卡（task-52）。
 *
 * 纯模块：不接入口、不改 hub-confirmation/index/facade/tools/routes；不在测试里使用 GUI。
 * 服务端事实普通 question；等待后复验 service/agent/归属/重新 preflight 绑定；
 * capability.runGranted 的 ALS 内调用 service.startImplementation；
 * accepted 不等于 ok：只有 started=true 且事后身份/归属仍有效才 ok:true。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUserActionCapabilities } from '../src/user-action-capability.js'
import { createHubStartImplementationConfirmation } from '../src/start-confirmation.js'

const APPROVE_LABEL = '开始实施（创建任务 worktree 并派发实施会话，不代表验收或集成）'
const CANCEL_LABEL = '取消'
const HUB = Object.freeze({ sessionId: 'hub-start-confirm', boundAt: '2026-01-01T00:00:00.000Z' })

function canonicalStartBinding(taskId, overrides = {}) {
  return {
    kind: 'implementation-start',
    taskId,
    approvalId: 'approval-1',
    approvalSource: {
      kind: 'user-action',
      consumption: 'capability',
      bindingDigest: 'a'.repeat(64),
      hubSessionId: HUB.sessionId,
      actor: 'local-client',
      consumedAt: '2026-01-01T00:00:00.000Z',
    },
    planVersion: 'plan-1',
    planDigest: 'b'.repeat(64),
    workspaces: ['F:/workspace/demo'],
    subtaskIds: [],
    scopeSummary: '只调整 src/index.js 的入口装配',
    baseline: {
      repoRoot: 'F:/workspace/demo',
      branch: 'main',
      headCommit: 'base-commit-1',
      dirty: false,
    },
    ...overrides,
  }
}

function factsFor(taskId, overrides = {}) {
  return {
    taskId,
    title: '入口装配分析',
    status: 'approved',
    workspace: 'F:/workspace/demo',
    approvalId: 'approval-1',
    planVersion: 'plan-1',
    planDigest: 'b'.repeat(64),
    workspaces: ['F:/workspace/demo'],
    subtaskIds: [],
    scopeSummary: '只调整 src/index.js 的入口装配',
    baseline: {
      repoRoot: 'F:/workspace/demo',
      branch: 'main',
      headCommit: 'base-commit-1',
      dirty: false,
    },
    ...overrides,
  }
}

/**
 * 默认 fake：ask 返回 approve；capability 直接在同一栈回调；service 预检返回 binding；
 * startImplementation 返回 accepted/started 结果。
 */
function createFixture(t, options = {}) {
  const taskId = options.taskId ?? 'task-start-confirm'
  const agent = options.agent ?? { session: { id: HUB.sessionId, header: { origin: 'web' } } }
  const state = {
    hubBindings: { [taskId]: { ...HUB } },
    tasks: { [taskId]: { id: taskId, title: '入口装配分析', status: 'approved' } },
  }
  const binding = options.binding ?? canonicalStartBinding(taskId)
  const preflightFacts = options.preflightFacts ?? factsFor(taskId)
  let preflightBinding = binding
  let currentService = null
  let liveAgent = agent
  const calls = {
    ask: [],
    preflight: [],
    start: [],
    capabilities: [],
    storeReads: 0,
  }
  const service = {
    async store_read() {
      calls.storeReads += 1
      return structuredClone(state)
    },
    async inspectImplementationBaseline(id, opts) {
      calls.preflight.push({ id, opts })
      if (options.preflightThrows) throw options.preflightThrows
      return { binding: structuredClone(preflightBinding), facts: structuredClone(preflightFacts) }
    },
    async startImplementation(id, input, opts) {
      calls.start.push({ id, input, opts })
      if (options.startThrows) throw options.startThrows
      if (typeof options.onStart === 'function') await options.onStart({ id, input, opts, state, taskId })
      return Object.hasOwn(options, 'startResult')
        ? options.startResult
        : {
            accepted: true,
            started: true,
            outcome: 'implementation_started',
            dispatched: true,
            delivery: { promptAccepted: true, factPersisted: true, uncertain: false },
          }
    },
    store: {
      read: async () => {
        calls.storeReads += 1
        return structuredClone(state)
      },
    },
  }
  currentService = options.initialService ?? service
  const ask = options.ask ?? (async (request) => {
    calls.ask.push(request)
    return { answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL] }] }
  })
  const capabilities = options.capabilities ?? {
    async runGranted(grantBinding, callback, opts) {
      calls.capabilities.push({ binding: structuredClone(grantBinding), opts })
      return callback('action-1')
    },
  }
  const confirmation = createHubStartImplementationConfirmation({
    resolveService: () => currentService,
    resolveAgent: options.resolveAgent ?? ((sessionId) => (sessionId === agent.session.id ? liveAgent : null)),
    ask,
    capabilities,
    timeoutMs: options.timeoutMs ?? 120_000,
  })
  const request = (overrides = {}) => confirmation({
    agent,
    signal: options.signal ?? new AbortController().signal,
    callId: options.callId ?? 'call-start-confirm-1',
    facts: options.facts ?? { taskId },
    ...overrides,
  })
  return {
    taskId,
    agent,
    service,
    binding,
    state,
    calls,
    request,
    setService(next) {
      currentService = next
    },
    setAgent(next) {
      liveAgent = next
    },
    setPreflightBinding(next) {
      preflightBinding = next
    },
  }
}

function fencedBlocks(detail) {
  return [...String(detail).matchAll(/(`{3,})\n([\s\S]*?)\n\1/g)].map((match) => ({
    fence: match[1],
    body: match[2],
  }))
}

test('成功：普通 question 精确标签、服务端事实、ALS 内 start，ok 仅在 started+事后身份有效时 true', async (t) => {
  const fx = createFixture(t)
  const result = await fx.request()
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.accepted, true)
  assert.equal(result.started, true)
  assert.equal(result.outcome, 'implementation_started')

  assert.equal(fx.calls.ask.length, 1)
  const question = fx.calls.ask[0].questions[0]
  assert.equal(fx.calls.ask[0].questions.length, 1)
  assert.equal(question.intent, undefined, '必须使用普通 question')
  assert.deepEqual(question.options.map((item) => item.label), [APPROVE_LABEL, CANCEL_LABEL])
  const blocks = fencedBlocks(question.detail)
  assert.ok(blocks.length >= 4, 'detail 必须使用动态 literal code block')
  for (const block of blocks) {
    const longest = (block.body.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0)
    assert.ok(block.fence.length > longest, '围栏必须长于内容最长连续反引号')
  }
  assert.ok(question.detail.includes('不代表验收'), '卡片必须声明边界')

  assert.equal(fx.calls.preflight.length, 2, '卡片前后各一次只读 preflight')
  assert.equal(fx.calls.capabilities.length, 1)
  assert.deepEqual(fx.calls.capabilities[0].binding, fx.binding)
  assert.equal(fx.calls.capabilities[0].opts.hubSessionId, HUB.sessionId)
  assert.equal(fx.calls.start.length, 1)
  assert.deepEqual(fx.calls.start[0].input, {})
  assert.deepEqual(fx.calls.start[0].opts, {
    expectedHubBinding: HUB,
    expectedStartBinding: fx.binding,
    actionId: 'action-1',
  })
  assert.equal(JSON.stringify(result).includes('action-1'), false, 'actionId 不得出现在返回')
})

test('严格拒绝矩阵：skip/空 selected/custom/多选/多题/错误 id/取消 → not-confirmed，零 capability/零 start', async (t) => {
  const modes = [
    ['skip', (q) => ({ answers: [] })],
    ['空 selected', (q) => ({ answers: [{ id: q.id, selected: [] }] })],
    ['custom', (q) => ({ answers: [{ id: q.id, selected: [APPROVE_LABEL], custom: '备注' }] })],
    ['多选', (q) => ({ answers: [{ id: q.id, selected: [APPROVE_LABEL, CANCEL_LABEL] }] })],
    ['多题', (q) => ({ answers: [{ id: q.id, selected: [APPROVE_LABEL] }, { id: 'q2', selected: [APPROVE_LABEL] }] })],
    ['错误 id', (q) => ({ answers: [{ id: 'wrong-id', selected: [APPROVE_LABEL] }] })],
    ['取消', (q) => ({ answers: [{ id: q.id, selected: [CANCEL_LABEL] }] })],
  ]
  for (const [label, answer] of modes) {
    const fx = createFixture(t, {
      ask: async (request) => answer(request.questions[0]),
    })
    const result = await fx.request()
    assert.equal(result.ok, false, `${label}: 必须拒绝`)
    assert.equal(result.code, 'not-confirmed', `${label}: 错误码`)
    assert.equal(fx.calls.capabilities.length, 0, `${label}: 不得消费能力`)
    assert.equal(fx.calls.start.length, 0, `${label}: 不得调用 startImplementation`)
    assert.ok(fx.calls.preflight.length >= 1, `${label}: 卡片前 preflight 允许已发生`)
  }
})

test('外部 signal 已 abort、callId 非法、facts 含未知权威字段 → failclosed 且零 capability/start', async (t) => {
  for (const [label, overrides, expectedCode] of [
    ['已 abort', { signal: (() => { const c = new AbortController(); c.abort(); return c.signal })() }, 'confirmation-aborted'],
    ['callId 空', { callId: '' }, 'confirmation-failed'],
    ['facts 未知字段', { facts: { taskId: 'task-x', actionId: 'a' } }, 'confirmation-failed'],
    ['facts 非对象', { facts: null }, 'confirmation-failed'],
  ]) {
    const fx = createFixture(t)
    const result = await fx.request(overrides)
    assert.equal(result.ok, false, `${label}: 必须拒绝`)
    assert.equal(result.code, expectedCode, `${label}: 错误码`)
    assert.equal(fx.calls.capabilities.length, 0, `${label}: 零能力`)
    assert.equal(fx.calls.start.length, 0, `${label}: 零 start`)
  }
})

test('缺 resolveAgent / ask / capabilities / resolveService 时 failclosed', async (t) => {
  const cases = [
    ['缺 resolveAgent', { resolveAgent: null }],
    ['缺 ask', { ask: null }],
    ['缺 capabilities', { capabilities: null }],
    ['缺 resolveService', { resolveService: null }],
  ]
  for (const [label, override] of cases) {
    const base = createFixture(t)
    const confirmation = createHubStartImplementationConfirmation({
      resolveService: override.resolveService === null ? null : async () => base.service,
      resolveAgent: override.resolveAgent === null ? null : async (sessionId) => (sessionId === base.agent.session.id ? base.agent : null),
      ask: override.ask === null ? null : async (request) => ({
        answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL] }],
      }),
      capabilities: override.capabilities === null ? null : { runGranted: async (_b, cb) => cb('a') },
    })
    const result = await confirmation({
      agent: base.agent,
      signal: new AbortController().signal,
      callId: 'call-1',
      facts: { taskId: base.taskId },
    })
    assert.equal(result.ok, false, `${label}: 必须拒绝`)
    assert.equal(result.code, 'confirmation-unavailable', `${label}: 错误码`)
    assert.equal(base.calls.start.length, 0)
  }
})

test('未绑定 / 其他会话 / 非 approved 的 preflight 失败：稳定白名单 code、零 capability/start', async (t) => {
  const cases = [
    ['未绑定', { state: { hubBindings: {}, tasks: {} } }, null],
    ['其他会话', { state: { hubBindings: { 'task-start-confirm': { sessionId: 'other', boundAt: 'x' } }, tasks: {} } }, 'hub/task-other-session'],
    ['preflight 拒绝', {}, 'implementation/approval-expired'],
  ]
  for (const [label, setup, expectedCode] of cases) {
    const fx = createFixture(t, {
      preflightThrows: setup.preflightThrows,
    })
    if (setup.state) {
      fx.service.store = { read: async () => structuredClone(setup.state) }
    }
    if (expectedCode === 'implementation/approval-expired') {
      fx.service.inspectImplementationBaseline = async () => {
        const error = new Error('secret-preflight-detail')
        error.code = 'implementation/approval-expired'
        throw error
      }
    }
    const result = await fx.request()
    assert.equal(result.ok, false, `${label}: 必须拒绝`)
    assert.equal(result.code, expectedCode ?? 'hub/task-unbound', `${label}: 错误码`)
    assert.equal(JSON.stringify(result).includes('secret-preflight-detail'), false)
    assert.equal(fx.calls.capabilities.length, 0)
    assert.equal(fx.calls.start.length, 0)
  }
})

test('等待期间 service reload / agent 失效 → 拒绝且不消费能力', async (t) => {
  for (const mode of ['service', 'agent']) {
    const fx = createFixture(t, {
      ask: async (request) => {
        if (mode === 'service') fx.setService({ different: true })
        if (mode === 'agent') fx.setAgent({ session: { id: HUB.sessionId, header: { origin: 'web' } } })
        return { answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL] }] }
      },
    })
    const result = await fx.request()
    assert.equal(result.ok, false, `${mode}: 必须拒绝`)
    assert.equal(result.code, 'confirmation-unavailable', `${mode}: 错误码`)
    assert.equal(fx.calls.capabilities.length, 0)
    assert.equal(fx.calls.start.length, 0)
  }
})

test('等待期间重新 preflight 绑定变化 → implementation/start-binding-changed，不消费能力', async (t) => {
  const fx = createFixture(t)
  const second = canonicalStartBinding(fx.taskId, { baseline: { ...fx.binding.baseline, headCommit: 'base-commit-2' } })
  let preflightCount = 0
  fx.service.inspectImplementationBaseline = async () => {
    preflightCount += 1
    return { binding: preflightCount === 1 ? fx.binding : second, facts: factsFor(fx.taskId) }
  }
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'implementation/start-binding-changed')
  assert.equal(fx.calls.capabilities.length, 0)
  assert.equal(fx.calls.start.length, 0)
})

test('service accepted:false → ok:false，保留真实 outcome/error/delivery/dispatched', async (t) => {
  const fx = createFixture(t, {
    startResult: {
      accepted: false,
      started: false,
      outcome: 'not-accepted',
      dispatched: null,
      delivery: { promptAccepted: null, uncertain: true },
      error: { code: 'implementation/baseline-changed', message: 'baseline changed' },
    },
  })
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.accepted, false)
  assert.equal(result.started, false)
  assert.equal(result.outcome, 'not-accepted')
  assert.equal(result.dispatched, null)
  assert.deepEqual(result.delivery, { promptAccepted: null, factPersisted: false, uncertain: true })
  assert.equal(result.code, 'implementation/baseline-changed')
  assert.equal(fx.calls.capabilities.length, 1)
})

test('service accepted:true 但 started:false → ok:false，保留真实字段', async (t) => {
  const fx = createFixture(t, {
    startResult: {
      accepted: true,
      started: false,
      outcome: 'attention_required',
      dispatched: true,
      delivery: { promptAccepted: true, uncertain: true },
      error: { code: 'worktree-create-failed', message: 'worktree failed' },
    },
  })
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.accepted, true, '已接纳事实不得丢')
  assert.equal(result.started, false)
  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.dispatched, true)
  assert.deepEqual(result.delivery, { promptAccepted: true, factPersisted: false, uncertain: true })
  assert.equal(result.code, 'worktree-create-failed')
})

test('started:true 但事后归属变化 → ok:false、保留 accepted/started、needsAdoption:true，不重试', async (t) => {
  const fx = createFixture(t, {
    onStart: async ({ state, taskId }) => {
      state.hubBindings[taskId] = { sessionId: 'hub-new-owner', boundAt: 'new' }
    },
  })
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.accepted, true)
  assert.equal(result.started, true)
  assert.equal(result.needsAdoption, true)
  assert.equal(fx.calls.capabilities.length, 1, '不得重试')
  assert.equal(fx.calls.start.length, 1, '不得重试/回滚')
})

test('started:true 但事后身份核查 read 失败 → ok:false、bindingUnverified:true', async (t) => {
  let calls = 0
  const fx = createFixture(t)
  const original = fx.service.store.read
  fx.service.store.read = async () => {
    calls += 1
    // before/after 两次 snapshot 各 2 次 read；第 5 次是 start 后核查。
    if (calls >= 5) throw new Error('post-check-read-failed')
    return original()
  }
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.accepted, true)
  assert.equal(result.started, true)
  assert.equal(result.bindingUnverified, true)
})

test('24k detail 超限 → confirmation-too-large，不投递卡片、零能力/start', async (t) => {
  const hugeBinding = canonicalStartBinding('task-start-confirm', { scopeSummary: '长'.repeat(24_000) })
  const fx = createFixture(t, { binding: hugeBinding })
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-too-large')
  assert.equal(fx.calls.ask.length, 0)
  assert.equal(fx.calls.capabilities.length, 0)
  assert.equal(fx.calls.start.length, 0)
})

test('timeout 可配置，abort 后返回 confirmation-aborted，不消费能力', async (t) => {
  const fx = createFixture(t, {
    timeoutMs: 10,
    ask: async (request) => {
      fx.calls.ask.push(request)
      return new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    },
  })
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-aborted')
  assert.equal(fx.calls.capabilities.length, 0)
  assert.equal(fx.calls.start.length, 0)
})

test('同步 resolver 契约：返回 Promise（含 reject）或抛错都 failclosed，且无未处理拒绝', async (t) => {
  const cases = [
    ['reject Promise', () => Promise.reject(new Error('resolver-token-abc'))],
    ['throw', () => { throw new Error('resolver-throw-token') }],
  ]
  for (const [label, resolver] of cases) {
    const fx = createFixture(t)
    const confirmation = createHubStartImplementationConfirmation({
      resolveService: resolver,
      resolveAgent: () => fx.agent,
      ask: async (request) => ({ answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL] }] }),
      capabilities: { runGranted: async (_b, cb) => cb('a') },
    })
    const result = await confirmation({
      agent: fx.agent,
      signal: new AbortController().signal,
      callId: 'call-sync',
      facts: { taskId: fx.taskId },
    })
    assert.equal(result.ok, false, `${label}: 必须拒绝`)
    assert.equal(result.code, 'confirmation-unavailable', `${label}: 错误码`)
    assert.equal(JSON.stringify(result).includes('token'), false, `${label}: 不得泄漏异常文本`)
    assert.equal(fx.calls.capabilities.length, 0)
  }
})

test('确认前 snapshot 最后一次 read 期间 service reload → 拒绝，不用旧 service 消费', async (t) => {
  const fx = createFixture(t)
  const original = fx.service.store.read
  let reads = 0
  fx.service.store.read = async () => {
    const state = await original()
    reads += 1
    if (reads === 1) fx.setService({ different: true })
    return state
  }
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-unavailable')
  assert.equal(fx.calls.ask.length, 0)
  assert.equal(fx.calls.capabilities.length, 0)
})

test('started 后最后 read 期间 service reload/abort → ok:false、bindingUnverified，保留 accepted/started', async (t) => {
  for (const mode of ['reload', 'abort']) {
    const fx = createFixture(t)
    const original = fx.service.store.read
    let reads = 0
    let controller = new AbortController()
    fx.service.store.read = async () => {
      const state = await original()
      reads += 1
      if (reads === 5) {
        if (mode === 'reload') fx.setService({ different: true })
        if (mode === 'abort') controller.abort()
      }
      return state
    }
    const result = await fx.request({ signal: controller.signal })
    assert.equal(result.ok, false, `${mode}: 必须非 ok`)
    assert.equal(result.code, 'hub/binding-unverified', `${mode}: 错误码`)
    assert.equal(result.accepted, true, `${mode}: accepted 事实保留`)
    assert.equal(result.started, true, `${mode}: started 事实保留`)
    assert.equal(result.bindingUnverified, true)
  }
})

test('accepted:true started:false 也核查 owner：变化 → needsAdoption，保留 accepted/started', async (t) => {
  const fx = createFixture(t, {
    startResult: {
      accepted: true,
      started: false,
      outcome: 'attention_required',
      dispatched: false,
      delivery: { promptAccepted: false, factPersisted: false, uncertain: false },
      error: { code: 'worktree-create-failed', message: 'raw' },
    },
  })
  const original = fx.service.store.read
  let reads = 0
  fx.service.store.read = async () => {
    const state = await original()
    reads += 1
    if (reads === 5) state.hubBindings[fx.taskId] = { sessionId: 'hub-new-owner', boundAt: 'new' }
    return state
  }
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.needsAdoption, true)
  assert.equal(result.outcome, 'attention_required')
})

test('service/runGranted 抛错：结果 unknown（不声称未产生实施事实、不自动重试）', async (t) => {
  for (const mode of ['service', 'runGranted']) {
    const base = createFixture(t)
    const results = []
    if (mode === 'service') {
      base.service.startImplementation = async () => {
        throw new Error('throw-token-xyz')
      }
      results.push(await base.request())
    } else {
      const confirmation = createHubStartImplementationConfirmation({
        resolveService: () => base.service,
        resolveAgent: () => base.agent,
        ask: async (request) => ({ answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL] }] }),
        capabilities: { runGranted: async () => { throw new Error('runGranted-token') } },
      })
      results.push(await confirmation({
        agent: base.agent,
        signal: new AbortController().signal,
        callId: 'call-unknown',
        facts: { taskId: base.taskId },
      }))
    }
    const result = results[0]
    assert.equal(result.ok, false, `${mode}: 必须非 ok`)
    assert.equal(result.code, 'implementation/start-outcome-unknown', `${mode}: 错误码`)
    assert.equal(result.accepted, null)
    assert.equal(result.started, null)
    assert.equal(result.needsVerification, true)
    assert.equal(result.uncertain, true)
    assert.match(result.message, /结果未知|人工核对/, `${mode}: 不得声称未产生事实`)
    assert.doesNotMatch(result.message, /未产生新的实施事实/)
    assert.equal(JSON.stringify(result).includes('token'), false)
    assert.equal(base.calls.start.length, 0, `${mode}: 不自动重试 start`)
    if (mode === 'service') assert.equal(base.calls.capabilities.length, 1)
  }
})

test('成功/接管结果不附默认 start-rejected error；detail 含 planDigest/subtaskIds', async (t) => {
  const success = createFixture(t)
  const result = await success.request()
  assert.equal(result.ok, true)
  assert.equal(result.error, null, 'service 无错误时 error 必须 null')
  const question = success.calls.ask[0].questions[0]
  assert.ok(question.detail.includes('b'.repeat(64)), 'detail 必须含 planDigest')
  assert.ok(question.detail.includes('[]'), 'detail 必须含 subtaskIds')

  const takeover = createFixture(t, {
    onStart: async ({ state, taskId }) => {
      state.hubBindings[taskId] = { sessionId: 'hub-new-owner', boundAt: 'new' }
    },
  })
  const takeoverResult = await takeover.request()
  assert.equal(takeoverResult.ok, false)
  assert.equal(takeoverResult.code, 'hub/binding-changed')
  assert.equal(takeoverResult.needsAdoption, true)
  assert.equal(takeoverResult.error, null, '接管结果不得附 start-rejected')
})

test('伪 signal / 非法 timeout failclosed 且 pending 释放；严格 timeout 范围', async (t) => {
  const fx = createFixture(t)
  const pseudo = { aborted: false, addEventListener() {} }
  const pseudoResult = await fx.request({ signal: pseudo })
  assert.equal(pseudoResult.ok, false)
  assert.equal(pseudoResult.code, 'confirmation-failed')
  // pending 必须已释放：同 task 合法请求可继续。
  const validAfterPseudo = await fx.request()
  assert.equal(validAfterPseudo.ok, true)

  for (const timeoutMs of [0, -1, 1.5, 2_147_483_648, '120000', Number.NaN]) {
    const bad = createFixture(t, { timeoutMs })
    const result = await bad.request()
    assert.equal(result.ok, false, `timeout=${String(timeoutMs)} 必须拒绝`)
    assert.equal(result.code, 'confirmation-failed')
    assert.equal(bad.calls.capabilities.length, 0)
  }
})

test('非法 result 形状/accepted|started 非 boolean/delivery 矛盾 → unknown，不归 false', async (t) => {
  const cases = [
    ['null result', null],
    ['非对象', 'not-an-object'],
    ['accepted 非 boolean', { accepted: 'true', started: true }],
    ['started 非 boolean', { accepted: true, started: 'true' }],
    ['accepted false + started true', { accepted: false, started: true }],
    ['delivery 矛盾', {
      accepted: true,
      started: true,
      outcome: 'implementation_started',
      dispatched: true,
      delivery: { promptAccepted: true, factPersisted: false, uncertain: true },
    }],
  ]
  for (const [label, startResult] of cases) {
    const fx = createFixture(t, { startResult })
    const result = await fx.request()
    assert.equal(result.ok, false, `${label}: 必须非 ok`)
    assert.equal(result.code, 'implementation/start-outcome-unknown', `${label}: 错误码`)
    assert.equal(result.needsVerification, true, `${label}: needsVerification`)
  }
})

test('service 返回敏感字段：只做固定投影，不泄漏 actionId/cause/token/陌生 outcome', async (t) => {
  const fx = createFixture(t, {
    startResult: {
      accepted: false,
      started: false,
      outcome: 'secret-outcome-token',
      dispatched: 'yes',
      delivery: {
        promptAccepted: true,
        actionId: 'secret-action-id',
        cause: 'secret-cause',
        token: 'secret-token',
        uncertain: false,
      },
      error: { code: 'secret-error-token', message: 'secret-message-token', cause: 'secret-cause' },
      extra: 'secret-extra',
    },
  })
  const result = await fx.request()
  const json = JSON.stringify(result)
  for (const secret of ['secret-outcome-token', 'secret-action-id', 'secret-cause', 'secret-token', 'secret-message-token', 'secret-extra']) {
    assert.equal(json.includes(secret), false, `不得泄漏 ${secret}`)
  }
  assert.equal(result.outcome, null)
  assert.equal(result.dispatched, null)
  assert.deepEqual(Object.keys(result.delivery).sort(), ['factPersisted', 'promptAccepted', 'uncertain'])
  assert.equal(result.error?.code, 'implementation/start-rejected')
})

test('R1 service 抛 AbortError：callback 已调用 → unknown（不是 confirmation-aborted）', async (t) => {
  const fx = createFixture(t, {
    startThrows: new DOMException('service aborted', 'AbortError'),
  })
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'implementation/start-outcome-unknown')
  assert.equal(result.accepted, null)
  assert.equal(result.started, null)
  assert.equal(result.needsVerification, true)
})

test('R1 callback 成功拿到 result 后 runGranted 抛 AbortError：保留 known accepted/started、不 ok、needsVerification，并继续事后核查', async (t) => {
  const fx = createFixture(t)
  const confirmation = createHubStartImplementationConfirmation({
    resolveService: () => fx.service,
    resolveAgent: () => fx.agent,
    ask: async (request) => ({ answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL] }] }),
    capabilities: {
      async runGranted(_binding, callback) {
        await callback('action-1')
        throw new DOMException('aborted after callback', 'AbortError')
      },
    },
  })
  const result = await confirmation({
    agent: fx.agent,
    signal: new AbortController().signal,
    callId: 'call-after-callback-abort',
    facts: { taskId: fx.taskId },
  })
  assert.equal(result.ok, false)
  assert.equal(result.accepted, true, '已拿到的 accepted 事实不得丢')
  assert.equal(result.started, true, '已拿到的 started 事实不得丢')
  assert.equal(result.needsVerification, true)
  assert.equal(result.code, 'implementation/start-outcome-unknown')
})

test('accepted:false + promptAccepted:true 矛盾 → unknown，不归明确拒绝', async (t) => {
  const fx = createFixture(t, {
    startResult: {
      accepted: false,
      started: false,
      outcome: 'not-accepted',
      dispatched: null,
      delivery: { promptAccepted: true, factPersisted: false, uncertain: true },
      error: null,
    },
  })
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'implementation/start-outcome-unknown')
  assert.equal(result.needsVerification, true)
})

test('accepted:true + delivery 矛盾仍必须先做 postcheck；owner 变化返回 needsAdoption', async (t) => {
  const fx = createFixture(t, {
    startResult: {
      accepted: true,
      started: true,
      outcome: 'implementation_started',
      dispatched: true,
      delivery: { promptAccepted: true, factPersisted: false, uncertain: true },
    },
    onStart: async ({ state, taskId }) => {
      state.hubBindings[taskId] = { sessionId: 'hub-new-owner', boundAt: 'new' }
    },
  })
  const result = await fx.request()
  assert.equal(result.ok, false)
  assert.equal(result.accepted, true)
  assert.equal(result.started, true)
  assert.equal(result.needsAdoption, true, 'delivery 矛盾不得绕过 owner 核查')
  assert.equal(result.code, 'hub/binding-changed')
})

test('ok:true 要求 outcome=implementation_started 且无 serviceError', async (t) => {
  const wrongOutcome = createFixture(t, {
    startResult: {
      accepted: true,
      started: true,
      outcome: 'attention_required',
      dispatched: true,
      delivery: { promptAccepted: true, factPersisted: true, uncertain: false },
    },
  })
  const wrongOutcomeResult = await wrongOutcome.request()
  assert.equal(wrongOutcomeResult.ok, false)
  assert.equal(wrongOutcomeResult.accepted, true)
  assert.equal(wrongOutcomeResult.started, true)
  assert.equal(wrongOutcomeResult.needsVerification, true)

  const withError = createFixture(t, {
    startResult: {
      accepted: true,
      started: true,
      outcome: 'implementation_started',
      dispatched: true,
      delivery: { promptAccepted: true, factPersisted: true, uncertain: false },
      error: { code: 'worktree-create-failed', message: 'raw' },
    },
  })
  const withErrorResult = await withError.request()
  assert.equal(withErrorResult.ok, false)
  assert.equal(withErrorResult.accepted, true)
  assert.equal(withErrorResult.started, true)
  assert.equal(withErrorResult.error?.code, 'worktree-create-failed')
})

test('custom 按宿主契约：undefined/null/空串允许；非字符串 false/0 畸形拒绝', async (t) => {
  for (const custom of [undefined, null, '']) {
    const fx = createFixture(t, {
      ask: async (request) => ({ answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL], custom }] }),
    })
    const result = await fx.request()
    assert.equal(result.ok, true, `custom=${String(custom)} 应允许`)
  }
  for (const custom of [false, 0, {}, []]) {
    const fx = createFixture(t, {
      ask: async (request) => ({ answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL], custom }] }),
    })
    const result = await fx.request()
    assert.equal(result.ok, false, `custom=${String(custom)} 应拒绝`)
    assert.equal(result.code, 'not-confirmed')
    assert.equal(fx.calls.capabilities.length, 0)
  }
})

test('answers/selected 必须真 Array，否则拒绝', async (t) => {
  const cases = [
    ['answers 非数组', () => ({ answers: { length: 1 } })],
    ['selected 非数组', (q) => ({ answers: [{ id: q.id, selected: APPROVE_LABEL }] })],
  ]
  for (const [label, makeAnswer] of cases) {
    const fx = createFixture(t, {
      ask: async (request) => makeAnswer(request.questions[0]),
    })
    const result = await fx.request()
    assert.equal(result.ok, false, `${label}: 必须拒绝`)
    assert.equal(result.code, 'not-confirmed')
    assert.equal(fx.calls.capabilities.length, 0)
  }
})

test('真实本地能力 ALS：runGranted 回调内 service 能消费 implementation-start 能力', async (t) => {
  const taskId = 'task-als'
  const capabilities = createUserActionCapabilities()
  let startObserved = null
  const binding = canonicalStartBinding(taskId)
  const state = {
    hubBindings: { [taskId]: { ...HUB } },
    tasks: { [taskId]: { id: taskId, status: 'approved' } },
  }
  const service = {
    store: { read: async () => structuredClone(state) },
    async inspectImplementationBaseline() {
      return { binding: structuredClone(binding), facts: factsFor(taskId) }
    },
    async startImplementation(id, input, opts) {
      // 在真实能力的 ALS 回调内消费；成功即证明 service 与 runGranted 同栈。
      const consumed = await capabilities.resolver.consume({
        actionId: opts.actionId,
        taskId: id,
        kind: 'implementation-start',
        binding: opts.expectedStartBinding,
      })
      startObserved = { id, input, opts, consumed }
      return {
        accepted: true,
        started: true,
        outcome: 'implementation_started',
        dispatched: true,
        delivery: { promptAccepted: true, factPersisted: true, uncertain: false },
      }
    },
  }
  const agent = { session: { id: HUB.sessionId, header: { origin: 'web' } } }
  const confirmation = createHubStartImplementationConfirmation({
    resolveService: () => service,
    resolveAgent: (sessionId) => (sessionId === HUB.sessionId ? agent : null),
    ask: async (request) => ({ answers: [{ id: request.questions[0].id, selected: [APPROVE_LABEL] }] }),
    capabilities,
  })
  const result = await confirmation({
    agent,
    signal: new AbortController().signal,
    callId: 'call-als',
    facts: { taskId },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(startObserved.consumed.ok, true, 'service 必须在 runGranted ALS 内消费能力')
  assert.equal(startObserved.consumed.binding.taskId, taskId)
})
