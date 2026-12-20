/**
 * L3 受控开始实施首写 guard（task-51）。
 *
 * 接缝：`CentralAgentService.startImplementation(taskId, input, options)`。
 * - options 缺省/undefined = legacy（行为独立回归）；
 * - options 显式存在 = 受控路径：消费独立 implementation-start 能力、重验冻结 binding/hubSessionId、
 *   live baseline 复检、首个同步 mutate 内 guard+完整重验；首写持久化成功才 accepted=true；
 *   ensureWorktree 使用冻结 headCommit；started 只来自真实 implementation fact。
 *
 * 测试用真实 task49 `createUserActionCapabilities` + task50 preflight 生成 canonical start binding，
 * 不 mock 业务服务；仅对 git/gateway/store 做 test seam。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canonicalPlanBinding } from '../src/approval.js'
import { createUserActionCapabilities } from '../src/user-action-capability.js'
import { createFakeGit } from './fake-git.mjs'
import { createHarness, driveToReviewed } from './helpers.mjs'

const PLAN_VERSION = 'plan-1'
const SCOPE = '只调整 src/index.js 的入口装配'
const HUB_BINDING = Object.freeze({ sessionId: 'hub-start-guard', boundAt: '2026-01-01T00:00:00.000Z' })

/** 已批准 + 已绑定 + 已通过 L2 preflight，拿到 canonical start binding。 */
async function startHarness(t, { git = null } = {}) {
  const capabilities = createUserActionCapabilities()
  const h = createHarness(t, { userActionResolver: capabilities.resolver, ...(git ? { git } : {}) })
  const reviewed = await driveToReviewed(h)
  const taskId = reviewed.id
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[taskId] = { ...HUB_BINDING }
  })
  const state = await h.store.read()
  const planBinding = canonicalPlanBinding(state.tasks[taskId], { scopeSummary: SCOPE })
  await capabilities.runGranted(
    planBinding,
    async (actionId) => {
      await h.service.approvePlan(taskId, { planVersion: PLAN_VERSION, scopeSummary: SCOPE, actionId })
    },
    { hubSessionId: HUB_BINDING.sessionId },
  )
  const preflight = await h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING })
  return { h, capabilities, taskId, startBinding: preflight.binding }
}

/** 模拟未来卡片的 runGranted(ALS) 内调用 service.startImplementation。 */
async function startControlled(ctx, { input = {}, options, hubSessionId = HUB_BINDING.sessionId } = {}) {
  const { h, capabilities, taskId, startBinding } = ctx
  let result = null
  let actionId = null
  await capabilities.runGranted(
    startBinding,
    async (grantedActionId) => {
      actionId = grantedActionId
      result = await h.service.startImplementation(
        taskId,
        input,
        options ?? { expectedHubBinding: HUB_BINDING, expectedStartBinding: startBinding, actionId: grantedActionId },
      )
    },
    { hubSessionId },
  )
  return { result, actionId }
}

function spyStore(h) {
  const mutations = []
  const original = h.store.mutate.bind(h.store)
  h.store.mutate = (...args) => {
    mutations.push(args)
    return original(...args)
  }
  return { mutations }
}

function gatewayCallCounts(h) {
  return { create: h.gateway.calls.create.length, prompt: h.gateway.calls.prompt.length }
}

function assertNoGatewayGrowth(h, before) {
  assert.equal(h.gateway.calls.create.length, before.create, '失败路径不得创建实施会话')
  assert.equal(h.gateway.calls.prompt.length, before.prompt, '失败路径不得投递提示')
}

function ensureCalls(git) {
  return git.calls.filter((call) => call.op === 'ensureWorktree')
}

