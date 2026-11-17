/**
 * 接缝：执行/集成中断后的对账与副作用核查（票 18）。
 *
 * 观察面是「重建服务实例（模拟重启）后调用公开对账入口 → 持久任务事实 + 对账报告 +
 * 恢复包 + 通知」；不触碰对账模块内部：
 * - 崩溃点用真实服务产生（让宿主调用悬挂/直接停止旧实例），再用同一数据目录重建服务；
 * - 重启后的网关提供 `inspectSession`（会话是否存活/是否仍在跑回合）与 `inspectDelivery`
 *   （宿主会话日志中该 requestId 是否到达、回合是否结束、最后 assistant 文本）；
 * - git 端口是只读 fake：`inspect`/`summarizeChanges`/`inspectMerge` 不执行任何写操作，
 *   测试断言对账没有触发 merge/prompt/createSession 等重放动作。
 */
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import {
  analysisReportText,
  createFakeGateway,
  createFakeIds,
  createHarness,
  driveToAccepted,
  driveToImplementationStarted,
  reopenService,
} from './helpers.mjs'
import { createFakeGit, createFakeVerifier } from './fake-git.mjs'
import { createTaskStore } from '../src/task-store.js'
import { registerRoutes } from '../src/routes.js'
import { createService } from '../src/index.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'

// ---------------------------------------------------------------- fake 网关

/**
 * 在通用 fake 网关（createFakeGateway）上加「投递证据」端口：
 * `behavior.deliveryInspection` 是对象或函数（接收 { sessionId, requestId }），
 * 返回宿主的只读证据；`null` = 宿主无法核查（调用方必须按无法判定处理）。
 */
function createReconcileGateway({ actualSessionId = (request) => `host-${request.sessionId}` } = {}) {
  const gateway = createFakeGateway({ actualSessionId })
  gateway.calls.inspectDelivery = []
  gateway.behavior.deliveryInspection = null
  gateway.behavior.deliveryThrows = null
  gateway.inspectDelivery = async (request) => {
    gateway.calls.inspectDelivery.push({ ...request })
    if (gateway.behavior.deliveryThrows) throw gateway.behavior.deliveryThrows
    const value =
      typeof gateway.behavior.deliveryInspection === 'function'
        ? gateway.behavior.deliveryInspection(request, gateway.calls.inspectDelivery.length - 1)
        : gateway.behavior.deliveryInspection
    return value ? structuredClone(value) : null
  }
  return gateway
}

/** 宿主只读证据：会话仍活着、请求已到达、回合未结束。 */
function runningEvidence(overrides = {}) {
  return {
    sessionAlive: true,
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: false,
    assistantText: '',
    basis: { source: 'fake-session-log' },
    ...overrides,
  }
}

async function waitFor(predicate, label, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await delay(5)
  }
  throw new Error(`等待超时：${label}`)
}

function attemptOf(task, kind, predicate = () => true) {
  return task.attempts.filter((attempt) => attempt.kind === kind && predicate(attempt)).at(-1) ?? null
}

/** 重开服务（模拟重启）并显式跑一次启动对账。 */
async function reconcileAfterRestart(h, { gateway, git = h.git, worktreeRoot = h.worktreeRoot, ...overrides } = {}) {
  const reopened = reopenService(h, { gateway, git, worktreeRoot, ...overrides })
  const report = await reopened.reconcileExecution({ source: 'startup' })
  return { reopened, report }
}

// ---------------------------------------------------------------- 用例

