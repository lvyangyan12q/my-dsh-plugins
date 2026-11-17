/**
 * 测试用 git 端口与用户动作来源 fake。
 *
 * - `createFakeGit`：记录服务层调用的操作与参数顺序，可脚本化 inspect/ensureWorktree/
 *   summarizeChanges（票 14 的实际差异读取），从不执行真实 git；实现里没有
 *   stash/commit/copy 端口，因此“自动处理脏基线”无路可走。
 * - `createUserActionResolver`：模拟宿主记录的真实用户动作注册表；只有注册过的
 *   actionId 才算批准来源，模型文本无法伪造。
 */
const clone = (value) => structuredClone(value)

export function createFakeGit({
  isGit = true,
  root = null,
  branch = 'main',
  headCommit = 'base-commit-1',
  dirty = false,
  changes = [],
  withSummarize = true,
} = {}) {
  const calls = []
  const behavior = {
    isGit,
    root,
    branch,
    headCommit,
    dirty,
    changes,
    inspectThrows: null,
    ensureThrows: null,
    ensureResult: null,
    summarizeThrows: null,
    // null = 端口存在但读取失败；对象 = 实际差异摘要。
    changesSummary: {
      source: 'git-diff',
      baseCommit: 'base-commit-1',
      headCommit: 'impl-commit-1',
      files: [{ path: 'src/index.js', status: 'modified', additions: 2, deletions: 1 }],
      summary: ' src/index.js | 3 ++-',
    },
  }
  const port = {
    calls,
    behavior,
    /** 服务层实际调用过的操作名（按顺序）。 */
    operations() {
      return calls.map((call) => call.op)
    },
    async inspect(repoPath) {
      calls.push({ op: 'inspect', repoPath })
      if (behavior.inspectThrows) throw behavior.inspectThrows
      return {
        isGit: behavior.isGit,
        root: behavior.root ?? repoPath,
        branch: behavior.branch,
        headCommit: behavior.headCommit,
        dirty: behavior.dirty,
        changes: clone(behavior.changes),
      }
    },
    async ensureWorktree(request) {
      calls.push({ op: 'ensureWorktree', ...clone(request) })
      if (behavior.ensureThrows) throw behavior.ensureThrows
      return (
        behavior.ensureResult ?? {
          created: true,
          reused: false,
          path: request.worktreePath,
          branch: request.branch,
          baseCommit: request.baseCommit,
        }
      )
    },
  }
  if (withSummarize) {
    port.summarizeChanges = async (request) => {
      calls.push({ op: 'summarizeChanges', ...clone(request) })
      if (behavior.summarizeThrows) throw behavior.summarizeThrows
      if (behavior.changesSummary === null) {
        return { status: 'unavailable', code: 'change-set-read-failed', message: '伪造：读取实际差异失败' }
      }
      return clone(behavior.changesSummary)
    }
  }
  return port
}

/**
 * 宿主侧“真实用户动作”注册表 fake。
 * 未注册的 actionId 一律返回 not ok；注册项可绑定 taskId / kind 以防跨任务复用。
 */
export function createUserActionResolver({ actor = 'user:test' } = {}) {
  const actions = new Map()
  const calls = []
  return {
    actions,
    calls,
    register(actionId, { taskId = null, kind = 'plan-approval' } = {}) {
      actions.set(actionId, { actionId, taskId, kind })
      return actionId
    },
    async resolve(request) {
      calls.push(clone(request))
      const found = actions.get(request?.actionId)
      if (!found) return { ok: false, reason: 'unknown-action' }
      if (found.taskId && found.taskId !== request.taskId) return { ok: false, reason: 'task-mismatch' }
      if (found.kind && found.kind !== request.kind) return { ok: false, reason: 'kind-mismatch' }
      return { ok: true, actor, actionId: request.actionId }
    },
  }
}
