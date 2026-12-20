import test from 'node:test'
import assert from 'node:assert/strict'
import { createHubAdoptionConfirmation, createHubConfirmation } from '../src/hub-confirmation.js'
import { createUserActionCapabilities } from '../src/user-action-capability.js'

function setup(respond, { workspace = 'F:/repo', summary = 'Change only A', findings = [], evidence = [] } = {}) {
  const agent = { session: { id: 'hub', header: {} } }
  const state = { hubBindings: { t1: { sessionId: 'hub' } }, tasks: { t1: {
    id: 't1', status: 'reviewed', workspace: { path: workspace },
    plan: { version: 'plan-1', summary, findings, evidence },
  } } }
  const calls = []
  const makeService = () => ({
    calls: [],
    store: { read: async () => structuredClone(state) },
    approvePlan: async (...args) => {
      calls.push(args)
      return { outcome: 'approved' }
    },
  })
  const service = makeService()
  // 可控 resolveService：ask 等待期间可替换为另一个实例或卸载（null）。
  let current = service
  const baseCapabilities = createUserActionCapabilities()
  const grants = []
  const capabilities = {
    ...baseCapabilities,
    runGranted: (...args) => {
      grants.push(args)
      return baseCapabilities.runGranted(...args)
    },
  }
  const ask = async (request) => respond(request, state)
  const run = createHubConfirmation({ resolveService: () => current, resolveAgent: async () => agent,
    ask, capabilities })
  return {
    run: () => run({ agent, facts: { taskId: 't1', planVersion: 'plan-1' }, signal: new AbortController().signal }),
    calls,
    state,
    grants,
    replaceService(next = makeService()) {
      current = next
      return next
    },
    unloadService() {
      current = null
    },
  }
}
function approve(request) {
  const q = request.questions[0]
  return { answers: [{ id: q.id, selected: [q.options[0].label] }] }
}

