import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
const globals = {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Node: dom.window.Node,
  Event: dom.window.Event,
  navigator: dom.window.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}
for (const [key, value] of Object.entries(globals)) {
  try { Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }) } catch { /* Node may own navigator. */ }
}

const React = await import('react')
const { createRoot } = await import('react-dom/client')
const act = React.act ?? (await import('react-dom/test-utils')).act
const h = React.createElement
const { ClassroomPanel, apply, inject, panelId } = await import('../src/classroom-panel.tsx')

const unsetView = { vault: { path: null, status: 'unset', reason: null, hint: '请选择一个已存在的本地目录作为知识文件库。' }, spaces: [], currentSpaceId: null }
const readyView = { vault: { path: 'D:/知识库', status: 'ready', reason: null, hint: '' }, spaces: [], currentSpaceId: null }

function fakeClient(initial) {
  let view = structuredClone(initial)
  const calls = []
  const handlers = {
    'vault-choose': input => ({ ...view, vault: { ...view.vault, path: input.path, status: 'ready', reason: null, hint: '' } }),
    'space-create': input => {
      const space = { id: 'space-1', title: input.title, directory: input.title, notePath: '笔记/我的笔记.md', createdAt: '2026-11-09T00:00:00.000Z' }
      return { ...view, spaces: [...view.spaces, space], currentSpaceId: space.id }
    },
    'space-open': input => ({ ...view, currentSpaceId: input.spaceId }),
  }
  return {
    calls,
    async load() { return structuredClone(view) },
    async command(input) {
      calls.push(input)
      const handler = handlers[input.action]
      if (!handler) throw new Error(`未知命令：${input.action}`)
      view = handler(input)
      return structuredClone(view)
    },
    async listLectures(spaceId) {
      return { spaceId, lectures: [], selectedPath: null, missingSelection: null, folderMissing: false }
    },
    async readLecture(_spaceId, path) {
      throw new Error(`还没有讲义文件：${path}`)
    },
    async listNotes() {
      return { notes: [{ path: '笔记/我的笔记.md', name: '我的笔记.md' }], defaultPath: '笔记/我的笔记.md' }
    },
    async readNote(_spaceId, path) {
      return { path, content: '# 我的笔记\n\n', version: 'version-1', updatedAt: '2026-11-09T00:00:00.000Z' }
    },
    async saveNote(input) {
      return { path: input.path, version: 'version-2', savedAt: '2026-11-09T00:01:00.000Z' }
    },
    set(next) { view = structuredClone(next) },
  }
}

async function settle() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function mount(client, sessions) {
  const container = dom.window.document.getElementById('root')
  container.replaceChildren()
  const root = createRoot(container)
  await act(async () => { root.render(h(ClassroomPanel, { client, sessions })) })
  await settle()
  return {
    document: dom.window.document,
    text: () => container.textContent,
    async click(button) { await act(async () => { button.click() }); await settle() },
    async type(input, value) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(input, value)
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      await settle()
    },
    async submit(form) { await act(async () => { form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })) }); await settle() },
    async unmount() { await act(async () => { root.unmount() }) },
  }
}

function findButton(document, label) {
  return [...document.querySelectorAll('button')].find(button => button.textContent.includes(label))
}

test('首次打开只填目标即可提交，在此之前不创建空间', async () => {
  const client = fakeClient({ ...unsetView, suggestedVaultPath: 'D:/学习课堂' })
  const ui = await mount(client)
  try {
    const submit = findButton(ui.document, '设计课程')
    assert.ok(submit?.disabled)
    assert.equal(ui.document.querySelector('[aria-label="知识文件库路径"]').value, 'D:/学习课堂')
    await ui.type(ui.document.querySelector('input[aria-label="学习目标"]'), '理解 30/40 的分母')
    assert.deepEqual(client.calls, [])
    await ui.click(submit)
    assert.deepEqual(client.calls, [{ action: 'space-create', title: '理解 30-40 的分母', goal: '理解 30/40 的分母', vaultPath: 'D:/学习课堂' }])
  } finally {
    await ui.unmount()
  }
})

