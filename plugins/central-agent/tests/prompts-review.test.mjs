/**
 * 接缝：分析审查提示词必须携带协调层已持久化的全部材料与任务/会话身份，
 * 与 `get_task` 的 `analysis.report` + `plan` 保持一致；正常持久报告全量保留，
 * 不做提示词层二次截断，也不得把完整转录塞进提示词。
 *
 * 本文件只测纯提示词函数 + 真实 parser 输出（不起服务、不读 profile）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildAnalysisPrompt, buildReviewPrompt } from '../src/prompts.js'
import { parseAnalysisReport } from '../src/report-parser.js'

const IDENTITY = {
  taskId: 'task-plan-1',
  planVersion: 'plan-1',
  reportId: 'report-abc',
  analysisAttemptId: 'attempt-analysis-1',
  analysisSessionId: 'session-analysis-real',
  requestedAnalysisSessionId: 'session-analysis-requested',
  reviewAttemptId: 'attempt-review-1',
  reviewSessionId: 'session-review-real',
  requestedReviewSessionId: 'session-review-requested',
  requestId: 'task-plan-1:review:1',
  description: '分析入口文件与配置读取方式',
  workspace: 'F:/workspace/demo',
}

function reviewReport() {
  return {
    id: 'report-abc',
    kind: 'analysis',
    summary: '入口位于 src/index.js，配置从 config.json 读取。',
    findings: [
      '改动/检查范围：src/index.js、src/config.js。',
      '测试清单：node --test tests/index.test.mjs；node --test tests/config.test.mjs。',
      '未验证项：真实宿主中的配置热加载未验证。',
    ],
    evidence: [
      { path: 'src/index.js', lineStart: 1, lineEnd: 20, quote: 'export function setup(ctx)' },
      { path: 'src/config.js', lineStart: 3, lineEnd: 9 },
    ],
  }
}

test('审查提示词携带任务/报告/尝试/会话身份与 plan 版本', () => {
  const prompt = buildReviewPrompt({
    ...IDENTITY,
    report: reviewReport(),
    plan: { version: 'plan-1', summary: '入口位于 src/index.js。' },
  })
  for (const value of [
    IDENTITY.taskId,
    IDENTITY.planVersion,
    IDENTITY.reportId,
    IDENTITY.analysisAttemptId,
    IDENTITY.analysisSessionId,
    IDENTITY.requestedAnalysisSessionId,
    IDENTITY.reviewAttemptId,
    IDENTITY.reviewSessionId,
    IDENTITY.requestedReviewSessionId,
    IDENTITY.requestId,
    IDENTITY.workspace,
  ]) {
    assert.ok(prompt.includes(value), `审查提示词必须包含身份/引用：${value}`)
  }
})

test('审查提示词携带全部已持久字段：summary/findings/evidence（与协调层材料一致）', () => {
  const report = reviewReport()
  const prompt = buildReviewPrompt({ ...IDENTITY, report, plan: { version: 'plan-1' } })
  assert.ok(prompt.includes(report.summary), '必须包含报告 summary')
  for (const finding of report.findings) assert.ok(prompt.includes(finding), `必须包含 finding：${finding}`)
  for (const item of report.evidence) {
    assert.ok(prompt.includes(item.path), `必须包含证据路径：${item.path}`)
    if (item.quote) assert.ok(prompt.includes(item.quote), `必须包含证据短引用：${item.quote}`)
  }
  assert.match(prompt, /findings/)
})

test('审查提示词：身份是协调层上下文而非派发回执；分析未复述 taskId 不是阻断；无证据不得声称成功', () => {
  const prompt = buildReviewPrompt({
    ...IDENTITY,
    report: reviewReport(),
    plan: { version: 'plan-1' },
  })
  assert.match(prompt, /任务身份上下文/, '身份字段应定性为协调层任务身份上下文')
  assert.doesNotMatch(prompt, /派发回执/, '不得把 prompt 内身份称为派发回执')
  assert.doesNotMatch(prompt, /get_task/, '审查提示词不得引用审查会话不具备的工具')
  assert.match(
    prompt,
    /分析报告未复述 taskId\/身份上下文本身不是业务阻断项/,
    '职责分离：分析未复述 taskId 不应被审查判为业务阻断',
  )
  assert.match(prompt, /实际证据/, '对“已派发/已回执/已成功”需要实际证据')
  assert.match(prompt, /无实际证据不得采信|不能声称成功/, '无实际证据不能声称成功')
})

test('真实 parser 输出的正常上限报告被完整保留（无提示词层二次截断）', () => {
  // 用真实 report-parser 上限构造正常材料：summary 4000、findings 20×500、
  // evidence 50×(path + quote 1000 + note 500) —— 持久化后 evidence JSON > 75k 字符。
  const quote = '引'.repeat(1000)
  const note = '注'.repeat(500)
  const findings = Array.from({ length: 20 }, (_, index) => `发现#${index}：${'测'.repeat(490)}`)
  const evidence = Array.from({ length: 50 }, (_, index) => ({
    path: `src/file-${index}.js`,
    lineStart: index + 1,
    lineEnd: index + 2,
    quote,
    note,
  }))
  const parsed = parseAnalysisReport(
    ['```json', JSON.stringify({ kind: 'analysis', summary: '上限摘要'.repeat(100), findings, evidence }), '```'].join('\n'),
  )
  assert.equal(parsed.ok, true, '正常上限报告必须能被真实 parser 接受')
  assert.equal(parsed.report.evidence.length, 50)
  assert.ok(
    JSON.stringify(parsed.report.evidence).length > 75_000,
    `该用例必须是 parser 上限量级，实际 ${JSON.stringify(parsed.report.evidence).length}`,
  )

  const prompt = buildReviewPrompt({
    ...IDENTITY,
    report: parsed.report,
    plan: { version: 'plan-1' },
  })
  assert.ok(prompt.includes(parsed.report.summary), 'summary 必须完整保留')
  for (const finding of parsed.report.findings) {
    assert.ok(prompt.includes(finding), `parser 持久化的 finding 必须完整出现：${finding.slice(0, 20)}…`)
  }
  for (const item of parsed.report.evidence) {
    assert.ok(prompt.includes(item.path), `parser 持久化的 50 条证据路径必须全部出现，缺 ${item.path}`)
    assert.ok(prompt.includes(item.quote), `证据 quote 必须完整出现：${item.path}`)
    assert.ok(prompt.includes(item.note), `证据 note 必须完整出现：${item.path}`)
  }
  assert.doesNotMatch(prompt, /已截断|get_task/, '正常材料不得被二次截断，也不得引用审查会话不具备的工具')
  // 量化：提示词必须覆盖完整材料体量（而不是 12k 封顶）。
  assert.ok(prompt.length > 80_000, `审查提示词必须承载完整材料，实际 ${prompt.length}`)
})

test('analysis 提示词要求把范围/测试清单/未验证项写进 findings（不改 schema）', () => {
  const prompt = buildAnalysisPrompt({ description: '分析入口文件', workspace: 'F:/workspace/demo' })
  assert.match(prompt, /findings/)
  assert.match(prompt, /改动\/检查范围/)
  assert.match(prompt, /测试清单/)
  assert.match(prompt, /未验证项/)
})

test('analysis 提示词：提供协调层任务身份上下文并分离派发职责，允许如实报告缺失', () => {
  const prompt = buildAnalysisPrompt({
    description: '分析入口文件',
    workspace: 'F:/workspace/demo',
    taskId: 'task-plan-1',
    attemptId: 'attempt-analysis-1',
    requestId: 'task-plan-1:analysis:1',
    requestedSessionId: 'session-analysis-requested',
  })
  for (const value of ['task-plan-1', 'attempt-analysis-1', 'task-plan-1:analysis:1', 'session-analysis-requested']) {
    assert.ok(prompt.includes(value), `分析提示词必须包含协调层分配的身份：${value}`)
  }
  assert.match(prompt, /任务身份上下文/, '身份字段应定性为任务身份上下文')
  assert.doesNotMatch(prompt, /派发回执/, '不得把 prompt 内身份称为派发回执')
  assert.doesNotMatch(prompt, /已派发成功|回执已收到/, '不得在分析提示词里声称派发/回执已完成')
  assert.match(prompt, /由中枢负责/, '派发与用户回执由中枢负责')
  assert.match(prompt, /不是独立审查/, '分析阶段只是执行会话，不是独立审查')
  assert.match(prompt, /独立审查由另一个只读会话完成/, '独立审查由另一个只读会话完成')
  assert.match(prompt, /真实的限制|证据不足/, '职责限定不得抹掉真实限制/证据不足')
  assert.match(prompt, /如实/, '真实缺失/矛盾仍可如实报告')
  assert.match(prompt, /未验证项/, '允许把真实无法验证的信息写入未验证项（不硬禁）')
})
