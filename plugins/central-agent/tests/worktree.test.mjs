/**
 * 接缝：真实 git worktree 端口（`createGitWorktreePort`）。
 *
 * 在**临时 git 仓库**上验证 `git worktree add` 的真实行为：确认仓库身份/分支/基线提交、
 * 创建任务 worktree、复用已有 worktree、识别未提交修改、失败不返回 created:true。
 * 绝不操作本仓库或其他真实 worktree。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
}

function makeRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'ca-real-repo-'))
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

test('真实 git：inspect 确认仓库身份/分支/基线提交，并识别未提交修改', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实 worktree 端口测试')
  const root = makeRepo(t)
  const port = createGitWorktreePort()

  const clean = await port.inspect(root)
  assert.equal(clean.isGit, true)
  assert.equal(clean.root.replace(/\\/g, '/'), root.replace(/\\/g, '/'))
  assert.equal(clean.branch, 'main')
  assert.match(clean.headCommit, /^[0-9a-f]{40}$/)
  assert.equal(clean.dirty, false)
  assert.deepEqual(clean.changes, [])

  writeFileSync(join(root, 'README.md'), '# demo changed\n')
  const dirty = await port.inspect(root)
  assert.equal(dirty.dirty, true)
  assert.deepEqual(
    dirty.changes.map((change) => change.path),
    ['README.md'],
  )

  const notRepo = mkdtempSync(join(tmpdir(), 'ca-not-git-'))
  t.after(() => rmSync(notRepo, { recursive: true, force: true }))
  const plain = await port.inspect(notRepo)
  assert.equal(plain.isGit, false)
})

test('真实 git：创建任务 worktree 与分支，再次调用复用而不是重建', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实 worktree 端口测试')
  const root = makeRepo(t)
  const container = mkdtempSync(join(tmpdir(), 'ca-worktree-container-'))
  t.after(() => rmSync(container, { recursive: true, force: true }))
  const port = createGitWorktreePort()
  const repo = await port.inspect(root)
  const worktreePath = join(container, 'task-worktree')
  const branch = 'central-agent/task-real'

  const ensured = await port.ensureWorktree({
    repoPath: root,
    worktreePath,
    branch,
    baseCommit: repo.headCommit,
  })

  assert.equal(ensured.created, true)
  assert.equal(ensured.reused, false)
  assert.equal(ensured.path, worktreePath)
  assert.equal(ensured.branch, branch)
  assert.equal(ensured.baseCommit, repo.headCommit)
  assert.ok(existsSync(join(worktreePath, 'README.md')), 'worktree 中应检出基线文件')
  // 分支确实由 git 创建，且 worktree 已登记。
  assert.match(git(['rev-parse', '--verify', `refs/heads/${branch}`], root), /^[0-9a-f]{40}/m)
  assert.match(git(['worktree', 'list', '--porcelain'], root), /central-agent\/task-real/)

  const reused = await port.ensureWorktree({
    repoPath: root,
    worktreePath,
    branch,
    baseCommit: repo.headCommit,
  })
  assert.equal(reused.created, false)
  assert.equal(reused.reused, true)
  assert.equal(reused.branch, branch)
})

test('真实 git：summarizeChanges 读取实际差异与未跟踪文件，不改动原仓库', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实 worktree 端口测试')
  const root = makeRepo(t)
  const container = mkdtempSync(join(tmpdir(), 'ca-diff-container-'))
  t.after(() => rmSync(container, { recursive: true, force: true }))
  const port = createGitWorktreePort()
  const repo = await port.inspect(root)
  const worktreePath = join(container, 'diff-worktree')
  await port.ensureWorktree({
    repoPath: root,
    worktreePath,
    branch: 'central-agent/diff-real',
    baseCommit: repo.headCommit,
  })

  writeFileSync(join(worktreePath, 'README.md'), '# demo changed\nsecond line\n')
  writeFileSync(join(worktreePath, 'NEW.md'), 'new file\n')
  const summary = await port.summarizeChanges({
    repoPath: root,
    worktreePath,
    baseCommit: repo.headCommit,
  })

  assert.equal(summary.source, 'git-diff')
  assert.equal(summary.baseCommit, repo.headCommit)
  assert.deepEqual(
    summary.files.map((file) => file.path),
    ['NEW.md', 'README.md'],
  )
  const readme = summary.files.find((file) => file.path === 'README.md')
  assert.equal(readme.status, 'modified')
  assert.ok(readme.additions >= 1)
  assert.match(summary.summary, /README\.md/)
  // 读取差异是只读操作：原仓库工作区仍干净。
  assert.equal(git(['status', '--porcelain'], root), '')
})

test('真实 git：worktree 命令失败时不返回 created:true', async (t) => {
  if (!gitAvailable()) return t.skip('环境没有 git，跳过真实 worktree 端口测试')
  const root = makeRepo(t)
  const port = createGitWorktreePort()
  const container = mkdtempSync(join(tmpdir(), 'ca-worktree-fail-'))
  t.after(() => rmSync(container, { recursive: true, force: true }))
  const repo = await port.inspect(root)

  await assert.rejects(
    port.ensureWorktree({
      repoPath: root,
      worktreePath: join(container, 'bad-worktree'),
      branch: 'bad..branch',
      baseCommit: repo.headCommit,
    }),
    (error) => {
      assert.equal(error.code, 'worktree-create-failed')
      return true
    },
  )
  assert.equal(existsSync(join(container, 'bad-worktree', 'README.md')), false)
})
