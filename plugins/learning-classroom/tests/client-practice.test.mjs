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
const { PracticePanel } = await import('../src/practice-panel.tsx')
const {
  createEmptyPracticeRecord,
  flagPracticeAttempt,
  markLessonCompleted,
  markLessonViewed,
  recordPracticeAttempt,
  resolvePracticeQuestion,
  retryPracticeFeedback,
} = await import('../src/practice.ts')

function createMemoryPracticeClient(initial = createEmptyPracticeRecord('space-1'), opts = {}) {
  let record = initial
  let submitCount = 0
  let retryCount = 0
  let failNextFeedback = Boolean(opts.failFirstFeedback)
  const client = {
    async readPractice() { return record },
    async submitPractice(input) {
      submitCount++
      const question = resolvePracticeQuestion(input.questionId, input.question)
      const feedbackFailed = failNextFeedback
      failNextFeedback = false
      const res = recordPracticeAttempt(record, {
        requestId: input.requestId,
        question,
        lessonId: input.lessonId,
        contentVersion: input.contentVersion,
        answer: input.answer,
        feedbackFailed,
      })
      record = res.record
      return res
    },
    async retryPracticeFeedback(input) {
      retryCount++
      const existing = record.attempts.find(item => item.requestId === input.requestId)
      const question = resolvePracticeQuestion(existing.questionId, input.question)
      const res = retryPracticeFeedback(record, input.requestId, question)
      record = res.record
      return { ...res, deduplicated: true }
    },
    async flagPracticeAttempt(input) {
      const res = flagPracticeAttempt(record, input.requestId, {
        flaggedForReview: input.flaggedForReview,
        stillHasDoubt: input.stillHasDoubt,
        doubtNote: input.doubtNote,
      })
      record = res.record
      return { ...res, deduplicated: true }
    },
    async markPracticeViewed(_spaceId, lessonId) {
      record = markLessonViewed(record, lessonId)
      return record
    },
    async markPracticeCompleted(_spaceId, lessonId) {
      record = markLessonCompleted(record, lessonId)
      return record
    },
  }
  return {
    client,
    getRecord: () => record,
    getSubmitCount: () => submitCount,
    getRetryCount: () => retryCount,
  }
}

function setValue(input, value) {
  const proto = input instanceof dom.window.HTMLTextAreaElement
    ? dom.window.HTMLTextAreaElement.prototype
    : dom.window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

function findButton(container, label) {
  return [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes(label))
}

async function mount(client, props = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(h(PracticePanel, {
      client,
      spaceId: 'space-1',
      lessonId: '讲义/01-条件概率.md',
      contentVersion: 'sha-v1',
      ...props,
    }))
  })
  return {
    container,
    unmount: async () => {
      await act(async () => { root.unmount() })
      container.remove()
    },
  }
}

test('错误反馈指出误解并可重试与标记待复习，正确反馈可换题验证 80/20/5 = 25% 且可记录仍有疑问', async () => {
  const mem = createMemoryPracticeClient()
  const view = await mount(mem.client)
  try {
    // Initially marked viewed, not answered, not completed.
    assert.match(view.container.textContent, /已浏览/)
    assert.doesNotMatch(view.container.textContent, /长期掌握|已掌握/)

    // Submit wrong answer (30% on subway question -> wrong denominator 100 vs 40).
    const input = view.container.querySelector('input[aria-label="你的答案"]')
    await act(async () => { setValue(input, '30%') })
    await act(async () => { findButton(view.container, '提交答案').click() })
    assert.match(view.container.textContent, /误把全部 100 人当作抽取范围/)
    assert.ok(findButton(view.container, '标记待复习'))
    assert.ok(findButton(view.container, '重试'))

    await act(async () => { findButton(view.container, '标记待复习').click() })
    assert.equal(mem.getRecord().attempts[0].flaggedForReview, true)

    // Retry with correct answer (75%).
    await act(async () => { findButton(view.container, '重试').click() })
    const input2 = view.container.querySelector('input[aria-label="你的答案"]')
    await act(async () => { setValue(input2, '75%') })
    await act(async () => { findButton(view.container, '提交答案').click() })
    assert.match(view.container.textContent, /30 ÷ 40 = 75%/)
    assert.doesNotMatch(view.container.textContent, /长期掌握|已掌握/)

    // Record doubt note on correct answer.
    const doubtBtn = findButton(view.container, '仍有疑问')
    assert.ok(doubtBtn)
    await act(async () => { doubtBtn.click() })
    assert.equal(mem.getRecord().attempts[1].stillHasDoubt, true)

    // Switch to transfer verification question (80 books, 20 novels, 5 award-winning).
    await act(async () => { findButton(view.container, '换题验证').click() })
    assert.match(view.container.textContent, /80 本书/)
    assert.match(view.container.textContent, /20 本/)
    assert.match(view.container.textContent, /5 本/)

    const transferInput = view.container.querySelector('input[aria-label="你的答案"]')
    await act(async () => { setValue(transferInput, '25%') })
    await act(async () => { findButton(view.container, '提交答案').click() })
    assert.match(view.container.textContent, /5 ÷ 20 = 25%/)
    assert.match(view.container.textContent, /抽取范围/)

    // History keeps both first and revised attempts.
    assert.match(view.container.textContent, /首次/)
    assert.match(view.container.textContent, /修正 #2/)
    assert.match(view.container.textContent, /sha-v1/)
  } finally {
    await view.unmount()
  }
})

test('反馈失败仅重试反馈，重开不重复作答', async () => {
  const mem = createMemoryPracticeClient(createEmptyPracticeRecord('space-1'), { failFirstFeedback: true })
  const view1 = await mount(mem.client)
  try {
    const input = view1.container.querySelector('input[aria-label="你的答案"]')
    await act(async () => { setValue(input, '75%') })
    await act(async () => { findButton(view1.container, '提交答案').click() })
    assert.equal(mem.getSubmitCount(), 1)
    assert.match(view1.container.textContent, /反馈暂时失败/)
    const retryBtn = findButton(view1.container, '仅重试反馈')
    assert.ok(retryBtn)

    await act(async () => { retryBtn.click() })
    assert.equal(mem.getSubmitCount(), 1)
    assert.equal(mem.getRetryCount(), 1)
    assert.equal(mem.getRecord().attempts.length, 1)
    assert.match(view1.container.textContent, /30 ÷ 40 = 75%/)
  } finally {
    await view1.unmount()
  }

  // Reopen the panel: shows saved attempt and does not re-submit.
  const view2 = await mount(mem.client)
  try {
    assert.equal(mem.getSubmitCount(), 1)
    assert.match(view2.container.textContent, /75%/)
    assert.match(view2.container.textContent, /30 ÷ 40 = 75%/)
    assert.doesNotMatch(view2.container.textContent, /长期掌握|已掌握/)
  } finally {
    await view2.unmount()
  }
})
