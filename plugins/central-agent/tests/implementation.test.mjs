/**
 * 接缝：方案批准与进入实施（票 12）。
 *
 * 公开边界是 `CentralAgentService.approvePlan()` / `startImplementation()`：
 * - 批准后只进入 `approved`，此时不创建 worktree、不调用 git 端口；
 * - 只有显式 `startImplementation()` 才 inspect 基线、创建/复用 worktree、换到受限实施会话；
 * - 批准校验（版本/来源/工作区/范围）与脏基线、非 Git 拒绝都在应用边界可观察。
 * git 与宿主用户动作来源均通过注入端口 fake，记录参数与调用顺序。
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { registerRoutes } from '../src/routes.js'
import { createHarness, createTempDir, driveToReviewed, promptText } from './helpers.mjs'

const PLAN_VERSION = 'plan-1'
const SCOPE = '只调整 src/index.js 的入口装配'

/** 模拟宿主 `connection.fetch.register(spec)`：收集路由并按 Request 调用。 */
function createFakeFetchRegistry() {
  const specs = new Map()
  return {
    specs,
    register(spec) {
      specs.set(`${spec.path} ${spec.methods.join(',')}`, spec)
      return () => specs.delete(`${spec.path} ${spec.methods.join(',')}`)
    },
    async invoke(method, url, body) {
      const parsed = new URL(url, 'http://127.0.0.1:3080')
      const spec = [...specs.values()].find((item) => item.path === parsed.pathname && item.methods.includes(method))
      assert.ok(spec, `没有注册路由：${method} ${url}`)
      const init = { method, headers: {} }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = typeof body === 'string' ? body : JSON.stringify(body)
      }
      return spec.fetch(new Request(parsed, init))
    },
  }
}

async function approvedHarness(t, { actionId = 'user-action-1' } = {}) {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  h.userActionResolver.register(actionId, { taskId: reviewed.id })
  const approved = await h.service.approvePlan(reviewed.id, {
    planVersion: PLAN_VERSION,
    scopeSummary: SCOPE,
    actionId,
  })
  assert.equal(approved.outcome, 'approved')
  return { h, task: approved.task, actionId }
}

test('方案批准绑定任务、计划版本、工作区集合、范围摘要与可信来源，且不创建 worktree', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  const createsBefore = h.gateway.calls.create.length
  const gitCallsBefore = h.git.calls.length
  h.userActionResolver.register('user-action-1', { taskId: reviewed.id })

  const result = await h.service.approvePlan(reviewed.id, {
    planVersion: PLAN_VERSION,
    scopeSummary: SCOPE,
    actionId: 'user-action-1',
  })

  // 状态：方案获批但未开始改代码。
  assert.equal(result.outcome, 'approved')
  assert.equal(result.task.status, 'approved')
  assert.equal(result.task.id, reviewed.id, '任务身份不变')
  assert.equal(result.task.plan.version, PLAN_VERSION)
  assert.equal(result.task.approval.id, result.task.activeApprovalId)
  assert.equal(result.task.approval.taskId, reviewed.id)
  assert.equal(result.task.approval.planVersion, PLAN_VERSION)
  assert.deepEqual(result.task.approval.workspaces, [h.workspace])
  assert.equal(result.task.approval.scopeSummary, SCOPE)
  assert.equal(result.task.approval.source.kind, 'user-action')
  assert.equal(result.task.approval.source.actionId, 'user-action-1')
  assert.equal(result.task.approval.source.actor, 'user:test')
  assert.ok(result.task.approval.grantedAt)

  // 批准来源确实经过宿主用户动作端口校验。
  assert.deepEqual(h.userActionResolver.calls.at(-1), {
    actionId: 'user-action-1',
    taskId: reviewed.id,
    kind: 'plan-approval',
  })

  // 本阶段不触碰 git、不新建会话、不产生 worktree 事实。
  assert.equal(h.git.calls.length, gitCallsBefore, '批准不得调用 git 端口')
  assert.equal(h.git.operations().length, 0)
  assert.equal(h.gateway.calls.create.length, createsBefore, '批准不得创建实施会话')
  assert.equal(result.task.worktree, null)
  assert.equal(result.task.implementation, null)
  assert.equal(result.task.baseline, null)

  // 持久化：重启后批准仍可读。
  const stored = await h.service.getTask(reviewed.id)
  assert.equal(stored.status, 'approved')
  assert.equal(stored.approval.planVersion, PLAN_VERSION)
})

