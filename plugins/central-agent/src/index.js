/**
 * 中枢（central-agent）v0.1 插件入口（Host 侧，ESM 无构建）。
 *
 * apply 时通过 `ctx.connection.fetch` 注册 `/api/central-agent/*`；宿主会话网关、
 * 任务存储、时钟与标识生成按 `config` / `config.deps` 注入，缺省时用真实 DSH 服务。
 * 缺少宿主服务或数据目录时插件仍加载，路由返回 503 并给出原因，而不是 404 或崩溃。
 *
 * 本包已实现「指定工作区 → 只读分析 → 独立只读审查 → 用户接受」、「向原任务可靠补充
 * 要求/回答问题」、「方案批准 → 显式开始修改 → 确认基线、创建/复用 worktree → 受限实施
 * 会话 → 实施结果独立只读审查 → 原批准范围内自动返工一轮并复审」、「换中枢会话 →
 * 恢复包 + 通知分级」、「输入投递中断后的恢复对账（重启时自动跑一次）」、
 * 「按 Wiki 索引提供最小背景包」、「审查通过/验收后的独立复盘草稿 + 用户确认只写任务记录」、
 * 「停止任务 → 禁止新派发 → 取消/处置残留 → 三态核实 → 显式恢复」、「用户验收 → 单独批准集成
 * → 按目标串行合并 → 合并后重新验证 → 完成」、「跨工作区分析 → 统一方案 → 统一批准 → 逐子任务
 * 独立 worktree 实施/审查 → 联调证据 → 验收 → 串行集成」、「明确维护请求后的受控知识维护
 * （政策前置、范围受限、并发检测、一致性校验与回滚）」、「派发知识使用记录 → 后续任务复用验证 →
 * 效果标注（票 24）」、「实施/集成中断后的只读对账、按证据续接、旧执行尝试隔离（重启时自动跑一次）」
 * 与「集成验证成功且安全条件全部满足后清理任务 worktree 与已合并本地任务分支」十五个切片。
 */
import { nonEmptyString } from './util/strings.js'
import { join } from 'node:path'
import { createTaskStore } from './task-store.js'
import { CentralAgentService } from './hub-service.js'
import { systemClock } from './clock.js'
import { createIdFactory } from './ids.js'
import { registerRoutes } from './routes.js'
import { createHubFacade } from './hub-facade.js'
import { createHubConfirmation, createHubAdoptionConfirmation } from './hub-confirmation.js'
import { createHubStartImplementationConfirmation } from './start-confirmation.js'
import { createHubResultAcceptanceConfirmation } from './result-acceptance-confirmation.js'
import { createHubAnalysisRevisionConfirmation } from './analysis-revision-confirmation.js'
import { createAnalysisRevisionCapability } from './analysis-revision.js'
import { createUserActionCapabilities, createResultAcceptanceCapability } from './user-action-capability.js'
import { createGitWorktreePort } from './worktree.js'
import { createFileKnowledgeSource } from './knowledge-source.js'
import { createFileKnowledgeWriter } from './knowledge-writer.js'
import { createIndexConsistencyChecker } from './index-consistency.js'
import { buildKnowledgeContext, DEFAULT_KNOWLEDGE_LIMITS } from './context-pack.js'
import {
  createHostGateway,
  missingHostServices,
  REQUIRED_HOST_SERVICES,
} from './host-gateway.js'

export { REQUIRED_HOST_SERVICES }
export { missingHostServices }
export { createHostGateway }

/**
 * 每次调用都从宿主同步权威注册表动态读取 live Agent（不缓存、不回退 async）。
 *
 * 数据源与宿主 `ApiSessionAgentController` 判断 live 的来源一致：`ctx.agents.get(sessionId)`。
 * 缺 `agents` 服务、`get` 不是函数、get 抛错或返回 undefined → null（调用方 failclosed）。
 * 注意：这里只返回“调用时刻仍在注册表中的 Agent 实例”；不得把结果长期缓存为 live。
 * @param {any} host Cordis 上下文（真实宿主或注入 scope）
 * @returns {(sessionId: string) => any | null}
 */
