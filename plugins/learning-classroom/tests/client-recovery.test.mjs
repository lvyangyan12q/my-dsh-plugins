import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
const globals = {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Node: dom.window.Node,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  navigator: dom.window.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}
for (const [key, value] of Object.entries(globals)) {
  try { Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }) } catch { /* ignore */ }
}

const React = await import('react')
const { createRoot } = await import('react-dom/client')
const act = React.act ?? (await import('react-dom/test-utils')).act
const h = React.createElement
const { CoursePlanPanel } = await import('../src/course-plan-panel.tsx')

function findButton(container, label) {
  return [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes(label))
}

function makePlan(overrides = {}) {
  return {
    spaceId: 'space-r',
    requestId: '11111111-1111-4111-8111-111111111111',
    goal: '理解条件概率',
    version: 2,
    status: 'draft',
    confirmed: true,
    activeLessonId: 'l2',
    completedLessonIds: ['l1'],
    finalTask: '完成分母判断',
    rationale: '按先修顺序',
    archivedLessons: [
      { id: 'old-1', question: '旧课节历史', outcome: '旧成果', minutes: 10, prerequisites: [], concepts: ['旧'], sources: [], lecturePath: '讲义/old.md' },
    ],
    lessons: [
      { id: 'l1', question: '第一课：样本空间', outcome: '会列样本', minutes: 10, prerequisites: [], concepts: ['样本'], sources: [], lecturePath: '讲义/01.md' },
      { id: 'l2', question: '第二课：条件分母', outcome: '会找分母', minutes: 15, prerequisites: ['l1'], concepts: ['分母'], sources: [], lecturePath: null },
    ],
    ...overrides,
  }
}

function makeDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function mountPanel(props) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(h(CoursePlanPanel, props))
  })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
  return {
    container,
    unmount: () => act(async () => { root.unmount(); container.remove() }),
  }
}

test('断网重连先核对原生任务与已发布文件，不盲目重发，已有内容可读', async () => {
  let plan = makePlan({ lessonRequestId: '22222222-2222-4222-8222-222222222222' })
  let snapshotChecks = 0
  let promptCount = 0
  const previewed = []
  const opened = []

  const sessions = {
    create: async () => 'teacher-r',
    retain: sessionId => ({
      sessionId,
      ready: Promise.resolve(),
      release() {},
      binding: {
        sessionId,
        session: {
          sessionId,
          getSnapshot: () => {
            snapshotChecks++
            return { openState: 'open', busy: true }
          },
          prompt: async () => {
            promptCount++
            return { ok: true }
          },
        },
      },
    }),
  }

  const client = {
    readPlan: async () => structuredClone(plan),
    readPractice: async () => ({ schemaVersion: 1, spaceId: 'space-r', attempts: [], viewedLessons: [], completedLessons: [] }),
    command: async () => ({ spaces: [{ id: 'space-r', cwd: '/tmp/r', sessionId: 'teacher-r' }] }),
    startLesson: async () => structuredClone(plan),
  }

  const space = { id: 'space-r', cwd: '/tmp/r', sessionId: 'teacher-r', title: '概率', directory: '概率', notePath: '笔记/随笔.md', createdAt: '2026-01-01', lecturePath: '讲义/01.md', linkedLectures: [], layout: {}, readingPosition: { path: null, scrollTop: 0 } }

  // 1) Reconnect while file is NOT yet published and native task is still running
  const first = await mountPanel({
    client,
    sessions,
    space,
    designSpace: { current: null },
    onLecture: path => opened.push(path),
    onPreview: path => previewed.push(path),
    onView: () => {},
  })
  try {
    assert.ok(snapshotChecks >= 1, '重连应先核对原生会话任务状态')
    assert.equal(promptCount, 0, '请求结果未确认时不得盲目重发')
    assert.match(first.container.textContent, /原生老师任务仍在运行/)
    assert.match(first.container.textContent, /核对状态|重新读取/)

    // Existing published content remains readable
    const readExisting = findButton(first.container, '预习')
    assert.ok(readExisting)
    await act(async () => { readExisting.click() })
    assert.deepEqual(previewed, ['讲义/01.md'])
  } finally {
    await first.unmount()
  }

  // 2) While offline, the file gets published; on next reconnect, it is detected without resending
  plan = makePlan({
    lessons: [
      { id: 'l1', question: '第一课：样本空间', outcome: '会列样本', minutes: 10, prerequisites: [], concepts: ['样本'], sources: [], lecturePath: '讲义/01.md' },
      { id: 'l2', question: '第二课：条件分母', outcome: '会找分母', minutes: 15, prerequisites: ['l1'], concepts: ['分母'], sources: [], lecturePath: '讲义/02.md' },
    ],
  })
  const second = await mountPanel({
    client,
    sessions,
    space,
    designSpace: { current: null },
    onLecture: path => opened.push(path),
    onPreview: path => previewed.push(path),
    onView: () => {},
  })
  try {
    assert.equal(promptCount, 0, '已发布文件在重连核对后不应重发请求')
    assert.match(second.container.textContent, /讲义\/02\.md/)
    assert.ok(findButton(second.container, '打开本课'))
  } finally {
    await second.unmount()
  }
})

