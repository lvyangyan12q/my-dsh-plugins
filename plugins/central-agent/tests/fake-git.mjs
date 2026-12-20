/**
 * 测试用 git 端口与用户动作来源 fake。
 *
 * - `createFakeGit`：记录服务层调用的操作与参数顺序，可脚本化 inspect/ensureWorktree/
 *   summarizeChanges（票 14 的实际差异读取）与 merge（票 15 的合入目标），从不执行真实 git；
 *   实现里没有 stash/commit/copy 端口，因此“自动处理脏基线”无路可走。
 * - `createFakeVerifier`：票 15 合并后的验证端口 fake，可脚本化通过/失败/抛错。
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
    // 票 15：默认合并成功。也可用 mergeResults 队列或 merge 函数逐次脚本化。
    mergeResult: {
      status: 'merged',
      commit: 'merge-commit-1',
      previousCommit: 'target-commit-1',
      summary: ' merge central-agent/task into main',
    },
    mergeResults: null,
    merge: null,
    mergeThrows: null,
    // 票 18：只读合并核查。null / 对象 / 函数三种形态；默认「无法确认」，避免测试误判为已合并。
    inspectMerge: null,
    inspectMergeThrows: null,
    // 票 16：清理前置事实。默认 worktree 存在、干净、分支已合入且目标分支存在。
    inspectWorktreeResult: {
      source: 'git-worktree',
      exists: true,
      registered: true,
      branchExists: true,
      targetBranchExists: true,
      merged: true,
      unmergedCommits: [],
      dirty: false,
      changes: [],
      error: null,
    },
    inspectWorktreeResults: null,
    inspectWorktreeThrows: null,
    removeWorktreeResult: { removed: true, alreadyAbsent: false },
    removeWorktreeResults: null,
    removeWorktreeThrows: null,
    deleteMergedBranchResult: { deleted: true, alreadyAbsent: false, commit: 'branch-commit-1' },
    deleteMergedBranchResults: null,
    deleteMergedBranchThrows: null,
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
    /**
     * 票 15 的合并端口：只「合入目标、检测冲突」，不 push / 不部署 / 不删远程分支。
     * 默认返回成功；测试可用 behavior.mergeResults / behavior.merge / behavior.mergeThrows 脚本化。
     */
    async merge(request) {
      calls.push({ op: 'merge', ...clone(request) })
      if (behavior.mergeThrows) throw behavior.mergeThrows
      if (typeof behavior.merge === 'function') return behavior.merge(request, calls.length - 1)
      const queue = behavior.mergeResults
      if (Array.isArray(queue)) return clone(queue.length > 0 ? queue.shift() : behavior.mergeResult)
      return clone(behavior.mergeResult)
    },
    /**
     * 票 18 的只读合并核查：不写仓库，只返回目标分支实际状态。
     * 默认返回「无法确认」（merged:null），测试用 behavior.inspectMerge 脚本化。
     */
    async inspectMerge(request) {
      calls.push({ op: 'inspectMerge', ...clone(request) })
      if (behavior.inspectMergeThrows) throw behavior.inspectMergeThrows
      if (typeof behavior.inspectMerge === 'function') return behavior.inspectMerge(request, calls.length - 1)
      if (behavior.inspectMerge) return clone(behavior.inspectMerge)
      return {
        supported: true,
        merged: null,
        currentBranch: request.targetBranch ?? null,
        targetHead: null,
        previousTargetHead: request.targetCommit ?? null,
        mergeCommit: null,
        basis: { source: 'fake-git', reason: 'not-scripted' },
      }
    },

    /**
     * 票 16 清理端口：读取 worktree 清理前置事实（是否存在/脏/已合并）。
     * 默认返回干净且已合并；测试可用 behavior.inspectWorktreeResults / inspectWorktreeThrows 脚本化。
     */
    async inspectWorktree(request) {
      calls.push({ op: 'inspectWorktree', ...clone(request) })
      if (behavior.inspectWorktreeThrows) throw behavior.inspectWorktreeThrows
      const queue = behavior.inspectWorktreeResults
      const base = Array.isArray(queue)
        ? clone(queue.length > 0 ? queue.shift() : behavior.inspectWorktreeResult)
        : clone(behavior.inspectWorktreeResult)
      return {
        ...base,
        path: request?.worktreePath ?? base.path ?? null,
        branch: request?.branch ?? base.branch ?? null,
        targetBranch: request?.targetBranch ?? base.targetBranch ?? null,
      }
    },
    /** 票 16：删除任务 worktree（默认成功；可脚本化失败）。 */
    async removeWorktree(request) {
      calls.push({ op: 'removeWorktree', ...clone(request) })
      if (behavior.removeWorktreeThrows) throw behavior.removeWorktreeThrows
      const queue = behavior.removeWorktreeResults
      return clone(Array.isArray(queue) ? (queue.length > 0 ? queue.shift() : { removed: false, alreadyAbsent: true }) : behavior.removeWorktreeResult)
    },
    /** 票 16：删除已合并的本地任务分支（默认成功；可脚本化失败）。 */
    async deleteMergedBranch(request) {
      calls.push({ op: 'deleteMergedBranch', ...clone(request) })
      if (behavior.deleteMergedBranchThrows) throw behavior.deleteMergedBranchThrows
      const queue = behavior.deleteMergedBranchResults
      return clone(
        Array.isArray(queue)
          ? queue.length > 0
            ? queue.shift()
            : { deleted: false, alreadyAbsent: true, commit: null }
          : behavior.deleteMergedBranchResult,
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
 * 票 15 的集成验证端口 fake：合并后重新验证，默认通过。
 * 可用 behavior.result / behavior.verify / behavior.throws 脚本化。
 * @param {{ result?: object, verify?: Function }} [options]
 */
export function createFakeVerifier({
  result = {
    passed: true,
    summary: '集成后验证通过',
    evidence: [{ kind: 'test-run', command: 'node --test', result: 'passed' }],
  },
  verify = null,
} = {}) {
  const calls = []
  const behavior = { result, verify, throws: null }
  return {
    calls,
    behavior,
    async verify(request) {
      calls.push(clone(request))
      if (behavior.throws) throw behavior.throws
      if (typeof behavior.verify === 'function') return behavior.verify(request, calls.length - 1)
      return clone(behavior.result)
    },
  }
}

/**
 * 宿主侧“真实用户动作”注册表 fake。
 * 未注册的 actionId 一律返回 not ok；注册项可绑定 taskId / kind 以防跨任务复用。
 *
 * 两种模式（task-6）：
 * - 默认 `capabilities:false`：legacy 测试路径，仅实现 `resolve`，并显式标记
 *   `legacyTestOnly:true`（生产 resolver 不提供 `resolve`，审核层不会把 host 当 legacy 放行）。
 * - `capabilities:true`：模拟真实 Host 的 `capabilities.consume`：注册时可冻结 binding，
 *   消费要求与请求 binding 精确相等（顺序无关、集合不得子集/超集），单次消费。
 * `onConsume` 钩子用于在“已通过来源校验、尚未标记消费/返回”之间注入并发变化（TOCTOU 用例）。
 */
export function createUserActionResolver({ actor = 'user:test', capabilities = false, onConsume = null } = {}) {
  const actions = new Map()
  const calls = []
  const consumed = new Set()
  const sameSet = (left, right) =>
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((item) => right.includes(item))
  const sameBinding = (left, right) =>
    Boolean(left) &&
    Boolean(right) &&
    left.kind === right.kind &&
    left.taskId === right.taskId &&
    left.planVersion === right.planVersion &&
    left.planDigest === right.planDigest &&
    left.scopeSummary === right.scopeSummary &&
    sameSet(left.workspaces, right.workspaces) &&
    sameSet(left.subtaskIds ?? [], right.subtaskIds ?? [])
  const resolver = {
    actions,
    calls,
    consumedActions: consumed,
    legacyTestOnly: true,
    register(actionId, { taskId = null, kind = 'plan-approval', binding = null, hubSessionId = null } = {}) {
      actions.set(actionId, { actionId, taskId, kind, binding, hubSessionId })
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
  if (capabilities) {
    resolver.capabilities = {
      kinds: ['plan-approval'],
      async consume(request) {
        calls.push({ surface: 'consume', ...clone(request) })
        const found = actions.get(request?.actionId)
        if (!found) return { ok: false, reason: 'unknown-action' }
        if (consumed.has(request.actionId)) return { ok: false, reason: 'already-consumed' }
        if (found.taskId && found.taskId !== request.taskId) return { ok: false, reason: 'task-mismatch' }
        if (found.kind && found.kind !== request.kind) return { ok: false, reason: 'kind-mismatch' }
        if (typeof onConsume === 'function') await onConsume(request)
        const frozen = found.binding ?? request.binding
        if (!sameBinding(frozen, request.binding)) return { ok: false, reason: 'binding-mismatch' }
        consumed.add(request.actionId)
        return {
          ok: true,
          actor,
          binding: clone(frozen),
          consumedAt: new Date().toISOString(),
          // 归属是可信能力单独冻结的字段，不混入业务 binding。
          hubSessionId: found.hubSessionId ?? null,
        }
      },
    }
  }
  return resolver
}