test('受控成功：首写后 accepted/started，冻结 baseCommit，事实完整且不泄漏 actionId', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, startBinding } = ctx
  const { mutations } = spyStore(h)
  const gatewayBefore = gatewayCallCounts(h)
  const { result, actionId } = await startControlled(ctx)
  assert.ok(actionId, 'runGranted 必须生成 actionId')
  assert.equal(result.accepted, true)
  assert.equal(result.started, true)
  assert.equal(result.outcome, 'implementation_started')
  assert.equal(JSON.stringify(result).includes(actionId), false, 'actionId 不得出现在返回结果')

  const state = await h.store.read()
  const task = state.tasks[taskId]
  assert.ok(task.worktree, '必须记录 worktree 事实')
  assert.ok(task.implementation, '必须由真实 implementation fact 推导 started')
  const attempt = Object.values(state.attempts).find((item) => item.kind === 'implementation')
  assert.ok(attempt)
  assert.equal(attempt.status, 'running')
  assert.equal(attempt.approvalId, startBinding.approvalId)
  assert.equal(attempt.planVersion, startBinding.planVersion)

  const ensures = ensureCalls(h.git)
  assert.equal(ensures.length, 1, '成功路径只 ensure 一次')
  assert.equal(ensures[0].baseCommit, startBinding.baseline.headCommit, 'ensure 必须使用冻结 headCommit')
  assert.ok(mutations.length >= 2, '首写 + 后续事实写入')
  assert.equal(h.gateway.calls.create.length, gatewayBefore.create + 1)
  assert.equal(h.gateway.calls.prompt.length, gatewayBefore.prompt + 1)
  assert.deepEqual(state.hubBindings[taskId], HUB_BINDING, '成功路径不得改写归属')
})

test('legacy 回归：省略 options 保持原行为（无 accepted/started 字段）', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, startBinding } = ctx
  const result = await h.service.startImplementation(taskId, { planVersion: PLAN_VERSION })
  assert.equal(result.outcome, 'implementation_started')
  assert.equal(result.accepted, undefined, 'legacy 不新增受控字段')
  assert.equal(result.started, undefined)
  assert.equal(ensureCalls(h.git).length, 1)
  const state = await h.store.read()
  assert.ok(state.tasks[taskId].implementation)
  assert.equal(state.tasks[taskId].baseline.headCommit, startBinding.baseline.headCommit)
})

test('受控 options 非法：null/{}/缺任一 expected/未知字段全部 fail closed 且零副作用', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, startBinding } = ctx
  const { mutations } = spyStore(h)
  const gatewayBefore = gatewayCallCounts(h)
  const gitBefore = h.git.calls.length
  const cases = [
    ['null options', null],
    ['empty options', {}],
    ['missing expectedStartBinding', { expectedHubBinding: HUB_BINDING, actionId: 'a' }],
    ['missing expectedHubBinding', { expectedStartBinding: startBinding, actionId: 'a' }],
    ['missing actionId', { expectedHubBinding: HUB_BINDING, expectedStartBinding: startBinding }],
    ['explicit null expectedHubBinding', { expectedHubBinding: null, expectedStartBinding: startBinding, actionId: 'a' }],
    ['unknown option field', { expectedHubBinding: HUB_BINDING, expectedStartBinding: startBinding, actionId: 'a', extra: true }],
  ]
  for (const [label, options] of cases) {
    const result = await h.service.startImplementation(taskId, {}, options)
    assert.equal(result.accepted, false, `${label} 必须 accepted:false`)
    assert.equal(result.started, false)
    assert.equal(result.error?.code, 'implementation/controlled-options-invalid', `${label} 错误码不匹配`)
  }
  assert.equal(mutations.length, 0)
  assert.equal(h.git.calls.length, gitBefore, 'options 非法不得 inspect')
  assertNoGatewayGrowth(h, gatewayBefore)
})

test('受控 input 覆盖参数拒绝：baselinePolicy/planVersion/workspace 等不得默许', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, startBinding } = ctx
  const { mutations } = spyStore(h)
  const gitBefore = h.git.calls.length
  for (const input of [
    { baselinePolicy: 'head-only' },
    { planVersion: PLAN_VERSION },
    { workspace: h.workspace },
    { scopeSummary: '扩大范围' },
  ]) {
    const result = await h.service.startImplementation(taskId, input, {
      expectedHubBinding: HUB_BINDING,
      expectedStartBinding: startBinding,
      actionId: 'not-consumed',
    })
    assert.equal(result.accepted, false)
    assert.equal(result.error?.code, 'implementation/controlled-input-invalid')
  }
  assert.equal(mutations.length, 0)
  assert.equal(h.git.calls.length, gitBefore)
})