test('实施中崩溃且会话已结束/回合未完成：对账判定中断，不重放也不重建会话', async (t) => {
  const h = createHarness(t)
  const task = await driveToImplementationStarted(h)
  const impl = attemptOf(task, 'implementation')
  assert.equal(task.status, 'implementing')
  assert.ok(impl.sessionId, '实施尝试已绑定宿主返回的会话')

  // 崩溃后宿主侧：会话已不在活动注册表（冷会话），回合没有正常结束。
  const gateway = createReconcileGateway()
  gateway.behavior.deliveryInspection = {
    sessionAlive: false,
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: false,
    assistantText: '',
    basis: { source: 'fake-session-log' },
  }
  // 只读 git 证据：worktree 里已有提交（对账必须如实报告，不能声称“无副作用”）。
  h.git.behavior.headCommit = 'impl-commit-2'
  const gitOpsBefore = h.git.operations().length

  const { reopened, report } = await reconcileAfterRestart(h, { gateway })

  assert.equal(report.counts.inspected, 1)
  assert.equal(report.counts.needsAttention, 1)
  const entry = report.entries[0]
  assert.equal(entry.attemptId, impl.id)
  assert.equal(entry.disposition, 'needs_attention')
  assert.equal(entry.code, 'execution-interrupted')
  assert.equal(entry.evidence.worktree.headCommit, 'impl-commit-2')
  assert.equal(entry.evidence.worktree.commitChanged, true, '提交变化必须写入对账依据')
  const addedOps = [...new Set(h.git.operations().slice(gitOpsBefore))].sort()
  assert.deepEqual(addedOps, ['inspect', 'summarizeChanges'], '对账只做只读 git 核查，不 commit/不 merge')

  // 尝试被如实关闭，任务进入待人工决定；不自动重试、不重建会话、不重投提示。
  const view = await reopened.getTask(task.id)
  assert.equal(view.status, 'needs_attention')
  assert.equal(view.attempts.find((attempt) => attempt.id === impl.id).status, 'failed')
  assert.equal(view.attention.source, 'reconciliation')
  assert.equal(gateway.calls.create.length, 0, '不自动重建会话')
  assert.equal(gateway.calls.prompt.length, 0, '不自动重放实施提示')

  // 无法确认结果：产生 decision 通知，并进入任务视图/恢复包。
  const notifications = await reopened.listNotifications()
  const decision = notifications.find((item) => item.taskId === task.id && item.type === 'decision')
  assert.ok(decision, '需要用户决定的对账结论必须产生 decision 通知')
  assert.match(decision.detail ?? '', /execution-interrupted|会话/)

  const pkg = await reopened.recoveryPackage()
  assert.equal(pkg.capabilities.crashReconciliation, true)
  assert.equal(pkg.reconciliation.lastRunId, report.id)
  assert.ok(pkg.reconciliation.needsAttention.some((item) => item.taskId === task.id))
  const index = pkg.tasks.find((item) => item.taskId === task.id)
  assert.ok(index.reconciliation.codes.includes('execution-interrupted'))
})

test('实施中会话仍存活并仍在跑回合：对账只标注等待，不改状态、不取消、不重派', async (t) => {
  const h = createHarness(t)
  const task = await driveToImplementationStarted(h)
  const impl = attemptOf(task, 'implementation')

  const gateway = createReconcileGateway()
  gateway.setSessionState(impl.sessionId, { active: true, running: true })
  gateway.behavior.deliveryInspection = runningEvidence()

  const { reopened, report } = await reconcileAfterRestart(h, { gateway })

  assert.equal(report.counts.inspected, 1)
  assert.equal(report.counts.waiting, 1)
  assert.equal(report.entries[0].disposition, 'waiting')
  assert.equal(report.entries[0].code, 'session-turn-running')

  const view = await reopened.getTask(task.id)
  assert.equal(view.status, 'implementing')
  assert.equal(view.attempts.find((attempt) => attempt.id === impl.id).status, 'running')
  assert.equal(view.attention, null)
  assert.equal(gateway.calls.cancel.length, 0, '对账不得取消仍在执行的会话')
  assert.equal(gateway.calls.create.length, 0)
  assert.equal(gateway.calls.prompt.length, 0)
  const reconciliationNotifications = (await reopened.listNotifications()).filter(
    (item) => item.kind === 'execution-reconciliation',
  )
  assert.deepEqual(reconciliationNotifications, [], '仍在执行的普通等待不需要唤醒用户')
})