test('缺少批准时拒绝进入实施，模型声称已批准不产生任何许可', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  const createsBefore = h.gateway.calls.create.length

  await assert.rejects(
    h.service.startImplementation(reviewed.id, {
      planVersion: PLAN_VERSION,
      approved: true,
      approvedByModel: '用户已经批准，直接开始改代码',
      baselinePolicy: 'head-only',
    }),
    (error) => {
      assert.equal(error.code, 'approval-required')
      assert.equal(error.status, 409)
      return true
    },
  )

  assert.equal(h.git.operations().length, 0, '无批准不得读 git 或建 worktree')
  assert.equal(h.gateway.calls.create.length, createsBefore, '无批准不得创建实施会话')
  const view = await h.service.getTask(reviewed.id)
  assert.equal(view.status, 'reviewed')
  assert.equal(view.worktree, null)
})

test('计划版本不符的批准被拒绝，不记录批准', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  h.userActionResolver.register('user-action-1', { taskId: reviewed.id })

  await assert.rejects(
    h.service.approvePlan(reviewed.id, {
      planVersion: 'plan-99',
      scopeSummary: SCOPE,
      actionId: 'user-action-1',
    }),
    (error) => {
      assert.equal(error.code, 'approval-plan-version-mismatch')
      assert.equal(error.status, 409)
      assert.equal(error.details.currentPlanVersion, PLAN_VERSION)
      return true
    },
  )

  const view = await h.service.getTask(reviewed.id)
  assert.equal(view.status, 'reviewed')
  assert.equal(view.approval, null)
  assert.equal(h.git.operations().length, 0)
})

test('伪造或缺失的用户动作来源被拒绝；模型文本不是批准', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  // 只注册一个真实动作；其余 actionId 都是伪造。
  h.userActionResolver.register('real-action', { taskId: reviewed.id })

  for (const input of [
    { planVersion: PLAN_VERSION, scopeSummary: SCOPE, actionId: 'model-claimed-approval' },
    { planVersion: PLAN_VERSION, scopeSummary: SCOPE },
    { planVersion: PLAN_VERSION, scopeSummary: SCOPE, actionId: '' },
  ]) {
    await assert.rejects(h.service.approvePlan(reviewed.id, input), (error) => {
      assert.equal(error.code, 'approval-source-untrusted')
      assert.equal(error.status, 403)
      return true
    })
  }

  // 注册在其他任务上的动作也不能拿来批准本任务（来源绑定任务）。
  h.userActionResolver.register('other-task-action', { taskId: 'task-other' })
  await assert.rejects(
    h.service.approvePlan(reviewed.id, { planVersion: PLAN_VERSION, scopeSummary: SCOPE, actionId: 'other-task-action' }),
    (error) => {
      assert.equal(error.code, 'approval-source-untrusted')
      return true
    },
  )

  const view = await h.service.getTask(reviewed.id)
  assert.equal(view.status, 'reviewed')
  assert.equal(view.approval, null)
})

test('跨工作区与扩大范围的许可被拒绝，且不触碰 git 或宿主会话', async (t) => {
  const { h, task } = await approvedHarness(t)
  const other = createTempDir(t)

  await assert.rejects(h.service.startImplementation(task.id, { workspace: other }), (error) => {
    assert.equal(error.code, 'approval-workspace-out-of-scope')
    assert.equal(error.status, 403)
    assert.deepEqual(error.details.workspaces, [h.workspace])
    return true
  })
  assert.equal(h.git.operations().length, 0, '跨工作区不得读取或创建 worktree')
  assert.equal(h.gateway.calls.create.length, 2, '不得创建实施会话')

  await assert.rejects(
    h.service.startImplementation(task.id, { scopeSummary: `${SCOPE}，并顺便重构 src 与 docs` }),
    (error) => {
      assert.equal(error.code, 'approval-scope-expanded')
      assert.equal(error.status, 403)
      return true
    },
  )
  assert.equal(h.git.operations().length, 0)
  assert.equal(h.gateway.calls.create.length, 2)
  assert.equal((await h.service.getTask(task.id)).status, 'approved')
})

