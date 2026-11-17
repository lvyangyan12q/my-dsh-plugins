/**
 * 接缝：真实 git 合并端口（`createGitWorktreePort().merge`，票 15）。
 *
 * 在**临时 git 仓库**上验证：把任务分支合入目标分支、检测冲突、目标分支/提交绑定、
 * 拒绝在非目标分支或有未提交修改的目标上合并。绝不操作本仓库或其他真实工作区。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  const root = mkdtempSync(join(tmpdir(), 'ca-merge-repo-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(['init', '-b', 'main'], root)
  writeFileSync(join(root, 'README.md'), 'line-1\nline-2\nline-3\n')
  commitAll(root, 'base commit')
  return root
}

/**
 * 在临时容器里创建任务分支 worktree 并提交一次改动。
 * @returns {{ worktreePath: string, branch: string }}
 */
function makeTaskBranch(t, root, { branch, file = 'README.md', content }) {
  const container = mkdtempSync(join(tmpdir(), 'ca-merge-worktree-'))
  t.after(() => rmSync(container, { recursive: true, force: true }))
  const worktreePath = join(container, 'task')
  git(['worktree', 'add', '-b', branch, worktreePath, 'HEAD'], root)
  writeFileSync(join(worktreePath, file), content)
  commitAll(worktreePath, `change on ${branch}`)
  return { worktreePath, branch }
}

test('真实 git 合并：任务分支合入目标分支，返回合入提交且目标工作区干净', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实合并端口测试')
  const root = makeRepo(t)
  const base = git(['rev-parse', 'HEAD'], root).trim()
  const { branch } = makeTaskBranch(t, root, { branch: 'central-agent/task-merge', content: 'line-1\nline-2\nline-3\nline-4\n' })
  const port = createGitWorktreePort()

  const result = await port.merge({
    repoPath: root,
    targetBranch: 'main',
    targetCommit: base,
    sourceBranch: branch,
  })

  assert.equal(result.status, 'merged')
  assert.match(result.commit, /^[0-9a-f]{40}$/)
  assert.equal(result.previousCommit, base)
  assert.equal(git(['rev-parse', 'HEAD'], root).trim(), result.commit, '目标分支 HEAD 前移到合入提交')
  assert.match(git(['log', '-1', '--pretty=%s'], root), /^Merge branch 'central-agent\/task-merge'/)
  assert.match(git(['log', '-1', '--pretty=%s', 'HEAD^2'], root), /change on central-agent\/task-merge/)
  assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /line-4/, '工作区已包含任务分支改动')
  assert.equal(git(['status', '--porcelain'], root), '', '合入后目标工作区干净')
  assert.match(git(['rev-parse', '--verify', `refs/heads/${branch}`], root), /^[0-9a-f]{40}/m, '来源分支保留')
  assert.match(result.summary ?? '', /README\.md/)
})

test('真实 git 合并冲突：返回冲突文件并撤销本次合并，目标分支停在合入前提交', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实合并端口测试')
  const root = makeRepo(t)
  const base = git(['rev-parse', 'HEAD'], root).trim()
  const { branch } = makeTaskBranch(t, root, { branch: 'central-agent/task-conflict', content: 'changed-by-task\nline-2\nline-3\n' })
  // 目标分支也修改同一行 → 冲突。
  writeFileSync(join(root, 'README.md'), 'changed-by-main\nline-2\nline-3\n')
  commitAll(root, 'main change')
  const mainHead = git(['rev-parse', 'HEAD'], root).trim()
  const port = createGitWorktreePort()

  const result = await port.merge({
    repoPath: root,
    targetBranch: 'main',
    targetCommit: mainHead,
    sourceBranch: branch,
  })

  assert.equal(result.status, 'conflict')
  assert.deepEqual(result.conflicts.map((item) => item.path), ['README.md'])
  assert.equal(git(['rev-parse', 'HEAD'], root).trim(), mainHead, '冲突不得推进目标分支')
  assert.equal(git(['status', '--porcelain'], root), '', '冲突合并被撤销，目标工作区保持干净')
  assert.match(git(['rev-parse', '--verify', `refs/heads/${branch}`], root), /^[0-9a-f]{40}/m, '来源分支不被删除')
  assert.notEqual(mainHead, base)
})

test('真实 git 合并：目标分支未检出时拒绝，不猜测合并落点', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实合并端口测试')
  const root = makeRepo(t)
  const { branch } = makeTaskBranch(t, root, { branch: 'central-agent/task-wrong-target', content: 'line-1\nline-2\nchanged\n' })
  git(['branch', 'release'], root)
  const port = createGitWorktreePort()

  await assert.rejects(
    port.merge({ repoPath: root, targetBranch: 'release', sourceBranch: branch }),
    (error) => {
      assert.equal(error.code, 'integration-target-not-checked-out')
      assert.equal(error.status, 409)
      return true
    },
  )
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], root).trim(), 'main')
})

test('真实 git 合并：目标提交绑定不一致或有未提交修改时拒绝合并', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实合并端口测试')
  const root = makeRepo(t)
  const { branch } = makeTaskBranch(t, root, { branch: 'central-agent/task-target-bind', content: 'line-1\nline-2\nline-3\nnew\n' })
  const port = createGitWorktreePort()
  const head = git(['rev-parse', 'HEAD'], root).trim()

  await assert.rejects(
    port.merge({ repoPath: root, targetBranch: 'main', targetCommit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', sourceBranch: branch }),
    (error) => {
      assert.equal(error.code, 'integration-target-moved')
      assert.equal(error.status, 409)
      return true
    },
  )

  writeFileSync(join(root, 'README.md'), 'dirty\n')
  await assert.rejects(
    port.merge({ repoPath: root, targetBranch: 'main', targetCommit: head, sourceBranch: branch }),
    (error) => {
      assert.equal(error.code, 'integration-target-dirty')
      assert.equal(error.status, 409)
      return true
    },
  )
  assert.equal(git(['rev-parse', 'HEAD'], root).trim(), head, '拒绝时目标分支不动')
})