test('宿主不提供会话核查能力：对账进入 needs_attention 并写明缺口，不猜测结果', async (t) => {
  const h = createHarness(t)
  const task = await driveToImplementationStarted(h)

  const gateway = createReconcileGateway()
  gateway.behavior.inspectUnsupported = true
  gateway.behavior.deliveryInspection = runningEvidence()

  const { reopened, report } = await reconcileAfterRestart(h, { gateway })

  assert.equal(report.entries[0].disposition, 'needs_attention')
  assert.equal(report.entries[0].code, 'session-inspection-unavailable')
  assert.ok(
    report.entries[0].evidence.gaps.some((gap) => gap.code === 'session-inspection-unavailable'),
    '缺口必须逐条写入依据',
  )
  assert.equal(report.ports.sessionInspection, false)
  const view = await reopened.getTask(task.id)
  assert.equal(view.status, 'needs_attention')
  assert.equal(gateway.calls.create.length, 0, '无法确认时也不重建会话')
})

test('会话已结束但宿主日志确认回合已结束：按证据续接处理，不重投原提示', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })
  const analysis = submitted.task.attempts[0]
  assert.equal(submitted.task.status, 'analysis_running')

  // 崩溃前回合已经完成，但回合结束事件没有到达中枢（报告未落盘）。
  const gateway = createReconcileGateway()
  gateway.behavior.deliveryInspection = {
    sessionAlive: false,
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: true,
    assistantText: analysisReportText(),
    basis: { source: 'fake-session-log' },
  }

  const { reopened, report } = await reconcileAfterRestart(h, { gateway })

  assert.equal(report.counts.resumed, 1)
  assert.equal(report.entries[0].disposition, 'resumed')
  assert.equal(report.entries[0].code, 'turn-report-consumed')

  // 续接走既有回合处理：分析报告落盘并派发审查；原分析提示不重投。
  const view = await reopened.getTask(submitted.task.id)
  assert.equal(view.reports.length, 1)
  assert.equal(view.reports[0].summary.length > 0, true)
  assert.equal(view.status, 'review_running')
  assert.equal(gateway.calls.prompt.filter((call) => call.requestId.endsWith(':analysis:1')).length, 0)
  assert.equal(gateway.calls.create.length, 1, '只创建审查会话，不重建执行会话')
  assert.equal(gateway.calls.create[0].title.startsWith('审查：'), true)
  assert.equal(gateway.calls.delivery === undefined, true)
})

test('旧停止代次的在途尝试：对账只隔离进历史，不改当前状态、不触发审查', async (t) => {
  const h = createHarness(t)
  const task = await driveToImplementationStarted(h)
  const impl = attemptOf(task, 'implementation')

  // 模拟崩溃后停止代次已推进：旧尝试仍停在 running，但已不属于当前代次。
  await h.store.mutate((state) => {
    const target = state.tasks[task.id]
    target.stopEpoch = 2
    target.stop = { stopEpoch: 2, status: 'stopped', fence: true, updatedAt: h.clock.now() }
    target.status = 'stopped'
    const attempt = state.attempts[impl.id]
    attempt.stopEpoch = 1
  })

  const gateway = createReconcileGateway()
  gateway.behavior.deliveryInspection = runningEvidence()

  const { reopened, report } = await reconcileAfterRestart(h, { gateway })
  const isolated = report.entries.find((entry) => entry.attemptId === impl.id)
  assert.equal(isolated.disposition, 'isolated')
  assert.equal(isolated.code, 'stale-attempt')

  const state = await reopened.store.read()
  assert.equal(state.attempts[impl.id].status, 'superseded')
  assert.equal(state.tasks[task.id].status, 'stopped', '旧代次必然不能恢复任务状态')
  assert.equal(
    state.history.some((item) => item.kind === 'stale-attempt-isolated' && item.attemptId === impl.id),
    true,
    '隔离事实进历史',
  )

  // 旧会话的迟到回合结束：只进历史，不覆盖状态、不触发审查/复盘。
  const reviewsBefore = (await reopened.store.read()).reviews
  const retrosBefore = (await reopened.store.read()).retrospectives
  const outcome = await reopened.onSessionTurnEnd(impl.sessionId, {
    requestId: impl.requestId,
    reason: { kind: 'completed' },
    finalText: '实施完成（迟到报告）',
  })
  assert.equal(outcome.outcome, 'ignored')
  const after = await reopened.store.read()
  assert.equal(after.tasks[task.id].status, 'stopped')
  assert.deepEqual(Object.keys(after.reviews), Object.keys(reviewsBefore))
  assert.deepEqual(Object.keys(after.retrospectives), Object.keys(retrosBefore))
  const late = after.history.filter((item) => item.kind === 'late-report-after-stop' || item.kind === 'duplicate-or-late-report')
  assert.ok(late.length >= 1, '迟到报告只进历史')
})

