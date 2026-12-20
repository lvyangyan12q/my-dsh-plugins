/**
 * HTTP 薄适配层：把 `/api/central-agent/*` 的 Request 映射到中枢服务。
 * 鉴权、Cookie 与 Origin 由宿主连接层负责；这里只做 JSON 形状与错误码映射。
 *
 * 注册契约（与真实宿主一致）：宿主 exact Fetch 路由以 **path** 为键，同一路径第二次注册
 * 直接抛错，`methods` 只是该路由声明可处理的方法集合；浏览器 `/api` 前缀桥接层按 pathname
 * 命中路由，再按请求方法调用同一个 `fetch`。因此本模块按 path 聚合 ROUTES 的方法，
 * 在一条路由内按请求方法派发——不能把同路径的不同方法拆成多次 `register`。
 * 参见 DSH `packages/client/connection/src/rpc-host.ts`（`fetchRoutes.has(route.path)` 抛错）。
 */
import { BadRequestError, HubError, NotFoundError } from './errors.js'

export const ROUTES = [
  { name: 'submit', method: 'POST', path: '/api/central-agent/tasks' },
  { name: 'tasks', method: 'GET', path: '/api/central-agent/tasks' },
  { name: 'task', method: 'GET', path: '/api/central-agent/task' },
  { name: 'recovery', method: 'GET', path: '/api/central-agent/recovery' },
  { name: 'notifications', method: 'GET', path: '/api/central-agent/notifications' },
  { name: 'accept', method: 'POST', path: '/api/central-agent/accept' },
  { name: 'follow-up', method: 'POST', path: '/api/central-agent/follow-up' },
  { name: 'follow-ups', method: 'GET', path: '/api/central-agent/follow-ups' },
  { name: 'approve', method: 'POST', path: '/api/central-agent/approve' },
  { name: 'implement', method: 'POST', path: '/api/central-agent/implement' },
  { name: 'stop', method: 'POST', path: '/api/central-agent/stop' },
  { name: 'stop-verify', method: 'POST', path: '/api/central-agent/stop-verify' },
  { name: 'resume', method: 'POST', path: '/api/central-agent/resume' },
  { name: 'integrate', method: 'POST', path: '/api/central-agent/integrate' },
  // 票 16：集成验证成功且安全条件满足后的任务环境清理（先检查后删除；条件不满足只保留）。
  { name: 'cleanup', method: 'POST', path: '/api/central-agent/cleanup' },
  // 票 17：投递恢复报告与显式恢复（重启后由插件自动跑一次，这里也可手动触发）。
  // 注意与票 11 的换会话恢复包（`/recovery`）区分：这里是消息投递对账。
  { name: 'delivery-recovery', method: 'GET', path: '/api/central-agent/delivery-recovery' },
  { name: 'delivery-recover', method: 'POST', path: '/api/central-agent/delivery-recover' },
  // 票 18：执行/集成中断对账报告与显式对账（重启后由插件自动跑一次）。
  // 注意与票 11 恢复包、票 17 投递恢复区分：这里是执行/集成侧的副作用核查与旧报告隔离。
  { name: 'execution-reconciliation', method: 'GET', path: '/api/central-agent/execution-reconciliation' },
  { name: 'execution-reconcile', method: 'POST', path: '/api/central-agent/execution-reconcile' },
  // 票 22：独立复盘（草稿查询、用户确认、后台运行器手动触发）。
  { name: 'retrospective', method: 'GET', path: '/api/central-agent/retrospective' },
  { name: 'retrospective-confirm', method: 'POST', path: '/api/central-agent/retrospective-confirm' },
  { name: 'retrospective-run', method: 'POST', path: '/api/central-agent/retrospective-run' },
  // 票 23：显式知识维护请求（唯一会写知识文件的入口）与维护记录查询。
  { name: 'knowledge-maintenance', method: 'POST', path: '/api/central-agent/knowledge-maintenance' },
  { name: 'knowledge-maintenance-list', method: 'GET', path: '/api/central-agent/knowledge-maintenance' },
  // 票 24：维护后复用验证查询、可选提醒检查，以及知识复用效果标注/查询（只写任务事实）。
  { name: 'knowledge-reuse', method: 'GET', path: '/api/central-agent/knowledge-reuse' },
  { name: 'knowledge-reuse-check', method: 'POST', path: '/api/central-agent/knowledge-reuse-check' },
  { name: 'knowledge-effect', method: 'POST', path: '/api/central-agent/knowledge-effect' },
  { name: 'knowledge-effect-get', method: 'GET', path: '/api/central-agent/knowledge-effect' },
]