test('consume 返回 binding 不匹配：拒绝且零写零 ensure', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, capabilities, startBinding } = ctx
  const { mutations } = spyStore(h)
  const gatewayBefore = gatewayCallCounts(h)
  const gitBefore = h.git.calls.length
  const tampered = structuredClone(startBinding)
  tampered.baseline.headCommit = 'tampered-head'
  let result = null
  // 用真实 runGranted 的 actionId，但把被篡改的 binding 作为 expected 传入：消费端必须拒绝。
  await capabilities.runGranted(
    startBinding,
    async (actionId) => {
      result = await h.service.startImplementation(taskId, {}, {
        expectedHubBinding: HUB_BINDING,
        expectedStartBinding: tampered,
        actionId,
      })
    },
    { hubSessionId: HUB_BINDING.sessionId },
  )
  assert.equal(result.accepted, false)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'implementation/start-binding-mismatch')
  assert.equal(mutations.length, 0)
  assert.equal(ensureCalls(h.git).length, 0)
  assert.equal(h.git.calls.length, gitBefore, 'consume 失败必须在 git.inspect 之前')
  assertNoGatewayGrowth(h, gatewayBefore)
})

test('consume 的 hubSessionId 与 expectedHubBinding 不一致：拒绝且零写', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, startBinding } = ctx
  const { mutations } = spyStore(h)
  const { result } = await startControlled(ctx, { hubSessionId: 'another-hub-session' })
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'hub/binding-changed')
  assert.equal(mutations.length, 0)
  assert.equal(ensureCalls(h.git).length, 0)
})

test('live baseline 漂移（HEAD 变化）拒绝且零写零 ensure', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  h.git.behavior.headCommit = 'base-commit-2'
  const { mutations } = spyStore(h)
  const gatewayBefore = gatewayCallCounts(h)
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'implementation/baseline-changed')
  assert.equal(mutations.length, 0)
  assert.equal(ensureCalls(h.git).length, 0)
  assertNoGatewayGrowth(h, gatewayBefore)
})

test('live 基线 dirty：baseline-confirmation-required，零写零 ensure（不写 legacy baseline pending）', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  h.git.behavior.dirty = true
  const { mutations } = spyStore(h)
  const before = JSON.stringify(await h.store.read())
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'implementation/baseline-confirmation-required')
  assert.equal(mutations.length, 0)
  assert.equal(ensureCalls(h.git).length, 0)
  assert.equal(JSON.stringify(await h.store.read()), before)
})

test('consume 后 owner 被接管：首写 guard 拒绝 accepted:false，零 attempt/零 ensure/不覆盖新 owner', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, capabilities, startBinding } = ctx
  const originalConsume = capabilities.resolver.consume.bind(capabilities.resolver)
  capabilities.resolver.consume = async (request) => {
    const consumed = await originalConsume(request)
    if (consumed.ok) {
      await h.store.mutate((draft) => {
        draft.hubBindings[taskId] = { sessionId: 'hub-other', boundAt: 'other-bound-at' }
      })
    }
    return consumed
  }
  const { mutations } = spyStore(h)
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'hub/binding-changed')
  assert.equal(ensureCalls(h.git).length, 0)
  const state = await h.store.read()
  assert.equal(Object.values(state.attempts).some((item) => item.kind === 'implementation'), false, '不得创建实施 attempt')
  assert.equal(state.tasks[taskId].worktree ?? null, null)
  assert.equal(state.tasks[taskId].implementation ?? null, null)
  assert.deepEqual(state.hubBindings[taskId], { sessionId: 'hub-other', boundAt: 'other-bound-at' }, '不得覆盖新 owner')
  assert.equal(mutations.length, 1, '只有测试注入的接管写')
})

test('consume 后 plan 推进：首写重验拒绝 accepted:false，零 attempt/零 ensure', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, capabilities } = ctx
  const originalConsume = capabilities.resolver.consume.bind(capabilities.resolver)
  capabilities.resolver.consume = async (request) => {
    const consumed = await originalConsume(request)
    if (consumed.ok) {
      await h.store.mutate((draft) => {
        draft.tasks[taskId].plan.version = 'plan-2'
      })
    }
    return consumed
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, false)
  assert.equal(result.started, false)
  assert.ok(
    ['implementation/approval-expired', 'implementation/state-changed'].includes(result.error?.code),
    `意外错误码：${result.error?.code}`,
  )
  const state = await h.store.read()
  assert.equal(Object.values(state.attempts).some((item) => item.kind === 'implementation'), false)
  assert.equal(ensureCalls(h.git).length, 0)
})

