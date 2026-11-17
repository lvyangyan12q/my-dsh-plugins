/**
 * 接缝：独立复盘与用户确认（票 22）。
 *
 * 公开边界仍是 `CentralAgentService`：
 * - 任务审查通过（实施审查）/ 纯分析任务验收后，只**登记**复盘待派发，不阻塞结果回传；
 * - 后台运行器 `runRetrospectives()` 单并发派发独立只读复盘会话；
 * - `onSessionTurnEnd` 收敛复盘草稿（可确认结果 / 原因假设 / 可复用候选）；
 * - `confirmRetrospective` 只追加任务记录中的确认状态（谁、何时、内容哈希），不写任何文件。
 *
 * 断言只用任务视图、持久状态与注入端口（fake 网关/时钟/知识源）的可观察事实。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { registerRoutes } from '../src/routes.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'
import {
  createHarness,
  driveToImplemented,
  driveToReviewed,
  implementationReportText,
  promptText,
  reviewVerdictText,
} from './helpers.mjs'

const TRANSCRIPT_MARKER = '完整转录-MARKER-不得进入复盘'

const POLICY_TEXT = '# 知识政策\n\n复盘只记录可确认事实，不把推测写成知识候选。\n'

/** 目录树快照（相对路径排序），用于断言“不写 Vault/工作区/报告目录”。 */
async function snapshotTree(dir) {
  try {
    return (await readdir(dir, { recursive: true })).map((item) => String(item)).sort()
  } catch {
    return []
  }
}

/** fake 知识源：只实现复盘用到的 `readPolicy`，并记录调用（可注入缺失/抛错）。 */
function createFakeKnowledgeSource({ policyText = POLICY_TEXT, fail = null } = {}) {
  const calls = []
  return {
    calls,
    async readPolicy() {
      calls.push({ method: 'readPolicy' })
      if (fail === 'throws') throw new Error('政策读取失败')
      if (fail === 'missing') {
        return { ok: false, code: 'missingPolicy', path: null, message: '未找到知识政策（fake）' }
      }
      return {
        ok: true,
        kind: 'policy',
        path: 'C:/fake-vault/knowledge-policy.md',
        content: policyText,
        readAt: '2026-01-01T00:00:00.000Z',
      }
    },
  }
}

/** 复盘会话应输出的结构化草稿（可覆盖字段用于降级/失败路径）。 */
function retrospectiveDraftText(overrides = {}) {
  const draft = {
    kind: 'retrospective',
    confirmedResults: [{ text: '独立审查确认实施差异与执行自报一致', ref: null }],
    causalHypotheses: [{ text: '入口装配耦合可能推高后续改动成本', basis: '差异集中在 src/index.js' }],
    reusableCandidates: [{ text: '入口装配前先补配置校验', scope: 'global', ref: null }],
    gaps: [],
    ...overrides,
  }
  return ['复盘完成。', '```json', JSON.stringify(draft), '```', '以上是复盘草稿。'].join('\n')
}

async function implementingFlow(t, options = {}) {
  const h = createHarness(t, options)
  const flow = await driveToImplemented(h, { scopeSummary: '只调整 src/index.js 的入口装配' })
  return { h, ...flow }
}

function implementationReviewAttempt(task) {
  return task.attempts.filter((attempt) => attempt.kind === 'review' && attempt.phase === 'implementation').at(-1) ?? null
}

/** 实施回合结束 → 审查通过，返回审查结果与任务视图。 */
async function driveToImplementationReviewed(t, options = {}) {
  const flow = await implementingFlow(t, options)
  await flow.h.service.onSessionTurnEnd(flow.implSession, {
    requestId: flow.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: `${implementationReportText()}\n${TRANSCRIPT_MARKER}`,
  })
  const pending = await flow.h.service.getTask(flow.task.id)
  const reviewAttempt = implementationReviewAttempt(pending)
  assert.ok(reviewAttempt, '任务应有正在运行的实施审查尝试')
  const reviewed = await flow.h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({ verdict: 'passed', summary: '实际差异与报告一致，证据可用。' }),
  })
  return { ...flow, reviewed }
}

