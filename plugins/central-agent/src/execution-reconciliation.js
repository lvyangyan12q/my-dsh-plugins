/**
 * 执行/集成中断后的对账与副作用核查（票 18，执行契约 §6/§11）。
 *
 * 定位：只做**执行/集成侧**的对账。换会话恢复包（票 11）与输入投递恢复（票 17）
 * 的语义不变；本模块不重投消息、不重建中枢会话、不改批准。
 *
 * 原则（先核查、再续接，不盲目重放）：
 * 1. 对每个未完成（`dispatching` / `running` / `processing` / `stopping`）的执行尝试与
 *    在途集成，只读核查真实状态：宿主会话是否存活、回合是否结束、worktree/提交是否变化、
 *    后台任务是否收敛、目标分支是否已合入；
 * 2. 结果不明的动作**不自动重复执行**：不重复合并、不重复提交、不重放提示、不重建会话、
 *    不自动重试失败集成；确认「已发生」的只补记事实（合并已落盘则补记并续跑合并后验证），
 *    确认「未发生」的标记失败并交用户决定，无法确认的进入 `needs_attention` 并写明依据；
 * 3. 旧执行尝试（旧停止代次 / 已被同类更新的尝试取代 / 任务已终结）的迟到结果只进历史：
 *    对账把这类尝试标为 `superseded` 并写历史，之后的迟到回合结束由既有守卫拒绝，
 *    不覆盖任务状态、不重复触发审查或复盘；
 * 4. 每次对账产出可查询报告（`state.reconciliation.latest`），并写入任务视图与恢复包；
 *    `capabilities.crashReconciliation = true`。
 *
 * 崩溃窗口本身无法从进程内状态区分「正在派发」与「崩溃残留」：`reconcile({source:'startup'})`
 * 表示这是重启后的首次对账（会处理 `dispatching` 尝试）；`source:'manual'`（显式调用）会跳过
 * `dispatching` 尝试，避免与仍在进行的派发竞争。
 */
import { nonEmptyString } from './util/strings.js'
import { appendHistory } from './history.js'
import { isAttemptEpochCurrent, isStopFenced } from './stop-epoch.js'
import { normalizeMergeResult } from './integration-service.js'

export const EXECUTION_RECONCILIATION_VERSION = 1

/** 对账判定的处置类型。 */
export const RECONCILIATION_DISPOSITIONS = Object.freeze([
  'verified',
  'resumed',
  'waiting',
  'needs_attention',
  'isolated',
  'skipped',
])

/** 未完成的执行尝试状态（`stopping` 由停止流程拥有，对账只读证据）。 */
export const OPEN_ATTEMPT_STATUSES = Object.freeze(['dispatching', 'running', 'processing', 'stopping'])

const ATTEMPT_KIND_SCOPE = new Set(['analysis', 'implementation', 'review'])
const IN_FLIGHT_INTEGRATION_STATUSES = new Set(['queued', 'merging', 'verifying'])
const RUN_HISTORY_LIMIT = 20
const ENTRY_LIMIT = 500
const MAX_DETAIL = 400
const MAX_EVIDENCE_STRING = 300

const isObject = (value) => value !== null && typeof value === 'object'

function truncate(value, max) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function emptyCounts() {
  return { inspected: 0, verified: 0, resumed: 0, waiting: 0, needsAttention: 0, isolated: 0, skipped: 0 }
}

function countDisposition(counts, disposition) {
  if (disposition === 'needs_attention') counts.needsAttention += 1
  else if (Object.prototype.hasOwnProperty.call(counts, disposition)) counts[disposition] += 1
}

// ---------------------------------------------------------------- 只读核查

/** 会话被动状态核查；端口缺失/不支持/读取失败一律按「无法核查」处理，不当作已停止。 */
async function inspectSession(gateway, sessionId) {
  if (!gateway || typeof gateway.inspectSession !== 'function') {
    return { available: false, reason: 'session-inspection-unsupported' }
  }
  try {
    const result = await gateway.inspectSession({ sessionId })
    if (!isObject(result)) return { available: false, reason: 'session-inspection-empty' }
    if (result.supported === false) return { available: false, reason: 'session-inspection-unsupported' }
    if (result.error) {
      return {
        available: false,
        reason: 'session-inspection-failed',
        detail: truncate(result.error.message ?? result.error.code, MAX_EVIDENCE_STRING),
      }
    }
    return { available: true, result }
  } catch (error) {
    return { available: false, reason: 'session-inspection-failed', detail: truncate(String(error?.message ?? error), MAX_EVIDENCE_STRING) }
  }
}

/** 宿主会话日志中的投递/回合证据（票 17 的只读端口复用）；null 视为无法核查。 */
async function inspectDelivery(gateway, { sessionId, requestId }) {
  if (!nonEmptyString(sessionId) || !nonEmptyString(requestId)) {
    return { available: false, reason: 'request-identity-missing' }
  }
  if (!gateway || typeof gateway.inspectDelivery !== 'function') {
    return { available: false, reason: 'delivery-inspection-unsupported' }
  }
  try {
    const result = await gateway.inspectDelivery({ sessionId, requestId })
    if (!isObject(result)) return { available: false, reason: 'delivery-inspection-empty' }
    return { available: true, result }
  } catch (error) {
    return { available: false, reason: 'delivery-inspection-failed', detail: truncate(String(error?.message ?? error), MAX_EVIDENCE_STRING) }
  }
}

async function inspectBackground(gateway, sessionId) {
  if (!nonEmptyString(sessionId) || !gateway || typeof gateway.inspectBackground !== 'function') {
    return { available: false, reason: 'background-inspection-unsupported' }
  }
  try {
    const result = await gateway.inspectBackground({ sessionId })
    if (!isObject(result) || result.supported === false) {
      return { available: false, reason: 'background-inspection-unsupported' }
    }
    if (Array.isArray(result.errors) && result.errors.length > 0) {
      return { available: false, reason: 'background-inspection-failed' }
    }
    return { available: true, result }
  } catch (error) {
    return { available: false, reason: 'background-inspection-failed', detail: truncate(String(error?.message ?? error), MAX_EVIDENCE_STRING) }
  }
}

function hasRunningBackground(background) {
  const jobs = Array.isArray(background?.jobs) ? background.jobs : []
  const subagents = Array.isArray(background?.subagents) ? background.subagents : []
  return (
    jobs.some((job) => job?.status === 'running' || job?.status === 'stopping') ||
    subagents.some((child) => child?.activity === 'running')
  )
}

function summarizeSession(inspection) {
  if (!inspection.available) {
    return { available: false, reason: inspection.reason, detail: inspection.detail ?? null }
  }
  const result = inspection.result
  return {
    available: true,
    active: result.active !== false,
    running: result.running === true,
    cold: result.available === false || result.cold === true,
    queueLength: Array.isArray(result.queue) ? result.queue.length : null,
    pendingInput: Array.isArray(result.pendingInput) ? result.pendingInput.length : 0,
  }
}

