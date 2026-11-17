/**
 * 接缝：任务查询（服务层）与 HTTP 路由（注入的 connection.fetch 形态）。
 * 侧栏读取任务状态；路由只做请求/响应映射，业务事实来自服务层。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CentralAgentService } from '../src/hub-service.js'
import { registerRoutes } from '../src/routes.js'
import { analysisReportText, createHarness, createTempDir, reopenService, reviewVerdictText } from './helpers.mjs'

/** 模拟宿主 `connection.fetch.register(spec)`：收集路由并按 Request 调用。 */
function createFakeFetchRegistry() {
  const specs = new Map()
  return {
    specs,
    register(spec) {
      specs.set(`${spec.path} ${spec.methods.join(',')}`, spec)
      return () => specs.delete(`${spec.path} ${spec.methods.join(',')}`)
    },
    async invoke(method, url, body) {
      const parsed = new URL(url, 'http://127.0.0.1:3080')
      const spec = [...specs.values()].find((item) => item.path === parsed.pathname && item.methods.includes(method))
      assert.ok(spec, `没有注册路由：${method} ${url}`)
      const init = { method, headers: {} }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = typeof body === 'string' ? body : JSON.stringify(body)
      }
      return spec.fetch(new Request(parsed, init))
    },
  }
}

async function driveToReviewed(h, taskId) {
  const pending = await h.service.getTask(taskId)
  await h.service.onSessionTurnEnd(pending.analysis.sessionId, {
    requestId: pending.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  const mid = await h.service.getTask(taskId)
  const reviewAttempt = mid.attempts.find((attempt) => attempt.kind === 'review')
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })
}

test('任务状态可查询，重启后仍保存宿主实际返回的会话身份', async (t) => {
  const h = createHarness(t)
  const { task } = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })

  const listed = await h.service.listTasks()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, task.id)
  assert.equal(listed[0].status, 'analysis_running')
  assert.equal(listed[0].workspacePath, h.workspace)
  assert.equal(listed[0].isGit, false)

  // 用同一数据目录重建服务，模拟进程重启：任务事实与会话身份仍然可读。
  const reopened = reopenService(h)
  const view = await reopened.getTask(task.id)
  assert.equal(view.status, 'analysis_running')
  assert.equal(view.analysis.sessionId, 'host-session-1')
  assert.equal(view.analysis.requestedSessionId, 'session-1')
  assert.equal(
    await reopened.getTask('missing-task'),
    null,
    '未知任务查询返回 null，由路由层映射为 404',
  )
  assert.equal(reopened.constructor, CentralAgentService)
})

test('connection.fetch 路由可提交任务、查询列表与详情、验收通过的任务', async (t) => {
  const h = createHarness(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())

  const submitResponse = await registry.invoke('POST', '/api/central-agent/tasks', {
    workspace: h.workspace,
    description: '分析入口文件结构',
  })
  assert.equal(submitResponse.status, 200)
  const submitted = await submitResponse.json()
  assert.equal(submitted.outcome, 'dispatched')
  assert.equal(submitted.task.status, 'analysis_running')
  assert.equal(submitted.task.analysis.sessionId, 'host-session-1')
  const taskId = submitted.task.id

  const listResponse = await registry.invoke('GET', '/api/central-agent/tasks')
  assert.equal(listResponse.status, 200)
  const list = await listResponse.json()
  assert.equal(list.tasks.length, 1)
  assert.equal(list.tasks[0].id, taskId)
  assert.equal(list.tasks[0].status, 'analysis_running')

  const detailResponse = await registry.invoke('GET', `/api/central-agent/task?taskId=${taskId}`)
  assert.equal(detailResponse.status, 200)
  const detail = await detailResponse.json()
  assert.equal(detail.task.id, taskId)

  // 未审查通过前不能验收。
  const early = await registry.invoke('POST', '/api/central-agent/accept', { taskId })
  assert.equal(early.status, 409)
  assert.equal((await early.json()).code, 'task-not-reviewable')

  await driveToReviewed(h, taskId)

  const acceptedResponse = await registry.invoke('POST', '/api/central-agent/accept', {
    taskId,
    by: 'user-test',
    note: '可以',
  })
  assert.equal(acceptedResponse.status, 200)
  const accepted = await acceptedResponse.json()
  assert.equal(accepted.task.status, 'completed')
  assert.equal(accepted.task.review.verdict, 'passed')
  assert.equal(accepted.task.decision.by, 'user-test')
})

test('歧义请求经路由返回待澄清状态且不派发', async (t) => {
  const h = createHarness(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())
  const other = createTempDir(t)

  const response = await registry.invoke('POST', '/api/central-agent/tasks', {
    workspaces: [h.workspace, other],
    description: '分析入口文件结构',
  })

  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.outcome, 'clarification_required')
  assert.equal(body.task.status, 'clarification_required')
  assert.equal(body.task.clarification.reason, 'multiple-workspaces')
  assert.equal(h.gateway.calls.create.length, 0)
})

test('路由把输入错误、未知任务与服务未就绪映射为明确状态码', async (t) => {
  const h = createHarness(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)

  const invalid = await registry.invoke('POST', '/api/central-agent/tasks', { workspace: h.workspace })
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).code, 'description-required')

  const missing = await registry.invoke('GET', '/api/central-agent/task')
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).code, 'task-id-required')

  const unknown = await registry.invoke('GET', '/api/central-agent/task?taskId=nope')
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).code, 'task-not-found')

  const badJson = await registry.invoke('POST', '/api/central-agent/tasks', '{not json')
  assert.equal(badJson.status, 400)
  assert.equal((await badJson.json()).code, 'bad-json')

  const unavailable = createFakeFetchRegistry()
  registerRoutes(unavailable, null, '宿主服务未就绪')
  const serviceDown = await unavailable.invoke('GET', '/api/central-agent/tasks')
  assert.equal(serviceDown.status, 503)
  assert.equal((await serviceDown.json()).code, 'hub-unavailable')

  // 插件卸载后路由注销：同一注册表不再有该路由。
  dispose()
  await assert.rejects(registry.invoke('GET', '/api/central-agent/tasks'), /没有注册路由/)
})

test('路由拒绝非 JSON 请求体', async (t) => {
  const h = createHarness(t)
  const registry = createFakeFetchRegistry()
  registerRoutes(registry, h.service)

  const parsed = new URL('/api/central-agent/tasks', 'http://127.0.0.1:3080')
  const spec = [...registry.specs.values()].find((item) => item.path === parsed.pathname && item.methods.includes('POST'))
  const response = await spec.fetch(
    new Request(parsed, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello' }),
  )
  assert.equal(response.status, 415)
  assert.equal((await response.json()).code, 'unsupported-media-type')
})