test('未选择知识库时显示可操作空状态，不出现四区课堂', async () => {
  const client = fakeClient(unsetView)
  const ui = await mount(client)
  try {
    assert.match(ui.text(), /选择知识文件库/)
    assert.ok(ui.document.querySelector('input[aria-label="知识文件库路径"]'))
    assert.ok(findButton(ui.document, '选择此目录'))
    assert.equal(ui.document.querySelector('[aria-label="课程目录"]'), null)
    assert.equal(ui.document.querySelector('[aria-label="老师对话"]'), null)
  } finally {
    await ui.unmount()
  }
})

test('选择已存在目录后进入创建学习空间流程', async () => {
  const client = fakeClient(unsetView)
  const ui = await mount(client)
  try {
    const input = ui.document.querySelector('input[aria-label="知识文件库路径"]')
    await ui.type(input, 'D:/知识库')
    await ui.click(findButton(ui.document, '选择此目录'))
    assert.deepEqual(client.calls[0], { action: 'vault-choose', path: 'D:/知识库' })
    assert.match(ui.text(), /D:\/知识库/)
    assert.ok(ui.document.querySelector('input[aria-label="学习目标"]'))
  } finally {
    await ui.unmount()
  }
})

test('创建学习空间后显示四区骨架，会话服务缺失时是真实错误而不是假聊天', async () => {
  const client = fakeClient(readyView)
  const ui = await mount(client)
  try {
    const input = ui.document.querySelector('input[aria-label="学习目标"]')
    await ui.type(input, '线性代数')
    await ui.submit(ui.document.querySelector('form[aria-label="创建学习空间"]'))
    assert.deepEqual(client.calls[0], { action: 'space-create', title: '线性代数', goal: '线性代数', vaultPath: 'D:/知识库' })

    for (const label of ['课程目录', '讲义', '我的笔记', '老师对话']) {
      assert.ok(ui.document.querySelector(`[aria-label="${label}"]`), `${label} 区应存在`)
    }
    assert.match(ui.document.querySelector('[aria-label="讲义"]').textContent, /还没有讲义/)
    assert.match(ui.document.querySelector('[aria-label="我的笔记"]').textContent, /笔记\/我的笔记\.md/)
    const conversation = ui.document.querySelector('[aria-label="老师对话"]')
    assert.match(conversation.textContent, /老师会话服务不可用/)
    assert.doesNotMatch(conversation.textContent, /你好|我是老师|已连接/)
    assert.equal(conversation.querySelector('textarea, [contenteditable="true"]'), null)
    assert.equal(conversation.querySelector('[data-testid="composer"]'), null)
    assert.equal(ui.document.querySelectorAll('[aria-label="老师对话"]').length, 1)
  } finally {
    await ui.unmount()
  }
})

test('创建学习空间时可填写学习目标并随创建命令保存', async () => {
  const client = fakeClient(readyView)
  const ui = await mount(client)
  try {
    await ui.type(ui.document.querySelector('input[aria-label="学习空间名称"]'), '线性代数')
    await ui.type(ui.document.querySelector('input[aria-label="学习目标"]'), '会算行列式')
    await ui.submit(ui.document.querySelector('form[aria-label="创建学习空间"]'))
    assert.deepEqual(client.calls[0], { action: 'space-create', title: '线性代数', goal: '会算行列式', vaultPath: 'D:/知识库' })
  } finally {
    await ui.unmount()
  }
})

test('操作失败时显示可操作错误而不是裸异常', async () => {
  const client = fakeClient(readyView)
  client.command = async () => { throw new Error('知识文件库目录不可写：D:/知识库') }
  const ui = await mount(client)
  try {
    await ui.type(ui.document.querySelector('input[aria-label="学习目标"]'), '线性代数')
    await ui.submit(ui.document.querySelector('form[aria-label="创建学习空间"]'))
    const alert = ui.document.querySelector('[role="alert"]')
    assert.ok(alert)
    assert.match(alert.textContent, /不可写/)
  } finally {
    await ui.unmount()
  }
})