test('分别演示停止与关闭面板：停止通知宿主且迟到/旧计划结果不覆盖新课不跳课；关闭不取消宿主请求', async () => {
  const plan = makePlan()
  const startedDeferred = makeDeferred()
  const stopCalls = []
  const opened = []
  const promptDeferred = makeDeferred()

  const sessions = {
    create: async () => 'teacher-r',
    retain: sessionId => ({
      sessionId,
      ready: Promise.resolve(),
      release() {},
      binding: {
        sessionId,
        session: {
          sessionId,
          getSnapshot: () => ({ openState: 'open' }),
          prompt: async () => promptDeferred.promise,
        },
      },
    }),
  }

  const client = {
    readPlan: async () => structuredClone(plan),
    readPractice: async () => ({ schemaVersion: 1, spaceId: 'space-r', attempts: [], viewedLessons: [], completedLessons: [] }),
    command: async () => ({ spaces: [{ id: 'space-r', cwd: '/tmp/r', sessionId: 'teacher-r' }] }),
    startLesson: async () => startedDeferred.promise,
    stopLesson: async input => {
      stopCalls.push(input)
      return structuredClone(plan)
    },
  }
  const space = { id: 'space-r', cwd: '/tmp/r', sessionId: 'teacher-r', title: '概率', directory: '概率', notePath: '笔记/随笔.md', createdAt: '2026-01-01', lecturePath: '讲义/01.md', linkedLectures: [], layout: {}, readingPosition: { path: null, scrollTop: 0 } }

  // Part A: Explicit STOP
  const panelA = await mountPanel({
    client,
    sessions,
    space,
    designSpace: { current: null },
    onLecture: path => opened.push(path),
    onView: () => {},
  })
  try {
    const startBtn = findButton(panelA.container, '重试生成本课')
    assert.ok(startBtn)
    await act(async () => { startBtn.click(); await Promise.resolve() })
    const stopBtn = findButton(panelA.container, '停止等待')
    assert.ok(stopBtn)
    await act(async () => { stopBtn.click(); await Promise.resolve() })
    assert.match(panelA.container.textContent, /已停止等待/)

    // Late resolution with an OLD plan requestId / different lecture must NOT jump or overwrite
    await act(async () => {
      startedDeferred.resolve(makePlan({
        requestId: '99999999-9999-4999-8999-999999999999',
        version: 1,
        lessons: [
          { id: 'l1', question: '旧课', outcome: '旧', minutes: 10, prerequisites: [], concepts: ['旧'], sources: [], lecturePath: '讲义/old.md' },
          { id: 'l2', question: '旧第二课', outcome: '旧', minutes: 15, prerequisites: ['l1'], concepts: ['旧'], sources: [], lecturePath: '讲义/stale-l2.md' },
        ],
      }))
      await Promise.resolve()
      await Promise.resolve()
    })
    assert.deepEqual(opened, [], '停止后的迟到结果不得跳课')
    assert.doesNotMatch(panelA.container.textContent, /旧第二课/, '停止后的旧计划结果不得覆盖新课')
  } finally {
    await panelA.unmount()
  }

  // Part B: Close panel (unmount) does NOT invoke stopLesson
  const stopCallsBeforeClose = stopCalls.length
  const closeDeferred = makeDeferred()
  client.startLesson = async () => closeDeferred.promise
  const panelB = await mountPanel({
    client,
    sessions,
    space,
    designSpace: { current: null },
    onLecture: path => opened.push(path),
    onView: () => {},
  })
  const startBtnB = findButton(panelB.container, '重试生成本课')
  await act(async () => { startBtnB.click(); await Promise.resolve() })
  await panelB.unmount()
  assert.equal(stopCalls.length, stopCallsBeforeClose, '关闭面板不应发送 stopLesson 取消宿主任务')
  closeDeferred.resolve(makePlan({ lessons: [plan.lessons[0], { ...plan.lessons[1], lecturePath: '讲义/late-after-close.md' }] }))
  await Promise.resolve()
  assert.deepEqual(opened, [], '面板关闭后的迟到结果不得跳课')
})

