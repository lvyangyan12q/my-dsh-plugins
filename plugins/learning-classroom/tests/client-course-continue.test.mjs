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
const { nextIncompleteLesson } = await import('../src/course-plan.ts')
const { createEmptyPracticeRecord, recordPracticeAttempt, subwayConditionQuestion } = await import('../src/practice.ts')

function findButton(container, label) {
  return [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes(label))
}

function makeThreeLessonPlan(overrides = {}) {
  return {
    spaceId: 'space-1',
    requestId: '11111111-1111-4111-8111-111111111111',
    goal: '理解条件概率',
    version: 1,
    status: 'draft',
    confirmed: true,
    activeLessonId: 'l1',
    completedLessonIds: [],
    finalTask: '完成三道分母判断',
    rationale: '按先修顺序',
    lessons: [
      { id: 'l1', question: '第一课：样本空间', outcome: '会列样本', minutes: 10, prerequisites: [], concepts: ['样本'], sources: [], lecturePath: '讲义/01.md' },
      { id: 'l2', question: '第二课：条件分母', outcome: '会找分母', minutes: 15, prerequisites: ['l1'], concepts: ['分母'], sources: [], lecturePath: '讲义/02.md' },
      { id: 'l3', question: '第三课：换题验证', outcome: '会迁移', minutes: 15, prerequisites: ['l2'], concepts: ['迁移'], sources: [], lecturePath: null },
    ],
    ...overrides,
  }
}

function makeMemoryClient(initialPlan, initialPractice = createEmptyPracticeRecord('space-1'), opts = {}) {
  let plan = structuredClone(initialPlan)
  let practice = structuredClone(initialPractice)
  const openedLectures = []
  const previewedLectures = []
  const prompts = []
  let completeCalls = 0
  let failPrompt = Boolean(opts.failPrompt)

  const sessions = {
    create: async () => 'teacher-1',
    retain: sessionId => ({
      sessionId,
      ready: Promise.resolve(),
      release() {},
      binding: {
        sessionId,
        session: {
          sessionId,
          getSnapshot: () => ({ openState: 'open' }),
          prompt: async parts => {
            prompts.push(parts[0].text)
            if (failPrompt) return { ok: false, error: { message: '模型暂不可用' } }
            if (opts.publishOnPrompt) {
              const target = plan.lessons.find(row => row.id === plan.activeLessonId)
              if (target && !target.lecturePath) {
                target.lecturePath = `讲义/${target.id}.md`
              }
            }
            return { ok: true }
          },
        },
      },
    }),
  }

  const client = {
    readPlan: async () => structuredClone(plan),
    readPractice: async () => structuredClone(practice),
    command: async () => ({ spaces: [{ id: 'space-1', cwd: '/tmp/s1', sessionId: 'teacher-1' }] }),
    startLesson: async input => {
      plan.activeLessonId = input.lessonId
      const row = plan.lessons.find(item => item.id === input.lessonId)
      if (row.lecturePath) delete plan.lessonRequestId
      else plan.lessonRequestId = '22222222-2222-4222-8222-222222222222'
      return structuredClone(plan)
    },
    completeLesson: async input => {
      completeCalls++
      const completed = plan.completedLessonIds ?? []
      const alreadyCompleted = completed.includes(input.lessonId)
      if (!alreadyCompleted) plan.completedLessonIds = [...completed, input.lessonId]
      if (plan.skippedLessonIds) plan.skippedLessonIds = plan.skippedLessonIds.filter(id => id !== input.lessonId)
      delete plan.paused
      const next = nextIncompleteLesson(plan, input.lessonId)
      if (next) {
        plan.activeLessonId = next.id
        plan.finished = false
        if (next.lecturePath) delete plan.lessonRequestId
        else plan.lessonRequestId = '33333333-3333-4333-8333-333333333333'
      } else {
        plan.finished = true
        delete plan.lessonRequestId
      }
      return { plan: structuredClone(plan), nextLessonId: next?.id ?? null, completed: true, finished: !next, alreadyCompleted }
    },
    skipLesson: async input => {
      const completed = plan.completedLessonIds ?? []
      if (!completed.includes(input.lessonId)) {
        const skipped = plan.skippedLessonIds ?? []
        if (!skipped.includes(input.lessonId)) plan.skippedLessonIds = [...skipped, input.lessonId]
      }
      delete plan.paused
      const next = nextIncompleteLesson(plan, input.lessonId)
      if (next) {
        plan.activeLessonId = next.id
        if (next.lecturePath) delete plan.lessonRequestId
        else plan.lessonRequestId = '44444444-4444-4444-8444-444444444444'
      } else {
        delete plan.lessonRequestId
      }
      return { plan: structuredClone(plan), nextLessonId: next?.id ?? null, completed: false, finished: false, alreadyCompleted: false }
    },
    pauseLesson: async input => {
      plan.paused = {
        lessonId: input.lessonId,
        stage: input.stage,
        feedback: input.feedback,
        todos: input.todos,
        savedAt: '2026-12-19T12:00:00Z',
      }
      return structuredClone(plan)
    },
    resumeLesson: async () => {
      delete plan.paused
      return structuredClone(plan)
    },
  }

  const space = { id: 'space-1', cwd: '/tmp/s1', sessionId: 'teacher-1', title: '概率', directory: '概率', notePath: '笔记/随笔.md', createdAt: '2026-01-01', lecturePath: '讲义/01.md', linkedLectures: [], layout: {}, readingPosition: { path: null, scrollTop: 0 } }
  return {
    client,
    sessions,
    space,
    openedLectures,
    previewedLectures,
    prompts,
    getPlan: () => plan,
    getCompleteCalls: () => completeCalls,
    setFailPrompt: value => { failPrompt = value },
  }
}

