/**
 * task-65：结果验收的插件本地单次确认能力（纯 capability 层，不接工具/HTTP/service）。
 *
 * 约束：
 * - 独立 kind `result-acceptance`，不混入 plan-approval / implementation-start；
 * - 精确绑定 task-64 结果身份 + 中枢会话 + 绑定代次（hubBinding.sessionId/boundAt）；
 * - 只允许在 runGranted 的 ALS 帧内消费一次；超时、异会话、变更、重放拒绝；
 * - 不接受裸 actionId（resolve 永远不授予）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createResultAcceptanceCapability,
  RESULT_ACCEPTANCE_CAPABILITY_KIND,
  RESULT_ACCEPTANCE_CAPABILITY_KINDS,
} from '../src/user-action-capability.js'

const HUB_SESSION = 'hub-session-1'
const HUB_BINDING = Object.freeze({
  sessionId: HUB_SESSION,
  boundAt: '2026-11-21T00:00:00.000Z',
})

function acceptanceBinding(overrides = {}) {
  return {
    kind: RESULT_ACCEPTANCE_CAPABILITY_KIND,
    taskId: 'task-1',
    workspace: 'C:\\workspace',
    planVersion: 'plan-1',
    approvalId: 'approval-1',
    implementationAttemptId: 'attempt-impl-2',
    reviewAttemptId: 'attempt-review-2',
    reviewId: 'review-2',
    reviewRound: 2,
    reviewedAt: '2026-11-21T00:00:10.000Z',
    verdict: 'passed',
    stopEpoch: 0,
    worktree: {
      path: 'C:\\worktrees\\task-1',
      branch: 'central-agent/task-1',
      baseCommit: 'a'.repeat(40),
    },
    resultDigest: 'b'.repeat(64),
    ...overrides,
  }
}

function requestFor(actionId, binding, overrides = {}) {
  return {
    actionId,
    taskId: binding.taskId,
    kind: binding.kind,
    binding,
    hubSessionId: HUB_BINDING.sessionId,
    hubBinding: HUB_BINDING,
    ...overrides,
  }
}

test('独立 kind 只接受 result-acceptance，runGranted 内可精确消费一次', async () => {
  const cap = createResultAcceptanceCapability()
  assert.deepEqual(cap.kinds, ['result-acceptance'])
  assert.deepEqual(RESULT_ACCEPTANCE_CAPABILITY_KINDS, ['result-acceptance'])

  const binding = acceptanceBinding()
  let leaked
  await cap.runGranted(binding, async (actionId) => {
    leaked = actionId
    const first = await cap.resolver.consume(requestFor(actionId, binding))
    assert.equal(first.ok, true)
    assert.deepEqual(first.binding, binding)
    assert.equal(first.hubSessionId, HUB_SESSION)
    assert.deepEqual(first.hubBinding, HUB_BINDING)
    assert.match(first.consumedAt, /^\d{4}-\d{2}-\d{2}T/)

    const second = await cap.resolver.consume(requestFor(actionId, binding))
    assert.equal(second.ok, false)
    assert.equal(second.reason, 'already-consumed')
  }, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING })

  // runGranted 返回后能力撤销，leaked actionId 不能裸消费。
  assert.equal((await cap.resolver.consume(requestFor(leaked, binding))).ok, false)
  assert.equal((await cap.resolver.resolve({ actionId: leaked })).ok, false)
})

test('绑定身份、异会话、绑定代次、kind 任一变化都拒绝', async () => {
  const cap = createResultAcceptanceCapability()
  const binding = acceptanceBinding()

  await cap.runGranted(binding, async (actionId) => {
    const cases = [
      ['resultDigest', requestFor(actionId, acceptanceBinding({ resultDigest: 'c'.repeat(64) }))],
      ['reviewId', requestFor(actionId, acceptanceBinding({ reviewId: 'review-other' }))],
      ['worktree', requestFor(actionId, acceptanceBinding({ worktree: { ...binding.worktree, branch: 'other' } }))],
      ['taskId', requestFor(actionId, binding, { taskId: 'task-2' })],
      ['hubSessionId', requestFor(actionId, binding, { hubSessionId: 'hub-session-2' })],
      ['hubBinding.boundAt', requestFor(actionId, binding, {
        hubBinding: { ...HUB_BINDING, boundAt: '2026-11-21T00:00:01.000Z' },
      })],
      ['hubBinding.sessionId', requestFor(actionId, binding, {
        hubBinding: { ...HUB_BINDING, sessionId: 'hub-session-2' },
      })],
      ['kind', requestFor(actionId, binding, { kind: 'plan-approval' })],
    ]
    for (const [label, request] of cases) {
      const result = await cap.resolver.consume(request)
      assert.equal(result.ok, false, `${label} 必须拒绝`)
    }
    const missingHubSession = await cap.resolver.consume(requestFor(actionId, binding, { hubSessionId: null }))
    assert.equal(missingHubSession.ok, false)
    const missingHubBinding = await cap.resolver.consume(requestFor(actionId, binding, { hubBinding: null }))
    assert.equal(missingHubBinding.ok, false)
  }, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING })
})

test('超时、dispose、callback 失败都会撤销能力；detached 不能消费', async () => {
  let now = 0
  const cap = createResultAcceptanceCapability({ now: () => now, ttlMs: 10 })
  const binding = acceptanceBinding()
  let late
  await cap.runGranted(binding, async (actionId) => {
    now = 10
    const expired = await cap.resolver.consume(requestFor(actionId, binding))
    assert.equal(expired.ok, false)
    assert.equal(expired.reason, 'expired')
    late = () => cap.resolver.consume(requestFor(actionId, binding))
  }, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING })
  assert.equal((await late()).ok, false)

  await assert.rejects(
    cap.runGranted(binding, () => { throw new Error('write failed') }, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING }),
    /write failed/,
  )
  const afterFailure = createResultAcceptanceCapability()
  await afterFailure.runGranted(binding, async () => {}, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING })
  afterFailure.dispose()
  await assert.rejects(
    afterFailure.runGranted(binding, async () => {}, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING }),
    /disposed/,
  )
})

test('同任务并发确认拒绝；不同任务允许；runGranted 后 actionId 不可重放', async () => {
  const cap = createResultAcceptanceCapability()
  const binding = acceptanceBinding()
  let leaked
  await cap.runGranted(binding, async (actionId) => {
    leaked = actionId
    await assert.rejects(
      cap.runGranted(binding, async () => {}, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING }),
      /already in progress/,
    )
    await cap.runGranted(
      acceptanceBinding({ taskId: 'task-2' }),
      async (otherActionId) => {
        const consumed = await cap.resolver.consume(requestFor(otherActionId, acceptanceBinding({ taskId: 'task-2' })))
        assert.equal(consumed.ok, true)
      },
      { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING },
    )
  }, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING })
  assert.equal((await cap.resolver.consume(requestFor(leaked, binding))).ok, false)
})

test('裸 actionId 无 ALS 帧不可信；resolve 永不授予', async () => {
  const cap = createResultAcceptanceCapability()
  const binding = acceptanceBinding()
  assert.equal((await cap.resolver.consume(requestFor('forged-action', binding))).ok, false)
  assert.equal((await cap.resolver.resolve({ actionId: 'forged-action', taskId: binding.taskId, kind: binding.kind })).ok, false)
  assert.equal((await cap.resolver.consume({ actionId: '', ...requestFor('', binding) })).ok, false)
})

test('非法结果身份或缺失中枢会话/绑定代次时，runGranted 在回调前拒绝', async () => {
  const cap = createResultAcceptanceCapability()
  const invalidBindings = [
    acceptanceBinding({ kind: 'plan-approval' }),
    acceptanceBinding({ verdict: 'blocked' }),
    acceptanceBinding({ reviewId: '' }),
    acceptanceBinding({ reviewRound: 0 }),
    acceptanceBinding({ resultDigest: 'short' }),
    acceptanceBinding({ worktree: { ...acceptanceBinding().worktree, path: '' } }),
    acceptanceBinding({ stopEpoch: -1 }),
  ]
  for (const binding of invalidBindings) {
    let called = false
    await assert.rejects(
      cap.runGranted(binding, async () => { called = true }, { hubSessionId: HUB_SESSION, hubBinding: HUB_BINDING }),
      /acceptance binding|unsupported/,
    )
    assert.equal(called, false)
  }

  let called = false
  await assert.rejects(
    cap.runGranted(acceptanceBinding(), async () => { called = true }, { hubSessionId: null, hubBinding: HUB_BINDING }),
    /hub session/,
  )
  await assert.rejects(
    cap.runGranted(acceptanceBinding(), async () => { called = true }, { hubSessionId: HUB_SESSION, hubBinding: null }),
    /hub binding/,
  )
  await assert.rejects(
    cap.runGranted(acceptanceBinding(), async () => { called = true }, {
      hubSessionId: 'hub-session-2',
      hubBinding: HUB_BINDING,
    }),
    /hub session/,
  )
  assert.equal(called, false)
})

test('旧能力仍只列 plan-approval/implementation-start，且不接受 result-acceptance', async () => {
  const { createUserActionCapabilities } = await import('../src/user-action-capability.js')
  const legacy = createUserActionCapabilities()
  assert.deepEqual(legacy.kinds, ['plan-approval', 'implementation-start'])
  await assert.rejects(
    legacy.runGranted(acceptanceBinding(), async () => {}),
    /unsupported/,
  )
})
