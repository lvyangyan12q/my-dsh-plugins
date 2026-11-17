/**
 * 测试用 git 端口与用户动作来源 fake。
 *
 * - `createFakeGit`：记录服务层调用的操作与参数顺序，可脚本化 inspect/ensureWorktree，
 *   从不执行真实 git；实现里没有 stash/commit/copy 端口，因此“自动处理脏基线”无路可走。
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
  }
  return {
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
