/**
 * 接缝：中枢应用边界 submit / approvePlan / startImplementation / onSessionTurnEnd /
 * acceptResult / approveIntegration / getTask / recoveryPackage —— 跨工作区实施、审查、
 * 联调、验收与串行集成（票 20）。
 *
 * 观察点：
 * - 统一批准后显式「开始修改」：为每个已批准子任务工作区分别确认基线、创建/复用独立
 *   worktree 与分支、切换到 workspace-write 受限实施会话；总任务身份、批准范围与证据引用不变；
 * - 只对统一方案覆盖且批准列明的工作区/子任务执行；新增工作区、追加子任务或扩大范围 → 403；
 *   未批准或方案不完整 → 409；
 * - 各子任务并行实施；每个子任务的实施结果由独立只读审查会话给出结论；
 * - 全部子任务审查通过后，协调层用注入的 `verification` 端口汇总联调证据，才进入用户验收；
 *   缺联调证据不得验收；
 * - 部分子任务实施/审查/合并失败时如实展示成功与失败范围，总任务不判完成、不擅自回滚，
 *   进入 needs_attention；
 * - 总任务验收只记录验收事实并绑定各子任务尝试与审查轮次；集成批准是独立动作，按目标串行，
 *   每合并一个子任务后重新验证；集成部分失败保留证据；
 * - 总任务视图与恢复包可列出各子任务阶段、worktree、审查结论与联调证据状态。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFakeGit, createFakeVerifier } from './fake-git.mjs'
import {
  analysisReportText,
  createHarness,
  createTempDir,
  implementationReportText,
  promptText,
  reviewVerdictText,
} from './helpers.mjs'
import { createGitWorktreePort } from '../src/worktree.js'

const TRANSCRIPT_MARKER = '跨工作区实施完整转录-MARKER-不得进入中枢'

function gitAvailable() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
}

/** 临时 git 仓库（含一次基线提交），绝不操作真实工作区。 */
function makeRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'ca-xw-repo-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(['init', '-b', 'main'], root)
  writeFileSync(join(root, 'README.md'), '# demo\n')
  git(['add', '.'], root)
  git(
    ['-c', 'user.name=CentralAgentTest', '-c', 'user.email=ca-test@example.com', 'commit', '-m', 'base commit'],
    root,
  )
  return root
}

/** 子任务分析报告：声明修改范围与验收条件，供统一方案与批准绑定。 */
function subtaskReportText(overrides = {}) {
  return [
    '分析完成。',
    '```json',
    JSON.stringify({
      kind: 'analysis',
      summary: '本工作区需要按统一接口约定调整入口。',
      findings: ['入口位于 src/index.js。'],
      evidence: [{ path: 'src/index.js', lineStart: 1, lineEnd: 20 }],
      interfaces: [{ name: 'ApiClient', description: '对外暴露 fetch 封装' }],
      dependsOn: [],
      modifications: ['src/index.js'],
      acceptance: ['入口装配通过测试'],
      ...overrides,
    }),
    '```',
    TRANSCRIPT_MARKER,
  ].join('\n')
}

async function submitCrossWorkspace(t, { count = 2, gateway = null, git = null, verification = undefined } = {}) {
  const h = createHarness(t, {
    ...(gateway ? { gateway } : {}),
    ...(git ? { git } : {}),
    ...(verification !== undefined ? { verification } : {}),
  })
  const workspaces = [h.workspace]
  for (let index = 1; index < count; index += 1) workspaces.push(createTempDir(t, `ca-xw-${index}-`))
  const result = await h.service.submit({ workspaces, description: '前后端协作：统一接口约定' })
  assert.equal(result.outcome, 'dispatched')
  return { h, task: result.task, workspaces }
}

async function reportAllSubtasks(h, task, makeText = () => subtaskReportText()) {
  let latest = task
  for (const subtask of task.subtasks) {
    const result = await h.service.onSessionTurnEnd(subtask.sessionId, {
      requestId: subtask.requestId,
      reason: { kind: 'completed' },
      finalText: makeText(subtask),
    })
    latest = result.task ?? (await h.service.getTask(task.id))
  }
  return latest
}

async function planApproved(t, options = {}) {
  const { h, task, workspaces } = await submitCrossWorkspace(t, options)
  const planned = await reportAllSubtasks(h, task)
  assert.equal(planned.status, 'plan_ready')
  h.userActionResolver.register('xw-plan-action', { taskId: planned.id })
  const approved = await h.service.approvePlan(planned.id, {
    planVersion: planned.plan.version,
    scopeSummary: '统一方案：按依赖顺序调整各工作区',
    actionId: 'xw-plan-action',
  })
  assert.equal(approved.outcome, 'approved')
  return { h, task: approved.task, planned, workspaces }
}

