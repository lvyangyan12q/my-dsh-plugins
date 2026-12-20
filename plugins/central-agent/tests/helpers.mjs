/**
 * 测试用 fake 依赖：只实现中枢服务依赖的公开端口，记录调用供断言。
 * 不加载 cordis，不接触真实 DSH profile，也不写入工作区之外的真实数据。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CentralAgentService } from '../src/hub-service.js'
import { createTaskStore } from '../src/task-store.js'
import { isCodeTask } from '../src/acceptance.js'
import { deriveResultAcceptanceBinding } from '../src/result-acceptance-binding.js'
import { createResultAcceptanceCapability } from '../src/user-action-capability.js'
import { createFakeGit, createUserActionResolver } from './fake-git.mjs'

// 供 acceptance-e2e 等自建 harness 复用同一真实本地确认能力。
export { createResultAcceptanceCapability } from '../src/user-action-capability.js'

const clone = (value) => structuredClone(value)

export function createFakeClock(start = '2026-01-01T00:00:00.000Z') {
  let current = Date.parse(start)
  return {
    now() {
      const value = new Date(current).toISOString()
      current += 1000
      return value
    },
    set(iso) {
      current = Date.parse(iso)
    },
  }
}

export function createFakeIds(start = 0) {
  const counts = {}
  return {
    task: () => next('task'),
    subtask: () => next('subtask'),
    attempt: () => next('attempt'),
    session: () => next('session'),
    message: () => next('message'),
    report: () => next('report'),
    review: () => next('review'),
    history: () => next('history'),
    question: () => next('question'),
    approval: () => next('approval'),
    acceptance: () => next('acceptance'),
    notification: () => next('notification'),
    knowledgeMaintenance: () => next('maintenance'),
    knowledgeEffect: () => next('knowledge-effect'),
    _counts: counts,
  }
  function next(prefix) {
    counts[prefix] = (counts[prefix] ?? start) + 1
    return `${prefix}-${counts[prefix]}`
  }
}

/**
 * fake 会话网关。
 * - `behavior.actualSessionId` 模拟宿主返回与请求不同的会话身份。
 * - `behavior.readOnlyEnforced=false` 模拟宿主无法确认 read-only 生效（服务必须 fail closed）。
 * - `behavior.createThrows/promptThrows` 模拟派发失败。
 *
 * 停止端口（票 13）：
 * - `calls.cancel / calls.inspect / calls.removePending / calls.inspectBackground / calls.cancelBackground`
 *   记录服务层实际调用的停止动作；`onCancel` 钩子用于断言“先持久推进 stopEpoch/stopping，再取消”。
 * - `setSessionState(sessionId, patch)` 配置宿主侧状态（active/running/queue/pendingInput）；
 *   `cancelResult` 为 `accepted`（默认）/ `not-found` / `subagent-owned` / `throws`。
 * - `setBackground(sessionId, { jobs, subagents, supported? })` 模拟后台任务与子会话。
 * - `inspectUnsupported / removeUnsupported / backgroundUnsupported` 模拟宿主缺少对应能力。
 */
