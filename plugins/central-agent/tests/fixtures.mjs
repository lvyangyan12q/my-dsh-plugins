/**
 * 共享测试夹具：真实 git 临时仓库与临时知识 Vault。
 *
 * 这些 helper 原先在多个测试文件里逐份复制（git 端口类测试 ×5、知识测试 ×6）；
 * 抽到这里后各测试文件只保留自己的样例内容，临时目录/清理/提交逻辑只有一份。
 * 只在系统临时目录里操作，绝不触碰本仓库或真实工作区/Vault。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/** 统一 git 提交身份：避免依赖运行环境的全局 git 配置。 */
export const GIT_IDENTITY = Object.freeze([
  '-c',
  'user.name=CentralAgentTest',
  '-c',
  'user.email=ca-test@example.com',
])

/** 环境是否可用 git；不可用时真实 git 测试应 `t.skip`，不是假装通过。 */
export function gitAvailable() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

/** 在指定目录执行 git 命令并返回 stdout；失败抛错（测试用，不吞异常）。 */
export function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

/** `git add .` + 用统一身份提交（测试仓库的简单提交入口）。 */
export function commitAll(root, message) {
  git(['add', '.'], root)
  git([...GIT_IDENTITY, 'commit', '-m', message], root)
}

/**
 * 创建临时 git 仓库并做一次基线提交。
 * @param {{ after: Function }} t node:test 上下文（用于清理）
 * @param {{ prefix?: string, branch?: string, baseFile?: string, baseContent?: string, baseMessage?: string }} [options]
 * @returns {string} 仓库根目录
 */
export function makeRepo(
  t,
  {
    prefix = 'ca-git-repo-',
    branch = 'main',
    baseFile = 'README.md',
    baseContent = 'line-1\nline-2\nline-3\n',
    baseMessage = 'base commit',
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(['init', '-b', branch], root)
  writeFileSync(join(root, baseFile), baseContent)
  commitAll(root, baseMessage)
  return root
}

/**
 * 用 `相对路径 → 内容` 映射创建临时知识 Vault（自动建父目录、注册清理）。
 * @param {{ after: Function }} t node:test 上下文
 * @param {Record<string, string>} files 相对路径 → 文件内容
 * @param {{ prefix?: string }} [options]
 * @returns {string} Vault 根目录
 */
export function createVault(t, files, { prefix = 'ca-vault-' } = {}) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, relative)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, 'utf8')
  }
  return root
}
