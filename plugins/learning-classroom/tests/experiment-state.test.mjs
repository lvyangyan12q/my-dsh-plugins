import assert from 'node:assert/strict'
import { test } from 'node:test'

const {
  defaultExperimentValues,
  validateParameterValues,
  recomputeExperimentReadouts,
  validateExperimentMessage,
  restoreExperimentState,
  formatExperimentSummary,
} = await import('../src/experiment-state.ts')

const { compileExperimentDraft } = await import('../src/experiment-spec.ts')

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

test('100 人里 40 人乘地铁、交集 30 时：全体 30%，地铁范围 75%，调到 50 人为 60%', () => {
  const defaults = defaultExperimentValues(commuteSpec)
  assert.deepEqual(defaults, { total: 100, subway: 40, both: 30 })

  const initial = recomputeExperimentReadouts(commuteSpec, defaults)
  assert.equal(initial[0].value, 30)
  assert.equal(initial[0].formatted, '30 %')
  assert.equal(initial[1].value, 75)
  assert.equal(initial[1].formatted, '75 %')

  const updated = recomputeExperimentReadouts(commuteSpec, { total: 100, subway: 50, both: 30 })
  assert.equal(updated[0].value, 30)
  assert.equal(updated[1].value, 60)
  assert.equal(updated[1].formatted, '60 %')
})

test('避免非法组合，并在分母为零时解释原因', () => {
  const badBoth = validateParameterValues(commuteSpec, { total: 100, subway: 40, both: 50 }, commuteConstraints)
  assert.equal(badBoth.ok, false)
  assert.match(badBoth.reason, /交集人数不能超过乘地铁人数/)

  const badSubway = validateParameterValues(commuteSpec, { total: 40, subway: 50, both: 30 }, commuteConstraints)
  assert.equal(badSubway.ok, false)
  assert.match(badSubway.reason, /乘地铁人数不能超过总人数/)

  const zeroSubway = recomputeExperimentReadouts(commuteSpec, { total: 100, subway: 0, both: 0 })
  assert.equal(zeroSubway[0].value, 0)
  assert.equal(zeroSubway[1].value, null)
  assert.equal(zeroSubway[1].formatted, '分母为零')
  assert.match(zeroSubway[1].error, /分母为零/)
})

test('消息隔离校验：拒绝旧窗口、错误挂载标识、跨主题或版本、越界和步长不符的值，按有效参数重算读数', () => {
  const validWindow = { id: 'win-current' }
  const staleWindow = { id: 'win-old' }
  const binding = {
    sourceWindow: validWindow,
    mountId: 'mount-1',
    spaceId: 'space-a',
    version: 'v1',
  }
  const baseMessage = {
    type: 'learning-experiment:state',
    mountId: 'mount-1',
    spaceId: 'space-a',
    version: 'v1',
    scope: 'subway',
    parameters: { total: 100, subway: 50, both: 30 },
    // Forged readout value must be ignored; parent always recomputes from AST.
    readouts: { subwayRatio: 999 },
  }

  const ok = validateExperimentMessage(baseMessage, validWindow, binding, commuteSpec, {
    allowedScopes: ['all', 'subway'],
    constraints: commuteConstraints,
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.scope, 'subway')
  assert.equal(ok.readouts.find(r => r.name === 'subwayRatio')?.value, 60)

  const cases = [
    ['stale window', baseMessage, staleWindow, /窗口/],
    ['missing window', baseMessage, null, /窗口/],
    ['wrong mountId', { ...baseMessage, mountId: 'mount-other' }, validWindow, /挂载标识/],
    ['cross topic', { ...baseMessage, spaceId: 'space-b' }, validWindow, /主题/],
    ['wrong version', { ...baseMessage, version: 'v2' }, validWindow, /版本/],
    ['bad scope', { ...baseMessage, scope: 'bus' }, validWindow, /范围/],
    ['out of range', { ...baseMessage, parameters: { total: 100, subway: 250, both: 30 } }, validWindow, /范围/],
    ['step mismatch', { ...baseMessage, parameters: { total: 100, subway: 45, both: 30 } }, validWindow, /步长/],
    ['unknown param', { ...baseMessage, parameters: { total: 100, subway: 40, both: 30, extra: 1 } }, validWindow, /未知参数/],
  ]

  for (const [name, msg, src, pattern] of cases) {
    const res = validateExperimentMessage(msg, src, binding, commuteSpec, {
      allowedScopes: ['all', 'subway'],
      constraints: commuteConstraints,
    })
    assert.equal(res.ok, false, `${name} should be rejected`)
    assert.match(res.reason, pattern, `${name} reason mismatch: ${res.reason}`)
  }
})

test('重开恢复支持的参数、范围与「还不确定」预测；无法恢复时说明原因', () => {
  const binding = { spaceId: 'space-a', path: '讲义/01.html', version: 'v1' }
  const saved = {
    spaceId: 'space-a',
    path: '讲义/01.html',
    version: 'v1',
    scope: 'subway',
    parameters: { total: 100, subway: 50, both: 30 },
    prediction: 'unsure',
    updatedAt: '2026-12-19T12:00:00Z',
  }

  const restored = restoreExperimentState(saved, binding, commuteSpec, {
    allowedScopes: ['all', 'subway'],
    constraints: commuteConstraints,
  })
  assert.equal(restored.restored, true)
  assert.equal(restored.resetReason, null)
  assert.equal(restored.scope, 'subway')
  assert.equal(restored.prediction, 'unsure')
  assert.deepEqual(restored.values, { total: 100, subway: 50, both: 30 })

  const wrongVersion = restoreExperimentState({ ...saved, version: 'v0' }, binding, commuteSpec, {
    allowedScopes: ['all', 'subway'],
    constraints: commuteConstraints,
  })
  assert.equal(wrongVersion.restored, false)
  assert.match(wrongVersion.resetReason, /版本/)
  assert.deepEqual(wrongVersion.values, { total: 100, subway: 40, both: 30 })

  const badStep = restoreExperimentState(
    { ...saved, parameters: { total: 100, subway: 45, both: 30 } },
    binding,
    commuteSpec,
    { allowedScopes: ['all', 'subway'], constraints: commuteConstraints },
  )
  assert.equal(badStep.restored, false)
  assert.match(badStep.resetReason, /步长/)
})

test('等价文字摘要包含当前范围、参数和读数，适合减少动态效果与读屏', () => {
  const values = { total: 100, subway: 50, both: 30 }
  const readouts = recomputeExperimentReadouts(commuteSpec, values)
  const text = formatExperimentSummary(commuteSpec, values, readouts, '只看乘地铁的人')
  assert.match(text, /只看乘地铁的人/)
  assert.match(text, /50 人/)
  assert.match(text, /60 %/)
})
