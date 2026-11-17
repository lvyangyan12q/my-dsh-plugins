/**
 * 接缝：中枢换会话恢复（票 11）。
 *
 * 恢复包只从持久任务记录生成：活跃任务索引、每任务当前阶段与工作区、待用户决策项、
 * 批准引用、未交付结果摘要、最近失败/停止状态与待处理通知。不复制完整对话、工具日志、
 * 报告正文；单任务详情仍走既有查询接口按需展开。
 * 通知只对关键事件生成可恢复记录（需要用户决策 / 失败 / 停止结果 / 交付），
 * 同一任务同一事件类型在窗口内合并去重。
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createHarness, createTempDir, driveToReviewed, reopenService } from './helpers.mjs'
import { createFakeFetchRegistry } from './fake-routes.mjs'
import { registerRoutes } from '../src/routes.js'

test('恢复包给出活跃任务索引、阶段、工作区、待决策项与未交付结果摘要，不含报告正文与任务描述', async (t) => {
  const h = createHarness(t)
  const description = '分析入口文件与配置读取方式\n内部标记：这段不应进入恢复包'
  const reviewed = await driveToReviewed(h, { description })
  const report = reviewed.reports.at(-1)

  const pkg = await h.service.recoveryPackage()
  assert.equal(pkg.kind, 'hub-recovery')
  assert.equal(pkg.version, 1)
  assert.equal(typeof pkg.generatedAt, 'string')
  assert.equal(pkg.activeTaskCount, 1)
  assert.equal(pkg.tasks.length, 1)

  const index = pkg.tasks[0]
  assert.equal(index.taskId, reviewed.id)
  assert.equal(index.status, 'reviewed')
  assert.equal(index.phase, 'decision')
  assert.equal(index.workspacePath, h.workspace)
  assert.equal(index.planVersion, 'plan-1')
  assert.equal(index.description, undefined, '恢复包不复制任务描述/对话内容')
  assert.equal(index.reports, undefined)
  assert.equal(index.evidence, undefined)

  const decision = pkg.pendingDecisions.find((item) => item.taskId === reviewed.id)
  assert.ok(decision, '待决策任务必须出现在待决策项里')
  assert.equal(decision.kind, 'acceptance')
  assert.deepEqual([...decision.kinds].sort(), ['acceptance', 'plan-approval'])
  assert.ok(decision.actions.includes('accept-result'))
  assert.ok(decision.actions.includes('approve-plan'))

  const result = pkg.undeliveredResults.find((item) => item.taskId === reviewed.id)
  assert.ok(result, '尚未交付/验收的结果以摘要形式给出')
  assert.equal(result.reportId, report.id)
  assert.equal(result.summary, report.summary)
  assert.equal(result.findingsCount, report.findings.length)

  const serialized = JSON.stringify(pkg)
  assert.ok(!serialized.includes('内部标记'), '恢复包不含任务描述正文')
  assert.ok(!serialized.includes('export function setup'), '恢复包不含报告证据正文')
})

test('重启后的恢复包给出批准引用的版本与范围，并列出等待用户决定的事项', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  const actionId = h.userActionResolver.register('action-recovery-approve', { taskId: reviewed.id })
  const approved = await h.service.approvePlan(reviewed.id, {
    planVersion: reviewed.plan.version,
    scopeSummary: '仅调整配置读取校验',
    actionId,
  })
  assert.equal(approved.outcome, 'approved')

  const reopened = reopenService(h, { userActionResolver: h.userActionResolver })
  const pkg = await reopened.recoveryPackage()

  const index = pkg.tasks.find((item) => item.taskId === reviewed.id)
  assert.ok(index)
  assert.equal(index.status, 'approved')
  assert.equal(index.phase, 'approved')
  assert.equal(index.activeApprovalId, approved.approvalId)

  const approvalRef = pkg.approvals.find((item) => item.taskId === reviewed.id)
  assert.ok(approvalRef, '批准引用必须进入恢复包')
  assert.equal(approvalRef.approvalId, approved.approvalId)
  assert.equal(approvalRef.planVersion, 'plan-1')
  assert.equal(approvalRef.scopeSummary, '仅调整配置读取校验')
  assert.deepEqual(approvalRef.workspaces, [h.workspace])
  assert.equal(approvalRef.status, 'active')
  assert.equal(pkg.summary.activeApprovals, 1)

  const decision = pkg.pendingDecisions.find((item) => item.taskId === reviewed.id)
  assert.ok(decision)
  assert.equal(decision.kind, 'implementation-start')
  assert.ok(decision.actions.includes('start-implementation'))
})

test('缺失的尝试、批准与状态记录在恢复包中如实标注为缺口，不静默丢弃', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  const taskId = submitted.task.id
  const attemptId = submitted.task.attempts[0].id

  // 模拟记录被外部删除/损坏：当前尝试记录、任务状态不可用。
  await h.store.mutate((state) => {
    delete state.attempts[attemptId]
    state.tasks[taskId].status = 'externally_rewritten_status'
  })

  const pkg = await h.service.recoveryPackage()
  const index = pkg.tasks.find((item) => item.taskId === taskId)
  assert.ok(index, '状态未知的任务仍要出现，不能被静默丢弃')
  assert.equal(index.phase, 'unknown')
  assert.equal(index.currentAttempt, null, '不可用的尝试不伪造身份')
  assert.equal(index.integrity.ok, false)

  const attemptGap = pkg.gaps.find((item) => item.code === 'current-attempt-missing')
  assert.ok(attemptGap, '必须报告当前尝试缺失')
  assert.equal(attemptGap.taskId, taskId)
  assert.equal(attemptGap.attemptId, attemptId)

  const statusGap = pkg.gaps.find((item) => item.code === 'task-status-unknown')
  assert.ok(statusGap, '未知任务状态必须报告，而不是猜一个阶段')
  assert.equal(pkg.summary.gaps, pkg.gaps.length)
})

test('批准记录缺失或方案版本不一致时，恢复包标记 missing/expired 并报告缺口', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  const actionId = h.userActionResolver.register('action-approval-integrity', { taskId: reviewed.id })
  const approved = await h.service.approvePlan(reviewed.id, {
    planVersion: reviewed.plan.version,
    scopeSummary: '批准完整性检查',
    actionId,
  })
  const before = await h.store.read()
  const approvalRecord = before.approvals[approved.approvalId]

  await h.store.mutate((state) => {
    delete state.approvals[approved.approvalId]
  })
  const missingPkg = await h.service.recoveryPackage()
  const missing = missingPkg.approvals.find((item) => item.taskId === reviewed.id)
  assert.equal(missing.status, 'missing')
  assert.ok(missingPkg.gaps.some((gap) => gap.code === 'approval-missing'))
  assert.equal(missingPkg.tasks.find((item) => item.taskId === reviewed.id).integrity.ok, false)

  await h.store.mutate((state) => {
    state.approvals[approved.approvalId] = structuredClone(approvalRecord)
    state.tasks[reviewed.id].plan.version = 'plan-2'
  })
  const expiredPkg = await h.service.recoveryPackage()
  const expired = expiredPkg.approvals.find((item) => item.taskId === reviewed.id)
  assert.equal(expired.status, 'expired')
  assert.ok(expiredPkg.gaps.some((gap) => gap.code === 'approval-plan-version-mismatch'))
})

test('state.json 版本不符时恢复请求显式失败，不静默降级', async (t) => {
  const h = createHarness(t)
  writeFileSync(join(h.dir, 'state.json'), JSON.stringify({ version: 999, tasks: {} }), 'utf8')
  const reopened = reopenService(h)
  await assert.rejects(reopened.recoveryPackage(), (error) => {
    assert.equal(error.code, 'store/bad-version')
    return true
  })
})

test('普通进度只落记录不唤醒中枢，关键事件生成可恢复的通知记录', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })

  // 派发成功属于普通进度：任务记录可查，但不产生通知。
  assert.deepEqual(await h.service.listNotifications(), [])
  assert.equal((await h.service.getTask(submitted.task.id)).status, 'analysis_running')

  await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, {
    requestId: submitted.task.attempts[0].requestId,
    reason: { kind: 'crashed' },
  })

  const notifications = await h.service.listNotifications()
  assert.equal(notifications.length, 1)
  const failure = notifications[0]
  assert.equal(failure.type, 'failure')
  assert.equal(failure.kind, 'execution-not-completed')
  assert.equal(failure.taskId, submitted.task.id)
  assert.equal(failure.dedupeKey, `${submitted.task.id}:failure`)
  assert.equal(failure.status, 'pending')
  assert.equal(failure.count, 1)

  const pkg = await h.service.recoveryPackage()
  assert.equal(pkg.summary.pendingNotifications, 1)
  assert.equal(pkg.notifications[0].id, failure.id)
  const decision = pkg.pendingDecisions.find((item) => item.taskId === submitted.task.id)
  assert.ok(decision)
  assert.equal(decision.kind, 'needs-attention')
  assert.equal(decision.attempt.available, true)
  assert.ok(pkg.recentFailures.some((item) => item.taskId === submitted.task.id && item.code === 'execution-not-completed'))
})

test('交付事件生成通知，重启后仍可恢复；同一任务同一事件类型在窗口内合并', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)

  const deliveries = await h.service.listNotifications({ type: 'delivery' })
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].type, 'delivery')
  assert.equal(deliveries[0].kind, 'review-passed', '报告与审查通过同属交付事件，窗口内合并为最新状态')
  assert.equal(deliveries[0].count, 2)
  assert.equal(deliveries[0].dedupeKey, `${reviewed.id}:delivery`)

  const reopened = reopenService(h)
  const after = await reopened.listNotifications({ type: 'delivery' })
  assert.equal(after.length, 1)
  assert.equal(after[0].id, deliveries[0].id)
  assert.equal(after[0].count, 2)
})

test('同一任务同一事件类型超出合并窗口后重新生成通知', async (t) => {
  const h = createHarness(t)
  const other = createTempDir(t)
  const first = await h.service.submit({ workspaces: [h.workspace, other], description: '需要澄清目标工作区' })

  let decisions = await h.service.listNotifications({ type: 'decision' })
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0].kind, 'clarification-required')
  assert.equal(decisions[0].count, 1)

  // 仍在窗口内：同一任务同一事件类型合并，不新增通知记录。
  await h.service.submit({ taskId: first.task.id, workspaces: [h.workspace, other], description: '仍然不明确' })
  decisions = await h.service.listNotifications({ type: 'decision' })
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0].count, 2)

  // 超过合并窗口：重新生成一条记录。
  h.clock.set('2026-01-01T01:00:00.000Z')
  await h.service.submit({ taskId: first.task.id, workspaces: [h.workspace, other], description: '仍不明确' })
  decisions = await h.service.listNotifications({ type: 'decision' })
  assert.equal(decisions.length, 2)
  assert.equal(decisions.filter((item) => item.dedupeKey === `${first.task.id}:decision`).length, 2)
})

test('恢复后继续批准与开始实施，作用于原任务与原分析尝试绑定，不产生影子任务', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  const analysisAttemptId = reviewed.analysis.attemptId

  const reopened = reopenService(h, {
    userActionResolver: h.userActionResolver,
    git: h.git,
    worktreeRoot: h.worktreeRoot,
    implementationSandboxMode: 'workspace-write',
  })
  const pkg = await reopened.recoveryPackage()
  assert.ok(pkg.tasks.some((item) => item.taskId === reviewed.id))

  const actionId = h.userActionResolver.register('action-after-recovery', { taskId: reviewed.id })
  const approved = await reopened.approvePlan(reviewed.id, {
    planVersion: reviewed.plan.version,
    scopeSummary: '恢复后继续批准的范围',
    actionId,
  })
  assert.equal(approved.outcome, 'approved')
  assert.equal(approved.task.id, reviewed.id, '批准作用于原任务，不新建任务')

  const started = await reopened.startImplementation(reviewed.id, {
    planVersion: reviewed.plan.version,
    baselinePolicy: 'head-only',
  })
  assert.equal(started.outcome, 'implementation_started')
  assert.equal(started.task.id, reviewed.id)

  const state = await reopened.store.read()
  assert.equal(Object.keys(state.tasks).length, 1, '恢复后继续操作不产生影子任务')
  const task = state.tasks[reviewed.id]
  assert.ok(task.attemptIds.includes(analysisAttemptId), '原分析尝试仍在任务尝试链上')
  assert.equal(task.attemptIds.length, 3, '分析 + 审查 + 实施三次尝试，全部挂在原任务上')
  assert.notEqual(task.implementation.attemptId, analysisAttemptId)
  const handoff = task.handoffs.at(-1)
  assert.equal(handoff.from.attemptId, analysisAttemptId, '交接绑定原分析尝试，而非影子尝试')
  assert.equal(handoff.approvalId, approved.approvalId)

  const after = await reopened.recoveryPackage()
  const index = after.tasks.find((item) => item.taskId === reviewed.id)
  assert.equal(index.status, 'implementing')
  assert.equal(index.phase, 'implementation')
  assert.equal(after.pendingDecisions.some((item) => item.taskId === reviewed.id), false)
})

test('恢复后可继续补充澄清信息并派发到原任务', async (t) => {
  const h = createHarness(t)
  const other = createTempDir(t)
  const pending = await h.service.submit({ workspaces: [h.workspace, other], description: '目标不明确的分析' })
  assert.equal(pending.outcome, 'clarification_required')

  const reopened = reopenService(h)
  const pkg = await reopened.recoveryPackage()
  const index = pkg.tasks.find((item) => item.taskId === pending.task.id)
  assert.equal(index.phase, 'clarification')
  const decision = pkg.pendingDecisions.find((item) => item.taskId === pending.task.id)
  assert.equal(decision.kind, 'clarification')
  assert.ok(decision.actions.includes('submit-clarification'))

  const resumed = await reopened.submit({
    taskId: pending.task.id,
    workspace: h.workspace,
    description: '补充：只分析该工作区',
  })
  assert.equal(resumed.outcome, 'dispatched')
  assert.equal(resumed.task.id, pending.task.id, '继续操作作用于原任务')
  assert.equal(resumed.task.workspace.path, h.workspace)

  const state = await reopened.store.read()
  assert.equal(Object.keys(state.tasks).length, 1)
  assert.equal(state.tasks[pending.task.id].attemptIds.length, 1)
})

test('实施准入失败同样生成失败通知并进入恢复包，重启后可恢复', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  const actionId = h.userActionResolver.register('action-impl-failure', { taskId: reviewed.id })
  await h.service.approvePlan(reviewed.id, {
    planVersion: reviewed.plan.version,
    scopeSummary: '实施准入失败场景',
    actionId,
  })
  h.git.behavior.ensureThrows = new Error('git worktree add failed')

  const started = await h.service.startImplementation(reviewed.id, { baselinePolicy: 'head-only' })
  assert.equal(started.outcome, 'attention_required')

  const reopened = reopenService(h)
  const failures = await reopened.listNotifications({ type: 'failure' })
  assert.equal(failures.length, 1)
  assert.equal(failures[0].kind, 'worktree-create-failed')
  assert.equal(failures[0].taskId, reviewed.id)
  const pkg = await reopened.recoveryPackage()
  assert.equal(pkg.notifications[0].type, 'failure')
  assert.equal(pkg.notifications[0].taskAvailable, true)
  const decision = pkg.pendingDecisions.find((item) => item.taskId === reviewed.id)
  assert.equal(decision.kind, 'needs-attention')
})

test('旧 state.json 缺少 notifications 表时按空表加载，既有任务仍可恢复', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  const legacy = await h.store.read()
  delete legacy.notifications
  writeFileSync(join(h.dir, 'state.json'), JSON.stringify(legacy), 'utf8')

  const reopened = reopenService(h)
  assert.deepEqual(await reopened.listNotifications(), [])
  const pkg = await reopened.recoveryPackage()
  assert.equal(pkg.tasks[0].taskId, submitted.task.id)
})

/** 执行会话提问的结构化输出（票 10 的 followup-parser 契约）。 */
function questionText(question, options = []) {
  return ['需要确认。', '```json', JSON.stringify({ kind: 'question', question, options }), '```'].join('\n')
}

