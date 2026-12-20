/**
 * task-72：同任务只读修订协调层（首阶段）。
 *
 * 只使用 fake gateway/store/clock；不打开真实卡、不重启、不操作真实任务。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { analysisReportText, createHarness, promptText, reviewVerdictText } from './helpers.mjs'
import { CentralAgentService } from '../src/index.js'
import {
  createAnalysisRevisionCapability,
  deriveAnalysisRevisionSource,
} from '../src/analysis-revision.js'
import { createExecutionReconciler } from '../src/execution-reconciliation.js'

const HUB_BINDING = Object.freeze({ sessionId: 'hub-session-rev', boundAt: '2026-11-23T00:00:00.000Z' })

function revisionService(h, resolver = null) {
  return new CentralAgentService({
    store: h.store,
    gateway: h.gateway,
    clock: h.clock,
    ids: h.ids,
    git: h.git,
    worktreeRoot: h.worktreeRoot,
    userActionResolver: h.userActionResolver,
    resultAcceptanceResolver: h.resultAcceptanceCapability?.resolver ?? null,
    analysisRevisionResolver: resolver,
  })
}

async function grantStart(capability, binding, callback) {
  return capability.runGranted(binding, callback, {
    hubSessionId: HUB_BINDING.sessionId,
    hubBinding: HUB_BINDING,
  })
}

async function blockedAnalysisTask(t) {
  const h = createHarness(t)
  const submitted = await h.service.submit({ workspace: h.workspace, description: '只读分析入口并给出方案' })
  assert.equal(submitted.outcome, 'dispatched')
  const taskId = submitted.task.id
  const analysisAttempt = submitted.task.attempts[0]
  await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, {
    requestId: analysisAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  const afterReport = await h.service.getTask(taskId)
  const reviewAttempt = afterReport.attempts.find((attempt) => attempt.kind === 'review')
  assert.ok(reviewAttempt)
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({
      verdict: 'blocked',
      summary: '入口装配仍有阻断',
      blocking: [{ issue: '入口装配未完成', evidence: ['src/index.js'] }],
    }),
  })
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[taskId] = { ...HUB_BINDING }
  })
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].status, 'review_blocked')
  const capability = createAnalysisRevisionCapability()
  const service = revisionService(h, capability.resolver)
  return { h, taskId, source: deriveAnalysisRevisionSource(state, taskId), service, capability }
}

test('来源证明：旧 review 的父 attempt 必须等于报告 attempt，且报告/审查唯一', async (t) => {
  const { h, taskId, source } = await blockedAnalysisTask(t)
  assert.equal(source.ok, true)
  assert.equal(source.binding.kind, 'analysis-revision')
  assert.equal(source.binding.sourceTaskStatus, 'review_blocked')
  assert.equal(source.binding.sourceReportId, source.report.id)
  assert.equal(source.binding.sourceReviewId, source.review.id)
  assert.equal(source.binding.sourceReviewParentAttemptId, source.report.attemptId)
  assert.equal(source.binding.sourceReviewAttemptId, source.review.attemptId)
  assert.notEqual(source.binding.sourceReviewAttemptId, source.binding.sourceReviewParentAttemptId)

  // 父 attempt 不一致：拒绝，不按 reviewIds 末项猜测。
  await h.store.mutate((draft) => {
    draft.reviews[source.review.id].parentAttemptId = 'attempt-other'
  })
  const changed = deriveAnalysisRevisionSource(await h.store.read(), taskId)
  assert.equal(changed.ok, false)
  assert.equal(changed.code, 'analysis-revision/review-parent-mismatch')

  // 缺失父 attempt：同样拒绝，不按列表末项猜测。
  const missingParent = structuredClone(await h.store.read())
  delete missingParent.reviews[source.review.id].parentAttemptId
  const missing = deriveAnalysisRevisionSource(missingParent, taskId)
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'analysis-revision/review-invalid')
})

test('来源负例：currentAttempt 不是正式阻断审查 attempt 或已有集成事实时拒绝', async (t) => {
  const { h, taskId, source } = await blockedAnalysisTask(t)
  const state = await h.store.read()

  const wrongCurrent = structuredClone(state)
  wrongCurrent.tasks[taskId].currentAttemptId = 'attempt-other'
  const currentResult = deriveAnalysisRevisionSource(wrongCurrent, taskId)
  assert.equal(currentResult.ok, false)
  assert.equal(currentResult.code, 'analysis-revision/current-attempt-mismatch')

  const integration = structuredClone(state)
  integration.tasks[taskId].integration = { status: 'completed' }
  const integrationResult = deriveAnalysisRevisionSource(integration, taskId)
  assert.equal(integrationResult.ok, false)
  assert.equal(integrationResult.code, 'analysis-revision/integration-present')
  assert.equal(source.ok, true)
})

test('只读派生值本身不能启动；无 resolver fail closed', async (t) => {
  const { h, taskId, service } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  assert.equal(prepared.ok, true)
  const before = await h.store.read()
  const attemptCount = Object.keys(before.attempts ?? {}).length

  const noResolver = revisionService(h, null)
  const unavailable = await noResolver.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
  })
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.code, 'analysis-revision/capability-unavailable')

  const plain = await service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
  })
  assert.equal(plain.ok, false)
  assert.match(plain.code, /authorization-action-id-missing/)

  const forged = await service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId: 'forged-action',
  })
  assert.equal(forged.ok, false)
  assert.match(forged.code, /authorization-not-trusted/)

  const after = await h.store.read()
  assert.equal(Object.keys(after.attempts ?? {}).length, attemptCount, '无授权不得创建 attempt')
  assert.equal(after.tasks[taskId].analysisRevision ?? null, null)
})

test('prepare 只读；start 原子冻结来源并一次派发', async (t) => {
  const { h, taskId, source, service, capability } = await blockedAnalysisTask(t)
  const createBefore = h.gateway.calls.create.length
  const promptBefore = h.gateway.calls.prompt.length
  const prepared = await service.prepareAnalysisRevision(taskId)
  assert.equal(prepared.ok, true)
  assert.deepEqual(prepared.binding, source.binding)
  assert.equal(h.gateway.calls.create.length, createBefore, 'prepare 不创建会话')
  assert.equal(h.gateway.calls.prompt.length, promptBefore, 'prepare 不投递')

  const started = await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  assert.equal(started.ok, true)
  assert.equal(started.outcome, 'revision_dispatched')
  assert.equal(started.task.status, 'analysis_running')
  assert.equal(h.gateway.calls.create.length, createBefore + 1)
  assert.equal(h.gateway.calls.prompt.length, promptBefore + 1)

  const state = await h.store.read()
  const revision = state.tasks[taskId].analysisRevision
  assert.ok(revision)
  assert.equal(revision.sourceReportId, source.binding.sourceReportId)
  assert.equal(revision.status, 'running')
  const attempt = state.attempts[revision.attemptId]
  assert.equal(attempt.kind, 'analysis')
  assert.equal(attempt.revisionOfReportId, source.binding.sourceReportId)
  assert.notEqual(attempt.requestId, `${taskId}:analysis:1`, '修订不得复用首次分析固定键')
  assert.equal(attempt.requestId, `${taskId}:analysis-revision:${revision.revisionId}`)
  const prompt = promptText(h.gateway.calls.prompt.at(-1))
  assert.match(prompt, /只读修订/)
  assert.match(prompt, new RegExp(source.binding.sourceReportId))
  assert.match(prompt, new RegExp(source.binding.sourceReviewId))
  assert.match(prompt, /入口装配未完成/, '修订提示必须带原阻断事项，而不是只给 ID')
  assert.match(prompt, /有界、明确不可信的引用数据/)
  assert.doesNotMatch(prompt, /需要用户回答的问题/, '修订提示不应引导普通 question 输出')
  assert.doesNotMatch(prompt, /"kind": "question"/, '修订提示不应带 question JSON 模板')
})

test('同一来源报告只允许一次修订派发', async (t) => {
  const { h, taskId, source, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  const first = await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  assert.equal(first.ok, true)
  const prompts = h.gateway.calls.prompt.length
  const creates = h.gateway.calls.create.length
  const second = await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  assert.equal(second.ok, false)
  assert.match(second.code, /already-dispatched|state-not-eligible/)
  assert.equal(h.gateway.calls.prompt.length, prompts, '不得重复投递')
  assert.equal(h.gateway.calls.create.length, creates, '不得重复创建会话')
  const state = await h.store.read()
  assert.equal(Object.values(state.attempts).filter((item) => item.revisionId === state.tasks[taskId].analysisRevision.revisionId).length, 1)
  assert.equal(source.binding.sourceReportId, state.tasks[taskId].analysisRevision.sourceReportId)
})

test('修订报告落盘：新 plan 版本、旧报告/审查不变、复审显式绑定 reportId', async (t) => {
  const { h, taskId, source, service, capability } = await blockedAnalysisTask(t)
  const oldReport = structuredClone((await h.store.read()).reports[source.binding.sourceReportId])
  const oldReview = structuredClone((await h.store.read()).reviews[source.binding.sourceReviewId])
  const prepared = await service.prepareAnalysisRevision(taskId)
  const started = await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  assert.equal(started.ok, true)
  const attempt = (await h.store.read()).attempts[(await h.store.read()).tasks[taskId].analysisRevision.attemptId]
  const result = await service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText({ summary: '修订后的方案摘要' }),
  })
  assert.equal(result.outcome, 'review_dispatched')
  const state = await h.store.read()
  const task = state.tasks[taskId]
  assert.equal(task.plan.version, 'plan-2')
  assert.equal(task.reportIds.length, 2)
  assert.equal(task.reviewIds.length, 1, '旧审查仍保留，新审查尚未结束')
  assert.deepEqual(state.reports[source.binding.sourceReportId], oldReport, '旧报告不可变')
  assert.deepEqual(state.reviews[source.binding.sourceReviewId], oldReview, '旧审查不可变')
  const newReportId = task.plan.reportId
  const reviewAttempt = Object.values(state.attempts).find((item) => item.kind === 'review' && item.reportId === newReportId)
  assert.ok(reviewAttempt)
  assert.equal(reviewAttempt.revisionId, task.analysisRevision.revisionId)
  assert.equal(reviewAttempt.requestId, `${taskId}:review:${newReportId}`)
  assert.notEqual(reviewAttempt.requestId, `${taskId}:review:1`)
  const reviewPrompt = promptText(h.gateway.calls.prompt.at(-1))
  assert.match(reviewPrompt, new RegExp(newReportId))
  assert.match(reviewPrompt, /修订/)
})

test('旧修订报告回包不能改新状态', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  const stateBefore = await h.store.read()
  const revision = stateBefore.tasks[taskId].analysisRevision
  const attempt = stateBefore.attempts[revision.attemptId]
  await h.store.mutate((draft) => {
    draft.tasks[taskId].currentAttemptId = 'attempt-newer-current'
  })
  const beforeReports = draftReportCount(stateBefore)
  const result = await service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText({ summary: '迟到的旧修订报告' }),
  })
  assert.equal(result.outcome, 'ignored')
  const after = await h.store.read()
  assert.equal(draftReportCount(after), beforeReports, '旧回包不得写新报告')
  assert.equal(after.tasks[taskId].plan.version, stateBefore.tasks[taskId].plan.version)
})

test('旧审查回包在 currentAttempt 不匹配时只进历史，不写新状态', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  let state = await h.store.read()
  const revision = state.tasks[taskId].analysisRevision
  const analysisAttempt = state.attempts[revision.attemptId]
  await service.onSessionTurnEnd(analysisAttempt.sessionId, {
    requestId: analysisAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText({ summary: '修订报告' }),
  })
  state = await h.store.read()
  const newReportId = state.tasks[taskId].plan.reportId
  const reviewAttempt = Object.values(state.attempts).find((item) => item.kind === 'review' && item.reportId === newReportId)
  assert.ok(reviewAttempt)
  const reviewCountBefore = state.tasks[taskId].reviewIds.length
  await h.store.mutate((draft) => {
    draft.tasks[taskId].currentAttemptId = 'attempt-newer-current'
  })
  const result = await service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({ verdict: 'passed', summary: '迟到的旧审查' }),
  })
  assert.equal(result.outcome, 'ignored')
  const after = await h.store.read()
  assert.equal(after.tasks[taskId].reviewIds.length, reviewCountBefore, '旧审查不得写 reviewIds')
  assert.equal(after.tasks[taskId].status, 'review_running', '旧审查不得改任务阶段')
  assert.ok(hasRevisionStaleHistory(after))
})

test('旧修订失败回包只进历史，不把已被取代的任务写成 needs_attention', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  const originalPrompt = h.gateway.prompt.bind(h.gateway)
  h.gateway.prompt = async (request) => {
    await h.store.mutate((draft) => {
      draft.tasks[taskId].currentAttemptId = 'attempt-newer-current'
    })
    return { accepted: false }
  }
  try {
    const failed = await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
      expectedBinding: prepared.binding,
      expectedHubBinding: HUB_BINDING,
      actionId,
    }))
    assert.equal(failed.ok, false)
    assert.equal(failed.outcome, 'ignored')
    const state = await h.store.read()
    assert.notEqual(state.tasks[taskId].status, 'needs_attention')
    assert.equal(state.tasks[taskId].attention ?? null, null)
    assert.ok(hasRevisionStaleHistory(state))
  } finally {
    h.gateway.prompt = originalPrompt
  }
})

test('createSession 等待期间更换 hubBinding：prompt 前拒绝，不投递、不写 needs_attention', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  const promptBefore = h.gateway.calls.prompt.length
  const originalCreate = h.gateway.createSession.bind(h.gateway)
  h.gateway.createSession = async (request) => {
    await h.store.mutate((draft) => {
      draft.hubBindings[taskId] = { ...HUB_BINDING, boundAt: '2026-11-23T00:00:09.000Z' }
    })
    return originalCreate(request)
  }
  try {
    const result = await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
      expectedBinding: prepared.binding,
      expectedHubBinding: HUB_BINDING,
      actionId,
    }))
    assert.equal(result.ok, false)
    assert.equal(result.code, 'hub/binding-changed')
    assert.equal(h.gateway.calls.prompt.length, promptBefore, 'prompt 前发现归属变化，不得投递')
    const state = await h.store.read()
    assert.equal(state.tasks[taskId].analysisRevision.status, 'dispatch_failed')
    assert.notEqual(state.tasks[taskId].status, 'needs_attention')
  } finally {
    h.gateway.createSession = originalCreate
  }
})

test('修订复审 prompt 期间切换当前尝试：拒绝且只记历史，不覆盖新状态', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  let state = await h.store.read()
  const revision = state.tasks[taskId].analysisRevision
  const analysisAttempt = state.attempts[revision.attemptId]
  const originalPrompt = h.gateway.prompt.bind(h.gateway)
  h.gateway.prompt = async (request) => {
    // 只在修订报告完成后的 review prompt 上制造“当前尝试已被切换”。
    if (request.requestId?.includes(':review:')) {
      await h.store.mutate((draft) => {
        draft.tasks[taskId].currentAttemptId = 'attempt-newer-current'
      })
      return { accepted: false }
    }
    return originalPrompt(request)
  }
  try {
    const result = await service.onSessionTurnEnd(analysisAttempt.sessionId, {
      requestId: analysisAttempt.requestId,
      reason: { kind: 'completed' },
      finalText: analysisReportText({ summary: '修订报告' }),
    })
    assert.equal(result.outcome, 'ignored')
    const after = await h.store.read()
    assert.notEqual(after.tasks[taskId].status, 'needs_attention')
    assert.ok(hasRevisionStaleHistory(after))
  } finally {
    h.gateway.prompt = originalPrompt
  }
})

test('迟到修订结构化 question：不写问题、不动旧 attempt、不改任务状态', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  let state = await h.store.read()
  const revision = state.tasks[taskId].analysisRevision
  const attempt = state.attempts[revision.attemptId]
  const statusBefore = attempt.status
  await h.store.mutate((draft) => {
    draft.tasks[taskId].currentAttemptId = 'attempt-newer-current'
  })
  const questionText = ['需要补充。', '```json', JSON.stringify({ kind: 'question', question: '请补充范围' }), '```'].join('\n')
  const result = await service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: questionText,
  })
  assert.equal(result.outcome, 'ignored')
  const after = await h.store.read()
  assert.equal(after.attempts[attempt.id].status, statusBefore, '旧 attempt 不得被 claim 改成 processing')
  assert.equal(Object.keys(after.questions ?? {}).length, 0, '修订回包不得写问题')
  assert.equal(after.tasks[taskId].status, 'analysis_running')
  assert.ok(Object.values(after.history).some((item) => item.kind === 'stale-analysis-revision-turn'))
})

test('同一 attempt 已进入更晚阶段后，迟到失败/异常不得回退任务', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  let state = await h.store.read()
  const revision = state.tasks[taskId].analysisRevision
  const analysisAttempt = state.attempts[revision.attemptId]
  await service.onSessionTurnEnd(analysisAttempt.sessionId, {
    requestId: analysisAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText({ summary: '修订报告' }),
  })
  state = await h.store.read()
  const reviewAttempt = Object.values(state.attempts).find((item) => item.kind === 'review' && item.reportId === state.tasks[taskId].plan.reportId)
  assert.ok(reviewAttempt)
  await service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({ verdict: 'passed', summary: '修订审查通过' }),
  })
  state = await h.store.read()
  assert.equal(state.tasks[taskId].status, 'reviewed')
  const reviewCount = state.tasks[taskId].reviewIds.length

  const failed = await service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'error' },
    finalText: reviewVerdictText({ verdict: 'blocked' }),
  })
  assert.equal(failed.outcome, 'ignored')
  const after = await h.store.read()
  assert.equal(after.tasks[taskId].status, 'reviewed')
  assert.equal(after.tasks[taskId].reviewIds.length, reviewCount)
  assert.equal(after.tasks[taskId].attention ?? null, null)
})

test('迟到无效修订报告/审查回包只进历史，不改当前任务状态', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  let state = await h.store.read()
  const revision = state.tasks[taskId].analysisRevision
  const analysisAttempt = state.attempts[revision.attemptId]
  await h.store.mutate((draft) => {
    draft.tasks[taskId].currentAttemptId = 'attempt-newer-current'
  })
  const invalidReport = await service.onSessionTurnEnd(analysisAttempt.sessionId, {
    requestId: analysisAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: '没有结构化报告',
  })
  assert.equal(invalidReport.outcome, 'ignored')
  let after = await h.store.read()
  assert.notEqual(after.tasks[taskId].status, 'needs_attention')
  assert.equal(after.tasks[taskId].plan.version, 'plan-1')
  assert.ok(hasRevisionStaleHistory(after))

  const revision2 = await blockedAnalysisTask(t)
  const prepared2 = await revision2.service.prepareAnalysisRevision(revision2.taskId)
  await grantStart(revision2.capability, prepared2.binding, (actionId) => revision2.service.startAnalysisRevision(revision2.taskId, {
    expectedBinding: prepared2.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  state = await revision2.h.store.read()
  const revisionFact = state.tasks[revision2.taskId].analysisRevision
  const analysisAttempt2 = state.attempts[revisionFact.attemptId]
  await revision2.service.onSessionTurnEnd(analysisAttempt2.sessionId, {
    requestId: analysisAttempt2.requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText({ summary: '修订报告' }),
  })
  state = await revision2.h.store.read()
  const reviewAttempt = Object.values(state.attempts).find((item) => item.kind === 'review' && item.reportId === state.tasks[revision2.taskId].plan.reportId)
  assert.ok(reviewAttempt)
  await revision2.h.store.mutate((draft) => {
    draft.tasks[revision2.taskId].currentAttemptId = 'attempt-newer-current'
  })
  const reviewCount = state.tasks[revision2.taskId].reviewIds.length
  const invalidReview = await revision2.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: '不是审查 JSON',
  })
  assert.equal(invalidReview.outcome, 'ignored')
  after = await revision2.h.store.read()
  assert.notEqual(after.tasks[revision2.taskId].status, 'needs_attention')
  assert.equal(after.tasks[revision2.taskId].reviewIds.length, reviewCount)
  assert.ok(hasRevisionStaleHistory(after))
})

test('持久失败：派发失败写入事实、不自动重试、同来源再次请求拒绝', async (t) => {
  const { h, taskId, service, capability } = await blockedAnalysisTask(t)
  const prepared = await service.prepareAnalysisRevision(taskId)
  h.gateway.behavior.promptAccepted = false
  const failed = await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  assert.equal(failed.ok, false)
  assert.equal(failed.outcome, 'attention_required')
  const state = await h.store.read()
  const revision = state.tasks[taskId].analysisRevision
  assert.ok(revision)
  assert.equal(revision.status, 'dispatch_failed')
  assert.ok(state.attempts[revision.attemptId].error)
  const prompts = h.gateway.calls.prompt.length
  const again = await grantStart(capability, prepared.binding, (actionId) => service.startAnalysisRevision(taskId, {
    expectedBinding: prepared.binding,
    expectedHubBinding: HUB_BINDING,
    actionId,
  }))
  assert.equal(again.ok, false)
  assert.equal(h.gateway.calls.prompt.length, prompts, '失败后不得自动重试')
})

function draftReportCount(state) {
  return Object.keys(state.reports ?? {}).length
}

function hasRevisionStaleHistory(state) {
  return Object.values(state.history ?? {}).some((item) => (
    item.kind === 'stale-analysis-revision-turn' || item.kind === 'stale-analysis-revision-failure'
  ))
}

test('重启对账不对修订 attempt 自动 resumeTurn，保持待核实', async () => {
  const taskId = 'task-rev'
  const attemptId = 'attempt-rev'
  const state = {
    tasks: {
      [taskId]: {
        id: taskId,
        title: '修订任务',
        status: 'analysis_running',
        currentAttemptId: attemptId,
        attemptIds: [attemptId],
        analysisRevision: { revisionId: 'rev-1', sourceReportId: 'report-old', attemptId, status: 'running' },
      },
    },
    attempts: {
      [attemptId]: {
        id: attemptId,
        taskId,
        kind: 'analysis',
        status: 'running',
        revisionId: 'rev-1',
        revisionOfReportId: 'report-old',
        requestId: 'task-rev:analysis-revision:rev-1',
        sessionId: 'session-rev',
        stopEpoch: 0,
        startedAt: '2026-11-23T00:00:00.000Z',
      },
    },
    reports: {},
    reviews: {},
    history: {},
    messages: {},
  }
  let resumeCalls = 0
  const store = {
    read: async () => structuredClone(state),
    mutate: async (fn) => {
      const draft = structuredClone(state)
      const result = fn(draft)
      Object.assign(state, draft)
      return result
    },
  }
  const reconciler = createExecutionReconciler({
    store,
    gateway: {},
    clock: { now: () => '2026-11-23T00:00:10.000Z' },
    resumeTurn: async () => {
      resumeCalls += 1
      return { outcome: 'review_dispatched' }
    },
  })
  const result = await reconciler.reconcile({ source: 'startup' })
  assert.equal(resumeCalls, 0, '修订 attempt 不得自动 resumeTurn')
  const entry = (result.inspections ?? result.entries ?? []).find((item) => item.attemptId === attemptId)
  assert.ok(entry)
  assert.equal(entry.code, 'analysis-revision-turn-resume-disabled')
  assert.equal(entry.disposition, 'needs_attention')
})