test('读取状态失败时可重试', async () => {
  const client = fakeClient(unsetView)
  let attempts = 0
  const load = client.load
  client.load = async () => { if (attempts++ === 0) throw new Error('连接学习课堂失败'); return load() }
  const ui = await mount(client)
  try {
    assert.match(ui.document.querySelector('[role="alert"]').textContent, /连接学习课堂失败/)
    await ui.click(findButton(ui.document, '重试'))
    assert.match(ui.text(), /选择知识文件库/)
    assert.equal(ui.document.querySelector('[role="alert"]'), null)
  } finally {
    await ui.unmount()
  }
})

test('侧栏登记「学习课堂」，主面板使用同名 key 并声明自有 session 子 seat', async () => {
  const registrations = [], disposers = []
  const remoteSession = {
    async canOpenWorkspacePath() { return { ok: true, value: true } },
    async openWorkspacePath() { return { ok: true, value: { opened: true } } },
  }
  const ctx = {
    sessions: { async create() { return 'session-1' }, retain() { throw new Error('测试不应取得引用') } },
    get: name => (name === 'remote.session' ? remoteSession : undefined),
    slots: {
      inject: (_name, install) => install(),
      register: (spec, component) => { registrations.push({ spec, component }); return () => {} },
    },
    effect: install => { const dispose = install(); if (typeof dispose === 'function') disposers.push(dispose) },
  }
  apply(ctx)
  const sidebar = registrations.find(row => row.spec.name === 'sidebar.panellist')
  assert.ok(sidebar)
  assert.equal(sidebar.spec.id, panelId)
  assert.equal(sidebar.spec.label(), '学习课堂')
  const main = registrations.find(row => row.spec.name === 'main')
  assert.ok(main)
  assert.equal(main.spec.key, panelId)
  assert.equal(main.component, ClassroomPanel)
  // The public Client composition contract: a package that reads
  // `ctx.remote.session` must declare both `remote` and `remote.session`, and
  // its client bundle must load the Gateway/Remote/Session-controller rows first.
  assert.ok(inject.includes('remote'), `inject 缺少 remote：${inject.join('、')}`)
  assert.ok(inject.includes('remote.session'), `inject 缺少 remote.session：${inject.join('、')}`)
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const clientInject = manifest.dsh?.client?.inject ?? []
  for (const packageName of [
    '@deepseek-ai/dsh-api-gateway',
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-api-session-controller',
  ]) {
    assert.ok(clientInject.includes(packageName), `dsh.client.inject 缺少 ${packageName}：${clientInject.join('、')}`)
  }
  // The main panel receives the public Remote-backed native-open seam, and its
  // capability probe reaches the documented Session Remote method.
  const injected = main.spec.inject()
  assert.deepEqual(await injected.nativeOpen.probe(), { available: true, reason: null })
  for (const dispose of disposers.reverse()) dispose()
})

