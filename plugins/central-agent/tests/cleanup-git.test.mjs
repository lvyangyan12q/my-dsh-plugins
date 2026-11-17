/**
 * 接缝：真实 git 清理端口（票 16：`inspectWorktree` / `removeWorktree` / `deleteMergedBranch`）。
 *
 * 只在**临时 git 仓库**上验证：读取 worktree 干净/已合并状态、删除任务 worktree、
 * 只删除已合并的本地任务分支。从不操作本仓库、真实 worktree 或远程分支。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createGitWorktreePort } from '../src/worktree.js'

function gitAvailable() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

const IDENTITY = ['-c', 'user.name=CentralAgentTest', '-c', 'user.email=ca-test@example.com']

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
}

function commitAll(root, message) {
  git(['add', '.'], root)
  git([...IDENTITY, 'commit', '-m', message], root)
}

function makeRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'ca-cleanup-repo-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(['init', '-b', 'main'], root)
  writeFileSync(join(root, 'README.md'), 'line-1\nline-2\nline-3\n')
  commitAll(root, 'base commit')
  return root
}

/** 创建任务 worktree 与分支，并提交一次改动（默认尚未合入 main）。 */
function makeTaskWorktree(t, root, { branch = 'central-agent/task-clean-1', content = 'line-1\nline-2\nline-3\nline-4\n' } = {}) {
  const container = mkdtempSync(join(tmpdir(), 'ca-cleanup-worktrees-'))
  t.after(() => rmSync(container, { recursive: true, force: true }))
  const worktreePath = join(container, 'task')
  git(['worktree', 'add', '-b', branch, worktreePath, 'HEAD'], root)
  writeFileSync(join(worktreePath, 'README.md'), content)
  commitAll(worktreePath, `change on ${branch}`)
  return { worktreePath, branch }
}

function mergeIntoMain(root, branch) {
  git(['-c', 'user.name=CentralAgentTest', '-c', 'user.email=ca-test@example.com', 'merge', '--no-ff', '--no-edit', branch], root)
}

function branchExists(root, branch) {
  try {
    git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], root)
    return true
  } catch {
    return false
  }
}

test('真实 git 清理：inspectWorktree 如实给出是否存在、是否脏、是否已合入目标分支', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实清理端口测试')
  const root = makeRepo(t)
  const { worktreePath, branch } = makeTaskWorktree(t, root)
  const port = createGitWorktreePort()

  const before = await port.inspectWorktree({ repoPath: root, worktreePath, branch, targetBranch: 'main' })
  assert.equal(before.exists, true)
  assert.equal(before.registered, true)
  assert.equal(before.branchExists, true)
  assert.equal(before.dirty, false)
  assert.deepEqual(before.changes, [])
  assert.equal(before.merged, false, '任务分支尚未合入目标分支')
  assert.ok(before.unmergedCommits.length > 0, '未合并提交清单非空')

  mergeIntoMain(root, branch)
  const merged = await port.inspectWorktree({ repoPath: root, worktreePath, branch, targetBranch: 'main' })
  assert.equal(merged.merged, true)
  assert.deepEqual(merged.unmergedCommits, [])

  writeFileSync(join(worktreePath, 'README.md'), 'dirty\n')
  const dirty = await port.inspectWorktree({ repoPath: root, worktreePath, branch, targetBranch: 'main' })
  assert.equal(dirty.dirty, true)
  assert.deepEqual(dirty.changes.map((item) => item.path), ['README.md'])

  const missingTarget = await port.inspectWorktree({ repoPath: root, worktreePath, branch, targetBranch: 'release' })
  assert.equal(missingTarget.targetBranchExists, false)
  assert.equal(missingTarget.merged, null, '目标分支不存在时不猜“已合并”')
})