function implementationSessions(view) {
  return view.attempts.filter((attempt) => attempt.kind === 'implementation' && attempt.subtaskId)
}

async function startAll(t, options = {}) {
  const { h, task } = await planApproved(t, options)
  const started = await h.service.startImplementation(task.id, { baselinePolicy: 'head-only' })
  assert.equal(started.outcome, 'implementation_started')
  return { h, task: started.task }
}

function subtaskById(view, subtaskId) {
  return view.subtasks.find((item) => item.id === subtaskId)
}

function latestAttempt(view, { kind, subtaskId, phase = null }) {
  return [...view.attempts]
    .reverse()
    .find(
      (attempt) =>
        attempt.kind === kind &&
        attempt.subtaskId === subtaskId &&
        (phase === null || attempt.phase === phase),
    )
}

/** 子任务实施会话回报一次结构化实施结果。 */
async function reportImplementation(h, taskId, subtaskId, overrides = {}) {
  const view = await h.service.getTask(taskId)
  const attempt = latestAttempt(view, { kind: 'implementation', subtaskId })
  assert.ok(attempt, `子任务 ${subtaskId} 应有实施尝试`)
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(overrides),
  })
  return result.task ?? (await h.service.getTask(taskId))
}

/** 子任务独立审查会话回报一次审查结论。 */
async function reportReview(h, taskId, subtaskId, overrides = {}) {
  const view = await h.service.getTask(taskId)
  const attempt = latestAttempt(view, { kind: 'review', subtaskId, phase: 'implementation' })
  assert.ok(attempt, `子任务 ${subtaskId} 应有实施审查尝试`)
  const result = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(overrides),
  })
  return result.task ?? (await h.service.getTask(taskId))
}

/** 完成所有子任务：实施回合结束 + 独立审查通过。 */
async function completeAllSubtasks(h, view, reviewOverrides = {}) {
  let latest = view
  for (const subtask of view.subtasks) {
    latest = await reportImplementation(h, view.id, subtask.id)
    latest = await reportReview(h, view.id, subtask.id, reviewOverrides)
  }
  return latest
}

async function acceptFlow(t, options = {}) {
  const { h, task } = await startAll(t, options)
  const reviewed = await completeAllSubtasks(h, task)
  assert.equal(reviewed.status, 'reviewed')
  const accepted = await h.service.acceptResult(task.id, { by: 'user-test', note: '验收通过' })
  assert.equal(accepted.status, 'accepted')
  return { h, task, reviewed, accepted }
}

// ---------------------------------------------------------------- 实施 → 独立审查 → 联调 → 验收

