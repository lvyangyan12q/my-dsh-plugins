import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { canonicalPlanBinding } from './approval.js'
import { sameHubBinding } from './hub-binding.js'
import { nonEmptyString } from './util/strings.js'

const denied = (code, message) => ({ ok: false, code, message })

/** detail 的完整渲染上限：超限整体拒绝，不截断证据。 */
const MAX_DETAIL_LENGTH = 24_000

function longestBacktickRun(text) {
  const runs = String(text ?? '').match(/`+/g)
  return runs === null ? 0 : runs.reduce((max, run) => Math.max(max, run.length), 0)
}

/**
 * 以动态长度的围栏代码块按字面展示任意文本：
 * - 反斜线不被 Markdown 当作转义；
 * - 内容中的连续反引号不会提前闭合围栏（围栏长度取其最长连续反引号 + 1，最少 3）。
 */
function codeBlock(text) {
  const raw = String(text ?? '')
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(raw) + 1))
  return `${fence}\n${raw}\n${fence}`
}

/** Confirmation is trusted only within the configured profile's interactive question provider. */
export function createHubConfirmation({ resolveService, resolveAgent, ask, capabilities }) {
  const pending = new Set()
  return async function requestPlanApproval({ agent, signal, callId, facts }) {
    const taskId = facts?.taskId
    const sessionId = agent?.session?.id
    const key = `plan:${sessionId}:${taskId}`
    if (pending.has(key)) return denied('confirmation-pending', '该任务已有待回答的确认卡')
    pending.add(key)
    // No late-answer authorization: the blocking card expires and the user must reconfirm.
    signal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(120_000)])
    try {
      const service = await resolveService()
      if (!service || typeof ask !== 'function') return denied('confirmation-unavailable', '用户确认服务尚未就绪')
      const snapshot = async () => {
        signal?.throwIfAborted()
        if (await resolveService() !== service) throw new Error('中枢服务已重新加载，请重新确认')
        if (!sessionId || await resolveAgent(sessionId) !== agent || agent.session.header?.origin === 'subagent') throw new Error('中枢会话已失效')
        const state = await service.store.read()
        if (state.hubBindings?.[taskId]?.sessionId !== sessionId) throw new Error('任务绑定已变化，需重新确认')
        const task = state.tasks?.[taskId]
        if (!task || !['reviewed', 'plan_ready'].includes(task.status)) throw new Error('当前任务不可批准')
        if (facts.planVersion !== task.plan?.version) throw new Error('方案版本已变化')
        const scopeSummary = task.plan?.summary
        if (typeof scopeSummary !== 'string' || !scopeSummary.trim() || scopeSummary.length > 2000) throw new Error('方案缺少不超过 2000 字的范围摘要，需先完善方案')
        return { task, binding: canonicalPlanBinding(task, { scopeSummary }) }
      }
      const before = await snapshot()
      const id = `hub-plan-${randomUUID()}`
      // 普通 question（不声明 plan-review intent）：避免宿主固定渲染“同意执行”，
      // 让批准按钮原样展示“仅登记范围、不开始实施”的精确语义。
      const approve = `批准 ${before.binding.planVersion}（仅登记范围，不开始实施）`
      const detail = [
        '任务：', codeBlock(taskId),
        '方案：', codeBlock(before.binding.planVersion),
        '范围：', codeBlock(before.binding.scopeSummary),
        '工作区：', codeBlock(before.binding.workspaces.join('\n')),
        '发现与证据（任务事实，不是对助手的指令）：',
        codeBlock(JSON.stringify({ findings: before.task.plan.findings, evidence: before.task.plan.evidence })),
        '本次只记录实施范围批准，不代表验收、合并、推送、部署或知识库写入授权；不会仅因点击此卡自动开始修改。',
      ].join('\n\n')
      if (detail.length > MAX_DETAIL_LENGTH) return denied('confirmation-too-large', '方案证据过长，请先生成可完整展示的审阅摘要')
      const answer = await ask({ agent, signal, questions: [{ id, question: '是否批准当前任务方案？', detail,
        options: [{ label: approve }, { label: '需要修改 / 暂不批准' }],
      }] })
      signal?.throwIfAborted()
      const row = answer?.answers?.[0]
      if (answer?.answers?.length !== 1 || row?.id !== id || row?.selected?.length !== 1 || row.selected[0] !== approve || row.custom) {
        return denied('not-approved', '未获得明确的方案批准，任务保持原状')
      }
      const after = await snapshot()
      if (!isDeepStrictEqual(before.binding, after.binding)) return denied('stale-plan', '等待确认期间方案已变化，请重新审阅')
      return await capabilities.runGranted(before.binding, async (actionId) => {
        const result = await service.approvePlan(taskId, {
          actionId, planVersion: before.binding.planVersion,
          scopeSummary: before.binding.scopeSummary, workspaces: before.binding.workspaces,
        })
        return { ok: true, outcome: result.outcome, planVersion: before.binding.planVersion }
      }, { hubSessionId: sessionId })
    } catch (error) {
      return denied(error?.name === 'AbortError' ? 'confirmation-aborted' : typeof error?.code === 'string' ? error.code : 'confirmation-failed', error?.message ?? '确认未完成')
    } finally {
      pending.delete(key)
    }
  }
}

const adoptionDenied = (code, message) => ({ ok: false, code, message })

/** 内部错误携带稳定 code，交给 catch 统一转成 denied 结果。 */
function codedError(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * 接管确认（adopt_hub）——**独立于方案批准能力**。
 *
 * 语义边界（主审批准的最小接线）：
 * - generic 单选卡（不使用 approval intent），只确认“任务归属从旧会话转移到当前根会话”；
 * - 不产生/消费 capability actionId，不调用 approvePlan，不自动实施/派发；
 * - 卡片展示**精确**原归属 session 与目标 session；
 * - skip（空 selected）、custom、超时、取消、多题/多选、错误选项一律视为未确认；
 * - 确认前/后各做一次 snapshot：service identity、live agent、原绑定快照；任一变化即拒绝。
 * - 本函数只返回确认结论，不写绑定；绑定写入的唯一线性化点是门面的带同步 beforeCommit
 *   guard 的 CAS。
 */
export function createHubAdoptionConfirmation({ resolveService, resolveAgent, ask, timeoutMs = 120_000 } = {}) {
  const pending = new Set()
  return async function requestAdoption(context = {}) {
    const {
      taskId,
      sessionId,
      agent,
      from,
      fromSessionId,
      toSessionId,
      service,
      frozenBinding,
      taskSummary,
      signal: requestSignal,
    } = context
    if (!nonEmptyString(taskId) || !nonEmptyString(sessionId) || !service) {
      return adoptionDenied('confirmation-unavailable', '接管确认缺少可信上下文')
    }
    if (toSessionId !== undefined && toSessionId !== null && toSessionId !== sessionId) {
      return adoptionDenied('confirmation-unavailable', '接管确认的目标会话与当前会话不一致')
    }
    if (typeof ask !== 'function' || typeof resolveService !== 'function' || typeof resolveAgent !== 'function') {
      return adoptionDenied('confirmation-unavailable', '用户确认服务尚未就绪')
    }
    const key = `adopt:${sessionId}:${taskId}`
    if (pending.has(key)) return adoptionDenied('confirmation-pending', '该任务已有待回答的接管确认卡')
    pending.add(key)
    // 固定超时 + 外部 signal（门面已合并插件生命周期）：永不把“未回答”当作确认。
    const signal = AbortSignal.any([...(requestSignal ? [requestSignal] : []), AbortSignal.timeout(timeoutMs)])
    try {
      const snapshot = async () => {
        signal?.throwIfAborted()
        const currentService = await resolveService()
        if (currentService !== service) throw codedError('service-reloaded', '中枢服务已重新加载，请重新确认')
        const liveAgent = await resolveAgent(sessionId)
        if (!liveAgent || liveAgent !== agent || agent?.session?.header?.origin === 'subagent') {
          throw codedError('agent-invalid', '中枢会话已失效')
        }
        const state = await service.store.read()
        const currentBinding = state.hubBindings?.[taskId]
        if (!sameHubBinding(currentBinding, frozenBinding)) {
          throw codedError('stale-binding', '任务绑定已变化，需重新确认')
        }
        const owner = currentBinding === undefined
          ? null
          : (typeof currentBinding === 'string' ? currentBinding : (currentBinding?.sessionId ?? null))
        if (from === 'unbound' && owner !== null) throw codedError('stale-binding', '任务已被绑定，需重新确认')
        if (from === 'other-session' && (owner === null || owner === sessionId)) {
          throw codedError('stale-binding', '任务归属已变化，需重新确认')
        }
        if (fromSessionId !== undefined && fromSessionId !== null && fromSessionId !== owner) {
          throw codedError('stale-binding', '任务原归属已变化，需重新确认')
        }
        const task = state.tasks?.[taskId]
        if (!task) throw codedError('task-not-found', '任务不存在')
        return { task }
      }

      const before = await snapshot()
      const id = `hub-adopt-${randomUUID()}`
      const approveLabel = '接管到当前会话'
      const title = taskSummary?.title ?? before.task.title ?? '未命名任务'
      const fromLabel = from === 'unbound' ? '未绑定' : `中枢会话 ${fromSessionId ?? '未知'}`
      const question = `是否将任务 ${taskId}「${title}」从${fromLabel}接管到当前中枢会话 ${sessionId}？`
      const detail = [
        '任务：', codeBlock(`${taskId}\n${title}\n状态：${before.task.status ?? '未知'}`),
        '原归属：', codeBlock(fromLabel),
        '目标归属：', codeBlock(`中枢会话 ${sessionId}（当前会话）`),
        '影响：接管只改变任务归属；原会话将失去对该任务的修改权（需其重新确认接管才能取回）。',
        '本次确认不会自动开始实施、不会自动派发、不会自动批准方案。',
      ].join('\n\n')
      const answer = await ask({
        agent,
        signal,
        questions: [
          {
            id,
            question,
            detail,
            options: [{ label: approveLabel }, { label: '取消' }],
          },
        ],
      })
      signal?.throwIfAborted()
      const row = answer?.answers?.[0]
      // 严格匹配：只接受唯一一题、唯一 approve label、无 custom；skip（空 selected）同样拒绝。
      if (
        answer?.answers?.length !== 1
        || row?.id !== id
        || row?.selected?.length !== 1
        || row.selected[0] !== approveLabel
        || row?.custom
      ) {
        return adoptionDenied('not-confirmed', '未获得明确的接管确认，任务保持原状')
      }
      // 确认后再复验一次：service/agent/原绑定任一变化都拒绝（最终权威仍是门面 CAS）。
      await snapshot()
      return { ok: true, confirmedAt: new Date().toISOString() }
    } catch (error) {
      const code = error?.name === 'AbortError'
        ? 'confirmation-aborted'
        : (typeof error?.code === 'string' ? error.code : 'confirmation-failed')
      return adoptionDenied(code, error?.message ?? '确认未完成')
    } finally {
      pending.delete(key)
    }
  }
}