export function createFakeGateway({ actualSessionId = (request) => `host-${request.sessionId}` } = {}) {
  const calls = {
    create: [],
    prompt: [],
    cancel: [],
    inspect: [],
    removePending: [],
    inspectBackground: [],
    cancelBackground: [],
    waitIdle: [],
  }
  const behavior = {
    actualSessionId,
    readOnlyEnforced: true,
    workspaceId: 'ws-host-1',
    createThrows: null,
    promptThrows: null,
    promptAccepted: true,
    onCancel: null,
    cancelResult: 'accepted',
    cancelLeavesRunning: false,
    inspectUnsupported: false,
    inspectErrors: new Map(),
    removeUnsupported: false,
    removeResult: 'accepted',
    backgroundUnsupported: false,
  }
  /** @type {Map<string, { active: boolean, running: boolean, queue: object[], pendingInput: string[] }>} */
  const sessionStates = new Map()
  /** @type {Map<string, { supported: object, jobs: object[], subagents: object[], errors: object[] }>} */
  const backgrounds = new Map()

  const newState = () => ({ active: true, running: false, queue: [], pendingInput: [] })
  const stateOf = (sessionId) => {
    if (!sessionStates.has(sessionId)) sessionStates.set(sessionId, newState())
    return sessionStates.get(sessionId)
  }
  const backgroundOf = (sessionId) => {
    if (!backgrounds.has(sessionId)) {
      backgrounds.set(sessionId, { supported: { jobs: true, subagents: true }, jobs: [], subagents: [], errors: [] })
    }
    return backgrounds.get(sessionId)
  }
  const queueView = (state) =>
    Array.isArray(state.queue)
      ? state.queue.map((item) => ({
          itemId: item.itemId ?? item.id,
          rpcId: item.rpcId ?? null,
          placement: item.placement ?? 'queued',
        }))
      : null

  return {
    calls,
    behavior,
    setSessionState(sessionId, patch = {}) {
      Object.assign(stateOf(sessionId), clone(patch))
      return stateOf(sessionId)
    },
    sessionState(sessionId) {
      return clone(stateOf(sessionId))
    },
    setBackground(sessionId, config = {}) {
      const current = backgroundOf(sessionId)
      Object.assign(current, clone(config))
      return current
    },
    async createSession(request) {
      calls.create.push(clone(request))
      if (behavior.createThrows) throw behavior.createThrows
      const actual =
        typeof behavior.actualSessionId === 'function'
          ? behavior.actualSessionId(request, calls.create.length - 1)
          : behavior.actualSessionId
      const sessionId = actual ?? request.sessionId
      sessionStates.set(sessionId, newState())
      return {
        sessionId,
        workspaceId: behavior.workspaceId,
        sandboxMode: request.sandboxMode,
        readOnlyEnforced: behavior.readOnlyEnforced,
      }
    },
    async prompt(request) {
      calls.prompt.push(clone(request))
      if (behavior.promptThrows) throw behavior.promptThrows
      // 宿主接纳提示即进入回合：停止核查默认应看到 running（取消后才收敛）。
      stateOf(request.sessionId).running = true
      return { accepted: behavior.promptAccepted }
    },
    // ------------------------------------------------------------ 停止端口
    async cancelSession({ sessionId } = {}) {
      calls.cancel.push({ sessionId })
      if (behavior.onCancel) await behavior.onCancel({ sessionId })
      const result = behavior.cancelResult
      if (result === 'not-found') return { accepted: false, code: 'session/not-found' }
      if (result === 'subagent-owned') {
        return { accepted: false, code: 'session/agent-busy', message: 'session is owned by subagent routing' }
      }
      if (result === 'throws') throw new Error('cancel transport failed')
      const state = stateOf(sessionId)
      if (!behavior.cancelLeavesRunning) state.running = false
      return { accepted: true }
    },
    async inspectSession({ sessionId } = {}) {
      calls.inspect.push({ sessionId })
      if (behavior.inspectUnsupported) return { supported: false }
      const injected = behavior.inspectErrors.get(sessionId)
      if (injected) return { supported: true, error: clone(injected) }
      const state = sessionStates.get(sessionId)
      if (!state) {
        return { supported: true, available: false, cold: true, active: false, running: false, queue: null, pendingInput: [] }
      }
      return {
        supported: true,
        available: true,
        active: state.active !== false,
        running: state.running === true,
        queue: queueView(state),
        pendingInput: [...(state.pendingInput ?? [])],
      }
    },
    async removePendingInput({ sessionId, itemId } = {}) {
      calls.removePending.push({ sessionId, itemId })
      if (behavior.removeUnsupported) return { accepted: false, code: 'host-queue-removal-unavailable' }
      if (behavior.removeResult === 'not-found') {
        return { accepted: false, code: 'session/queue-item-not-found' }
      }
      if (behavior.removeResult === 'throws') throw new Error('queue removal failed')
      const state = stateOf(sessionId)
      const before = Array.isArray(state.queue) ? state.queue.length : 0
      state.queue = (state.queue ?? []).filter((item) => (item.itemId ?? item.id) !== itemId)
      return { accepted: state.queue.length < before || before === 0 }
    },
    async waitForSessionIdle({ sessionId, timeoutMs = 0 } = {}) {
      calls.waitIdle.push({ sessionId, timeoutMs })
      const state = sessionStates.get(sessionId)
      if (!state) {
        return { supported: true, reason: 'idle', state: { active: false, running: false, queue: null, pendingInput: [] } }
      }
      return {
        supported: true,
        reason: state.running ? 'timeout' : 'idle',
        state: {
          active: state.active !== false,
          running: state.running === true,
          queue: queueView(state),
          pendingInput: [...(state.pendingInput ?? [])],
        },
      }
    },
    async inspectBackground({ sessionId } = {}) {
      calls.inspectBackground.push({ sessionId })
      if (behavior.backgroundUnsupported) {
        return { supported: { jobs: false, subagents: false }, jobs: [], subagents: [], errors: [] }
      }
      const current = backgroundOf(sessionId)
      return clone({
        supported: current.supported ?? { jobs: true, subagents: true },
        jobs: current.jobs ?? [],
        subagents: current.subagents ?? [],
        errors: current.errors ?? [],
      })
    },
    async cancelBackground({ sessionId } = {}) {
      calls.cancelBackground.push({ sessionId })
      const current = backgroundOf(sessionId)
      const killed = []
      const interrupted = []
      current.jobs = (current.jobs ?? []).map((job) => {
        if (job.status !== 'running' && job.status !== 'stopping') return job
        killed.push(job.id)
        return { ...job, status: 'killed' }
      })
      current.subagents = (current.subagents ?? []).map((child) => {
        if (child.activity !== 'running') return child
        interrupted.push(child.sessionId)
        return { ...child, activity: 'inactive' }
      })
      return {
        jobs: { killed, failed: [] },
        subagents: { interrupted, failed: [] },
      }
    },
  }
}