test('重复点击完成并继续只发送一次请求，alreadyCompleted 时不重发提示词', async () => {
  const plan = makePlan({
    lessons: [
      { id: 'l1', question: '第一课', outcome: '会列样本', minutes: 10, prerequisites: [], concepts: ['样本'], sources: [], lecturePath: '讲义/01.md' },
      { id: 'l2', question: '第二课', outcome: '会找分母', minutes: 15, prerequisites: ['l1'], concepts: ['分母'], sources: [], lecturePath: null },
    ],
  })
  let completeCalls = 0
  let promptCalls = 0
  const completeDeferred = makeDeferred()

  const sessions = {
    create: async () => 'teacher-r',
    retain: sessionId => ({
      sessionId,
      ready: Promise.resolve(),
      release() {},
      binding: {
        sessionId,
        session: {
          sessionId,
          getSnapshot: () => ({ openState: 'open' }),
          prompt: async () => { promptCalls++; return { ok: true } },
        },
      },
    }),
  }

  const client = {
    readPlan: async () => structuredClone(plan),
    readPractice: async () => ({ schemaVersion: 1, spaceId: 'space-r', attempts: [], viewedLessons: [], completedLessons: [] }),
    command: async () => ({ spaces: [{ id: 'space-r', cwd: '/tmp/r', sessionId: 'teacher-r' }] }),
    completeLesson: async () => {
      completeCalls++
      return completeDeferred.promise
    },
  }
  const space = { id: 'space-r', cwd: '/tmp/r', sessionId: 'teacher-r', title: '概率', directory: '概率', notePath: '笔记/随笔.md', createdAt: '2026-01-01', lecturePath: '讲义/01.md', linkedLectures: [], layout: {}, readingPosition: { path: null, scrollTop: 0 } }

  const panel = await mountPanel({
    client,
    sessions,
    space,
    designSpace: { current: null },
    onLecture: () => {},
    onView: () => {},
  })
  try {
    const btn = findButton(panel.container, '完成结课') ?? findButton(panel.container, '完成并继续')
    assert.ok(btn)
    await act(async () => {
      btn.click()
      btn.click()
      await Promise.resolve()
    })
    assert.equal(completeCalls, 1, '同步重复点击只应发送一次请求')

    await act(async () => {
      completeDeferred.resolve({
        plan: structuredClone(plan),
        nextLessonId: 'l2',
        completed: true,
        finished: false,
        alreadyCompleted: true,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    assert.equal(promptCalls, 0, 'alreadyCompleted 为 true 时不应重复向老师发送生成请求')
  } finally {
    await panel.unmount()
  }
})

test('拒绝审批或会话绑定失败时显示明确恢复入口，保留原始草稿与历史', async () => {
  const plan = makePlan()
  let mode = 'approval'
  const sessions = {
    create: async () => 'teacher-r',
    retain: sessionId => ({
      sessionId,
      ready: Promise.resolve(),
      release() {},
      binding: {
        sessionId,
        session: {
          sessionId,
          getSnapshot: () => ({ openState: 'open' }),
          prompt: async () => ({ ok: false, error: { message: '用户拒绝审批' } }),
        },
      },
    }),
  }

  const client = {
    readPlan: async () => structuredClone(plan),
    readPractice: async () => ({ schemaVersion: 1, spaceId: 'space-r', attempts: [], viewedLessons: [], completedLessons: [] }),
    command: async () => {
      if (mode === 'bind') throw new Error('绑定写入失败')
      return { spaces: [{ id: 'space-r', cwd: '/tmp/r', sessionId: 'teacher-r' }] }
    },
    startLesson: async () => structuredClone({ ...plan, lessonRequestId: '33333333-3333-4333-8333-333333333333' }),
  }

  const space = { id: 'space-r', cwd: '/tmp/r', sessionId: 'teacher-r', title: '概率', directory: '概率', notePath: '笔记/随笔.md', createdAt: '2026-01-01', lecturePath: '讲义/01.md', linkedLectures: [], layout: {}, readingPosition: { path: null, scrollTop: 0 } }
  const panel1 = await mountPanel({
    client,
    sessions,
    space,
    designSpace: { current: null },
    onLecture: () => {},
    onView: () => {},
  })
  try {
    await act(async () => { findButton(panel1.container, '重试生成本课').click(); await Promise.resolve(); await Promise.resolve() })
    assert.match(panel1.container.textContent, /审批已拒绝/)
    assert.ok(findButton(panel1.container, '保留草稿，重新发起'))
    assert.match(panel1.container.textContent, /旧课节历史/, '失败后仍保留历史课节')
    assert.match(panel1.container.textContent, /第二课：条件分母/, '失败后仍保留原始草稿')
  } finally {
    await panel1.unmount()
  }

  // Bind failure when space has no sessionId yet
  mode = 'bind'
  const unboundSpace = { ...space, sessionId: null }
  const panel2 = await mountPanel({
    client,
    sessions,
    space: unboundSpace,
    designSpace: { current: null },
    onLecture: () => {},
    onView: () => {},
  })
  try {
    await act(async () => { findButton(panel2.container, '重试生成本课').click(); await Promise.resolve(); await Promise.resolve() })
    assert.match(panel2.container.textContent, /老师会话绑定失败/)
    assert.ok(findButton(panel2.container, '重试绑定会话'))
    assert.match(panel2.container.textContent, /旧课节历史/)
  } finally {
    await panel2.unmount()
  }
})