test('目录不可写时保留目标和选填项，改用已有库再次提交', async () => {
  const client = fakeClient({ ...unsetView, suggestedVaultPath: 'D:/学习课堂' })
  const send = client.command
  client.command = async input => {
    if (input.vaultPath === 'D:/学习课堂') throw new Error('知识文件库不可写')
    return send(input)
  }
  const ui = await mount(client)
  const input = name => ui.document.querySelector('input[aria-label="' + name + '"]')
  try {
    await ui.type(input('学习目标'), '学会条件概率')
    await ui.click(ui.document.querySelector('summary'))
    await ui.type(input('已有基础'), '懂分数')
    await ui.type(input('每天时长'), '20 分钟')
    await ui.type(input('参考资料'), '概率论第 3 章')
    await ui.click(findButton(ui.document, '设计课程'))
    assert.match(ui.document.querySelector('[role="alert"]').textContent, /不可写/)
    await ui.type(input('知识文件库路径'), 'D:/已有库')
    await ui.click(findButton(ui.document, '设计课程'))
    assert.deepEqual(client.calls, [{
      action: 'space-create', title: '学会条件概率', vaultPath: 'D:/已有库',
      goal: '学会条件概率\n\n已有基础：懂分数\n每天时长：20 分钟\n参考资料：概率论第 3 章',
    }])
  } finally {
    await ui.unmount()
  }
})
test('重开课表展示排课依据、缺失来源和先修，无须生成正文', async () => {
  const client = fakeClient({ ...readyView, currentSpaceId:'s', spaces:[{ id:'s', title:'概率', directory:'概率', notePath:'笔记/我的笔记.md' }] })
  client.readPlan = async () => ({
    spaceId:'s', status:'draft', version:1, goal:'理解概率', rationale:'控制在15分钟内', finalTask:'判断分母',
    lessons:[{ id:'a', question:'分母是什么？', minutes:15, outcome:'选取样本空间', concepts:['分母'], sources:[], prerequisites:[], lecturePath:null }]
  })
  const ui = await mount(client)
  try {
    assert.match(ui.text(), /控制在15分钟内/)
    assert.match(ui.text(), /未提供来源/)
    assert.match(ui.text(), /分母是什么？/)
  } finally { await ui.unmount() }
})
test('设计课程自动请求排课，老师不可用仍保留原目标和重试入口', async () => {
  const client = fakeClient(readyView)
  let pending = null
  client.readPlan = async () => pending
  client.startPlan = async (spaceId, previous) => {
    pending = { spaceId, status:'pending', goal:'识别分母', requestId:previous ? 'second' : 'first' }
    return pending
  }
  const ui = await mount(client)
  try {
    await ui.type(ui.document.querySelector('input[aria-label="学习目标"]'), '识别分母')
    await ui.click(findButton(ui.document, '设计课程'))
    assert.equal(pending.requestId, 'first')
    assert.match(ui.document.querySelector('[aria-label="课程计划"]').textContent, /不可用.*识别分母/)
    await ui.click(findButton(ui.document, '重新排课'))
    assert.equal(pending.requestId, 'second')
    assert.equal(client.calls.length, 1)
  } finally { await ui.unmount() }
})