test('每个子任务的实施结果由独立只读审查会话给出结论；全部通过后汇总联调证据才进入 reviewed', async (t) => {
  const verifier = createFakeVerifier()
  const { h, task } = await startAll(t, { verification: verifier })

  // 第一个子任务实施回合结束：派发独立只读审查，cwd 是该子任务 worktree。
  const first = task.subtasks[0]
  const afterFirstImpl = await reportImplementation(h, task.id, first.id)
  const firstReview = latestAttempt(afterFirstImpl, { kind: 'review', subtaskId: first.id, phase: 'implementation' })
  assert.ok(firstReview)
  const reviewCreate = h.gateway.calls.create.find((call) => call.cwd === first.worktree.path && call.sandboxMode === 'read-only')
  assert.ok(reviewCreate, '审查会话使用子任务 worktree 且为 read-only')
  const firstReviewPrompt = h.gateway.calls.prompt.find(
    (call) => call.sessionId === firstReview.sessionId,
  )
  assert.match(promptText(firstReviewPrompt), /子任务/)
  assert.match(promptText(firstReviewPrompt), /独立审查/)
  assert.doesNotMatch(promptText(firstReviewPrompt), new RegExp(TRANSCRIPT_MARKER))
  assert.equal(firstReview.sandboxMode, 'read-only')
  assert.equal(
    subtaskById(afterFirstImpl, first.id).executionStatus,
    'review_running',
    '第一个子任务在独立审查中',
  )

  // 审查通过第一个子任务：总任务仍在等待其他子任务，不提前联调。
  const afterFirstReview = await reportReview(h, task.id, first.id)
  assert.notEqual(afterFirstReview.status, 'reviewed')
  assert.equal(verifier.calls.length, 0)

  // 第二个子任务完成实施 + 审查：全部审查通过后触发联调验证。
  const second = afterFirstReview.subtasks.find((item) => item.id !== first.id)
  await reportImplementation(h, task.id, second.id)
  const reviewed = await reportReview(h, task.id, second.id)

  assert.equal(reviewed.status, 'reviewed')
  assert.equal(reviewed.crossWorkspaceExecution.status, 'reviewed')
  assert.equal(reviewed.crossWorkspaceExecution.jointVerification.status, 'passed')
  assert.equal(verifier.calls.length, 1, '联调验证只运行一次')
  const request = verifier.calls[0]
  assert.equal(request.taskId, task.id)
  assert.equal(request.subtasks.length, 2)
  for (const item of request.subtasks) {
    assert.ok(item.worktree.path)
    assert.ok(item.worktree.branch)
    assert.equal(item.review.verdict, 'passed')
    assert.ok(item.review.reviewId)
    assert.equal(item.review.round, 1)
  }
  // 独立审查结论入库并绑定子任务；完整转录不进入中枢。
  assert.equal(reviewed.reviews.length, 2)
  assert.ok(reviewed.reviews.every((review) => review.subtaskId && review.verdict === 'passed'))
  assert.ok(reviewed.subtasks.every((item) => item.executionStatus === 'reviewed'))
  assert.ok(reviewed.subtasks.every((item) => item.reviewVerdict === 'passed' && item.reviewRound === 1))
  assert.ok(reviewed.subtasks.every((item) => item.worktree && item.worktree.path))
})

test('缺联调证据（未配置验证端口）时不得进入验收：如实进入待处理', async (t) => {
  const { h, task } = await startAll(t)
  const afterAll = await completeAllSubtasks(h, task)

  assert.equal(afterAll.status, 'needs_attention')
  assert.equal(afterAll.crossWorkspaceExecution.status, 'needs_attention')
  assert.equal(afterAll.crossWorkspaceExecution.jointVerification.status, 'unavailable')
  assert.equal(afterAll.attention.code, 'joint-verification-unavailable')
  await assert.rejects(h.service.acceptResult(task.id), (error) => {
    assert.equal(error.code, 'task-not-reviewable')
    assert.equal(error.status, 409)
    assert.equal(error.details.reason, 'joint-verification-missing')
    return true
  })
  assert.equal((await h.service.getTask(task.id)).acceptance, null)
})

test('总任务验收只记录验收事实，绑定各子任务的实施尝试与审查轮次', async (t) => {
  const verifier = createFakeVerifier()
  const { h, task, accepted, reviewed } = await acceptFlow(t, { verification: verifier })

  assert.equal(accepted.acceptance.planVersion, task.plan.version)
  assert.equal(accepted.acceptance.approvalId, reviewed.approval.id)
  assert.equal(accepted.acceptance.jointVerification.status, 'passed')
  assert.equal(accepted.acceptance.subtaskEvidence.length, 2)
  const subtaskIds = reviewed.subtasks.map((item) => item.id).sort()
  assert.deepEqual(
    accepted.acceptance.subtaskEvidence.map((item) => item.subtaskId).sort(),
    subtaskIds,
  )
  for (const evidence of accepted.acceptance.subtaskEvidence) {
    assert.ok(evidence.executionAttemptId, '绑定实施尝试')
    assert.ok(evidence.reviewAttemptId, '绑定审查尝试')
    assert.ok(evidence.reviewId, '绑定审查结论')
    assert.equal(evidence.reviewRound, 1)
    assert.ok(evidence.worktree.branch)
  }
  // 重复验收幂等：不改写首次验收记录。
  const again = await h.service.acceptResult(task.id)
  assert.equal(again.status, 'accepted')
  assert.equal(again.acceptance.id, accepted.acceptance.id)
})