export function createLiveAgentLookup(host) {
  return function lookupLiveAgent(sessionId) {
    try {
      if (!host || typeof host.get !== 'function') return null
      const registry = host.get('agents')
      if (!registry || typeof registry.get !== 'function') return null
      return registry.get(sessionId) ?? null
    } catch {
      return null
    }
  }
}
export { CentralAgentService }
export { createTaskStore }
export { registerRoutes }
export { createGitWorktreePort }
export { IntegrationCoordinator } from './integration-service.js'
export { CleanupCoordinator, hasCleanupPorts } from './cleanup-service.js'
export {
  CLEANUP_OUTCOME,
  CLEANUP_REASON,
  CLEANUP_STATUS,
  cleanupView,
  collectCleanupUnits,
  normalizePreservedRefs,
  taskCleanupGate,
} from './cleanup-checks.js'
export { createSerialQueue, integrationTargetKey } from './integration-queue.js'
export { createFileKnowledgeSource }
export { createFileKnowledgeWriter, contentHash, WRITER_CODES } from './knowledge-writer.js'
export { createIndexConsistencyChecker, resolveLinkCandidates } from './index-consistency.js'
export {
  KnowledgeMaintenanceCoordinator,
  MAINTENANCE_STATUS,
  MAINTENANCE_ERROR_CODES,
  normalizeKnowledgeMaintenanceRequest,
  knowledgeMaintenanceView,
} from './knowledge-maintenance.js'
export { buildKnowledgeContext, DEFAULT_KNOWLEDGE_LIMITS }
export {
  buildKnowledgeUsage,
  knowledgeUsageView,
  KNOWLEDGE_USAGE_VERSION,
  KNOWLEDGE_USAGE_STATUS,
} from './knowledge-usage.js'
export {
  buildReuseVerification,
  collectKnowledgeUsageFacts,
  matchesMaintainedFile,
  normalizeReusePath,
  pickMaintenanceRecord,
  KnowledgeReuseCoordinator,
  REUSE_VERIFICATION_VERSION,
  REUSE_CLAIM_REASONS,
} from './reuse-verification.js'
export {
  collectTaskKnowledgeEffects,
  knowledgeEffectView,
  normalizeKnowledgeEffect,
  KNOWLEDGE_EFFECT_VERSION,
  KNOWLEDGE_EFFECT_OUTCOMES,
  KNOWLEDGE_EFFECT_SOURCES,
} from './knowledge-effect.js'
export { RetrospectiveCoordinator } from './retrospective-service.js'
export {
  buildRetrospectiveFacts,
  composeRetrospectiveRecord,
  parseRetrospectiveDraft,
  retrospectiveContentHash,
  retrospectiveView,
} from './retrospective-draft.js'
export { buildRecoveryPackage, RECOVERY_VERSION } from './recovery.js'
export {
  createExecutionReconciler,
  EXECUTION_RECONCILIATION_VERSION,
  RECONCILIATION_DISPOSITIONS,
  OPEN_ATTEMPT_STATUSES,
  taskReconciliationView,
} from './execution-reconciliation.js'
export { StopCoordinator } from './stop-service.js'
export {
  STOP_STATUSES,
  STOP_FENCE_STATUSES,
  STOP_DISPATCH_ERROR_CODES,
  assertDispatchAllowed,
  currentStopEpoch,
  isAttemptEpochCurrent,
  isStopFenced,
  stopFenceCode,
  stopRecord,
} from './stop-epoch.js'
export {
  recordNotification,
  listNotifications,
  notificationDedupeKey,
  NOTIFICATION_TYPES,
  NOTIFICATION_STATUS_PENDING,
  NOTIFICATION_STATUS_ACKNOWLEDGED,
  DEFAULT_NOTIFICATION_MERGE_WINDOW_MS,
} from './notifications.js'

export const name = 'central-agent'
export const inject = ['connection']

const DEFAULT_UNAVAILABLE = '中枢服务未配置（缺少任务存储或会话网关）'

/**
 * 解析知识接入配置（票 21）：`config.knowledge` 可直接给 `source`，
 * 也可给 `root` 由本函数创建只读文件知识源。未配置/无根时返回 null（服务降级）。
 * @param {object} config
 */
