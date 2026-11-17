/**
 * 票 25：在隔离项目中完成整体验收（端到端验收脚本）。
 *
 * 接缝与边界：
 * - **真实 git**：在操作系统临时目录创建真实的 git 仓库（`git init` + 初始提交），
 *   worktree 创建、分支、提交、合并、清理都执行真实 `git` 命令；断言真实产物（分支、
 *   worktree 列表、提交、文件内容、目标分支 HEAD）。
 * - **fake 会话网关**：模型回合（分析/实施/审查）由 `createFakeGateway` 模拟，
 *   不调用真实模型；审查用 fake 端口（`createFakeVerifier`）代替宿主验证命令通道。
 * - **fake 用户动作注册表**：批准来源由 `createUserActionResolver` 模拟，未注册动作一律拒绝。
 * - 不安装插件、不修改 DSH 核心、不接触真实 profile/Vault；临时目录在测试结束后删除。
 *
 * 因此本文件通过**不能**证明真实 DSH 运行态、真实只读沙箱/Windows 权限、真实模型行为，
 * 也不能替代真实 Vault 知识闭环验收。边界与逐条结论见 `docs/acceptance-v0.1.md`。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CentralAgentService } from '../src/hub-service.js'
import { createTaskStore } from '../src/task-store.js'
import { createGitWorktreePort } from '../src/worktree.js'
import { createFakeVerifier, createUserActionResolver } from './fake-git.mjs'
import {
  analysisReportText,
  createFakeClock,
  createFakeGateway,
  createFakeIds,
  implementationReportText,
  promptText,
  reopenService,
  reviewVerdictText,
} from './helpers.mjs'

const IDENTITY = ['-c', 'user.name=CentralAgentAcceptance', '-c', 'user.email=ca-acceptance@example.com']
const SCOPE = '只调整 README.md：追加一行验收说明，不改动其他文件'
const FOLLOWUP_ID = 'followup-1'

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

function commitAll(root, message) {
  git(['add', '.'], root)
  git([...IDENTITY, 'commit', '-m', message], root)
}

function headOf(root) {
  return git(['rev-parse', 'HEAD'], root).trim()
}

function branchExists(root, branch) {
  try {
    git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], root)
    return true
  } catch {
    return false
  }
}

function isAncestor(root, ancestor, descendant) {
  try {
    git(['merge-base', '--is-ancestor', ancestor, descendant], root)
    return true
  } catch {
    return false
  }
}

function worktreeRegistered(root, worktreePath) {
  const listing = git(['worktree', 'list', '--porcelain'], root)
  const normalized = worktreePath.replace(/\\/g, '/')
  return listing.includes(normalized)
}

function porcelain(root) {
  return git(['status', '--porcelain'], root).trim()
}

/** 两侧路径是否同一位置（兼容 git 输出的 `/` 与本地 `\`、Windows 大小写）。 */
function samePath(a, b) {
  const key = (value) => String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return key(a) === key(b)
}

/** 两个隔离项目各一个文件的真实临时 Git 仓库。 */
function makeRepo(t, label) {
  const root = mkdtempSync(join(tmpdir(), `ca-accept-${label}-`))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(['init', '-b', 'main'], root)
  writeFileSync(join(root, 'README.md'), '# demo project\nline-1\n')
  commitAll(root, `${label} base commit`)
  return root
}

/**
 * 验收 harness：真实 git 端口 + fake 会话网关/时钟/标识/用户动作 + 临时数据目录。
 * 与 tests/helpers.mjs 的 createHarness 同构，但工作区由调用方提供的真实仓库决定。
 */
function createAcceptanceHarness(t, { verification = null, gateway = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ca-accept-data-'))
  const worktreeRoot = mkdtempSync(join(tmpdir(), 'ca-accept-worktrees-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(worktreeRoot, { recursive: true, force: true })
  })
  const deps = {
    store: createTaskStore({ dir }),
    gateway: gateway ?? createFakeGateway(),
    clock: createFakeClock(),
    ids: createFakeIds(),
    git: createGitWorktreeProxy(t),
    worktreeRoot,
    userActionResolver: createUserActionResolver(),
    implementationSandboxMode: 'workspace-write',
    integrationVerification: verification,
    notificationMergeWindowMs: 0,
  }
  return { ...deps, dir, worktreeRoot, service: new CentralAgentService(deps) }
}

/**
 * 真实 git 端口包装：记录服务层实际调用的操作，供验收断言「没有 push/部署/回滚」。
 * 转发到真实 `createGitWorktreePort()`，不是 fake。
 */
function createGitWorktreeProxy(t) {
  const port = createGitWorktreePort()
  const calls = []
  const proxy = { calls }
  for (const name of Object.keys(port)) {
    proxy[name] = async (request) => {
      calls.push({ op: name, request: request ? structuredClone(request) : request })
      return port[name](request)
    }
  }
  const operations = () => calls.map((call) => call.op)
  return Object.assign(proxy, { operations })
}

function rejection(code, status = null) {
  return (error) => {
    assert.equal(error.code, code)
    if (status !== null) assert.equal(error.status, status)
    return true
  }
}

// ---------------------------------------------------------------- 单任务流程

/** 分析 → 独立审查通过；返回 `reviewed` 任务视图。 */
async function runAnalysisToReviewed(h, { workspace, description, finalAnalysisText = analysisReportText() }) {
  const submitted = await h.service.submit({ workspace, description })
  assert.equal(submitted.outcome, 'dispatched', '分析任务应派发成功')
  const taskId = submitted.task.id
  const analysisAttempt = submitted.task.attempts.find((attempt) => attempt.kind === 'analysis')
  assert.ok(analysisAttempt, '任务应有分析尝试')
  assert.equal(analysisAttempt.status, 'running')
  await h.service.onSessionTurnEnd(analysisAttempt.sessionId, {
    requestId: analysisAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: finalAnalysisText,
  })
  let view = await h.service.getTask(taskId)
  const reviewAttempt = view.attempts.find((attempt) => attempt.kind === 'review')
  assert.ok(reviewAttempt, '分析结果应由独立审查会话审查')
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })
  view = await h.service.getTask(taskId)
  assert.equal(view.status, 'reviewed')
  return { view, submitted, analysisAttempt, reviewAttempt }
}