function summarizeDelivery(inspection) {
  if (!inspection.available) return { available: false, reason: inspection.reason, detail: inspection.detail ?? null }
  const result = inspection.result
  return {
    available: true,
    sessionAlive: result.sessionAlive ?? null,
    requestPresent: result.requestPresent ?? null,
    userMessageSeen: result.userMessageSeen ?? null,
    turnCompleted: result.turnCompleted ?? null,
    assistantTextLength: typeof result.assistantText === 'string' ? result.assistantText.length : 0,
  }
}

function summarizeBackground(inspection) {
  if (!inspection.available) return { available: false, reason: inspection.reason }
  const result = inspection.result
  return {
    available: true,
    jobs: (result.jobs ?? []).map((job) => ({ id: job.id ?? null, status: job.status ?? null })).slice(0, 20),
    subagents: (result.subagents ?? [])
      .map((child) => ({ sessionId: child.sessionId ?? null, activity: child.activity ?? null }))
      .slice(0, 20),
  }
}

/**
 * 只读核查 worktree / 提交变化（票 18 的「提交」副作用核查）。
 * 只调用 `inspect` / `summarizeChanges` 两个只读端口，绝不 commit / stash / 改仓库。
 */
async function inspectWorktree({ git, task, attempt, gaps }) {
  const worktree = task?.worktree ?? null
  const path = nonEmptyString(attempt?.worktreePath) ? attempt.worktreePath : (worktree?.path ?? null)
  const baseCommit = nonEmptyString(worktree?.baseCommit) ? worktree.baseCommit : null
  if (!nonEmptyString(path)) {
    gaps.push({ code: 'git-worktree-path-missing', detail: '没有任务 worktree 路径；无法核查文件/提交副作用' })
    return { available: false, worktree: null, gaps: [...gaps] }
  }
  if (!git || typeof git.inspect !== 'function') {
    gaps.push({ code: 'git-inspection-unavailable', detail: '未配置只读 git 端口；无法核查 worktree 与提交' })
    return { available: false, worktree: { path, baseCommit }, gaps: [...gaps] }
  }
  let repo
  try {
    repo = await git.inspect(path)
  } catch (error) {
    gaps.push({
      code: 'git-inspection-failed',
      detail: `读取 worktree 状态失败：${truncate(String(error?.message ?? error), MAX_EVIDENCE_STRING)}`,
    })
    return { available: false, worktree: { path, baseCommit }, gaps: [...gaps] }
  }
  const exists = repo?.isGit === true
  const headCommit = nonEmptyString(repo?.headCommit) ? repo.headCommit : null
  const worktreeEvidence = {
    path,
    exists,
    branch: repo?.branch ?? null,
    headCommit,
    baseCommit,
    commitChanged: exists && headCommit !== null && baseCommit !== null && headCommit !== baseCommit,
    dirty: repo?.dirty === true,
    changeCount: Array.isArray(repo?.changes) ? repo.changes.length : 0,
    changeSet: null,
  }
  if (exists && typeof git.summarizeChanges === 'function') {
    try {
      const value = await git.summarizeChanges({
        repoPath: worktree?.repoPath ?? null,
        worktreePath: path,
        baseCommit,
      })
      if (value && value.status !== 'unavailable') {
        worktreeEvidence.changeSet = {
          fileCount: Array.isArray(value.files) ? value.files.length : 0,
          headCommit: value.headCommit ?? null,
          summary: truncate(value.summary, MAX_EVIDENCE_STRING),
        }
      }
    } catch {
      // 实际差异读取失败不改变「worktree 存在/提交是否变化」的结论，缺口在报告 gaps 里说明。
      gaps.push({ code: 'change-set-unavailable', detail: '读取实际差异失败；提交/文件清单不完整' })
    }
  }
  return { available: true, worktree: worktreeEvidence, gaps: [...gaps] }
}

/**
 * 只读核查目标分支是否已合入来源分支（集成的「合并」副作用核查）。
 * 端口缺失/读取失败/目标移动但来源未包含 → `merged:null`（无法确认）。
 */
async function inspectMerge({ git, integration, approval, gaps }) {
  const target = integration?.target ?? {}
  const source = approval?.source ?? integration?.source ?? {}
  if (!git || typeof git.inspectMerge !== 'function') {
    gaps.push({ code: 'merge-inspection-unavailable', detail: 'git 端口没有只读合并核查能力；无法确认合并是否已发生' })
    return { available: false, merged: null, gaps: [...gaps] }
  }
  try {
    const result = await git.inspectMerge({
      repoPath: target.repoPath ?? approval?.target?.repoPath ?? null,
      targetBranch: target.branch ?? approval?.target?.branch ?? null,
      targetCommit: target.commit ?? approval?.target?.commit ?? null,
      sourceBranch: source.branch ?? null,
      sourceCommit: source.baseCommit ?? null,
    })
    if (!isObject(result) || result.supported === false) {
      gaps.push({ code: 'merge-inspection-unavailable', detail: 'git 端口没有只读合并核查能力；无法确认合并是否已发生' })
      return { available: false, merged: null, gaps: [...gaps] }
    }
    return {
      available: true,
      merged: result.merged === true ? true : result.merged === false ? false : null,
      currentBranch: result.currentBranch ?? null,
      targetHead: result.targetHead ?? null,
      mergeCommit: result.mergeCommit ?? null,
      previousTargetHead: result.previousTargetHead ?? result.previousCommit ?? null,
      basis: result.basis ?? null,
      gaps: [...gaps],
    }
  } catch (error) {
    gaps.push({
      code: 'merge-inspection-failed',
      detail: `读取目标分支状态失败：${truncate(String(error?.message ?? error), MAX_EVIDENCE_STRING)}`,
    })
    return { available: false, merged: null, gaps: [...gaps] }
  }
}

// ---------------------------------------------------------------- 归属判定

/** 同一任务里是否存在同类、更新的尝试（旧执行尝试的常见特征）。 */
function hasNewerSameKindAttempt(state, attempt) {
  return Object.values(state.attempts ?? {}).some((other) => {
    if (!other || other.id === attempt.id || other.taskId !== attempt.taskId) return false
    if (other.kind !== attempt.kind) return false
    if ((other.subtaskId ?? null) !== (attempt.subtaskId ?? null)) return false
    if (attempt.kind === 'review' && (other.phase ?? null) !== (attempt.phase ?? null)) return false
    return String(other.startedAt ?? '') > String(attempt.startedAt ?? '')
  })
}

/**
 * 尝试归属判定：
 * - `orphan`：任务记录缺失；
 * - `stale`：旧停止代次 / 已被同类更新尝试取代 / 任务已终结 —— 迟到结果只进历史；
 * - `stopped`：任务受停止栅栏保护，停止结论由票 13 的显式核实拥有；
 * - `current`：当前有效尝试，可继续核查与按证据续接。
 */
