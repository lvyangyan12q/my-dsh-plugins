/**
 * 接缝：用户验收与串行集成（票 15）。
 *
 * 公开边界是 `CentralAgentService`：`acceptResult` 只记录用户验收并进入 `accepted`；
 * 必须**单独**的集成批准（绑定目标分支/提交范围与可信用户动作）才会合并；合并只调用注入的
 * merge 端口、随后用注入的验证端口重新验证，通过后才 `completed`；冲突/验证失败进入
 * `integration_failed` 并保留证据。断言只用任务视图、持久状态、注入端口的可观察事实。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerRoutes } from '../src/routes.js'
import { deriveResultAcceptanceBinding } from '../src/result-acceptance-binding.js'
import { createFakeGit, createFakeVerifier } from './fake-git.mjs'
import { createFakeFetchRegistry } from './fake-routes.mjs'
import {
  analysisReportText,
  createHarness,
  driveToAccepted,
  driveToCodeReviewed,
  reopenService,
  reviewVerdictText,
} from './helpers.mjs'

const TARGET = 'main'
const SCOPE = '只调整 src/index.js 的入口装配'

function deferred() {
  let resolve
  const promise = new Promise((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function waitFor(predicate, { timeoutMs = 2000 } = {}) {
  const startedAt = Date.now()
  while (true) {
    if (await predicate()) return
    if (Date.now() - startedAt > timeoutMs) throw new Error('等待条件超时')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

function registerIntegrationAction(h, taskId, actionId = 'integ-action-1') {
  h.userActionResolver.register(actionId, { taskId, kind: 'integration-approval' })
  return actionId
}

function mergeCalls(h, taskId = null) {
  return h.git.calls.filter((call) => call.op === 'merge' && (taskId === null || call.taskId === taskId))
}

function forbiddenPortSpies(git) {
  const calls = { push: 0, deploy: 0, deleteRemoteBranch: 0, rollback: 0, revert: 0 }
  for (const name of Object.keys(calls)) {
    git[name] = async () => {
      calls[name] += 1
    }
  }
  return calls
}

function acceptanceHarness(t, options = {}) {
  return createHarness(t, { verification: createFakeVerifier(), ...options })
}

test('验收与集成批准分离：验收只记录 acceptance 并进入 accepted，不触发合并', async (t) => {
  const h = acceptanceHarness(t)
  const flow = await driveToCodeReviewed(h, { scopeSummary: SCOPE })
  const reviewed = flow.task
  assert.equal(reviewed.status, 'reviewed')

  const accepted = await h.accept(reviewed.id, { note: '结果可用' })

  assert.equal(accepted.status, 'accepted')
  assert.notEqual(accepted.status, 'completed')
  assert.equal(accepted.acceptance.taskId, reviewed.id)
  assert.equal(accepted.acceptance.executionAttemptId, flow.implAttempt.id)
  assert.equal(accepted.acceptance.reviewAttemptId, flow.reviewAttempt.id)
  assert.equal(accepted.acceptance.reviewId, reviewed.review.id)
  assert.equal(accepted.acceptance.reviewRound, 1)
  assert.equal(accepted.acceptance.planVersion, 'plan-1')
  // 验收人来自可信用户动作的 actor；来源动作被记录，调用方自报 by 不再参与授权。
  // task-66 起代码任务走独立的结果验收能力：actor=local-client，源码仍是 user-action。
  assert.equal(accepted.acceptance.by, 'local-client')
  assert.equal(accepted.acceptance.source.kind, 'user-action')
  assert.ok(typeof accepted.acceptance.source.actionId === 'string' && accepted.acceptance.source.actionId.length > 0)
  assert.equal(accepted.acceptance.source.actor, 'local-client')
  const persistedAcceptance = (await h.store.read()).tasks[reviewed.id].acceptance
  assert.ok(persistedAcceptance.resultBinding, '代码任务验收必须冻结结果 binding')
  assert.equal(persistedAcceptance.resultDigest, persistedAcceptance.resultBinding.resultDigest)
  assert.equal(accepted.decision.kind, 'accepted')
  assert.equal(mergeCalls(h).length, 0, '验收本身不得合并')
  assert.equal(h.verification.calls.length, 0, '验收本身不得验证')

  // 验收不构成集成许可：仍未 completed，也没有集成批准记录。
  assert.equal(accepted.integration, null)
  assert.equal(accepted.integrationApproval, null)
})

test('验收来源必须是可信用户动作：裸 actionId 与未注入结果能力一律明确拒绝，且不写验收事实', async (t) => {
  const h = acceptanceHarness(t)
  const { task } = await driveToCodeReviewed(h, { scopeSummary: SCOPE })
  assert.equal(task.status, 'reviewed')

  // 1) 裸 actionId（无结果 binding/中枢绑定）被新契约明确拒绝，而不是改成成功。
  await assert.rejects(
    h.service.acceptResult(task.id, { actionId: 'forged-acceptance-action' }),
    (error) => {
      assert.equal(error.code, 'acceptance/binding-required')
      assert.equal(error.status, 409)
      return true
    },
  )
  // 2) 即使没有用户动作注册表，裸 actionId 同样被结果 binding 契约拒绝。
  const bare = reopenService(h, { userActionResolver: null })
  await assert.rejects(
    bare.acceptResult(task.id, { actionId: 'forged-acceptance-action' }),
    (error) => {
      assert.equal(error.code, 'acceptance/binding-required')
      assert.equal(error.status, 409)
      return true
    },
  )
  await assert.rejects(bare.acceptResult(task.id), (error) => {
    assert.equal(error.code, 'acceptance/binding-required')
    return true
  })

  // 3) 未注入结果确认能力：即使携带可核对 binding/hubBinding，也 fail closed。
  const derived = deriveResultAcceptanceBinding(await h.store.read(), task.id)
  assert.equal(derived.ok, true)
  const hubBinding = await h.ensureHubBinding(task.id)
  const noCapability = reopenService(h, { userActionResolver: null, resultAcceptanceResolver: null })
  await assert.rejects(
    noCapability.acceptResult(task.id, {
      actionId: 'forged-acceptance-action',
      expectedBinding: derived.binding,
      expectedHubBinding: hubBinding,
    }),
    (error) => error.code === 'acceptance-capability-unavailable',
  )

  // 失败路径没有写验收事实：任务仍 reviewed，没有 acceptance/decision/history 副作用。
  const after = await h.service.getTask(task.id)
  assert.equal(after.status, 'reviewed')
  assert.equal(after.acceptance, null)
  assert.equal(after.decision, null)
  assert.equal(mergeCalls(h).length, 0)
})

test('只有 accepted 任务可以申请集成批准：reviewed 直接申请被拒且不合并', async (t) => {
  const h = acceptanceHarness(t)
  const { task } = await driveToCodeReviewed(h, { scopeSummary: SCOPE })
  const actionId = registerIntegrationAction(h, task.id)

  await assert.rejects(
    h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId }),
    (error) => {
      assert.equal(error.code, 'task-not-accepted')
      assert.equal(error.status, 409)
      return true
    },
  )
  assert.equal(mergeCalls(h).length, 0, '未验收不得合并')
  assert.equal(h.verification.calls.length, 0)
})

test('集成批准必须来自可信用户动作，模型/调用参数不能自证批准', async (t) => {
  const h = acceptanceHarness(t)
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  const callsBefore = mergeCalls(h).length

  await assert.rejects(
    h.service.approveIntegration(task.id, { targetBranch: TARGET }),
    (error) => {
      assert.equal(error.code, 'approval-source-untrusted')
      assert.equal(error.status, 403)
      return true
    },
  )
  await assert.rejects(
    h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId: 'not-registered' }),
    (error) => {
      assert.equal(error.code, 'approval-source-untrusted')
      return true
    },
  )
  assert.equal(mergeCalls(h).length, callsBefore, '无可信批准不得合并')
  assert.equal((await h.service.getTask(task.id)).status, 'accepted', '拒绝后任务状态不变')
})

test('单独批准集成后：合入目标、合并后重新验证通过才 completed', async (t) => {
  const verifier = createFakeVerifier()
  const h = createHarness(t, { verification: verifier })
  const flow = await driveToAccepted(h, { scopeSummary: SCOPE })
  const taskId = flow.task.id
  const actionId = registerIntegrationAction(h, taskId)

  const result = await h.service.approveIntegration(taskId, {
    targetBranch: TARGET,
    targetCommit: 'target-commit-1',
    actionId,
  })

  assert.equal(result.outcome, 'integration_completed')
  assert.equal(result.task.status, 'completed')
  assert.ok(result.task.completedAt)
  assert.equal(result.task.integration.status, 'completed')
  assert.equal(result.task.integration.target.branch, TARGET)
  assert.equal(result.task.integration.target.commit, 'target-commit-1')
  assert.equal(result.task.integration.source.branch, `central-agent/${taskId}`)
  assert.equal(result.task.integration.source.worktreePath, flow.task.worktree.path)
  assert.ok(result.task.acceptance, '验收记录保持')
  assert.equal(result.task.integrationApproval.target.branch, TARGET)
  assert.equal(result.task.integrationApproval.grantedBy.kind, 'user-action')
  assert.equal(result.task.integrationApproval.grantedBy.actionId, actionId)
  assert.equal(result.task.integrationApproval.limits.push, false)
  assert.equal(result.task.integrationApproval.limits.deploy, false)
  assert.equal(result.task.integrationApproval.limits.deleteRemoteBranch, false)

  // 合并端口收到目标/来源绑定；只调用 merge，不调用任何远程/部署类操作。
  const merges = mergeCalls(h)
  assert.equal(merges.length, 1)
  const merge = merges[0]
  assert.equal(merge.repoPath, h.workspace)
  assert.equal(merge.targetBranch, TARGET)
  assert.equal(merge.targetCommit, 'target-commit-1')
  assert.equal(merge.sourceBranch, `central-agent/${taskId}`)
  assert.equal(merge.worktreePath, flow.task.worktree.path)

  // 合并之后用验证端口重新验证；验证请求携带合入事实。
  assert.equal(verifier.calls.length, 1)
  assert.equal(verifier.calls[0].taskId, taskId)
  assert.equal(verifier.calls[0].merge.status, 'merged')
  assert.equal(verifier.calls[0].merge.commit, 'merge-commit-1')
  assert.equal(verifier.calls[0].target.branch, TARGET)
  assert.equal(result.task.integration.runs.length, 1)
  assert.deepEqual(result.task.integration.runs[0].merge, {
    status: 'merged',
    commit: 'merge-commit-1',
    previousCommit: 'target-commit-1',
    summary: 'merge central-agent/task into main',
    conflicts: [],
  })
  assert.equal(result.task.integration.runs[0].verification.passed, true)
  assert.equal(h.git.operations().filter((op) => op === 'merge').length, 1)

  // 完成属于交付类关键事件。
  const notifications = await h.service.listNotifications({ taskId })
  assert.ok(
    notifications.some((item) => item.type === 'delivery' && item.kind === 'integration-completed'),
    '集成验证通过并完成应记录 delivery 通知',
  )
})

test('重复验收只生效一次：不重复记录、不重复通知、不产生副作用', async (t) => {
  const h = acceptanceHarness(t)
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  const first = await h.service.getTask(task.id)
  const duplicate = await h.accept(task.id, { note: '再次验收' })

  assert.equal(duplicate.status, 'accepted')
  assert.deepEqual(duplicate.acceptance, first.acceptance, '重复验收不得改写验收记录')
  assert.equal(mergeCalls(h).length, 0)
  assert.equal(duplicate.decision.by, 'local-client', '首次验收事实不被覆盖')
})

test('纯分析任务验收即 completed，不产生集成状态（既有行为保持）', async (t) => {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  const analysisAttempt = submitted.task.attempts[0]
  await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, {
    requestId: analysisAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  const mid = await h.service.getTask(submitted.task.id)
  const reviewAttempt = mid.attempts.find((attempt) => attempt.kind === 'review')
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })

  const accepted = await h.accept(submitted.task.id)
  assert.equal(accepted.status, 'completed')
  assert.equal(accepted.decision.kind, 'accepted')
  assert.ok(accepted.acceptance)
  assert.equal(accepted.integration, null)
  assert.equal(mergeCalls(h).length, 0)
})

test('合并冲突：integration_failed 保留证据、不验证、不宣称完成、不回滚其他已合入任务', async (t) => {
  const git = createFakeGit()
  const verifier = createFakeVerifier()
  const h = createHarness(t, { git, verification: verifier })
  const forbidden = forbiddenPortSpies(git)

  // 任务 A 先合入并完成。
  const a = await driveToAccepted(h, { scopeSummary: SCOPE })
  registerIntegrationAction(h, a.task.id, 'integ-action-a')
  const aResult = await h.service.approveIntegration(a.task.id, { targetBranch: TARGET, actionId: 'integ-action-a' })
  assert.equal(aResult.task.status, 'completed')
  const verifierCallsAfterA = verifier.calls.length

  // 任务 B 合入同一目标时冲突。
  const b = await driveToAccepted(h, { scopeSummary: SCOPE })
  registerIntegrationAction(h, b.task.id, 'integ-action-b')
  git.behavior.mergeResults = [
    { status: 'conflict', conflicts: [{ path: 'src/index.js', message: 'both modified' }] },
  ]
  const bResult = await h.service.approveIntegration(b.task.id, { targetBranch: TARGET, actionId: 'integ-action-b' })

  assert.equal(bResult.outcome, 'integration_failed')
  assert.equal(bResult.task.status, 'integration_failed')
  assert.equal(bResult.task.completedAt, null, '冲突不得宣称完成')
  assert.equal(bResult.task.attention.code, 'integration-conflict')
  assert.equal(bResult.task.integration.status, 'failed')
  assert.equal(bResult.task.integration.merge.status, 'conflict')
  assert.deepEqual(bResult.task.integration.evidence.merge.conflicts, [
    { path: 'src/index.js', message: 'both modified' },
  ])
  assert.equal(verifier.calls.length, verifierCallsAfterA, '冲突不得进入合并后验证')
  assert.equal(mergeCalls(h, b.task.id).length, 1)

  // 已合入的 A 不受影响（不自动回滚），也未调用任何远程/回滚端口。
  assert.equal((await h.service.getTask(a.task.id)).status, 'completed')
  assert.deepEqual(forbidden, { push: 0, deploy: 0, deleteRemoteBranch: 0, rollback: 0, revert: 0 })

  const notifications = await h.service.listNotifications({ taskId: b.task.id })
  assert.ok(
    notifications.some((item) => item.type === 'failure' && item.kind === 'integration-conflict'),
    '集成冲突属于需要用户决定的失败事件，应记录 failure 通知',
  )
  const history = (await h.service.getTask(b.task.id)).history.map((entry) => entry.kind)
  assert.ok(history.includes('integration-failed'))
})

test('合并后重新验证不通过：integration_failed 保留验证证据，不完成', async (t) => {
  const verifier = createFakeVerifier({
    result: {
      passed: false,
      code: 'regression-tests-failed',
      message: '两个回归测试失败',
      evidence: [{ kind: 'test-run', command: 'node --test', result: 'failed', failed: 2 }],
    },
  })
  const h = createHarness(t, { verification: verifier })
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  const actionId = registerIntegrationAction(h, task.id)

  const result = await h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId })

  assert.equal(result.outcome, 'integration_failed')
  assert.equal(result.task.status, 'integration_failed')
  assert.equal(result.task.integration.status, 'failed')
  assert.equal(result.task.attention.code, 'integration-verification-failed')
  assert.equal(result.task.integration.merge.status, 'merged', '合并事实如实保留')
  assert.equal(result.task.integration.merge.commit, 'merge-commit-1')
  assert.equal(result.task.integration.verification.passed, false)
  assert.equal(result.task.integration.verification.code, 'regression-tests-failed')
  assert.equal(result.task.integration.evidence.verification.evidence[0].failed, 2)
  assert.equal(result.task.integration.evidence.stage, 'verification')
  assert.equal(result.task.completedAt, null)
  const notifications = await h.service.listNotifications({ taskId: task.id })
  assert.ok(notifications.some((item) => item.type === 'failure' && item.kind === 'integration-verification-failed'))
})

test('验证端口缺失时 fail closed：不合并、不记录集成批准', async (t) => {
  const h = createHarness(t) // 未注入集成验证端口
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  const actionId = registerIntegrationAction(h, task.id)

  await assert.rejects(
    h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId }),
    (error) => {
      assert.equal(error.code, 'integration-ports-missing')
      assert.equal(error.status, 500)
      return true
    },
  )
  assert.equal(mergeCalls(h).length, 0, '无法验证时不得先合并')
  const after = await h.service.getTask(task.id)
  assert.equal(after.status, 'accepted')
  assert.equal(after.integration, null)
  assert.equal(after.integrationApproval, null)

  // 有验证端口但缺合并端口同样 fail closed，不记录批准。
  delete h.git.merge
  await assert.rejects(
    h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId }),
    (error) => {
      assert.equal(error.code, 'integration-ports-missing')
      assert.equal(error.details.mergePort, 'missing')
      return true
    },
  )
  assert.equal((await h.service.getTask(task.id)).status, 'accepted')
})

test('同一集成目标的并发批准串行执行：合并-验证成对，不并发合并', async (t) => {
  const git = createFakeGit()
  const verifier = createFakeVerifier()
  const h = createHarness(t, { git, verification: verifier })
  const gate = deferred()
  const events = []
  let activeMerges = 0
  let maxActiveMerges = 0

  git.behavior.merge = async (request) => {
    activeMerges += 1
    maxActiveMerges = Math.max(maxActiveMerges, activeMerges)
    events.push(`merge:${request.taskId}`)
    if (events.length === 1) await gate.promise
    activeMerges -= 1
    return { status: 'merged', commit: `merge-${request.taskId}` }
  }
  verifier.behavior.verify = async (request) => {
    events.push(`verify:${request.taskId}`)
    return { passed: true }
  }

  const a = await driveToAccepted(h, { scopeSummary: SCOPE })
  const b = await driveToAccepted(h, { scopeSummary: SCOPE })
  registerIntegrationAction(h, a.task.id, 'integ-action-a')
  registerIntegrationAction(h, b.task.id, 'integ-action-b')

  const first = h.service.approveIntegration(a.task.id, { targetBranch: TARGET, actionId: 'integ-action-a' })
  const second = h.service.approveIntegration(b.task.id, { targetBranch: TARGET, actionId: 'integ-action-b' })
  try {
    await waitFor(() => events.length >= 1)
  } finally {
    // 即使排队断言失败也要放行第一个合并，避免悬挂的异步活动跨测试泄漏。
    gate.resolve()
  }
  const atGate = events.slice(0, 1)
  const results = await Promise.all([first, second])

  assert.equal(atGate.length, 1, '第二个合并必须排队等待，不能并发')
  assert.equal(maxActiveMerges, 1, '同一集成目标绝不并发合并')
  assert.deepEqual(results.map((item) => item.outcome), ['integration_completed', 'integration_completed'])
  assert.equal(events.length, 4)
  // 每个合并后紧跟同一任务的验证，不出现 merge,merge 或交叉验证。
  for (let index = 0; index < events.length; index += 2) {
    const [mergeOp, mergeTask] = events[index].split(':')
    const [verifyOp, verifyTask] = events[index + 1].split(':')
    assert.equal(mergeOp, 'merge')
    assert.equal(verifyOp, 'verify')
    assert.equal(mergeTask, verifyTask)
  }
})

test('幂等：重复集成批准不重复合并，已合入任务返回明确状态', async (t) => {
  const h = acceptanceHarness(t)
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  const actionId = registerIntegrationAction(h, task.id)

  const first = await h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId })
  assert.equal(first.outcome, 'integration_completed')
  const replay = await h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId })
  assert.equal(replay.outcome, 'already_integrated')
  registerIntegrationAction(h, task.id, 'integ-action-2')
  const differentAction = await h.service.approveIntegration(task.id, {
    targetBranch: TARGET,
    actionId: 'integ-action-2',
  })
  assert.equal(differentAction.outcome, 'already_integrated')
  assert.equal(mergeCalls(h).length, 1, '只合并一次')
  assert.equal(h.verification.calls.length, 1, '只验证一次')

  const state = await h.store.read()
  const integrationApprovals = Object.values(state.approvals).filter(
    (approval) => approval.kind === 'integration-approval' && approval.taskId === task.id,
  )
  assert.equal(integrationApprovals.length, 1, '重复批准不得产生第二条集成批准')
})

test('集成失败后：新的用户批准可重试，旧失败证据保留', async (t) => {
  const git = createFakeGit()
  const h = createHarness(t, { git, verification: createFakeVerifier() })
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  registerIntegrationAction(h, task.id, 'retry-action-1')
  git.behavior.mergeResults = [{ status: 'conflict', conflicts: [{ path: 'src/index.js' }] }]

  const failed = await h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId: 'retry-action-1' })
  assert.equal(failed.outcome, 'integration_failed')

  registerIntegrationAction(h, task.id, 'retry-action-2')
  const retried = await h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId: 'retry-action-2' })

  assert.equal(retried.outcome, 'integration_completed')
  assert.equal(retried.task.status, 'completed')
  assert.equal(retried.task.integration.runs.length, 2)
  assert.equal(retried.task.integration.runs[0].merge.status, 'conflict', '第一次失败证据保留')
  assert.equal(retried.task.integration.runs[0].status, 'failed')
  assert.equal(retried.task.integration.runs[1].merge.status, 'merged')
  assert.equal(retried.task.integration.runs[1].status, 'completed')
  assert.equal(retried.task.integration.evidence, null, '成功后清空顶层失败证据，历史证据仍在 runs')
  assert.equal(retried.task.attention, null, '成功后清空待决注意力')
  assert.equal(mergeCalls(h).length, 2)
})

test('授权边界：拒绝 push/部署/删除远程分支，集成过程不调用这些端口', async (t) => {
  const git = createFakeGit()
  const h = createHarness(t, { git, verification: createFakeVerifier() })
  const forbidden = forbiddenPortSpies(git)
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  const actionId = registerIntegrationAction(h, task.id)

  for (const flag of ['push', 'deploy', 'deleteRemoteBranch', 'force', 'remote']) {
    await assert.rejects(
      h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId, [flag]: true }),
      (error) => {
        assert.equal(error.code, 'integration-action-out-of-scope')
        assert.equal(error.status, 400)
        return true
      },
    )
  }
  assert.equal(mergeCalls(h).length, 0, '越界请求不得触发合并')

  const completed = await h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId })
  assert.equal(completed.outcome, 'integration_completed')
  assert.deepEqual(forbidden, { push: 0, deploy: 0, deleteRemoteBranch: 0, rollback: 0, revert: 0 })
  assert.deepEqual(Object.keys(completed.task.integrationApproval.limits).sort(), [
    'deleteRemoteBranch',
    'deploy',
    'push',
  ])
})

test('集成批准目标校验：缺目标分支、目标等于来源分支时拒绝', async (t) => {
  const h = acceptanceHarness(t)
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  const actionId = registerIntegrationAction(h, task.id)

  await assert.rejects(
    h.service.approveIntegration(task.id, { actionId }),
    (error) => {
      assert.equal(error.code, 'integration-target-required')
      return true
    },
  )
  await assert.rejects(
    h.service.approveIntegration(task.id, { targetBranch: `central-agent/${task.id}`, actionId }),
    (error) => {
      assert.equal(error.code, 'integration-target-invalid')
      return true
    },
  )
  assert.equal(mergeCalls(h).length, 0)
})

test('排队期间方案版本变化：集成批准按过期处理，不合并', async (t) => {
  const git = createFakeGit()
  const verifier = createFakeVerifier()
  const h = createHarness(t, { git, verification: verifier })
  const gate = deferred()
  let blockedOnce = false
  git.behavior.merge = async (request) => {
    if (!blockedOnce) {
      blockedOnce = true
      await gate.promise
    }
    return { status: 'merged', commit: `merge-${request.taskId}` }
  }

  const blocker = await driveToAccepted(h, { scopeSummary: SCOPE })
  const queued = await driveToAccepted(h, { scopeSummary: SCOPE })
  registerIntegrationAction(h, blocker.task.id, 'block-action')
  registerIntegrationAction(h, queued.task.id, 'queued-action')

  const blockerRun = h.service.approveIntegration(blocker.task.id, { targetBranch: TARGET, actionId: 'block-action' })
  const queuedRun = h.service.approveIntegration(queued.task.id, { targetBranch: TARGET, actionId: 'queued-action' })
  try {
    await waitFor(async () => {
      const snapshot = await h.store.read()
      return (
        git.calls.some((call) => call.op === 'merge' && call.taskId === blocker.task.id) &&
        Boolean(snapshot.tasks[queued.task.id]?.activeIntegrationApprovalId)
      )
    })
    // 排队期间任务方案版本推进 → 集成批准失效。
    await h.store.mutate((draft) => {
      draft.tasks[queued.task.id].plan.version = 'plan-2'
    })
  } finally {
    gate.resolve()
  }
  const [blockerResult, queuedResult] = await Promise.all([blockerRun, queuedRun])

  assert.equal(blockerResult.outcome, 'integration_completed')
  assert.equal(queuedResult.outcome, 'integration_failed')
  assert.equal(queuedResult.task.attention.code, 'integration-approval-expired')
  assert.equal(mergeCalls(h, queued.task.id).length, 0, '过期批准不得合并')
  assert.equal(mergeCalls(h, queued.task.id).length + mergeCalls(h, blocker.task.id).length, 1)
})

test('集成批准经 HTTP 路由暴露：未验收 409，验收后可完成', async (t) => {
  const h = acceptanceHarness(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(dispose)

  const { task } = await driveToCodeReviewed(h, { scopeSummary: SCOPE })
  const actionId = registerIntegrationAction(h, task.id)
  const early = await registry.invoke('POST', '/api/central-agent/integrate', { taskId: task.id, targetBranch: TARGET, actionId })
  assert.equal(early.status, 409)
  assert.equal((await early.json()).code, 'task-not-accepted')

  await h.accept(task.id)
  const missingTarget = await registry.invoke('POST', '/api/central-agent/integrate', { taskId: task.id, actionId })
  assert.equal(missingTarget.status, 400)
  assert.equal((await missingTarget.json()).code, 'integration-target-required')

  const response = await registry.invoke('POST', '/api/central-agent/integrate', {
    taskId: task.id,
    targetBranch: TARGET,
    actionId,
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.outcome, 'integration_completed')
  assert.equal(body.task.status, 'completed')
  assert.equal(body.task.integrationApproval.target.branch, TARGET)
})

test('恢复包识别验收/集成状态：accepted 待集成批准，integration_failed 待用户决定', async (t) => {
  const git = createFakeGit()
  const h = createHarness(t, { git, verification: createFakeVerifier() })
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  const acceptedRecovery = await h.service.recoveryPackage()
  const acceptedEntry = acceptedRecovery.pendingDecisions.find((item) => item.taskId === task.id)
  assert.ok(acceptedEntry, 'accepted 任务应出现在待决策项')
  assert.equal(acceptedEntry.kind, 'integration-approval')
  assert.ok(acceptedEntry.actions.includes('approve-integration'))
  const acceptedIndex = acceptedRecovery.tasks.find((item) => item.taskId === task.id)
  assert.equal(acceptedIndex.status, 'accepted')
  assert.equal(acceptedIndex.phase, 'decision')

  registerIntegrationAction(h, task.id)
  git.behavior.mergeResult = { status: 'conflict', conflicts: [{ path: 'src/index.js' }] }
  const failed = await h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId: 'integ-action-1' })
  assert.equal(failed.outcome, 'integration_failed')
  const failedRecovery = await h.service.recoveryPackage()
  const failedEntry = failedRecovery.pendingDecisions.find((item) => item.taskId === task.id)
  assert.ok(failedEntry)
  assert.equal(failedEntry.kind, 'integration-attention')
  const failedIndex = failedRecovery.tasks.find((item) => item.taskId === task.id)
  assert.equal(failedIndex.status, 'integration_failed')
  assert.equal(failedIndex.phase, 'attention')
  assert.equal(failedIndex.attentionCode, 'integration-conflict')
})

test('集成进行中：同一动作重放返回进行中，不同动作的重复批准被明确拒绝', async (t) => {
  const git = createFakeGit()
  const h = createHarness(t, { git, verification: createFakeVerifier() })
  const gate = deferred()
  git.behavior.merge = async () => {
    await gate.promise
    return { status: 'merged', commit: 'merge-in-flight' }
  }
  const { task } = await driveToAccepted(h, { scopeSummary: SCOPE })
  registerIntegrationAction(h, task.id, 'flight-action-1')
  registerIntegrationAction(h, task.id, 'flight-action-2')

  const running = h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId: 'flight-action-1' })
  try {
    await waitFor(() => git.calls.some((call) => call.op === 'merge'))
    const replay = await h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId: 'flight-action-1' })
    assert.equal(replay.outcome, 'integration_in_progress')
    await assert.rejects(
      h.service.approveIntegration(task.id, { targetBranch: TARGET, actionId: 'flight-action-2' }),
      (error) => {
        assert.equal(error.code, 'integration-in-progress')
        assert.equal(error.status, 409)
        return true
      },
    )
  } finally {
    gate.resolve()
  }
  const completed = await running
  assert.equal(completed.outcome, 'integration_completed')
  assert.equal(mergeCalls(h).length, 1, '进行中的重复批准不得排队第二次合并')
})