test('停止核实中：对账给出会话收敛证据但不替代显式停止核实', async (t) => {
  const h = createHarness(t)
  const task = await driveToImplementationStarted(h)
  const impl = attemptOf(task, 'implementation')

  // 取消被接纳但会话仍有回合在跑：停止只能进入 `stopping`，等待显式核实。
  h.gateway.behavior.cancelLeavesRunning = true
  const stopped = await h.service.stopTask(task.id)
  assert.equal(stopped.outcome, 'stopping')
  assert.equal((await h.store.read()).tasks[task.id].status, 'stopping')

  const gateway = createReconcileGateway()
  gateway.setSessionState(impl.sessionId, { active: true, running: false })
  gateway.behavior.deliveryInspection = runningEvidence({ turnCompleted: false })

  const { reopened, report } = await reconcileAfterRestart(h, { gateway })
  const entry = report.entries.find((item) => item.attemptId === impl.id)
  assert.equal(entry.disposition, 'waiting')
  assert.equal(entry.code, 'stop-verification-pending')

  const state = await reopened.store.read()
  assert.equal(state.tasks[task.id].status, 'stopping', '停止状态由票 13 的显式核实推进')
  // 显式核实仍然可用（票 13 语义不变）。
  const verified = await reopened.verifyStop(task.id)
  assert.equal(verified.outcome, 'stopped')
  assert.equal((await reopened.getTask(task.id)).status, 'stopped')
})

test('集成中断且只读核查确认合并未发生：不自动重复合并，给出可重新批准的决定', async (t) => {
  const h = createHarness(t, { verification: createFakeVerifier() })
  const accepted = await driveToAccepted(h)
  h.userActionResolver.register('integrate-action-1', { taskId: accepted.task.id, kind: 'integration-approval' })
  // 合并调用悬挂：模拟“已认领 merging、结果未落盘”的崩溃窗口。
  h.git.behavior.merge = () => new Promise(() => {})
  void h.service.approveIntegration(accepted.task.id, { targetBranch: 'main', actionId: 'integrate-action-1' })
  await waitFor(async () => (await h.store.read()).tasks[accepted.task.id].integration?.status === 'merging', '集成未进入 merging')
  await h.store.flush()
  const approvalId = (await h.store.read()).tasks[accepted.task.id].integration.approvalId

  const gateway = createReconcileGateway()
  const mutatingGit = createFakeGit()
  mutatingGit.behavior.inspectMerge = async () => ({
    supported: true,
    merged: false,
    currentBranch: 'main',
    targetHead: 'target-commit-1',
    basis: { source: 'fake-git-readonly' },
  })
  const reopened = reopenService(h, {
    gateway,
    git: mutatingGit,
    integrationVerification: createFakeVerifier(),
  })

  const report = await reopened.reconcileExecution({ source: 'startup' })
  const entry = report.entries.find((item) => item.kind === 'integration')
  assert.equal(entry.disposition, 'needs_attention')
  assert.equal(entry.code, 'merge-not-applied')
  assert.equal(entry.approvalId, approvalId)
  const operations = mutatingGit.operations()
  assert.equal(operations.includes('merge'), false, '确认未发生也不自动重试合并')

  const view = await reopened.getTask(accepted.task.id)
  assert.equal(view.status, 'integration_failed')
  assert.match(view.attention.code, /reconciliation|merge-not-applied/)
  const notifications = await reopened.listNotifications()
  assert.ok(notifications.some((item) => item.type === 'decision' && item.taskId === accepted.task.id))
})

