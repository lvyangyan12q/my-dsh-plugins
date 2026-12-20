/**
 * L2 只读开始实施预检（task-50）。
 *
 * 接缝：`CentralAgentService.inspectImplementationBaseline(taskId, options)`（hub-service 透传
 * 到 implementation-service）。只读：不 store.mutate、不 ensureWorktree、不调用 gateway；
 * options.expectedHubBinding 必填（省略/undefined/null/{} 都拒绝）；用真实批准 digest 生成
 * start binding；inspect 后再次 read 核对归属与绑定。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actionBindingDigest, canonicalPlanBinding, planContentDigest } from '../src/approval.js'
import { createFakeGit, createUserActionResolver } from './fake-git.mjs'
import { createHarness, driveToReviewed } from './helpers.mjs'

const PLAN_VERSION = 'plan-1'
const SCOPE = '只调整 src/index.js 的入口装配'
const HUB_BINDING = Object.freeze({ sessionId: 'hub-preflight', boundAt: '2026-01-01T00:00:00.000Z' })
const ACTION_ID = 'preflight-action-1'

/** 已批准 + 已绑定 + 默认 clean git 的预检夹具。 */
async function approvedHarness(t, { git = null } = {}) {
  const resolver = createUserActionResolver({ capabilities: true })
  const h = createHarness(t, { userActionResolver: resolver, ...(git ? { git } : {}) })
  const reviewed = await driveToReviewed(h)
  const taskId = reviewed.id
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[taskId] = { ...HUB_BINDING }
  })
  resolver.register(ACTION_ID, { taskId, kind: 'plan-approval', hubSessionId: HUB_BINDING.sessionId })
  const approved = await h.service.approvePlan(taskId, { planVersion: PLAN_VERSION, scopeSummary: SCOPE, actionId: ACTION_ID })
  assert.equal(approved.outcome, 'approved')
  return { h, taskId, resolver }
}

function spyStore(h) {
  const mutations = []
  const reads = []
  const originalMutate = h.store.mutate.bind(h.store)
  const originalRead = h.store.read.bind(h.store)
  h.store.mutate = (...args) => {
    mutations.push(args)
    return originalMutate(...args)
  }
  h.store.read = (...args) => {
    reads.push(args)
    return originalRead(...args)
  }
  return { mutations, reads }
}

async function assertRejectsCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `期望错误码 ${code}，实际 ${error.code}：${error.message}`)
    return true
  })
}

function assertNoSideEffects(h, { mutations = null, gatewayCallsBefore = null, gitCallsBefore = null } = {}) {
  if (mutations) assert.equal(mutations.length, 0, '预检不得 store.mutate')
  if (gitCallsBefore !== null) {
    const calls = h.git.calls.slice(gitCallsBefore)
    assert.ok(calls.every((call) => call.op === 'inspect'), `预检只允许 git.inspect，实际 ${JSON.stringify(calls.map((c) => c.op))}`)
    assert.ok(!calls.some((call) => call.op === 'ensureWorktree'), '预检不得 ensureWorktree')
  }
  if (gatewayCallsBefore) {
    assert.equal(h.gateway.calls.create.length, gatewayCallsBefore.create, '预检不得创建会话')
    assert.equal(h.gateway.calls.prompt.length, gatewayCallsBefore.prompt, '预检不得投递提示')
  }
}

test('成功预检：返回绑定/事实、使用真实批准与 plan digest，零写零 ensure 零 gateway', async (t) => {
  const { h, taskId } = await approvedHarness(t)
  const state = await h.store.read()
  const rawTask = state.tasks[taskId]
  const approval = state.approvals[rawTask.activeApprovalId]
  const expectedPlanDigest = planContentDigest(rawTask)
  const expectedApprovalDigest = actionBindingDigest(
    canonicalPlanBinding(rawTask, { workspaces: approval.workspaces, scopeSummary: approval.scopeSummary }),
  )
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  const gatewayCallsBefore = { create: h.gateway.calls.create.length, prompt: h.gateway.calls.prompt.length }
  const before = JSON.stringify(await h.store.read())

  const result = await h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING })

  assert.ok(result.binding, '必须返回冻结 start binding')
  assert.ok(result.facts, '必须返回供卡片使用的事实')
  const { binding, facts } = result
  assert.equal(binding.kind, 'implementation-start')
  assert.equal(binding.taskId, taskId)
  assert.equal(binding.approvalId, rawTask.activeApprovalId)
  assert.equal(binding.planVersion, PLAN_VERSION)
  assert.equal(binding.planDigest, expectedPlanDigest, 'planDigest 必须来自真实 plan 内容')
  assert.equal(binding.approvalSource.kind, 'user-action')
  assert.equal(binding.approvalSource.consumption, 'capability')
  assert.equal(binding.approvalSource.bindingDigest, expectedApprovalDigest, 'approval digest 必须按真实批准复算')
  assert.equal(binding.approvalSource.hubSessionId, HUB_BINDING.sessionId)
  assert.deepEqual(binding.workspaces, [h.workspace])
  assert.deepEqual(binding.subtaskIds, [])
  assert.equal(binding.scopeSummary, SCOPE)
  assert.deepEqual(binding.baseline, {
    repoRoot: h.workspace,
    branch: 'main',
    headCommit: 'base-commit-1',
    dirty: false,
  })

  assert.equal(facts.taskId, taskId)
  assert.equal(facts.approvalId, rawTask.activeApprovalId)
  assert.equal(facts.planVersion, PLAN_VERSION)
  assert.equal(facts.status, 'approved')
  assert.deepEqual(facts.baseline, binding.baseline)
  assert.deepEqual(facts.workspaces, binding.workspaces)

  assert.equal(mutations.length, 0, '预检不得写 store')
  assertNoSideEffects(h, { mutations, gatewayCallsBefore, gitCallsBefore })
  assert.equal(JSON.stringify(await h.store.read()), before, '预检不得改变任何持久事实')
})