/** 纯分析任务：审查通过 + 用户验收完成。 */
async function driveToAnalysisAccepted(t, options = {}) {
  const h = createHarness(t, options)
  const reviewed = await driveToReviewed(h)
  const accepted = await h.service.acceptResult(reviewed.id, { by: 'user', note: '验收通过' })
  return { h, task: accepted }
}

test('实施审查通过：只登记复盘待派发，不阻塞结果回传；后台运行器才创建独立只读会话', async (t) => {
  const { h, task, implSession, reviewed } = await driveToImplementationReviewed(t)

  // 审查结果已经回传：任务进入 reviewed，复盘只是登记为待派发。
  assert.equal(reviewed.outcome, 'review_recorded')
  assert.equal(reviewed.task.status, 'reviewed')
  assert.equal(reviewed.task.retrospective.status, 'queued')
  assert.equal(reviewed.task.retrospective.trigger, 'implementation-review')
  assert.equal(reviewed.task.retrospective.sections, null, '草稿尚未生成')

  const createsAfterReview = h.gateway.calls.create.length
  assert.equal(createsAfterReview, 4, '审查通过时不得同步创建复盘会话')

  const ran = await h.service.runRetrospectives()
  assert.equal(ran.outcome, 'dispatched')
  assert.equal(h.gateway.calls.create.length, createsAfterReview + 1)

  const create = h.gateway.calls.create.at(-1)
  assert.equal(create.sandboxMode, 'read-only')
  assert.equal(create.cwd, task.workspace.path)
  assert.notEqual(create.sessionId, implSession)

  const view = await h.service.getTask(task.id)
  assert.equal(view.status, 'reviewed', '复盘运行不改变任务业务结果')
  assert.equal(view.currentAttemptId, reviewed.task.currentAttemptId, '复盘不抢任务当前尝试')
  assert.equal(view.retrospective.status, 'running')
  const attempt = view.attempts.find((item) => item.kind === 'retrospective')
  assert.ok(attempt, '复盘尝试挂在原任务上')
  assert.equal(attempt.sandboxMode, 'read-only')
  assert.equal(attempt.status, 'running')

  const prompt = h.gateway.calls.prompt.at(-1)
  assert.equal(prompt.sessionId, attempt.sessionId)
  const text = promptText(prompt)
  assert.match(text, /复盘/)
  assert.match(text, /不得修改/)
  assert.match(text, /实际差异与报告一致/)
  assert.doesNotMatch(text, new RegExp(TRANSCRIPT_MARKER), '复盘只接收报告事件与审查结论，不接收完整转录')
})

test('纯分析任务：审查通过不生成复盘，用户验收后才登记；未验收时运行器无事可做', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  assert.equal(reviewed.status, 'reviewed')
  assert.equal(reviewed.retrospective, null, '纯分析任务验收前不生成复盘')
  assert.equal((await h.service.runRetrospectives()).outcome, 'idle')

  const accepted = await h.service.acceptResult(reviewed.id, { by: 'user', note: '验收通过' })
  assert.equal(accepted.status, 'completed')
  assert.equal(accepted.retrospective.status, 'queued')
  assert.equal(accepted.retrospective.trigger, 'accepted')

  const ran = await h.service.runRetrospectives()
  assert.equal(ran.outcome, 'dispatched')
  const create = h.gateway.calls.create.at(-1)
  assert.equal(create.cwd, h.workspace)
  assert.equal(create.sandboxMode, 'read-only')
})

