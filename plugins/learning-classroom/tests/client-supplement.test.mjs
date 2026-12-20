import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
const globals = {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  Node: dom.window.Node,
  Event: dom.window.Event,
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
const { SupplementPanel } = await import('../src/supplement-panel.tsx')

function createFakeEnv() {
  const createdSessions = []
  const retainedSessions = []
  const appendedDrafts = []
  let seq = 0

  const sessions = {
    async create(opts) {
      seq += 1
      const id = `supp-session-${seq}`
      createdSessions.push({ id, ...opts })
      return id
    },
    retain(id, opts) {
      retainedSessions.push({ id, source: opts.source })
      return {
        sessionId: id,
        ready: Promise.resolve(),
        binding: { scope: { id } },
        release() {},
      }
    },
  }

  const getConversation = () => ({
    input: {
      for(scope) {
        const sid = scope?.id ?? 'unknown'
        return {
          getState: () => ({ text: '' }),
          subscribe: () => () => {},
          setText: text => { appendedDrafts.push({ sessionId: sid, text }) },
        }
      },
      requestDraftInitialization: () => {},
    },
  })

  const space = {
    id: 'space-1',
    title: '概率论',
    directory: '概率论',
    notePath: '笔记/我的笔记.md',
    createdAt: '2026-12-19T00:00:00.000Z',
    sessionId: 'main-session',
    cwd: 'D:/vault/概率论',
    lecturePath: '讲义/01-条件概率.md',
    linkedLectures: [],
    layout: undefined,
    readingPosition: { path: '讲义/01-条件概率.md', scrollTop: 120 },
  }

  let items = [
    {
      id: 'supp-1',
      title: '为什么 30/50 = 60%？',
      question: '地铁人数从 40 改到 50，为什么分母变成 50？',
      status: 'saved',
      sessionId: null,
      source: {
        kind: 'experiment-snapshot',
        title: '条件概率实验',
        path: '讲义/01-条件概率.md',
        version: 'v1-hash',
        unsaved: false,
        excerpt: '100 人中 40 人坐地铁，交集 30，改为 50 人后为 60%。',
        truncated: false,
      },
      returnPoint: {
        lecturePath: '讲义/01-条件概率.md',
        lectureVersion: 'v1-hash',
        lessonId: 'lesson-1',
        questionId: 'cond-prob-subway-base',
        experimentValues: { overlap: 30, subway: 50 },
        experimentScope: 'subway',
        prediction: '60%',
        options: { choice: 'B' },
        inputDraft: '未发送草稿',
        anchor: '条件概率',
        scrollTop: 120,
        panelMode: 'classroom',
      },
      practice: {
        schemaVersion: 1,
        spaceId: 'space-1',
        attempts: [],
        viewedLessons: [],
        completedLessons: [],
      },
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:00.000Z',
      resolvedAt: null,
    },
  ]

  const client = {
    async listSupplements() {
      return { schemaVersion: 1, spaceId: 'space-1', items: structuredClone(items) }
    },
    async bindSupplementSession(_spaceId, supplementId, sessionId) {
      items = items.map(item => (item.id === supplementId ? { ...item, sessionId, status: 'active' } : item))
      return structuredClone(items.find(item => item.id === supplementId))
    },
    async resolveSupplement(_spaceId, supplementId) {
      items = items.map(item => (item.id === supplementId ? { ...item, status: 'resolved', resolvedAt: '2026-12-19T01:00:00.000Z' } : item))
      return structuredClone(items.find(item => item.id === supplementId))
    },
    async reopenSupplement(_spaceId, supplementId) {
      items = items.map(item => (item.id === supplementId ? { ...item, status: 'active', resolvedAt: null } : item))
      return structuredClone(items.find(item => item.id === supplementId))
    },
    async listSupplementLectures() {
      return { spaceId: 'space-1', lectures: [], selectedPath: null, missingSelection: null, folderMissing: true }
    },
    async submitSupplementPractice(input) {
      items = items.map(item => item.id === input.supplementId ? {
        ...item,
        practice: {
          ...item.practice,
          attempts: [...item.practice.attempts, {
            requestId: input.requestId,
            questionId: 'cond-prob-subway-base',
            lessonId: input.lessonId,
            contentVersion: input.contentVersion,
            attemptNumber: item.practice.attempts.length + 1,
            answer: input.answer,
            correct: true,
            status: 'submitted',
            feedback: '回答正确',
            misconception: null,
            flaggedForReview: false,
            stillHasDoubt: false,
            doubtNote: null,
            sourceExcerpt: null,
            createdAt: '2026-12-19T00:00:00.000Z',
          }],
        },
      } : item)
      return structuredClone(items.find(item => item.id === input.supplementId))
    },
  }

  return { space, client, sessions, getConversation, createdSessions, retainedSessions, appendedDrafts, getItems: () => items }
}

async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

function findButton(container, text) {
  return [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === text)
}

test('previews source without creating session, opens independent session, resolves/reopens independently, warns on changed source, and returns returnPoint', async () => {
  const env = createFakeEnv()
  const returned = []
  const container = document.getElementById('root')
  const root = createRoot(container)

  await act(async () => {
    root.render(h(SupplementPanel, {
      space: env.space,
      client: env.client,
      sessions: env.sessions,
      getConversation: env.getConversation,
      currentLectureVersion: 'v2-changed-hash',
      onReturnMain: rp => returned.push(rp),
      SessionProvider: ({ children }) => h('div', { 'data-testid': 'session-provider' }, children),
      renderSlot: () => h('div', { 'data-testid': 'session-slot' }, 'native-chat'),
    }))
    await flush()
  })

  // Preview source must NOT create a session
  const previewBtn = findButton(container, '预览来源')
  assert.ok(previewBtn)
  await act(async () => {
    previewBtn.click()
    await flush()
  })
  assert.equal(env.createdSessions.length, 0)
  assert.match(container.textContent, /100 人中 40 人坐地铁/)

  // Start supplement creates an independent native session
  const startBtn = findButton(container, '开课外课堂')
  assert.ok(startBtn)
  await act(async () => {
    startBtn.click()
    await flush()
  })
  assert.equal(env.createdSessions.length, 1)
  assert.equal(env.retainedSessions[0].id, 'supp-session-1')
  assert.match(container.textContent, /原文已改版/)
  assert.match(container.textContent, /100 人中 40 人坐地铁/)

  // Resolve does NOT force return
  const resolveBtn = findButton(container, '标记已解决')
  assert.ok(resolveBtn)
  await act(async () => {
    resolveBtn.click()
    await flush()
  })
  assert.equal(returned.length, 0)
  assert.equal(env.getItems()[0].status, 'resolved')

  // Reopen reuses the exact same sessionId without creating a second session
  const reopenBtn = findButton(container, '重新打开')
  assert.ok(reopenBtn)
  await act(async () => {
    reopenBtn.click()
    await flush()
  })
  assert.equal(env.createdSessions.length, 1)
  assert.equal(env.getItems()[0].status, 'active')
  assert.equal(env.getItems()[0].sessionId, 'supp-session-1')

  // Return passes back the exact saved returnPoint
  const returnBtn = findButton(container, '返回主课')
  assert.ok(returnBtn)
  await act(async () => {
    returnBtn.click()
    await flush()
  })
  assert.equal(returned.length, 1)
  assert.deepEqual(returned[0].experimentValues, { overlap: 30, subway: 50 })
  assert.equal(returned[0].inputDraft, '未发送草稿')

  await act(async () => { root.unmount() })
})
