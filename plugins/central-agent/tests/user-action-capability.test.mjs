import test from 'node:test'
import assert from 'node:assert/strict'
import { createUserActionCapabilities } from '../src/user-action-capability.js'

test('dispose revokes in-flight grants and rejects future confirmations', async () => {
  const cap = createUserActionCapabilities()
  await cap.runGranted(binding, async (actionId) => {
    cap.dispose()
    assert.equal((await cap.resolver.consume({ actionId, taskId: binding.taskId, kind: binding.kind, binding })).ok, false)
  })
  await assert.rejects(cap.runGranted(binding, async () => {}), /disposed/)
})

const binding = { taskId: 't1', kind: 'plan-approval', planVersion: 'v1', scopeSummary: 'Only A', workspaces: ['A'] }

test('private capability only consumes in its frame, once, with exact binding', async () => {
  const cap = createUserActionCapabilities()
  let leaked
  await cap.runGranted(binding, async (actionId) => {
    leaked = actionId
    const request = { actionId, taskId: binding.taskId, kind: binding.kind, binding }
    assert.equal((await cap.resolver.consume({ ...request, binding: { ...binding, scopeSummary: 'B' } })).ok, false)
    assert.equal((await cap.resolver.consume({ ...request, taskId: 't2' })).ok, false)
    const [a, b] = await Promise.all([cap.resolver.consume(request), cap.resolver.consume(request)])
    assert.equal(a.ok, true)
    assert.deepEqual(a.binding, binding)
    assert.equal(b.ok, false)
  })
  assert.equal((await cap.resolver.consume({ actionId: leaked, taskId: 't1', kind: binding.kind, binding })).ok, false)
  assert.equal((await cap.resolver.resolve({ actionId: leaked })).ok, false)
})

test('expiry and callback failure revoke confirmation; detached work cannot consume after return', async () => {
  let now = 0
  const cap = createUserActionCapabilities({ now: () => now, ttlMs: 10 })
  let late
  await cap.runGranted(binding, async (actionId) => {
    now = 10
    assert.equal((await cap.resolver.consume({ actionId, taskId: 't1', kind: binding.kind, binding })).reason, 'expired')
    late = () => cap.resolver.consume({ actionId, taskId: 't1', kind: binding.kind, binding })
  })
  assert.equal((await late()).ok, false)
  await assert.rejects(cap.runGranted(binding, () => { throw new Error('write failed') }), /write failed/)
  await cap.runGranted(binding, async () => {})
})

test('same-task concurrent confirmation rejected; different task allowed', async () => {
  const cap = createUserActionCapabilities()
  await cap.runGranted(binding, async () => {
    await assert.rejects(cap.runGranted(binding, async () => {}), /already in progress/)
    await cap.runGranted({ ...binding, taskId: 't2' }, async () => {})
  })
})

// ---------------------------------------------------------------- implementation-start kind（task-49 L1）

const startBinding = {
  kind: 'implementation-start',
  taskId: 't1',
  approvalId: 'approval-1',
  approvalSource: {
    kind: 'user-action',
    consumption: 'capability',
    bindingDigest: 'a'.repeat(64),
    hubSessionId: 'hub-session-1',
    actor: 'local-client',
    consumedAt: '2026-11-18T00:00:01Z',
  },
  planVersion: 'plan-1',
  planDigest: 'b'.repeat(64),
  workspaces: ['A'],
  subtaskIds: [],
  scopeSummary: 'Only A',
  baseline: { repoRoot: 'A', branch: 'main', headCommit: 'c'.repeat(40), dirty: false },
}

test('kind allowlist 固定为 plan-approval + implementation-start，start 保持 ALS 单次隔离', async () => {
  const cap = createUserActionCapabilities()
  assert.deepEqual(cap.kinds, ['plan-approval', 'implementation-start'])
  let leaked
  await cap.runGranted(startBinding, async (actionId) => {
    leaked = actionId
    const request = { actionId, taskId: 't1', kind: 'implementation-start', binding: startBinding }
    const [first, second] = await Promise.all([cap.resolver.consume(request), cap.resolver.consume(request)])
    assert.equal(first.ok, true)
    assert.deepEqual(first.binding, startBinding)
    assert.equal(first.hubSessionId, 'hub-session-1')
    assert.equal(second.ok, false)
    assert.equal((await cap.resolver.consume({ ...request, binding: { ...startBinding, planDigest: 'd'.repeat(64) } })).ok, false)
  }, { hubSessionId: 'hub-session-1' })
  assert.equal((await cap.resolver.consume({ actionId: leaked, taskId: 't1', kind: 'implementation-start', binding: startBinding })).ok, false)
})

test('未知 kind 与错 kind 拒绝；plan-approval 语义保持', async () => {
  const cap = createUserActionCapabilities()
  await assert.rejects(cap.runGranted({ ...startBinding, kind: 'acceptance' }, async () => {}), /unsupported/)
  await cap.runGranted(binding, async (actionId) => {
    assert.equal(
      (await cap.resolver.consume({ actionId, taskId: 't1', kind: 'acceptance', binding })).reason,
      'unsupported-kind',
    )
    assert.equal(
      (await cap.resolver.consume({ actionId, taskId: 't1', kind: 'plan-approval', binding: startBinding })).ok,
      false,
    )
    assert.equal(
      (await cap.resolver.consume({ actionId, taskId: 't1', kind: binding.kind, binding })).ok,
      true,
    )
  })
})

test('kind 隔离：同一 task 的 plan 与 start 可并存；同 kind 同 task 仍防并发', async () => {
  const cap = createUserActionCapabilities()
  await cap.runGranted(binding, async () => {
    await assert.rejects(cap.runGranted(binding, async () => {}), /already in progress/)
    await cap.runGranted(startBinding, async (actionId) => {
      const consumed = await cap.resolver.consume({
        actionId,
        taskId: startBinding.taskId,
        kind: startBinding.kind,
        binding: startBinding,
      })
      assert.equal(consumed.ok, true)
    })
  })
})

test('start 能力沿用 TTL 过期语义', async () => {
  let now = 0
  const cap = createUserActionCapabilities({ now: () => now, ttlMs: 10 })
  await cap.runGranted(startBinding, async (actionId) => {
    now = 10
    const consumed = await cap.resolver.consume({
      actionId,
      taskId: startBinding.taskId,
      kind: startBinding.kind,
      binding: startBinding,
    })
    assert.equal(consumed.ok, false)
    assert.equal(consumed.reason, 'expired')
  })
})