test('复盘回合结束：记录三段式草稿与内容哈希，发出就绪通知，业务结果不变', async (t) => {
  const knowledge = createFakeKnowledgeSource()
  const { h, task } = await driveToAnalysisAccepted(t, { knowledge: { source: knowledge } })
  await h.service.runRetrospectives()
  const running = await h.service.getTask(task.id)
  const attempt = running.attempts.find((item) => item.kind === 'retrospective')
  assert.ok(attempt)

  const result = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: `${retrospectiveDraftText()}\n${TRANSCRIPT_MARKER}`,
  })

  assert.equal(result.outcome, 'retrospective_ready')
  assert.equal(result.task.status, 'completed', '复盘不改变任务业务结果')
  const retro = result.task.retrospective
  assert.equal(retro.status, 'draft_ready')
  assert.equal(retro.trigger, 'accepted')
  assert.equal(retro.knowledge.status, 'grounded')
  assert.equal(retro.note, null)
  assert.deepEqual(
    retro.sections.confirmedResults.map((item) => item.text),
    ['独立审查确认实施差异与执行自报一致'],
  )
  assert.equal(retro.sections.causalHypotheses.length, 1)
  assert.equal(retro.sections.reusableCandidates.length, 1)
  assert.match(retro.contentHash, /^[0-9a-f]{64}$/)
  assert.equal(retro.attemptId, attempt.id)
  assert.equal(retro.sessionId, attempt.sessionId)

  const notifications = await h.service.listNotifications({ taskId: task.id, type: 'delivery' })
  const ready = notifications.find((item) => item.kind === 'retrospective-ready')
  assert.ok(ready, '复盘就绪应产生关键事件通知')

  const fetched = await h.service.getRetrospective(task.id)
  assert.equal(fetched.contentHash, retro.contentHash)

  const stored = await readFile(h.store.file, 'utf8')
  assert.ok(!stored.includes(TRANSCRIPT_MARKER), '完整转录不得落盘')
})

test('幂等：同一任务同一报告事件最多一次默认复盘；重复/迟到回合结束只入历史', async (t) => {
  const { h, task, reviewed } = await driveToImplementationReviewed(t)

  // 重复的审查通过回报：只入历史，不产生第二份复盘登记。
  const reviewAttempt = implementationReviewAttempt(reviewed.task)
  const duplicateReview = await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({ verdict: 'passed', summary: '重复回报' }),
  })
  assert.equal(duplicateReview.outcome, 'ignored')
  const afterDuplicate = await h.store.read()
  assert.equal(Object.keys(afterDuplicate.retrospectives).length, 1, '同一报告事件最多一份复盘')
  assert.equal(afterDuplicate.tasks[task.id].retrospectiveId, reviewed.task.retrospectiveId)

  await h.service.runRetrospectives()
  const running = await h.service.getTask(task.id)
  const attempt = running.attempts.find((item) => item.kind === 'retrospective')
  const first = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: retrospectiveDraftText(),
  })
  assert.equal(first.outcome, 'retrospective_ready')
  const hash = first.task.retrospective.contentHash
  const creates = h.gateway.calls.create.length

  // 重复/迟到的复盘结果：只入历史，不覆盖草稿、不新建会话。
  const duplicate = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: retrospectiveDraftText({ confirmedResults: [{ text: '重复结果不得覆盖草稿' }] }),
  })
  assert.equal(duplicate.outcome, 'ignored')
  const after = await h.service.getTask(task.id)
  assert.equal(after.retrospective.contentHash, hash, '重复结果不得覆盖已落库草稿')
  assert.ok(
    after.history.some((item) => item.kind === 'duplicate-or-late-report' || item.kind === 'stale-retrospective-report'),
    '重复/迟到结果只入历史',
  )
  assert.equal(h.gateway.calls.create.length, creates, '重复结果不得触发新会话')
  assert.equal((await h.service.runRetrospectives()).outcome, 'idle', '已完成事件不重复派发')
  assert.equal(h.gateway.calls.create.length, creates)
})