const POST_ROUTES = new Set([
  'submit',
  'accept',
  'follow-up',
  'approve',
  'implement',
  'integrate',
  'cleanup',
  'delivery-recover',
  'execution-reconcile',
  'retrospective-confirm',
  'retrospective-run',
  'knowledge-maintenance',
  'knowledge-reuse-check',
  'knowledge-effect',
  'stop',
  'stop-verify',
  'resume',
])
// 无需参数的动作端点：允许空 body。
const OPTIONAL_BODY_ROUTES = new Set(['delivery-recover', 'execution-reconcile', 'retrospective-run'])
const DEFAULT_UNAVAILABLE = '中枢服务未配置（缺少任务存储或会话网关）'

const json = (status, body) => Response.json(body, { status })

function serviceUnavailable(unavailableReason) {
  const reason =
    typeof unavailableReason === 'string' && unavailableReason.trim() !== ''
      ? unavailableReason.trim()
      : DEFAULT_UNAVAILABLE
  return json(503, { code: 'hub-unavailable', message: reason })
}

function isJsonRequest(request) {
  return (request.headers.get('content-type') ?? '').toLowerCase().includes('application/json')
}

async function readJson(request) {
  let body
  try {
    body = await request.json()
  } catch {
    throw new BadRequestError('bad-json', '请求体不是合法 JSON')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestError('bad-request', '请求体必须是 JSON 对象')
  }
  return body
}

function requireTaskId(body) {
  if (typeof body.taskId !== 'string' || body.taskId.trim() === '') {
    throw new BadRequestError('task-id-required', '缺少 taskId', { details: { field: 'taskId' } })
  }
  return body.taskId.trim()
}

function toResponse(error) {
  if (error instanceof HubError) {
    const body = { code: error.code, message: error.message }
    if (error.details !== undefined) body.details = error.details
    return json(error.status, body)
  }
  return json(500, { code: 'internal-error', message: String(error?.message ?? error) })
}

/**
 * 处理单个路由请求。
 * @param {string} name
 * @param {import('./hub-service.js').CentralAgentService | null} service
 * @param {Request} request
 * @param {string | null} [unavailableReason]
 */
