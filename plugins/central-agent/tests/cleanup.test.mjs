/**
 * 接缝：任务环境安全清理（票 16）。
 *
 * - 服务层：`CleanupCoordinator.clean()` 在**注入的 git 端口**上先检查后删除；
 *   集成验证未通过、有未提交改动、有未合并提交、证据未保留时只保留并报告缺失条件；
 * - 安全边界：只删任务记录中的 worktree 与已合入的 `central-agent/` 本地任务分支，
 *   拒绝原工作区路径、目标分支与其他任务的环境；
 * - 跨工作区：逐子任务检查/清理，部分不满足时总任务 `partially-cleaned`；
 * - 记录/查询/通知：清理事实写入任务，任务视图与恢复包可查，关键事件产生通知。
 *
 * 全部使用临时数据目录与 fake git 端口，不碰真实仓库。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CentralAgentService } from '../src/hub-service.js'
import { CleanupCoordinator } from '../src/cleanup-service.js'
import { createTaskStore } from '../src/task-store.js'
import { registerRoutes } from '../src/routes.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'
import { createFakeGit, createFakeVerifier } from './fake-git.mjs'
import { createFakeClock, createFakeGateway, createFakeIds, createHarness, driveToAccepted } from './helpers.mjs'

const REPO = 'F:/tmp/cleanup-repo'
const WORKSPACE = 'F:/tmp/cleanup-workspace'
const WORKTREE_ROOT = 'F:/tmp/cleanup-worktrees'

function completedCodeTask({
  taskId = 'task-1',
  branch = `central-agent/${taskId}`,
  worktreePath = `${WORKTREE_ROOT}/${taskId}`,
  repoPath = REPO,
  workspacePath = WORKSPACE,
  targetBranch = 'main',
  status = 'completed',
  integrationStatus = 'completed',
  verificationPassed = true,
  kind = null,
} = {}) {
  const now = '2026-02-01T00:00:00.000Z'
  return {
    id: taskId,
    title: `任务 ${taskId}`,
    description: '实现入口改动',
    intent: 'code',
    kind,
    status,
    workspace: { path: workspacePath, isGit: true },
    worktree: {
      path: worktreePath,
      branch,
      baseCommit: 'base-commit-1',
      repoPath,
      repoBranch: targetBranch,
    },
    integration: {
      status: integrationStatus,
      target: { repoPath, branch: targetBranch, commit: null },
      verification: verificationPassed ? { passed: true, summary: '集成后验证通过' } : { passed: false, summary: '验证失败' },
    },
    acceptance: { id: 'acceptance-1', acceptedAt: now },
    attemptIds: [],
    reportIds: [],
    reviewIds: [],
    questionIds: [],
    messageIds: [],
    integrationApprovalIds: [],
    createdAt: now,
    updatedAt: now,
    completedAt: status === 'completed' ? now : null,
  }
}

function crossWorkspaceTask({
  taskId = 'task-master',
  subtasks = [],
  worktrees = {},
  targetBranch = 'main',
  status = 'completed',
  integrationStatus = 'completed',
  verificationPassed = true,
} = {}) {
  const now = '2026-02-01T00:00:00.000Z'
  const task = {
    id: taskId,
    title: '跨工作区任务',
    description: '跨工作区实现',
    intent: 'code',
    kind: 'cross-workspace',
    status,
    workspace: null,
    workspaces: subtasks.map((item) => ({ path: item.workspace })),
    subtaskIds: subtasks.map((item) => item.id),
    worktree: null,
    integration: {
      scope: 'cross-workspace',
      status: integrationStatus,
      target: { branch: targetBranch, commit: null },
      subtasks: subtasks.map((item) => ({
        subtaskId: item.id,
        workspace: item.workspace,
        repoPath: worktrees[item.id]?.repoPath ?? REPO,
        sourceBranch: worktrees[item.id]?.branch ?? `central-agent/${taskId}-${item.id}`,
        status: integrationStatus === 'completed' ? 'completed' : 'failed',
        verification: verificationPassed ? { passed: true } : { passed: false },
      })),
    },
    acceptance: { id: 'acceptance-master', acceptedAt: now },
    attemptIds: [],
    reportIds: [],
    reviewIds: [],
    questionIds: [],
    messageIds: [],
    integrationApprovalIds: [],
    createdAt: now,
    updatedAt: now,
    completedAt: status === 'completed' ? now : null,
  }
  return task
}

function subtaskRecord(taskId, { subtaskId, workspacePath, worktreePath, branch, repoPath = REPO }) {
  return {
    id: subtaskId,
    taskId,
    workspace: { path: workspacePath, isGit: true },
    status: 'reviewed',
    execution: {
      status: 'accepted',
      worktree: { path: worktreePath, branch, baseCommit: 'base-1', repoPath },
    },
  }
}

async function createCleanupHarness(t, { git = null, artifacts = null, coordinator: injected = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ca-cleanup-data-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createTaskStore({ dir })
  const clock = createFakeClock()
  const ids = createFakeIds()
  const gitPort = git ?? createFakeGit()
  const coordinator =
    injected ?? new CleanupCoordinator({ store, clock, ids, git: gitPort, artifacts })
  return { dir, store, clock, ids, git: gitPort, coordinator }
}

async function seed(h, { task, subtasks = [] }) {
  await h.store.mutate((draft) => {
    draft.tasks[task.id] = task
    for (const item of subtasks) draft.subtasks[item.id] = item
  })
  return task
}

const reasonCodes = (fact) => (fact.preservedReasons ?? []).map((item) => item.code)

// ---------------------------------------------------------------- 前置条件

test('清理前置条件全部满足：删除任务 worktree 与已合并本地任务分支，并写入清理事实', async (t) => {
  const h = await createCleanupHarness(t)
  await seed(h, { task: completedCodeTask() })

  const result = await h.coordinator.clean('task-1', { preservedRefs: ['report://task-1/final', 'artifacts://diff'] })

  assert.equal(result.outcome, 'cleaned')
  assert.equal(result.cleanup.status, 'cleaned')
  assert.equal(result.cleanup.scope, 'task')
  assert.equal(result.cleanup.units.length, 1)
  assert.equal(result.cleanup.units[0].outcome, 'cleaned')
  assert.equal(result.cleanup.units[0].removedWorktree, true)
  assert.equal(result.cleanup.units[0].deletedBranch, true)
  assert.deepEqual(result.cleanup.evidence.preservedRefs, ['report://task-1/final', 'artifacts://diff'])
  assert.ok(result.cleanup.cleanedAt)
  // 先检查后删除：inspect → remove → delete
  assert.deepEqual(h.git.operations(), ['inspectWorktree', 'removeWorktree', 'deleteMergedBranch'])
  const removeCall = h.git.calls.find((call) => call.op === 'removeWorktree')
  const deleteCall = h.git.calls.find((call) => call.op === 'deleteMergedBranch')
  assert.equal(removeCall.repoPath, REPO)
  assert.equal(removeCall.worktreePath, `${WORKTREE_ROOT}/task-1`)
  assert.equal(removeCall.branch, 'central-agent/task-1')
  assert.equal(deleteCall.branch, 'central-agent/task-1')
  assert.equal(deleteCall.targetBranch, 'main')
})

test('清理是幂等的：已完成清理再次调用返回 already-cleaned，不重复删除', async (t) => {
  const h = await createCleanupHarness(t)
  await seed(h, { task: completedCodeTask() })
  await h.coordinator.clean('task-1', { preservedRefs: ['report://x'] })
  const opsBefore = h.git.operations().length

  const again = await h.coordinator.clean('task-1', { preservedRefs: ['report://x'] })

  assert.equal(again.outcome, 'already-cleaned')
  assert.equal(again.cleanup.status, 'cleaned')
  assert.equal(h.git.operations().length, opsBefore, '重复调用不得再次执行删除')
})

test('任务未 completed 或集成验证未通过：保留环境并报告缺失条件，不执行删除', async (t) => {
  const h = await createCleanupHarness(t)
  await seed(h, { task: completedCodeTask({ status: 'accepted' }) })

  const notCompleted = await h.coordinator.clean('task-1', { preservedRefs: ['report://x'] })
  assert.equal(notCompleted.outcome, 'preserved')
  assert.equal(notCompleted.cleanup.status, 'preserved')
  assert.ok(reasonCodes(notCompleted.cleanup).includes('task-not-completed'))
  assert.deepEqual(h.git.operations(), [], '条件不满足时连检查都不触发，更不删除')

  const h2 = await createCleanupHarness(t)
  await seed(h2, { task: completedCodeTask({ verificationPassed: false }) })
  const verification = await h2.coordinator.clean('task-1', { preservedRefs: ['report://x'] })
  assert.equal(verification.outcome, 'preserved')
  assert.ok(reasonCodes(verification.cleanup).includes('integration-verification-not-passed'))
  assert.deepEqual(h2.git.operations(), [])
})

test('worktree 有未提交改动或未合并提交：保留环境并给出检查依据', async (t) => {
  const dirtyGit = createFakeGit()
  dirtyGit.behavior.inspectWorktreeResult = {
    exists: true,
    registered: true,
    branchExists: true,
    targetBranchExists: true,
    merged: true,
    dirty: true,
    changes: [{ status: 'M', path: 'src/index.js' }],
    unmergedCommits: [],
  }
  const h = await createCleanupHarness(t, { git: dirtyGit })
  await seed(h, { task: completedCodeTask() })

  const dirty = await h.coordinator.clean('task-1', { preservedRefs: ['report://x'] })
  assert.equal(dirty.outcome, 'preserved')
  assert.ok(reasonCodes(dirty.cleanup).includes('worktree-dirty'))
  const dirtyReason = dirty.cleanup.preservedReasons.find((item) => item.code === 'worktree-dirty')
  assert.deepEqual(dirtyReason.basis.changes, [{ status: 'M', path: 'src/index.js' }])
  assert.deepEqual(h.git.operations(), ['inspectWorktree'], '脏 worktree 不进入删除')

  const unmergedGit = createFakeGit()
  unmergedGit.behavior.inspectWorktreeResult = {
    exists: true,
    registered: true,
    branchExists: true,
    targetBranchExists: true,
    merged: false,
    dirty: false,
    changes: [],
    unmergedCommits: [{ commit: 'abc1234', subject: 'wip: 未合入改动' }],
  }
  const h2 = await createCleanupHarness(t, { git: unmergedGit })
  await seed(h2, { task: completedCodeTask() })
  const unmerged = await h2.coordinator.clean('task-1', { preservedRefs: ['report://x'] })
  assert.equal(unmerged.outcome, 'preserved')
  assert.ok(reasonCodes(unmerged.cleanup).includes('branch-not-merged'))
  const unmergedReason = unmerged.cleanup.preservedReasons.find((item) => item.code === 'branch-not-merged')
  assert.deepEqual(unmergedReason.basis.unmergedCommits.map((item) => item.commit), ['abc1234'])
  assert.deepEqual(h2.git.operations(), ['inspectWorktree'])
})

test('证据/产物未保存到 worktree 之外：保留环境；注入 artifacts 端口确认保留后才允许清理', async (t) => {
  const noEvidence = await createCleanupHarness(t)
  await seed(noEvidence, { task: completedCodeTask() })
  const preserved = await noEvidence.coordinator.clean('task-1')
  assert.equal(preserved.outcome, 'preserved')
  assert.ok(reasonCodes(preserved.cleanup).includes('evidence-not-preserved'))
  assert.deepEqual(noEvidence.git.operations(), ['inspectWorktree'])
  assert.equal(preserved.cleanup.units[0].removedWorktree, false)

  const artifactCalls = []
  const artifacts = {
    async verify(request) {
      artifactCalls.push(request)
      return { preserved: true, refs: ['artifact://task-1/diff.patch'] }
    },
  }
  const withArtifacts = await createCleanupHarness(t, { artifacts })
  await seed(withArtifacts, { task: completedCodeTask() })
  const cleaned = await withArtifacts.coordinator.clean('task-1')
  assert.equal(cleaned.outcome, 'cleaned')
  assert.equal(artifactCalls.length, 1)
  assert.equal(artifactCalls[0].taskId, 'task-1')
  assert.equal(artifactCalls[0].worktreePath, `${WORKTREE_ROOT}/task-1`)
  assert.deepEqual(cleaned.cleanup.evidence.artifacts[0].refs, ['artifact://task-1/diff.patch'])
  assert.equal(cleaned.cleanup.units[0].removedWorktree, true)

  const rejecting = {
    async verify() {
      return { preserved: false, missing: ['diff'], message: '差异尚未归档' }
    },
  }
  const rejected = await createCleanupHarness(t, { artifacts: rejecting })
  await seed(rejected, { task: completedCodeTask() })
  const notPreserved = await rejected.coordinator.clean('task-1')
  assert.equal(notPreserved.outcome, 'preserved')
  assert.ok(reasonCodes(notPreserved.cleanup).includes('evidence-not-preserved'))
  assert.deepEqual(rejected.git.operations(), ['inspectWorktree'])
})

// ---------------------------------------------------------------- 安全边界

test('安全边界：拒绝目标分支本身、原工作区路径、其他任务的 worktree/分支，不删除任何东西', async (t) => {
  const h = await createCleanupHarness(t)
  const task = completedCodeTask({ branch: 'central-agent/main', targetBranch: 'central-agent/main' })
  await seed(h, { task })
  const target = await h.coordinator.clean('task-1', { preservedRefs: ['r'] })
  assert.equal(target.outcome, 'preserved')
  assert.ok(reasonCodes(target.cleanup).includes('branch-is-target'))
  assert.deepEqual(h.git.operations(), [])

  const h2 = await createCleanupHarness(t)
  await seed(h2, {
    task: completedCodeTask({ worktreePath: WORKSPACE, branch: 'central-agent/task-1' }),
  })
  const workspacePath = await h2.coordinator.clean('task-1', { preservedRefs: ['r'] })
  assert.equal(workspacePath.outcome, 'preserved')
  assert.ok(reasonCodes(workspacePath.cleanup).includes('worktree-path-unsafe'))
  assert.deepEqual(h2.git.operations(), [])

  const h3 = await createCleanupHarness(t)
  // 任务 1 记录的 worktree 路径同时属于另一个任务 → 不清理。
  const t1 = completedCodeTask({ taskId: 'task-1', worktreePath: `${WORKTREE_ROOT}/shared`, branch: 'central-agent/task-1' })
  const t2 = completedCodeTask({ taskId: 'task-2', worktreePath: `${WORKTREE_ROOT}/shared`, branch: 'central-agent/task-2' })
  await h3.store.mutate((draft) => {
    draft.tasks[t1.id] = t1
    draft.tasks[t2.id] = t2
  })
  const owned = await h3.coordinator.clean('task-1', { preservedRefs: ['r'] })
  assert.equal(owned.outcome, 'preserved')
  assert.ok(reasonCodes(owned.cleanup).includes('worktree-not-owned'))
  assert.deepEqual(h3.git.operations(), [])
})

test('删除失败如实报告部分完成，不宣称成功', async (t) => {
  const removeThrows = createFakeGit()
  removeThrows.behavior.removeWorktreeThrows = Object.assign(new Error('worktree locked'), {
    code: 'worktree-remove-failed',
  })
  const h = await createCleanupHarness(t, { git: removeThrows })
  await seed(h, { task: completedCodeTask() })
  const failed = await h.coordinator.clean('task-1', { preservedRefs: ['r'] })
  assert.equal(failed.outcome, 'failed')
  assert.equal(failed.cleanup.status, 'failed')
  assert.equal(failed.cleanup.units[0].removedWorktree, false)
  assert.equal(failed.cleanup.units[0].deletedBranch, false)
  assert.equal(failed.cleanup.units[0].error.code, 'worktree-remove-failed')
  assert.ok(!h.git.operations().includes('deleteMergedBranch'), 'worktree 删除失败时不得继续删分支')

  const branchThrows = createFakeGit()
  branchThrows.behavior.deleteMergedBranchThrows = Object.assign(new Error('branch busy'), {
    code: 'branch-delete-failed',
  })
  const h2 = await createCleanupHarness(t, { git: branchThrows })
  await seed(h2, { task: completedCodeTask() })
  const partial = await h2.coordinator.clean('task-1', { preservedRefs: ['r'] })
  assert.equal(partial.outcome, 'failed')
  assert.equal(partial.cleanup.units[0].outcome, 'partial')
  assert.equal(partial.cleanup.units[0].removedWorktree, true)
  assert.equal(partial.cleanup.units[0].deletedBranch, false)
  assert.equal(partial.cleanup.units[0].error.code, 'branch-delete-failed')
  assert.equal(partial.cleanup.counts.cleaned, 0, '部分完成不计入 cleaned')
})

test('缺清理 git 端口时 fail closed：不删除、不写入成功事实', async (t) => {
  const git = createFakeGit()
  delete git.inspectWorktree
  delete git.removeWorktree
  delete git.deleteMergedBranch
  const h = await createCleanupHarness(t, { git })
  await seed(h, { task: completedCodeTask() })

  await assert.rejects(
    h.coordinator.clean('task-1', { preservedRefs: ['r'] }),
    (error) => {
      assert.equal(error.code, 'cleanup-ports-missing')
      assert.equal(error.status, 500)
      return true
    },
  )
  const state = await h.store.read()
  assert.equal(state.tasks['task-1'].cleanup ?? null, null, '端口缺失不写清理事实')
})

test('未实现 worktree 的分析任务：清理返回 not-applicable，不写事实、不通知', async (t) => {
  const h = await createCleanupHarness(t)
  await h.store.mutate((draft) => {
    draft.tasks['analysis-1'] = {
      id: 'analysis-1',
      title: '分析任务',
      status: 'completed',
      intent: 'analysis',
      workspace: { path: WORKSPACE, isGit: false },
      attemptIds: [],
      reportIds: [],
      reviewIds: [],
      questionIds: [],
      messageIds: [],
      integrationApprovalIds: [],
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-01T00:00:00.000Z',
      completedAt: '2026-02-01T00:00:00.000Z',
    }
  })
  const result = await h.coordinator.clean('analysis-1')
  assert.equal(result.outcome, 'not-applicable')
  assert.deepEqual(h.git.operations(), [])
  const state = await h.store.read()
  assert.equal(state.tasks['analysis-1'].cleanup, undefined)
  assert.equal(Object.keys(state.notifications ?? {}).length, 0)
})

// ---------------------------------------------------------------- 跨工作区

test('跨工作区逐子任务检查清理：全部满足时整批 cleaned', async (t) => {
  const h = await createCleanupHarness(t)
  const taskId = 'task-master'
  const subtasks = [
    subtaskRecord(taskId, { subtaskId: 'subtask-1', workspacePath: 'F:/ws/a', worktreePath: `${WORKTREE_ROOT}/task-master-subtask-1`, branch: 'central-agent/task-master-subtask-1', repoPath: 'F:/repo/a' }),
    subtaskRecord(taskId, { subtaskId: 'subtask-2', workspacePath: 'F:/ws/b', worktreePath: `${WORKTREE_ROOT}/task-master-subtask-2`, branch: 'central-agent/task-master-subtask-2', repoPath: 'F:/repo/b' }),
  ]
  const task = crossWorkspaceTask({
    taskId,
    subtasks: [
      { id: 'subtask-1', workspace: 'F:/ws/a' },
      { id: 'subtask-2', workspace: 'F:/ws/b' },
    ],
    worktrees: {
      'subtask-1': { repoPath: 'F:/repo/a', branch: 'central-agent/task-master-subtask-1' },
      'subtask-2': { repoPath: 'F:/repo/b', branch: 'central-agent/task-master-subtask-2' },
    },
  })
  await seed(h, { task, subtasks })

  const result = await h.coordinator.clean(taskId, { preservedRefs: ['artifacts://joint'] })

  assert.equal(result.outcome, 'cleaned')
  assert.equal(result.cleanup.scope, 'cross-workspace')
  assert.equal(result.cleanup.status, 'cleaned')
  assert.equal(result.cleanup.units.length, 2)
  assert.deepEqual(result.cleanup.units.map((item) => item.outcome), ['cleaned', 'cleaned'])
  assert.deepEqual(
    h.git.operations(),
    ['inspectWorktree', 'removeWorktree', 'deleteMergedBranch', 'inspectWorktree', 'removeWorktree', 'deleteMergedBranch'],
  )
  const removals = h.git.calls.filter((call) => call.op === 'removeWorktree')
  assert.deepEqual(removals.map((call) => call.repoPath), ['F:/repo/a', 'F:/repo/b'])
})

test('跨工作区部分子任务不满足：保留该子任务环境，其余清理，总任务 partially-cleaned 可重试', async (t) => {
  const git = createFakeGit()
  git.behavior.inspectWorktreeResults = [
    { exists: true, registered: true, branchExists: true, targetBranchExists: true, merged: true, dirty: false, changes: [], unmergedCommits: [] },
    { exists: true, registered: true, branchExists: true, targetBranchExists: true, merged: true, dirty: true, changes: [{ status: 'M', path: 'b.txt' }], unmergedCommits: [] },
  ]
  const h = await createCleanupHarness(t, { git })
  const taskId = 'task-master'
  const subtasks = [
    subtaskRecord(taskId, { subtaskId: 'subtask-1', workspacePath: 'F:/ws/a', worktreePath: `${WORKTREE_ROOT}/task-master-subtask-1`, branch: 'central-agent/task-master-subtask-1', repoPath: 'F:/repo/a' }),
    subtaskRecord(taskId, { subtaskId: 'subtask-2', workspacePath: 'F:/ws/b', worktreePath: `${WORKTREE_ROOT}/task-master-subtask-2`, branch: 'central-agent/task-master-subtask-2', repoPath: 'F:/repo/b' }),
  ]
  const task = crossWorkspaceTask({
    taskId,
    subtasks: [
      { id: 'subtask-1', workspace: 'F:/ws/a' },
      { id: 'subtask-2', workspace: 'F:/ws/b' },
    ],
    worktrees: {
      'subtask-1': { repoPath: 'F:/repo/a', branch: 'central-agent/task-master-subtask-1' },
      'subtask-2': { repoPath: 'F:/repo/b', branch: 'central-agent/task-master-subtask-2' },
    },
  })
  await seed(h, { task, subtasks })

  const result = await h.coordinator.clean(taskId, { preservedRefs: ['artifacts://joint'] })

  assert.equal(result.outcome, 'partially-cleaned')
  assert.equal(result.cleanup.status, 'partially-cleaned')
  assert.deepEqual(result.cleanup.units.map((item) => item.outcome), ['cleaned', 'preserved'])
  assert.equal(result.cleanup.counts.cleaned, 1)
  assert.equal(result.cleanup.counts.preserved, 1)
  assert.deepEqual(reasonCodes(result.cleanup), ['worktree-dirty'])
  assert.equal(result.cleanup.preservedReasons[0].subtaskId, 'subtask-2')
  // 只有子任务 1 被删除。
  const removals = h.git.calls.filter((call) => call.op === 'removeWorktree')
  assert.equal(removals.length, 1)
  assert.equal(removals[0].worktreePath, `${WORKTREE_ROOT}/task-master-subtask-1`)

  // 子任务 2 修好未提交改动后可重试：环境全部清理完成（子任务 1 已不在）。
  git.behavior.inspectWorktreeResults = [
    { exists: false, registered: false, branchExists: false, targetBranchExists: true, merged: null, dirty: null, changes: [], unmergedCommits: [] },
    { exists: true, registered: true, branchExists: true, targetBranchExists: true, merged: true, dirty: false, changes: [], unmergedCommits: [] },
  ]
  const retried = await h.coordinator.clean(taskId, { preservedRefs: ['artifacts://joint'] })
  assert.equal(retried.outcome, 'cleaned')
  assert.deepEqual(retried.cleanup.units.map((item) => item.outcome), ['already-cleaned', 'cleaned'])
})

// ---------------------------------------------------------------- 记录、视图、通知、恢复包、路由

async function createHub(t, { git = createFakeGit(), artifacts = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ca-cleanup-hub-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createTaskStore({ dir })
  const service = new CentralAgentService({
    store,
    gateway: createFakeGateway(),
    clock: createFakeClock(),
    ids: createFakeIds(),
    git,
    artifacts,
  })
  return { dir, store, service, git }
}

test('清理结果写入任务事实：任务视图、侧栏摘要与恢复包可查，关键事件产生通知', async (t) => {
  const h = await createHub(t)
  await seed(h, { task: completedCodeTask({ taskId: 'task-hub' }) })

  const result = await h.service.cleanEnvironment('task-hub', { preservedRefs: ['report://task-hub/final'], by: 'user' })
  assert.equal(result.outcome, 'cleaned')
  assert.equal(result.task.cleanup.status, 'cleaned')
  assert.equal(result.task.cleanup.units[0].removedWorktree, true)

  const view = await h.service.getTask('task-hub')
  assert.equal(view.cleanup.status, 'cleaned')
  assert.equal(view.cleanup.cleanedAt, result.cleanup.cleanedAt)
  assert.deepEqual(view.cleanup.evidence.preservedRefs, ['report://task-hub/final'])

  const summary = (await h.service.listTasks()).find((item) => item.id === 'task-hub')
  assert.equal(summary.cleanupStatus, 'cleaned')

  const notifications = await h.service.listNotifications({ taskId: 'task-hub' })
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].type, 'delivery')
  assert.equal(notifications[0].kind, 'cleanup-completed')

  const state = await h.store.read()
  assert.ok(state.history.some((entry) => entry.kind === 'environment-cleanup' && entry.taskId === 'task-hub'))

  const recovery = await h.service.recoveryPackage()
  assert.equal(recovery.capabilities.cleanup, true)
  const cleanupEntry = recovery.cleanups.find((item) => item.taskId === 'task-hub')
  assert.ok(cleanupEntry, '恢复包可查清理状态（含已完成任务）')
  assert.equal(cleanupEntry.status, 'cleaned')
  assert.equal(cleanupEntry.counts.cleaned, 1)
  assert.deepEqual(cleanupEntry.evidenceRefs, ['report://task-hub/final'])
  assert.equal(cleanupEntry.needsAttention, false)
})

test('保留环境产生 decision 通知，恢复包列出保留原因与证据引用', async (t) => {
  const git = createFakeGit()
  git.behavior.inspectWorktreeResult = {
    exists: true,
    registered: true,
    branchExists: true,
    targetBranchExists: true,
    merged: false,
    dirty: false,
    changes: [],
    unmergedCommits: [{ commit: 'abc', subject: 'unmerged' }],
  }
  const h = await createHub(t, { git })
  await seed(h, { task: completedCodeTask({ taskId: 'task-keep' }) })

  const result = await h.service.cleanEnvironment('task-keep', { preservedRefs: ['report://keep'] })
  assert.equal(result.outcome, 'preserved')
  const notifications = await h.service.listNotifications({ taskId: 'task-keep' })
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].type, 'decision')
  assert.equal(notifications[0].kind, 'cleanup-preserved')

  const recovery = await h.service.recoveryPackage()
  const entry = recovery.cleanups.find((item) => item.taskId === 'task-keep')
  assert.equal(entry.status, 'preserved')
  assert.deepEqual(entry.preservedReasons.map((reason) => reason.code), ['branch-not-merged'])
  assert.deepEqual(entry.evidenceRefs, ['report://keep'])
})

test('清理失败产生 failure 通知，且任务事实标记 failed', async (t) => {
  const git = createFakeGit()
  git.behavior.removeWorktreeThrows = Object.assign(new Error('locked'), { code: 'worktree-remove-failed' })
  const h = await createHub(t, { git })
  await seed(h, { task: completedCodeTask({ taskId: 'task-fail' }) })

  const result = await h.service.cleanEnvironment('task-fail', { preservedRefs: ['report://fail'] })
  assert.equal(result.outcome, 'failed')
  assert.equal(result.task.cleanup.status, 'failed')
  const notifications = await h.service.listNotifications({ taskId: 'task-fail' })
  assert.equal(notifications[0].type, 'failure')
  assert.equal(notifications[0].kind, 'cleanup-failed')
})

test('未知任务 404、preservedRefs 形状非法 400、缺清理端口 500（fail closed）', async (t) => {
  const h = await createHub(t)
  await assert.rejects(
    h.service.cleanEnvironment('missing-task'),
    (error) => {
      assert.equal(error.code, 'task-not-found')
      assert.equal(error.status, 404)
      return true
    },
  )

  await seed(h, { task: completedCodeTask({ taskId: 'task-invalid' }) })
  await assert.rejects(
    h.service.cleanEnvironment('task-invalid', { preservedRefs: 'not-an-array' }),
    (error) => {
      assert.equal(error.code, 'preserved-refs-invalid')
      assert.equal(error.status, 400)
      return true
    },
  )

  const bare = createFakeGit()
  delete bare.inspectWorktree
  delete bare.removeWorktree
  delete bare.deleteMergedBranch
  const h2 = await createHub(t, { git: bare })
  await seed(h2, { task: completedCodeTask({ taskId: 'task-ports' }) })
  await assert.rejects(
    h2.service.cleanEnvironment('task-ports', { preservedRefs: ['r'] }),
    (error) => {
      assert.equal(error.code, 'cleanup-ports-missing')
      assert.equal(error.status, 500)
      return true
    },
  )
})

test('HTTP 路由：POST /api/central-agent/cleanup 返回清理结果与任务视图', async (t) => {
  const h = await createHub(t)
  await seed(h, { task: completedCodeTask({ taskId: 'task-route' }) })
  const registry = createFakeFetchRegistry()
  const dispose = registerRoutes(registry, h.service)
  t.after(() => dispose())

  const response = await registry.invoke('POST', '/api/central-agent/cleanup', {
    taskId: 'task-route',
    preservedRefs: ['report://route'],
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.outcome, 'cleaned')
  assert.equal(body.task.cleanup.status, 'cleaned')

  const unknown = await registry.invoke('POST', '/api/central-agent/cleanup', { taskId: 'nope' })
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).code, 'task-not-found')
})

test('自动清理仅在注入 artifacts 端口且清理端口就绪时触发；无 artifacts 时跳过且不写伪事实', async (t) => {  const artifactGit = createFakeGit()
  const h = await createHub(t, { git: artifactGit, artifacts: { async verify() { return { preserved: true, refs: ['artifact://auto'] } } } })
  await seed(h, { task: completedCodeTask({ taskId: 'task-auto' }) })
  const auto = await h.service.cleanup.autoClean('task-auto')
  assert.equal(auto.outcome, 'cleaned')
  const view = await h.service.getTask('task-auto')
  assert.equal(view.cleanup.status, 'cleaned')

  const noArtifacts = await createHub(t)
  await seed(noArtifacts, { task: completedCodeTask({ taskId: 'task-auto-2' }) })
  const skipped = await noArtifacts.service.cleanup.autoClean('task-auto-2')
  assert.equal(skipped.outcome, 'skipped')
  assert.equal(skipped.reason, 'artifacts-port-missing')
  const view2 = await noArtifacts.service.getTask('task-auto-2')
  assert.equal(view2.cleanup, null)
  assert.equal(noArtifacts.git.operations().length, 0)
})

test('集成验证完成且注入 artifacts 端口时：自动清理任务环境并记录 delivery 通知', async (t) => {
  const artifacts = { async verify() { return { preserved: true, refs: ['artifact://auto-clean'] } } }
  const h = createHarness(t, { verification: createFakeVerifier(), artifacts })
  const flow = await driveToAccepted(h, { scopeSummary: '只调整 src/index.js 的入口装配' })
  const taskId = flow.task.id
  h.userActionResolver.register('integ-auto-action', { taskId, kind: 'integration-approval' })

  const result = await h.service.approveIntegration(taskId, { targetBranch: 'main', actionId: 'integ-auto-action' })

  assert.equal(result.outcome, 'integration_completed')
  assert.equal(result.task.status, 'completed')
  assert.equal(result.task.cleanup.status, 'cleaned')
  assert.equal(result.task.cleanup.units[0].removedWorktree, true)
  assert.equal(result.task.cleanup.units[0].deletedBranch, true)
  assert.deepEqual(result.task.cleanup.evidence.artifacts[0].refs, ['artifact://auto-clean'])
  const notifications = await h.service.listNotifications({ taskId })
  assert.ok(notifications.some((item) => item.type === 'delivery' && item.kind === 'cleanup-completed'))
})