/**
 * 完整单任务闭环（真实 git）：
 * 派发分析 → 补充要求（含重复 messageId 去重）→ 方案批准（未建 worktree）→ 开始实施
 * （真实 worktree/分支）→ 实施结果 → 独立审查 → 验收 → 单独集成批准（真实合并+fake 验证）
 * → 安全清理（真实删除 worktree/已合并分支）。
 */
async function runCompleteTaskFlow(t, { repo, verifier, label }) {
  const h = createAcceptanceHarness(t, { verification: verifier })
  const marker = `acceptance-${label}`
  const evidence = { label, marker, repo }

  // 1) 指定工作区派发只读分析；原工作区不被改动。
  const description = `${label}：分析 README 入口并给出可执行方案`
  const submitted = await h.service.submit({ workspace: repo, description })
  assert.equal(submitted.outcome, 'dispatched')
  const taskId = submitted.task.id
  const analysisAttempt = submitted.task.attempts.find((attempt) => attempt.kind === 'analysis')
  assert.equal(analysisAttempt.status, 'running')
  assert.notEqual(
    analysisAttempt.sessionId,
    analysisAttempt.requestedSessionId,
    '任务绑定宿主实际返回的会话身份，而不是请求值',
  )
  const analysisCreate = h.gateway.calls.create[0]
  assert.equal(analysisCreate.cwd, repo, '分析会话绑定指定工作区')
  assert.equal(analysisCreate.sandboxMode, 'read-only', '分析会话为只读')
  assert.equal(porcelain(repo), '', '分析阶段不改动原工作区')
  evidence.taskId = taskId
  evidence.analysisSessionId = analysisAttempt.sessionId

  // 2) 补充要求：投递到原执行会话；同一 messageId 不产生第二条业务命令。
  const promptsBefore = h.gateway.calls.prompt.length
  const followup = await h.service.addFollowup(taskId, {
    messageId: FOLLOWUP_ID,
    content: '补充：只允许在 README.md 追加一行，不要改动其他文件。',
  })
  assert.equal(followup.outcome, 'admitted')
  assert.equal(h.gateway.calls.prompt.length, promptsBefore + 1)
  assert.equal(h.gateway.calls.prompt.at(-1).sessionId, analysisAttempt.sessionId, '补充投递到原任务执行会话')
  const duplicate = await h.service.addFollowup(taskId, {
    messageId: FOLLOWUP_ID,
    content: '补充：只允许在 README.md 追加一行，不要改动其他文件。',
  })
  assert.equal(duplicate.outcome, 'duplicate')
  assert.equal(h.gateway.calls.prompt.length, promptsBefore + 1, '同 messageId 不重复投递业务命令')
  await h.service.onSessionEvent(analysisAttempt.sessionId, {
    type: 'user/message',
    data: {
      message: { role: 'user', content: [] },
      source: { rpcId: `${taskId}:followup:${FOLLOWUP_ID}` },
      turn: 1,
    },
  })
  let view = await h.service.getTask(taskId)
  assert.equal(view.followups[0].status, 'seen', '宿主事件证明模型可见后才推进到 seen')

  // 3) 分析报告 + 补充回执 → 独立只读审查 → reviewed。
  const ack = ['```json', JSON.stringify({ kind: 'followup-ack', handled: [FOLLOWUP_ID] }), '```'].join('\n')
  const analysisEnd = await h.service.onSessionTurnEnd(analysisAttempt.sessionId, {
    requestId: analysisAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: `已按补充要求完成分析。\n${ack}\n${analysisReportText()}`,
  })
  assert.equal(analysisEnd.outcome, 'review_dispatched')
  view = analysisEnd.task
  assert.equal(view.followups[0].status, 'processed', '执行会话回执后补充消息进入 processed')
  const analysisReviewAttempt = view.attempts.find((attempt) => attempt.kind === 'review')
  assert.ok(analysisReviewAttempt)
  assert.equal(analysisReviewAttempt.sandboxMode, 'read-only')
  await h.service.onSessionTurnEnd(analysisReviewAttempt.sessionId, {
    requestId: analysisReviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })
  view = await h.service.getTask(taskId)
  assert.equal(view.status, 'reviewed')
  assert.equal(view.plan.version, 'plan-1')

  // 4) 方案批准：绑定方案版本与可信用户动作；批准后仍未创建 worktree（T02）。
  assert.equal(existsSync(join(h.worktreeRoot, taskId)), false, '审查通过/批准前不得创建 worktree')
  await assert.rejects(
    h.service.approvePlan(taskId, { planVersion: view.plan.version, scopeSummary: SCOPE, actionId: 'forged-model-approval' }),
    rejection('approval-source-untrusted', 403),
    '模型/调用参数声称的批准不能授权',
  )
  await assert.rejects(
    h.service.approvePlan(taskId, { planVersion: 'plan-99', scopeSummary: SCOPE, actionId: 'plan-approval-1' }),
    rejection('approval-plan-version-mismatch', 409),
    '错误方案版本的批准被拒绝',
  )
  h.userActionResolver.register('plan-approval-1', { taskId })
  const approved = await h.service.approvePlan(taskId, {
    planVersion: view.plan.version,
    scopeSummary: SCOPE,
    actionId: 'plan-approval-1',
  })
  assert.equal(approved.outcome, 'approved')
  assert.equal(approved.task.status, 'approved')
  assert.equal(existsSync(join(h.worktreeRoot, taskId)), false, '方案批准但未开始改代码时不创建 worktree')

  // 5) 显式开始修改：真实 git worktree/分支；原工作区不被顺手改动。
  const started = await h.service.startImplementation(taskId, {
    planVersion: view.plan.version,
    baselinePolicy: 'head-only',
  })
  assert.equal(started.outcome, 'implementation_started')
  assert.equal(started.task.status, 'implementing')
  const worktree = started.task.worktree
  assert.ok(worktree, '实施阶段应记录任务 worktree')
  assert.equal(worktree.created, true)
  assert.equal(worktree.path, join(h.worktreeRoot, taskId))
  assert.equal(worktree.branch, `central-agent/${taskId}`)
  assert.ok(existsSync(join(worktree.path, 'README.md')), 'worktree 检出基线文件')
  assert.ok(worktreeRegistered(repo, worktree.path), 'worktree 真实登记在仓库中')
  assert.ok(branchExists(repo, worktree.branch), '任务分支由真实 git 创建')
  assert.equal(porcelain(repo), '', '开始实施不修改原工作区')
  assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), '# demo project\nline-1\n')
  const implAttempt = started.task.attempts.find((attempt) => attempt.kind === 'implementation')
  assert.equal(implAttempt.status, 'running')
  evidence.worktreePath = worktree.path
  evidence.branch = worktree.branch
  evidence.baseCommit = worktree.baseCommit

  // 6) 隔离 worktree 内真实提交改动。
  writeFileSync(join(worktree.path, 'README.md'), `# demo project\nline-1\n${marker}\n`)
  commitAll(worktree.path, `task change ${marker}`)
  const implCommit = headOf(worktree.path)
  assert.notEqual(implCommit, worktree.baseCommit)
  evidence.implementationCommit = implCommit

  // 7) 实施回合结束：协调层读取真实差异并派发执行会话之外的只读审查。
  const implReport = await h.service.onSessionTurnEnd(implAttempt.sessionId, {
    requestId: implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText({
      summary: '在 README.md 追加了一行验收说明。',
      changes: [{ path: 'README.md', note: '追加一行验收说明' }],
      verification: [{ command: 'node --test', result: 'passed' }],
    }),
  })
  assert.equal(implReport.outcome, 'review_dispatched')
  view = implReport.task
  assert.equal(view.status, 'review_running')
  assert.equal(view.selfReport.status, 'reported', '执行自报单独记录')
  assert.equal(view.objectiveVerification.status, 'available', '协调层读取真实差异')
  assert.equal(view.objectiveVerification.source, 'git-diff')
  assert.ok(
    view.objectiveVerification.files.some((file) => file.path === 'README.md'),
    '客观验证输入包含真实 git 差异',
  )
  assert.ok(
    view.unverifiedItems.some((item) => item.code === 'executor-reported-verification'),
    '执行者自报的验证不直接成为验收证据',
  )
  const implReviewAttempt = view.attempts
    .filter((attempt) => attempt.kind === 'review' && attempt.phase === 'implementation')
    .at(-1)
  assert.ok(implReviewAttempt)
  assert.equal(implReviewAttempt.sandboxMode, 'read-only', '审查会话为只读')
  assert.notEqual(implReviewAttempt.sessionId, implAttempt.sessionId, '审查在独立于执行者的会话')
  const reviewCreate = h.gateway.calls.create.find(
    (call) => call.sandboxMode === 'read-only' && samePath(call.cwd, worktree.path),
  )
  assert.ok(reviewCreate, '审查会话在任务 worktree 中读取真实产物')
  const reviewPrompt = h.gateway.calls.prompt.find((call) => call.sessionId === implReviewAttempt.sessionId)
  assert.match(promptText(reviewPrompt), /README\.md/, '审查提示词带真实差异')
  await h.service.onSessionTurnEnd(implReviewAttempt.sessionId, {
    requestId: implReviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({ verdict: 'passed', unverified: ['未在真实宿主验证权限边界'] }),
  })
  view = await h.service.getTask(taskId)
  assert.equal(view.status, 'reviewed')
  assert.equal(view.review.verdict, 'passed')
  assert.equal(view.review.phase, 'implementation')
  assert.equal(view.review.forAttemptId, implAttempt.id)

  // 8) 迟到/重复的实施报告只进历史，不改当前状态（T09）。
  const late = await h.service.onSessionTurnEnd(implAttempt.sessionId, {
    requestId: implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText({ summary: '迟到重复报告' }),
  })
  assert.equal(late.outcome, 'ignored')
  assert.equal((await h.service.getTask(taskId)).status, 'reviewed')
  assert.ok(
    (await h.service.getTask(taskId)).history.some((entry) => entry.kind === 'duplicate-or-late-report'),
    '迟到报告保留为历史事实',
  )

  // 9) 用户验收：只记录验收事实，不合并（T18）。
  const accepted = await h.service.acceptResult(taskId, { by: 'user-acceptance', note: '验收通过' })
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.integration, null, '验收不构成集成许可')
  assert.equal(branchExists(repo, worktree.branch), true)

  // 10) 集成批准是单独动作：无可信来源/越界动作都被拒绝，不合并。
  await assert.rejects(
    h.service.approveIntegration(taskId, { targetBranch: 'main' }),
    rejection('approval-source-untrusted', 403),
  )
  await assert.rejects(
    h.service.approveIntegration(taskId, { targetBranch: 'main', actionId: 'integration-action-1', push: true }),
    rejection('integration-action-out-of-scope', 400),
  )
  assert.equal(headOf(repo), worktree.baseCommit, '未获集成批准前目标分支不动')

  // 11) 单独批准集成：真实合并 + fake 验证端口重新验证 → completed。
  const targetBase = headOf(repo)
  h.userActionResolver.register('integration-action-1', { taskId, kind: 'integration-approval' })
  const integrated = await h.service.approveIntegration(taskId, {
    targetBranch: 'main',
    targetCommit: targetBase,
    actionId: 'integration-action-1',
  })
  assert.equal(integrated.outcome, 'integration_completed')
  assert.equal(integrated.task.status, 'completed')
  assert.equal(integrated.task.integration.status, 'completed')
  assert.equal(verifier.calls.length, 1, '合并后重新验证一次')
  assert.equal(verifier.calls[0].target.branch, 'main')
  assert.equal(verifier.calls[0].merge.status, 'merged')
  const mergeHead = headOf(repo)
  assert.notEqual(mergeHead, targetBase, '真实合并推进目标分支')
  assert.equal(porcelain(repo), '', '合并后目标工作区干净')
  assert.ok(isAncestor(repo, implCommit, 'main'), '任务提交已含在目标分支历史')
  assert.match(readFileSync(join(repo, 'README.md'), 'utf8'), new RegExp(marker))
  evidence.mergeCommit = mergeHead
  const deliveries = await h.service.listNotifications({ taskId, type: 'delivery' })
  assert.ok(deliveries.some((item) => item.kind === 'integration-completed'), '完成产生交付事件记录')

  // 12) 安全清理：条件满足才删除任务 worktree 与已合并本地任务分支。
  const cleaned = await h.service.cleanEnvironment(taskId, {
    preservedRefs: ['report://acceptance/evidence', `task://${taskId}/review`],
    by: 'user',
  })
  assert.equal(cleaned.outcome, 'cleaned')
  assert.equal(cleaned.task.cleanup.status, 'cleaned')
  assert.equal(existsSync(worktree.path), false, '任务 worktree 已删除')
  assert.equal(branchExists(repo, worktree.branch), false, '已合并任务分支已删除')
  assert.equal(branchExists(repo, 'main'), true, '目标分支保留')
  assert.equal(existsSync(repo), true, '原工作区保留')
  assert.equal(porcelain(repo), '', '清理后原仓库干净')
  assert.ok(!worktreeRegistered(repo, worktree.path))
  const again = await h.service.cleanEnvironment(taskId, { preservedRefs: ['report://acceptance/evidence'] })
  assert.equal(again.outcome, 'already-cleaned', '清理幂等')
  evidence.cleaned = true
  assert.ok(
    !h.git.operations().some((op) => ['push', 'deploy', 'deleteRemoteBranch', 'reset', 'revert'].includes(op)),
    '全流程不包含推送/部署/回滚操作',
  )
  return { h, evidence }
}