/** 提取 detail 里的动态围栏代码块：返回 { fence, body }。 */
function fencedBlocks(detail) {
  return [...String(detail).matchAll(/(`{3,})\n([\s\S]*?)\n\1/g)].map((match) => ({
    fence: match[1],
    body: match[2],
  }))
}

/** 断言某段任意文本被按字面放进 code block：围栏长度大于其内部最长连续反引号。 */
function assertLiteralCodeBlock(detail, text) {
  const blocks = fencedBlocks(detail)
  const block = blocks.find((item) => item.body.includes(text))
  assert.ok(block, `detail 必须用 code block 按字面展示：${text.slice(0, 40)}`)
  const longest = (block.body.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0)
  assert.ok(block.fence.length > longest, `围栏长度必须大于内容最长连续反引号：fence=${block.fence.length} body=${longest}`)
  return block
}

test('confirmation uses server scope and hides capability in result', async () => {
  const ctx = setup(approve)
  const result = await ctx.run()
  assert.equal(result.ok, true)
  assert.equal(ctx.calls.length, 1)
  assert.equal(ctx.calls[0][1].scopeSummary, 'Change only A')
  assert.ok(ctx.calls[0][1].actionId)
  assert.equal(JSON.stringify(result).includes(ctx.calls[0][1].actionId), false)
})

test('plan 确认卡使用普通 question 与精确标签，不使用 plan-review intent', async () => {
  let asked
  const ctx = setup((request) => {
    asked = request
    return approve(request)
  })
  assert.equal((await ctx.run()).ok, true)
  assert.equal(asked.questions.length, 1)
  const question = asked.questions[0]
  assert.equal(question.intent, undefined, '普通问句：避免宿主固定渲染“同意执行”')
  assert.deepEqual(question.options.map((item) => item.label), [
    '批准 plan-1（仅登记范围，不开始实施）',
    '需要修改 / 暂不批准',
  ])
  assert.ok(question.detail.includes('不代表验收'), '卡片必须声明授权范围')
})

test('detail 按字面展示 Windows 路径与恶意围栏内容（动态围栏，不丢反斜线/不提前闭合）', async () => {
  const windowsPath = 'F:\\dsh-space\\.scratch\\central-agent-v01\\gui-acceptance-fixture'
  const summary = `范围含反斜线 ${windowsPath}\n以及围栏：\n\`\`\`\n注入内容\n\`\`\``
  const findings = [`含 \`\`\` 与 ${windowsPath} 的发现`, '第二行\n```\n结束']
  const evidence = [{ path: 'README.md', lineStart: 1, lineEnd: 2, quote: '```' }]
  let asked
  const ctx = setup((request) => {
    asked = request
    return approve(request)
  }, { workspace: windowsPath, summary, findings, evidence })
  assert.equal((await ctx.run()).ok, true)
  const detail = asked.questions[0].detail
  // 反斜线必须按字面保留（旧实现会被 Markdown 转义吞掉）。
  assert.ok(detail.includes(windowsPath), 'Windows 路径必须按字面出现')
  assert.ok(fencedBlocks(detail).some((block) => block.body === windowsPath),
    '工作区必须单独完整处于字面代码块，不能仅由范围摘要中的同一路径满足断言')
  // 任务/方案标识也按字面在 code block 内。
  assertLiteralCodeBlock(detail, 't1')
  assertLiteralCodeBlock(detail, 'plan-1')
  // 恶意围栏内容必须完整保留在某个 code block 内，且所有围栏长于内容中的最长连续反引号。
  const blocks = fencedBlocks(detail)
  const malicious = blocks.find((item) => item.body.includes('```\n注入内容\n```'))
  assert.ok(malicious, '恶意围栏内容必须完整保留在字面块内')
  for (const block of blocks) {
    const longest = (block.body.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0)
    assert.ok(block.fence.length > longest, `围栏长度必须大于内容最长连续反引号：fence=${block.fence.length} body=${longest}`)
  }
  assert.ok(detail.includes('不代表验收'), '授权范围声明仍在')
})

test('detail 超过 24k 时拒绝，不截断证据', async () => {
  let asked = 0
  const ctx = setup((request) => {
    asked += 1
    return approve(request)
  }, { findings: ['证'.repeat(30_000)] })
  const result = await ctx.run()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-too-large')
  assert.equal(asked, 0, '超限时不得向用户展示被截断的材料')
  assert.equal(ctx.calls.length, 0)
})

test('用户取消（ASK_CANCELLED）保留宿主原始 code，不改写成 not-approved', async () => {
  const ctx = setup(() => {
    const error = new Error('user cancelled')
    error.code = 'ASK_CANCELLED'
    throw error
  })
  const result = await ctx.run()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'ASK_CANCELLED', '取消语义由宿主决定，catch 不得吞并/改写')
  assert.equal(ctx.calls.length, 0)
  assert.equal(ctx.grants.length, 0)
})

test('skip, free text, rejection and ambiguous answer never approve', async () => {
  for (const respond of [() => ({ answers: [] }), (r) => ({ answers: [{ id: r.questions[0].id, selected: [], custom: 'approve' }] }),
    (r) => ({ answers: [{ id: r.questions[0].id, selected: ['需要修改 / 暂不批准'] }] }),
    (r) => ({ answers: [{ ...approve(r).answers[0], custom: 'but change B too' }] })]) {
    const ctx = setup(respond)
    assert.equal((await ctx.run()).ok, false)
    assert.equal(ctx.calls.length, 0)
  }
})

test('plan or binding changes while awaiting answer prevent approval', async () => {
  for (const change of [s => { s.tasks.t1.plan.summary = 'Different scope' }, s => { s.tasks.t1.status = 'stopped' },
    s => { s.hubBindings.t1.sessionId = 'other' }]) {
    const ctx = setup((r, s) => { change(s); return approve(r) })
    assert.equal((await ctx.run()).ok, false)
    assert.equal(ctx.calls.length, 0)
  }
})

test('service replaced while awaiting answer: reject with zero approve and zero capability grant', async () => {
  let ctx
  ctx = setup((request) => {
    ctx.replaced = ctx.replaceService()
    return approve(request)
  })
  const result = await ctx.run()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-failed')
  assert.match(String(result.message), /重新加载/)
  assert.equal(ctx.calls.length, 0, '旧服务实例不得收到 approvePlan')
  assert.equal(ctx.replaced.calls.length, 0, '替换后的服务实例不得收到 approvePlan')
  assert.equal(ctx.grants.length, 0, '不得创建或消费任何确认能力')
})

test('service unloaded while awaiting answer: reject with zero approve and zero capability grant', async () => {
  let ctx
  ctx = setup((request) => {
    ctx.unloadService()
    return approve(request)
  })
  const result = await ctx.run()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-failed')
  assert.match(String(result.message), /重新加载/)
  assert.equal(ctx.calls.length, 0)
  assert.equal(ctx.grants.length, 0)
})

test('AbortError 的数字 code 归一为字符串 confirmation-aborted，不透出 20', async () => {
  const ctx = setup(() => {
    throw new DOMException('the operation was aborted', 'AbortError')
  })
  const result = await ctx.run()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-aborted')
  assert.equal(typeof result.code, 'string', 'code 必须是字符串，而不是 DOMException 的 20')
  assert.notEqual(String(result.code), '20')
  assert.equal(ctx.calls.length, 0)
  assert.equal(ctx.grants.length, 0)
})

test('非 AbortError 但带数字 code 的错误同样只返回字符串 confirmation-failed', async () => {
  const ctx = setup(() => {
    const error = new Error('boom')
    error.code = 20
    throw error
  })
  const result = await ctx.run()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-failed')
  assert.equal(typeof result.code, 'string')
  assert.notEqual(String(result.code), '20')
  assert.equal(ctx.calls.length, 0)
  assert.equal(ctx.grants.length, 0)
})

// ---------------------------------------------------------------- adopt_hub 接管确认（独立于方案批准能力）

function adoptionSetup({ respond } = {}) {
  const agent = { session: { id: 'hub-A', header: {} } }
  const state = {
    hubBindings: {},
    tasks: { t1: { id: 't1', title: '入口分析', status: 'analysis_running' } },
  }
  const service = { store: { read: async () => structuredClone(state) } }
  let current = service
  let liveAgent = agent
  const asked = []
  const ask = async (request) => {
    asked.push({ agent: request.agent, questions: structuredClone(request.questions), signal: request.signal })
    return respond(request, { state, asked })
  }
  const run = createHubAdoptionConfirmation({
    resolveService: () => current,
    resolveAgent: async () => liveAgent,
    ask,
  })
  const makeContext = (overrides = {}) => ({
    operation: 'adopt_hub',
    taskId: 't1',
    sessionId: 'hub-A',
    agent,
    signal: new AbortController().signal,
    callId: 'call-adopt',
    from: 'unbound',
    fromSessionId: null,
    toSessionId: 'hub-A',
    service,
    frozenBinding: undefined,
    taskSummary: { id: 't1', title: '入口分析', status: 'analysis_running' },
    ...overrides,
  })
  return {
    agent,
    asked,
    state,
    service,
    run: (overrides) => run(makeContext(overrides)),
    makeContext,
    replaceService: (next = service) => { current = next },
    replaceAgent: (next = agent) => { liveAgent = next },
  }
}

function approveAdoption(request) {
  const q = request.questions[0]
  return { answers: [{ id: q.id, selected: ['接管到当前会话'] }] }
}

test('adopt 确认卡展示精确原/目标会话，approve 返回确认但不写绑定', async () => {
  const ctx = adoptionSetup({ respond: approveAdoption })
  const result = await ctx.run()
  assert.equal(result.ok, true)
  assert.ok(result.confirmedAt)
  assert.equal(ctx.asked.length, 1)
  assert.equal(ctx.asked[0].agent, ctx.agent, 'ask 必须收到真实 agent（供 assertLiveRoot）')
  const question = ctx.asked[0].questions[0]
  assert.deepEqual(question.options.map((item) => item.label), ['接管到当前会话', '取消'])
  assert.equal(question.intent, undefined, 'generic 单选卡，不使用 approval intent')
  assert.ok(question.question.includes('t1'))
  assert.ok(question.question.includes('未绑定'))
  assert.ok(question.question.includes('hub-A'))
  assert.ok(question.detail.includes('原归属：'))
  assert.ok(question.detail.includes('未绑定'))
  assert.ok(question.detail.includes('目标归属：'))
  assert.ok(question.detail.includes('hub-A'))
  assert.ok(question.detail.includes('不会自动开始实施'))
  // 确认函数不写绑定：CAS 只发生在门面。
  assert.deepEqual(ctx.state.hubBindings, {})
})

test('adopt detail 按字面展示用户可控 title（反斜线与围栏不注入）', async () => {
  const title = '入口\\分析 ```x```\n结束'
  const ctx = adoptionSetup({ respond: approveAdoption })
  const result = await ctx.run({ taskSummary: { id: 't1', title, status: 'analysis_running' } })
  assert.equal(result.ok, true)
  const detail = ctx.asked[0].questions[0].detail
  const block = assertLiteralCodeBlock(detail, title)
  const longest = (block.body.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0)
  assert.ok(block.fence.length > longest, 'title 围栏必须长于内容最长连续反引号')
})

test('adopt 确认严格拒绝 skip/custom/取消/多题多选/错误 id', async () => {
  const cases = [
    () => ({ answers: [{ id: 'x', selected: [] }] }),
    () => ({ answers: [{ id: 'q', selected: [], custom: '我自己接管' }] }),
    () => ({ answers: [{ id: 'q', selected: ['取消'] }] }),
    () => ({ answers: [{ id: 'q', selected: ['接管到当前会话', '取消'] }] }),
    () => ({ answers: [] }),
    () => ({ answers: [{ id: 'q', selected: ['接管到当前会话'] }, { id: 'q2', selected: ['接管到当前会话'] }] }),
  ]
  for (const makeAnswer of cases) {
    const ctx = adoptionSetup({
      respond(request) {
        const q = request.questions[0]
        const answer = makeAnswer()
        // 把占位 id 换成真实 question id，仅错误 id 场景保留错误值。
        return {
          answers: answer.answers.map((row) => (row.id === 'q' ? { ...row, id: q.id } : row)),
        }
      },
    })
    const result = await ctx.run()
    assert.equal(result.ok, false)
    assert.equal(result.code, 'not-confirmed')
    assert.deepEqual(ctx.state.hubBindings, {})
  }
})

test('adopt 超时/取消：AbortError 转为 confirmation-aborted，绝不当作确认', async () => {
  const ctx = adoptionSetup({
    respond: async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    },
  })
  const result = await ctx.run()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'confirmation-aborted')
})