test('后台复盘单并发：同一时刻最多一个复盘会话，完成后才派发下一个', async (t) => {
  const h = createHarness(t)
  const reviewedFirst = await driveToReviewed(h)
  const acceptedFirst = await h.service.acceptResult(reviewedFirst.id, { by: 'user' })
  const reviewedSecond = await driveToReviewed(h)
  const acceptedSecond = await h.service.acceptResult(reviewedSecond.id, { by: 'user' })
  assert.equal(acceptedFirst.retrospective.status, 'queued')
  assert.equal(acceptedSecond.retrospective.status, 'queued')

  const creates = h.gateway.calls.create.length
  const firstRun = await h.service.runRetrospectives()
  assert.equal(firstRun.outcome, 'dispatched')
  assert.equal(h.gateway.calls.create.length, creates + 1, '一次运行只派发一个复盘会话')
  assert.equal((await h.service.runRetrospectives()).outcome, 'busy', '上一个复盘未结束前不再派发')

  const state = await h.store.read()
  const active = Object.values(state.retrospectives).find((item) => item.status === 'running')
  assert.ok(active, '应有一个运行中的复盘')
  const activeTask = await h.service.getTask(active.taskId)
  const attempt = activeTask.attempts.find((item) => item.kind === 'retrospective' && item.id === active.attemptId)
  assert.ok(attempt)
  const ready = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: retrospectiveDraftText(),
  })
  assert.equal(ready.outcome, 'retrospective_ready')

  const secondRun = await h.service.runRetrospectives()
  assert.equal(secondRun.outcome, 'dispatched')
  assert.equal(h.gateway.calls.create.length, creates + 2, '上一个复盘完成后才派发下一个')
  const finalState = await h.store.read()
  assert.equal(Object.keys(finalState.retrospectives).length, 2)
  assert.equal(
    Object.values(finalState.retrospectives).filter((item) => ['dispatching', 'running'].includes(item.status)).length,
    1,
  )
})

test('后台复盘可关闭：关闭期间不登记也不派发，重新开启后恢复', async (t) => {
  const h = createHarness(t)
  assert.deepEqual(await h.service.setRetrospectiveEnabled(false), { enabled: false })

  const reviewed = await driveToReviewed(h)
  const accepted = await h.service.acceptResult(reviewed.id, { by: 'user' })
  assert.equal(accepted.status, 'completed')
  assert.equal(accepted.retrospective, null, '关闭期间不登记复盘')
  const creates = h.gateway.calls.create.length
  assert.equal((await h.service.runRetrospectives()).outcome, 'disabled')
  assert.equal(h.gateway.calls.create.length, creates, '关闭期间不得派发复盘会话')
  const state = await h.store.read()
  assert.ok(
    state.history.some((item) => item.kind === 'retrospective-skipped' && item.taskId === reviewed.id),
    '关闭期间的跳过要留下记录',
  )

  // 先登记后关闭：队列保留，关闭期间不派发，重新开启后才派发。
  await h.service.setRetrospectiveEnabled(true)
  const reviewedQueued = await driveToReviewed(h)
  const queued = await h.service.acceptResult(reviewedQueued.id, { by: 'user' })
  assert.equal(queued.retrospective.status, 'queued')
  const createsQueued = h.gateway.calls.create.length
  await h.service.setRetrospectiveEnabled(false)
  assert.equal((await h.service.runRetrospectives()).outcome, 'disabled')
  assert.equal(h.gateway.calls.create.length, createsQueued)
  await h.service.setRetrospectiveEnabled(true)
  assert.equal((await h.service.runRetrospectives()).outcome, 'dispatched')
  assert.equal(h.gateway.calls.create.length, createsQueued + 1)
})