test('执行会话提问进入待决策项与决策通知，恢复后可继续回答原任务的问题', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  const asked = await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, {
    requestId: submitted.task.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: questionText('配置文件应读取哪个位置？', ['项目根配置', '用户目录配置']),
  })
  assert.equal(asked.outcome, 'question_recorded')
  const questionId = asked.question.id

  const reopened = reopenService(h)
  const pkg = await reopened.recoveryPackage()
  const index = pkg.tasks.find((item) => item.taskId === submitted.task.id)
  assert.equal(index.status, 'question_pending')
  assert.equal(index.phase, 'analysis')
  const decision = pkg.pendingDecisions.find((item) => item.taskId === submitted.task.id)
  assert.equal(decision.kind, 'question-answer')
  assert.ok(decision.actions.includes('answer-question'))
  assert.equal(decision.questions[0].questionId, questionId)
  assert.equal(decision.questions[0].question, '配置文件应读取哪个位置？')
  assert.deepEqual(decision.questions[0].options, ['项目根配置', '用户目录配置'])

  const notifications = await reopened.listNotifications({ type: 'decision' })
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].kind, 'question-asked')
  assert.equal(pkg.notifications[0].kind, 'question-asked')
  assert.equal(pkg.gaps.some((gap) => gap.code === 'question-missing'), false)

  const answered = await reopened.addFollowup(submitted.task.id, {
    kind: 'answer',
    questionId,
    content: '读取项目根目录的 config.json',
  })
  assert.equal(answered.outcome, 'admitted')
  assert.equal(answered.task.id, submitted.task.id, '回答作用于原任务')
  assert.equal(answered.task.status, 'analysis_running')
  const after = await reopened.recoveryPackage()
  assert.equal(after.pendingDecisions.some((item) => item.taskId === submitted.task.id), false)
})