function classifyAttemptOwnership(state, attempt) {
  const task = state.tasks?.[attempt.taskId] ?? null
  if (!task) return { kind: 'orphan', task: null }
  if (task.status === 'completed') return { kind: 'stale', task, reason: 'task-completed' }
  const stopStatus = task.stop?.status ?? null
  // 停止仍在核实/核实失败：停止结论属于票 13 的显式核实，对账只给会话收敛证据。
  if (isStopFenced(task) && (stopStatus === 'stopping' || stopStatus === 'stop_failed')) {
    return { kind: 'stopped', task }
  }
  // 旧停止代次、或已确认停止/已终结任务上的残留尝试：迟到结果只进历史。
  if (!isAttemptEpochCurrent(task, attempt)) return { kind: 'stale', task, reason: 'stop-epoch-advanced' }
  if (isStopFenced(task)) return { kind: 'stale', task, reason: 'task-stop-fenced' }
  if (hasNewerSameKindAttempt(state, attempt)) return { kind: 'stale', task, reason: 'superseded-by-newer-attempt' }
  return { kind: 'current', task }
}

// ---------------------------------------------------------------- 尝试核查

async function inspectOpenAttempt({ state, attempt, at, gateway, git, resumeTurn, gaps }) {
  const ownership = classifyAttemptOwnership(state, attempt)
  const kind = attempt.kind ?? null
  const base = {
    taskId: attempt.taskId,
    attemptId: attempt.id,
    subtaskId: attempt.subtaskId ?? null,
    kind,
    phase: attempt.phase ?? null,
    previousStatus: attempt.status,
    at,
  }

  if (ownership.kind === 'orphan') {
    gaps.push({ code: 'orphan-attempt', taskId: attempt.taskId, attemptId: attempt.id, detail: '尝试引用的任务不存在；记录保留，等待人工处理' })
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'task-missing', detail: '尝试引用的任务不存在；不猜测任务状态，等待人工处理', evidence: { attemptStatus: attempt.status } },
    }
  }

  // task-72：修订分析及其复审禁止自动 resumeTurn，即使宿主能提供最终文本。
  // 没有直接回合归属证据时，旧恢复路径不得替新版本定报告/审查结论；保持可查询待核实。
  if (attempt.revisionId || attempt.revisionOfReportId) {
    return {
      entry: {
        ...base,
        disposition: 'needs_attention',
        code: 'analysis-revision-turn-resume-disabled',
        detail: '修订分析/复审不自动续接回合；保持待人工核实，不重投、不自动生成报告或审查结论',
        evidence: {
          attemptStatus: attempt.status,
          revisionId: attempt.revisionId ?? null,
          revisionOfReportId: attempt.revisionOfReportId ?? null,
          reportId: attempt.reportId ?? null,
        },
      },
    }
  }

  if (ownership.kind === 'stale') {
    const detail = `旧执行尝试（${ownership.reason}）：迟到结果只进历史，不覆盖当前任务状态、不触发审查/复盘`
    return {
      entry: { ...base, disposition: 'isolated', code: 'stale-attempt', detail, evidence: { attemptStatus: attempt.status, reason: ownership.reason, stopEpoch: attempt.stopEpoch ?? null } },
      apply: (draft, appliedAt) => {
        const current = draft.attempts?.[attempt.id]
        if (current && !['superseded', 'stopped', 'stop_failed'].includes(current.status)) {
          current.status = 'superseded'
          current.endedAt = appliedAt
          current.error = { code: 'stale-attempt', message: detail }
        }
        appendHistory(draft, {
          id: historyId(draft),
          kind: 'stale-attempt-isolated',
          taskId: attempt.taskId,
          attemptId: attempt.id,
          sessionId: attempt.sessionId ?? null,
          requestId: attempt.requestId ?? null,
          at: appliedAt,
          summary: detail,
        })
      },
    }
  }

  if (!ATTEMPT_KIND_SCOPE.has(kind)) {
    return {
      entry: { ...base, disposition: 'skipped', code: 'attempt-kind-out-of-scope', detail: `尝试类型 ${String(kind)} 不在执行对账范围（复盘等后台旁路由各自票据负责）`, evidence: null },
    }
  }

  const attemptGaps = []
  const evidence = { attemptStatus: attempt.status, stopEpoch: attempt.stopEpoch ?? null }

  // 1) 只读核查 worktree/提交副作用（实施类尝试）。
  if (kind === 'implementation') {
    const worktree = await inspectWorktree({ git, task: ownership.task, attempt, gaps: attemptGaps })
    evidence.worktree = worktree.worktree
      ? { ...worktree.worktree, inspectionAvailable: worktree.available }
      : null
  }

  // 2) 停止栅栏：停止结论属于票 13 的显式核实，对账只给只读收敛证据。
  if (ownership.kind === 'stopped') {
    const session = nonEmptyString(attempt.sessionId) ? await inspectSession(gateway, attempt.sessionId) : { available: false, reason: 'session-binding-missing' }
    evidence.session = summarizeSession(session)
    evidence.gaps = attemptGaps
    const converged = session.available && session.result.available === false
    const detail = session.available
      ? converged
        ? '任务处于停止核实中：会话已不在活动注册表，等待显式核实停止（对账不替代 verifyStop）'
        : '任务处于停止核实中：停止结果由显式核实决定，对账只记录会话收敛证据'
      : '任务处于停止核实中：宿主不提供会话核查，无法确认停止是否收敛；需显式核实停止'
    return {
      entry: { ...base, disposition: 'waiting', code: 'stop-verification-pending', detail, evidence },
    }
  }

  // 3) 会话身份缺失：崩溃可能发生在宿主创建会话之后、身份落盘之前。
  if (!nonEmptyString(attempt.sessionId)) {
    evidence.gaps = attemptGaps
    evidence.requestedSessionId = attempt.requestedSessionId ?? null
    return {
      entry: {
        ...base,
        disposition: 'needs_attention',
        code: 'session-binding-missing',
        detail: '崩溃发生在宿主会话身份落盘前：无法确认会话是否已创建，也不假定请求值生效；不自动重建会话或重放提示，等待用户决定',
        evidence,
      },
      apply: (draft, appliedAt) => markAttemptAndAttention(draft, state, attempt, appliedAt, {
        attemptStatus: attempt.status === 'dispatching' ? 'failed' : 'failed',
        code: 'session-binding-missing',
        detail: '崩溃发生在宿主会话身份落盘前；不重建会话',
      }),
    }
  }

  // 4) 读取宿主证据。
  const session = await inspectSession(gateway, attempt.sessionId)
  const delivery = await inspectDelivery(gateway, { sessionId: attempt.sessionId, requestId: attempt.requestId })
  const background = await inspectBackground(gateway, attempt.sessionId)
  evidence.session = summarizeSession(session)
  evidence.delivery = summarizeDelivery(delivery)
  evidence.background = summarizeBackground(background)
  evidence.gaps = attemptGaps

  // 5) 后台任务/子会话仍在运行：回合没收敛，等待而不是宣告结束。
  if (background.available && hasRunningBackground(background.result)) {
    return {
      entry: {
        ...base,
        disposition: 'waiting',
        code: 'background-running',
        detail: '宿主仍有后台任务/子会话在运行；回合尚未收敛，保持等待，不重放',
        evidence,
      },
    }
  }

  // 6) 无法核查会话：不猜测，进入 needs_attention。
  if (!session.available) {
    evidence.gaps = [...attemptGaps, { code: 'session-inspection-unavailable', detail: session.detail ?? session.reason }]
    return {
      entry: {
        ...base,
        disposition: 'needs_attention',
        code: 'session-inspection-unavailable',
        detail: `宿主无法核查会话状态（${session.reason}${session.detail ? `：${session.detail}` : ''}）；无法确认回合是否结束，不重放、不重建会话，等待人工核查`,
        evidence,
      },
      apply: (draft, appliedAt) => markAttemptAndAttention(draft, state, attempt, appliedAt, {
        attemptStatus: null,
        code: 'session-inspection-unavailable',
        detail: '无法确认执行状态；不重放、不重建会话',
        keepAttemptOpen: true,
      }),
    }
  }

  const observed = session.result
  const sessionAlive = observed.available !== false && observed.active !== false
  evidence.sessionAlive = sessionAlive
  evidence.sessionRunning = observed.running === true

  // 7) 会话仍活着并在跑回合 / 队列仍有输入：保持等待。
  if (sessionAlive && observed.running === true) {
    return {
      entry: {
        ...base,
        disposition: 'waiting',
        code: 'session-turn-running',
        detail: '宿主会话仍在运行回合；保持等待，不取消、不重派',
        evidence,
      },
    }
  }
  if (sessionAlive && Array.isArray(observed.queue) && observed.queue.length > 0) {
    return {
      entry: {
        ...base,
        disposition: 'waiting',
        code: 'queued-input-pending',
        detail: `宿主会话空闲但队列仍有 ${observed.queue.length} 条待处理输入；保持等待，不重放`,
        evidence,
      },
    }
  }

  // 8) 崩溃在回合处理中：报告/结论可能已部分落盘，重放会重复；交给用户。
  if (attempt.status === 'processing') {
    return {
      entry: {
        ...base,
        disposition: 'needs_attention',
        code: 'processing-interrupted',
        detail: '崩溃发生在回合结束事实处理中：报告可能已部分落盘，无法安全续接；不重放，等待人工核查',
        evidence,
      },
      apply: (draft, appliedAt) => markAttemptAndAttention(draft, state, attempt, appliedAt, {
        attemptStatus: 'failed',
        code: 'processing-interrupted',
        detail: '回合处理被中断；不重放',
      }),
    }
  }

  // 9) 回合证据：宿主日志确认回合已结束 → 按证据续接正常处理（不重投原提示）。
  const turnCompleted = delivery.available && delivery.result?.turnCompleted === true
  const assistantText =
    delivery.available && typeof delivery.result?.assistantText === 'string' ? delivery.result.assistantText.trim() : ''
  if (turnCompleted) {
    if (assistantText === '') {
      return {
        entry: {
          ...base,
          disposition: 'needs_attention',
          code: 'turn-ended-report-missing',
          detail: '宿主日志确认回合已结束，但没有可消费的最终文本；无法安全重建报告，不重放，等待人工核查',
          evidence,
        },
        apply: (draft, appliedAt) => markAttemptAndAttention(draft, state, attempt, appliedAt, {
          attemptStatus: 'failed',
          code: 'turn-ended-report-missing',
          detail: '回合已结束但缺少最终文本；不重放',
        }),
      }
    }
    if (typeof resumeTurn !== 'function') {
      return {
        entry: {
          ...base,
          disposition: 'needs_attention',
          code: 'turn-resume-unavailable',
          detail: '宿主日志确认回合已结束，但当前服务未提供回合续接入口；不重放，等待人工处理',
          evidence,
        },
      }
    }
    let result = null
    let resumeError = null
    try {
      result = await resumeTurn(attempt, {
        requestId: attempt.requestId ?? null,
        reason: { kind: 'completed' },
        finalText: assistantText,
      })
    } catch (error) {
      resumeError = truncate(String(error?.message ?? error), MAX_EVIDENCE_STRING)
    }
    const outcome = result?.outcome ?? null
    evidence.resume = { outcome, reason: result?.reason ?? null, error: resumeError }
    if (resumeError || outcome === 'ignored' || outcome === 'attention_required') {
      return {
        entry: {
          ...base,
          disposition: 'needs_attention',
          code: 'turn-report-not-consumed',
          detail: resumeError
            ? `按宿主证据续接回合失败（${resumeError}）；不重放，等待人工核查`
            : `按宿主证据续接回合未被接受（${outcome}${result?.reason ? `：${result.reason}` : ''}）；不重放，等待人工核查`,
          evidence,
        },
        apply: (draft, appliedAt) => markAttemptAndAttention(draft, state, attempt, appliedAt, {
          attemptStatus: 'failed',
          code: 'turn-report-not-consumed',
          detail: '按宿主证据续接回合未成功；不重放',
        }),
      }
    }
    return {
      entry: {
        ...base,
        disposition: 'resumed',
        code: 'turn-report-consumed',
        detail: '宿主日志确认回合已结束且报告可解析：按既有回合处理续接一次，未重投原提示',
        evidence,
      },
      apply: (draft, appliedAt) => annotateAttemptOnly(draft, attempt, appliedAt, 'resumed', 'turn-report-consumed'),
    }
  }

  // 10) 宿主日志确认请求未到达：确认未投递，但仍不自动重放（由用户决定重新派发）。
  if (delivery.available && delivery.result?.requestPresent === false) {
    const code = attempt.status === 'dispatching' ? 'dispatch-interrupted' : 'prompt-not-delivered'
    const detail =
      attempt.status === 'dispatching'
        ? '崩溃发生在派发过程中，宿主日志确认该请求未到达：不自动重放提示或重建会话，等待用户决定是否重新派发'
        : '执行尝试记录为运行中，但宿主日志确认请求未到达：不自动重放，等待用户决定'
    return {
      entry: { ...base, disposition: 'needs_attention', code, detail, evidence },
      apply: (draft, appliedAt) => markAttemptAndAttention(draft, state, attempt, appliedAt, {
        attemptStatus: 'failed',
        code,
        detail,
      }),
    }
  }

  // 11) 会话已不存在且没有回合结束证据：执行被中断（可确认），如实关闭并交用户决定。
  if (!sessionAlive) {
    const worktree = evidence.worktree ?? null
    const changeHint =
      worktree && worktree.commitChanged
        ? 'worktree 已产生提交/改动（已记录只读证据，不自动回滚）'
        : worktree && worktree.exists
          ? 'worktree 未见相对基线的提交（已记录只读证据）'
          : 'worktree 状态未能核查'
    return {
      entry: {
        ...base,
        disposition: 'needs_attention',
        code: 'execution-interrupted',
        detail: `宿主会话已不存在且没有回合结束证据：执行被中断；${changeHint}。不自动重试、不重建会话，等待用户决定`,
        evidence,
      },
      apply: (draft, appliedAt) => markAttemptAndAttention(draft, state, attempt, appliedAt, {
        attemptStatus: 'failed',
        code: 'execution-interrupted',
        detail: `执行会话已结束且没有回合结束证据；${changeHint}`,
      }),
    }
  }

  // 12) 会话活着但空闲、又没有可靠回合证据：无法确认，交用户。
  return {
    entry: {
      ...base,
      disposition: 'needs_attention',
      code: 'turn-state-unconfirmable',
      detail: '宿主会话空闲但无法确认该回合是否已结束（缺少可靠的回合结束证据）；不重放、不重建会话，等待人工核查',
      evidence,
    },
    apply: (draft, appliedAt) => markAttemptAndAttention(draft, state, attempt, appliedAt, {
      attemptStatus: null,
      code: 'turn-state-unconfirmable',
      detail: '无法确认回合是否已结束；不重放',
      keepAttemptOpen: true,
    }),
  }
}

