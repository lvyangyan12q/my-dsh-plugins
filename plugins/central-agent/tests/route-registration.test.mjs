/**
 * 接缝（安全审计 P0-1）：宿主 exact Fetch 路由的**注册契约**。
 *
 * 真实宿主按 path 唯一注册（`packages/client/connection/src/rpc-host.ts`：
 * `fetchRoutes.has(route.path)` 即抛 `already registered`），`methods` 只是同一路由声明
 * 可处理的方法集合。`/api/central-agent/tasks` 等 3 组路径同时有 GET 与 POST，
 * 因此注册层必须按 path 聚合 methods，并在 fetch 内按请求方法派发；否则插件入口在真实宿主
 * 上会在第二条同路径路由处抛错，且已注册项不会被回滚。
 *
 * 本文件只依赖真实契约的 fake（`fake-routes.mjs`），不加载 DSH 宿主。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ROUTES, registerRoutes } from '../src/routes.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'

const uniquePaths = () => new Set(ROUTES.map((route) => route.path))

/**
 * 最小服务桩：足以让同路径不同方法各自产生可区分的结果。
 * 只实现本文件会命中的方法，其余方法被调用即抛错（避免测试误判）。
 */
function createServiceStub() {
  const calls = []
  const service = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'calls') return calls
        return async (...args) => {
          calls.push(prop)
          if (prop === 'listTasks') return [{ id: 'task-stub' }]
          if (prop === 'submit') return { task: { id: 'task-stub', ...(args[0] ?? {}) } }
          throw new Error(`服务桩未实现：${String(prop)}`)
        }
      },
    },
  )
  return service
}

test('fake 注册表沿用真实契约：同 path 二次注册抛错', () => {
  const registry = createFakeFetchRegistry()
  registry.register({ path: '/api/central-agent/probe', methods: ['GET'], fetch: async () => new Response('ok') })
  assert.throws(
    () => registry.register({ path: '/api/central-agent/probe', methods: ['POST'], fetch: async () => new Response('ok') }),
    /already registered/,
    '同路径不同方法也必须按真实契约拒绝重复注册',
  )
})

test('真实契约下全部 ROUTES 注册成功：同路径多方法聚合成一条路由', () => {
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, createServiceStub())

  assert.equal(
    registry.size,
    uniquePaths().size,
    '注册条数必须等于唯一路径数（同路径多方法聚合，而不是每个方法一条）',
  )
  assert.ok(uniquePaths().size < ROUTES.length, 'ROUTES 中确实存在同路径多方法，本用例才有意义')

  for (const route of ROUTES) {
    const spec = registry.specs.get(route.path)
    assert.ok(spec, `缺少路由：${route.method} ${route.path}`)
    assert.ok(spec.methods.includes(route.method), `${route.path} 未声明方法 ${route.method}`)
    assert.equal(typeof spec.fetch, 'function')
    assert.ok(spec.path.startsWith('/api/'), 'exact Fetch 路由必须位于 /api 之下')
  }

  dispose()
  assert.equal(registry.size, 0, '注销函数必须移除全部路由')
})

test('同路径不同方法按请求方法派发到各自 handler', async () => {
  const registry = createFakeFetchRegistry()
  const service = createServiceStub()
  const dispose = registerRoutes(registry, service)
  try {
    const listed = await registry.invoke('GET', '/api/central-agent/tasks')
    assert.equal(listed.status, 200)
    assert.deepEqual((await listed.json()).tasks, [{ id: 'task-stub' }])

    const submitted = await registry.invoke('POST', '/api/central-agent/tasks', {
      workspace: '/tmp/ws',
      description: '补一个聚合用例',
    })
    assert.equal(submitted.status, 200)
    assert.equal((await submitted.json()).task.description, '补一个聚合用例')

    assert.deepEqual(service.calls, ['listTasks', 'submit'], '必须分别派发到 GET/POST 对应 handler')
  } finally {
    dispose()
  }
})

test('同路径多方法路由对未声明的请求方法返回 405，而不是落到别的 handler', async () => {
  const registry = createFakeFetchRegistry()
  const service = createServiceStub()
  const dispose = registerRoutes(registry, service)
  try {
    const spec = registry.specs.get('/api/central-agent/tasks')
    assert.ok(spec)
    const response = await spec.fetch(
      new Request('http://127.0.0.1:3080/api/central-agent/tasks', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    assert.equal(response.status, 405)
    assert.equal((await response.json()).code, 'method-not-allowed')
    assert.deepEqual(service.calls, [], '未声明方法不得触达业务 handler')
  } finally {
    dispose()
  }
})

test('含 POST 的聚合路由显式声明 buffered 请求体模式', () => {
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, createServiceStub())
  try {
    // 真实契约里 requestBody 必填；桥接层按它决定是否套用 JSON 体积上限。
    assert.equal(registry.specs.get('/api/central-agent/tasks').requestBody, 'buffered')
    assert.equal(registry.specs.get('/api/central-agent/approve').requestBody, 'buffered')
    assert.equal(registry.specs.get('/api/central-agent/knowledge-maintenance').requestBody, 'buffered')
    // 纯 GET 路由不是 POST 语义，不声明 buffered 请求体。
    assert.equal(registry.specs.get('/api/central-agent/recovery').requestBody, null)
    assert.equal(registry.specs.get('/api/central-agent/task').requestBody, null)
  } finally {
    dispose()
  }
})

test('注册中途失败时回滚已注册项并抛出原错误', () => {
  const registry = createFakeFetchRegistry({ failAt: 3 })
  const service = createServiceStub()
  assert.throws(
    () => registerRoutes(registry, service),
    /fake 注册表按计划失败/,
    '必须把注册失败原样抛出，由入口决定降级方式',
  )
  assert.equal(registry.size, 0, '失败后不得残留任何已注册路由（否则宿主里不可恢复）')
})

test('缺少 registry 时明确拒绝，而不是静默退化为无路由', () => {
  assert.throws(() => registerRoutes(null, createServiceStub()), /register/)
  assert.throws(() => registerRoutes({}, createServiceStub()), /register/)
})
