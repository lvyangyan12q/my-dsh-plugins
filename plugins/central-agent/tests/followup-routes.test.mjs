/**
 * 接缝：HTTP 路由（注入的 connection.fetch 形态）上的补充要求通道。
 * 路由只做请求/响应映射；消息状态与错误码来自服务层。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerRoutes } from '../src/routes.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'
import { createHarness } from './helpers.mjs'


async function dispatched(t) {
  const h = createHarness(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())
  const response = await registry.invoke('POST', '/api/central-agent/tasks', {
    workspace: h.workspace,
    description: '分析入口文件与配置读取方式',
  })
  const submitted = await response.json()
  return { h, registry, task: submitted.task }
}

test('POST /follow-up 投递补充并返回消息状态与任务视图', async (t) => {
  const { h, registry, task } = await dispatched(t)

  const response = await registry.invoke('POST', '/api/central-agent/follow-up', {
    taskId: task.id,
    messageId: 'route-followup',
    content: '补充：只核对入口文件。',
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.outcome, 'admitted')
  assert.equal(body.message.id, 'route-followup')
  assert.equal(body.message.status, 'admitted')
  assert.equal(body.task.id, task.id)
  assert.equal(body.task.followups[0].status, 'admitted')
  assert.equal(h.gateway.calls.prompt.at(-1).sessionId, task.analysis.sessionId)

  // 同一 messageId 重复提交：200 duplicate，不产生第二条业务命令。
  const prompts = h.gateway.calls.prompt.length
  const duplicate = await registry.invoke('POST', '/api/central-agent/follow-up', {
    taskId: task.id,
    messageId: 'route-followup',
    content: '补充：只核对入口文件。',
  })
  assert.equal(duplicate.status, 200)
  assert.equal((await duplicate.json()).outcome, 'duplicate')
  assert.equal(h.gateway.calls.prompt.length, prompts)

  // GET /follow-ups 可轮询消息状态。
  const listed = await registry.invoke('GET', `/api/central-agent/follow-ups?taskId=${task.id}`)
  assert.equal(listed.status, 200)
  const followups = await listed.json()
  assert.equal(followups.messages.length, 1)
  assert.equal(followups.messages[0].status, 'admitted')
  assert.deepEqual(followups.questions, [])
})

test('POST /follow-up 回答执行会话问题后，任务视图不再有待回答问题', async (t) => {
  const { h, registry, task } = await dispatched(t)
  await h.service.onSessionTurnEnd(task.analysis.sessionId, {
    requestId: task.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: ['```json', JSON.stringify({ kind: 'question', question: '用哪个配置？', options: ['config.json'] }), '```'].join(
      '\n',
    ),
  })
  const asked = await (await registry.invoke('GET', `/api/central-agent/task?taskId=${task.id}`)).json()
  assert.equal(asked.task.pendingQuestions.length, 1)
  const questionId = asked.task.pendingQuestions[0].id

  const response = await registry.invoke('POST', '/api/central-agent/follow-up', {
    taskId: task.id,
    messageId: 'route-answer',
    kind: 'answer',
    questionId,
    content: '用 config.json。',
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.outcome, 'admitted')
  assert.equal(body.task.pendingQuestions.length, 0)
  assert.equal(body.task.questions[0].status, 'answered')
})

test('补充路由把输入/状态/未知任务映射为明确状态码', async (t) => {
  const { h, registry, task } = await dispatched(t)

  const missingContent = await registry.invoke('POST', '/api/central-agent/follow-up', { taskId: task.id })
  assert.equal(missingContent.status, 400)
  assert.equal((await missingContent.json()).code, 'content-required')

  const unknownTask = await registry.invoke('POST', '/api/central-agent/follow-up', {
    taskId: 'nope',
    content: '补充',
  })
  assert.equal(unknownTask.status, 404)
  assert.equal((await unknownTask.json()).code, 'task-not-found')

  const missingTaskId = await registry.invoke('POST', '/api/central-agent/follow-up', { content: '补充' })
  assert.equal(missingTaskId.status, 400)
  assert.equal((await missingTaskId.json()).code, 'task-id-required')

  const nonJson = await registry.invoke('POST', '/api/central-agent/follow-up', 'plain text')
  assert.equal(nonJson.status, 400)

  // 分析结束进入审查后，任务不再接收补充：409 且带原因。
  await h.service.onSessionTurnEnd(task.analysis.sessionId, {
    requestId: task.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: ['```json', JSON.stringify({ kind: 'analysis', summary: '入口是 index.js' }), '```'].join('\n'),
  })
  const endedTask = await registry.invoke('POST', '/api/central-agent/follow-up', {
    taskId: task.id,
    content: '补充',
  })
  assert.equal(endedTask.status, 409)
  const endedBody = await endedTask.json()
  assert.equal(endedBody.code, 'task-not-accepting-followup')
  assert.equal(endedBody.details.status, 'review_running')

  // GET /follow-ups 参数与未知任务。
  const missingQuery = await registry.invoke('GET', '/api/central-agent/follow-ups')
  assert.equal(missingQuery.status, 400)
  const listUnknown = await registry.invoke('GET', '/api/central-agent/follow-ups?taskId=nope')
  assert.equal(listUnknown.status, 404)
})

test('非 JSON 内容类型被补充路由拒绝（415）', async (t) => {
  const { registry, task } = await dispatched(t)
  const parsed = new URL('/api/central-agent/follow-up', 'http://127.0.0.1:3080')
  const spec = [...registry.specs.values()].find(
    (item) => item.path === parsed.pathname && item.methods.includes('POST'),
  )
  const response = await spec.fetch(
    new Request(parsed, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ taskId: task.id, content: '补充' }),
    }),
  )
  assert.equal(response.status, 415)
  assert.equal((await response.json()).code, 'unsupported-media-type')
})

test('HTTP 路由不传 expectedHubBinding：legacy 路径不启用 service guard，行为不变', async (t) => {
  const h = createHarness(t)
  const seen = []
  const spy = new Proxy(h.service, {
    get(target, prop) {
      if (prop === 'addFollowup') {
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

  const submitted = await registry.invoke('POST', '/api/central-agent/tasks', {
    workspace: h.workspace,
    description: '分析入口文件',
  })
  const task = (await submitted.json()).task
  const response = await registry.invoke('POST', '/api/central-agent/follow-up', {
    taskId: task.id,
    messageId: 'legacy-route-followup',
    content: '补充：HTTP 无 hub guard。',
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).outcome, 'admitted')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].argc, 2, 'HTTP 路由只传 taskId/input，不传第三参')
  assert.equal(seen[0].options, undefined, 'undefined = legacy，不启用 guard')
})