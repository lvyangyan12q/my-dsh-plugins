import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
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
  MessageEvent: dom.window.MessageEvent,
  navigator: dom.window.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}
for (const [key, value] of Object.entries(globals)) {
  try { Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }) } catch { /* ignore */ }
}

const React = await import('react')
const { createRoot } = await import('react-dom/client')
const act = React.act
const h = React.createElement
const { ExperimentPanel } = await import('../src/experiment-panel.tsx')
const { compileExperimentDraft } = await import('../src/experiment-spec.ts')
const { experimentStorageKey } = await import('../src/experiment-state.ts')

const commuteSpec = compileExperimentDraft({
  fileName: '第一章/01-地铁条件概率.html',
  title: '地铁乘客与交集比例',
  sources: ['课堂示例'],
  parameters: [
    { name: 'total', label: '总人数', min: 0, max: 200, step: 10, default: 100, unit: '人' },
    { name: 'subway', label: '乘地铁人数', min: 0, max: 200, step: 10, default: 40, unit: '人' },
    { name: 'both', label: '交集人数', min: 0, max: 200, step: 10, default: 30, unit: '人' },
  ],
  readouts: [
    { name: 'allRatio', label: '全体读数', expression: 'both / total * 100', unit: '%', decimals: 0 },
    { name: 'subwayRatio', label: '地铁范围读数', expression: 'both / subway * 100', unit: '%', decimals: 0 },
  ],
  render: {
    kind: 'bars',
    xParameter: 'subway',
    samples: 24,
    xLabel: '乘地铁人数',
    yLabel: '比例 (%)',
    series: [{ label: '交集占比', expression: 'both / max(subway, 1) * 100' }],
  },
})

const commuteConstraints = [
  { left: 'subway', right: 'total', reason: '乘地铁人数不能超过总人数。' },
  { left: 'both', right: 'subway', reason: '交集人数不能超过乘地铁人数。' },
]

const commuteScopes = [
  { id: 'all', label: '全体' },
  { id: 'subway', label: '乘地铁的人' },
]

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => { map.set(key, String(value)) },
  }
}

beforeEach(() => {
  dom.window.document.body.innerHTML = '<div id="root"></div>'
})

test('ExperimentPanel 允许选择「还不确定」、调整参数同步读数、避免非法组合并支持重开恢复', async () => {
  const storage = createMemoryStorage()
  const rootEl = dom.window.document.getElementById('root')
  const root = createRoot(rootEl)

  await act(async () => {
    root.render(h(ExperimentPanel, {
      spec: commuteSpec,
      spaceId: 'space-a',
      path: '讲义/01.html',
      version: 'v1',
      scopes: commuteScopes,
      constraints: commuteConstraints,
      storage,
    }))
  })

  // Allows choosing "还不确定"
  const unsureButton = [...rootEl.querySelectorAll('button')].find(b => b.textContent?.includes('还不确定'))
  assert.ok(unsureButton, '应提供「还不确定」预测选项')
  await act(async () => { unsureButton.click() })
  assert.equal(unsureButton.getAttribute('aria-pressed'), 'true')

  // Initial readouts: 30% all, 75% subway
  assert.match(rootEl.textContent, /30 %/)
  assert.match(rootEl.textContent, /75 %/)

  // Switch scope to subway
  const subwayScopeBtn = [...rootEl.querySelectorAll('button')].find(b => b.textContent?.trim() === '乘地铁的人')
  assert.ok(subwayScopeBtn)
  await act(async () => { subwayScopeBtn.click() })
  assert.equal(subwayScopeBtn.getAttribute('aria-pressed'), 'true')

  // Adjust subway from 40 to 50 -> 60%
  const subwaySlider = rootEl.querySelector('input[type="range"][aria-label="乘地铁人数"]')
  assert.ok(subwaySlider)
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(subwaySlider, '50')
    subwaySlider.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  assert.match(rootEl.textContent, /60 %/)

  // Illegal combination: try setting both > subway (60 > 50)
  const bothSlider = rootEl.querySelector('input[type="range"][aria-label="交集人数"]')
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(bothSlider, '60')
    bothSlider.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  assert.match(rootEl.textContent, /交集人数不能超过乘地铁人数/)
  assert.match(rootEl.textContent, /60 %/)

  // Unmount and remount to verify restore
  await act(async () => { root.unmount() })
  const root2 = createRoot(rootEl)
  await act(async () => {
    root2.render(h(ExperimentPanel, {
      spec: commuteSpec,
      spaceId: 'space-a',
      path: '讲义/01.html',
      version: 'v1',
      scopes: commuteScopes,
      constraints: commuteConstraints,
      storage,
    }))
  })
  assert.match(rootEl.textContent, /60 %/)
  const restoredUnsure = [...rootEl.querySelectorAll('button')].find(b => b.textContent?.includes('还不确定'))
  assert.equal(restoredUnsure.getAttribute('aria-pressed'), 'true')
  await act(async () => { root2.unmount() })
})

