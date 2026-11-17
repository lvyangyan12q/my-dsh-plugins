/**
 * 任务 worktree：计划（纯函数）与真实 git 端口。
 *
 * 只暴露两个操作，服务层无法“顺手”执行 stash / commit / copy：
 * - `inspect(repoPath)`：确认仓库身份、当前分支、基线提交与未提交修改（只读）。
 * - `ensureWorktree({repoPath, worktreePath, branch, baseCommit})`：创建或复用任务 worktree
 *   与分支（`git worktree add`）。只有在 git 命令成功且回读确认后才返回 created:true。
 *
 * 命令通过注入的 `runGit(args, {cwd})` 执行；参数以数组传递，不经 shell。
 */
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { HubError } from './errors.js'
import { pathKey } from './workspace.js'

const execFileAsync = promisify(execFile)

const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const requestPath = (value) => (typeof value === 'string' ? value : '')

export const WORKTREE_BRANCH_PREFIX = 'central-agent'

/** 任务专属分支名：`central-agent/<taskId>`（taskId 已由本站生成，仍做字符收敛）。 */
export function worktreeBranchName(taskId) {
  const safe = String(taskId ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (safe === '') throw new HubError('worktree-branch-invalid', '无法由任务 ID 生成合法分支名', { status: 500 })
  return `${WORKTREE_BRANCH_PREFIX}/${safe}`
}

/**
 * 计算任务 worktree 的落点与基线。非 Git 工作区在这里被拒绝（首版只分析）。
 * @param {{ worktreeRoot?: string | null, taskId: string, repo: object }} input
 */
export function planTaskWorktree({ worktreeRoot, taskId, repo }) {
  if (typeof worktreeRoot !== 'string' || worktreeRoot.trim() === '') {
    throw new HubError('worktree-root-missing', '未配置任务 worktree 父目录（worktreeRoot），不能进入实施', {
      status: 500,
    })
  }
  if (!repo || repo.isGit !== true) {
    throw new HubError('workspace-not-git', '工作区不是 Git 仓库，首版不进入实施；仍可继续只读分析', {
      status: 422,
      details: { workspace: repo?.root ?? null },
    })
  }
  if (typeof repo.headCommit !== 'string' || repo.headCommit.trim() === '') {
    throw new HubError('git-baseline-missing', '无法确认仓库基线提交，不能进入实施', {
      status: 409,
      details: { workspace: repo.root ?? null, branch: repo.branch ?? null },
    })
  }
  return {
    repoPath: repo.root,
    repoBranch: repo.branch ?? null,
    baseCommit: repo.headCommit.trim(),
    worktreePath: join(worktreeRoot.trim(), String(taskId)),
    branch: worktreeBranchName(taskId),
  }
}

async function defaultRunGit(args, { cwd } = {}) {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
    encoding: 'utf8',
  })
  return stdout
}

/** 路径比较键：兼容 git 输出的 `/` 与本地 `\`、大小写与相对写法。 */
function canonicalPathKey(value) {
  return pathKey(resolve(String(value)))
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
}

function parseWorktreeList(text) {  const entries = []
  let current = null
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (line.trim() === '') {
      if (current) entries.push(current)
      current = null
      continue
    }
    const space = line.indexOf(' ')
    if (space < 0) {
      if (line === 'bare') entries.push({ path: null, bare: true })
      continue
    }
    const key = line.slice(0, space)
    const value = line.slice(space + 1)
    if (key === 'worktree') {
      if (current) entries.push(current)
      current = { path: value }
    } else if (current) {
      if (key === 'HEAD') current.head = value
      if (key === 'branch') current.branch = value
      if (key === 'detached') current.detached = true
      if (key === 'locked') current.locked = true
      if (key === 'prunable') current.prunable = true
    }
  }
  if (current) entries.push(current)
  return entries
}

/**
 * 真实 git 端口。测试通过注入 `runGit` 断言参数，或用临时仓库验证行为；
 * 实现本身从不触碰原工作区的未提交修改。
 *
 * 除 worktree 生命周期外，`summarizeChanges` 为票 14 的实施审查提供**实际差异**输入；
 * 它只执行只读 git 命令（rev-parse / diff / status），不写仓库。
 * 票 15 的 `merge` 把任务分支合入已检出的目标分支：只做本地合并/冲突检测，
 * **不 push、不部署、不删除远程分支**；冲突时记录冲突文件并撤销本次合并。
 * @param {{ runGit?: (args: string[], options?: {cwd?: string}) => Promise<string> }} [options]
 */