test('options/expectedHubBinding 必填：省略、undefined、null、{} 与畸形都拒绝且发生在读取前', async (t) => {
  const { h, taskId } = await approvedHarness(t)
  const { mutations, reads } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  const gatewayCallsBefore = { create: h.gateway.calls.create.length, prompt: h.gateway.calls.prompt.length }

  const cases = [
    { options: undefined, reason: '省略 options' },
    { options: null, reason: '显式 null options' },
    { options: {}, reason: '空 options' },
    { options: { expectedHubBinding: undefined }, reason: 'expectedHubBinding 显式 undefined' },
    { options: { expectedHubBinding: null }, reason: 'expectedHubBinding 显式 null' },
    { options: { expectedHubBinding: { sessionId: '' } }, reason: '畸形 expectedHubBinding' },
  ]
  for (const entry of cases) {
    await assertRejectsCode(
      h.service.inspectImplementationBaseline(taskId, entry.options),
      'hub/binding-expected-invalid',
    )
    assert.equal(reads.length, 0, `${entry.reason}：必须在读取 store 前拒绝`)
    assertNoSideEffects(h, { mutations, gatewayCallsBefore, gitCallsBefore })
  }
  assert.equal(mutations.length, 0)
})

test('未 approved 的任务拒绝且零副作用', async (t) => {
  const resolver = createUserActionResolver({ capabilities: true })
  const h = createHarness(t, { userActionResolver: resolver })
  const reviewed = await driveToReviewed(h)
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[reviewed.id] = { ...HUB_BINDING }
  })
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  const gatewayCallsBefore = { create: h.gateway.calls.create.length, prompt: h.gateway.calls.prompt.length }
  await assertRejectsCode(
    h.service.inspectImplementationBaseline(reviewed.id, { expectedHubBinding: HUB_BINDING }),
    'task-not-approved',
  )
  assertNoSideEffects(h, { mutations, gatewayCallsBefore, gitCallsBefore })
})

test('归属漂移（expectedHubBinding 不匹配）拒绝且零副作用', async (t) => {
  const { h, taskId } = await approvedHarness(t)
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, {
      expectedHubBinding: { ...HUB_BINDING, boundAt: 'different-bound-at' },
    }),
    'hub/binding-changed',
  )
  assertNoSideEffects(h, { mutations, gitCallsBefore })
})

test('批准/方案漂移（plan 版本已推进）拒绝且零副作用', async (t) => {
  const { h, taskId } = await approvedHarness(t)
  await h.store.mutate((draft) => {
    draft.tasks[taskId].plan.version = 'plan-2'
  })
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
    'implementation/approval-expired',
  )
  assertNoSideEffects(h, { mutations, gitCallsBefore })
})

test('dirty 基线拒绝且零写零 ensure（guard 路径不写 baseline pending）', async (t) => {
  const git = createFakeGit({ dirty: true })
  const { h, taskId } = await approvedHarness(t, { git })
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  const before = JSON.stringify(await h.store.read())
  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
    'implementation/baseline-confirmation-required',
  )
  assertNoSideEffects(h, { mutations, gitCallsBefore })
  assert.equal(JSON.stringify(await h.store.read()), before, 'dirty 预检必须零写')
})

test('仓库根不匹配拒绝且零副作用', async (t) => {
  const git = createFakeGit({ root: 'F:/not-the-approved-workspace' })
  const { h, taskId } = await approvedHarness(t, { git })
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
    'workspace-not-git-root',
  )
  assertNoSideEffects(h, { mutations, gitCallsBefore })
})

test('HEAD 缺失拒绝且零副作用', async (t) => {
  const git = createFakeGit({ headCommit: null })
  const { h, taskId } = await approvedHarness(t, { git })
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
    'implementation/start-binding-invalid',
  )
  assertNoSideEffects(h, { mutations, gitCallsBefore })
})

test('停止栅栏拒绝且零副作用', async (t) => {
  const { h, taskId } = await approvedHarness(t)
  await h.store.mutate((draft) => {
    draft.tasks[taskId].stop = { fence: true, status: 'stopping', stopEpoch: 1 }
  })
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
    'task-stopping',
  )
  assertNoSideEffects(h, { mutations, gitCallsBefore })
})