test('开始修改：确认基线、创建任务 worktree 与分支，换到受限实施会话并记录交接', async (t) => {
  const { h, task, actionId } = await approvedHarness(t)
  const analysisAttempt = task.attempts.find((attempt) => attempt.kind === 'analysis')
  const analysisSession = task.analysis.sessionId
  const approvalId = task.activeApprovalId
  const reportIdsBefore = task.reports.map((report) => report.id)
  const expectedWorktreePath = join(h.worktreeRoot, task.id)
  const expectedBranch = `central-agent/${task.id}`

  const started = await h.service.startImplementation(task.id, {
    planVersion: PLAN_VERSION,
    handoffReason: '分析完成，转入实施',
  })

  assert.equal(started.outcome, 'implementation_started')
  assert.equal(started.task.status, 'implementing')
  assert.equal(started.task.id, task.id, '任务身份不变')

  // git 端口：先确认仓库身份/分支/基线提交，再创建 worktree（不 stash/commit/copy）。
  assert.deepEqual(h.git.operations(), ['inspect', 'ensureWorktree'])
  assert.equal(h.git.calls[0].repoPath, h.workspace)
  const ensure = h.git.calls[1]
  assert.equal(ensure.repoPath, h.workspace)
  assert.equal(ensure.worktreePath, expectedWorktreePath)
  assert.equal(ensure.branch, expectedBranch)
  assert.equal(ensure.baseCommit, 'base-commit-1')

  // worktree 事实只在 git 成功后才写入。
  assert.equal(started.task.worktree.path, expectedWorktreePath)
  assert.equal(started.task.worktree.branch, expectedBranch)
  assert.equal(started.task.worktree.baseCommit, 'base-commit-1')
  assert.equal(started.task.worktree.repoPath, h.workspace)
  assert.equal(started.task.worktree.repoBranch, 'main')
  assert.equal(started.task.worktree.created, true)
  assert.equal(started.task.worktree.reused, false)
  assert.equal(started.task.worktree.approvalId, approvalId)
  assert.equal(started.task.worktree.planVersion, PLAN_VERSION)

  // 受限实施会话：新会话、cwd 指向 worktree、workspace-write、投递实施提示。
  assert.equal(h.gateway.calls.create.length, 3)
  const implCreate = h.gateway.calls.create[2]
  assert.equal(implCreate.cwd, expectedWorktreePath, '实施会话只能以任务 worktree 为工作目录')
  assert.equal(implCreate.sandboxMode, 'workspace-write')
  assert.notEqual(implCreate.sessionId, analysisSession)
  const implPrompt = h.gateway.calls.prompt[2]
  assert.equal(implPrompt.sessionId, 'host-session-3')
  const text = promptText(implPrompt)
  assert.match(text, /实施/)
  assert.match(text, /workspace-write|受限/)
  assert.match(text, new RegExp(expectedWorktreePath.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')), '提示词带 worktree 路径')
  assert.match(text, new RegExp(SCOPE), '提示词带已批准范围摘要')
  assert.match(text, new RegExp(PLAN_VERSION), '提示词带已批准方案版本')
  assert.match(text, /src\/index\.js/, '提示词带方案证据引用')

  // 实施尝试与交接事实：分析会话 → 实施会话，原因与批准范围、证据引用保留。
  const implAttempt = started.task.attempts.find((attempt) => attempt.kind === 'implementation')
  assert.equal(implAttempt.id, 'attempt-3')
  assert.equal(implAttempt.sandboxMode, 'workspace-write')
  assert.equal(implAttempt.sessionId, 'host-session-3')
  assert.equal(started.task.implementation.attemptId, 'attempt-3')
  assert.equal(started.task.implementation.sessionId, 'host-session-3')
  assert.equal(started.task.implementation.approvalId, approvalId)
  assert.equal(started.task.implementation.planVersion, PLAN_VERSION)
  assert.equal(started.task.implementation.handoffReason, '分析完成，转入实施')
  assert.equal(started.task.handoffs.length, 1)
  const handoff = started.task.handoffs[0]
  assert.equal(handoff.reason, '分析完成，转入实施')
  assert.deepEqual(handoff.from, {
    kind: 'analysis',
    attemptId: analysisAttempt.id,
    sessionId: analysisSession,
  })
  assert.deepEqual(handoff.to, {
    kind: 'implementation',
    attemptId: 'attempt-3',
    sessionId: 'host-session-3',
  })
  assert.equal(handoff.approvalId, approvalId)
  assert.equal(handoff.planVersion, PLAN_VERSION)

  // 同一任务身份、批准、证据引用不因交接改变。
  assert.equal(started.task.activeApprovalId, approvalId)
  assert.equal(started.task.approval.source.actionId, actionId)
  assert.equal(started.task.approval.scopeSummary, SCOPE)
  assert.deepEqual(started.task.reports.map((report) => report.id), reportIdsBefore)

  // 动作边界：实施尝试允许写入，原只读分析尝试仍拒绝。
  assert.deepEqual(await h.service.assertAction('attempt-3', 'write'), { allowed: true, action: 'write' })
  await assert.rejects(h.service.assertAction(analysisAttempt.id, 'write'), (error) => {
    assert.equal(error.code, 'read-only-violation')
    return true
  })
})

test('开始修改时复用已有任务 worktree 与分支，不重复创建', async (t) => {
  const { h, task } = await approvedHarness(t)
  const expectedWorktreePath = join(h.worktreeRoot, task.id)
  const expectedBranch = `central-agent/${task.id}`
  h.git.behavior.ensureResult = {
    created: false,
    reused: true,
    path: expectedWorktreePath,
    branch: expectedBranch,
    baseCommit: 'base-commit-1',
  }

  const started = await h.service.startImplementation(task.id, { planVersion: PLAN_VERSION })

  assert.equal(started.outcome, 'implementation_started')
  assert.equal(started.task.worktree.created, false)
  assert.equal(started.task.worktree.reused, true)
  assert.equal(started.task.worktree.path, expectedWorktreePath)
  assert.equal(h.git.calls.filter((call) => call.op === 'ensureWorktree').length, 1, '复用只调用一次 ensureWorktree')
  assert.equal(h.gateway.calls.create.length, 3)
  assert.equal(started.task.implementation.sessionId, 'host-session-3')
})

test('原工作区有未提交修改：不自动 stash/提交/复制，先要求用户选择基线处理方式', async (t) => {
  const { h, task } = await approvedHarness(t)
  h.git.behavior.dirty = true
  h.git.behavior.changes = [{ status: 'M', path: 'src/index.js' }]

  const blocked = await h.service.startImplementation(task.id, { planVersion: PLAN_VERSION })

  assert.equal(blocked.outcome, 'baseline_confirmation_required')
  assert.equal(blocked.task.status, 'approved', '基线未决不改变已批准状态')
  assert.equal(blocked.task.worktree, null)
  assert.equal(blocked.task.implementation, null)
  assert.equal(blocked.task.baseline.pending, true)
  assert.equal(blocked.task.baseline.dirty, true)
  assert.deepEqual(blocked.task.baseline.changes, [{ status: 'M', path: 'src/index.js' }])
  assert.deepEqual(blocked.task.baseline.options, ['head-only', 'cancel'])
  // 只读取基线；git 端口没有 stash/commit/copy 能力，未建 worktree、未建实施会话。
  assert.deepEqual(h.git.operations(), ['inspect'])
  assert.equal(h.gateway.calls.create.length, 2)

  // 用户显式选择「以 HEAD 为基线，保留原工作区未提交修改」后才继续。
  const started = await h.service.startImplementation(task.id, {
    planVersion: PLAN_VERSION,
    baselinePolicy: 'head-only',
  })
  assert.equal(started.outcome, 'implementation_started')
  assert.equal(started.task.baseline.policy, 'head-only')
  assert.equal(started.task.baseline.dirty, true)
  assert.equal(started.task.worktree.dirtyAtStart, true)
  assert.deepEqual(h.git.operations(), ['inspect', 'inspect', 'ensureWorktree'])
  assert.equal(h.gateway.calls.create.length, 3)
})

test('不支持的基线处理方式被拒绝，且不触碰 git', async (t) => {
  const { h, task } = await approvedHarness(t)
  h.git.behavior.dirty = true

  await assert.rejects(
    h.service.startImplementation(task.id, { planVersion: PLAN_VERSION, baselinePolicy: 'auto-stash' }),
    (error) => {
      assert.equal(error.code, 'baseline-policy-invalid')
      assert.equal(error.status, 422)
      assert.deepEqual(error.details.options, ['head-only', 'cancel'])
      return true
    },
  )

  assert.deepEqual(h.git.operations(), [])
  assert.equal(h.gateway.calls.create.length, 2)
  assert.equal((await h.service.getTask(task.id)).status, 'approved')
})

test('用户可取消实施，任务保持已批准且不留下 worktree', async (t) => {
  const { h, task } = await approvedHarness(t)
  h.git.behavior.dirty = true
  h.git.behavior.changes = [{ status: '??', path: 'notes.md' }]

  const cancelled = await h.service.startImplementation(task.id, {
    planVersion: PLAN_VERSION,
    baselinePolicy: 'cancel',
  })

  assert.equal(cancelled.outcome, 'implementation_cancelled')
  assert.equal(cancelled.task.status, 'approved')
  assert.equal(cancelled.task.worktree, null)
  assert.equal(cancelled.task.baseline.policy, 'cancel')
  assert.equal(cancelled.task.baseline.pending, false)
  assert.deepEqual(h.git.operations(), ['inspect'], '取消不创建 worktree')
  assert.equal(h.gateway.calls.create.length, 2)
})

test('非 Git 工作区拒绝进入实施，任务保持可分析', async (t) => {
  const { h, task } = await approvedHarness(t)
  h.git.behavior.isGit = false

  await assert.rejects(
    h.service.startImplementation(task.id, { planVersion: PLAN_VERSION }),
    (error) => {
      assert.equal(error.code, 'workspace-not-git')
      assert.equal(error.status, 422)
      return true
    },
  )

  assert.deepEqual(h.git.operations(), ['inspect'], '确认非 Git 后不再尝试 worktree')
  assert.equal(h.gateway.calls.create.length, 2, '不得创建实施会话')
  const view = await h.service.getTask(task.id)
  assert.equal(view.status, 'approved', '保持任务可继续分析/等待')
  assert.equal(view.worktree, null)
  assert.equal(view.reports.length, 1, '已有分析证据不受影响')
  assert.equal(view.review.verdict, 'passed')
})

test('worktree 创建失败只记录失败事实，不留下「已创建」假状态', async (t) => {
  const { h, task } = await approvedHarness(t)
  h.git.behavior.ensureThrows = new Error('fatal: could not create work tree')

  const result = await h.service.startImplementation(task.id, { planVersion: PLAN_VERSION })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.error.code, 'worktree-create-failed')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.attention.code, 'worktree-create-failed')
  assert.equal(result.task.worktree, null, 'git 失败不得写 worktree 已创建')
  assert.equal(result.task.implementation, null)
  assert.equal(result.task.handoffs.length, 0)
  assert.equal(h.gateway.calls.create.length, 2, 'worktree 失败不得创建实施会话')
  const attempt = result.task.attempts.find((item) => item.kind === 'implementation')
  assert.equal(attempt.status, 'failed')
  assert.equal(attempt.error.code, 'worktree-create-failed')
})