export function promptText(call) {
  const blocks = Array.isArray(call?.content) ? call.content : []
  return blocks.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n')
}

let maintenanceActionSeq = 0

/**
 * 模拟用户发起知识维护：登记 `kind:'knowledge-maintenance'` 的宿主可信动作，
 * 并把 `actionId` 补进请求（`requester` 由服务端从可信动作派生，不再由调用方提供）。
 */
export function registerKnowledgeMaintenanceAction(h, input, actionId = null) {
  const id = actionId ?? `maintenance-action-${++maintenanceActionSeq}`
  h.userActionResolver.register(id, { taskId: input?.taskId ?? null, kind: 'knowledge-maintenance' })
  return { ...input, actionId: id }
}

/** 离线测试里用于结果验收的中枢绑定 fixture（真实契约仍要求服务层核对精确绑定）。 */
export const TEST_HUB_BINDING = Object.freeze({
  sessionId: 'hub-session-1',
  boundAt: '2026-11-09T00:00:00.000Z',
})

/**
 * 集中验收辅助（task-67）：与生产同构的「本地单次确认能力 + 结果 binding 派生」。
 *
 * - 纯分析任务保持旧路径：登记 `kind:'acceptance'` 的宿主用户动作后调用 acceptResult；
 * - 代码任务按 task-66 契约：`deriveResultAcceptanceBinding` 派生具体结果身份，
 *   `createResultAcceptanceCapability().runGranted(...)` 产生本地单次确认，
 *   再以 `expectedBinding + expectedHubBinding` 调 acceptResult；
 * - 不直接写 acceptance/integration 事实，不伪造成功；派生失败时交给服务显式拒绝。
 *
 * @param {{ service: object, deps: object, capability?: object }} input
 */