test('已有实施事实（worktree / implementation / implementation attempt）拒绝且零副作用', async (t) => {
  const variants = [
    {
      label: 'task.worktree',
      apply: (draft, taskId) => {
        draft.tasks[taskId].worktree = { path: 'F:/worktrees/t', branch: 'task/x' }
      },
    },
    {
      label: 'task.implementation',
      apply: (draft, taskId) => {
        draft.tasks[taskId].implementation = { attemptId: 'impl-1' }
      },
    },
    {
      label: 'implementation attempt',
      apply: (draft, taskId) => {
        draft.attempts['impl-1'] = { id: 'impl-1', taskId, kind: 'implementation', status: 'running' }
      },
    },
  ]
  for (const variant of variants) {
    const { h, taskId } = await approvedHarness(t)
    await h.store.mutate((draft) => variant.apply(draft, taskId))
    const { mutations } = spyStore(h)
    const gitCallsBefore = h.git.calls.length
    await assertRejectsCode(
      h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
      'implementation-already-started',
    )
    assertNoSideEffects(h, { mutations, gitCallsBefore })
  }
})

test('cross-workspace 任务拒绝且零副作用', async (t) => {
  const { h, taskId } = await approvedHarness(t)
  await h.store.mutate((draft) => {
    draft.tasks[taskId].kind = 'cross-workspace'
  })
  const { mutations } = spyStore(h)
  const gitCallsBefore = h.git.calls.length
  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
    'cross-workspace-start-unsupported',
  )
  assertNoSideEffects(h, { mutations, gitCallsBefore })
})

test('inspect 后再次 read 核对归属：等待期间被接管拒绝', async (t) => {
  const resolver = createUserActionResolver({ capabilities: true })
  let h
  let taskId
  const raceGit = {
    calls: [],
    async inspect(repoPath) {
      this.calls.push({ op: 'inspect', repoPath })
      // 模拟 await 窗口：inspect 期间任务被另一个中枢会话接管。
      await h.store.mutate((draft) => {
        draft.hubBindings[taskId] = { sessionId: 'hub-other', boundAt: 'other-bound-at' }
      })
      return { isGit: true, root: repoPath, branch: 'main', headCommit: 'base-commit-1', dirty: false }
    },
    async ensureWorktree() {
      this.calls.push({ op: 'ensureWorktree' })
      throw new Error('preflight 不得 ensureWorktree')
    },
  }
  h = createHarness(t, { userActionResolver: resolver, git: raceGit })
  const reviewed = await driveToReviewed(h)
  taskId = reviewed.id
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[taskId] = { ...HUB_BINDING }
  })
  resolver.register(ACTION_ID, { taskId, kind: 'plan-approval', hubSessionId: HUB_BINDING.sessionId })
  await h.service.approvePlan(taskId, { planVersion: PLAN_VERSION, scopeSummary: SCOPE, actionId: ACTION_ID })
  const { mutations } = spyStore(h)

  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
    'hub/binding-changed',
  )
  assert.equal(mutations.length, 1, '只允许测试注入的接管写；预检自身零写')
  assert.ok(!raceGit.calls.some((call) => call.op === 'ensureWorktree'), '预检不得 ensureWorktree')
})

test('inspect 后再次 read 核对绑定：等待期间批准/方案变化拒绝', async (t) => {
  const resolver = createUserActionResolver({ capabilities: true })
  let h
  let taskId
  const raceGit = {
    calls: [],
    async inspect(repoPath) {
      this.calls.push({ op: 'inspect', repoPath })
      // 模拟 await 窗口：inspect 期间方案前进，旧批准仍挂在任务上。
      await h.store.mutate((draft) => {
        draft.tasks[taskId].plan.version = 'plan-2'
      })
      return { isGit: true, root: repoPath, branch: 'main', headCommit: 'base-commit-1', dirty: false }
    },
    async ensureWorktree() {
      this.calls.push({ op: 'ensureWorktree' })
      throw new Error('preflight 不得 ensureWorktree')
    },
  }
  h = createHarness(t, { userActionResolver: resolver, git: raceGit })
  const reviewed = await driveToReviewed(h)
  taskId = reviewed.id
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[taskId] = { ...HUB_BINDING }
  })
  resolver.register(ACTION_ID, { taskId, kind: 'plan-approval', hubSessionId: HUB_BINDING.sessionId })
  await h.service.approvePlan(taskId, { planVersion: PLAN_VERSION, scopeSummary: SCOPE, actionId: ACTION_ID })
  const { mutations } = spyStore(h)

  await assertRejectsCode(
    h.service.inspectImplementationBaseline(taskId, { expectedHubBinding: HUB_BINDING }),
    'implementation/approval-expired',
  )
  assert.equal(mutations.length, 1, '只允许测试注入的漂移写；预检自身零写')
  assert.ok(!raceGit.calls.some((call) => call.op === 'ensureWorktree'), '预检不得 ensureWorktree')
})