export function createGitWorktreePort({ runGit = defaultRunGit } = {}) {
  async function listWorktrees(repoPath) {
    const stdout = await runGit(['worktree', 'list', '--porcelain'], { cwd: repoPath })
    return parseWorktreeList(stdout)
  }

  async function branchExists(repoPath, branch) {
    try {
      await runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repoPath })
      return true
    } catch {
      return false
    }
  }

  return {
    async inspect(repoPath) {
      let root
      try {
        const inside = (await runGit(['rev-parse', '--is-inside-work-tree'], { cwd: repoPath })).trim()
        if (inside !== 'true') return notGit(repoPath)
        root = (await runGit(['rev-parse', '--show-toplevel'], { cwd: repoPath })).trim()
      } catch {
        return notGit(repoPath)
      }
      const branchRaw = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoPath })).trim()
      const headCommit = (await runGit(['rev-parse', 'HEAD'], { cwd: repoPath })).trim()
      const porcelain = await runGit(['status', '--porcelain'], { cwd: repoPath })
      const changes = String(porcelain)
        .split(/\r?\n/)
        .filter((line) => line.trim() !== '')
        .map((line) => ({
          status: line.slice(0, 2).trim() || line.slice(0, 2),
          path: line.slice(3).trim(),
        }))
      return {
        isGit: true,
        root,
        branch: branchRaw === 'HEAD' ? null : branchRaw,
        headCommit,
        dirty: changes.length > 0,
        changes,
      }
    },

    async ensureWorktree({ repoPath, worktreePath, branch, baseCommit }) {
      const entries = await listWorktrees(repoPath)
      const existing = entries.find(
        (entry) => entry.path && canonicalPathKey(entry.path) === canonicalPathKey(worktreePath),
      )
      if (existing) {
        const existingBranch = existing.branch ? existing.branch.replace(/^refs\/heads\//, '') : null
        if (existingBranch && existingBranch !== branch) {
          throw new HubError('worktree-branch-mismatch', `该 worktree 已绑定其他分支：${existingBranch}`, {
            status: 409,
            details: { worktreePath, expectedBranch: branch, actualBranch: existingBranch },
          })
        }
        return {
          created: false,
          reused: true,
          path: worktreePath,
          branch: existingBranch ?? branch,
          baseCommit: existing.head ?? baseCommit,
        }
      }

      // 创建父目录是 worktree 路径的准备，不是被分析工作区的修改。
      await mkdir(dirname(worktreePath), { recursive: true })
      const hasBranch = await branchExists(repoPath, branch)
      try {
        if (hasBranch) {
          await runGit(['worktree', 'add', worktreePath, branch], { cwd: repoPath })
        } else {
          await runGit(['worktree', 'add', '-b', branch, worktreePath, baseCommit], { cwd: repoPath })
        }
      } catch (error) {
        throw new HubError('worktree-create-failed', `git worktree add 失败：${String(error?.message ?? error)}`, {
          status: 500,
          details: { worktreePath, branch, baseCommit },
        })
      }

      // 回读确认：没有出现在 worktree 列表里就不承认“已创建”。
      const after = await listWorktrees(repoPath)
      const registered = after.find(
        (entry) => entry.path && canonicalPathKey(entry.path) === canonicalPathKey(worktreePath),
      )
      if (!registered) {
        throw new HubError('worktree-create-failed', 'worktree 命令返回成功但未在 git worktree 列表中确认', {
          status: 500,
          details: { worktreePath, branch, baseCommit },
        })
      }
      return {
        created: true,
        reused: false,
        path: worktreePath,
        branch,
        baseCommit: registered.head ?? baseCommit,
      }
    },

    /**
     * 把任务分支合入目标分支（票 15）。只在目标分支已检出、目标提交匹配、目标工作区
     * 干净时执行；冲突时先记录冲突文件，再撤销**本次**合并（不撤销已完成合并、
     * 不 push、不删除远程分支），目标分支停在合入前提交。
     * @param {{ repoPath?: string | null, targetBranch?: string | null, targetCommit?: string | null,
     *   sourceBranch?: string | null }} request
     */
    async merge({ repoPath = null, targetBranch = null, targetCommit = null, sourceBranch = null } = {}) {
      const cwd = nonEmpty(requestPath(repoPath)) ? String(repoPath).trim() : ''
      const target = nonEmpty(targetBranch) ? String(targetBranch).trim() : ''
      const source = nonEmpty(sourceBranch) ? String(sourceBranch).trim() : ''
      if (cwd === '' || target === '' || source === '') {
        throw new HubError('merge-request-invalid', '合并需要仓库路径、目标分支与来源分支', {
          status: 400,
          details: { repoPath: repoPath ?? null, targetBranch: targetBranch ?? null, sourceBranch: sourceBranch ?? null },
        })
      }

      const currentBranch = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })).trim()
      if (currentBranch !== target) {
        throw new HubError(
          'integration-target-not-checked-out',
          `仓库当前检出 ${currentBranch}，不是集成目标分支 ${target}；不猜测合并落点`,
          { status: 409, details: { currentBranch, targetBranch: target } },
        )
      }
      const targetHead = (await runGit(['rev-parse', 'HEAD'], { cwd })).trim()
      if (nonEmpty(targetCommit)) {
        const approved = String(targetCommit).trim()
        if (approved !== targetHead) {
          throw new HubError('integration-target-moved', '目标分支已从批准时绑定的提交移动；需要重新批准', {
            status: 409,
            details: { approvedTargetCommit: approved, currentTargetCommit: targetHead },
          })
        }
      }
      const porcelain = (await runGit(['status', '--porcelain'], { cwd })).trim()
      if (porcelain !== '') {
        throw new HubError('integration-target-dirty', '目标分支工作区有未提交修改；不合并，等待用户决定', {
          status: 409,
          details: { changes: porcelain.split(/\r?\n/).slice(0, 20) },
        })
      }

      const identity = ['-c', 'user.name=dsh-central-agent', '-c', 'user.email=central-agent@localhost']
      let failure = null
      try {
        await runGit([...identity, 'merge', '--no-ff', '--no-edit', source], { cwd })
      } catch (error) {
        failure = error
      }
      if (failure) {
        let conflicts = []
        try {
          const listed = await runGit(['-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=U'], { cwd })
          conflicts = String(listed)
            .split(/\r?\n/)
            .filter((line) => line.trim() !== '')
            .map((line) => ({ path: line.trim().replace(/\\/g, '/') }))
        } catch {
          conflicts = []
        }
        // 冲突证据先取出，再撤销本次失败的合并；已完成的合并与来源分支都不动。
        try {
          await runGit(['merge', '--abort'], { cwd })
        } catch {
          // 没有可撤销的合并状态时忽略；目标分支停在合入前提交。
        }
        if (conflicts.length > 0) {
          return {
            status: 'conflict',
            conflicts,
            previousCommit: targetHead,
            targetCommit: targetHead,
            message: `合入 ${source} 到 ${target} 产生 ${conflicts.length} 处冲突`,
          }
        }
        return {
          status: 'failed',
          conflicts: [],
          previousCommit: targetHead,
          targetCommit: targetHead,
          message: `合并 ${source} 到 ${target} 失败：${String(failure?.message ?? failure).trim().slice(0, 1000)}`,
        }
      }

      const commit = (await runGit(['rev-parse', 'HEAD'], { cwd })).trim()
      let summary = null
      try {
        const stat = String(
          await runGit(['-c', 'core.quotepath=false', 'show', '--stat', '--format=%s', '--no-color', commit], { cwd }),
        ).trim()
        summary = stat.length > 6000 ? `${stat.slice(0, 6000)}…` : stat
      } catch {
        summary = null
      }
      return {
        status: 'merged',
        commit,
        previousCommit: targetHead,
        targetCommit: commit,
        summary,
      }
    },

    /**
     * 只读核查一次合并是否已落到目标分支（票 18 执行对账）。
     *
     * 与 `merge` 的区别：**不写仓库**，只读目标分支引用并判断来源是否已包含在目标历史中。
     * 判定口径（fail closed）：
     * - 目标分支仍停在批准时绑定的提交（`targetCommit`）→ `merged:false`（确认未发生）；
     * - 来源分支已是目标分支的祖先 → `merged:true` + `mergeCommit`；
     * - 其他情况（目标已移动但无法把来源并入历史）→ `merged:null`（无法确认，不重放）。
     * @param {{ repoPath?: string | null, targetBranch?: string | null, targetCommit?: string | null,
     *   sourceBranch?: string | null, sourceCommit?: string | null }} request
     */
    async inspectMerge({ repoPath = null, targetBranch = null, targetCommit = null, sourceBranch = null } = {}) {
      const cwd = nonEmpty(requestPath(repoPath)) ? String(repoPath).trim() : ''
      const target = nonEmpty(targetBranch) ? String(targetBranch).trim() : ''
      const source = nonEmpty(sourceBranch) ? String(sourceBranch).trim() : ''
      if (cwd === '' || target === '') {
        throw new HubError('merge-inspection-invalid', '合并核查需要仓库路径与目标分支', {
          status: 400,
          details: { repoPath: repoPath ?? null, targetBranch: targetBranch ?? null },
        })
      }
      const currentBranch = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })).trim()
      let targetHead = null
      try {
        targetHead = (await runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${target}`], { cwd })).trim()
      } catch {
        targetHead = null
      }
      if (targetHead === null || targetHead === '') {
        return {
          supported: true,
          currentBranch,
          targetHead: null,
          previousTargetHead: nonEmpty(targetCommit) ? String(targetCommit).trim() : null,
          mergeCommit: null,
          merged: null,
          basis: { source: 'git-ref', reason: 'target-branch-missing' },
        }
      }
      const approvedTarget = nonEmpty(targetCommit) ? String(targetCommit).trim() : null
      if (approvedTarget !== null && approvedTarget === targetHead) {
        return {
          supported: true,
          currentBranch,
          targetHead,
          previousTargetHead: approvedTarget,
          mergeCommit: null,
          merged: false,
          basis: { source: 'git-ref', reason: 'target-unchanged' },
        }
      }
      let sourceMerged = null
      if (source !== '') {
        try {
          await runGit(['merge-base', '--is-ancestor', source, targetHead], { cwd })
          sourceMerged = true
        } catch {
          sourceMerged = null
        }
      }
      return {
        supported: true,
        currentBranch,
        targetHead,
        previousTargetHead: approvedTarget,
        mergeCommit: sourceMerged === true ? targetHead : null,
        merged: sourceMerged === true ? true : null,
        basis: {
          source: 'git-ref',
          reason: sourceMerged === true ? 'source-ancestor-of-target' : 'target-moved-source-not-found',
        },
      }
    },

    /**
     * 读取任务 worktree 相对基线的实际差异（只读）：已跟踪改动 + 未跟踪文件。
     * 审查会话拿它作为客观验证输入，而不是只读执行者总结。
     * @param {{ repoPath?: string | null, worktreePath?: string | null, baseCommit?: string | null }} request
     */
    async summarizeChanges({ repoPath = null, worktreePath = null, baseCommit = null } = {}) {
      const cwd = typeof worktreePath === 'string' && worktreePath.trim() !== '' ? worktreePath.trim() : repoPath
      if (!cwd) throw new HubError('change-set-path-missing', '读取实际差异需要 worktree 或仓库路径', { status: 500 })
      if (typeof baseCommit !== 'string' || baseCommit.trim() === '') {
        throw new HubError('git-baseline-missing', '读取实际差异需要基线提交', { status: 409 })
      }
      const base = baseCommit.trim()
      const quotePathOff = ['-c', 'core.quotepath=false']
      let headCommit = null
      try {
        headCommit = (await runGit(['rev-parse', 'HEAD'], { cwd })).trim() || null
      } catch {
        headCommit = null
      }

      const files = new Map()
      const numstat = await runGit([...quotePathOff, 'diff', '--numstat', base, '--'], { cwd })
      for (const line of String(numstat).split(/\r?\n/)) {
        if (line.trim() === '') continue
        const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
        if (!match) continue
        const path = match[3].replace(/\\/g, '/').trim()
        if (path === '') continue
        files.set(path, {
          path,
          status: 'modified',
          additions: match[1] === '-' ? null : Number(match[1]),
          deletions: match[2] === '-' ? null : Number(match[2]),
        })
      }

      const porcelain = await runGit([...quotePathOff, 'status', '--porcelain', '--untracked-files=all'], { cwd })
      for (const line of String(porcelain).split(/\r?\n/)) {
        if (line.trim() === '') continue
        const code = line.slice(0, 2)
        const path = line.slice(2).trim().replace(/\\/g, '/')
        if (path === '') continue
        if (code === '??') {
          if (!files.has(path)) {
            files.set(path, { path, status: 'added', additions: null, deletions: null })
          }
          continue
        }
        const existing = files.get(path)
        if (existing) {
          existing.status = code.includes('D') ? 'deleted' : code.includes('A') ? 'added' : existing.status
        } else {
          files.set(path, {
            path,
            status: code.includes('D') ? 'deleted' : code.includes('A') ? 'added' : 'modified',
            additions: null,
            deletions: null,
          })
        }
      }

      const stat = await runGit([...quotePathOff, 'diff', '--stat', base, '--'], { cwd })
      const summary = String(stat).trim()
      return {
        source: 'git-diff',
        baseCommit: base,
        headCommit,
        files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
        summary: summary.length > 6000 ? `${summary.slice(0, 6000)}…` : summary,
      }
    },
  }
}

function notGit(repoPath) {
  return { isGit: false, root: repoPath, branch: null, headCommit: null, dirty: false, changes: [] }
}