test('adopt 等待期间 service reload / agent 失效 / 绑定变化都拒绝', async () => {
  // service reload：确认返回后 snapshot 发现 resolveService 已换实例。
  const reloadCtx = adoptionSetup({
    respond(request, { }) {
      reloadCtx.replaceService({ store: { read: async () => ({}) } })
      return approveAdoption(request)
    },
  })
  const reloaded = await reloadCtx.run()
  assert.equal(reloaded.ok, false)
  assert.equal(reloaded.code, 'service-reloaded')

  // agent 失效：等待后 resolveAgent 不再是同一实例。
  const agentCtx = adoptionSetup({
    respond(request) {
      agentCtx.replaceAgent({ session: { id: 'hub-A', header: { origin: 'subagent' } } })
      return approveAdoption(request)
    },
  })
  const agentGone = await agentCtx.run()
  assert.equal(agentGone.ok, false)
  assert.equal(agentGone.code, 'agent-invalid')

  // 绑定变化：等待期间其他会话接管。
  const bindingCtx = adoptionSetup({
    respond(request, { state }) {
      state.hubBindings.t1 = { sessionId: 'hub-B', boundAt: 'taken' }
      return approveAdoption(request)
    },
  })
  const changed = await bindingCtx.run()
  assert.equal(changed.ok, false)
  assert.equal(changed.code, 'stale-binding')
})

test('adopt 原归属为其他会话：卡片展示旧会话 id 且 frozenBinding 精确校验', async () => {
  const frozenBinding = { sessionId: 'hub-B', boundAt: 'b1' }
  const ctx = adoptionSetup({ respond: approveAdoption })
  ctx.state.hubBindings.t1 = structuredClone(frozenBinding)
  const result = await ctx.run({
    from: 'other-session',
    fromSessionId: 'hub-B',
    frozenBinding,
  })
  assert.equal(result.ok, true)
  const question = ctx.asked[0].questions[0]
  assert.ok(question.question.includes('中枢会话 hub-B'))
  assert.ok(question.question.includes('中枢会话 hub-A'))
  assert.ok(question.detail.includes('原归属：'))
  assert.ok(question.detail.includes('中枢会话 hub-B'))
})

test('adopt 同任务并发确认卡去重（confirmation-pending）', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const ctx = adoptionSetup({
    respond: async (request) => {
      await gate
      return approveAdoption(request)
    },
  })
  const first = ctx.run()
  await Promise.resolve()
  const second = await ctx.run()
  assert.equal(second.ok, false)
  assert.equal(second.code, 'confirmation-pending')
  release()
  assert.equal((await first).ok, true)
})