/**
 * 接缝：中枢应用边界 submit —— 提交「工作区 + 分析需求」，观察任务视图、
 * 宿主会话端口调用与持久化事实。用 fake SessionGateway/Clock/Ids。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFakeGateway, createHarness, createTempDir } from './helpers.mjs'

test('submit 创建独立只读分析会话，并持久化宿主实际返回的会话 ID', async (t) => {
  const h = createHarness(t)

  const result = await h.service.submit({
    workspace: h.workspace,
    description: '分析这个项目的入口文件与配置读取方式',
  })

  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.task.status, 'analysis_running')
  assert.equal(result.task.intent, 'analysis')
  assert.equal(result.task.readOnly, true)
  assert.equal(result.task.workspace.path, h.workspace)
  assert.equal(result.task.workspace.isGit, false, '非 Git 目录也可以分析')

  // 宿主端口：显式只读意图，一次创建会话、一次投递。
  assert.equal(h.gateway.calls.create.length, 1)
  const create = h.gateway.calls.create[0]
  assert.equal(create.cwd, h.workspace)
  assert.equal(create.sandboxMode, 'read-only')
  assert.equal(create.sessionId, 'session-1', '请求值只是预生成 ID')

  assert.equal(h.gateway.calls.prompt.length, 1)
  const prompt = h.gateway.calls.prompt[0]
  // 宿主返回的 ID 与请求值不同：后续投递必须以宿主返回值为准。
  assert.equal(prompt.sessionId, 'host-session-1')
  assert.equal(result.task.analysis.sessionId, 'host-session-1')
  assert.equal(result.task.analysis.requestedSessionId, 'session-1')

  // 持久化事实：重新读取任务视图仍拿到宿主返回值。
  const view = await h.service.getTask(result.task.id)
  assert.equal(view.analysis.sessionId, 'host-session-1')
  assert.equal(view.attempts.length, 1)
  assert.equal(view.attempts[0].kind, 'analysis')
  assert.equal(view.attempts[0].sandboxMode, 'read-only')
})

test('缺少工作区时记录待澄清状态且不派发；澄清后可派发同一任务', async (t) => {
  const h = createHarness(t)

  const ambiguous = await h.service.submit({
    description: '分析这个项目的入口文件结构',
  })

  assert.equal(ambiguous.outcome, 'clarification_required')
  assert.equal(ambiguous.task.status, 'clarification_required')
  assert.equal(ambiguous.task.clarification.reason, 'workspace-required')
  assert.deepEqual(ambiguous.task.clarification.candidates, [])
  assert.equal(h.gateway.calls.create.length, 0, '歧义时不得创建执行会话')
  assert.equal(h.gateway.calls.prompt.length, 0)

  // 侧栏可查询到待澄清任务。
  const listed = await h.service.listTasks()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, ambiguous.task.id)
  assert.equal(listed[0].status, 'clarification_required')
  assert.equal(listed[0].clarificationReason, 'workspace-required')

  // 用户在澄清状态上补充明确工作区 → 同一任务派发，不新建任务。
  const resolved = await h.service.submit({
    taskId: ambiguous.task.id,
    workspace: h.workspace,
    description: '分析这个项目的入口文件结构',
  })
  assert.equal(resolved.outcome, 'dispatched')
  assert.equal(resolved.task.id, ambiguous.task.id)
  assert.equal(resolved.task.clarification, null)
  assert.equal(h.gateway.calls.create.length, 1)
  assert.equal((await h.service.listTasks()).length, 1)
})

test('多工作区提交形成跨工作区总任务，而不是待澄清任务', async (t) => {
  const h = createHarness(t)
  const other = createTempDir(t)

  const result = await h.service.submit({
    workspaces: [h.workspace, other],
    description: '前后端协作：统一接口约定',
  })

  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.task.kind, 'cross-workspace')
  assert.equal(result.task.clarification, null)
  assert.equal(result.task.subtasks.length, 2)
  assert.equal(h.gateway.calls.create.length, 2, '每个工作区一个独立分析会话')
})

test('任务归属歧义：已有任务的请求指向其他工作区时先提问且不派发', async (t) => {
  const h = createHarness(t)
  const other = createTempDir(t)

  const first = await h.service.submit({ workspace: h.workspace, description: '分析入口文件结构' })
  assert.equal(first.outcome, 'dispatched')
  const sessionBefore = first.task.analysis.sessionId
  const createsBefore = h.gateway.calls.create.length

  const mismatch = await h.service.submit({
    taskId: first.task.id,
    workspace: other,
    description: '分析入口文件结构',
  })

  assert.equal(mismatch.outcome, 'clarification_required')
  assert.equal(mismatch.task.clarification.reason, 'task-workspace-mismatch')
  assert.equal(h.gateway.calls.create.length, createsBefore, '归属歧义时不得创建新会话')
  // 原有尝试与状态不被改写。
  assert.equal(mismatch.task.analysis.sessionId, sessionBefore)
})

test('实施类意图在协调层被拒绝，不创建执行会话', async (t) => {
  const h = createHarness(t)

  await assert.rejects(
    h.service.submit({ workspace: h.workspace, description: '把这个项目改成 TypeScript', intent: 'implementation' }),
    (error) => {
      assert.equal(error.code, 'implementation-not-supported')
      assert.equal(error.status, 422)
      return true
    },
  )

  assert.equal(h.gateway.calls.create.length, 0)
  assert.equal(h.gateway.calls.prompt.length, 0)
})

test('只读尝试拒绝实施类动作（实现层边界，不依赖提示词）', async (t) => {
  const h = createHarness(t)
  const { task } = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  const attemptId = task.attempts[0].id

  // 读取类动作允许。
  assert.deepEqual(await h.service.assertAction(attemptId, 'read'), { allowed: true, action: 'read' })

  // 实施类动作被拒绝：403 read-only-violation，且不产生任何宿主副作用。
  const creates = h.gateway.calls.create.length
  const prompts = h.gateway.calls.prompt.length
  await assert.rejects(h.service.assertAction(attemptId, 'write'), (error) => {
    assert.equal(error.code, 'read-only-violation')
    assert.equal(error.status, 403)
    assert.equal(error.details.attemptId, attemptId)
    return true
  })
  await assert.rejects(h.service.assertAction(attemptId, 'git.commit'), (error) => {
    assert.equal(error.code, 'read-only-violation')
    return true
  })
  assert.equal(h.gateway.calls.create.length, creates)
  assert.equal(h.gateway.calls.prompt.length, prompts)
})

test('宿主无法确认 read-only 生效时 fail closed：不投递分析请求', async (t) => {
  const h = createHarness(t)
  h.gateway.behavior.readOnlyEnforced = false

  const result = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'read-only-not-enforced')
  // 宿主返回的会话身份已持久化，但没有投递任何请求。
  assert.equal(result.task.analysis.sessionId, 'host-session-1')
  assert.equal(h.gateway.calls.prompt.length, 0)
})

test('既有任务 submit 绑定 guard：requireBound 后改 owner，零 attempt/零 gateway、澄清路径零状态修改', async (t) => {
  const h = createHarness(t)
  // 1) 待澄清任务 → #dispatch 首写 guard。
  const clarified = await h.service.submit({ description: '先记录待澄清需求' })
  assert.equal(clarified.outcome, 'clarification_required')
  const clarifyTaskId = clarified.task.id
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[clarifyTaskId] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  const beforeDispatch = await h.store.read()
  const creates = h.gateway.calls.create.length
  await assert.rejects(
    h.service.submit(
      { taskId: clarifyTaskId, description: '澄清后派发', workspace: h.workspace },
      { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'changed' } },
    ),
    (error) => error?.code === 'hub/binding-changed',
  )
  const afterDispatch = await h.store.read()
  assert.deepEqual(afterDispatch.tasks[clarifyTaskId], beforeDispatch.tasks[clarifyTaskId], 'dispatch guard 拒绝时任务零状态修改')
  assert.deepEqual(afterDispatch.attempts, beforeDispatch.attempts, 'dispatch guard 拒绝时零 attempt')
  assert.equal(h.gateway.calls.create.length, creates, 'dispatch guard 拒绝时零 gateway')

  // 2) 已派发任务指向其他工作区 → #clarify 首写 guard（跨工作区分支必须同样受控）。
  const dispatched = await h.service.submit({ workspace: h.workspace, description: '分析入口' })
  const dispatchedId = dispatched.task.id
  await h.store.mutate((state) => {
    state.hubBindings[dispatchedId] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  const other = createTempDir(t)
  const beforeCross = await h.store.read()
  const notificationsBefore = beforeCross.notifications?.length ?? 0
  await assert.rejects(
    h.service.submit(
      { taskId: dispatchedId, description: '改指向其他工作区', workspace: other },
      { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b2' } },
    ),
    (error) => error?.code === 'hub/binding-changed',
  )
  const afterCross = await h.store.read()
  assert.deepEqual(afterCross.tasks[dispatchedId], beforeCross.tasks[dispatchedId], '跨工作区 clarify guard 拒绝时零状态修改')
  assert.equal(afterCross.notifications?.length ?? 0, notificationsBefore, '跨工作区 clarify guard 拒绝时零通知')

  // 3) 显式 null/畸形 expected 在任何读写前 fail closed。
  const createsBeforeInvalid = h.gateway.calls.create.length
  await assert.rejects(
    h.service.submit({ taskId: clarifyTaskId, description: 'x', workspace: h.workspace }, { expectedHubBinding: null }),
    (error) => error?.code === 'hub/binding-expected-invalid',
  )
  await assert.rejects(
    h.service.submit({ taskId: clarifyTaskId, description: 'x', workspace: h.workspace }, { expectedHubBinding: { sessionId: '' } }),
    (error) => error?.code === 'hub/binding-expected-invalid',
  )
  assert.equal(h.gateway.calls.create.length, createsBeforeInvalid, '非法 expected 零 gateway')

  // 4) 匹配 guard：正常派发。
  const createsBeforeDispatch = h.gateway.calls.create.length
  const ok = await h.service.submit(
    { taskId: clarifyTaskId, description: '澄清后派发', workspace: h.workspace },
    { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b1' } },
  )
  assert.equal(ok.outcome, 'dispatched')
  assert.equal(ok.task.id, clarifyTaskId)
  assert.equal(h.gateway.calls.create.length, createsBeforeDispatch + 1)
})

test('既有任务 submit guard 通过后被接管：派发延续事实照常落盘，不覆盖接管方绑定', async (t) => {
  const gateway = createFakeGateway()
  const h = createHarness(t, { gateway })
  const clarified = await h.service.submit({ description: '先记录待澄清需求' })
  const taskId = clarified.task.id
  await h.store.mutate((state) => {
    state.hubBindings ??= {}
    state.hubBindings[taskId] = { sessionId: 'hub-A', boundAt: 'b1' }
  })
  const realCreate = gateway.createSession.bind(gateway)
  gateway.createSession = async (request) => {
    await h.store.mutate((state) => {
      state.hubBindings[taskId] = { sessionId: 'hub-B', boundAt: 'b2' }
    })
    return realCreate(request)
  }
  const result = await h.service.submit(
    { taskId, description: '澄清后派发', workspace: h.workspace },
    { expectedHubBinding: { sessionId: 'hub-A', boundAt: 'b1' } },
  )
  assert.equal(result.outcome, 'dispatched')
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].status, 'analysis_running', '派发延续事实必须落盘')
  const attempts = Object.values(state.attempts).filter((attempt) => attempt.taskId === taskId)
  assert.equal(attempts.length, 1, '分析 attempt 落盘')
  assert.equal(state.hubBindings[taskId].sessionId, 'hub-B', '不覆盖接管方绑定')
})