test('集成中断且只读核查确认已合并：补记合并事实并续跑合并后验证，完成不重复合并', async (t) => {
  const h = createHarness(t, { verification: createFakeVerifier() })
  const accepted = await driveToAccepted(h)
  h.userActionResolver.register('integrate-action-2', { taskId: accepted.task.id, kind: 'integration-approval' })
  h.git.behavior.merge = () => new Promise(() => {})
  void h.service.approveIntegration(accepted.task.id, { targetBranch: 'main', actionId: 'integrate-action-2' })
  await waitFor(async () => (await h.store.read()).tasks[accepted.task.id].integration?.status === 'merging', '集成未进入 merging')
  await h.store.flush()

  const gateway = createReconcileGateway()
  const readOnlyGit = createFakeGit()
  readOnlyGit.behavior.inspectMerge = async () => ({
    supported: true,
    merged: true,
    mergeCommit: 'merge-commit-1',
    currentBranch: 'main',
    targetHead: 'merge-commit-1',
    previousTargetHead: 'target-commit-1',
    basis: { source: 'fake-git-readonly' },
  })
  const verifier = createFakeVerifier()
  const reopened = reopenService(h, { gateway, git: readOnlyGit, integrationVerification: verifier })

  const report = await reopened.reconcileExecution({ source: 'startup' })
  const entry = report.entries.find((item) => item.kind === 'integration')
  assert.equal(entry.disposition, 'resumed', JSON.stringify(entry))
  assert.equal(entry.code, 'merge-confirmed-verification-rerun')
  assert.equal(verifier.calls.length, 1, '确认已合并后只补跑一次合并后验证')
  assert.equal(readOnlyGit.operations().includes('merge'), false, '不重复合并')

  const view = await reopened.getTask(accepted.task.id)
  assert.equal(view.status, 'completed')
  assert.equal(view.integration.status, 'completed')
  assert.equal(view.integration.merge.commit, 'merge-commit-1')
  assert.equal(view.integration.runs.at(-1).status, 'completed')
})

test('集成尚在进程内排队：对账不得把它误判为崩溃残留', async (t) => {
  const h = createHarness(t, { verification: createFakeVerifier() })
  const accepted = await driveToAccepted(h)
  h.userActionResolver.register('integrate-action-3', { taskId: accepted.task.id, kind: 'integration-approval' })
  h.git.behavior.merge = () => new Promise(() => {})
  void h.service.approveIntegration(accepted.task.id, { targetBranch: 'main', actionId: 'integrate-action-3' })
  await waitFor(async () => (await h.store.read()).tasks[accepted.task.id].integration?.status === 'merging', '集成未进入 merging')

  const report = await h.service.reconcileExecution({ source: 'manual' })
  const entry = report.entries.find((item) => item.taskId === accepted.task.id && item.kind === 'integration')
  assert.equal(entry.disposition, 'waiting')
  assert.equal(entry.code, 'integration-in-progress')
  assert.equal((await h.service.getTask(accepted.task.id)).status, 'integrating', '在途集成不被改写')
})