export async function handleRoute(name, service, request, unavailableReason = null) {
  if (!service) return serviceUnavailable(unavailableReason)
  try {
    if (POST_ROUTES.has(name)) {
      // 动作端点（无需参数）允许空 body；其余 POST 必须 JSON。
      const bodyOptional = OPTIONAL_BODY_ROUTES.has(name)
      if (!isJsonRequest(request) && !bodyOptional) {
        return json(415, { code: 'unsupported-media-type', message: '只接受 application/json' })
      }
      const body = isJsonRequest(request) ? await readJson(request) : {}
      switch (name) {
        case 'submit': {
          const result = await service.submit({
            workspace: body.workspace,
            workspaces: body.workspaces,
            description: body.description,
            title: body.title,
            taskId: body.taskId,
            intent: body.intent,
            topic: body.topic,
          })
          return json(200, result)
        }
        case 'accept': {
          // 验收来源必须是宿主记录的用户动作；调用方自报的 by 不参与授权（仅作为请求参数忽略）。
          const task = await service.acceptResult(requireTaskId(body), {
            actionId: body.actionId ?? body.grantedBy?.actionId,
            note: body.note,
          })
          return json(200, { task })
        }
        case 'follow-up': {
          const result = await service.addFollowup(requireTaskId(body), {
            messageId: body.messageId,
            content: body.content,
            kind: body.kind,
            questionId: body.questionId,
          })
          return json(200, result)
        }
        case 'approve': {
          const result = await service.approvePlan(requireTaskId(body), {
            planVersion: body.planVersion,
            scopeSummary: body.scopeSummary,
            workspaces: body.workspaces,
            actionId: body.actionId ?? body.grantedBy?.actionId,
          })
          return json(200, result)
        }
        case 'implement': {
          const result = await service.startImplementation(requireTaskId(body), {
            planVersion: body.planVersion,
            workspace: body.workspace,
            // 票 20：跨工作区总任务可用 workspaces / subtaskIds 收窄到批准范围（不能扩大）。
            workspaces: body.workspaces,
            subtaskIds: body.subtaskIds,
            scopeSummary: body.scopeSummary,
            baselinePolicy: body.baselinePolicy,
            handoffReason: body.handoffReason,
          })
          return json(200, result)
        }
        case 'stop': {
          const result = await service.stopTask(requireTaskId(body), {
            reason: body.reason,
            by: body.by,
            waitTimeoutMs: body.waitTimeoutMs,
          })
          return json(200, result)
        }
        case 'stop-verify': {
          const result = await service.verifyStop(requireTaskId(body), { waitTimeoutMs: body.waitTimeoutMs })
          return json(200, result)
        }
        case 'resume': {
          const result = await service.resumeTask(requireTaskId(body), { by: body.by, note: body.note })
          return json(200, result)
        }
        case 'integrate': {
          const result = await service.approveIntegration(requireTaskId(body), {
            targetBranch: body.targetBranch,
            targetCommit: body.targetCommit,
            actionId: body.actionId ?? body.grantedBy?.actionId,
            note: body.note,
            // 越界动作由服务层显式拒绝（400 integration-action-out-of-scope），不静默忽略。
            push: body.push,
            deploy: body.deploy,
            deleteRemoteBranch: body.deleteRemoteBranch,
            force: body.force,
            remote: body.remote,
          })
          return json(200, result)
        }
        case 'delivery-recover': {
          return json(200, { report: await service.recoverDeliveries() })
        }
        case 'execution-reconcile': {
          // 默认按显式对账处理（跳过可能仍在派发的 dispatching 尝试）；
          // 宿主/运维可显式传 source='startup' 表示这是重启后的首次对账。
          return json(200, { report: await service.reconcileExecution({ source: body.source }) })
        }
        case 'cleanup': {
          const result = await service.cleanEnvironment(requireTaskId(body), {
            preservedRefs: body.preservedRefs,
            by: body.by,
            note: body.note,
          })
          return json(200, result)
        }
        case 'retrospective-confirm': {
          const result = await service.confirmRetrospective(requireTaskId(body), {
            by: body.by,
            decision: body.decision,
            note: body.note,
            correction: body.correction,
          })
          return json(200, result)
        }
        case 'retrospective-run': {
          return json(200, { result: await service.runRetrospectives() })
        }
        case 'knowledge-maintenance': {
          return json(200, await service.requestKnowledgeMaintenance(body))
        }
        case 'knowledge-reuse-check': {
          return json(200, await service.checkKnowledgeReuse({
            taskId: body.taskId,
            maintenanceId: body.maintenanceId,
            threshold: body.threshold,
          }))
        }
        case 'knowledge-effect': {
          const result = await service.recordKnowledgeEffect(requireTaskId(body), {
            by: body.by,
            source: body.source,
            outcome: body.outcome,
            corrected: body.corrected,
            evidence: body.evidence,
            note: body.note,
            maintenanceIds: body.maintenanceIds,
          })
          return json(200, result)
        }
        default:
          return json(404, { code: 'unknown-route' })
      }
    }

    const params = new URL(request.url).searchParams
    switch (name) {
      case 'tasks':
        return json(200, { tasks: await service.listTasks() })
      case 'task': {
        const taskId = params.get('taskId')
        if (typeof taskId !== 'string' || taskId.trim() === '') {
          throw new BadRequestError('task-id-required', '缺少 taskId 查询参数', { details: { field: 'taskId' } })
        }
        const task = await service.getTask(taskId.trim())
        if (!task) throw new NotFoundError('task-not-found', `未知任务：${taskId.trim()}`)
        return json(200, { task })
      }
      case 'recovery':
        return json(200, { recovery: await service.recoveryPackage() })
      case 'notifications': {
        const filter = {}
        if (params.has('taskId')) filter.taskId = params.get('taskId')
        if (params.has('type')) filter.type = params.get('type')
        if (params.has('status')) filter.status = params.get('status')
        return json(200, { notifications: await service.listNotifications(filter) })
      }
      case 'follow-ups': {
        const taskId = params.get('taskId')
        if (typeof taskId !== 'string' || taskId.trim() === '') {
          throw new BadRequestError('task-id-required', '缺少 taskId 查询参数', { details: { field: 'taskId' } })
        }
        return json(200, await service.getFollowups(taskId.trim()))
      }
      case 'delivery-recovery':
        return json(200, { report: await service.getRecoveryReport() })
      case 'execution-reconciliation':
        return json(200, { report: await service.getExecutionReconciliationReport() })
      case 'retrospective': {
        const taskId = params.get('taskId')
        if (typeof taskId !== 'string' || taskId.trim() === '') {
          throw new BadRequestError('task-id-required', '缺少 taskId 查询参数', { details: { field: 'taskId' } })
        }
        return json(200, { retrospective: await service.getRetrospective(taskId.trim()) })
      }
      case 'knowledge-maintenance-list': {
        const taskId = params.get('taskId')
        if (typeof taskId !== 'string' || taskId.trim() === '') {
          throw new BadRequestError('task-id-required', '缺少 taskId 查询参数', { details: { field: 'taskId' } })
        }
        return json(200, { maintenances: await service.listKnowledgeMaintenance(taskId.trim()) })
      }
      case 'knowledge-reuse': {
        return json(200, {
          reuse: await service.getKnowledgeReuse({
            taskId: params.get('taskId'),
            maintenanceId: params.get('maintenanceId'),
          }),
        })
      }
      case 'knowledge-effect-get': {
        const taskId = params.get('taskId')
        if (typeof taskId !== 'string' || taskId.trim() === '') {
          throw new BadRequestError('task-id-required', '缺少 taskId 查询参数', { details: { field: 'taskId' } })
        }
        return json(200, { effect: await service.getKnowledgeEffect(taskId.trim()) })
      }
      default:
        return json(404, { code: 'unknown-route' })
    }
  } catch (error) {
    return toResponse(error)
  }
}