test('consume 后 stop 栅栏：拒绝 accepted:false，零 attempt/零 ensure', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, capabilities } = ctx
  const originalConsume = capabilities.resolver.consume.bind(capabilities.resolver)
  capabilities.resolver.consume = async (request) => {
    const consumed = await originalConsume(request)
    if (consumed.ok) {
      await h.store.mutate((draft) => {
        draft.tasks[taskId].stop = { fence: true, status: 'stopping', stopEpoch: 1 }
      })
    }
    return consumed
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'task-stopping')
  const state = await h.store.read()
  assert.equal(Object.values(state.attempts).some((item) => item.kind === 'implementation'), false)
  assert.equal(ensureCalls(h.git).length, 0)
})

test('首写 persist 失败：accepted:false、零 attempt、零 ensure、零 gateway', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const originalMutate = h.store.mutate.bind(h.store)
  let shouldFail = true
  h.store.mutate = async (...args) => {
    if (shouldFail) {
      shouldFail = false
      throw new Error('disk full')
    }
    return originalMutate(...args)
  }
  const gatewayBefore = gatewayCallCounts(h)
  const before = JSON.stringify(await h.store.read())
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, false)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'implementation/first-write-failed')
  assert.equal(JSON.stringify(await h.store.read()), before, '首写失败不得留下任何事实')
  assert.equal(ensureCalls(h.git).length, 0)
  assertNoGatewayGrowth(h, gatewayBefore)
})

test('并发两个受控 start：仅一个被接纳，另一个零写拒绝', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, startBinding } = ctx
  // 绕过 ALS 的单次 pending 限制：两个独立已消费动作，服务端并发竞争首写。
  h.service.implementation.userActionResolver = {
    async consume({ binding }) {
      return {
        ok: true,
        actor: 'local-client',
        binding: structuredClone(binding),
        hubSessionId: HUB_BINDING.sessionId,
        consumedAt: new Date().toISOString(),
      }
    },
  }
  const optionsA = { expectedHubBinding: HUB_BINDING, expectedStartBinding: startBinding, actionId: 'concurrent-a' }
  const optionsB = { expectedHubBinding: HUB_BINDING, expectedStartBinding: startBinding, actionId: 'concurrent-b' }
  const [resultA, resultB] = await Promise.all([
    h.service.startImplementation(taskId, {}, optionsA),
    h.service.startImplementation(taskId, {}, optionsB),
  ])
  const acceptedCount = [resultA, resultB].filter((result) => result.accepted === true).length
  assert.equal(acceptedCount, 1, '并发 start 只能有一个被接纳')
  const rejected = [resultA, resultB].find((result) => result.accepted === false)
  assert.equal(rejected.error?.code, 'implementation-already-started')
  const state = await h.store.read()
  assert.equal(Object.values(state.attempts).filter((item) => item.kind === 'implementation').length, 1)
  assert.equal(ensureCalls(h.git).length, 1, '只允许被接纳的那一次 ensure')
})

test('首写后 ensureWorktree 失败：accepted:true / started:false，真实失败事实且无 started 假象', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  h.git.ensureWorktree = async () => {
    throw new Error('worktree failed')
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'worktree-create-failed')
  const state = await h.store.read()
  const task = state.tasks[taskId]
  assert.equal(task.worktree ?? null, null, 'ensure 失败不得写已创建事实')
  assert.equal(task.implementation ?? null, null)
  assert.equal(task.status, 'needs_attention')
})

test('首写后会话创建失败：accepted:true / started:false，worktree 事实保留', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  h.gateway.createSession = async () => {
    throw new Error('host create failed')
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'implementation-session-create-failed')
  const state = await h.store.read()
  assert.ok(state.tasks[taskId].worktree, 'worktree 已真实创建，事实保留')
  assert.equal(state.tasks[taskId].implementation ?? null, null)
  assert.equal(state.tasks[taskId].status, 'needs_attention')
})

test('prompt 返回非 boolean true 的响应：与 throw 同 unknown，不得判“明确拒绝”', async (t) => {
  const cases = [
    ['undefined', undefined],
    ['null', null],
    ['empty object', {}],
    ['accepted 字符串 false', { accepted: 'false' }],
    ['accepted 数字 0', { accepted: 0 }],
  ]
  for (const [label, response] of cases) {
    const ctx = await startHarness(t)
    const { h } = ctx
    h.gateway.prompt = async () => response
    const { result } = await startControlled(ctx)
    assert.equal(result.accepted, true, `${label}: accepted 必须 true`)
    assert.equal(result.started, false, `${label}: started 必须 false`)
    assert.equal(result.error?.code, 'implementation/delivery-unknown', `${label}: 非 true 响应必须 unknown`)
    assert.equal(result.dispatched, null, `${label}: 不得断言未派发`)
    assert.equal(result.delivery?.promptAccepted, null, `${label}: promptAccepted 必须未知`)
    assert.equal(result.delivery?.uncertain, true, `${label}: uncertain 必须 true`)
  }
})