test('显式对账路由与报告查询：可查询处理了哪些尝试、结论、依据与需人工项', async (t) => {
  const h = createHarness(t)
  const task = await driveToImplementationStarted(h)
  const gateway = createReconcileGateway()
  gateway.behavior.deliveryInspection = {
    sessionAlive: false,
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: false,
    assistantText: '',
  }
  const reopened = reopenService(h, { gateway, git: h.git, worktreeRoot: h.worktreeRoot })
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, reopened)
  t.after(() => dispose())

  const empty = await registry.invoke('GET', '/api/central-agent/execution-reconciliation')
  assert.equal(empty.status, 200)
  assert.equal((await empty.json()).report, null, '从未对账时报告为空')

  const triggered = await registry.invoke('POST', '/api/central-agent/execution-reconcile', { source: 'startup' })
  assert.equal(triggered.status, 200)
  const body = await triggered.json()
  assert.equal(body.report.counts.needsAttention, 1)

  const fetched = await registry.invoke('GET', '/api/central-agent/execution-reconciliation')
  const fetchedBody = await fetched.json()
  assert.equal(fetchedBody.report.id, body.report.id)
  const entry = fetchedBody.report.entries[0]
  assert.equal(entry.taskId, task.id)
  assert.ok(entry.detail && entry.detail.length > 0, '报告写明依据')
  assert.ok(entry.evidence, '报告带只读核查依据')

  const view = await reopened.getTask(task.id)
  assert.equal(view.executionReconciliation.lastRunId, body.report.id)
  assert.equal(view.executionReconciliation.needsAttention.length, 1)
})

test('崩溃在集成排队阶段：确认未开始，不自动重试合并，需要重新批准', async (t) => {
  const h = createHarness(t, { verification: createFakeVerifier() })
  const accepted = await driveToAccepted(h)
  h.userActionResolver.register('queued-action', { taskId: accepted.task.id, kind: 'integration-approval' })
  // 进程内队列不执行任务：模拟“批准已落盘、合并还没被领取”时崩溃。
  const stalledQueue = { run: () => new Promise(() => {}), pending: () => 1 }
  const stale = reopenService(h, {
    gateway: createFakeGateway(),
    git: h.git,
    worktreeRoot: h.worktreeRoot,
    integrationVerification: createFakeVerifier(),
    userActionResolver: h.userActionResolver,
    integrationQueue: stalledQueue,
  })
  void stale.approveIntegration(accepted.task.id, { targetBranch: 'main', actionId: 'queued-action' })
  await waitFor(
    async () => (await stale.store.read()).tasks[accepted.task.id].integration?.status === 'queued',
    '集成未停在 queued',
  )
  await stale.store.flush()

  const gateway = createReconcileGateway()
  const readOnlyGit = createFakeGit()
  const reopened = reopenService(h, { gateway, git: readOnlyGit, integrationVerification: createFakeVerifier() })
  const report = await reopened.reconcileExecution({ source: 'startup' })
  const entry = report.entries.find((item) => item.kind === 'integration')
  assert.equal(entry.disposition, 'needs_attention')
  assert.equal(entry.code, 'integration-not-started')
  assert.equal(readOnlyGit.operations().includes('merge'), false)
  assert.equal(readOnlyGit.operations().includes('inspectMerge'), false, '排队阶段没有待核查的合并动作')

  const view = await reopened.getTask(accepted.task.id)
  assert.equal(view.status, 'integration_failed')
  assert.equal(view.integration.status, 'failed')
  assert.ok((await reopened.listNotifications()).some((item) => item.type === 'decision'))
})