export function createAcceptanceToolkit({ service, deps, capability = createResultAcceptanceCapability() } = {}) {
  if (!service || !deps?.store) throw new Error('createAcceptanceToolkit 需要 service 与 deps.store')
  let actionSeq = 0
  /** 在模拟宿主注册表里登记一个用户动作（默认普通方案批准）。 */
  const registerAction = (kind, taskId, actionId = `${kind}-action-${++actionSeq}`) => {
    if (typeof deps.userActionResolver?.register !== 'function') {
      throw new Error('当前 harness 未注入用户动作注册表，无法登记动作')
    }
    deps.userActionResolver.register(actionId, { taskId, kind })
    return actionId
  }
  /** 确保测试任务有可核对的中枢绑定；已有绑定则沿用（不覆盖真实归属语义）。 */
  const ensureHubBinding = async (taskId, hubBinding = { ...TEST_HUB_BINDING }) => {
    const state = await deps.store.read()
    const existing = state.hubBindings?.[taskId]
    if (existing) return { ...existing }
    await deps.store.mutate((draft) => {
      draft.hubBindings ??= {}
      draft.hubBindings[taskId] = { ...hubBinding }
    })
    return { ...hubBinding }
  }
  const accept = async (taskId, { note = null, actionId = null } = {}) => {
    const state = await deps.store.read()
    const task = state.tasks?.[taskId]
    if (!task || !isCodeTask(task)) {
      // 纯分析任务：保留既有可信用户动作路径。
      const id = actionId ?? registerAction('acceptance', taskId)
      return service.acceptResult(taskId, { actionId: id, note })
    }
    // 代码任务：派生当前具体结果（已验收时回退到冻结的结果身份，供幂等重放核对）。
    const derived = deriveResultAcceptanceBinding(state, taskId)
    const expectedBinding = derived.ok
      ? derived.binding
      : state.tasks?.[taskId]?.acceptance?.resultBinding ?? null
    if (!expectedBinding) {
      // 不能派生出可核对结果时交给服务显式拒绝（不伪造 expectedBinding/成功）。
      return service.acceptResult(taskId, { actionId: null })
    }
    const hubBinding = await ensureHubBinding(taskId)
    return capability.runGranted(
      expectedBinding,
      (grantedActionId) =>
        service.acceptResult(taskId, {
          actionId: grantedActionId,
          note,
          expectedBinding,
          expectedHubBinding: hubBinding,
        }),
      { hubSessionId: hubBinding.sessionId, hubBinding },
    )
  }
  return { capability, accept, registerAction, ensureHubBinding }
}

/** 每个测试独立临时工作区 + 数据目录 + 全套 fake 依赖。 */
export function createHarness(
  t,
  {
    workspaceName = 'workspace',
    dataDir = null,
    gateway = null,
    reviewScheduler = null,
    git = null,
    worktreeRoot = null,
    userActionResolver = undefined,
    verification = null,
    knowledge = null,
    knowledgeWriter = null,
    knowledgeMaintenanceChecker = null,
    artifacts = null,
  } = {},
) {
  const workspace = mkdtempSync(join(tmpdir(), `ca-${workspaceName}-`))
  const dir = dataDir ?? mkdtempSync(join(tmpdir(), 'ca-data-'))
  const worktreeRootDir = worktreeRoot ?? mkdtempSync(join(tmpdir(), 'ca-worktrees-'))
  t.after(() => {
    rmSync(workspace, { recursive: true, force: true })
    if (!dataDir) rmSync(dir, { recursive: true, force: true })
    if (!worktreeRoot) rmSync(worktreeRootDir, { recursive: true, force: true })
  })
  const deps = {
    store: createTaskStore({ dir }),
    gateway: gateway ?? createFakeGateway(),
    clock: createFakeClock(),
    ids: createFakeIds(),
    reviewScheduler,
    git: git ?? createFakeGit(),
    worktreeRoot: worktreeRootDir,
    // 显式传 null 表示「宿主没有用户动作注册表」，用于验证 fail closed；未传则用模拟注册表。
    userActionResolver: userActionResolver === undefined ? createUserActionResolver() : userActionResolver,
    implementationSandboxMode: 'workspace-write',
    integrationVerification: verification,
    knowledge,
    knowledgeWriter,
    knowledgeMaintenanceChecker,
    artifacts,
  }
  // task-67：集中注入真实本地单次确认能力；代码任务验收由 createAcceptanceToolkit 统一处理。
  const resultAcceptanceCapability = createResultAcceptanceCapability()
  deps.resultAcceptanceResolver = resultAcceptanceCapability.resolver
  const service = new CentralAgentService(deps)
  const acceptance = createAcceptanceToolkit({ service, deps, capability: resultAcceptanceCapability })
  return {
    workspace,
    dir,
    worktreeRoot: worktreeRootDir,
    verification: deps.integrationVerification,
    ...deps,
    service,
    resultAcceptanceCapability,
    ...acceptance,
    makeService({
      gateway: nextGateway = null,
      ids = null,
      knowledge: nextKnowledge = undefined,
      knowledgeWriter: nextKnowledgeWriter = undefined,
      knowledgeMaintenanceChecker: nextChecker = undefined,
    } = {}) {
      return new CentralAgentService({
        ...deps,
        gateway: nextGateway ?? deps.gateway,
        ...(ids ? { ids } : {}),
        ...(nextKnowledge !== undefined ? { knowledge: nextKnowledge } : {}),
        ...(nextKnowledgeWriter !== undefined ? { knowledgeWriter: nextKnowledgeWriter } : {}),
        ...(nextChecker !== undefined ? { knowledgeMaintenanceChecker: nextChecker } : {}),
      })
    },
  }
}