test('outer catch 对 delivery-unknown 稳定码保留（read 失败也不改 fact-persist）', async (t) => {
  const ctx = await startHarness(t)
  const { h } = ctx
  const originalRead = h.store.read.bind(h.store)
  let failReads = false
  h.gateway.prompt = async () => {
    failReads = true
    throw new Error('delivery-unknown-read-fail')
  }
  h.store.read = async (...args) => {
    if (failReads) throw new Error('outer read failed')
    return originalRead(...args)
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.error?.code, 'implementation/delivery-unknown')
  assert.equal(result.delivery?.promptAccepted, null)
  assert.equal(result.delivery?.uncertain, true)
})

test('首写后投递失败：accepted:true / started:false，不写 implementation fact', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  h.gateway.prompt = async () => ({ accepted: false })
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'prompt-not-accepted')
  assert.equal(result.dispatched, false, '宿主明确 accepted:false 才可确定未派发')
  assert.equal(result.delivery?.promptAccepted, false)
  assert.equal(result.delivery?.uncertain, false)
  const state = await h.store.read()
  assert.ok(state.tasks[taskId].worktree)
  assert.equal(state.tasks[taskId].implementation ?? null, null)
})

test('prompt transport throw：投递事实未知，不得断言未派发', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  h.gateway.prompt = async () => {
    throw new Error('transport-token-xyz')
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.dispatched, null, 'transport throw 不能断言未派发')
  assert.equal(result.delivery?.promptAccepted, null)
  assert.equal(result.delivery?.uncertain, true)
  assert.equal(result.error?.code, 'implementation/delivery-unknown')
  assert.equal(JSON.stringify(result).includes('transport-token-xyz'), false)
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].implementation ?? null, null)
})

test('首写后 owner 被接管：不撤销已接纳事实、不覆盖新 owner，返回真实 outcome', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const originalEnsure = h.git.ensureWorktree.bind(h.git)
  h.git.ensureWorktree = async (request) => {
    const ensured = await originalEnsure(request)
    // 首写已提交后、会话创建前被另一个中枢会话接管。
    await h.store.mutate((draft) => {
      draft.hubBindings[taskId] = { sessionId: 'hub-new-owner', boundAt: 'new-bound-at' }
    })
    return ensured
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true, '已接纳命令不得回滚')
  assert.equal(result.started, true)
  const state = await h.store.read()
  assert.deepEqual(state.hubBindings[taskId], { sessionId: 'hub-new-owner', boundAt: 'new-bound-at' })
  assert.ok(state.tasks[taskId].implementation, 'implementation 事实必须保留')
  assert.ok(state.tasks[taskId].worktree)
  assert.equal(Object.values(state.attempts).some((item) => item.kind === 'implementation'), true)
})

test('hub-service 受控参数非法：先透传 impl 校验，不在读取前路由/read', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  let reads = 0
  const originalRead = h.store.read.bind(h.store)
  h.store.read = async (...args) => {
    reads += 1
    return originalRead(...args)
  }
  const result = await h.service.startImplementation(taskId, {}, null)
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'implementation/controlled-options-invalid')
  assert.equal(reads, 0, '非法参数必须在任何 store.read 前拒绝')
})

test('hub-service task view 读取失败不得丢失 accepted/started 事实', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const original = h.service.implementation.startImplementation.bind(h.service.implementation)
  h.service.implementation.startImplementation = async () => ({
    accepted: true,
    started: true,
    outcome: 'implementation_started',
    taskId,
  })
  const originalRead = h.store.read.bind(h.store)
  h.store.read = async () => {
    throw new Error('task view read failed')
  }
  try {
    const result = await h.service.startImplementation(taskId, {}, {
      expectedHubBinding: HUB_BINDING,
      expectedStartBinding: ctx.startBinding,
      actionId: 'stub-action',
    })
    assert.equal(result.accepted, true)
    assert.equal(result.started, true)
    assert.equal(result.task, null)
    assert.equal(result.taskViewUnavailable, true)
  } finally {
    h.service.implementation.startImplementation = original
    h.store.read = originalRead
  }
})