// ---------------------------------------------------------------- 验收用例

test('E2E：两个隔离 Git 项目中分别跑通分析→补充→批准→worktree 实施→独立审查→验收→串行集成→安全清理', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实仓库的整体验收')
  const evidence = []
  for (const label of ['project-a', 'project-b']) {
    const repo = makeRepo(t, label)
    const verifier = createFakeVerifier()
    const result = await runCompleteTaskFlow(t, { repo, verifier, label })
    evidence.push(result.evidence)
  }
  // 两次独立任务：worktree/提交哈希互不相同，说明隔离而非共享状态。
  // （各自独立服务实例，任务标识从 task-1 重新生成，不是共享任务。）
  assert.equal(new Set(evidence.map((item) => item.worktreePath)).size, 2)
  assert.equal(new Set(evidence.map((item) => item.implementationCommit)).size, 2)
  assert.ok(evidence.every((item) => item.cleaned === true))
})

test('E2E 跨工作区：统一方案→逐子任务 worktree 实施→独立审查→联调→验收→串行集成部分失败（真实 git）', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过跨工作区整体验收')
  const repoA = makeRepo(t, 'xw-a')
  const repoB = makeRepo(t, 'xw-b')
  const verifier = createFakeVerifier()
  const h = createAcceptanceHarness(t, { verification: verifier })
  const tag = 'cross-workspace-acceptance'

  // 1) 一次提交两个工作区 → 总任务 + 每工作区子任务，各自独立只读分析会话。
  const submitted = await h.service.submit({ workspaces: [repoA, repoB], description: '前后端协作：统一接口约定' })
  assert.equal(submitted.outcome, 'dispatched')
  const taskId = submitted.task.id
  assert.equal(submitted.task.kind, 'cross-workspace')
  assert.equal(submitted.task.subtasks.length, 2)
  assert.equal(
    h.gateway.calls.create.filter((call) => call.sandboxMode === 'read-only').length,
    2,
    '每个工作区一个只读分析会话',
  )

  const subtaskReport = (overrides = {}) =>
    [
      '分析完成。',
      '```json',
      JSON.stringify({
        kind: 'analysis',
        summary: '本工作区按统一接口约定在 README.md 追加验收标记。',
        findings: ['README.md 是唯一需要改动的文件。'],
        evidence: [{ path: 'README.md', lineStart: 1, lineEnd: 2 }],
        interfaces: [{ name: 'AcceptanceMarker', description: 'README.md 第二行写入统一标记' }],
        dependsOn: [],
        modifications: ['README.md'],
        acceptance: ['README.md 含统一验收标记'],
        ...overrides,
      }),
      '```',
    ].join('\n')

  let view = submitted.task
  for (const subtask of view.subtasks) {
    const ended = await h.service.onSessionTurnEnd(subtask.sessionId, {
      requestId: subtask.requestId,
      reason: { kind: 'completed' },
      finalText: subtaskReport(),
    })
    view = ended.task ?? (await h.service.getTask(taskId))
  }
  assert.equal(view.status, 'plan_ready')
  assert.equal(view.unifiedPlan.status, 'complete')

  // 2) 范围外工作区批准被拒绝（T05/票 19 范围约束）。
  const outside = mkdtempSync(join(tmpdir(), 'ca-accept-outside-'))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  await assert.rejects(
    h.service.approvePlan(taskId, {
      planVersion: view.plan.version,
      scopeSummary: '统一方案：两个仓库按依赖顺序追加验收标记',
      actionId: 'xw-plan-approval',
      workspaces: [repoA, outside],
    }),
    rejection('approval-workspace-out-of-scope', 403),
    '统一方案范围外的工作区批准被拒绝',
  )
  h.userActionResolver.register('xw-plan-approval', { taskId })
  const approved = await h.service.approvePlan(taskId, {
    planVersion: view.plan.version,
    scopeSummary: '统一方案：两个仓库按依赖顺序追加验收标记',
    actionId: 'xw-plan-approval',
  })
  assert.equal(approved.outcome, 'approved')

  // 3) 按统一批准为每个子任务创建真实 worktree/分支并并行派发实施。
  const started = await h.service.startImplementation(taskId, { baselinePolicy: 'head-only' })
  assert.equal(started.outcome, 'implementation_started')
  view = started.task
  const repoByWorkspace = new Map([
    [repoA, repoA],
    [repoB, repoB],
  ])
  for (const subtask of view.subtasks) {
    const worktree = subtask.worktree
    assert.ok(worktree, `子任务 ${subtask.id} 应有 worktree`)
    const repoPath = repoByWorkspace.get(subtask.workspace.path)
    assert.ok(repoPath, '子任务工作区应为验收用临时仓库')
    assert.ok(samePath(worktree.repoPath, repoPath), 'worktree 绑定子任务自己的仓库')
    assert.ok(worktreeRegistered(repoPath, worktree.path))
    assert.ok(branchExists(repoPath, worktree.branch))
    assert.equal(porcelain(repoPath), '', '实施开始不修改原工作区')
    writeFileSync(join(worktree.path, 'README.md'), `# demo project\nline-1\n${tag}\n`)
    commitAll(worktree.path, `${tag} ${subtask.id}`)
  }

  // 4) 每个子任务的实施结果由各自的独立只读审查通过；全部通过后运行一次联调验证。
  const latestAttempt = (target, { kind, subtaskId }) =>
    [...target.attempts]
      .reverse()
      .find((attempt) => attempt.kind === kind && attempt.subtaskId === subtaskId)
  const currentView = async () => (await h.service.getTask(taskId))
  for (const subtask of view.subtasks) {
    const implAttempt = latestAttempt(view, { kind: 'implementation', subtaskId: subtask.id })
    assert.ok(implAttempt)
    const afterImpl = await h.service.onSessionTurnEnd(implAttempt.sessionId, {
      requestId: implAttempt.requestId,
      reason: { kind: 'completed' },
      finalText: implementationReportText({ changes: [{ path: 'README.md', note: '追加统一验收标记' }] }),
    })
    view = afterImpl.task ?? (await currentView())
    assert.equal(verifier.calls.length, 0, '全部子任务审查通过前不提前联调')
    const reviewAttempt = latestAttempt(view, { kind: 'review', subtaskId: subtask.id })
    assert.ok(reviewAttempt)
    assert.equal(reviewAttempt.sandboxMode, 'read-only')
    const afterReview = await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
      requestId: reviewAttempt.requestId,
      reason: { kind: 'completed' },
      finalText: reviewVerdictText({ verdict: 'passed' }),
    })
    view = afterReview.task ?? (await currentView())
  }
  assert.equal(view.status, 'reviewed')
  assert.equal(view.crossWorkspaceExecution.jointVerification.status, 'passed')
  assert.equal(verifier.calls.length, 1, '联调验证只运行一次')
  assert.equal(verifier.calls[0].subtasks.length, 2)

  // 5) 验收只记录事实，绑定各子任务实施/审查证据。
  const accepted = await h.service.acceptResult(taskId, { by: 'user-xw', note: '联调证据可用' })
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.acceptance.subtaskEvidence.length, 2)
  assert.equal(accepted.integration, null)

  // 6) 串行集成部分失败：目标仓库 B 的工作区有未提交修改，真实 git 拒绝合并；
  //    已成功的仓库 A 不被回滚，总任务不判完成。
  writeFileSync(join(repoB, 'README.md'), '# demo project\nline-1\nuncommitted-on-target\n')
  h.userActionResolver.register('xw-integration-approval', { taskId, kind: 'integration-approval' })
  const failed = await h.service.approveIntegration(taskId, {
    targetBranch: 'main',
    actionId: 'xw-integration-approval',
    note: '集成批准',
  })
  assert.equal(failed.outcome, 'integration_failed')
  view = failed.task
  assert.equal(view.status, 'integration_failed')
  assert.equal(view.completedAt, null, '部分失败不宣称完成')
  assert.equal(view.integration.status, 'failed')
  const evidence = view.integration.evidence
  assert.equal(evidence.code, 'cross-workspace-integration-partial-failure')
  assert.equal(evidence.succeeded.length, 1, '保留已成功子任务证据')
  assert.equal(evidence.failed.length, 1, '保留失败子任务证据')
  assert.equal(evidence.succeeded[0].workspace, repoA, '仓库 A 已合入')
  assert.equal(evidence.failed[0].workspace, repoB, '仓库 B 合入失败')
  assert.equal(evidence.failed[0].code, 'integration-target-dirty')
  assert.match(readFileSync(join(repoA, 'README.md'), 'utf8'), new RegExp(tag), '已成功部分保留，不自动回滚')
  assert.equal(view.attention.code, 'cross-workspace-integration-partial-failure')

  // 重复批准同一用户动作：返回失败证据，不重复合并（真实目标分支 HEAD 不变）。
  const headABefore = headOf(repoA)
  const replay = await h.service.approveIntegration(taskId, {
    targetBranch: 'main',
    actionId: 'xw-integration-approval',
  })
  assert.equal(replay.outcome, 'integration_failed')
  assert.equal(headOf(repoA), headABefore, '不重复合并已成功部分')
})