test('ExperimentPanel 无法恢复旧版本时说明重置原因，且保持 iframe sandbox 隔离', async () => {
  const storage = createMemoryStorage()
  storage.setItem(experimentStorageKey('space-a', '讲义/01.html'), JSON.stringify({
    spaceId: 'space-a',
    path: '讲义/01.html',
    version: 'v0',
    scope: 'subway',
    parameters: { total: 100, subway: 50, both: 30 },
    prediction: 'unsure',
    updatedAt: '2026-12-19T12:00:00Z',
  }))

  const rootEl = dom.window.document.getElementById('root')
  const root = createRoot(rootEl)
  await act(async () => {
    root.render(h(ExperimentPanel, {
      spec: commuteSpec,
      spaceId: 'space-a',
      path: '讲义/01.html',
      version: 'v1',
      scopes: commuteScopes,
      constraints: commuteConstraints,
      storage,
    }))
  })

  assert.match(rootEl.textContent, /版本已更新|无法恢复|已重置/)
  assert.match(rootEl.textContent, /75 %/)
  const iframe = rootEl.querySelector('iframe')
  assert.ok(iframe)
  assert.equal(iframe.getAttribute('sandbox'), 'allow-scripts')
  assert.equal(iframe.getAttribute('referrerpolicy'), 'no-referrer')
  await act(async () => { root.unmount() })
})

test('ExperimentPanel 报告当前快照并支持用当前快照问老师（冻结参数、范围、读数、来源和版本）', async () => {
  const storage = createMemoryStorage()
  const snapshots = []
  const asked = []
  const askTeacher = {
    available: true,
    reason: '',
    async ask(input) {
      asked.push(input)
      return { ok: true }
    },
  }

  const rootEl = dom.window.document.getElementById('root')
  const root = createRoot(rootEl)
  await act(async () => {
    root.render(h(ExperimentPanel, {
      spec: commuteSpec,
      spaceId: 'space-a',
      path: '讲义/01.html',
      version: 'exp-v1',
      scopes: commuteScopes,
      constraints: commuteConstraints,
      storage,
      askTeacher,
      onSnapshotChange: snapshot => snapshots.push(snapshot),
    }))
  })

  // Switch scope to subway and set subway to 50 (both=30 -> 60%).
  const subwayScopeBtn = [...rootEl.querySelectorAll('button')].find(b => b.textContent?.trim() === '乘地铁的人')
  await act(async () => { subwayScopeBtn.click() })
  const subwaySlider = rootEl.querySelector('input[type="range"][aria-label="乘地铁人数"]')
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(subwaySlider, '50')
    subwaySlider.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })

  const askBtn = [...rootEl.querySelectorAll('button')].find(b => b.textContent?.includes('用当前快照问老师'))
  assert.ok(askBtn, '实验面板应提供「用当前快照问老师」按钮')
  await act(async () => { askBtn.click() })

  assert.equal(asked.length, 1)
  assert.equal(asked[0].kind, 'experiment-snapshot')
  assert.equal(asked[0].version, 'exp-v1')
  assert.equal(asked[0].snapshot.scopeLabel, '乘地铁的人')
  assert.deepEqual(asked[0].snapshot.sources, ['课堂示例'])
  assert.match(asked[0].excerpt, /乘地铁人数 50 人/)
  assert.match(asked[0].excerpt, /交集人数 30 人/)
  assert.match(asked[0].excerpt, /地铁范围读数 60 %/)

  // Changing the slider afterwards emits a new live snapshot, without mutating
  // the previously asked snapshot object.
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(subwaySlider, '40')
    subwaySlider.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  assert.match(asked[0].excerpt, /乘地铁人数 50 人/)
  const latest = snapshots.at(-1)
  assert.ok(latest)
  assert.match(latest.summary, /乘地铁人数 40 人/)
  assert.match(latest.summary, /地铁范围读数 75 %/)
  await act(async () => { root.unmount() })
})