test('开始第一课仅发送当前问题，发布自动打开，再打开不再发送', async () => {
  const sessionId = 'teacher'
  const client = fakeClient({ ...readyView, currentSpaceId:'s', spaces:[{ id:'s', cwd:'here', sessionId, title:'概率', directory:'概率', notePath:'笔记/我的笔记.md' }] })
  const lesson = { id:'a', question:'分母是什么？', minutes:15, outcome:'选取样本空间', concepts:['分母'], sources:[], prerequisites:[], lecturePath:null }
  let plan = { spaceId:'s', status:'draft', requestId:'plan', version:1, goal:'理解概率', rationale:'循序渐进', finalTask:'判断分母',
    lessons:[lesson,{ ...lesson, id:'b', question:'分子是什么？' }] }
  client.readPlan = async () => plan
  client.startLesson = async input => {
    assert.equal(input.lessonId, 'a')
    return plan = { ...plan, confirmed:true, activeLessonId:'a', lessonRequestId:plan.lessons[0].lecturePath ? undefined : 'ticket' }
  }
  const reads = [], sends = []
  client.listLectures = async spaceId => ({
    spaceId, selectedPath:null, missingSelection:null, folderMissing:false,
    lectures:plan.lessons[0].lecturePath ? [{ path:'讲义/样本.md', title:'样本空间示例', chapter:'', kind:'markdown', fileName:'样本.md' }] : []
  })
  client.readLecture = async (_, path) => {
    reads.push(path)
    return { kind:'markdown', title:'分母', content:'列举结果', path, version:'1' }
  }
  const session = { sessionId, getSnapshot:() => ({openState:'open'}), prompt:async parts => {
    sends.push(parts[0].text)
    plan = { ...plan, lessonRequestId:undefined, lessons:[{ ...lesson, lecturePath:'讲义/样本.md' },plan.lessons[1]] }
    return {ok:true}
  } }
  const ui = await mount(client, { retain:() => ({sessionId, ready:Promise.resolve(), binding:{sessionId, session}, release(){} }) })
  try {
    assert.match(ui.text(), /逐课生成/)
    await ui.click(findButton(ui.document,'开始第一课'))
    assert.match(sends[0], /ticket/)
    assert.match(sends[0], /分母是什么/)
    assert.doesNotMatch(sends[0], /分子是什么/)
    assert.deepEqual(reads,['讲义/样本.md'])
    assert.match(ui.document.querySelector('[aria-label=课程目录]').textContent,/样本空间示例/)
    await ui.click(findButton(ui.document,'打开本课'))
    assert.equal(sends.length,1)
    assert.equal(reads.length,2)
  } finally { await ui.unmount() }
})
test('调整时即时比较时长、增删和先修冲突，取消后原计划仍生效', async () => {
  const client = fakeClient({ ...readyView, currentSpaceId:'s', spaces:[{ id:'s', title:'概率', directory:'概率', notePath:'笔记/我的笔记.md' }] })
  const a = { id:'a', question:'分母？', minutes:15, outcome:'选取样本空间', concepts:['分母'], sources:[], prerequisites:[], lecturePath:null }
  client.readPlan = async () => ({
    spaceId:'s', status:'draft', requestId:crypto.randomUUID(), version:1, goal:'理解概率', rationale:'短课', finalTask:'判断分母',
    lessons:[a,{...a,id:'b',question:'分子？',prerequisites:['a']}]
  })
  const saved = []
  client.revisePlan = async input => { saved.push(input); return {...input.base, version:2, lessons:input.lessons} }
  const ui = await mount(client)
  const click = label => ui.click(findButton(ui.document,label))
  try {
    await click('调整课程')
    await ui.type(ui.document.querySelector('input[aria-label="分母？ 用时"]'),'20')
    assert.match(ui.text(),/15 → 20 分钟/)
    await click('下移')
    assert.match(ui.text(),/分子？.*先修.*分母？/)
    assert.ok(findButton(ui.document,'确认调整').disabled)
    await click('删除')
    assert.match(ui.text(),/删除 · 分子？/)
    await click('添加课节')
    assert.match(ui.text(),/新增 ·/)
    await click('取消调整')
    assert.equal(saved.length,0)
    assert.match(ui.text(),/分母？ · 15 分钟/)
    await click('调整课程')
    const prerequisite = ui.document.querySelector('[aria-label="课程计划"] input[type="checkbox"]')
    await ui.click(prerequisite)
    assert.match(ui.text(),/先修循环.*分母？.*分子？/)
    await ui.click(prerequisite)
    await click('下移')
    await click('上移')
    await ui.type(ui.document.querySelector('input[aria-label="分母？ 用时"]'),'20')
    await click('确认调整')
    assert.equal(saved[0].lessons[0].minutes,20)
    assert.match(ui.text(),/第 2 版/)
  } finally { await ui.unmount() }
})
test('旧主题同名讲义须手选路径，取消整理不会保存', async () => {
  const client = fakeClient({ ...readyView, currentSpaceId:'s', spaces:[{ id:'s', title:'概率', directory:'概率', notePath:'笔记/我的笔记.md' }] })
  client.readPlan = async () => null
  client.listLectures = async spaceId => ({spaceId, lectures:['甲','乙'].map(chapter => ({
    chapter,title:'分母',path:'讲义/'+chapter+'/分母.md',fileName:'分母.md',kind:'markdown',source:'lectures',missing:false
  }))})
  const saved = []
  client.revisePlan = async input => { saved.push(input); return {...input, status:'draft', version:1} }
  const ui = await mount(client)
  const click = label => ui.click(findButton(ui.document,label))
  try {
    await click('整理为课程')
    assert.ok(findButton(ui.document,'确认整理').disabled)
    await click('取消整理')
    assert.equal(saved.length,0)
    await click('整理为课程')
    const select = ui.document.querySelector('select[aria-label="分母 讲义"]')
    await act(async () => {
      select.value = '讲义/乙/分母.md'
      select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))
    })
    await click('确认整理')
    assert.deepEqual(saved[0].lessons.map(row=>row.lecturePath),['讲义/乙/分母.md'])
  } finally { await ui.unmount() }
})