test('复盘失败可查且不改变任务结果：会话创建失败/草稿非结构化/未正常结束都只记录在复盘自身', async (t) => {
  const h = createHarness(t)
  const reviewed = await driveToReviewed(h)
  const accepted = await h.service.acceptResult(reviewed.id, { by: 'user' })
  h.gateway.behavior.createThrows = new Error('宿主创建会话失败')
  const failed = await h.service.runRetrospectives()
  assert.equal(failed.outcome, 'failed')
  assert.equal(failed.error.code, 'retrospective-session-create-failed')

  const view = await h.service.getTask(accepted.id)
  assert.equal(view.status, 'completed', '复盘失败不改变业务结果')
  assert.equal(view.retrospective.status, 'failed')
  assert.equal(view.retrospective.error.code, 'retrospective-session-create-failed')
  assert.equal((await h.service.getRetrospective(accepted.id)).status, 'failed')
  const failureNotifications = await h.service.listNotifications({ taskId: accepted.id, type: 'failure' })
  assert.ok(failureNotifications.some((item) => item.kind === 'retrospective-failed'))
  assert.equal((await h.service.runRetrospectives()).outcome, 'idle', '失败后不自动重试同一事件')

  // 草稿非结构化：失败可见，业务结果不变。
  h.gateway.behavior.createThrows = null
  const reviewedSecond = await driveToReviewed(h)
  const acceptedSecond = await h.service.acceptResult(reviewedSecond.id, { by: 'user' })
  await h.service.runRetrospectives()
  const runningSecond = await h.service.getTask(acceptedSecond.id)
  const attemptSecond = runningSecond.attempts.find((item) => item.kind === 'retrospective')
  const unstructured = await h.service.onSessionTurnEnd(attemptSecond.sessionId, {
    requestId: attemptSecond.requestId,
    reason: { kind: 'completed' },
    finalText: '复盘完成，但没有结构化 JSON。',
  })
  assert.equal(unstructured.outcome, 'failed')
  assert.equal(unstructured.error.code, 'retrospective-unstructured')
  assert.equal(unstructured.task.status, 'completed')
  assert.equal(unstructured.task.retrospective.status, 'failed')

  // 会话未正常结束：同样只记录失败，不进入 needs_attention。
  const reviewedThird = await driveToReviewed(h)
  const acceptedThird = await h.service.acceptResult(reviewedThird.id, { by: 'user' })
  await h.service.runRetrospectives()
  const runningThird = await h.service.getTask(acceptedThird.id)
  const attemptThird = runningThird.attempts.find((item) => item.kind === 'retrospective')
  const aborted = await h.service.onSessionTurnEnd(attemptThird.sessionId, {
    requestId: attemptThird.requestId,
    reason: { kind: 'error' },
    finalText: '',
  })
  assert.equal(aborted.outcome, 'failed')
  assert.equal(aborted.error.code, 'retrospective-session-not-completed')
  assert.equal(aborted.task.status, 'completed')
  assert.equal(aborted.task.retrospective.status, 'failed')
})

test('知识政策不可读：暂停知识提炼，草稿标注无知识依据，保留执行事实与缺口说明', async (t) => {
  const { h, task } = await driveToAnalysisAccepted(t)
  await h.service.runRetrospectives()
  const running = await h.service.getTask(task.id)
  const attempt = running.attempts.find((item) => item.kind === 'retrospective')
  const prompt = promptText(h.gateway.calls.prompt.at(-1))
  assert.match(prompt, /暂停知识提炼/)
  assert.match(prompt, /无知识依据/)

  const result = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: retrospectiveDraftText(),
  })
  const retro = result.task.retrospective
  assert.equal(retro.knowledge.status, 'degraded')
  assert.deepEqual(retro.sections.causalHypotheses, [], '政策不可读时不得保留原因假设')
  assert.deepEqual(retro.sections.reusableCandidates, [], '政策不可读时暂停知识提炼')
  assert.deepEqual(retro.pausedExtraction, { causalHypotheses: 1, reusableCandidates: 1 })
  assert.match(retro.note, /无知识依据，不可作为知识候选/)
  assert.ok(retro.gaps.some((gap) => gap.code === 'knowledgePolicyUnavailable'))
  assert.ok(retro.gaps.some((gap) => gap.code === 'missingPolicy'))
  assert.equal(retro.sections.confirmedResults.length, 1, '执行事实与审查结论照常保留')
})

