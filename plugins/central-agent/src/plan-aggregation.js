/**
 * 跨工作区统一方案汇总（票 19）。
 *
 * 输入只有协调层已持久化的**子任务事实**：每个子任务的工作区、状态、报告摘要、接口约定、
 * 依赖、修改范围、验收条件与证据引用。输出一份统一方案，供批准与后续执行（票 20）使用：
 * - 覆盖的工作区集合（范围外工作区不自动纳入）；
 * - 每个工作区的修改范围与验收条件；
 * - 子任务之间的依赖与依赖顺序；
 * - 经协调层汇总的接口约定；
 * - 证据引用（reportId + 相对路径/行号），**不复制子任务报告正文或会话转录**。
 *
 * 汇总不推断结论：子任务失败/阻断、依赖越界或依赖成环都如实写进 `gaps` 与 `decisions`，
 * 方案状态标为 `incomplete` / `blocked`，不伪装成完整方案。
 */
import { pathKey } from './workspace.js'

export const UNIFIED_PLAN_STATUS = Object.freeze({
  COMPLETE: 'complete',
  INCOMPLETE: 'incomplete',
  BLOCKED: 'blocked',
})

const MAX_SUMMARY = 4000
const MAX_TEXT = 500
const MAX_ITEMS = 100

function truncate(value, max) {
  const text = String(value ?? '').trim()
  if (text === '') return null
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function workspaceName(path) {
  return (
    String(path ?? '')
      .split(/[\\/]/)
      .filter(Boolean)
      .at(-1) ?? String(path ?? '')
  )
}

function planSubtaskEntry(subtask, report) {
  const evidence = Array.isArray(report?.evidence) ? report.evidence : []
  return {
    subtaskId: subtask.id,
    workspace: subtask.workspace?.path ?? null,
    status: subtask.status,
    reportId: report?.id ?? subtask.reportId ?? null,
    summary: truncate(report?.summary ?? subtask.summary, MAX_SUMMARY),
    findingsCount: Array.isArray(report?.findings) ? report.findings.length : 0,
    modifications: [...(subtask.modifications ?? [])].slice(0, MAX_ITEMS),
    acceptance: [...(subtask.acceptance ?? [])].slice(0, MAX_ITEMS),
    interfaces: (subtask.interfaces ?? []).map((item) => ({ ...item })).slice(0, MAX_ITEMS),
    dependsOn: [...(subtask.dependsOn ?? [])].slice(0, MAX_ITEMS),
    // 只保留可复核的引用（报告 + 相对路径 + 行号），不复制短引用/正文。
    evidenceRefs: evidence.map((item) => {
      const ref = { subtaskId: subtask.id, reportId: report.id, path: item.path }
      if (item.lineStart !== undefined) ref.lineStart = item.lineStart
      if (item.lineEnd !== undefined) ref.lineEnd = item.lineEnd
      return ref
    }),
  }
}

/** 把子任务声明的依赖解析成子任务之间的边；无法解析的依赖如实记为缺口。 */
function resolveDependencies({ subtasks, gaps, decisions }) {
  const byId = new Map(subtasks.map((subtask) => [subtask.id, subtask]))
  const byWorkspace = new Map()
  for (const subtask of subtasks) {
    const path = subtask.workspace?.path
    if (typeof path === 'string' && path !== '') byWorkspace.set(pathKey(path), subtask.id)
  }
  const edges = []
  const seen = new Set()
  for (const subtask of subtasks) {
    for (const raw of subtask.dependsOn ?? []) {
      if (typeof raw !== 'string' || raw.trim() === '') continue
      const dependency = raw.trim()
      let targetId = null
      if (byId.has(dependency)) targetId = dependency
      else if (byWorkspace.has(pathKey(dependency))) targetId = byWorkspace.get(pathKey(dependency))
      if (targetId === null) {
        const message = `依赖 ${dependency} 不在统一方案覆盖的工作区内；新增工作区需要重新批准`
        gaps.push({
          code: 'dependency-out-of-scope',
          subtaskId: subtask.id,
          workspace: subtask.workspace?.path ?? null,
          dependency,
          message,
        })
        decisions.push({
          kind: 'dependency-out-of-scope',
          subtaskId: subtask.id,
          workspace: subtask.workspace?.path ?? null,
          dependency,
          message,
        })
        continue
      }
      if (targetId === subtask.id) {
        const message = `子任务 ${subtask.id} 不能依赖自身`
        gaps.push({ code: 'dependency-self', subtaskId: subtask.id, message })
        decisions.push({ kind: 'dependency-cycle', subtaskId: subtask.id, message })
        continue
      }
      const key = `${subtask.id}->${targetId}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({ from: subtask.id, to: targetId, reason: dependency })
    }
  }
  return edges
}

/** Kahn 拓扑排序；边方向为「依赖者 → 被依赖者」，依赖先于依赖者。返回顺序与是否成环。 */
function topologicalOrder(subtaskIds, edges) {
  const indegree = new Map(subtaskIds.map((id) => [id, 0]))
  const outgoing = new Map(subtaskIds.map((id) => [id, []]))
  for (const edge of edges) {
    if (!indegree.has(edge.from) || !indegree.has(edge.to)) continue
    // edge.from 依赖 edge.to：被依赖者先完成，因此排序图中方向相反。
    indegree.set(edge.from, indegree.get(edge.from) + 1)
    outgoing.get(edge.to).push(edge.from)
  }
  const queue = subtaskIds.filter((id) => indegree.get(id) === 0)
  const order = []
  while (queue.length > 0) {
    const id = queue.shift()
    order.push(id)
    for (const next of outgoing.get(id)) {
      indegree.set(next, indegree.get(next) - 1)
      if (indegree.get(next) === 0) queue.push(next)
    }
  }
  return { order, cyclic: order.length !== subtaskIds.length }
}

function planSummary({ workspaces, subtasks, dependencyOrder, status }) {
  const names = workspaces.map((path) => workspaceName(path)).join('、')
  const orderNames = dependencyOrder
    .map((id) => workspaceName(subtasks.find((subtask) => subtask.id === id)?.workspace?.path))
    .join(' → ')
  const reported = subtasks.filter((subtask) => subtask.status === 'reported').length
  const parts = [
    `跨工作区统一方案：覆盖 ${workspaces.length} 个工作区（${names}）`,
    `已汇总 ${reported}/${subtasks.length} 个子任务分析`,
  ]
  if (orderNames !== '') parts.push(`依赖顺序 ${orderNames}`)
  if (status !== UNIFIED_PLAN_STATUS.COMPLETE) parts.push(`方案状态 ${status}，需用户决策`)
  return `${parts.join('；')}。`
}

/**
 * 汇总统一方案（纯函数，不写存储）。
 * @param {{ task: object, subtasks: object[], reports: Record<string, object>, at?: string }} input
 * @returns {object} 统一方案（未带版本号；版本由 `recordUnifiedPlan` 登记）
 */
export function buildUnifiedPlan({ task, subtasks, reports = {}, at = null }) {
  const workspaces = (task?.workspaces ?? []).map((item) => item.path).filter(Boolean)
  const gaps = []
  const decisions = []

  const entries = []
  for (const subtask of subtasks) {
    const reportId = subtask.reportId ?? null
    const report = reportId !== null ? (reports?.[reportId] ?? null) : null
    if (subtask.status === 'reported' && report === null) {
      gaps.push({
        code: 'report-missing',
        subtaskId: subtask.id,
        workspace: subtask.workspace?.path ?? null,
        reportId,
        message: '子任务声明已报告但报告记录缺失；不补齐结论',
      })
    }
    entries.push(planSubtaskEntry(subtask, report))
  }

  const edges = resolveDependencies({ subtasks, gaps, decisions })
  const { order, cyclic } = topologicalOrder(
    subtasks.map((subtask) => subtask.id),
    edges,
  )
  if (cyclic) {
    const message = '子任务依赖成环，无法确定依赖顺序；需要用户决定'
    gaps.push({ code: 'dependency-cycle', message })
    decisions.push({ kind: 'dependency-cycle', message })
  }

  for (const subtask of subtasks) {
    if (subtask.status !== 'failed' && subtask.status !== 'blocked') continue
    const blocked = subtask.status === 'blocked'
    decisions.push({
      kind: blocked ? 'subtask-blocked' : 'subtask-failed',
      subtaskId: subtask.id,
      workspace: subtask.workspace?.path ?? null,
      code: subtask.failure?.code ?? null,
      message: truncate(
        subtask.failure?.message,
        MAX_TEXT,
      ) ?? (blocked ? '子任务被阻断，没有可汇总的分析结论' : '子任务失败，没有可汇总的分析结论'),
    })
  }

  const structuralGap = gaps.some((gap) =>
    ['dependency-out-of-scope', 'dependency-self', 'dependency-cycle', 'report-missing'].includes(gap.code),
  )
  const blockedSubtask = subtasks.some((subtask) => subtask.status === 'blocked')
  const allReported =
    subtasks.length > 0 && subtasks.every((subtask) => subtask.status === 'reported')
  let status = UNIFIED_PLAN_STATUS.INCOMPLETE
  if (allReported && gaps.length === 0 && !cyclic) status = UNIFIED_PLAN_STATUS.COMPLETE
  else if (structuralGap || blockedSubtask) status = UNIFIED_PLAN_STATUS.BLOCKED

  const interfaces = []
  for (const subtask of subtasks) {
    for (const item of subtask.interfaces ?? []) {
      interfaces.push({
        subtaskId: subtask.id,
        workspace: subtask.workspace?.path ?? null,
        name: item.name,
        description: item.description ?? null,
      })
    }
  }

  const evidenceRefs = entries.flatMap((entry) => entry.evidenceRefs)

  return {
    status,
    complete: status === UNIFIED_PLAN_STATUS.COMPLETE,
    workspaces: [...workspaces],
    subtasks: entries,
    interfaces,
    dependencies: edges,
    dependencyOrder: order,
    evidenceRefs,
    gaps,
    decisions,
    summary: planSummary({ workspaces, subtasks, dependencyOrder: order, status }),
    ...(at !== null ? { builtAt: at } : {}),
  }
}

/**
 * 把统一方案登记为任务的新方案版本（`plan-N`）。版本单调递增；旧版本上的批准随之失效。
 * 总任务的 `task.plan` 复用票 12 的批准版本口径（reportId 为空：方案由多份子任务报告汇总）。
 * @param {object} task 任务草稿（store.mutate 内）
 * @param {object} plan `buildUnifiedPlan` 的输出
 * @param {string} at ISO 时间
 * @returns {string} 新方案版本
 */
export function recordUnifiedPlan(task, plan, at) {
  const sequence = (Number.isInteger(task?.plan?.sequence) ? task.plan.sequence : 0) + 1
  const version = `plan-${sequence}`
  task.plan = {
    version,
    sequence,
    reportId: null,
    summary: plan.summary,
    findings: [],
    evidence: [],
    workspaces: [...plan.workspaces],
    subtaskIds: plan.subtasks.map((entry) => entry.subtaskId),
    updatedAt: at,
  }
  task.unifiedPlan = {
    ...structuredClone(plan),
    version,
    sequence,
    builtAt: at,
    updatedAt: at,
  }
  return version
}

/** 统一方案视图：只读快照，避免调用方改写持久事实。 */
export function unifiedPlanView(plan) {
  return plan ? structuredClone(plan) : null
}