export function resolveKnowledgeConfig(config = {}) {
  const raw = config.knowledge
  if (!raw || typeof raw !== 'object') return null
  if (raw.source && typeof raw.source === 'object') {
    return { source: raw.source, topic: raw.topic ?? null, limits: raw.limits ?? null }
  }
  if (!nonEmptyString(raw.root)) return null
  const source = createFileKnowledgeSource({
    root: raw.root.trim(),
    ...(raw.policyPaths !== undefined ? { policyPaths: raw.policyPaths } : {}),
    ...(raw.masterIndexPath !== undefined ? { masterIndexPath: raw.masterIndexPath } : {}),
    ...(raw.topicIndexPattern !== undefined ? { topicIndexPattern: raw.topicIndexPattern } : {}),
    ...(raw.articleRoot !== undefined ? { articleRoot: raw.articleRoot } : {}),
    ...(raw.clock !== undefined ? { clock: raw.clock } : {}),
  })
  return { source, topic: raw.topic ?? null, limits: raw.limits ?? null }
}

/**
 * 解析知识维护配置（票 23）：写入端口必须**显式**配置维护根，绝不因为配置了只读知识源
 * 就默认获得写权限。优先级：注入的 writer > `config.knowledgeWriter` >
 * `config.knowledgeMaintenance.root` / `config.knowledge.maintenanceRoot`。
 * 未配置时返回 `writer:null`（维护请求返回 503 `knowledge-maintenance-unavailable`）。
 * @param {object} config
 * @param {object} [deps]
 * @returns {{ writer: object | null, checker: Function | null }}
 */
export function resolveKnowledgeMaintenanceConfig(config = {}, deps = {}) {
  const raw = config.knowledgeMaintenance
  const checker =
    (typeof deps.knowledgeMaintenanceChecker === 'function' ? deps.knowledgeMaintenanceChecker : null) ??
    (typeof config.knowledgeMaintenanceChecker === 'function' ? config.knowledgeMaintenanceChecker : null) ??
    (raw && typeof raw.checker === 'function' ? raw.checker : null)
  const injectedWriter = deps.knowledgeWriter ?? config.knowledgeWriter ?? null
  if (injectedWriter) return { writer: injectedWriter, checker }
  const root = raw?.root ?? config.knowledge?.maintenanceRoot ?? null
  if (!nonEmptyString(root)) return { writer: null, checker }
  return { writer: createFileKnowledgeWriter({ root: root.trim() }), checker }
}

/**
 * 单一服务装配工厂：`createService`（显式注入依赖）与 `createHostService`（真实 Host 服务）
 * 共用同一份参数映射，避免两条装配路径分叉（历史缺陷：Host 路径漏传 `integrationService`）。
 *
 * 缺省值按调用路径传入：进程内测试路径的 `git` / `worktreeRoot` 缺省为 null，
 * Host 路径缺省为真实 git 端口与 `<dataDir>/worktrees`；其余参数两条路径完全一致。
 * @param {{ config?: object, deps?: object, store: object, gateway: object,
 *   defaultGit?: object | null, defaultWorktreeRoot?: string | null }} input
 * @returns {CentralAgentService}
 */
