/**
 * 接缝：真实 Host 网关的停止端口（票 13）。
 *
 * `HostSessionGateway` 把宿主 `sessionController.cancel/state/updateQueue/wait` 与
 * `ctx.jobs` / `ctx.subagents` 映射成中枢停止服务依赖的端口；这里用 fake Host 验证
 * 映射形状与错误分类，不接触真实 profile 或会话存储。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHostGateway } from '../src/host-gateway.js'
import { createFakeHost } from './fake-host.mjs'
import { createFakeClock, createFakeIds, createTempDir } from './helpers.mjs'
import { createTaskStore } from '../src/task-store.js'
import { CentralAgentService } from '../src/hub-service.js'

function gatewayHarness(t, hostOptions = {}) {
  const host = createFakeHost(hostOptions)
  const gateway = createHostGateway(host)
  t.after(() => gateway.dispose())
  return { host, gateway }
}

async function createSession(host, gateway, { cwd = process.cwd(), sessionId = 'hub-session-1' } = {}) {
  return gateway.createSession({ cwd, sessionId, title: '测试会话', sandboxMode: 'read-only' })
}

test('cancelSession 把宿主 accepted / not-found / 子会话所有权 / 传输失败映射成结构化结果', async (t) => {
  const { host, gateway } = gatewayHarness(t)
  const created = await createSession(host, gateway)

  const accepted = await gateway.cancelSession({ sessionId: created.sessionId })
  assert.deepEqual(accepted, { accepted: true })
  assert.deepEqual(host.calls.cancel.at(-1), { sessionId: created.sessionId })

  host.behavior.cancelResult = 'not-found'
  const cold = await gateway.cancelSession({ sessionId: 'cold-session' })
  assert.equal(cold.accepted, false)
  assert.equal(cold.code, 'session/not-found')

  host.behavior.cancelResult = 'subagent-owned'
  const owned = await gateway.cancelSession({ sessionId: 'child-session' })
  assert.equal(owned.accepted, false)
  assert.equal(owned.code, 'session/agent-busy')

  host.behavior.cancelResult = 'throws'
  const failed = await gateway.cancelSession({ sessionId: created.sessionId })
  assert.equal(failed.accepted, false)
  assert.equal(failed.code, 'unknown-error')
  assert.match(failed.message, /transport/)
})

test('inspectSession 映射运行状态、待处理队列（含 rpcId）与待处理宿主请求；冷会话如实返回', async (t) => {
  const { host, gateway } = gatewayHarness(t)
  const created = await createSession(host, gateway)
  host.setSessionState(created.sessionId, { running: true, pendingInput: ['approval'] })
  host.queueInput(created.sessionId, { itemId: 'queue-1', rpcId: 'task-1:followup:msg-1' })

  const live = await gateway.inspectSession({ sessionId: created.sessionId })
  assert.equal(live.supported, true)
  assert.equal(live.available, true)
  assert.equal(live.running, true)
  assert.deepEqual(live.pendingInput, ['approval'])
  assert.deepEqual(live.queue, [
    { itemId: 'queue-1', rpcId: 'task-1:followup:msg-1', placement: 'queued' },
  ])

  const cold = await gateway.inspectSession({ sessionId: 'not-attached' })
  assert.equal(cold.supported, true)
  assert.equal(cold.available, false)
  assert.equal(cold.cold, true)
  assert.equal(cold.running, false)
  assert.equal(cold.queue, null)
})

test('removePendingInput 走 updateQueue remove，已消费项返回宿主错误码', async (t) => {
  const { host, gateway } = gatewayHarness(t)
  const created = await createSession(host, gateway)
  host.queueInput(created.sessionId, { itemId: 'queue-1', rpcId: 'rpc-1' })

  const removed = await gateway.removePendingInput({ sessionId: created.sessionId, itemId: 'queue-1' })
  assert.deepEqual(removed, { accepted: true })
  assert.deepEqual(host.calls.updateQueue.at(-1), {
    sessionId: created.sessionId,
    itemId: 'queue-1',
    action: { kind: 'remove' },
  })
  assert.equal((await gateway.inspectSession({ sessionId: created.sessionId })).queue.length, 0)

  const missing = await gateway.removePendingInput({ sessionId: created.sessionId, itemId: 'queue-1' })
  assert.equal(missing.accepted, false)
  assert.equal(missing.code, 'session/queue-item-not-found')
})

test('inspectBackground 只报该会话拥有的运行中后台任务与运行中子会话，cancelBackground 处置它们', async (t) => {
  const { host, gateway } = gatewayHarness(t)
  const created = await createSession(host, gateway)
  const jobs = [
    { id: 'bash-1', owner: created.sessionId, kind: 'bash', label: 'npm test', status: 'running' },
    { id: 'bash-2', owner: created.sessionId, kind: 'bash', label: 'done', status: 'completed' },
    { id: 'bash-3', owner: 'other-session', kind: 'bash', label: 'foreign', status: 'running' },
  ]
  const descendants = [
    { kind: 'child', id: 'child-1', parentId: created.sessionId, depth: 1, activity: 'running' },
    { kind: 'child', id: 'child-2', parentId: created.sessionId, depth: 1, activity: 'inactive' },
    { kind: 'diagnostic', id: 'child-3', parentId: created.sessionId, depth: 1, reason: 'unsupported' },
  ]
  const killCalls = []
  const interruptCalls = []
  const jobsPort = {
    list: (owner) => jobs.filter((job) => job.owner === owner),
    kill: (id, owner, reason) => {
      killCalls.push({ id, owner, reason })
      const job = jobs.find((item) => item.id === id)
      if (job) job.status = 'killed'
    },
  }
  const subagentsPort = {
    listDescendants: async (root) => descendants.filter((row) => row.parentId === root),
    interrupt: (sessionId, authority) => {
      interruptCalls.push({ sessionId, authority })
      const row = descendants.find((item) => item.id === sessionId)
      if (row) row.activity = 'inactive'
    },
  }
  host.setService('jobs', jobsPort)
  host.setService('subagents', subagentsPort)

  const before = await gateway.inspectBackground({ sessionId: created.sessionId })
  assert.deepEqual(before.supported, { jobs: true, subagents: true })
  assert.deepEqual(before.jobs, [
    { id: 'bash-1', kind: 'bash', label: 'npm test', status: 'running' },
  ])
  assert.deepEqual(before.subagents, [
    { sessionId: 'child-1', activity: 'running', depth: 1, path: null },
  ])

  const disposed = await gateway.cancelBackground({ sessionId: created.sessionId })
  assert.deepEqual(disposed.jobs.killed, ['bash-1'])
  assert.deepEqual(disposed.subagents.interrupted, ['child-1'])
  assert.deepEqual(killCalls, [
    { id: 'bash-1', owner: created.sessionId, reason: 'task stopped by user' },
  ])
  assert.deepEqual(interruptCalls, [{ sessionId: 'child-1', authority: { kind: 'user' } }])

  const after = await gateway.inspectBackground({ sessionId: created.sessionId })
  assert.equal(after.jobs.length, 0, '已处置的后台任务不再报告为运行中')
  assert.equal(after.subagents.length, 0, '已中断的子会话不再报告为运行中')

  // 宿主缺少可选服务时如实标注 supported=false。
  host.setService('jobs', undefined)
  host.setService('subagents', undefined)
  const unsupported = await gateway.inspectBackground({ sessionId: created.sessionId })
  assert.deepEqual(unsupported.supported, { jobs: false, subagents: false })
})

test('waitForSessionIdle 映射宿主 wait 结果，超时不是停止证据', async (t) => {
  const { host, gateway } = gatewayHarness(t)
  const created = await createSession(host, gateway)
  host.setSessionState(created.sessionId, { running: true })
  const waiting = await gateway.waitForSessionIdle({ sessionId: created.sessionId, timeoutMs: 1 })
  assert.equal(waiting.supported, true)
  assert.equal(waiting.reason, 'timeout')
  host.setSessionState(created.sessionId, { running: false })
  const idle = await gateway.waitForSessionIdle({ sessionId: created.sessionId, timeoutMs: 1 })
  assert.equal(idle.reason, 'idle')
})

test('inspectSession / waitForSessionIdle 按宿主契约传 AbortSignal（缺失即抛错的真实宿主）', async (t) => {
  // 真实 StateController 的 state/wait 都要求 caller cancellation：
  // state → readState 里 signal.throwIfAborted()；wait → deadline(signal, timeoutMs)。
  const host = createFakeHost()
  const rawController = host.get('sessionController')
  const stateSignals = []
  const waitSignals = []
  host.setService('sessionController', {
    ...rawController,
    state(request, signal) {
      assert.ok(signal instanceof AbortSignal, 'state(request, signal) 必须收到 AbortSignal')
      signal.throwIfAborted()
      stateSignals.push(signal)
      return rawController.state(request)
    },
    wait(request, signal) {
      assert.ok(signal instanceof AbortSignal, 'wait(request, signal) 必须收到 AbortSignal')
      signal.throwIfAborted()
      waitSignals.push(signal)
      return rawController.wait(request)
    },
  })
  const gateway = createHostGateway(host)
  t.after(() => gateway.dispose())
  const created = await createSession(host, gateway)

  const live = await gateway.inspectSession({ sessionId: created.sessionId })
  assert.equal(live.supported, true)
  assert.equal(live.error, undefined, '缺 signal 的真实宿主会抛 TypeError；不能把可读状态降级成错误')
  assert.equal(live.running, false)
  assert.equal(stateSignals.length, 1)

  const waited = await gateway.waitForSessionIdle({ sessionId: created.sessionId, timeoutMs: 1 })
  assert.equal(waited.supported, true)
  assert.equal(waited.code, undefined, 'wait 缺 signal 同样失败，不能伪装成超时结论')
  assert.equal(waitSignals.length, 1)

  gateway.dispose()
  assert.equal(stateSignals[0].aborted, true, '卸载应取消在途读取')
  assert.equal(waitSignals[0].aborted, true, '卸载应取消在途等待')
})

test('真实 Host 网关 + 中枢服务：取消后按宿主状态确认停止，并处置残留队列与后台任务', async (t) => {
  const host = createFakeHost()
  const gateway = createHostGateway(host)
  t.after(() => gateway.dispose())
  const dir = createTempDir(t, 'ca-stop-host-')
  const dataDir = createTempDir(t, 'ca-stop-data-')
  const service = new CentralAgentService({
    store: createTaskStore({ dir: dataDir }),
    gateway,
    clock: createFakeClock(),
    ids: createFakeIds(),
  })
  const workspace = dir
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  assert.equal(submitted.outcome, 'dispatched')
  const sessionId = submitted.task.analysis.sessionId

  // 宿主仍有待处理输入与一个运行中的后台任务：停止要移除队列、杀掉后台任务。
  host.queueInput(sessionId, { itemId: 'queue-1', rpcId: 'task-1:analysis:1' })
  const jobs = [{ id: 'bash-1', owner: sessionId, kind: 'bash', label: 'npm test', status: 'running' }]
  host.setService('jobs', {
    list: (owner) => jobs.filter((job) => job.owner === owner),
    kill: (id) => {
      const job = jobs.find((item) => item.id === id)
      if (job) job.status = 'killed'
    },
  })
  host.setService('subagents', {
    listDescendants: async () => [],
    interrupt: () => {},
  })

  const stopped = await service.stopTask(submitted.task.id, { reason: '用户停止' })
  assert.equal(stopped.outcome, 'stopped')
  assert.equal(stopped.task.status, 'stopped')
  assert.equal(host.calls.cancel.length, 1)
  assert.deepEqual(host.calls.updateQueue.map((call) => call.itemId), ['queue-1'])
  assert.equal(jobs[0].status, 'killed')
  assert.equal(stopped.task.stop.cancel[0].accepted, true)
  assert.equal(stopped.task.stop.residual.inputs[0].disposition, 'removed')
})