test('恢复后继续向原任务补充要求，消息绑定原尝试，且补充成功不产生通知', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  const reopened = reopenService(h)

  const result = await reopened.addFollowup(submitted.task.id, { content: '补充：同时看配置读取顺序' })
  assert.equal(result.outcome, 'admitted')
  assert.equal(result.task.id, submitted.task.id, '补充作用于原任务')

  const state = await reopened.store.read()
  assert.equal(Object.keys(state.tasks).length, 1, '不产生影子任务')
  const followups = await reopened.getFollowups(submitted.task.id)
  assert.equal(followups.messages.length, 1)
  assert.equal(followups.messages[0].attemptId, submitted.task.attempts[0].id, '消息绑定原尝试')
  assert.deepEqual(await reopened.listNotifications(), [], '补充投递成功属普通进度，不生成通知')
})

test('补充投递失败生成失败通知，可在恢复包中看到', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  h.gateway.behavior.promptThrows = new Error('queue overloaded')

  const failed = await h.service.addFollowup(submitted.task.id, { content: '补充：只看配置文件' })
  assert.equal(failed.outcome, 'delivery_failed')

  const reopened = reopenService(h)
  const failures = await reopened.listNotifications({ type: 'failure' })
  assert.equal(failures.length, 1)
  assert.equal(failures[0].kind, 'followup-delivery-failed')
  assert.equal(failures[0].taskId, submitted.task.id)
  const pkg = await reopened.recoveryPackage()
  assert.ok(pkg.notifications.some((item) => item.kind === 'followup-delivery-failed'))
})