test('E2E 停止：真实 worktree 已产生后停止任务，竞态保持 stopping、迟到报告隔离、不自动回滚', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过停止任务整体验收')
  const repo = makeRepo(t, 'stop')
  const h = createAcceptanceHarness(t)

  const reviewed = await runAnalysisToReviewed(h, { workspace: repo, description: '停止测试：分析 README 改动方案' })
  const taskId = reviewed.view.id
  h.userActionResolver.register('stop-plan-approval', { taskId })
  const approved = await h.service.approvePlan(taskId, {
    planVersion: reviewed.view.plan.version,
    scopeSummary: SCOPE,
    actionId: 'stop-plan-approval',
  })
  assert.equal(approved.outcome, 'approved')

  // 脏基线：未选择处理方式时不创建 worktree，也不自动 stash/commit（T04）。
  writeFileSync(join(repo, 'README.md'), '# demo project\nline-1\ndirty-baseline\n')
  const pending = await h.service.startImplementation(taskId, { planVersion: reviewed.view.plan.version })
  assert.equal(pending.outcome, 'baseline_confirmation_required')
  assert.equal(pending.task.baseline.dirty, true)
  assert.equal(existsSync(join(h.worktreeRoot, taskId)), false, '脏基线未决时不创建 worktree')
  assert.notEqual(porcelain(repo), '', '脏基线内容保持原样（未 stash/提交/搬走）')
  git(['checkout', '--', 'README.md'], repo)

  // 真实 worktree/实施会话已产生。
  const started = await h.service.startImplementation(taskId, {
    planVersion: reviewed.view.plan.version,
    baselinePolicy: 'head-only',
  })
  assert.equal(started.outcome, 'implementation_started')
  const worktree = started.task.worktree
  const implAttempt = started.task.attempts.find((attempt) => attempt.kind === 'implementation')
  assert.ok(existsSync(worktree.path))

  // 停止竞态：取消已请求但回合尚未收敛 → 如实保持 stopping，不宣称已停止。
  let observed = null
  h.gateway.behavior.cancelLeavesRunning = true
  h.gateway.behavior.onCancel = async () => {
    const state = await h.store.read()
    const stored = state.tasks[taskId]
    observed = { status: stored.status, stopEpoch: stored.stopEpoch, stopStatus: stored.stop?.status }
  }
  const first = await h.service.stopTask(taskId, { reason: '用户要求停止', by: 'user' })
  assert.deepEqual(observed, { status: 'stopping', stopEpoch: 1, stopStatus: 'stopping' }, '先持久推进 stopEpoch 再取消')
  assert.equal(first.outcome, 'stopping')
  assert.equal(first.task.status, 'stopping')
  assert.equal(first.task.stop.cancel[0].accepted, true, 'cancel accepted 只记为取消已请求')

  // 停止后禁止新派发：补充要求被拒绝（仍在 stopping 时错误码为 task-stopping）。
  await assert.rejects(
    h.service.addFollowup(taskId, { content: '停止后的补充' }),
    (error) => {
      assert.equal(error.status, 409)
      assert.equal(error.code, 'task-stopping')
      assert.equal(error.details.stopEpoch, 1)
      return true
    },
  )

  // 迟到实施报告只进历史，不改变停止状态。
  const late = await h.service.onSessionTurnEnd(implAttempt.sessionId, {
    requestId: implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText({ summary: '停止后的迟到实施报告' }),
  })
  assert.equal(late.outcome, 'ignored')
  assert.equal(late.reason, 'stopped')
  assert.equal((await h.service.getTask(taskId)).status, 'stopping')
  assert.ok(
    (await h.service.getTask(taskId)).history.some((entry) => entry.kind === 'late-report-after-stop'),
    '迟到报告保留为历史',
  )
  assert.ok(existsSync(worktree.path), '停止不自动回滚/删除已产生的 worktree')

  // 回合收敛后再次核实 → stopped，并报告已产生的副作用。
  h.gateway.behavior.onCancel = null
  h.gateway.setSessionState(implAttempt.sessionId, { running: false, queue: [], pendingInput: [] })
  const second = await h.service.verifyStop(taskId)
  assert.equal(second.outcome, 'stopped')
  assert.equal(second.task.status, 'stopped')
  assert.equal(second.task.stopEpoch, 1, '核实停止不推进停止代次')
  assert.equal(second.task.stop.effects.rollback, 'not-performed')
  assert.equal(second.task.stop.effects.worktree.path, worktree.path, '停止结果如实报告 worktree 影响')
  assert.ok(existsSync(worktree.path), '停止后 worktree 仍存在，由用户决定处理')
  const stopNotices = await h.service.listNotifications({ taskId, type: 'stop' })
  assert.equal(stopNotices.length, 1)
  assert.equal(stopNotices[0].kind, 'stopped')
  // 已确认停止后仍是派发栅栏：补充要求明确拒绝。
  await assert.rejects(
    h.service.addFollowup(taskId, { content: '已停止后的补充' }),
    rejection('task-stopped', 409),
  )
})

