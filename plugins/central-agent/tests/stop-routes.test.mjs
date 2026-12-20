/**
 * 接缝：停止相关 HTTP 路由（票 13）。
 *
 * `POST /stop` 请求停止并返回三态结果；`POST /stop-verify` 再次核实；
 * `POST /resume` 显式解除栅栏。错误码即对外契约：400/404/409。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerRoutes } from '../src/routes.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'
import { createHarness } from './helpers.mjs'

async function setup(t) {
  const h = createHarness(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  assert.equal(submitted.outcome, 'dispatched')
  return { h, registry, task: submitted.task }
}

test('停止、核实与恢复路由把服务结果原样映射为 JSON', async (t) => {
  const { h, registry, task } = await setup(t)

  const stopResponse = await registry.invoke('POST', '/api/central-agent/stop', {
    taskId: task.id,
    reason: '用户要求停止',
    by: 'user',
  })
  assert.equal(stopResponse.status, 200)
  const stopped = await stopResponse.json()
  assert.equal(stopped.outcome, 'stopped')
  assert.equal(stopped.task.status, 'stopped')
  assert.equal(stopped.task.stopEpoch, 1)

  const verifyResponse = await registry.invoke('POST', '/api/central-agent/stop-verify', { taskId: task.id })
  assert.equal(verifyResponse.status, 200)
  const verified = await verifyResponse.json()
  assert.equal(verified.outcome, 'stopped')
  assert.equal(verified.idempotent, true)

  const resumeResponse = await registry.invoke('POST', '/api/central-agent/resume', {
    taskId: task.id,
    by: 'user',
    note: '继续观察',
  })
  assert.equal(resumeResponse.status, 200)
  const resumed = await resumeResponse.json()
  assert.equal(resumed.outcome, 'resumed')
  assert.equal(resumed.task.stopEpoch, 1, '恢复不推进停止代次')
  assert.equal(resumed.task.stop.status, 'resumed')
  assert.equal((await h.store.read()).tasks[task.id].stop.fence, false)
})

test('停止路由映射未知任务、缺 taskId 与停止栅栏冲突为明确错误码', async (t) => {
  const { h, registry, task } = await setup(t)

  const missing = await registry.invoke('POST', '/api/central-agent/stop', {})
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).code, 'task-id-required')

  const unknown = await registry.invoke('POST', '/api/central-agent/stop', { taskId: 'task-unknown' })
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).code, 'task-not-found')

  await h.service.stopTask(task.id, { reason: '停止' })
  const fenced = await registry.invoke('POST', '/api/central-agent/follow-up', {
    taskId: task.id,
    content: '停止后不得投递',
  })
  assert.equal(fenced.status, 409)
  assert.equal((await fenced.json()).code, 'task-stopped')

  const notStopping = await registry.invoke('POST', '/api/central-agent/stop-verify', { taskId: task.id })
  assert.equal(notStopping.status, 200)
  const notStoppingBody = await notStopping.json()
  assert.equal(notStoppingBody.idempotent, true, '已停止任务再次核实幂等返回 stopped')
})

test('未处于停止状态的任务恢复请求返回 409 task-not-stopped', async (t) => {
  const { registry, task } = await setup(t)
  const response = await registry.invoke('POST', '/api/central-agent/resume', { taskId: task.id })
  assert.equal(response.status, 409)
  assert.equal((await response.json()).code, 'task-not-stopped')
})

test('HTTP 路由不传 expectedHubBinding：stop/stop-verify 走 legacy 路径（无额外写、无 guard）', async (t) => {
  const h = createHarness(t)
  const seen = []
  const spy = new Proxy(h.service, {
    get(target, prop) {
      if (prop === 'stopTask' || prop === 'verifyStop') {
        return async (...args) => {
          seen.push({ method: prop, argc: args.length, options: args[2] })
          return Reflect.get(target, prop, target).call(target, ...args)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, spy)
  t.after(() => dispose())
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  const task = submitted.task

  const stopResponse = await registry.invoke('POST', '/api/central-agent/stop', {
    taskId: task.id,
    reason: '用户要求停止',
  })
  assert.equal(stopResponse.status, 200)
  assert.equal((await stopResponse.json()).outcome, 'stopped')
  const verifyResponse = await registry.invoke('POST', '/api/central-agent/stop-verify', { taskId: task.id })
  assert.equal(verifyResponse.status, 200)

  assert.deepEqual(seen.map((call) => call.method), ['stopTask', 'verifyStop'])
  for (const call of seen) {
    assert.equal(call.argc, 2, 'HTTP 路由只传 taskId/input，不传第三参')
    assert.equal(call.options, undefined, 'undefined = legacy，不启用 guard、不额外落盘')
  }
})