test('知识政策读取异常（缺失/抛错）同样降级，不猜测知识', async (t) => {
  for (const fail of ['missing', 'throws']) {
    const knowledge = createFakeKnowledgeSource({ fail })
    const { h, task } = await driveToAnalysisAccepted(t, { knowledge: { source: knowledge } })
    await h.service.runRetrospectives()
    const running = await h.service.getTask(task.id)
    const attempt = running.attempts.find((item) => item.kind === 'retrospective')
    const result = await h.service.onSessionTurnEnd(attempt.sessionId, {
      requestId: attempt.requestId,
      reason: { kind: 'completed' },
      finalText: retrospectiveDraftText(),
    })
    const retro = result.task.retrospective
    assert.equal(retro.knowledge.status, 'degraded')
    assert.equal(retro.knowledge.policy, null)
    assert.equal(retro.sections.reusableCandidates.length, 0)
    assert.ok(retro.gaps.some((gap) => gap.code === (fail === 'missing' ? 'missingPolicy' : 'parseError')))
    assert.match(retro.note, /不可作为知识候选/)
  }
})

test('用户确认只追加任务记录：记录谁/何时/内容哈希，不写 Vault/工作区/报告目录', async (t) => {
  const vault = mkdtempSync(join(tmpdir(), 'ca-retro-vault-'))
  t.after(() => rmSync(vault, { recursive: true, force: true }))
  writeFileSync(join(vault, 'knowledge-policy.md'), POLICY_TEXT, 'utf8')
  const source = createFileKnowledgeSource({ root: vault })
  const { h, task } = await driveToAnalysisAccepted(t, { knowledge: { source } })
  await h.service.runRetrospectives()
  const running = await h.service.getTask(task.id)
  const attempt = running.attempts.find((item) => item.kind === 'retrospective')
  const ready = await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: retrospectiveDraftText(),
  })
  assert.equal(ready.outcome, 'retrospective_ready')
  assert.equal(ready.task.retrospective.knowledge.status, 'grounded')

  const vaultBefore = await snapshotTree(vault)
  const workspaceBefore = await snapshotTree(h.workspace)
  const dataBefore = await snapshotTree(h.dir)

  const confirmed = await h.service.confirmRetrospective(task.id, { by: 'user-7', note: '确认可用' })
  assert.equal(confirmed.retrospective.status, 'confirmed')
  assert.equal(confirmed.task.status, 'completed', '确认不改变任务业务结果')
  assert.equal(confirmed.retrospective.confirmations.length, 1)
  const entry = confirmed.retrospective.confirmations[0]
  assert.equal(entry.by, 'user-7')
  assert.match(entry.at, /^2026-/)
  assert.equal(entry.decision, 'confirmed')
  assert.equal(entry.note, '确认可用')
  assert.equal(entry.contentHash, ready.task.retrospective.contentHash, '确认记录内容哈希')

  // 确认只写任务记录（state.json）：Vault、工作区与报告目录都没有新增或改动。
  assert.deepEqual(await snapshotTree(vault), vaultBefore, '不得写 Vault/Wiki/索引')
  assert.deepEqual(await snapshotTree(h.workspace), workspaceBefore, '不得写工作区或报告目录')
  const dataAfter = await snapshotTree(h.dir)
  assert.deepEqual(
    dataAfter.filter((path) => path !== 'state.json'),
    dataBefore.filter((path) => path !== 'state.json'),
    '除任务记录外不得新增文件',
  )

  // 纠正：追加第二条确认状态；纠正内容只留在任务记录。
  const corrected = await h.service.confirmRetrospective(task.id, {
    by: 'user-8',
    decision: 'corrected',
    correction: '原因假设应写得更保守',
  })
  assert.equal(corrected.retrospective.status, 'corrected')
  assert.equal(corrected.retrospective.confirmations.length, 2)
  const last = corrected.retrospective.confirmations.at(-1)
  assert.equal(last.decision, 'corrected')
  assert.equal(last.correction, '原因假设应写得更保守')
  assert.match(last.correctionHash, /^[0-9a-f]{64}$/)
  assert.equal(last.contentHash, ready.task.retrospective.contentHash)
})