/**
 * 按 path 聚合路由：真实注册表以 path 为键，同路径多方法必须合并。
 * 重复声明同一 path+method 视为编程错误，直接抛错。
 * @param {Array<{ name: string, method: string, path: string }>} [routes]
 * @returns {Array<{ path: string, methods: string[], byMethod: Map<string, { name: string, method: string, path: string }> }>}
 */
function groupRoutesByPath(routes = ROUTES) {
  const groups = new Map()
  for (const route of routes) {
    const group = groups.get(route.path) ?? { path: route.path, methods: [], byMethod: new Map() }
    if (group.byMethod.has(route.method)) {
      throw new Error(`路由重复声明：${route.method} ${route.path}`)
    }
    group.methods.push(route.method)
    group.byMethod.set(route.method, route)
    groups.set(route.path, group)
  }
  return [...groups.values()]
}

/** 尽力注销：一个 disposer 失败不阻塞其余；返回 Promise 的失败也不产生未处理拒绝。 */
function disposeAll(disposers) {
  for (const dispose of disposers) {
    if (typeof dispose !== 'function') continue
    try {
      const result = dispose()
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch {
      // 注销失败不改变主流程结果；注册失败时也优先保留原错误。
    }
  }
}

/**
 * 注册全部路由并返回注销函数（service 可为实例或无参解析函数：真实宿主适配在插件加载后
 * 才就绪，未就绪时返回 503 而不是 404）。
 *
 * 契约要点：
 * - 按 path 聚合 methods，一条路径只 `register` 一次（真实宿主 path 唯一）；
 * - `fetch` 内按请求方法派发到对应 handler，未声明的方法返回 405；
 * - 任一注册失败时回滚本次已注册的全部路由再抛出，避免宿主里残留半套路由或留下
 *   无法重载的重复注册。
 * @param {{ register: (spec: object) => (() => void) | void }} registry 宿主的 connection.fetch
 * @param {object | null | (() => object | null)} service
 * @param {string | null | (() => string | null)} [unavailableReason]
 */
export function registerRoutes(registry, service, unavailableReason = null) {
  if (!registry || typeof registry.register !== 'function') {
    throw new Error('registerRoutes 需要支持 register(spec) 的 connection.fetch 注册表')
  }
  const resolveService = typeof service === 'function' ? service : () => service
  const resolveReason = typeof unavailableReason === 'function' ? unavailableReason : () => unavailableReason
  const disposers = []
  try {
    for (const group of groupRoutesByPath(ROUTES)) {
      const spec = {
        path: group.path,
        methods: [...group.methods],
        fetch: (request) => {
          const method = String(request?.method ?? 'GET').toUpperCase()
          const route = group.byMethod.get(method)
          if (!route) {
            // 宿主只会把声明过的方法投到 fetch；这里显式拒绝，避免调度放宽后静默串到别的 handler。
            return Response.json(
              { code: 'method-not-allowed', message: `只支持 ${group.methods.join('/')}` },
              { status: 405 },
            )
          }
          return handleRoute(route.name, resolveService(), request, resolveReason())
        },
      }
      // 真实契约里 requestBody 必填：桥接层按它决定是否套用 JSON 体积上限。
      if (group.byMethod.has('POST')) spec.requestBody = 'buffered'
      disposers.push(registry.register(spec))
    }
  } catch (error) {
    disposeAll(disposers)
    throw error
  }
  return () => disposeAll(disposers)
}