test('实施会话创建失败：如实保留已创建的 worktree，但不宣称已进入实施', async (t) => {
  const { h, task } = await approvedHarness(t)
  h.gateway.behavior.createThrows = new Error('宿主不可用')

  const result = await h.service.startImplementation(task.id, { planVersion: PLAN_VERSION })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.error.code, 'implementation-session-create-failed')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(result.task.worktree.created, true, 'git 已真实创建的部分要如实记录')
  assert.equal(result.task.worktree.path, join(h.worktreeRoot, task.id))
  assert.equal(result.task.implementation, null)
  assert.equal(result.task.handoffs.length, 0)
})

test('宿主未确认实施沙箱生效时 fail closed，不投递实施请求', async (t) => {
  const { h, task } = await approvedHarness(t)
  h.gateway.behavior.readOnlyEnforced = false

  const result = await h.service.startImplementation(task.id, { planVersion: PLAN_VERSION })

  assert.equal(result.outcome, 'attention_required')
  assert.equal(result.error.code, 'implementation-sandbox-not-enforced')
  assert.equal(result.task.status, 'needs_attention')
  assert.equal(h.gateway.calls.prompt.length, 2, '不得投递实施提示')
  assert.equal(result.task.implementation, null)
  const attempt = result.task.attempts.find((item) => item.kind === 'implementation')
  assert.equal(attempt.sessionId, 'host-session-3')
  assert.equal(attempt.sandboxEnforced, false)
})