test('E2E 重启对账：实施中崩溃后重建服务，按真实 worktree/提交证据对账且不重放、不重建会话', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过重启对账整体验收')
  const repo = makeRepo(t, 'restart')
  const h = createAcceptanceHarness(t)

  const reviewed = await runAnalysisToReviewed(h, { workspace: repo, description: '重启测试：分析 README 改动方案' })
  const taskId = reviewed.view.id
  h.userActionResolver.register('restart-plan-approval', { taskId })
  const approved = await h.service.approvePlan(taskId, {
    planVersion: reviewed.view.plan.version,
    scopeSummary: SCOPE,
    actionId: 'restart-plan-approval',
  })
  assert.equal(approved.outcome, 'approved')
  const started = await h.service.startImplementation(taskId, {
    planVersion: reviewed.view.plan.version,
    baselinePolicy: 'head-only',
  })
  assert.equal(started.outcome, 'implementation_started')
  const worktree = started.task.worktree
  const implAttempt = started.task.attempts.find((attempt) => attempt.kind === 'implementation')

  // 崩溃前已发生提交副作用（真实 worktree 内）。
  writeFileSync(join(worktree.path, 'README.md'), '# demo project\nline-1\ncrash-side-effect\n')
  commitAll(worktree.path, 'side effect before crash')
  assert.equal(porcelain(repo), '', '提交只发生在任务 worktree，原工作区干净')

  // 模拟进程重启：同一数据目录重建服务；宿主侧会话已不存在且没有回合结束证据。
  const restarted = createFakeGateway()
  restarted.inspectDelivery = async () => ({
    sessionAlive: false,
    requestPresent: true,
    userMessageSeen: true,
    turnCompleted: false,
    assistantText: '',
    basis: { source: 'fake-host-session-log' },
  })
  const reopened = reopenService(h, { gateway: restarted, git: h.git, worktreeRoot: h.worktreeRoot })
  const report = await reopened.reconcileExecution({ source: 'startup' })

  assert.equal(report.counts.needsAttention, 1)
  const entry = report.entries.find((item) => item.attemptId === implAttempt.id)
  assert.ok(entry, '对账报告应处理在途实施尝试')
  assert.equal(entry.disposition, 'needs_attention')
  assert.equal(entry.code, 'execution-interrupted')
  assert.equal(entry.evidence.worktree.exists, true, '对账只读核查到真实 worktree')
  assert.equal(entry.evidence.worktree.commitChanged, true, '对账如实记录崩溃前已有提交副作用')
  assert.equal(entry.evidence.sessionAlive, false)

  const view = await reopened.getTask(taskId)
  assert.equal(view.status, 'needs_attention')
  assert.equal(view.attempts.find((attempt) => attempt.id === implAttempt.id).status, 'failed')
  assert.equal(restarted.calls.create.length, 0, '不重建会话')
  assert.equal(restarted.calls.prompt.length, 0, '不重放请求')
  assert.ok(existsSync(worktree.path), '对账不回滚已产生的 worktree 改动')

  const decision = (await reopened.listNotifications()).find(
    (item) => item.taskId === taskId && item.type === 'decision',
  )
  assert.ok(decision, '需要用户决定的对账结论产生 decision 通知')
  const pkg = await reopened.recoveryPackage()
  assert.equal(pkg.capabilities.crashReconciliation, true)
  assert.ok(pkg.reconciliation.needsAttention.some((item) => item.taskId === taskId))
})

