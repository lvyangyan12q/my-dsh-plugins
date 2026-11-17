/**
 * 测试用 fake 依赖：只实现中枢服务依赖的公开端口，记录调用供断言。
 * 不加载 cordis，不接触真实 DSH profile，也不写入工作区之外的真实数据。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CentralAgentService } from '../src/hub-service.js'
import { createTaskStore } from '../src/task-store.js'
import { createFakeGit, createUserActionResolver } from './fake-git.mjs'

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
 */
export function createFakeGateway({ actualSessionId = (request) => `host-${request.sessionId}` } = {}) {
  const calls = { create: [], prompt: [] }
  const behavior = {
    actualSessionId,
    readOnlyEnforced: true,
    workspaceId: 'ws-host-1',
    createThrows: null,
    promptThrows: null,
    promptAccepted: true,
  }
  return {
    calls,
    behavior,
    async createSession(request) {
      calls.create.push(clone(request))
      if (behavior.createThrows) throw behavior.createThrows
      const actual =
        typeof behavior.actualSessionId === 'function'
          ? behavior.actualSessionId(request, calls.create.length - 1)
          : behavior.actualSessionId
      return {
        sessionId: actual ?? request.sessionId,
        workspaceId: behavior.workspaceId,
        sandboxMode: request.sandboxMode,
        readOnlyEnforced: behavior.readOnlyEnforced,
      }
    },
    async prompt(request) {
      calls.prompt.push(clone(request))
      if (behavior.promptThrows) throw behavior.promptThrows
      return { accepted: behavior.promptAccepted }
    },
  }
}

export function promptText(call) {
  const blocks = Array.isArray(call?.content) ? call.content : []
  return blocks.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n')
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
    userActionResolver = null,
    verification = null,
    knowledge = null,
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
    userActionResolver: userActionResolver ?? createUserActionResolver(),
    implementationSandboxMode: 'workspace-write',
    integrationVerification: verification,
    knowledge,
  }
  const service = new CentralAgentService(deps)
  return {
    workspace,
    dir,
    worktreeRoot: worktreeRootDir,
    verification: deps.integrationVerification,
    ...deps,
    service,
    makeService({ gateway: nextGateway = null, ids = null, knowledge: nextKnowledge = undefined } = {}) {
      return new CentralAgentService({
        ...deps,
        gateway: nextGateway ?? deps.gateway,
        ...(ids ? { ids } : {}),
        ...(nextKnowledge !== undefined ? { knowledge: nextKnowledge } : {}),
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
  const task = await h.service.acceptResult(flow.task.id, { by: 'user-test', note: '验收通过' })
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