/**
 * 用同一数据目录重建服务，模拟进程重启（新 store 实例、新 fake gateway）。
 * 标识从 100 起，避免与重启前已落盘的 attempt/task 等 ID 冲突；
 * 其余依赖（批准来源、git、worktreeRoot 等）可按需覆盖。
 */
export function reopenService(harness, { gateway = createFakeGateway(), ids = createFakeIds(100), clock = createFakeClock(), ...overrides } = {}) {
  return new CentralAgentService({
    store: createTaskStore({ dir: harness.dir }),
    gateway,
    clock,
    ids,
    ...overrides,
  })
}

export function createTempDir(t, prefix = 'ca-extra-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export function makeGitWorkspace(t) {
  const workspace = mkdtempSync(join(tmpdir(), 'ca-git-'))
  mkdirSync(join(workspace, '.git'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  return workspace
}

/** 执行会话应输出的结构化分析报告（可覆盖字段用于失败路径）。 */
export function analysisReportText(overrides = {}) {
  const report = {
    kind: 'analysis',
    summary: '入口位于 src/index.js，配置从 config.json 读取。',
    findings: ['入口只导出 setup 与 start。', '配置读取没有校验版本。'],
    evidence: [{ path: 'src/index.js', lineStart: 1, lineEnd: 20, quote: 'export function setup(ctx)' }],
    ...overrides,
  }
  return ['分析完成。', '```json', JSON.stringify(report), '```', '以上是结论。'].join('\n')
}

/** 独立审查会话应输出的结构化审查结论。 */
export function reviewVerdictText(overrides = {}) {
  const verdict = {
    kind: 'review',
    verdict: 'passed',
    summary: '证据可定位，结论与证据一致。',
    blocking: [],
    ...overrides,
  }
  return ['审查完成。', '```json', JSON.stringify(verdict), '```'].join('\n')
}

/** 实施会话应输出的结构化实施报告（执行自报，不是验收证据）。 */
export function implementationReportText(overrides = {}) {
  const report = {
    kind: 'implementation',
    summary: '调整了入口装配并补充配置校验。',
    changes: [{ path: 'src/index.js', note: '调整入口装配' }],
    verification: [{ command: 'node --test tests/index.test.mjs', result: 'passed' }],
    unverified: ['未在真实宿主环境验证'],
    ...overrides,
  }
  return ['实施完成。', '```json', JSON.stringify(report), '```', '以上是实施结果。'].join('\n')
}

/**
 * 把任务推进到 `implementing`（审查通过 → 批准 → 显式开始修改）。
 * 返回 { h, task, implAttempt, implSession }。
 */
export async function driveToImplemented(h, { actionId = 'impl-action-1', planVersion = 'plan-1', scopeSummary = '只调整 src/index.js 的入口装配' } = {}) {
  const reviewed = await driveToReviewed(h)
  h.userActionResolver.register(actionId, { taskId: reviewed.id })
  const approved = await h.service.approvePlan(reviewed.id, { planVersion, scopeSummary, actionId })
  if (approved.outcome !== 'approved') throw new Error(`批准失败：${approved.outcome}`)
  const started = await h.service.startImplementation(reviewed.id, { planVersion })
  if (started.outcome !== 'implementation_started') throw new Error(`进入实施失败：${started.outcome}`)
  const implAttempt = started.task.attempts.find((attempt) => attempt.kind === 'implementation')
  return { h, task: started.task, implAttempt, implSession: started.task.implementation.sessionId }
}

/**
/**
 * 把任务推进到 `implementing`：分析 → 审查 → 批准 → 开始修改（worktree + 实施会话）。
 * 返回任务视图（含 worktree / implementation）。用于停止测试核查“已产生的影响”。
 */
export async function driveToImplementationStarted(
  h,
  { actionId = 'user-action-stop', scopeSummary = '只调整入口装配', handoffReason = '转入实施' } = {},
) {
  const reviewed = await driveToReviewed(h)
  h.userActionResolver.register(actionId, { taskId: reviewed.id })
  const approved = await h.service.approvePlan(reviewed.id, {
    planVersion: reviewed.plan.version,
    scopeSummary,
    actionId,
  })
  if (approved.outcome !== 'approved') throw new Error(`批准未生效：${approved.outcome}`)
  const started = await h.service.startImplementation(reviewed.id, {
    planVersion: reviewed.plan.version,
    handoffReason,
  })
  if (started.outcome !== 'implementation_started') throw new Error(`实施未开始：${started.outcome}`)
  return started.task
}

/**
 * 把代码任务推进到 `reviewed`：实施回合结束 → 独立只读实施审查通过。
 * 返回 { h, task, implAttempt, implSession, reviewAttempt }。
 */
export async function driveToCodeReviewed(
  h,
  {
    actionId = 'impl-action-1',
    planVersion = 'plan-1',
    scopeSummary = '只调整 src/index.js 的入口装配',
    verdict = 'passed',
  } = {},
) {
  const flow = await driveToImplemented(h, { actionId, planVersion, scopeSummary })
  await h.service.onSessionTurnEnd(flow.implSession, {
    requestId: flow.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(),
  })
  const pending = await h.service.getTask(flow.task.id)
  const reviewAttempt = pending.attempts.filter((attempt) => attempt.kind === 'review' && attempt.phase === 'implementation').at(-1)
  if (!reviewAttempt) throw new Error('实施审查尝试未派发')
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({ verdict }),
  })
  const task = await h.service.getTask(flow.task.id)
  return { ...flow, task, reviewAttempt }
}