// ---------------------------------------------------------------- 状态修复

function historyId() {
  return `history-reconciliation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function annotateAttemptOnly(draft, attempt, at, disposition, code) {
  const current = draft.attempts?.[attempt.id]
  if (current) current.reconciliation = { at, disposition, code }
}

/**
 * 关闭工作表失败尝试并让任务进入 `needs_attention`（带对账来源），写历史并由调用方通知。
 * 停止栅栏生效/任务已终结/任务不存在时只写历史，不覆盖当前状态。
 */
function markAttemptAndAttention(draft, snapshot, attempt, at, { attemptStatus, code, detail, keepAttemptOpen = false }) {
  const task = draft.tasks?.[attempt.taskId]
  const current = draft.attempts?.[attempt.id]
  if (current) {
    current.reconciliation = { at, disposition: 'needs_attention', code }
    if (!keepAttemptOpen && attemptStatus && !['stopped', 'stop_failed', 'superseded'].includes(current.status)) {
      current.status = attemptStatus
      current.endedAt = at
      current.error = { code, message: detail }
    }
  }
  if (!task) return
  const fenced = isStopFenced(task)
  const status = task.status ?? null
  if (fenced || status === 'completed' || status === 'stopping') {
    appendHistory(draft, {
      id: historyId(),
      kind: 'reconciliation-attention-ignored',
      taskId: attempt.taskId,
      attemptId: attempt.id,
      at,
      summary: `${code}: ${detail}`,
    })
    return
  }
  task.status = 'needs_attention'
  task.attention = {
    code,
    message: detail,
    askedAt: at,
    source: 'reconciliation',
  }
  task.updatedAt = at
  appendHistory(draft, {
    id: historyId(),
    kind: 'reconciliation-attention',
    taskId: attempt.taskId,
    attemptId: attempt.id,
    sessionId: attempt.sessionId ?? null,
    requestId: attempt.requestId ?? null,
    at,
    summary: `${code}: ${detail}`,
  })
}

// ---------------------------------------------------------------- 集成核查

function integrationBaseEntry({ task, integration, approvalId, at }) {
  return {
    taskId: task.id,
    attemptId: null,
    kind: 'integration',
    approvalId: approvalId ?? integration?.approvalId ?? null,
    phase: integration?.scope ?? 'single',
    previousStatus: integration?.status ?? null,
    at,
  }
}

function repairIntegrationFailure(draft, taskId, { code, detail, evidence, merge = null, keepStatus = 'integration_failed' }) {
  const task = draft.tasks?.[taskId]
  if (!task) return
  const integration = task.integration
  if (!integration) return
  const at = evidence?.capturedAt ?? new Date().toISOString()
  integration.status = 'failed'
  integration.evidence = {
    approvalId: integration.approvalId ?? null,
    stage: 'reconciliation',
    code,
    message: detail,
    merge: merge ?? integration.merge ?? null,
    details: evidence ?? null,
    capturedAt: at,
  }
  integration.updatedAt = at
  const run = (integration.runs ?? []).find((item) => item.approvalId === integration.approvalId) ?? null
  if (run) {
    if (run.status === 'queued' || run.status === 'merging' || run.status === 'verifying') run.status = 'failed'
    run.endedAt = at
    run.error = { code, message: detail, stage: 'reconciliation' }
    if (merge) run.merge = merge
  }
  if (task.crossWorkspaceExecution) {
    task.crossWorkspaceExecution.status = 'integration_failed'
    task.crossWorkspaceExecution.updatedAt = at
  }
  task.status = keepStatus
  task.attention = {
    code,
    message: detail,
    askedAt: at,
    source: 'reconciliation',
    details: { approvalId: integration.approvalId ?? null },
  }
  task.updatedAt = at
  appendHistory(draft, {
    id: historyId(),
    kind: 'reconciliation-integration-attention',
    taskId,
    at,
    summary: `${code}: ${detail}`,
  })
}

function completeCrossWorkspaceIntegration(draft, taskId, { at }) {
  const task = draft.tasks?.[taskId]
  const integration = task?.integration
  if (!task || !integration) return false
  integration.status = 'completed'
  integration.completedAt = at
  integration.updatedAt = at
  integration.evidence = null
  const run = (integration.runs ?? []).find((item) => item.approvalId === integration.approvalId) ?? null
  if (run) {
    run.status = 'completed'
    run.endedAt = at
  }
  task.status = 'completed'
  task.completedAt = at
  task.attention = null
  task.updatedAt = at
  if (task.crossWorkspaceExecution) {
    task.crossWorkspaceExecution.status = 'completed'
    task.crossWorkspaceExecution.updatedAt = at
  }
  appendHistory(draft, {
    id: historyId(),
    kind: 'reconciliation-integration-completed',
    taskId,
    at,
    summary: '只读核查确认各子任务合并与逐次验证均已落盘：补记集成完成（不重复合并）',
  })
  return true
}

async function inspectIntegration({ state, task, at, gateway, git, isIntegrationPending, resumeIntegration, gaps }) {
  const integration = task.integration ?? null
  const base = integrationBaseEntry({ task, integration, at })
  if (!integration) {
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'integration-record-missing', detail: '任务处于集成阶段但没有集成记录；不猜测目标与批准，等待人工处理', evidence: null },
    }
  }
  const approval = state.approvals?.[integration.approvalId] ?? null
  if (!approval) {
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'integration-approval-missing', detail: '集成批准记录缺失；不执行也无法核查合并动作，等待人工处理', evidence: { integrationStatus: integration.status } },
    }
  }
  if (!IN_FLIGHT_INTEGRATION_STATUSES.has(integration.status)) {
    return { entry: { ...base, disposition: 'skipped', code: 'integration-not-in-flight', detail: `集成状态 ${String(integration.status)} 不在对账范围`, evidence: null } }
  }
  if (typeof isIntegrationPending === 'function' && isIntegrationPending({ task, integration, approval }) === true) {
    return {
      entry: { ...base, disposition: 'waiting', code: 'integration-in-progress', detail: '集成仍在当前进程的串行队列中执行；不判定为崩溃残留，保持等待', evidence: { integrationStatus: integration.status } },
    }
  }
  if (task.kind === 'cross-workspace') {
    return inspectCrossWorkspaceIntegration({ task, integration, approval, at, git, gaps })
  }
  return inspectSingleIntegration({ task, integration, approval, at, git, resumeIntegration, gaps })
}

async function inspectSingleIntegration({ task, integration, approval, at, git, resumeIntegration, gaps }) {
  const base = integrationBaseEntry({ task, integration, at })
  const run = (integration.runs ?? []).find((item) => item.approvalId === integration.approvalId) ?? null
  const recordedMerge = integration.merge ?? run?.merge ?? null
  const recordedVerification = integration.verification ?? run?.verification ?? null
  const evidence = { integrationStatus: integration.status, target: integration.target ?? null, runStatus: run?.status ?? null }

  // 仍停在排队状态：合并从未被领取（进程内队列已随重启丢失）。确认未发生，不重试。
  if (integration.status === 'queued') {
    const detail =
      '只读核查确认集成尚未开始执行（仍停在排队状态，进程内队列已随重启丢失）；不自动重试合并，已标记集成失败，需要用户重新批准集成动作'
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'integration-not-started', detail, evidence },
      apply: (draft) =>
        repairIntegrationFailure(draft, task.id, {
          code: 'reconciliation-integration-not-started',
          detail,
          evidence: { ...evidence, capturedAt: at },
        }),
    }
  }

  if (recordedMerge && recordedMerge.status !== 'merged') {
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'integration-merge-failed-recorded', detail: `合并结果已落盘为 ${recordedMerge.status}，但任务终态未落盘；不重试合并，标记失败等待用户决定`, evidence },
      apply: (draft) => repairIntegrationFailure(draft, task.id, { code: 'reconciliation-integration-merge-failed', detail: '合并已确认失败；不自动重试', evidence: { ...evidence, capturedAt: at }, merge: recordedMerge }),
    }
  }

  // 合并事实已落盘：只需续跑合并后验证（不再合并）。
  if (recordedMerge && recordedMerge.status === 'merged') {
    if (recordedVerification?.passed === true) {
      if (typeof resumeIntegration !== 'function') {
        return {
          entry: { ...base, disposition: 'needs_attention', code: 'integration-resume-unavailable', detail: '合并与验证均已落盘，但服务未提供集成终态续接入口；等待人工处理', evidence },
        }
      }
      const result = await runResumeIntegration(resumeIntegration, { taskId: task.id, approvalId: integration.approvalId, merge: recordedMerge, verification: recordedVerification })
      evidence.resume = result
      return integrationResumeEntry({ base, evidence, result, successCode: 'integration-completion-finalized', failureDetail: '合并与验证已落盘，续接终态失败；等待人工核查' })
    }
    if (typeof resumeIntegration !== 'function') {
      return {
        entry: { ...base, disposition: 'needs_attention', code: 'integration-resume-unavailable', detail: '合并已确认发生，但服务未提供合并后验证续跑入口；不再合并，等待人工处理', evidence },
      }
    }
    const result = await runResumeIntegration(resumeIntegration, { taskId: task.id, approvalId: integration.approvalId, merge: recordedMerge })
    evidence.resume = result
    return integrationResumeEntry({ base, evidence, result, successCode: 'merge-confirmed-verification-rerun', failureDetail: '合并已确认，续跑合并后验证失败；不重复合并，等待用户决定' })
  }

  // 合并结果未落盘：只读核查目标分支实际状态。
  const mergeInspection = await inspectMerge({ git, integration, approval, gaps })
  evidence.mergeInspection = mergeInspection.available
    ? {
        merged: mergeInspection.merged,
        currentBranch: mergeInspection.currentBranch,
        targetHead: mergeInspection.targetHead,
        mergeCommit: mergeInspection.mergeCommit,
        previousTargetHead: mergeInspection.previousTargetHead,
        basis: mergeInspection.basis,
      }
    : { available: false, reason: mergeInspection.gaps.at(-1)?.code ?? 'merge-inspection-unavailable' }
  evidence.gaps = [...(evidence.gaps ?? []), ...mergeInspection.gaps]

  if (!mergeInspection.available || mergeInspection.merged === null) {
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'merge-state-unconfirmable', detail: '无法确认合并是否已发生（缺少只读核查证据）；不重复合并，等待用户决定', evidence },
    }
  }

  if (mergeInspection.merged === false) {
    const merged = normalizeMergeResult({
      status: 'failed',
      message: '对账只读核查确认合并未发生（目标分支未变化）',
      code: 'reconciliation-merge-not-applied',
      previousCommit: mergeInspection.targetHead ?? approval.target?.commit ?? null,
    })
    const detail = '只读核查确认合并未发生（目标分支未变化）；不自动重试合并，已标记集成失败，需要用户重新批准集成动作'
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'merge-not-applied', detail, evidence },
      apply: (draft) => repairIntegrationFailure(draft, task.id, { code: 'reconciliation-merge-not-applied', detail, evidence: { ...evidence, capturedAt: at }, merge: merged }),
    }
  }

  // merged === true：补记合并事实后只续跑合并后验证。
  if (typeof resumeIntegration !== 'function') {
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'integration-resume-unavailable', detail: '只读核查确认合并已发生，但服务未提供合并后验证续跑入口；不再合并，等待人工处理', evidence },
    }
  }
  const mergeEvidence = normalizeMergeResult({
    status: 'merged',
    commit: mergeInspection.mergeCommit ?? mergeInspection.targetHead ?? null,
    previousCommit: mergeInspection.previousTargetHead ?? approval.target?.commit ?? null,
    summary: '对账只读核查确认合并已发生',
  })
  const result = await runResumeIntegration(resumeIntegration, {
    taskId: task.id,
    approvalId: integration.approvalId,
    merge: mergeEvidence,
  })
  evidence.resume = result
  return integrationResumeEntry({ base, evidence, result, successCode: 'merge-confirmed-verification-rerun', failureDetail: '合并已确认，续跑合并后验证失败；不重复合并，等待用户决定' })
}

async function runResumeIntegration(resumeIntegration, request) {
  try {
    const result = await resumeIntegration(request)
    return {
      outcome: result?.outcome ?? null,
      reason: result?.reason ?? null,
      error: result?.error ?? null,
      verificationPassed: result?.verification?.passed ?? null,
    }
  } catch (error) {
    return { outcome: 'error', error: truncate(String(error?.message ?? error), MAX_EVIDENCE_STRING) }
  }
}

function integrationResumeEntry({ base, evidence, result, successCode, failureDetail }) {
  const completed = result.outcome === 'integration_completed'
  if (completed) {
    return {
      entry: { ...base, disposition: 'resumed', code: successCode, detail: '按只读证据补记合并事实并续跑合并后验证：已完成（未重复合并）', evidence },
    }
  }
  const detail = result.outcome === 'error' ? `${failureDetail}（${result.error}）` : `${failureDetail}（${result.outcome ?? 'unknown'}${result.reason ? `：${result.reason}` : ''}）`
  return { entry: { ...base, disposition: 'needs_attention', code: 'integration-resume-failed', detail, evidence } }
}

async function inspectCrossWorkspaceIntegration({ task, integration, approval, at, git, gaps }) {
  const base = integrationBaseEntry({ task, integration, at })
  const steps = integration.subtasks ?? []
  const expected = Array.isArray(approval.sources) ? approval.sources.length : steps.length
  const completed = steps.filter((step) => step.status === 'completed').length
  const failedSteps = steps.filter((step) => step.status === 'failed')
  const evidence = {
    integrationStatus: integration.status,
    expectedSubtasks: expected,
    completedSubtasks: completed,
    failedSubtasks: failedSteps.map((step) => ({ subtaskId: step.subtaskId ?? null, status: step.status ?? null, code: step.error?.code ?? null })),
    steps: steps.map((step) => ({
      subtaskId: step.subtaskId ?? null,
      workspace: step.workspace ?? null,
      status: step.status ?? null,
      merge: step.merge ? { status: step.merge.status ?? null, commit: step.merge.commit ?? null } : null,
      verification: step.verification ? { passed: step.verification.passed ?? null } : null,
    })),
  }

  if (completed === expected && expected > 0) {
    return {
      entry: { ...base, disposition: 'resumed', code: 'cross-workspace-integration-completed', detail: '只读核查确认各子任务合并与逐次验证均已落盘：补记集成完成，不重复合并', evidence },
      apply: (draft) => completeCrossWorkspaceIntegration(draft, task.id, { at }),
    }
  }

  const started = steps.filter((step) => step.status !== 'queued').length
  if (integration.status === 'queued' || (started === 0 && integration.status !== 'merging')) {
    const detail = '只读核查确认未执行任何子任务合并（集成仍在排队/未被领取）；不自动重试，已标记集成失败，需要用户重新批准集成动作'
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'cross-workspace-integration-not-started', detail, evidence },
      apply: (draft) => repairIntegrationFailure(draft, task.id, { code: 'reconciliation-cross-workspace-integration-not-started', detail, evidence: { ...evidence, capturedAt: at } }),
    }
  }

  if (started === 0 && integration.status === 'merging') {
    // 已认领合并但没有任何步骤结果落盘：只读核查第一个待合并子任务的目标分支。
    const first = steps.find((step) => step.status === 'queued' && step.sourceBranch) ?? steps[0] ?? null
    let mergeInspection = { available: false, merged: null }
    if (first?.sourceBranch && first?.repoPath) {
      mergeInspection = await inspectMerge({
        git,
        integration: { target: integration.target },
        approval: { target: integration.target, source: { branch: first.sourceBranch, baseCommit: first.baseCommit ?? null } },
        gaps,
      })
    }
    evidence.mergeInspection = mergeInspection.available
      ? { subtaskId: first?.subtaskId ?? null, merged: mergeInspection.merged, targetHead: mergeInspection.targetHead, mergeCommit: mergeInspection.mergeCommit }
      : { subtaskId: first?.subtaskId ?? null, available: false }
    if (mergeInspection.available && mergeInspection.merged === false) {
      const detail = '只读核查确认第一个子任务合并未发生（目标分支未变化）；不自动重试合并，已标记集成失败，需要用户重新批准'
      return {
        entry: { ...base, disposition: 'needs_attention', code: 'cross-workspace-integration-not-started', detail, evidence },
        apply: (draft) => repairIntegrationFailure(draft, task.id, { code: 'reconciliation-cross-workspace-integration-not-started', detail, evidence: { ...evidence, capturedAt: at } }),
      }
    }
    const detail = '集成在合并途中中断且部分目标分支状态无法只读确认：不宣称完成、不擅自回滚已发生的合并，已标记部分成功等待用户决定'
    return {
      entry: { ...base, disposition: 'needs_attention', code: 'cross-workspace-merge-unverified', detail, evidence },
      apply: (draft) => repairIntegrationFailure(draft, task.id, { code: 'reconciliation-cross-workspace-merge-unverified', detail, evidence: { ...evidence, capturedAt: at } }),
    }
  }

  // 已有部分步骤落盘但未全部完成：标记部分成功，不宣称完成、不擅自回滚。
  const detail = `集成部分完成（${completed}/${expected} 个子任务已落盘）；不宣称完成、不自动回滚已成功部分，等待用户决定`
  return {
    entry: { ...base, disposition: 'needs_attention', code: 'cross-workspace-integration-partial', detail, evidence },
    apply: (draft) => repairIntegrationFailure(draft, task.id, { code: 'reconciliation-cross-workspace-integration-partial', detail, evidence: { ...evidence, capturedAt: at } }),
  }
}

// ---------------------------------------------------------------- 对账主流程

/**
 * @param {{ store: object, gateway: object, clock: object, ids?: object, git?: object | null,
 *   resumeTurn?: ((attempt: object, payload: object) => Promise<object>) | null,
 *   resumeIntegration?: ((request: object) => Promise<object>) | null,
 *   isIntegrationPending?: ((input: object) => boolean) | null,
 *   notify?: ((draft: object, event: object) => void) | null }} deps
 */
export function createExecutionReconciler({
  store,
  gateway,
  clock,
  ids = {},
  git = null,
  resumeTurn = null,
  resumeIntegration = null,
  isIntegrationPending = null,
  notify = null,
} = {}) {
  if (!store) throw new Error('执行对账需要任务存储（store）')
  if (!gateway) throw new Error('执行对账需要会话网关（gateway）')
  if (!clock) throw new Error('执行对账需要时钟（clock）')

  let inflight = null

  const runIdFactory = () =>
    typeof ids?.reconciliation === 'function'
      ? ids.reconciliation()
      : `reconciliation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

  async function reconcile(options = {}) {
    const source = options?.source === 'startup' ? 'startup' : 'manual'
    // 同一实例上并发对账合并为一次，避免重复通知/重复续接。
    inflight ??= runReconciliation(source).finally(() => {
      inflight = null
    })
    return inflight
  }

  async function runReconciliation(source) {
    const startedAt = clock.now()
    const runId = runIdFactory()
    const snapshot = await store.read()
    const gaps = []
    const inspections = []

    const openAttempts = Object.values(snapshot.attempts ?? {})
      .filter((attempt) => attempt && OPEN_ATTEMPT_STATUSES.includes(attempt.status))
      .sort((left, right) =>
        String(left.taskId ?? '').localeCompare(String(right.taskId ?? '')) ||
        String(left.startedAt ?? '').localeCompare(String(right.startedAt ?? '')) ||
        String(left.id ?? '').localeCompare(String(right.id ?? '')),
      )
    const ports = { sessionInspection: false, deliveryInspection: false, backgroundInspection: false, git: false, mergeInspection: false }

    for (const attempt of openAttempts) {
      // 显式对账可能与仍在进行的派发竞争：只处理重启后的残留。
      if (source !== 'startup' && attempt.status === 'dispatching') {
        inspections.push({
          entry: {
            taskId: attempt.taskId,
            attemptId: attempt.id,
            subtaskId: attempt.subtaskId ?? null,
            kind: attempt.kind ?? null,
            phase: attempt.phase ?? null,
            previousStatus: attempt.status,
            at: startedAt,
            disposition: 'waiting',
            code: 'dispatch-in-progress',
            detail: '显式对账不处理 dispatching 中的尝试（可能与仍在进行的派发竞争）；重启对账会处理崩溃残留',
            evidence: null,
          },
        })
        continue
      }
      const result = await inspectOpenAttempt({
        state: snapshot,
        attempt,
        at: startedAt,
        gateway,
        git,
        resumeTurn,
        gaps,
      })
      inspections.push(result)
    }

    const integratingTasks = Object.values(snapshot.tasks ?? {})
      .filter((task) => task && task.status === 'integrating')
      .sort((left, right) => String(left.updatedAt ?? '').localeCompare(String(right.updatedAt ?? '')))
    for (const task of integratingTasks) {
      // 在途集成由进程内队列守卫；inspectIntegration 内部统一判定（pending → waiting）。
      inspections.push(
        await inspectIntegration({
          state: snapshot,
          task,
          at: startedAt,
          gateway,
          git,
          isIntegrationPending,
          resumeIntegration,
          gaps,
        }),
      )
    }

    // 端口可用性按本次实际核查结果如实标注：端口存在但宿主不支持/读取失败仍算「不可用」，
    // 没有可核查对象时回退到端口是否存在，避免恢复包伪造能力。
    const derivePort = (read, fallback) => {
      let sawUnavailable = false
      for (const inspection of inspections) {
        const value = read(inspection?.entry?.evidence)
        if (value === true) return true
        if (value === false) sawUnavailable = true
      }
      return sawUnavailable ? false : fallback
    }
    ports.sessionInspection = derivePort(
      (evidence) => (typeof evidence?.session?.available === 'boolean' ? evidence.session.available : null),
      typeof gateway.inspectSession === 'function',
    )
    ports.deliveryInspection = derivePort(
      (evidence) => (typeof evidence?.delivery?.available === 'boolean' ? evidence.delivery.available : null),
      typeof gateway.inspectDelivery === 'function',
    )
    ports.backgroundInspection = derivePort(
      (evidence) => (typeof evidence?.background?.available === 'boolean' ? evidence.background.available : null),
      typeof gateway.inspectBackground === 'function',
    )
    ports.git = derivePort(
      (evidence) => (typeof evidence?.worktree?.inspectionAvailable === 'boolean' ? evidence.worktree.inspectionAvailable : null),
      Boolean(git && typeof git.inspect === 'function'),
    )
    ports.mergeInspection = derivePort(
      (evidence) =>
        typeof evidence?.mergeInspection?.available === 'boolean'
          ? evidence.mergeInspection.available
          : evidence?.mergeInspection?.merged === null || evidence?.mergeInspection?.merged === true || evidence?.mergeInspection?.merged === false
            ? true
            : null,
      Boolean(git && typeof git.inspectMerge === 'function'),
    )

    const entries = []
    const applyFns = []
    for (const inspection of inspections) {
      if (!inspection || !inspection.entry) continue
      entries.push(inspection.entry)
      if (typeof inspection.apply === 'function') applyFns.push({ entry: inspection.entry, apply: inspection.apply })
    }

    const counts = emptyCounts()
    counts.inspected = entries.length
    for (const entry of entries) countDisposition(counts, entry.disposition)
    const finishedAt = clock.now()

    const report = {
      version: EXECUTION_RECONCILIATION_VERSION,
      id: runId,
      source,
      startedAt,
      finishedAt,
      counts,
      dispositions: [...RECONCILIATION_DISPOSITIONS],
      ports,
      entries: entries.slice(0, ENTRY_LIMIT),
      gaps,
    }

    await store.mutate((draft) => {
      if (!draft.reconciliation || typeof draft.reconciliation !== 'object') {
        draft.reconciliation = { latest: null, runs: [] }
      }
      // 1) 状态修复（幂等守卫在各自 apply 内依据当前状态判断）。
      for (const item of applyFns) {
        try {
          item.apply(draft, finishedAt)
        } catch {
          // 单个修复失败不阻断其余对账结论；缺口写入报告。
          gaps.push({ code: 'reconciliation-apply-failed', taskId: item.entry.taskId ?? null, attemptId: item.entry.attemptId ?? null })
        }
      }
      // 2) 把判定标注到尝试上（报告是完整依据的唯一副本）。
      for (const entry of entries) {
        if (!entry.attemptId) continue
        const attempt = draft.attempts?.[entry.attemptId]
        if (!attempt) continue
        attempt.reconciliation = {
          runId,
          at: finishedAt,
          disposition: entry.disposition,
          code: entry.code,
          detail: entry.detail,
        }
      }
      // 3) 持久化报告与运行历史。
      const runs = Array.isArray(draft.reconciliation.runs) ? draft.reconciliation.runs : []
      runs.push({ id: runId, source, startedAt, finishedAt, counts })
      draft.reconciliation.runs = runs.slice(-RUN_HISTORY_LIMIT)
      draft.reconciliation.latest = report
      // 4) 需要决策的对账结论产生 decision 通知（同任务合并为一条，去重交给通知模块）。
      if (typeof notify === 'function') {
        const byTask = new Map()
        for (const entry of entries) {
          if (entry.disposition !== 'needs_attention') continue
          if (!entry.taskId || !draft.tasks?.[entry.taskId]) continue
          const list = byTask.get(entry.taskId) ?? []
          list.push(entry)
          byTask.set(entry.taskId, list)
        }
        for (const [taskId, list] of byTask) {
          const task = draft.tasks[taskId]
          try {
            notify(draft, {
              taskId,
              attemptId: list[0]?.attemptId ?? null,
              type: 'decision',
              kind: 'execution-reconciliation',
              title: task?.title ?? null,
              detail: list
                .map((item) => `${item.code}${item.detail ? `（${truncate(item.detail, 120)}）` : ''}`)
                .join('；')
                .slice(0, MAX_DETAIL),
              at: finishedAt,
            })
          } catch {
            // 通知失败不影响对账结论落盘。
          }
        }
      }
    })

    return report
  }

  async function getReport() {
    const state = await store.read()
    return state.reconciliation?.latest ?? null
  }

  return { reconcile, getReport }
}