function assembleService({ config = {}, deps = {}, store, gateway, defaultGit = null, defaultWorktreeRoot = null }) {
  const maintenance = resolveKnowledgeMaintenanceConfig(config, deps)
  return new CentralAgentService({
    store,
    gateway,
    clock: deps.clock ?? config.clock ?? systemClock,
    ids: deps.ids ?? config.ids ?? createIdFactory(),
    reviewScheduler: deps.reviewScheduler ?? config.reviewScheduler ?? null,
    git: deps.git ?? config.git ?? defaultGit,
    worktreeRoot: deps.worktreeRoot ?? config.worktreeRoot ?? defaultWorktreeRoot,
    userActionResolver: deps.userActionResolver ?? config.userActionResolver ?? null,
    resultAcceptanceResolver: deps.resultAcceptanceResolver ?? config.resultAcceptanceResolver ?? null,
    analysisRevisionResolver: deps.analysisRevisionResolver ?? config.analysisRevisionResolver ?? null,
    implementationSandboxMode: deps.implementationSandboxMode ?? config.implementationSandboxMode ?? null,
    // 集成协调器可注入替代实现（测试/宿主）；两条装配路径都必须透传（否则配置面分叉）。
    integrationService: deps.integrationService ?? config.integrationService ?? null,
    // 集成合并后的验证端口：宿主/测试注入；缺省时集成批准 fail closed（500 integration-ports-missing）。
    integrationVerification: deps.integrationVerification ?? config.integrationVerification ?? null,
    integrationQueue: deps.integrationQueue ?? config.integrationQueue ?? null,
    // 票 16：产物保存校验端口；缺省时显式清理必须带 preservedRefs 声明，自动清理跳过。
    artifacts: deps.artifacts ?? config.artifacts ?? null,
    cleanupService: deps.cleanupService ?? config.cleanupService ?? null,
    notificationMergeWindowMs: deps.notificationMergeWindowMs ?? config.notificationMergeWindowMs ?? undefined,
    knowledge: deps.knowledge ?? resolveKnowledgeConfig(config),
    knowledgeWriter: maintenance.writer,
    knowledgeMaintenanceChecker: maintenance.checker,
    retrospective: deps.retrospective ?? config.retrospective ?? null,
  })
}

/**
 * 启动后的异步旁路动作（两条装配路径共用）：投递恢复 → 执行/集成中断对账 → 补派复盘。
 * 失败都不阻塞插件加载，也不改变对外可用性。
 * @param {CentralAgentService} service
 */
function runStartupReconciliation(service) {
  // 票 17：启动后异步执行一次投递恢复；失败不阻塞插件加载，也不影响对外可用。
  // 票 18：投递恢复完成后做一次执行/集成中断对账（先核查再续接，不重放）。
  void service
    .recoverDeliveries()
    .catch(() => {})
    .then(() => service.reconcileExecution({ source: 'startup' }))
    .catch(() => {})
  // 票 22：启动后异步补派已登记未派发的复盘（单并发；失败只记录在复盘自身）。
  void service.runRetrospectives().catch(() => {})
}

/**
 * 用显式注入的依赖组装服务（测试/宿主显式注入）。
 * 缺少 gateway 或 store 时返回 null（路由返回 503）。
 * @param {object} config
 * @returns {CentralAgentService | null}
 */
export function createService(config = {}) {
  const deps = config.deps ?? {}
  const gateway = deps.gateway ?? config.gateway ?? null
  const store =
    deps.store ??
    config.store ??
    (nonEmptyString(config.dataDir) ? createTaskStore({ dir: config.dataDir }) : null)
  if (!gateway || !store) return null
  const service = assembleService({ config, deps, store, gateway })
  runStartupReconciliation(service)
  return service
}

/**
 * 中枢数据目录：显式配置 > profile 数据目录（`<profile>/central-agent`）> null（不猜）。
 * 不写工作区目录，避免把协调数据混进被分析仓库。
 * @param {any} host
 * @param {object} config
 * @returns {string | null}
 */
export function resolveHostDataDir(host, config = {}) {
  if (nonEmptyString(config.dataDir)) return config.dataDir.trim()
  const profileDir = host?.get?.('profileContext')?.dir
  if (nonEmptyString(profileDir)) return join(profileDir, 'central-agent')
  return null
}

/**
 * 用真实 Host 服务组装 { gateway, service }；缺服务/数据目录时抛错，由 apply 降级为 503。
 * @param {any} host
 * @param {object} [config]
 * @returns {{ gateway: import('./host-gateway.js').HostSessionGateway, service: CentralAgentService, dataDir: string }}
 */