test('确认边界：未知任务 404、草稿未就绪 409、纠正必须带内容', async (t) => {
  const { h, task } = await driveToAnalysisAccepted(t)
  await assert.rejects(
    () => h.service.confirmRetrospective('missing-task', { by: 'user' }),
    (error) => error.code === 'task-not-found' && error.status === 404,
  )
  await assert.rejects(
    () => h.service.confirmRetrospective(task.id, { by: 'user' }),
    (error) => error.code === 'retrospective-not-ready' && error.status === 409,
  )
  await h.service.runRetrospectives()
  const running = await h.service.getTask(task.id)
  const attempt = running.attempts.find((item) => item.kind === 'retrospective')
  await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: retrospectiveDraftText(),
  })
  await assert.rejects(
    () => h.service.confirmRetrospective(task.id, { by: 'user', decision: 'corrected' }),
    (error) => error.code === 'retrospective-correction-required',
  )
})

test('宿主未确认复盘会话 read-only 生效时 fail closed：不投递复盘请求，失败可见', async (t) => {
  const { h, task } = await driveToAnalysisAccepted(t)
  const promptsBefore = h.gateway.calls.prompt.length
  h.gateway.behavior.readOnlyEnforced = false
  const ran = await h.service.runRetrospectives()
  assert.equal(ran.outcome, 'failed')
  assert.equal(ran.error.code, 'read-only-not-enforced')
  assert.equal(h.gateway.calls.prompt.length, promptsBefore, '未确认只读边界时不得投递复盘请求')
  const view = await h.service.getTask(task.id)
  assert.equal(view.status, 'completed')
  assert.equal(view.retrospective.status, 'failed')
})

test('HTTP 路由：复盘查询、确认与手动触发后台运行', async (t) => {
  const { h, task } = await driveToAnalysisAccepted(t)
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())

  const queuedResponse = await registry.invoke('GET', `/api/central-agent/retrospective?taskId=${task.id}`)
  assert.equal(queuedResponse.status, 200)
  assert.equal((await queuedResponse.json()).retrospective.status, 'queued')

  const runResponse = await registry.invoke('POST', '/api/central-agent/retrospective-run')
  assert.equal(runResponse.status, 200)
  assert.equal((await runResponse.json()).result.outcome, 'dispatched')

  const running = await h.service.getTask(task.id)
  const attempt = running.attempts.find((item) => item.kind === 'retrospective')
  await h.service.onSessionTurnEnd(attempt.sessionId, {
    requestId: attempt.requestId,
    reason: { kind: 'completed' },
    finalText: retrospectiveDraftText(),
  })

  const confirmResponse = await registry.invoke('POST', '/api/central-agent/retrospective-confirm', {
    taskId: task.id,
    by: 'user-route',
    note: '确认',
  })
  assert.equal(confirmResponse.status, 200)
  const confirmed = await confirmResponse.json()
  assert.equal(confirmed.retrospective.status, 'confirmed')
  assert.equal(confirmed.retrospective.confirmations[0].by, 'user-route')
  assert.equal(confirmed.task.retrospective.status, 'confirmed')

  const missingResponse = await registry.invoke('GET', '/api/central-agent/retrospective?taskId=missing')
  assert.equal(missingResponse.status, 404)
  assert.equal((await missingResponse.json()).code, 'task-not-found')
})