test('子任务审查阻断时在原会话自动返工一轮，复审通过后才可汇总联调', async (t) => {
  const verifier = createFakeVerifier()
  const { h, task } = await startAll(t, { verification: verifier })
  const first = task.subtasks[0]

  await reportImplementation(h, task.id, first.id)
  const blocked = await reportReview(h, task.id, first.id, {
    verdict: 'blocked',
    summary: '入口装配未按统一方案调整',
    blocking: [{ issue: '入口装配未按统一方案调整', evidence: ['src/index.js'] }],
  })
  assert.equal(blocked.crossWorkspaceExecution.status, 'implementing')
  const reworkPrompt = h.gateway.calls.prompt.find((call) =>
    /独立审查在原批准范围内发现阻断问题/.test(promptText(call)),
  )
  assert.ok(reworkPrompt, '自动返工交回原实施会话')
  assert.equal(
    reworkPrompt.sessionId,
    latestAttempt(blocked, { kind: 'implementation', subtaskId: first.id }).sessionId,
    '返工复用同一实施会话',
  )
  const reworkAttempt = latestAttempt(blocked, { kind: 'implementation', subtaskId: first.id })
  assert.equal(reworkAttempt.reworkRound, 1)

  // 返工完成后再次实施回合结束 → 第二轮复审通过。
  const afterRework = await reportImplementation(h, task.id, first.id)
  const secondReview = latestAttempt(afterRework, { kind: 'review', subtaskId: first.id, phase: 'implementation' })
  assert.equal(secondReview.reviewRound, 2)
  const passed = await reportReview(h, task.id, first.id)
  assert.equal(subtaskById(passed, first.id).reviewRound, 2)
  assert.equal(subtaskById(passed, first.id).executionStatus, 'reviewed')

  // 其余子任务完成后才触发联调。
  const second = passed.subtasks.find((item) => item.id !== first.id)
  await reportImplementation(h, task.id, second.id)
  const reviewed = await reportReview(h, task.id, second.id)
  assert.equal(reviewed.status, 'reviewed')
  assert.equal(verifier.calls.length, 1)
})

// ---------------------------------------------------------------- 部分失败

test('部分子任务实施失败时展示成功与失败范围，总任务不判完成、不擅自回滚其他子任务', async (t) => {
  const { h, task } = await planApproved(t)
  const failingSlot = `${task.id}-${task.subtasks[1].id}`
  const originalCreate = h.gateway.createSession.bind(h.gateway)
  h.gateway.createSession = async (request) => {
    if (request.sandboxMode === 'workspace-write' && String(request.cwd).replace(/\\/g, '/').endsWith(failingSlot)) {
      throw new Error('宿主实施会话不可用')
    }
    return originalCreate(request)
  }

  const started = await h.service.startImplementation(task.id, { baselinePolicy: 'head-only' })
  assert.equal(started.outcome, 'attention_required')
  const view = started.task
  assert.equal(view.status, 'needs_attention')
  assert.equal(view.attention.code, 'cross-workspace-partial-failure')
  assert.equal(view.completedAt, null)
  assert.equal(view.attention.details.succeeded.length, 1, '如实给出已成功范围')
  assert.equal(view.attention.details.failed.length, 1, '如实给出失败范围')
  assert.equal(
    view.attention.details.failed[0].code,
    'subtask-implementation-session-create-failed',
  )
  const failedSubtask = subtaskById(view, view.attention.details.failed[0].subtaskId)
  assert.equal(failedSubtask.executionStatus, 'failed')
  const okSubtask = subtaskById(view, view.attention.details.succeeded[0].subtaskId)
  assert.equal(okSubtask.executionStatus, 'implementing')
  assert.ok(okSubtask.worktree.path)
  // 不擅自回滚：两个子任务都创建了 worktree，没有清理/回滚操作。
  assert.equal(h.git.calls.filter((call) => call.op === 'ensureWorktree').length, 2)
  assert.ok(
    h.git.operations().every((op) => ['inspect', 'ensureWorktree', 'summarizeChanges'].includes(op)),
    `只有基线确认与 worktree 创建，没有回滚/清理：${h.git.operations().join(',')}`,
  )

  // 其余子任务继续完成实施与审查，但总任务不会因此判完成。
  const ok = subtaskById(view, okSubtask.id)
  const afterImpl = await reportImplementation(h, task.id, ok.id)
  assert.equal(afterImpl.status, 'needs_attention')
  const afterReview = await reportReview(h, task.id, ok.id)
  assert.equal(afterReview.status, 'needs_attention')
  assert.equal(afterReview.completedAt, null)
  assert.equal(afterReview.crossWorkspaceExecution.succeeded.length, 1)
  assert.equal(afterReview.crossWorkspaceExecution.failed.length, 1)
})

// ---------------------------------------------------------------- 独立集成批准与串行合并