export function createHostService(host, config = {}) {
  const missing = missingHostServices(host)
  if (missing.length > 0) throw new Error(`缺少 Host 服务：${missing.join(', ')}`)
  const dataDir = resolveHostDataDir(host, config)
  if (!dataDir) throw new Error('缺少中枢数据目录（config.dataDir 或 profileContext）')
  let service = null
  // 票 22：回合结束后的后台复盘运行器。fire-and-forget：不阻塞回合结束回传，失败不改变任务结果。
  const runRetrospectives = () => {
    void service?.runRetrospectives().catch(() => {})
  }
  const gateway = createHostGateway(host, {
    config,
    onTurnEnd: (sessionId, payload) => {
      const handled = service?.onSessionTurnEnd(sessionId, payload)
      if (handled && typeof handled.then === 'function') return handled.finally(runRetrospectives)
      return handled
    },
    onSessionEvent: (sessionId, event) => service?.onSessionEvent(sessionId, event),
  })
  try {
    service = assembleService({
      config,
      deps: {},
      store: createTaskStore({ dir: dataDir }),
      gateway,
      // 任务 worktree 放在中枢数据目录下，默认不进被分析仓库。
      defaultGit: createGitWorktreePort(),
      defaultWorktreeRoot: join(dataDir, 'worktrees'),
    })
    runStartupReconciliation(service)
    return { gateway, service, dataDir }
  } catch (error) {
    gateway.dispose()
    throw error
  }
}