test('已批准或已实施的任务不能重复批准', async (t) => {
  const { h, task } = await approvedHarness(t)

  await assert.rejects(
    h.service.approvePlan(task.id, { planVersion: PLAN_VERSION, scopeSummary: SCOPE, actionId: 'user-action-1' }),
    (error) => {
      assert.equal(error.code, 'task-already-approved')
      assert.equal(error.status, 409)
      return true
    },
  )
  assert.equal((await h.service.getTask(task.id)).approval.planVersion, PLAN_VERSION)
})

test('approve 路由登记批准但不建 worktree；implement 路由才进入实施', async (t) => {
  const h = createHarness(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())
  const reviewed = await driveToReviewed(h)
  h.userActionResolver.register('route-action', { taskId: reviewed.id })

  const approveResponse = await registry.invoke('POST', '/api/central-agent/approve', {
    taskId: reviewed.id,
    planVersion: PLAN_VERSION,
    scopeSummary: SCOPE,
    actionId: 'route-action',
  })
  assert.equal(approveResponse.status, 200)
  const approved = await approveResponse.json()
  assert.equal(approved.outcome, 'approved')
  assert.equal(approved.task.status, 'approved')
  assert.equal(approved.task.approval.planVersion, PLAN_VERSION)
  assert.equal(h.git.operations().length, 0, '批准路由不得调用 git')

  const implementResponse = await registry.invoke('POST', '/api/central-agent/implement', {
    taskId: reviewed.id,
    planVersion: PLAN_VERSION,
    handoffReason: '路由进入实施',
  })
  assert.equal(implementResponse.status, 200)
  const implemented = await implementResponse.json()
  assert.equal(implemented.outcome, 'implementation_started')
  assert.equal(implemented.task.status, 'implementing')
  assert.equal(implemented.task.worktree.branch, `central-agent/${reviewed.id}`)
  assert.equal(implemented.task.implementation.sessionId, 'host-session-3')
  assert.equal(implemented.task.handoffs[0].reason, '路由进入实施')
})

test('批准与实施路由把伪造来源、缺失批准映射为明确错误码', async (t) => {
  const h = createHarness(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())
  const reviewed = await driveToReviewed(h)

  const forged = await registry.invoke('POST', '/api/central-agent/approve', {
    taskId: reviewed.id,
    planVersion: PLAN_VERSION,
    scopeSummary: SCOPE,
    actionId: 'model-claimed-approval',
  })
  assert.equal(forged.status, 403)
  assert.equal((await forged.json()).code, 'approval-source-untrusted')

  const noApproval = await registry.invoke('POST', '/api/central-agent/implement', {
    taskId: reviewed.id,
    planVersion: PLAN_VERSION,
  })
  assert.equal(noApproval.status, 409)
  assert.equal((await noApproval.json()).code, 'approval-required')
  assert.equal(h.git.operations().length, 0)
})