/**
 * 把代码任务推进到 `accepted`（票 15）：审查通过 → 用户验收。
 * 集成批准仍需要单独动作与独立的用户动作来源。
 */
export async function driveToAccepted(h, options = {}) {
  const flow = await driveToCodeReviewed(h, options)
  // 验收来源必须是可信用户动作：harness 的 accept() 会先登记 `kind:'acceptance'` 的模拟宿主动作。
  const task = await h.accept(flow.task.id, { note: '验收通过' })
  return { ...flow, task }
}

/**
 * 把任务推进到 `reviewed`：提交分析 → 记录分析报告 → 独立审查通过。
 * 返回任务视图（含 `plan.version`）。
 */
export async function driveToReviewed(h, { description = '分析入口文件与配置读取方式' } = {}) {
  const submitted = await h.service.submit({ workspace: h.workspace, description })
  if (submitted.outcome !== 'dispatched') throw new Error(`提交未派发：${submitted.outcome}`)
  await h.service.onSessionTurnEnd(submitted.task.analysis.sessionId, {
    requestId: submitted.task.attempts[0].requestId,
    reason: { kind: 'completed' },
    finalText: analysisReportText(),
  })
  const mid = await h.service.getTask(submitted.task.id)
  const reviewAttempt = mid.attempts.find((attempt) => attempt.kind === 'review')
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText(),
  })
  return h.service.getTask(submitted.task.id)
}