test('E2E 既有构建失败：失败验证端口如实记录基线失败，不宣称完成、不回滚已合并内容', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过失败验证端口整体验收')
  const repo = makeRepo(t, 'baseline-failed')
  const verifier = createFakeVerifier()
  // fake 验证端口：模拟「目标分支基线构建本就失败」，不是新增失败（真实构建诊断需宿主通道）。
  verifier.behavior.result = {
    passed: false,
    code: 'baseline-build-failed',
    summary: '目标分支基线构建本就失败：基线提交上测试已红；本次合并未引入新的失败类别',
    evidence: [
      { kind: 'baseline-verification', command: 'node --test', result: 'failed', commit: 'base-commit' },
      { kind: 'post-merge-verification', command: 'node --test', result: 'failed' },
    ],
  }
  const h = createAcceptanceHarness(t, { verification: verifier })
  const marker = 'baseline-failure-acceptance'

  const reviewed = await runAnalysisToReviewed(h, { workspace: repo, description: '基线失败测试：分析 README 改动' })
  const taskId = reviewed.view.id
  h.userActionResolver.register('fail-plan-approval', { taskId })
  const approved = await h.service.approvePlan(taskId, {
    planVersion: reviewed.view.plan.version,
    scopeSummary: SCOPE,
    actionId: 'fail-plan-approval',
  })
  assert.equal(approved.outcome, 'approved')
  const started = await h.service.startImplementation(taskId, {
    planVersion: reviewed.view.plan.version,
    baselinePolicy: 'head-only',
  })
  assert.equal(started.outcome, 'implementation_started')
  const worktree = started.task.worktree
  const implAttempt = started.task.attempts.find((attempt) => attempt.kind === 'implementation')
  writeFileSync(join(worktree.path, 'README.md'), `# demo project\nline-1\n${marker}\n`)
  commitAll(worktree.path, 'task change')

  const afterImpl = await h.service.onSessionTurnEnd(implAttempt.sessionId, {
    requestId: implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText({ changes: [{ path: 'README.md', note: '追加验收标记' }] }),
  })
  const implReviewAttempt = afterImpl.task.attempts
    .filter((attempt) => attempt.kind === 'review' && attempt.phase === 'implementation')
    .at(-1)
  await h.service.onSessionTurnEnd(implReviewAttempt.sessionId, {
    requestId: implReviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })
  const accepted = await h.service.acceptResult(taskId, { by: 'user-fail' })
  assert.equal(accepted.status, 'accepted')

  const targetBase = headOf(repo)
  h.userActionResolver.register('fail-integration-approval', { taskId, kind: 'integration-approval' })
  const failed = await h.service.approveIntegration(taskId, {
    targetBranch: 'main',
    targetCommit: targetBase,
    actionId: 'fail-integration-approval',
  })
  assert.equal(failed.outcome, 'integration_failed')
  const view = failed.task
  assert.equal(view.status, 'integration_failed')
  assert.equal(view.completedAt, null, '验证未通过不宣称完成')
  assert.equal(view.attention.code, 'integration-verification-failed')
  const run = view.integration.runs.at(-1)
  assert.equal(run.merge.status, 'merged', '合并已发生（不重复/不回滚）')
  assert.equal(run.verification.passed, false)
  assert.deepEqual(
    run.verification.evidence.map((item) => item.kind),
    ['baseline-verification', 'post-merge-verification'],
    '验证证据区分基线与合并后',
  )
  assert.match(view.integration.evidence.message, /重新验证未通过/)
  assert.notEqual(headOf(repo), targetBase, '不回滚已发生的合并')
  assert.match(readFileSync(join(repo, 'README.md'), 'utf8'), new RegExp(marker))

  // 重复批准同一用户动作：不重复合并。
  const headAfter = headOf(repo)
  const replay = await h.service.approveIntegration(taskId, {
    targetBranch: 'main',
    actionId: 'fail-integration-approval',
  })
  assert.equal(replay.outcome, 'integration_failed')
  assert.equal(headOf(repo), headAfter)

  // 清理条件不满足（任务未 completed）：保留环境并说明原因。
  const cleanup = await h.service.cleanEnvironment(taskId, { preservedRefs: ['report://failed-verification'] })
  assert.notEqual(cleanup.outcome, 'cleaned')
  assert.ok(
    cleanup.cleanup.preservedReasons.some((item) => item.code === 'task-not-completed'),
    '清理如实给出未完成原因',
  )
  assert.ok(existsSync(worktree.path), '条件不满足时保留环境')
})