test('集成是独立动作：验收前批准被拒绝；验收后按目标串行合并、每合并一个子任务后重新验证', async (t) => {
  const verifier = createFakeVerifier()
  const { h, task } = await startAll(t, { verification: verifier })

  // 未验收 → 拒绝集成批准。
  h.userActionResolver.register('xw-integration-action', { taskId: task.id, kind: 'integration-approval' })
  await assert.rejects(
    h.service.approveIntegration(task.id, { targetBranch: 'main', actionId: 'xw-integration-action' }),
    (error) => {
      assert.equal(error.code, 'task-not-accepted')
      assert.equal(error.status, 409)
      return true
    },
  )
  // 越界动作显式拒绝。
  const accepted = await (async () => {
    const reviewed = await completeAllSubtasks(h, task)
    assert.equal(reviewed.status, 'reviewed')
    return h.service.acceptResult(task.id)
  })()
  assert.equal(accepted.status, 'accepted')
  await assert.rejects(
    h.service.approveIntegration(task.id, {
      targetBranch: 'main',
      actionId: 'xw-integration-action',
      push: true,
    }),
    (error) => {
      assert.equal(error.code, 'integration-action-out-of-scope')
      assert.equal(error.status, 400)
      return true
    },
  )

  const integrated = await h.service.approveIntegration(task.id, {
    targetBranch: 'main',
    actionId: 'xw-integration-action',
    note: '集成批准',
  })
  assert.equal(integrated.outcome, 'integration_completed')
  assert.equal(integrated.task.status, 'completed')
  assert.ok(integrated.task.completedAt)
  assert.equal(integrated.task.integration.status, 'completed')
  assert.deepEqual(integrated.task.integrationApproval.limits, { push: false, deploy: false, deleteRemoteBranch: false })

  // 串行合并：两个子任务各自的分支合入同一目标分支，每次合并后都重新验证。
  const mergeCalls = h.git.calls.filter((call) => call.op === 'merge')
  assert.equal(mergeCalls.length, 2)
  const sourceBranches = mergeCalls.map((call) => call.sourceBranch)
  assert.equal(new Set(sourceBranches).size, 2)
  assert.ok(mergeCalls.every((call) => call.targetBranch === 'main'))
  const mergeVerifications = verifier.calls.filter((call) => call.subtaskId)
  assert.equal(mergeVerifications.length, 2, '每合并一个子任务后重新验证')
  assert.deepEqual(
    [...new Set(mergeVerifications.map((call) => call.subtaskId))].sort(),
    integrated.task.crossWorkspaceExecution.subtasks.map((item) => item.subtaskId).sort(),
  )
  assert.ok(
    integrated.task.integration.subtasks.every(
      (item) => item.status === 'completed' && item.merge.status === 'merged' && item.verification.passed,
    ),
  )
  // 集成完成契约为本地行为：不 push、不部署（fake git 无这些操作）。
  assert.ok(!h.git.operations().some((op) => ['push', 'deploy', 'deleteRemoteBranch'].includes(op)))
})

test('集成部分成功、部分失败时保留证据，不宣称完成、不自动回滚已成功部分', async (t) => {
  const verifier = createFakeVerifier()
  const git = createFakeGit()
  // 第一个子任务合并成功，第二个冲突。
  git.behavior.mergeResults = [
    { status: 'merged', commit: 'merge-commit-1', previousCommit: 'target-commit-1', summary: 'merge 1' },
    { status: 'conflict', conflicts: [{ path: 'src/index.js' }], message: '冲突 1 处' },
  ]
  const { h, task } = await startAll(t, { git, verification: verifier })
  const reviewed = await completeAllSubtasks(h, task)
  assert.equal(reviewed.status, 'reviewed')
  await h.service.acceptResult(task.id)
  h.userActionResolver.register('xw-integration-action', { taskId: task.id, kind: 'integration-approval' })

  const failed = await h.service.approveIntegration(task.id, {
    targetBranch: 'main',
    actionId: 'xw-integration-action',
  })
  assert.equal(failed.outcome, 'integration_failed')
  const view = failed.task
  assert.equal(view.status, 'integration_failed')
  assert.equal(view.completedAt, null, '不宣称完成')
  assert.equal(view.integration.status, 'failed')
  assert.ok(view.integration.evidence)
  assert.equal(view.integration.evidence.code, 'cross-workspace-integration-partial-failure')
  assert.equal(view.integration.evidence.succeeded.length, 1, '保留已成功部分证据')
  assert.equal(view.integration.evidence.failed.length, 1, '保留失败部分证据')
  assert.equal(view.attention.code, 'cross-workspace-integration-partial-failure')
  const statuses = view.integration.subtasks.map((item) => item.status).sort()
  assert.deepEqual(statuses, ['completed', 'conflict'])
  // 串行：两个子任务都尝试过合并；不自动回滚已成功合入的部分（无额外回滚操作）。
  assert.equal(h.git.calls.filter((call) => call.op === 'merge').length, 2)
  assert.ok(!h.git.operations().some((op) => ['reset', 'revert', 'rollback'].includes(op)))
  // 重复批准同一用户动作：返回失败证据，不重复合并。
  const replay = await h.service.approveIntegration(task.id, {
    targetBranch: 'main',
    actionId: 'xw-integration-action',
  })
  assert.equal(replay.outcome, 'integration_failed')
  assert.equal(h.git.calls.filter((call) => call.op === 'merge').length, 2)
})