/**
 * Cordis 插件入口。
 * @param {any} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  if (!ctx || typeof ctx.inject !== 'function') {
    throw new Error('central-agent apply 需要 cordis 上下文')
  }
  const capabilities = createUserActionCapabilities()
  const resultAcceptanceCapability = createResultAcceptanceCapability()
  const analysisRevisionCapability = createAnalysisRevisionCapability()
  const confirmationLifetime = new AbortController()
  ctx.effect(() => () => {
    confirmationLifetime.abort()
    capabilities.dispose()
    resultAcceptanceCapability.dispose()
    analysisRevisionCapability.dispose()
  })
  let activeService = null
  let resolveLiveAgent = async () => null
  // 开始实施确认模块要求同步 resolver：每次动态读宿主 agents.get，不缓存、不回退 async。
  let resolveLiveAgentSync = () => null
  let askQuestion = null
  // 用户确认桥：单点合并插件生命周期 signal，方案批准与接管确认共用。
  const askBridge = (request) => {
    if (!askQuestion) {
      throw Object.assign(new Error('用户确认服务尚未就绪'), { code: 'confirmation-unavailable' })
    }
    return askQuestion({
      ...request,
      signal: AbortSignal.any([confirmationLifetime.signal, ...(request.signal ? [request.signal] : [])]),
    })
  }
  const confirmation = createHubConfirmation({
    resolveService: () => activeService,
    resolveAgent: (id) => resolveLiveAgent(id),
    ask: askBridge,
    capabilities,
  })
  // 接管确认独立于方案批准能力：只确认“归属转移”，不产生 capability、不 approvePlan。
  const adoption = createHubAdoptionConfirmation({
    resolveService: () => activeService,
    resolveAgent: (id) => resolveLiveAgent(id),
    ask: askBridge,
  })
  // 独立开始实施确认卡：同步 resolver 只读宿主 agents 注册表；缺端口/异常 failclosed。
  const startConfirmation = createHubStartImplementationConfirmation({
    resolveService: () => activeService,
    resolveAgent: (id) => resolveLiveAgentSync(id),
    ask: askBridge,
    capabilities,
  })
  // 独立结果验收确认卡：只读派生 task-64 binding，确认后使用 task-65 独立能力消费。
  const resultAcceptanceConfirmation = createHubResultAcceptanceConfirmation({
    resolveService: () => activeService,
    resolveAgent: (id) => resolveLiveAgent(id),
    ask: askBridge,
    capabilities: resultAcceptanceCapability,
  })
  // 独立只读修订确认卡：同一预检快照展示来源报告/阻断/版本，确认后消费修订能力。
  const analysisRevisionConfirmation = createHubAnalysisRevisionConfirmation({
    resolveService: () => activeService,
    resolveAgent: (id) => resolveLiveAgent(id),
    ask: askBridge,
    capabilities: analysisRevisionCapability,
  })
  const facade = createHubFacade({
    resolveService: () => activeService,
    resolveAgent: (id) => resolveLiveAgent(id),
    requestPlanApproval: confirmation,
    requestAdoption: adoption,
    requestImplementationStart: startConfirmation,
    requestResultAcceptance: resultAcceptanceConfirmation,
    requestAnalysisRevision: analysisRevisionConfirmation,
    // 同步身份探测：供 binding mutate 内 beforeCommit guard 使用（必须同步、不能 await）。
    isCurrentService: (service) => activeService === service,
    // 接管确认回调与最终 CAS 共用同一插件生命周期 signal。
    lifetimeSignal: confirmationLifetime.signal,
  })
  // Synchronous stable provider: preset tools may activate before Host dependencies are ready.
  ctx.provide?.('centralAgent', facade)
  ctx.inject(['userQuestions'], (scope) => {
    scope.effect(() => {
      askQuestion = (request) => scope.userQuestions.ask(request)
      return () => { askQuestion = null }
    })
  })
  // 宿主插件依赖：`connection.fetch` 才是面向浏览器的 `/api` 桥接来源，
  // 由 connection 自己注册 webServer `/api` 前缀路由；本插件只注册 exact Fetch 路由。
  ctx.inject(['connection'], (child) => {
    /** 路由先注册：服务未就绪时返回 503，而不是 404。 */
    const holder = {
      service: config.service ?? null,
      gateway: null,
      reason: config.service ? null : DEFAULT_UNAVAILABLE,
    }

    const registry = child.connection?.fetch
    let routesReady = false
    if (registry && typeof registry.register === 'function') {
      try {
        child.effect(
          () => registerRoutes(registry, () => holder.service, () => holder.reason),
          'central-agent fetch routes',
        )
        routesReady = true
      } catch (error) {
        // 注册失败时 registerRoutes 已回滚本次已注册项；这里降级为明确原因，
        // 不让插件 fiber 整体失败（否则连日志之外没有任何可诊断状态）。
        holder.reason = `中枢路由注册失败：${String(error?.message ?? error)}`
        child.logger?.warn?.(`central-agent: ${holder.reason}`)
      }
    } else {
      holder.reason = '缺少 connection.fetch，无法注册中枢路由'
      child.logger?.warn?.(`central-agent: ${holder.reason}`)
    }

    // 没有任何 HTTP 入口时不装配 Host 网关、也不跑启动对账/复盘：
    // 否则会话订阅、恢复对账和后台复盘会在用户既看不见、也无法通过面板停止的情况下继续
    // 改写任务事实；等路由契约修好并重载后再恢复正常装配。
    if (!routesReady) {
      child.logger?.warn?.('central-agent: 中枢路由未注册，跳过 Host 服务装配以避免不可见的后台副作用')
      return
    }

    if (holder.service) return

    // 测试/宿主显式注入：gateway + store 直接组装。
    const injected = createService(config)
    if (injected) {
      holder.service = injected
      holder.reason = null
      return
    }

    const attach = (host) => {
      host.effect(() => {
        try {
          // Production authorization cannot be replaced by a legacy resolver from config.
          const built = createHostService(host, {
            ...config,
            userActionResolver: capabilities.resolver,
            resultAcceptanceResolver: resultAcceptanceCapability.resolver,
            analysisRevisionResolver: analysisRevisionCapability.resolver,
          })
          activeService = built.service
          resolveLiveAgent = async (id) => (await host.sessionController.resolveAgent(id))?.agent ?? null
          // 同步身份桥：动态读 host.get('agents')；attach 时 host 是已注入依赖的 scope。
          resolveLiveAgentSync = createLiveAgentLookup(host)
          holder.service = built.service
          holder.gateway = built.gateway
          holder.reason = null
        } catch (error) {
          holder.reason = `中枢服务不可用：${String(error?.message ?? error)}`
          child.logger?.warn?.(`central-agent: ${holder.reason}`)
        }
        return () => {
          activeService = null
          resolveLiveAgent = async () => null
          resolveLiveAgentSync = () => null
          holder.gateway?.dispose?.()
          holder.gateway = null
          holder.service = null
          holder.reason = DEFAULT_UNAVAILABLE
        }
      }, 'central-agent host service')
    }

    const missing = missingHostServices(child)
    if (missing.length > 0) holder.reason = `缺少 Host 服务：${missing.join(', ')}`
    // Always enter the declared dependency scope, including when services are already active.
    // Presence via get() does not authorize direct Cordis service property access.
    child.inject(REQUIRED_HOST_SERVICES, (host) => {
      if (missingHostServices(host).length > 0) return
      attach(host)
    })
  })
}