// 供 hub 视图复用：只读地从最近报告里取某任务的判定。
export function taskReconciliationView(latest, taskId) {
  const empty = { lastRunId: null, lastRunAt: null, needsAttention: [], statements: [] }
  if (!isObject(latest) || !nonEmptyString(taskId)) return empty
  const entries = (Array.isArray(latest.entries) ? latest.entries : []).filter((entry) => entry.taskId === taskId)
  if (entries.length === 0) {
    return { lastRunId: latest.id ?? null, lastRunAt: latest.finishedAt ?? null, needsAttention: [], statements: [] }
  }
  return {
    lastRunId: latest.id ?? null,
    lastRunAt: latest.finishedAt ?? null,
    needsAttention: entries
      .filter((entry) => entry.disposition === 'needs_attention')
      .map((entry) => ({
        attemptId: entry.attemptId ?? null,
        kind: entry.kind ?? null,
        code: entry.code ?? null,
        detail: truncate(entry.detail, MAX_DETAIL),
      })),
    statements: entries.map((entry) => ({
      attemptId: entry.attemptId ?? null,
      kind: entry.kind ?? null,
      disposition: entry.disposition ?? null,
      code: entry.code ?? null,
      detail: truncate(entry.detail, MAX_DETAIL),
      at: entry.at ?? null,
    })),
  }
}