test('真实 git 清理：已合并的干净 worktree 被删除，任务分支保留待删', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实清理端口测试')
  const root = makeRepo(t)
  const { worktreePath, branch } = makeTaskWorktree(t, root)
  mergeIntoMain(root, branch)
  const port = createGitWorktreePort()

  const result = await port.removeWorktree({ repoPath: root, worktreePath, branch })
  assert.equal(result.removed, true)
  assert.equal(result.alreadyAbsent, false)
  assert.equal(existsSync(worktreePath), false, 'worktree 目录已删除')
  assert.equal(branchExists(root, branch), true, '删除 worktree 不删除分支')

  const after = await port.inspectWorktree({ repoPath: root, worktreePath, branch, targetBranch: 'main' })
  assert.equal(after.exists, false)
  assert.equal(after.branchExists, true, '分支仍在，仍可继续删除')

  const again = await port.removeWorktree({ repoPath: root, worktreePath, branch })
  assert.equal(again.removed, false)
  assert.equal(again.alreadyAbsent, true, '重复删除同一 worktree 幂等')
})

test('真实 git 清理：未注册路径或仍脏的 worktree 拒绝删除，不隐式强删', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实清理端口测试')
  const root = makeRepo(t)
  const { worktreePath, branch } = makeTaskWorktree(t, root)
  const port = createGitWorktreePort()

  const unknown = join(root, 'not-a-worktree')
  const missing = await port.removeWorktree({ repoPath: root, worktreePath: unknown, branch })
  assert.equal(missing.removed, false)
  assert.equal(missing.alreadyAbsent, true)

  writeFileSync(join(worktreePath, 'README.md'), 'uncommitted\n')
  await assert.rejects(
    port.removeWorktree({ repoPath: root, worktreePath, branch }),
    (error) => {
      assert.equal(error.code, 'worktree-remove-failed')
      return true
    },
  )
  assert.equal(existsSync(worktreePath), true, '删除失败时 worktree 必须保留')
  assert.match(readFileSync(join(worktreePath, 'README.md'), 'utf8'), /uncommitted/, '未提交内容不丢失')

  await assert.rejects(
    port.removeWorktree({ repoPath: root, worktreePath, branch: 'central-agent/other-task' }),
    (error) => {
      assert.equal(error.code, 'worktree-branch-mismatch')
      return true
    },
  )
})

test('真实 git 清理：只删除已合并的本地任务分支，拒绝未合并分支/目标分支/非任务分支', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实清理端口测试')
  const root = makeRepo(t)
  const { worktreePath, branch } = makeTaskWorktree(t, root)
  const port = createGitWorktreePort()

  // 未合并 → 拒绝，分支保留。
  await assert.rejects(
    port.deleteMergedBranch({ repoPath: root, branch, targetBranch: 'main' }),
    (error) => {
      assert.equal(error.code, 'branch-not-merged')
      assert.equal(error.status, 409)
      return true
    },
  )
  assert.equal(branchExists(root, branch), true)

  // 目标分支本身永远不能作为删除对象。
  await assert.rejects(
    port.deleteMergedBranch({ repoPath: root, branch: 'main', targetBranch: 'main' }),
    (error) => {
      assert.equal(error.code, 'branch-target-refused')
      return true
    },
  )

  // 用户手工分支（非 central-agent/ 任务分支）不在清理授权范围。
  git(['branch', 'feature/manual'], root)
  await assert.rejects(
    port.deleteMergedBranch({ repoPath: root, branch: 'feature/manual', targetBranch: 'main' }),
    (error) => {
      assert.equal(error.code, 'branch-not-task-branch')
      return true
    },
  )
  assert.equal(branchExists(root, 'feature/manual'), true)

  // 合入后删除 worktree，再删除已合并的任务分支。
  await port.removeWorktree({ repoPath: root, worktreePath, branch })
  mergeIntoMain(root, branch)
  const deleted = await port.deleteMergedBranch({ repoPath: root, branch, targetBranch: 'main' })
  assert.equal(deleted.deleted, true)
  assert.match(deleted.commit, /^[0-9a-f]{40}$/)
  assert.equal(branchExists(root, branch), false)
  assert.equal(branchExists(root, 'feature/manual'), true, '不动其他分支')

  const again = await port.deleteMergedBranch({ repoPath: root, branch, targetBranch: 'main' })
  assert.equal(again.deleted, false)
  assert.equal(again.alreadyAbsent, true, '重复删除分支幂等')
})