test('首写后 stop（ensure 后）：accepted 保留但不得继续新派发、不写 implementation', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const originalEnsure = h.git.ensureWorktree.bind(h.git)
  h.git.ensureWorktree = async (request) => {
    const ensured = await originalEnsure(request)
    await h.store.mutate((draft) => {
      draft.tasks[taskId].stop = { fence: true, status: 'stopping', stopEpoch: 1 }
    })
    return ensured
  }
  const gatewayBefore = gatewayCallCounts(h)
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true, '首写已提交，accepted 必须保留')
  assert.equal(result.started, false)
  assert.equal(result.outcome, 'dispatch_blocked_by_stop')
  assertNoGatewayGrowth(h, gatewayBefore)
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].implementation ?? null, null)
})

test('首写后 stop（会话创建后、投递前）：不投递实施提示', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const originalCreate = h.gateway.createSession.bind(h.gateway)
  h.gateway.createSession = async (request) => {
    const created = await originalCreate(request)
    await h.store.mutate((draft) => {
      draft.tasks[taskId].stop = { fence: true, status: 'stopping', stopEpoch: 1 }
    })
    return created
  }
  const gatewayBefore = gatewayCallCounts(h)
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.outcome, 'dispatch_blocked_by_stop')
  assert.equal(h.gateway.calls.prompt.length, gatewayBefore.prompt, '停止后不得投递实施提示')
  assert.equal(result.delivery?.promptAccepted, false, 'prompt 前 stop 可确定未派发')
})

test('sandbox 未确认：accepted:true、worktree/session 事实保留、started:false', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const originalCreate = h.gateway.createSession.bind(h.gateway)
  h.gateway.createSession = async (request) => {
    const created = await originalCreate(request)
    return { ...created, sandboxEnforced: false }
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'implementation-sandbox-not-enforced')
  const state = await h.store.read()
  assert.ok(state.tasks[taskId].worktree, 'worktree 事实保留')
  assert.equal(state.tasks[taskId].implementation ?? null, null)
  const attempt = Object.values(state.attempts).find((item) => item.kind === 'implementation')
  assert.ok(attempt.sessionId, '会话身份事实保留')
})

test('受控错误清洗：resolver 抛错含 token 不得透出', async (t) => {
  const ctx = await startHarness(t)
  const { h, capabilities } = ctx
  const originalConsume = capabilities.resolver.consume.bind(capabilities.resolver)
  capabilities.resolver.consume = async () => {
    throw new Error('secret-token-abc-123')
  }
  const { mutations } = spyStore(h)
  const { result } = await startControlled(ctx)
  capabilities.resolver.consume = originalConsume
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'implementation/start-consume-failed')
  assert.equal(JSON.stringify(result).includes('secret-token-abc-123'), false)
  assert.equal(mutations.length, 0)
})

test('受控错误清洗：首写持久化抛错含 token 不得透出', async (t) => {
  const ctx = await startHarness(t)
  const { h } = ctx
  const originalMutate = h.store.mutate.bind(h.store)
  let fail = true
  h.store.mutate = async (...args) => {
    if (fail) {
      fail = false
      throw new Error('persist-token-xyz-456')
    }
    return originalMutate(...args)
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'implementation/first-write-failed')
  assert.equal(JSON.stringify(result).includes('persist-token-xyz-456'), false)
})

test('受控错误清洗：ensureWorktree 抛错含 token 不得透出', async (t) => {
  const ctx = await startHarness(t)
  const { h } = ctx
  h.git.ensureWorktree = async () => {
    throw new Error('ensure-token-999')
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'worktree-create-failed')
  assert.equal(JSON.stringify(result).includes('ensure-token-999'), false)
})

test('pending delivery 落盘期间 stop 生效：0 prompt，accepted:true/started:false', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, startBinding } = ctx
  const originalMutate = h.store.mutate.bind(h.store)
  let injected = false
  h.store.mutate = (mutator) =>
    originalMutate((draft) => {
      const probe = structuredClone(draft)
      mutator(probe)
      const hasPending = Object.values(probe.attempts ?? {}).some(
        (attempt) => attempt?.promptDelivery?.status === 'pending',
      )
      if (hasPending && !injected) {
        injected = true
        draft.tasks[taskId].stop = { fence: true, status: 'stopping', stopEpoch: 1 }
      }
      return mutator(draft)
    })
  const gatewayBefore = gatewayCallCounts(h)
  let result = null
  await ctx.capabilities.runGranted(
    startBinding,
    async (actionId) => {
      result = await h.service.startImplementation(taskId, {}, {
        expectedHubBinding: HUB_BINDING,
        expectedStartBinding: startBinding,
        actionId,
      })
    },
    { hubSessionId: HUB_BINDING.sessionId },
  )
  assert.equal(result.accepted, true, '首写已提交，accepted 必须保留')
  assert.equal(result.started, false)
  assert.equal(result.outcome, 'dispatch_blocked_by_stop')
  assert.equal(h.gateway.calls.prompt.length, gatewayBefore.prompt, 'pending 检查期间 stop 后不得 prompt')
})