test('合并已确认但合并后验证未通过：不重复合并，如实记录验证失败', async (t) => {
  const h = createHarness(t, { verification: createFakeVerifier() })
  const accepted = await driveToAccepted(h)
  h.userActionResolver.register('integrate-action-4', { taskId: accepted.task.id, kind: 'integration-approval' })
  h.git.behavior.merge = () => new Promise(() => {})
  void h.service.approveIntegration(accepted.task.id, { targetBranch: 'main', actionId: 'integrate-action-4' })
  await waitFor(async () => (await h.store.read()).tasks[accepted.task.id].integration?.status === 'merging', '集成未进入 merging')
  await h.store.flush()

  const readOnlyGit = createFakeGit()
  readOnlyGit.behavior.inspectMerge = async () => ({
    supported: true,
    merged: true,
    mergeCommit: 'merge-commit-1',
    targetHead: 'merge-commit-1',
    previousTargetHead: 'target-commit-1',
    currentBranch: 'main',
  })
  const failingVerifier = createFakeVerifier({
    result: { passed: false, code: 'tests-failed', summary: '集成后测试失败' },
  })
  const reopened = reopenService(h, { gateway: createReconcileGateway(), git: readOnlyGit, integrationVerification: failingVerifier })
  const report = await reopened.reconcileExecution({ source: 'startup' })
  const entry = report.entries.find((item) => item.kind === 'integration')
  assert.equal(entry.disposition, 'needs_attention')
  assert.equal(entry.code, 'integration-resume-failed')
  assert.equal(failingVerifier.calls.length, 1)
  assert.equal(readOnlyGit.operations().includes('merge'), false, '不重复合并')

  const view = await reopened.getTask(accepted.task.id)
  assert.equal(view.status, 'integration_failed')
  assert.equal(view.integration.status, 'failed')
  assert.equal(view.integration.runs.at(-1).error.code, 'integration-verification-failed')
  assert.equal(view.integration.evidence.stage, 'verification')
})

test('崩溃在派发途中：启动对账判定未投递且不重建会话；显式对账跳过 dispatching 避免竞争', async (t) => {
  const gateway = createFakeGateway()
  gateway.behavior.promptAccepted = true
  // 让派发在「会话 ID 已落盘、请求未接纳」处悬挂。
  const hangPrompt = () => new Promise(() => {})
  gateway.prompt = async (request) => {
    gateway.calls.prompt.push({ ...request })
    return hangPrompt()
  }
  const h = createHarness(t, { gateway })
  void h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  await waitFor(async () => {
    const state = await h.store.read()
    return Object.values(state.attempts).some((attempt) => attempt.status === 'dispatching' && attempt.sessionId)
  }, '派发未停在 dispatching')
  await h.store.flush()

  const restarted = createReconcileGateway()
  restarted.behavior.deliveryInspection = { sessionAlive: true, requestPresent: false, userMessageSeen: false, turnCompleted: false, assistantText: '' }
  restarted.setSessionState('host-session-1', { active: true, running: false })
  const reopened = reopenService(h, { gateway: restarted, git: h.git, worktreeRoot: h.worktreeRoot })

  // 显式对账可能与仍在进行的派发竞争：跳过 dispatching。
  const manual = await reopened.reconcileExecution({ source: 'manual' })
  const manualEntry = manual.entries.find((item) => item.kind === 'analysis')
  assert.equal(manualEntry.disposition, 'waiting')
  assert.equal(manualEntry.code, 'dispatch-in-progress')

  const report = await reopened.reconcileExecution({ source: 'startup' })
  const entry = report.entries.find((item) => item.kind === 'analysis')
  assert.equal(entry.disposition, 'needs_attention')
  assert.equal(entry.code, 'dispatch-interrupted')
  assert.equal(restarted.calls.create.length, 0, '不重建会话')
  assert.equal(restarted.calls.prompt.length, 0, '不重放派发提示')

  const view = await reopened.getTask(manualEntry.taskId)
  assert.equal(view.status, 'needs_attention')
  assert.equal(view.attempts.find((attempt) => attempt.id === manualEntry.attemptId).status, 'failed')
})

