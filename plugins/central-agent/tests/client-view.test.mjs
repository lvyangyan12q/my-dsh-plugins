/**
 * 票 26 客户端视图模型接缝：只从「服务端视图数据」映射到「界面状态」。
 *
 * 这些测试不加载 React、不连宿主、不发真实请求：输入是 `getTask` / `listTasks` /
 * `recoveryPackage` 形状的 fake 数据，断言空态、加载、错误、四态消息、待回答提问、
 * 待决策数量、审批动作白名单与证据按需展开。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ACTION_AREA_IDS,
  EVIDENCE_SECTION_IDS,
  IMPLEMENTED_ACTION_IDS,
  MESSAGE_STATE_SEQUENCE,
  actionAreaView,
  applyEvidenceError,
  applyEvidenceResult,
  attachEvidenceTask,
  buildAnswerRequest,
  buildFollowupRequest,
  buildSidebar,
  buildSubmitRequest,
  clarificationView,
  collapseEvidence,
  createEvidenceDrawer,
  decisionCount,
  describeApiError,
  describeTaskStatus,
  evidenceSectionView,
  expandEvidence,
  followupOutcomeView,
  mainAreaView,
  messageStateView,
  messageTimeline,
  questionCards,
  resultSummaryView,
  submitOutcomeView,
  workspaceOptions,
} from '../src/client-view.js'

const REPORT = {
  id: 'report-1',
  kind: 'analysis',
  summary: '入口位于 src/index.js，配置从 config.json 读取。',
  findings: ['入口只导出 setup 与 start。'],
  evidence: [{ path: 'src/index.js', lineStart: 1, lineEnd: 20, quote: 'export function setup(ctx)' }],
  createdAt: '2026-11-17T01:00:00.000Z',
}

const REVIEW = {
  id: 'review-1',
  phase: 'analysis',
  round: null,
  verdict: 'passed',
  summary: '证据可定位，结论与证据一致。',
  blocking: [],
  scopeExpansion: false,
  unverified: [],
  reviewedAt: '2026-11-17T01:01:00.000Z',
}

const summary = (over = {}) => ({
  id: 'task-1',
  title: '分析入口文件与配置读取方式',
  status: 'analysis_running',
  intent: 'analysis',
  kind: null,
  workspacePath: 'F:/demo/alpha',
  isGit: true,
  workspaceCount: 1,
  pendingQuestionCount: 0,
  planVersion: null,
  updatedAt: '2026-11-17T01:00:00.000Z',
  createdAt: '2026-11-17T00:00:00.000Z',
  ...over,
})

const task = (over = {}) => ({
  id: 'task-1',
  title: '分析入口文件与配置读取方式',
  description: '分析入口文件与配置读取方式',
  status: 'reviewed',
  intent: 'analysis',
  kind: null,
  workspace: { path: 'F:/demo/alpha', requestedPath: 'F:/demo/alpha', isGit: true },
  workspaces: ['F:/demo/alpha'],
  plan: { version: 'plan-1', summary: '只调整入口装配', reportId: 'report-1' },
  analysis: { attemptId: 'attempt-1', sessionId: 'session-1', status: 'reported', report: REPORT },
  reports: [REPORT],
  reviews: [REVIEW],
  review: REVIEW,
  followups: [],
  questions: [],
  pendingQuestions: [],
  retrospective: null,
  clarification: null,
  attention: null,
  ...over,
})

// ---------------------------------------------------------------- 任务状态 → 阶段

test('任务阶段映射区分实现/决策/关注/未知状态，未知状态不给猜测阶段', () => {
  assert.deepEqual(
    { phase: describeTaskStatus('analysis_running').phase, label: describeTaskStatus('analysis_running').label },
    { phase: 'analysis', label: '只读分析中' },
  )
  assert.equal(describeTaskStatus('reviewed').phase, 'decision')
  assert.equal(describeTaskStatus('reviewed').decision, true)
  assert.equal(describeTaskStatus('implementing').phase, 'implementation')
  assert.equal(describeTaskStatus('implementing').decision, false)
  assert.equal(describeTaskStatus('accepted').decision, true)
  assert.equal(describeTaskStatus('stop_failed').attention, true)
  assert.equal(describeTaskStatus('question_pending').decision, false)

  const unknown = describeTaskStatus('future_status')
  assert.equal(unknown.known, false)
  assert.equal(unknown.phase, 'unknown')
  assert.equal(unknown.label, '状态未知')
  assert.equal(unknown.gap.code, 'task-status-unknown')
})

// ---------------------------------------------------------------- 补充消息四态

test('补充消息按 saved→admitted→seen→processed 四态展示，不以“已发送”冒充“已处理”', () => {
  assert.deepEqual(MESSAGE_STATE_SEQUENCE, ['saved', 'admitted', 'seen', 'processed'])
  const saved = messageStateView('saved')
  assert.equal(saved.label, '已保存')
  assert.equal(saved.order, 0)
  assert.equal(saved.terminal, false)
  assert.match(saved.detail, /宿主/)
  const processed = messageStateView('processed')
  assert.equal(processed.label, '已处理')
  assert.equal(processed.order, 3)
  assert.equal(processed.terminal, true)
  assert.equal(saved.order < processed.order, true)

  const failed = messageStateView('failed')
  assert.equal(failed.label, '投递失败')
  assert.equal(failed.attention, true)
  assert.equal(failed.terminal, true)

  const unknown = messageStateView('weird')
  assert.equal(unknown.known, false)
  assert.equal(unknown.gap.code, 'message-status-unknown')
  assert.equal(unknown.order, null)
})

test('消息时间线只给摘要与状态证据，四步顺序固定，失败/被取代单独标注', () => {
  const messages = [
    {
      id: 'message-1',
      summary: '补充：先只读检查入口。',
      status: 'seen',
      createdAt: '2026-11-17T01:00:00.000Z',
      admittedAt: '2026-11-17T01:00:01.000Z',
      seenAt: '2026-11-17T01:00:02.000Z',
      processedAt: null,
      failedAt: null,
      error: null,
    },
    {
      id: 'message-2',
      summary: '纠正：不要修改配置。',
      status: 'failed',
      createdAt: '2026-11-17T01:01:00.000Z',
      admittedAt: null,
      seenAt: null,
      processedAt: null,
      failedAt: '2026-11-17T01:01:05.000Z',
      error: { code: 'delivery-rejected', message: '宿主拒绝了投递' },
    },
  ]
  const timeline = messageTimeline(messages)
  assert.equal(timeline.length, 2)
  assert.deepEqual(timeline[0].steps.map((step) => step.key), MESSAGE_STATE_SEQUENCE)
  assert.deepEqual(timeline[0].steps.map((step) => step.done), [true, true, true, false])
  assert.equal(timeline[0].statusView.label, '已看到')
  assert.equal(timeline[0].summary, '补充：先只读检查入口。')
  assert.equal(timeline[0].failed, false)

  assert.equal(timeline[1].failed, true)
  assert.equal(timeline[1].statusView.label, '投递失败')
  assert.equal(timeline[1].error.code, 'delivery-rejected')
  assert.equal(timeline[1].steps.every((step) => step.done === false), true)
})

// ---------------------------------------------------------------- 待回答提问卡片

test('执行会话的提问以待回答卡片呈现，已回答卡片保留回答摘要与绑定任务', () => {
  const pendingQuestion = {
    id: 'question-1',
    taskId: 'task-1',
    attemptId: 'attempt-1',
    question: '是否允许读取 node_modules 之外的构建配置？',
    options: ['允许', '不允许'],
    status: 'pending',
    createdAt: '2026-11-17T01:02:00.000Z',
    answeredAt: null,
    answerMessageId: null,
    answerSummary: null,
  }
  const answeredQuestion = {
    id: 'question-0',
    taskId: 'task-1',
    attemptId: 'attempt-1',
    question: '是否需要包含测试文件？',
    options: ['需要', '不需要'],
    status: 'answered',
    createdAt: '2026-11-17T00:59:00.000Z',
    answeredAt: '2026-11-17T01:00:30.000Z',
    answerMessageId: 'message-9',
    answerSummary: '需要包含测试文件。',
  }
  const cards = questionCards(task({ questions: [answeredQuestion, pendingQuestion], pendingQuestions: [pendingQuestion] }))
  assert.equal(cards.length, 2)
  assert.deepEqual(cards.map((card) => card.id), ['question-1', 'question-0'])

  const pending = cards[0]
  assert.equal(pending.cardStatus, 'pending')
  assert.equal(pending.statusView.label, '待回答')
  assert.deepEqual(pending.options, ['允许', '不允许'])
  assert.equal(pending.answerRequest.method, 'POST')
  assert.equal(pending.answerRequest.path, '/api/central-agent/follow-up')
  assert.deepEqual(pending.answerRequest.body, { taskId: 'task-1', kind: 'answer', questionId: 'question-1', content: '' })

  const answered = cards[1]
  assert.equal(answered.cardStatus, 'answered')
  assert.equal(answered.statusView.label, '已回答')
  assert.equal(answered.answerSummary, '需要包含测试文件。')
  assert.equal(answered.answerMessageId, 'message-9')
  assert.equal(answered.answerRequest, null)
})

test('回答请求绑定原任务与问题；空回答给出明确字段错误而不是提交', () => {
  const empty = buildAnswerRequest({ taskId: 'task-1', questionId: 'question-1', content: '  ' })
  assert.equal(empty.ok, false)
  assert.deepEqual(empty.errors.map((error) => error.code), ['answer-required'])

  const ok = buildAnswerRequest({ taskId: 'task-1', questionId: 'question-1', content: ' 不允许。 ' })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.request, {
    method: 'POST',
    path: '/api/central-agent/follow-up',
    body: { taskId: 'task-1', kind: 'answer', questionId: 'question-1', content: '不允许。' },
  })
})

// ---------------------------------------------------------------- 任务侧栏

test('任务侧栏空态与加载态可区分，空态明确说明还没有任务', () => {
  const loading = buildSidebar(undefined)
  assert.equal(loading.status, 'loading')
  assert.match(loading.message, /正在读取/)
  assert.deepEqual(loading.groups, [])

  const empty = buildSidebar([])
  assert.equal(empty.status, 'ready')
  assert.equal(empty.empty, true)
  assert.match(empty.emptyMessage, /还没有/)
  assert.deepEqual(empty.groups, [])
  assert.deepEqual(empty.totals, { taskCount: 0, decisionCount: 0, attentionCount: 0 })
})

test('任务侧栏按工作区分组并给出阶段、待决策数量；普通进度不进入侧栏行', () => {
  const tasks = [
    summary({ id: 'task-1', status: 'analysis_running', workspacePath: 'F:/demo/beta', updatedAt: '2026-11-17T03:00:00.000Z' }),
    summary({
      id: 'task-2',
      status: 'question_pending',
      workspacePath: 'F:/demo/alpha',
      pendingQuestionCount: 2,
      updatedAt: '2026-11-17T04:00:00.000Z',
    }),
    summary({
      id: 'task-3',
      status: 'reviewed',
      workspacePath: 'F:/demo/alpha',
      pendingQuestionCount: 0,
      updatedAt: '2026-11-17T02:00:00.000Z',
    }),
    summary({ id: 'task-4', status: 'clarification_required', workspacePath: null, updatedAt: '2026-11-17T01:00:00.000Z' }),
  ]
  const sidebar = buildSidebar(tasks, { activeTaskId: 'task-2' })
  assert.equal(sidebar.status, 'ready')
  assert.deepEqual(sidebar.groups.map((group) => group.label), ['F:/demo/alpha', 'F:/demo/beta', '未指定工作区'])
  assert.deepEqual(sidebar.groups[0].tasks.map((row) => row.id), ['task-2', 'task-3'])
  assert.equal(sidebar.groups[0].tasks[0].phaseLabel, '等待回答')
  assert.equal(sidebar.groups[0].tasks[0].decisionCount, 2, '两个待回答问题就是两个待决策，不再叠加一个阶段决策')
  assert.equal(sidebar.groups[0].tasks[1].decisionCount, 1)
  assert.equal(sidebar.groups[0].decisionCount, 3)
  assert.equal(sidebar.groups[0].tasks[0].active, true)
  assert.equal(sidebar.totals.taskCount, 4)
  assert.equal(sidebar.totals.decisionCount, 4)
  assert.deepEqual(Object.keys(sidebar.groups[0].tasks[1]).sort(), [
    'active',
    'attention',
    'decisionCount',
    'id',
    'phase',
    'phaseLabel',
    'status',
    'title',
    'updatedAt',
    'workspacePath',
  ])
  assert.equal(sidebar.groups[0].tasks[1].messages, undefined)
  assert.equal(sidebar.groups[0].tasks[1].logs, undefined)
})

test('侧栏把未知状态标成缺口，不用猜测的阶段或模拟任务填充', () => {
  const sidebar = buildSidebar([summary({ id: 'task-x', status: 'something-new', workspacePath: 'F:/demo/alpha' })])
  const row = sidebar.groups[0].tasks[0]
  assert.equal(row.phase, 'unknown')
  assert.equal(row.phaseLabel, '状态未知')
  assert.equal(row.decisionCount, 0)
  assert.deepEqual(sidebar.gaps.map((gap) => gap.code), ['task-status-unknown'])
})

test('服务不可用时侧栏显示明确错误、不给任何任务行', () => {
  const sidebar = buildSidebar(undefined, {
    error: { status: 503, body: { code: 'hub-unavailable', message: '中枢服务未配置（缺少任务存储或会话网关）' } },
  })
  assert.equal(sidebar.status, 'error')
  assert.equal(sidebar.error.code, 'hub-unavailable')
  assert.match(sidebar.error.message, /中枢服务未配置/)
  assert.deepEqual(sidebar.groups, [])
  assert.equal(sidebar.totals, null)
})

test('待决策数量 = 待回答问题数 + 阶段本身需要的决策，不把普通进度算进去', () => {
  assert.equal(decisionCount(summary({ status: 'analysis_running', pendingQuestionCount: 0 })), 0)
  assert.equal(decisionCount(summary({ status: 'question_pending', pendingQuestionCount: 2 })), 2)
  assert.equal(decisionCount(summary({ status: 'reviewed', pendingQuestionCount: 0 })), 1)
  assert.equal(decisionCount(summary({ status: 'needs_attention', pendingQuestionCount: 1 })), 2)
  assert.equal(decisionCount(summary({ status: 'completed', pendingQuestionCount: 0 })), 0)
})

// ---------------------------------------------------------------- 提交与澄清

test('工作区选项只来自已登记任务并可手输路径；缺少工作区登记路由时标为明确缺口', () => {
  const loading = workspaceOptions(undefined)
  assert.equal(loading.status, 'loading')
  assert.deepEqual(loading.options, [])

  const empty = workspaceOptions([])
  assert.equal(empty.status, 'ready')
  assert.deepEqual(empty.options, [])
  assert.deepEqual(empty.gaps.map((gap) => gap.code), ['workspace-registry-unavailable'])

  const options = workspaceOptions([summary({ workspacePath: 'F:/demo/alpha' }), summary({ id: 'task-2', workspacePath: 'F:/demo/alpha' }), summary({ id: 'task-3', workspacePath: 'F:/demo/beta' })])
  assert.deepEqual(options.options.map((option) => option.path), ['F:/demo/alpha', 'F:/demo/beta'])
  assert.deepEqual(options.options[0].taskIds, ['task-1', 'task-2'])
  assert.deepEqual(options.gaps.map((gap) => gap.code), ['workspace-registry-unavailable'])
})

test('提交分析请求校验工作区与描述，歧义时给澄清选项而不是替用户猜工作区', () => {
  const missing = buildSubmitRequest({ workspace: ' ', description: '' })
  assert.equal(missing.ok, false)
  assert.deepEqual(missing.errors.map((error) => error.code), ['workspace-required', 'description-required'])

  const ok = buildSubmitRequest({ workspace: ' F:/demo/alpha ', description: ' 只读分析入口 ' })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.request, {
    method: 'POST',
    path: '/api/central-agent/tasks',
    body: { workspace: 'F:/demo/alpha', description: '只读分析入口' },
  })

  const resubmit = buildSubmitRequest({ workspace: 'F:/demo/beta', description: '只读分析入口' }, { taskId: 'task-1' })
  assert.deepEqual(resubmit.request.body, { workspace: 'F:/demo/beta', description: '只读分析入口', taskId: 'task-1' })
})

test('澄清视图展示服务端歧义原因与候选工作区，候选缺失时明确标注缺口', () => {
  const clarified = task({
    status: 'clarification_required',
    workspace: null,
    workspaces: [],
    clarification: {
      reason: 'workspace-required',
      message: '请指定要分析的工作区（绝对路径）',
      candidates: ['F:/demo/alpha', 'F:/demo/beta'],
      askedAt: '2026-11-17T00:30:00.000Z',
    },
  })
  const view = clarificationView(clarified)
  assert.equal(view.required, true)
  assert.equal(view.reason, 'workspace-required')
  assert.match(view.message, /请指定/)
  assert.deepEqual(view.candidates.map((candidate) => candidate.path), ['F:/demo/alpha', 'F:/demo/beta'])
  assert.deepEqual(view.candidates[0].request.body, {
    taskId: 'task-1',
    workspace: 'F:/demo/alpha',
    description: '分析入口文件与配置读取方式',
  })
  assert.deepEqual(view.gaps, [])

  const noCandidates = clarificationView(task({ clarification: { reason: 'multiple-workspaces', message: '存在多个工作区', candidates: [] } }))
  assert.equal(noCandidates.required, true)
  assert.deepEqual(noCandidates.candidates, [])
  assert.deepEqual(noCandidates.gaps.map((gap) => gap.code), ['clarification-candidates-missing'])

  assert.equal(clarificationView(task()).required, false)
})

test('提交结果映射区分已派发、待澄清与需要处理，不把未知结果当成成功', () => {
  assert.equal(submitOutcomeView({ outcome: 'dispatched', task: task() }).kind, 'dispatched')
  assert.equal(submitOutcomeView({ outcome: 'clarification_required', task: task({ clarification: { reason: 'workspace-required', message: '请指定工作区', candidates: [] } }) }).kind, 'clarification')
  const attention = submitOutcomeView({ outcome: 'attention_required', task: task({ status: 'needs_attention', attention: { code: 'read-only-unenforced', message: '只读边界无法确认' } }) })
  assert.equal(attention.kind, 'attention')
  assert.equal(attention.notice.code, 'read-only-unenforced')
  const unknown = submitOutcomeView({ outcome: 'something-else' })
  assert.equal(unknown.kind, 'unknown')
  assert.equal(unknown.gap.code, 'submit-outcome-unknown')
})

// ---------------------------------------------------------------- 补充提交结果

test('补充重复提交给出明确提示而不是产生第二条，投递失败不冒充已处理', () => {
  const duplicate = followupOutcomeView({
    outcome: 'duplicate',
    message: { id: 'message-1', status: 'admitted', summary: '补充：先检查入口。' },
    task: task(),
  })
  assert.equal(duplicate.kind, 'duplicate')
  assert.equal(duplicate.notice.level, 'info')
  assert.match(duplicate.notice.message, /未产生第二条/)

  const admitted = followupOutcomeView({ outcome: 'admitted', message: { id: 'message-2', status: 'admitted', summary: '补充：先检查入口。' }, task: task() })
  assert.equal(admitted.kind, 'admitted')
  assert.match(admitted.notice.message, /四态/)
  assert.notEqual(admitted.notice.message, '已处理')

  const failed = followupOutcomeView({ outcome: 'delivery_failed', message: { id: 'message-3', status: 'failed', error: { code: 'host-rejected', message: '宿主拒绝' } }, task: task() })
  assert.equal(failed.kind, 'failed')
  assert.equal(failed.notice.level, 'error')
  assert.equal(failed.notice.code, 'host-rejected')

  assert.equal(followupOutcomeView({ outcome: 'weird' }).kind, 'unknown')
})

test('补充请求校验内容并绑定原任务；回答走 kind=answer 与 questionId', () => {
  const empty = buildFollowupRequest({ taskId: 'task-1', content: '   ' })
  assert.equal(empty.ok, false)
  assert.deepEqual(empty.errors.map((error) => error.code), ['followup-content-required'])

  const ok = buildFollowupRequest({ taskId: 'task-1', content: ' 先只读检查入口。 ', messageId: 'message-1' })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.request.body, { taskId: 'task-1', content: '先只读检查入口。', messageId: 'message-1' })
})

// ---------------------------------------------------------------- 结果摘要与主区

test('结果摘要只展示服务端给出的摘要与计数；报告缺失时标缺口而不是编造结论', () => {
  const ready = resultSummaryView(task())
  assert.equal(ready.available, true)
  assert.equal(ready.reportId, 'report-1')
  assert.equal(ready.summary, REPORT.summary)
  assert.equal(ready.findingsCount, 1)
  assert.equal(ready.evidenceCount, 1)
  assert.equal(ready.reviewVerdict, 'passed')
  assert.deepEqual(ready.gaps, [])

  const missing = resultSummaryView(task({ reports: [], analysis: { attemptId: 'attempt-1', sessionId: 'session-1', status: 'reported', report: null } }))
  assert.equal(missing.available, false)
  assert.equal(missing.summary, null)
  assert.deepEqual(missing.gaps.map((gap) => gap.code), ['report-missing'])

  const absent = resultSummaryView(null)
  assert.equal(absent.available, false)
  assert.equal(absent.gaps, undefined)
})

test('对话主区区分空态、加载、错误与就绪；任务数据缺失时明确报错而非展示旧内容', () => {
  assert.equal(mainAreaView({ taskId: null }).mode, 'idle')
  assert.match(mainAreaView({ taskId: null }).message, /选择任务|提交/)
  assert.equal(mainAreaView({ taskId: 'task-1', loading: true }).mode, 'loading')
  assert.match(mainAreaView({ taskId: 'task-1', loading: true }).message, /正在读取/)

  const error = mainAreaView({ taskId: 'task-9', error: { status: 404, body: { code: 'task-not-found', message: '未知任务：task-9' } } })
  assert.equal(error.mode, 'error')
  assert.equal(error.error.code, 'task-not-found')
  assert.equal(error.stage, null)
  assert.equal(error.result, null)

  const missing = mainAreaView({ taskId: 'task-1', task: null })
  assert.equal(missing.mode, 'error')
  assert.equal(missing.gap.code, 'task-data-missing')

  const ready = mainAreaView({ taskId: 'task-1', task: task() })
  assert.equal(ready.mode, 'ready')
  assert.equal(ready.stage.phase, 'decision')
  assert.equal(ready.stage.label, '审查通过，待验收或批准方案')
  assert.equal(ready.result.summary, REPORT.summary)
  assert.deepEqual(ready.messages, [])
  assert.deepEqual(ready.questions, [])
  assert.equal(ready.clarification.required, false)
  assert.equal(Array.isArray(ready.actions), true)
})

// ---------------------------------------------------------------- 错误与缺口

test('HTTP 错误与网络错误映射为明确可读状态，保留服务端错误码，不伪造成功数据', () => {
  const unavailable = describeApiError({ status: 503, body: { code: 'hub-unavailable', message: '中枢服务未配置' } })
  assert.equal(unavailable.kind, 'unavailable')
  assert.equal(unavailable.title, '中枢服务不可用')
  assert.equal(unavailable.code, 'hub-unavailable')
  assert.match(unavailable.message, /中枢服务未配置/)

  const network = describeApiError({ status: 0, transportError: 'TypeError: fetch failed' })
  assert.equal(network.kind, 'network')
  assert.equal(network.title, '无法连接中枢服务')
  assert.match(network.message, /fetch failed/)

  const forbidden = describeApiError({ status: 403, body: { code: 'approval-source-untrusted', message: '批准来源不可信' } })
  assert.equal(forbidden.kind, 'forbidden')
  assert.equal(forbidden.code, 'approval-source-untrusted')

  assert.equal(describeApiError({ status: 404, body: { code: 'task-not-found', message: '未知任务' } }).kind, 'not-found')
  assert.equal(describeApiError({ status: 409, body: { code: 'task-not-accepted', message: '未验收' } }).kind, 'conflict')
  assert.equal(describeApiError({ status: 400, body: { code: 'bad-json', message: '请求体不是合法 JSON' } }).kind, 'invalid-request')
  assert.equal(describeApiError({ status: 500, body: { code: 'internal-error', message: '内部错误' } }).kind, 'server-error')

  const unknown = describeApiError({ status: 418, body: null })
  assert.equal(unknown.kind, 'unknown')
  assert.match(unknown.message, /418/)
  assert.equal(unknown.code, null)

  const invalidResponse = describeApiError({ status: 200, transportError: '中枢服务响应不是合法 JSON：Unexpected token' })
  assert.equal(invalidResponse.kind, 'invalid-response')
  assert.equal(invalidResponse.title, '中枢服务响应无法解析')
  assert.match(invalidResponse.message, /JSON/)
})

// ---------------------------------------------------------------- 审批动作区

test('审批动作只来自已实现且服务端校验的目录，按状态启用/禁用并给禁用原因', () => {
  for (const id of ['approve-plan', 'start-implementation', 'accept-result', 'approve-integration', 'stop', 'verify-stop', 'resume', 'cleanup', 'retrospective-confirm', 'knowledge-maintenance']) {
    assert.equal(IMPLEMENTED_ACTION_IDS.includes(id), true, `缺少已实现动作：${id}`)
  }
  for (const forbidden of ['push', 'deploy', 'delete-remote-branch', 'merge', 'rollback']) {
    assert.equal(IMPLEMENTED_ACTION_IDS.includes(forbidden), false)
  }

  const reviewed = actionAreaView(task({ status: 'reviewed' }))
  assert.deepEqual(reviewed.actions.map((action) => action.id).sort(), ['accept-result', 'approve-plan', 'stop'])
  const approvePlan = reviewed.actions.find((action) => action.id === 'approve-plan')
  assert.equal(approvePlan.enabled, false)
  assert.deepEqual(approvePlan.missing, ['actionId'])
  assert.equal(approvePlan.request, null)
  assert.match(approvePlan.reason, /用户动作/)
  const accept = reviewed.actions.find((action) => action.id === 'accept-result')
  assert.equal(accept.enabled, false)
  assert.deepEqual(accept.missing, ['actionId'])
  assert.equal(accept.request, null)
  const acceptReady = actionAreaView(task({ status: 'reviewed' }), { actionId: 'action-accept' })
  assert.deepEqual(acceptReady.actions.find((action) => action.id === 'accept-result').request.body, {
    taskId: 'task-1',
    actionId: 'action-accept',
  })

  const approvable = actionAreaView(task({ status: 'reviewed' }), { actionId: 'action-42', scopeSummary: '只调整入口装配' })
  assert.deepEqual(approvable.actions.find((action) => action.id === 'approve-plan').request.body, {
    taskId: 'task-1',
    planVersion: 'plan-1',
    scopeSummary: '只调整入口装配',
    actionId: 'action-42',
  })

  const approved = actionAreaView(task({ status: 'approved' }))
  const start = approved.actions.find((action) => action.id === 'start-implementation')
  assert.equal(start.enabled, true)
  assert.deepEqual(start.request.body, { taskId: 'task-1', planVersion: 'plan-1' })

  const accepted = actionAreaView(task({ status: 'accepted' }))
  assert.deepEqual(accepted.actions.map((action) => action.id).sort(), ['approve-integration', 'stop'])
  const integration = accepted.actions.find((action) => action.id === 'approve-integration')
  assert.equal(integration.enabled, false)
  assert.deepEqual(integration.missing.sort(), ['actionId', 'targetBranch'])
  const integrationReady = actionAreaView(task({ status: 'accepted' }), { actionId: 'action-7', targetBranch: 'main', targetCommit: 'abc123' })
  assert.deepEqual(integrationReady.actions.find((action) => action.id === 'approve-integration').request.body, {
    taskId: 'task-1',
    targetBranch: 'main',
    targetCommit: 'abc123',
    actionId: 'action-7',
  })

  const stopped = actionAreaView(task({ status: 'stopped' }))
  assert.equal(stopped.actions.find((action) => action.id === 'resume').enabled, true)
  const stopping = actionAreaView(task({ status: 'stopping' }))
  assert.equal(stopping.actions.find((action) => action.id === 'verify-stop').enabled, true)
  const running = actionAreaView(task({ status: 'analysis_running' }))
  assert.equal(running.actions.find((action) => action.id === 'stop').enabled, true)

  const completed = actionAreaView(task({ status: 'completed' }))
  assert.equal(completed.actions.find((action) => action.id === 'cleanup').enabled, true)
  const maintenance = completed.actions.find((action) => action.id === 'knowledge-maintenance')
  assert.equal(maintenance.enabled, false)
  assert.deepEqual(maintenance.missing, ['maintenanceRequest'])

  const unknownStatus = actionAreaView(task({ status: 'future_status' }))
  assert.deepEqual(unknownStatus.actions, [])
  assert.deepEqual(unknownStatus.gaps.map((gap) => gap.code), ['action-status-unknown'])
})

test('复盘确认只在草稿就绪时启用；纠正必须带纠正内容', () => {
  const readyTask = task({ status: 'reviewed', retrospective: { id: 'retro-1', status: 'draft_ready', contentHash: 'hash-1', sections: {} } })
  const confirm = actionAreaView(readyTask)
  const action = confirm.actions.find((item) => item.id === 'retrospective-confirm')
  assert.equal(action.enabled, true)
  assert.deepEqual(action.request.body, { taskId: 'task-1', decision: 'confirmed' })

  const corrected = actionAreaView(readyTask, { retrospectiveDecision: 'corrected' })
  const correctionAction = corrected.actions.find((item) => item.id === 'retrospective-confirm')
  assert.equal(correctionAction.enabled, false)
  assert.deepEqual(correctionAction.missing, ['correction'])

  const noDraft = actionAreaView(task({ status: 'reviewed', retrospective: { id: 'retro-1', status: 'running' } }))
  assert.equal(noDraft.actions.find((item) => item.id === 'retrospective-confirm'), undefined)
})

test('动作区不出现未实现能力，禁用动作不携带可提交请求', () => {
  const all = [
    actionAreaView(task({ status: 'reviewed' })),
    actionAreaView(task({ status: 'accepted' })),
    actionAreaView(task({ status: 'completed' })),
    actionAreaView(task({ status: 'needs_attention' })),
  ]
  for (const view of all) {
    for (const action of view.actions) {
      assert.equal(IMPLEMENTED_ACTION_IDS.includes(action.id), true)
      if (!action.enabled) {
        assert.equal(action.request, null, `禁用动作 ${action.id} 不应有可提交请求`)
        assert.ok(typeof action.reason === 'string' && action.reason.length > 0)
      }
    }
  }
  assert.equal(ACTION_AREA_IDS.includes('push'), false)
})

// ---------------------------------------------------------------- 证据抽屉

test('证据抽屉默认全部折叠、不加载正文，展开才请求对应路由', () => {
  const initial = createEvidenceDrawer('task-1')
  assert.deepEqual(initial.sections, Object.fromEntries(EVIDENCE_SECTION_IDS.map((id) => [id, 'collapsed'])))
  for (const id of EVIDENCE_SECTION_IDS) assert.equal(evidenceSectionView(initial, id).status, 'collapsed')

  const expandedRecovery = expandEvidence(initial, 'recovery-package')
  assert.equal(expandedRecovery.request.method, 'GET')
  assert.equal(expandedRecovery.request.path, '/api/central-agent/recovery')
  assert.equal(evidenceSectionView(expandedRecovery.state, 'recovery-package').status, 'loading')

  const expandedReport = expandEvidence(initial, 'report-summary')
  assert.deepEqual(expandedReport.request, { method: 'GET', path: '/api/central-agent/task', query: { taskId: 'task-1' } })
})

test('证据展开后按需渲染摘要；恢复包只显示汇总与缺口，不加载聊天或日志', () => {
  let state = createEvidenceDrawer('task-1')
  state = expandEvidence(state, 'report-summary').state
  state = applyEvidenceResult(state, 'report-summary', { task: task() })
  const report = evidenceSectionView(state, 'report-summary')
  assert.equal(report.status, 'ready')
  assert.equal(report.data.reportId, 'report-1')
  assert.equal(report.data.summary, REPORT.summary)
  assert.equal(report.data.chat, undefined)
  assert.equal(report.data.logs, undefined)

  // 任务详情缓存可复用：再次展开审查结论时不需要重复请求。
  const reviewExpand = expandEvidence(state, 'review-conclusion')
  assert.equal(reviewExpand.request, null)
  const review = evidenceSectionView(reviewExpand.state, 'review-conclusion')
  assert.equal(review.status, 'ready')
  assert.equal(review.data.reviews[0].verdict, 'passed')
  assert.equal(review.data.reviews[0].summary, REVIEW.summary)

  const recovery = {
    kind: 'hub-recovery',
    version: 1,
    generatedAt: '2026-11-17T02:00:00.000Z',
    activeTaskCount: 1,
    summary: { activeTasks: 1, pendingDecisions: 1, gaps: 1 },
    pendingDecisions: [{ taskId: 'task-1', kind: 'acceptance', ask: '审查已通过：可以验收结果' }],
    gaps: [{ code: 'report-missing', taskId: 'task-9', message: '报告记录缺失' }],
    tasks: [],
    notifications: [],
  }
  let recovered = expandEvidence(reviewExpand.state, 'recovery-package').state
  recovered = applyEvidenceResult(recovered, 'recovery-package', { recovery })
  const recoveryView = evidenceSectionView(recovered, 'recovery-package')
  assert.equal(recoveryView.status, 'ready')
  assert.equal(recoveryView.data.generatedAt, recovery.generatedAt)
  assert.equal(recoveryView.data.pendingDecisionCount, 1)
  assert.equal(recoveryView.data.gapCount, 1)
  assert.deepEqual(recoveryView.data.pendingDecisions.map((item) => item.kind), ['acceptance'])
  assert.equal(recoveryView.data.tasks, undefined)
})

test('证据请求失败或数据缺失时显示明确错误，已加载数据不被模拟内容替代', () => {
  let state = createEvidenceDrawer('task-1')
  state = expandEvidence(state, 'recovery-package').state
  state = applyEvidenceError(state, 'recovery-package', { status: 503, body: { code: 'hub-unavailable', message: '中枢服务未配置' } })
  const failed = evidenceSectionView(state, 'recovery-package')
  assert.equal(failed.status, 'error')
  assert.equal(failed.error.code, 'hub-unavailable')

  let missing = createEvidenceDrawer('task-1')
  missing = attachEvidenceTask(missing, null)
  missing = expandEvidence(missing, 'task-detail').state
  missing = applyEvidenceResult(missing, 'task-detail', { task: null })
  const missingView = evidenceSectionView(missing, 'task-detail')
  assert.equal(missingView.status, 'error')
  assert.equal(missingView.error.code, 'evidence-missing')

  const collapsedAgain = collapseEvidence(state, 'recovery-package')
  assert.equal(evidenceSectionView(collapsedAgain, 'recovery-package').status, 'collapsed')
  assert.equal(evidenceSectionView(collapsedAgain, 'recovery-package').data, undefined)
})