async function mountPanel(env) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(h(CoursePlanPanel, {
      client: env.client,
      sessions: env.sessions,
      space: env.space,
      designSpace: { current: null },
      onLecture: path => env.openedLectures.push(path),
      onPreview: path => env.previewedLectures.push(path),
      onView: () => {},
    }))
  })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  return { container, unmount: () => act(async () => { root.unmount(); container.remove() }) }
}

test('完成并继续：自动打开已有下一课，按需生成未就绪下一课，末课展示结课记录且不额外生成', async () => {
  const env = makeMemoryClient(makeThreeLessonPlan(), createEmptyPracticeRecord('space-1'), { publishOnPrompt: true })
  const { container, unmount } = await mountPanel(env)
  try {
    // 1 -> 2 (already exists: opens without sending prompt)
    const btn1 = findButton(container, '完成并继续')
    assert.ok(btn1, '应有「完成并继续」按钮')
    await act(async () => { btn1.click(); await Promise.resolve() })
    assert.deepEqual(env.openedLectures, ['讲义/02.md'])
    assert.equal(env.prompts.length, 0)

    // 2 -> 3 (missing lecturePath: sends prompt automatically and opens published lecture)
    const btn2 = findButton(container, '完成并继续')
    await act(async () => { btn2.click(); await Promise.resolve(); await Promise.resolve() })
    assert.equal(env.prompts.length, 1)
    assert.ok(env.openedLectures.includes('讲义/l3.md'))

    // 3 -> finished (no extra lesson, no extra prompt, clean completion record shown)
    const btn3 = findButton(container, '完成结课') ?? findButton(container, '完成并继续')
    assert.ok(btn3)
    await act(async () => { btn3.click(); await Promise.resolve(); await Promise.resolve() })
    assert.equal(env.prompts.length, 1, '末课结课不应额外请求生成课节')
    assert.match(container.textContent, /结课任务/)
    assert.match(container.textContent, /完成三道分母判断/)
    assert.match(container.textContent, /已完成记录/)
  } finally {
    await unmount()
  }
})

test('今天到这里保留阶段、反馈与待办，重开不重发；跳过保留未完成标记并可回补', async () => {
  const basePractice = recordPracticeAttempt(createEmptyPracticeRecord('space-1'), {
    requestId: '55555555-5555-4555-8555-555555555555',
    question: subwayConditionQuestion,
    lessonId: 'l1',
    contentVersion: 'v1',
    answer: '30%',
  }).record
  const env = makeMemoryClient(makeThreeLessonPlan(), basePractice)
  const first = await mountPanel(env)
  try {
    const skipBtn = findButton(first.container, '跳过此课')
    assert.ok(skipBtn, '应有「跳过此课」按钮')
    await act(async () => { skipBtn.click(); await Promise.resolve() })
    assert.deepEqual(env.getPlan().skippedLessonIds, ['l1'])
    assert.match(first.container.textContent, /已跳过（未完成）/)

    const pauseBtn = findButton(first.container, '今天到这里')
    assert.ok(pauseBtn, '应有「今天到这里」按钮')
    await act(async () => { pauseBtn.click(); await Promise.resolve() })
    assert.ok(env.getPlan().paused)
  } finally {
    await first.unmount()
  }

  // Reopen panel: shows paused banner with feedback & todos, sends NO prompt
  const reopened = await mountPanel(env)
  try {
    assert.equal(env.prompts.length, 0)
    assert.match(reopened.container.textContent, /已暂停/)
    assert.match(reopened.container.textContent, /已跳过（未完成）/)
    assert.ok(findButton(reopened.container, '回补'))
  } finally {
    await reopened.unmount()
  }
})

test('下一课未就绪时可回看和重试；预习不改变主课位置', async () => {
  const env = makeMemoryClient(makeThreeLessonPlan({ activeLessonId: 'l2', completedLessonIds: ['l1'] }), createEmptyPracticeRecord('space-1'), { failPrompt: true })
  const { container, unmount } = await mountPanel(env)
  try {
    // Preview lesson 1 without changing activeLessonId
    const previewBtn = findButton(container, '预习')
    assert.ok(previewBtn, '应有「预习」按钮')
    await act(async () => { previewBtn.click() })
    assert.deepEqual(env.previewedLectures, ['讲义/01.md'])
    assert.equal(env.getPlan().activeLessonId, 'l2')

    // Complete l2 -> l3 prompt fails -> shows retry and review current lesson
    const completeBtn = findButton(container, '完成并继续')
    await act(async () => { completeBtn.click(); await Promise.resolve(); await Promise.resolve() })
    assert.equal(env.getPlan().completedLessonIds.includes('l2'), true)
    assert.match(container.textContent, /模型暂不可用/)
    assert.ok(findButton(container, '回看上一课'))
    assert.ok(findButton(container, '重试生成本课'))
  } finally {
    await unmount()
  }
})