test('插件启动时自动执行一次执行对账（createService）', async (t) => {
  const h = createHarness(t)
  const task = await driveToImplementationStarted(h)
  const impl = attemptOf(task, 'implementation')
  const gateway = createReconcileGateway()
  gateway.behavior.deliveryInspection = {
    sessionAlive: false,
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: false,
    assistantText: '',
  }
  const service = createService({
    deps: {
      store: createTaskStore({ dir: h.dir }),
      gateway,
      git: h.git,
      worktreeRoot: h.worktreeRoot,
      clock: h.clock,
      ids: createFakeIds(100),
    },
  })
  assert.ok(service, '注入依赖时应组装出服务实例')
  await waitFor(async () => (await service.getExecutionReconciliationReport()) !== null, '启动对账未执行')
  const report = await service.getExecutionReconciliationReport()
  assert.equal(report.counts.needsAttention, 1)
  assert.equal(report.entries[0].attemptId, impl.id)
  assert.equal((await service.getTask(task.id)).status, 'needs_attention')
  assert.equal(gateway.calls.create.length, 0, '启动对账不重建会话')
})

test('跨工作区集成中断：部分成功只标部分失败不宣称完成；全部步骤已落盘则补记完成', async (t) => {
  const h = createHarness(t)
  const now = '2026-01-01T00:00:00.000Z'
  const partialTaskId = 'task-cw-partial'
  const completeTaskId = 'task-cw-complete'
  const approval = {
    id: 'approval-cw',
    kind: 'integration-approval',
    taskId: partialTaskId,
    scope: 'cross-workspace',
    target: { branch: 'main' },
    sources: [
      { subtaskId: 'subtask-1', repoPath: h.workspace, branch: 'central-agent/a' },
      { subtaskId: 'subtask-2', repoPath: h.workspace, branch: 'central-agent/b' },
    ],
  }
  const makeIntegration = (status, steps) => ({
    scope: 'cross-workspace',
    status,
    approvalId: approval.id,
    target: { branch: 'main' },
    sources: approval.sources,
    subtasks: steps,
    runs: [{ approvalId: approval.id, status, requestedAt: now, merge: null, verification: null, error: null }],
    evidence: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  })
  await h.store.mutate((state) => {
    state.approvals[approval.id] = approval
    state.tasks[partialTaskId] = {
      id: partialTaskId,
      title: '跨工作区部分集成',
      kind: 'cross-workspace',
      status: 'integrating',
      workspace: { path: h.workspace, isGit: true },
      workspaces: [],
      subtaskIds: ['subtask-1', 'subtask-2'],
      attemptIds: [],
      reportIds: [],
      reviewIds: [],
      plan: { version: 'plan-1' },
      acceptance: { id: 'acceptance-cw' },
      crossWorkspaceExecution: { status: 'integrating' },
      integration: makeIntegration('merging', [
        { subtaskId: 'subtask-1', status: 'completed', merge: { status: 'merged', commit: 'm1' }, verification: { passed: true } },
        { subtaskId: 'subtask-2', status: 'queued', merge: null, verification: null },
      ]),
      createdAt: now,
      updatedAt: now,
    }
    state.tasks[completeTaskId] = {
      ...structuredClone(state.tasks[partialTaskId]),
      id: completeTaskId,
      title: '跨工作区已完成步骤',
      integration: makeIntegration('merging', [
        { subtaskId: 'subtask-1', status: 'completed', merge: { status: 'merged', commit: 'm1' }, verification: { passed: true } },
        { subtaskId: 'subtask-2', status: 'completed', merge: { status: 'merged', commit: 'm2' }, verification: { passed: true } },
      ]),
    }
  })

  const report = await h.service.reconcileExecution({ source: 'startup' })
  const partial = report.entries.find((item) => item.taskId === partialTaskId)
  assert.equal(partial.disposition, 'needs_attention')
  assert.equal(partial.code, 'cross-workspace-integration-partial')
  assert.equal(partial.evidence.completedSubtasks, 1)
  const complete = report.entries.find((item) => item.taskId === completeTaskId)
  assert.equal(complete.disposition, 'resumed')
  assert.equal(complete.code, 'cross-workspace-integration-completed')

  const state = await h.store.read()
  assert.equal(state.tasks[partialTaskId].status, 'integration_failed', '部分成功不宣称完成')
  assert.equal(state.tasks[completeTaskId].status, 'completed', '全部步骤已落盘时补记完成')
})