test('pending delivery commit 后、prompt 前 stop：临近 prompt 的 read 必须拦截', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId, startBinding } = ctx
  const originalMutate = h.store.mutate.bind(h.store)
  const originalRead = h.store.read.bind(h.store)
  let pendingCommitted = false
  let injected = false
  h.store.mutate = (mutator) =>
    originalMutate((draft) => {
      const result = mutator(draft)
      if (Object.values(draft.attempts ?? {}).some((attempt) => attempt?.promptDelivery?.status === 'pending')) {
        pendingCommitted = true
      }
      return result
    })
  h.store.read = async (...args) => {
    if (pendingCommitted && !injected) {
      injected = true
      await originalMutate((draft) => {
        draft.tasks[taskId].stop = { fence: true, status: 'stopping', stopEpoch: 1 }
      })
    }
    return originalRead(...args)
  }
  const gatewayBefore = gatewayCallCounts(h)
  let result = null
  await ctx.capabilities.runGranted(
    startBinding,
    async (actionId) => {
      result = await h.service.startImplementation(taskId, {}, {
        expectedHubBinding: HUB_BINDING,
        expectedStartBinding: startBinding,
        actionId,
      })
    },
    { hubSessionId: HUB_BINDING.sessionId },
  )
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.outcome, 'dispatch_blocked_by_stop')
  assert.equal(h.gateway.calls.prompt.length, gatewayBefore.prompt, 'prompt 前 read 检查必须拦截已生效 stop')
})

test('受控尾部 read 失败：promptAccepted=null、uncertain=true，不得声称未派发', async (t) => {
  const ctx = await startHarness(t)
  const { h } = ctx
  const originalRead = h.store.read.bind(h.store)
  let failReads = false
  h.gateway.prompt = async () => {
    failReads = true
    throw new Error('transport-tail-unknown')
  }
  h.store.read = async (...args) => {
    if (failReads) throw new Error('tail read failed')
    return originalRead(...args)
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'implementation/delivery-unknown')
  assert.equal(result.delivery?.promptAccepted, null, '无法读取时必须是未知，而不是 false')
  assert.equal(result.delivery?.uncertain, true)
  assert.equal(result.dispatched, null)
})

test('最终 fact 落盘失败且再次 read 也失败：必须保留已知 dispatched 事实', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const originalMutate = h.store.mutate.bind(h.store)
  const originalRead = h.store.read.bind(h.store)
  let finalFailed = false
  h.store.mutate = (mutator) =>
    originalMutate((draft) => {
      const result = mutator(draft)
      if (!finalFailed && draft.tasks[taskId]?.implementation) {
        finalFailed = true
        throw new Error('final-fact-token-read-fail')
      }
      return result
    })
  h.store.read = async (...args) => {
    if (finalFailed) throw new Error('post-fact read failed')
    return originalRead(...args)
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.dispatched, true, '已接纳的 prompt 事实必须随错误传递出来')
  assert.equal(result.delivery?.uncertain, true)
  assert.equal(result.error?.code, 'implementation-fact-persist-failed')
})

