/**
 * 票 26 客户端传输层接缝：把视图模型的请求描述符发到 Host 现有路由。
 *
 * 用 fake 路由（按 method + path 分发，返回 Response）验证 URL/查询参数/JSON body、
 * HTTP 错误与网络错误的形状；不加载真实宿主、不访问浏览器、不发真实网络请求。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTransport } from '../src/client-data.js'

/** 极简 fake 路由：记录请求，按 method + pathname 返回 JSON Response。 */
function createFakeRoutes(routes = {}) {
  const calls = []
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input), 'http://127.0.0.1:3080')
    const method = (init.method ?? 'GET').toUpperCase()
    const key = `${method} ${url.pathname}`
    const headers = new Headers(init.headers ?? {})
    const bodyText = typeof init.body === 'string' ? init.body : init.body ? String(init.body) : null
    calls.push({ key, url, method, headers, bodyText })
    const handler = routes[key]
    if (!handler) return Response.json({ code: 'not-found', message: `没有 fake 路由：${key}` }, { status: 404 })
    return handler({ url, headers, bodyText })
  }
  return { calls, fetchImpl }
}

test('GET 请求带查询参数；响应 JSON 被解析为成功结果', async () => {
  const fake = createFakeRoutes({
    'GET /api/central-agent/tasks': () => Response.json({ tasks: [{ id: 'task-1', status: 'reviewed' }] }),
    'GET /api/central-agent/task': () => Response.json({ task: { id: 'task-1' } }),
  })
  const transport = createTransport({ fetchImpl: fake.fetchImpl })

  const tasks = await transport({ method: 'GET', path: '/api/central-agent/tasks' })
  assert.deepEqual(tasks, { ok: true, status: 200, body: { tasks: [{ id: 'task-1', status: 'reviewed' }] } })
  assert.equal(fake.calls[0].key, 'GET /api/central-agent/tasks')

  await transport({ method: 'GET', path: '/api/central-agent/task', query: { taskId: 'task-1' } })
  assert.equal(fake.calls[1].url.pathname, '/api/central-agent/task')
  assert.equal(fake.calls[1].url.searchParams.get('taskId'), 'task-1')
})

test('POST 请求以 JSON 发送视图模型构造的 body', async () => {
  const fake = createFakeRoutes({
    'POST /api/central-agent/follow-up': ({ bodyText }) => Response.json({ outcome: 'admitted', body: JSON.parse(bodyText) }),
  })
  const transport = createTransport({ fetchImpl: fake.fetchImpl })
  const result = await transport({
    method: 'POST',
    path: '/api/central-agent/follow-up',
    body: { taskId: 'task-1', content: '先只读检查入口。', messageId: 'message-1' },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.body.body, { taskId: 'task-1', content: '先只读检查入口。', messageId: 'message-1' })
  assert.match(fake.calls[0].headers.get('content-type'), /application\/json/)
})

test('HTTP 错误保留状态码与服务端错误体，不抛出、不当作成功', async () => {
  const fake = createFakeRoutes({
    'GET /api/central-agent/recovery': () => Response.json({ code: 'hub-unavailable', message: '中枢服务未配置' }, { status: 503 }),
  })
  const transport = createTransport({ fetchImpl: fake.fetchImpl })
  const result = await transport({ method: 'GET', path: '/api/central-agent/recovery' })
  assert.deepEqual(result, { ok: false, status: 503, body: { code: 'hub-unavailable', message: '中枢服务未配置' } })
})

test('非 JSON 错误体不被当成数据；网络失败映射为 status 0 与 transportError', async () => {
  const consoleError = console.error
  console.error = () => {}
  try {
    const fake = createFakeRoutes({
      'GET /api/central-agent/tasks': () => new Response('gateway timeout', { status: 504, headers: { 'content-type': 'text/plain' } }),
    })
    const transport = createTransport({ fetchImpl: fake.fetchImpl })
    const badBody = await transport({ method: 'GET', path: '/api/central-agent/tasks' })
    assert.equal(badBody.ok, false)
    assert.equal(badBody.status, 504)
    assert.equal(badBody.body, null)

    const failing = createTransport({
      fetchImpl: async () => {
        throw new TypeError('fetch failed')
      },
    })
    const network = await failing({ method: 'GET', path: '/api/central-agent/tasks' })
    assert.equal(network.ok, false)
    assert.equal(network.status, 0)
    assert.match(network.transportError, /fetch failed/)
    assert.equal(network.body, null)
  } finally {
    console.error = consoleError
  }
})

test('没有 fetch 实现时请求返回明确网络错误，而不是假装成功或抛出未处理异常', async () => {
  const transport = createTransport({ fetchImpl: null })
  const result = await transport({ method: 'GET', path: '/api/central-agent/tasks' })
  assert.equal(result.ok, false)
  assert.equal(result.status, 0)
  assert.match(result.transportError, /fetch/)
})

test('成功响应体不是 JSON 时按错误处理，避免把非法数据送进视图模型', async () => {
  const fake = createFakeRoutes({
    'GET /api/central-agent/task': () => new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  })
  const transport = createTransport({ fetchImpl: fake.fetchImpl })
  const result = await transport({ method: 'GET', path: '/api/central-agent/task', query: { taskId: 'task-1' } })
  assert.equal(result.ok, false)
  assert.equal(result.status, 200)
  assert.equal(result.body, null)
  assert.match(result.transportError, /JSON/)
})