// ---------------------------------------------------------------- 查询与恢复

test('总任务视图与恢复包列出各子任务阶段、worktree、审查结论与联调证据状态', async (t) => {
  const verifier = createFakeVerifier()
  const { h, task } = await startAll(t, { verification: verifier })
  const reviewed = await completeAllSubtasks(h, task)
  assert.equal(reviewed.status, 'reviewed')

  const view = await h.service.getTask(task.id)
  assert.ok(view.crossWorkspaceExecution)
  assert.equal(view.crossWorkspaceExecution.jointVerification.status, 'passed')
  assert.equal(view.crossWorkspaceExecution.subtasks.length, 2)
  for (const item of view.crossWorkspaceExecution.subtasks) {
    assert.equal(item.phase, 'reviewed')
    assert.ok(item.worktree.path)
    assert.ok(item.worktree.branch)
    assert.equal(item.review.status, 'reviewed')
    assert.equal(item.review.rounds[0].verdict, 'passed')
    assert.ok(item.review.rounds[0].reviewId)
  }
  const listed = (await h.service.listTasks())[0]
  assert.equal(listed.crossWorkspaceExecutionStatus, 'reviewed')
  assert.equal(listed.jointVerificationStatus, 'passed')
  assert.deepEqual(listed.subtaskExecutionStatusCounts, { reviewed: 2 })

  const pkg = await h.service.recoveryPackage()
  assert.equal(pkg.capabilities.crossWorkspaceExecution, true)
  const index = pkg.tasks.find((item) => item.taskId === task.id)
  assert.equal(index.status, 'reviewed')
  assert.equal(index.crossWorkspace.executionStatus, 'reviewed')
  assert.equal(index.crossWorkspace.jointVerificationStatus, 'passed')
  assert.equal(index.crossWorkspace.subtasks.length, 2)
  for (const item of index.crossWorkspace.subtasks) {
    assert.ok(item.worktreePath)
    assert.ok(item.worktreeBranch)
    assert.equal(item.reviewVerdict, 'passed')
    assert.equal(item.reviewRound, 1)
  }
  const decision = pkg.pendingDecisions.find((item) => item.taskId === task.id)
  assert.ok(decision.kinds.includes('acceptance'))
  assert.deepEqual(decision.actions, ['accept-result'])
})

// ---------------------------------------------------------------- 进入跨工作区实施