test('恢复包与通知可通过 HTTP 路由读取；存储版本不符时显式报错', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())

  const recoveryResponse = await registry.invoke('GET', '/api/central-agent/recovery')
  assert.equal(recoveryResponse.status, 200)
  const { recovery } = await recoveryResponse.json()
  assert.equal(recovery.kind, 'hub-recovery')
  assert.equal(recovery.tasks[0].taskId, reviewed.id)

  const notificationsResponse = await registry.invoke(
    'GET',
    `/api/central-agent/notifications?taskId=${reviewed.id}&type=delivery`,
  )
  assert.equal(notificationsResponse.status, 200)
  const notifications = (await notificationsResponse.json()).notifications
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].type, 'delivery')
  assert.equal(notifications[0].dedupeKey, `${reviewed.id}:delivery`)

  const invalidType = await registry.invoke('GET', '/api/central-agent/notifications?type=progress')
  assert.equal(invalidType.status, 400)
  assert.equal((await invalidType.json()).code, 'notification-type-invalid')

  // 版本不符的 state.json：恢复路由返回明确错误，不返回空恢复包。
  writeFileSync(join(h.dir, 'state.json'), JSON.stringify({ version: 999, tasks: {} }), 'utf8')
  const broken = reopenService(h)
  const brokenRegistry = createFakeFetchRegistry()
  registerRoutes(brokenRegistry, broken)
  const brokenResponse = await brokenRegistry.invoke('GET', '/api/central-agent/recovery')
  assert.equal(brokenResponse.status, 500)
  assert.equal((await brokenResponse.json()).code, 'store/bad-version')
})