test('R1 最终 fact 抛 frozen/primitive/null 且再次 read 失败：必须保留 promptAccepted:true', async (t) => {
  const cases = [
    ['frozen Error', Object.freeze(new Error('frozen-token-111'))],
    ['primitive string', 'primitive-token-222'],
    ['null', null],
  ]
  for (const [label, thrown] of cases) {
    const ctx = await startHarness(t)
    const { h, taskId } = ctx
    const originalMutate = h.store.mutate.bind(h.store)
    const originalRead = h.store.read.bind(h.store)
    let finalFailed = false
    h.store.mutate = (mutator) =>
      originalMutate((draft) => {
        const result = mutator(draft)
        if (!finalFailed && draft.tasks[taskId]?.implementation) {
          finalFailed = true
          throw thrown
        }
        return result
      })
    h.store.read = async (...args) => {
      if (finalFailed) throw new Error('post-fact read failed')
      return originalRead(...args)
    }
    const { result } = await startControlled(ctx)
    assert.equal(result.accepted, true, `${label}: accepted 必须 true`)
    assert.equal(result.started, false, `${label}: started 必须 false`)
    assert.equal(result.dispatched, true, `${label}: 已知提示已接纳必须 true`)
    assert.equal(result.delivery?.promptAccepted, true, `${label}: promptAccepted 必须保留 true`)
    assert.equal(result.delivery?.uncertain, true)
    assert.equal(result.error?.code, 'implementation-fact-persist-failed')
    assert.equal(JSON.stringify(result).includes('token-'), false, `${label}: 原始 cause/token 不得序列化`)
  }
})

test('R3 外层 catch 未知投递事实：promptAccepted=null/uncertain true，不得 false', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const originalMutate = h.store.mutate.bind(h.store)
  const originalRead = h.store.read.bind(h.store)
  let pendingCommitted = false
  let failReads = false
  h.store.mutate = (mutator) =>
    originalMutate((draft) => {
      const result = mutator(draft)
      if (Object.values(draft.attempts ?? {}).some((attempt) => attempt?.promptDelivery?.status === 'pending')) {
        pendingCommitted = true
      }
      return result
    })
  h.store.read = async (...args) => {
    if (pendingCommitted) failReads = true
    if (failReads) throw new Error('unknown-read-failure')
    return originalRead(...args)
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.delivery?.promptAccepted, null, '未知事实不能写成 false')
  assert.equal(result.delivery?.uncertain, true)
  assert.equal(result.dispatched, null, '未知事实不能声称未派发')
})

test('R2 首写 caught error.code 含 secret 不得原样泄漏', async (t) => {
  const ctx = await startHarness(t)
  const { h } = ctx
  const originalMutate = h.store.mutate.bind(h.store)
  let fail = true
  h.store.mutate = async (...args) => {
    if (fail) {
      fail = false
      const error = new Error('host-internal-detail')
      error.code = 'secret-code-token-A'
      throw error
    }
    return originalMutate(...args)
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, false)
  assert.equal(result.error?.code, 'implementation/first-write-failed')
  assert.equal(JSON.stringify(result).includes('secret-code-token-A'), false)
  assert.equal(JSON.stringify(result).includes('host-internal-detail'), false)
})

test('R2 终态分支 caught error.code 含 secret 不得原样泄漏', async (t) => {
  const ctx = await startHarness(t)
  const { h } = ctx
  h.git.ensureWorktree = async () => {
    const error = new Error('terminal-internal-detail')
    error.code = 'secret-terminal-token-B'
    throw error
  }
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true)
  assert.equal(result.started, false)
  assert.equal(result.error?.code, 'worktree-create-failed')
  assert.equal(JSON.stringify(result).includes('secret-terminal-token-B'), false)
  assert.equal(JSON.stringify(result).includes('terminal-internal-detail'), false)
})

test('投递已被宿主接纳但最终 implementation fact 落盘失败：accepted:true/started:false，诚实标记 uncertain', async (t) => {
  const ctx = await startHarness(t)
  const { h, taskId } = ctx
  const originalMutate = h.store.mutate.bind(h.store)
  let failedFinal = false
  h.store.mutate = (mutator) =>
    originalMutate((draft) => {
      const result = mutator(draft)
      if (!failedFinal && draft.tasks[taskId]?.implementation) {
        failedFinal = true
        throw new Error('final-fact-token-789')
      }
      return result
    })
  const { result } = await startControlled(ctx)
  assert.equal(result.accepted, true, '首写/投递已发生，不能声称零副作用')
  assert.equal(result.started, false, 'started 只能来自持久 implementation fact')
  assert.equal(result.dispatched, true, '必须诚实标记提示已被接纳')
  assert.equal(result.delivery?.uncertain, true)
  assert.equal(result.error?.code, 'implementation-fact-persist-failed')
  assert.equal(JSON.stringify(result).includes('final-fact-token-789'), false)
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].implementation ?? null, null)
  const attempt = Object.values(state.attempts).find((item) => item.kind === 'implementation')
  assert.equal(attempt.promptDelivery?.status, 'accepted', '投递可恢复事实必须保留')
})