test('统一批准后显式开始修改：每个已批准子任务工作区各自创建 worktree、分支与受限实施会话', async (t) => {
  const { h, task } = await planApproved(t)
  const approvalId = task.approval.id
  const planVersion = task.plan.version

  const started = await h.service.startImplementation(task.id, {
    planVersion,
    baselinePolicy: 'head-only',
  })
  assert.equal(started.outcome, 'implementation_started')
  const view = started.task
  assert.equal(view.id, task.id, '任务身份不随执行会话更换')
  assert.equal(view.kind, 'cross-workspace')
  assert.equal(view.status, 'implementing')
  assert.equal(view.approval.id, approvalId, '统一批准引用保留')
  assert.equal(view.plan.version, planVersion)
  assert.deepEqual(view.unifiedPlan.evidenceRefs, task.unifiedPlan.evidenceRefs, '统一方案证据引用保留')

  // 每个子任务各自确认基线并创建/复用独立 worktree 与分支。
  const ensureCalls = h.git.calls.filter((call) => call.op === 'ensureWorktree')
  assert.equal(ensureCalls.length, 2)
  assert.equal(new Set(ensureCalls.map((call) => call.worktreePath)).size, 2, '每个子任务一个 worktree')
  assert.equal(new Set(ensureCalls.map((call) => call.branch)).size, 2, '每个子任务一个分支')
  for (const call of ensureCalls) assert.match(call.branch, /^central-agent\//)
  assert.deepEqual(
    [...ensureCalls.map((call) => call.repoPath)].sort(),
    [...view.subtasks.map((subtask) => subtask.workspace.path)].sort(),
  )

  // 受限实施会话：cwd 是对应 worktree，sandbox 必须是 workspace-write。
  const creates = h.gateway.calls.create.filter((call) => call.sandboxMode === 'workspace-write')
  assert.equal(creates.length, 2)
  assert.equal(new Set(creates.map((call) => call.cwd)).size, 2)
  for (const subtask of view.subtasks) {
    assert.equal(subtask.executionStatus, 'implementing')
    assert.ok(subtask.worktree.path)
    assert.ok(subtask.worktree.branch)
    assert.equal(subtask.worktree.baseCommit, 'base-commit-1')
    assert.ok(subtask.implementationSessionId.startsWith('host-'))
    assert.equal(subtask.sandboxMode, 'workspace-write')
  }
  // 实施提示只带批准范围与证据引用，不带完整转录。
  const prompts = h.gateway.calls.prompt.filter((call) => /受限实施会话/.test(promptText(call)))
  assert.equal(prompts.length, 2)
  for (const call of prompts) {
    assert.equal(call.mode, 'queue')
    assert.doesNotMatch(promptText(call), new RegExp(TRANSCRIPT_MARKER))
  }

  // 分析会话不被复用/重建：实施会话数恰好两个。
  assert.equal(h.gateway.calls.create.length, 4, '2 个分析会话 + 2 个实施会话')
  // 总任务汇总视图可查询各子任务阶段、worktree 与会话。
  assert.equal(view.crossWorkspaceExecution.status, 'implementing')
  assert.equal(view.crossWorkspaceExecution.subtasks.length, 2)
  assert.deepEqual(
    [...view.crossWorkspaceExecution.subtasks.map((item) => item.subtaskId)].sort(),
    [...view.subtasks.map((item) => item.id)].sort(),
  )
})

test('真实 git：每个子任务在各自仓库创建独立 worktree 与分支，期望的 worktree 真的登记在仓库里', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实仓库的跨工作区实施测试')
  const repoA = makeRepo(t)
  const repoB = makeRepo(t)
  const h = createHarness(t, { git: createGitWorktreePort() })
  const submitted = await h.service.submit({ workspaces: [repoA, repoB], description: '两个仓库协作' })
  assert.equal(submitted.outcome, 'dispatched')
  const planned = await reportAllSubtasks(h, submitted.task)
  assert.equal(planned.status, 'plan_ready')
  h.userActionResolver.register('xw-real-action', { taskId: planned.id })
  const approved = await h.service.approvePlan(planned.id, {
    planVersion: planned.plan.version,
    scopeSummary: '统一方案：两个仓库按依赖顺序修改',
    actionId: 'xw-real-action',
  })
  assert.equal(approved.outcome, 'approved')

  const started = await h.service.startImplementation(planned.id, { baselinePolicy: 'head-only' })
  assert.equal(started.outcome, 'implementation_started')
  const worktrees = started.task.subtasks.map((subtask) => ({ subtask, worktree: subtask.worktree }))
  assert.equal(new Set(worktrees.map((item) => item.worktree.path)).size, 2)
  assert.equal(new Set(worktrees.map((item) => item.worktree.branch)).size, 2)
  for (const { subtask, worktree } of worktrees) {
    assert.match(worktree.branch, /^central-agent\//)
    const branchHead = git(['rev-parse', '--verify', `refs/heads/${worktree.branch}`], worktree.repoPath)
    assert.match(branchHead, /^[0-9a-f]{40}/m)
    const registered = git(['worktree', 'list', '--porcelain'], worktree.repoPath)
    assert.ok(registered.includes(worktree.path.replace(/\\/g, '/')) || registered.includes(worktree.path))
    assert.equal(git(['status', '--porcelain'], worktree.path), '', 'worktree 由基线干净创建')
    // 原仓库没有被写入：只在 worktree 里改代码。
    assert.equal(git(['status', '--porcelain'], worktree.repoPath), '')
    assert.ok(subtask.implementationSessionId)
  }
})

test('范围约束：新增工作区、追加未批准子任务与扩大范围一律 403，未批准或方案不完整 409', async (t) => {
  const { h, task, workspaces } = await planApproved(t)
  const outside = createTempDir(t)

  // 新增工作区 → 403（即使批准记录存在）。
  await assert.rejects(
    h.service.startImplementation(task.id, { baselinePolicy: 'head-only', workspaces: [outside] }),
    (error) => {
      assert.equal(error.code, 'approval-workspace-out-of-scope')
      assert.equal(error.status, 403)
      return true
    },
  )
  // 追加未批准的子任务 → 403。
  await assert.rejects(
    h.service.startImplementation(task.id, {
      baselinePolicy: 'head-only',
      subtaskIds: [task.subtasks[0].id, 'subtask-outside'],
    }),
    (error) => {
      assert.equal(error.code, 'approval-subtask-out-of-scope')
      assert.equal(error.status, 403)
      return true
    },
  )
  // 范围摘要与批准不一致 → 403。
  await assert.rejects(
    h.service.startImplementation(task.id, {
      baselinePolicy: 'head-only',
      scopeSummary: '扩大后的范围',
    }),
    (error) => {
      assert.equal(error.code, 'approval-scope-expanded')
      assert.equal(error.status, 403)
      return true
    },
  )
  // 拒绝时不触碰 git、不创建会话，批准仍然可用。
  assert.equal(h.git.operations().length, 0)
  assert.equal((await h.service.getTask(task.id)).status, 'approved')

  // 未批准 → 409（用尚未批准的新任务验证）。
  const fresh = await submitCrossWorkspace(t)
  await assert.rejects(
    fresh.h.service.startImplementation(fresh.task.id, { baselinePolicy: 'head-only' }),
    (error) => {
      assert.equal(error.code, 'approval-required')
      assert.equal(error.status, 409)
      return true
    },
  )
  // 方案不完整 → 409：让一个子任务分析失败，方案不可批准也因此不可开始实施。
  const other = createTempDir(t)
  const partialHarness = createHarness(t)
  const originalCreate = partialHarness.gateway.createSession.bind(partialHarness.gateway)
  partialHarness.gateway.createSession = async (request) => {
    if (request.sandboxMode === 'read-only' && request.cwd === other) throw new Error('宿主会话不可用')
    return originalCreate(request)
  }
  const partial = await partialHarness.service.submit({
    workspaces: [partialHarness.workspace, other],
    description: '两个工作区协作',
  })
  const running = partial.task.subtasks.find((item) => item.workspace.path === partialHarness.workspace)
  const incomplete = await partialHarness.service.onSessionTurnEnd(running.sessionId, {
    requestId: running.requestId,
    reason: { kind: 'completed' },
    finalText: subtaskReportText(),
  })
  assert.equal(incomplete.task.status, 'plan_incomplete')
  await assert.rejects(
    partialHarness.service.startImplementation(partial.task.id, { baselinePolicy: 'head-only' }),
    (error) => {
      assert.equal(error.code, 'approval-required')
      assert.equal(error.status, 409)
      return true
    },
  )
})

test('脏基线按工作区分别确认：未选择处理方式时不创建 worktree，取消则不进入实施', async (t) => {
  const git = createFakeGit({ dirty: true, changes: [{ status: 'M', path: 'src/index.js' }] })
  const { h, task } = await planApproved(t, { git })

  const pending = await h.service.startImplementation(task.id, { planVersion: task.plan.version })
  assert.equal(pending.outcome, 'baseline_confirmation_required')
  assert.equal(pending.task.status, 'approved')
  assert.equal(pending.task.crossWorkspaceExecution.status, 'baseline_pending')
  assert.equal(pending.task.crossWorkspaceExecution.baselines.length, 2)
  assert.ok(pending.task.crossWorkspaceExecution.baselines.every((item) => item.dirty === true))
  assert.equal(h.git.calls.filter((call) => call.op === 'ensureWorktree').length, 0, '未确认基线不创建 worktree')
  assert.equal(h.gateway.calls.create.length, 2, '只有两个分析会话')

  const cancelled = await h.service.startImplementation(task.id, { baselinePolicy: 'cancel' })
  assert.equal(cancelled.outcome, 'implementation_cancelled')
  assert.equal(cancelled.task.status, 'approved')
  assert.equal(h.git.calls.filter((call) => call.op === 'ensureWorktree').length, 0)

  const started = await h.service.startImplementation(task.id, { baselinePolicy: 'head-only' })
  assert.equal(started.outcome, 'implementation_started')
  assert.equal(started.task.status, 'implementing')
  assert.ok(
    started.task.crossWorkspaceExecution.baselines.every((item) => item.policy === 'head-only' && item.pending === false),
  )
})
