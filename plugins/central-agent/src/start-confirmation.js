/**
 * 独立「开始实施」确认卡（task-52 准备阶段）。
 *
 * 纯模块：不接 index/facade/tools/routes，不修改既有 hub-confirmation，不真实开始实施。
 *
 * 契约裁定（主审修订）：
 * - `resolveService()` / `resolveAgent(sessionId)` 必须**同步返回**；返回 thenable 即 failclosed。
 * - 每次 await 之后、以及最后 await 之后，都同步复查 abort + service/agent 身份；snapshot 返回前再查一次。
 * - accepted 不等于 ok：只有 started===true 且事后身份/归属核查有效才 ok:true。
 * - accepted:true（无论 started）都做事后 owner 核查；变化 → needsAdoption，核查失败 → bindingUnverified。
 * - service/runGranted 抛错 = 结果未知（可能已有副作用），不声称“未产生实施事实”，不自动重试。
 * - delivery/outcome/error 按固定字段与类型投影，禁止原样透传。
 * - 对外只允许枚举安全 code + 固定 message。
 */
import { randomUUID } from 'node:crypto'
import { hubBindingOf, sameHubBinding } from './hub-binding.js'
import { startBindingMatches } from './start-binding.js'
import { nonEmptyString } from './util/strings.js'

const MAX_DETAIL_LENGTH = 24_000
const DEFAULT_TIMEOUT_MS = 120_000
const APPROVE_LABEL = '开始实施（创建任务 worktree 并派发实施会话，不代表验收或集成）'
const CANCEL_LABEL = '取消'

/** 对外只允许这些稳定 code；所有 message 固定，不透出内部异常文本。 */
const SAFE_MESSAGES = Object.freeze({
  'confirmation-unavailable': '用户确认服务尚未就绪或已失效',
  'confirmation-pending': '该任务已有待回答的开始实施确认卡',
  'confirmation-aborted': '开始实施确认已取消或超时',
  'confirmation-too-large': '开始实施材料过长，无法完整展示；请缩小方案范围',
  'confirmation-failed': '开始实施确认失败；未产生新的实施许可',
  'not-confirmed': '未获得明确的开始实施确认，任务保持原状',
  'hub/task-required': '开始实施需要 taskId',
  'hub/task-unbound': '任务尚未绑定到当前中枢会话',
  'hub/task-other-session': '任务属于另一个中枢会话',
  'hub/binding-changed': '任务归属在确认后发生变化；请重新确认',
  'hub/binding-unverified': '任务归属在开始实施后无法核实；请人工核对',
  'implementation/start-binding-changed': '开始实施绑定在确认后发生变化；请重新确认',
  'implementation/start-rejected': '开始实施未被接纳；未产生新的实施事实',
  'implementation/start-outcome-unknown': '开始实施结果未知（可能已产生副作用）；请人工核对，不要直接重试',
  'hub/binding-expected-invalid': '开始实施绑定参数非法',
  'implementation/approval-expired': '批准已过期或与当前方案不一致；需要重新批准',
  'implementation/baseline-confirmation-required': '受控开始实施只接受 clean 基线',
  'implementation/baseline-changed': '实施基线在确认后发生变化；请重新确认',
  'implementation-already-started': '任务已有实施事实；不能重复开始实施',
  'task-not-approved': '只有已批准方案的任务可以开始实施',
  'task-stopping': '任务处于停止状态，禁止新的实施派发',
  'task-stopped': '任务已停止，禁止新的实施派发',
  'task-stop-failed': '任务停止未确认，禁止新的实施派发',
  'approval-required': '任务没有生效中的方案批准；需要用户先批准具体方案版本',
  'cross-workspace-start-unsupported': '跨工作区任务暂不支持对话入口开始实施',
  'workspace-required': '任务缺少工作区，无法创建任务 worktree',
  'workspace-not-git': '工作区不是 Git 仓库，首版不进入实施',
  'workspace-not-git-root': '工作区不是 Git 仓库根目录',
  'git-port-missing': '未配置 git 端口，无法确认实施基线',
  'implementation/baseline-check-failed': '无法确认实施基线；未产生任何写入',
  'implementation/start-binding-invalid': '开始实施绑定非法',
  'worktree-create-failed': '创建任务 worktree 失败；未写“已创建”事实',
  'implementation-session-create-failed': '创建实施会话失败；未投递实施提示',
  'implementation-sandbox-not-enforced': '宿主未确认实施会话沙箱生效；未投递实施提示',
  'prompt-not-accepted': '宿主未接纳实施请求；未进入实施',
  'implementation/delivery-unknown': '实施提示投递结果未知；状态不确定，需人工核对',
  'implementation/delivery-persist-failed': '实施投递事实落盘失败；未确认派发',
  'implementation-fact-persist-failed': '实施提示已被宿主接纳，但最终事实落盘失败；需人工核对',
  'approval-action-consumed': '该开始实施确认已被消费；需要重新确认',
  'implementation/start-binding-mismatch': '开始实施确认绑定与冻结绑定不一致',
  'implementation/controlled-options-invalid': '开始实施受控参数非法；未产生任何写入',
  'implementation/controlled-input-invalid': '开始实施不接受模型覆盖参数；权威只来自服务端绑定',
  'implementation/start-consume-failed': '开始实施确认能力校验失败；未产生任何写入',
  'implementation/state-changed': '任务或批准状态在确认后发生变化；请重新确认',
  'implementation/first-write-failed': '实施尝试落盘失败；未产生实施事实',
  'dispatch-aborted-by-stop': '停止请求先于投递完成；未继续派发实施请求',
})

function safeCode(code, fallback = 'confirmation-failed') {
  return typeof code === 'string' && Object.hasOwn(SAFE_MESSAGES, code) ? code : fallback
}

function safeMessage(code) {
  return SAFE_MESSAGES[code] ?? SAFE_MESSAGES['confirmation-failed']
}

const denied = (code, extra = {}) => ({
  ok: false,
  code,
  message: safeMessage(code),
  ...extra,
})

function codedError(code) {
  return Object.assign(new Error(safeMessage(code)), { code })
}

/** resolver 必须同步返回；thenable 吸收拒绝后 failclosed，绝不 await/使用其结果。 */
function readSyncResolver(fn, arg) {
  let value
  try {
    value = fn(arg)
  } catch {
    throw codedError('confirmation-unavailable')
  }
  if (value && typeof value.then === 'function') {
    // 原生 Promise 的拒绝必须被吸收，避免 unhandled rejection；不等待、不使用其结果。
    try {
      value.then(() => undefined, () => undefined)
    } catch {
      // 非标准 thenable 也不使用。
    }
    throw codedError('confirmation-unavailable')
  }
  return value
}

/** outcome 只允许当前 service 已知枚举；陌生字符串（可能夹带 token）一律 null。 */
const KNOWN_OUTCOMES = new Set([
  'implementation_started',
  'attention_required',
  'dispatch_blocked_by_stop',
  'not-accepted',
  'implementation_cancelled',
  'baseline_confirmation_required',
])

function longestBacktickRun(text) {
  const runs = String(text ?? '').match(/`+/g)
  return runs === null ? 0 : runs.reduce((max, run) => Math.max(max, run.length), 0)
}

/** 动态 literal fence：反斜线按字面保留，内容中的反引号不会提前闭合围栏。 */
function codeBlock(text) {
  const raw = String(text ?? '')
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(raw) + 1))
  return `${fence}\n${raw}\n${fence}`
}

/** 固定投影：不复制 service 返回的任意对象/敏感字段。 */
function projectOutcome(value) {
  return typeof value === 'string' && KNOWN_OUTCOMES.has(value) ? value : null
}

function projectDispatched(value) {
  if (value === true) return true
  if (value === false) return false
  return null
}

function projectDelivery(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { promptAccepted: null, factPersisted: false, uncertain: true }
  }
  const promptAccepted = value.promptAccepted === true ? true : value.promptAccepted === false ? false : null
  return {
    promptAccepted,
    factPersisted: value.factPersisted === true,
    uncertain: value.uncertain === true || promptAccepted === null,
  }
}

function projectServiceError(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const code = safeCode(value.code, 'implementation/start-rejected')
  return { code, message: safeMessage(code) }
}

function unknownOutcomeResult(taskId, partial = {}) {
  return {
    ok: false,
    taskId,
    accepted: null,
    started: null,
    outcome: null,
    dispatched: null,
    delivery: { promptAccepted: null, factPersisted: false, uncertain: true },
    error: null,
    needsVerification: true,
    uncertain: true,
    code: 'implementation/start-outcome-unknown',
    message: safeMessage('implementation/start-outcome-unknown'),
    ...partial,
  }
}

/**
 * @param {{
 *   resolveService?: () => any,
 *   resolveAgent?: (sessionId: string) => any,
 *   ask?: (request: object) => any,
 *   capabilities?: { runGranted: Function } | null,
 *   timeoutMs?: number,
 * }} deps
 */
export function createHubStartImplementationConfirmation({
  resolveService = null,
  resolveAgent = null,
  ask = null,
  capabilities = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const pending = new Set()
  return async function requestStartImplementation(input = {}) {
    const { agent, signal, callId, facts } = input ?? {}
    const sessionId = agent?.session?.id
    const taskId = facts?.taskId

    if (facts === null || typeof facts !== 'object' || Array.isArray(facts)) {
      return denied('confirmation-failed')
    }
    const factKeys = Object.keys(facts)
    if (factKeys.some((key) => key !== 'taskId')) return denied('confirmation-failed')
    if (!nonEmptyString(taskId)) return denied('hub/task-required')
    if (!nonEmptyString(callId)) return denied('confirmation-failed')
    // Node timeout 接受严格正安全整数且不超过 2147483647；非法值 failclosed。
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
      return denied('confirmation-failed')
    }
    if (
      !signal
      || typeof signal !== 'object'
      || typeof signal.aborted !== 'boolean'
      || typeof signal.addEventListener !== 'function'
    ) {
      return denied('confirmation-failed')
    }
    if (signal.aborted) return denied('confirmation-aborted')
    if (
      typeof resolveService !== 'function'
      || typeof resolveAgent !== 'function'
      || typeof ask !== 'function'
      || !capabilities
      || typeof capabilities.runGranted !== 'function'
    ) {
      return denied('confirmation-unavailable')
    }
    if (!nonEmptyString(sessionId)) return denied('confirmation-unavailable')
    if (agent?.session?.header?.origin === 'subagent') return denied('confirmation-unavailable')

    const id = taskId.trim()
    const key = `start:${sessionId}:${id}`
    if (pending.has(key)) return denied('confirmation-pending')
    pending.add(key)
    try {
      // 组合 signal 的创建放到 try 内：伪 signal / 非法 timeout 等异常也必须走 finally 释放 pending。
      const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      const throwIfAborted = () => {
        if (combined.aborted) throw new DOMException('开始实施确认已取消或超时', 'AbortError')
      }
      const service = readSyncResolver(resolveService)
      throwIfAborted()
      if (!service) return denied('confirmation-unavailable')

      /** 同步复查 abort + service/agent 身份（resolver 契约要求同步）。 */
      const revalidateIdentity = () => {
        throwIfAborted()
        if (readSyncResolver(resolveService) !== service) throw codedError('confirmation-unavailable')
        if (readSyncResolver(resolveAgent, sessionId) !== agent) throw codedError('confirmation-unavailable')
        if (agent?.session?.header?.origin === 'subagent') throw codedError('confirmation-unavailable')
      }

      const snapshot = async () => {
        revalidateIdentity()
        const state = await service.store.read()
        // 最后 await 之后同步复查身份/abort，避免 read 期间 reload/abort 仍被当作有效。
        revalidateIdentity()
        const hubBinding = hubBindingOf(state, id)
        if (!hubBinding) throw codedError('hub/task-unbound')
        if (hubBinding.sessionId !== sessionId) throw codedError('hub/task-other-session')
        let preflight
        try {
          preflight = await service.inspectImplementationBaseline(id, { expectedHubBinding: hubBinding })
        } catch (error) {
          throw codedError(safeCode(error?.code, 'confirmation-failed'))
        }
        throwIfAborted()
        revalidateIdentity()
        const stateAfterPreflight = await service.store.read()
        throwIfAborted()
        revalidateIdentity()
        const hubAfterPreflight = hubBindingOf(stateAfterPreflight, id)
        if (!hubAfterPreflight || hubAfterPreflight.sessionId !== sessionId) throw codedError('hub/binding-changed')
        if (!sameHubBinding(hubBinding, hubAfterPreflight)) throw codedError('hub/binding-changed')
        return { hubBinding: hubAfterPreflight, startBinding: preflight?.binding, facts: preflight?.facts ?? null }
      }

      const before = await snapshot()
      const cardId = `hub-start-${randomUUID()}`
      const detail = [
        '任务：', codeBlock(id),
        '标题：', codeBlock(before.facts?.title ?? '（未提供）'),
        '批准：', codeBlock(before.startBinding?.approvalId ?? '（未提供）'),
        '方案：', codeBlock(before.startBinding?.planVersion ?? '（未提供）'),
        '方案摘要：', codeBlock(before.startBinding?.planDigest ?? '（未提供）'),
        '子任务：', codeBlock(JSON.stringify(before.startBinding?.subtaskIds ?? [])),
        '范围：', codeBlock(before.startBinding?.scopeSummary ?? '（未提供）'),
        '工作区：', codeBlock((before.startBinding?.workspaces ?? []).join('\n')),
        '基线：', codeBlock(JSON.stringify(before.startBinding?.baseline ?? null)),
        '操作：创建任务 worktree 并派发受限实施会话；不代表验收、合并、集成或推送；不会自动重试。',
      ].join('\n\n')
      if (detail.length > MAX_DETAIL_LENGTH) return denied('confirmation-too-large')

      const answer = await ask({
        agent,
        signal: combined,
        callId,
        questions: [{
          id: cardId,
          question: `是否开始实施任务 ${id}？`,
          detail,
          options: [{ label: APPROVE_LABEL }, { label: CANCEL_LABEL }],
        }],
      })
      // ask await 之后再同步复查 abort/service/agent。
      revalidateIdentity()
      const row = answer?.answers?.[0]
      if (
        !Array.isArray(answer?.answers)
        || answer.answers.length !== 1
        || row?.id !== cardId
        || !Array.isArray(row?.selected)
        || row.selected.length !== 1
        || row.selected[0] !== APPROVE_LABEL
      ) {
        return denied('not-confirmed')
      }
      // 宿主契约：custom 允许 undefined/null/空串；其余（非空字符串、false、0、对象等）视为畸形答案。
      const custom = row.custom
      if (custom !== undefined && custom !== null && custom !== '') return denied('not-confirmed')

      const after = await snapshot()
      if (!sameHubBinding(before.hubBinding, after.hubBinding)) return denied('hub/binding-changed')
      if (!startBindingMatches(before.startBinding, after.startBinding)) {
        return denied('implementation/start-binding-changed')
      }
      // runGranted 前最后一次同步 abort/身份检查。
      revalidateIdentity()

      let serviceResult
      let callbackResult
      let serviceInvoked = false
      let runGrantedThrewAfterResult = false
      try {
        const granted = await capabilities.runGranted(
          after.startBinding,
          async (actionId) => {
            revalidateIdentity()
            serviceInvoked = true
            callbackResult = await service.startImplementation(id, {}, {
              expectedHubBinding: after.hubBinding,
              expectedStartBinding: after.startBinding,
              actionId,
            })
            return callbackResult
          },
          { hubSessionId: sessionId },
        )
        serviceResult = callbackResult !== undefined ? callbackResult : granted
      } catch (error) {
        if (error?.name === 'AbortError' && serviceInvoked === false) return denied('confirmation-aborted')
        if (callbackResult !== undefined && callbackResult !== null) {
          // callback 已拿到 serviceResult：缓存 known 事实；runGranted 随后抛错也不得丢。
          serviceResult = callbackResult
          runGrantedThrewAfterResult = true
        } else {
          // service 已调用但抛错，或 runGranted 在未知阶段抛错：结果未知（可能已有副作用）。
          return unknownOutcomeResult(id)
        }
      }

      // 不合法 result 形状 / accepted|started 非 boolean：不能归 false，按 unknown/needsVerification。
      if (!serviceResult || typeof serviceResult !== 'object' || Array.isArray(serviceResult)) {
        return unknownOutcomeResult(id)
      }
      const acceptedRaw = serviceResult.accepted
      const startedRaw = serviceResult.started
      const projectedAccepted = typeof acceptedRaw === 'boolean' ? acceptedRaw : null
      const projectedStarted = typeof startedRaw === 'boolean' ? startedRaw : null
      if (projectedAccepted === null || projectedStarted === null) {
        return unknownOutcomeResult(id, {
          accepted: projectedAccepted,
          started: projectedStarted,
          needsVerification: true,
        })
      }
      // accepted:false + started:true 自相矛盾：不得 ok:true，按 unknown。
      if (projectedStarted === true && projectedAccepted !== true) {
        return unknownOutcomeResult(id, {
          accepted: projectedAccepted,
          started: projectedStarted,
          needsVerification: true,
        })
      }

      const serviceError = projectServiceError(serviceResult.error)
      const base = {
        taskId: id,
        accepted: projectedAccepted,
        started: projectedStarted,
        outcome: projectOutcome(serviceResult.outcome),
        dispatched: projectDispatched(serviceResult.dispatched),
        delivery: projectDelivery(serviceResult.delivery),
        error: serviceError,
      }
      const deliveryConsistent = base.delivery.promptAccepted === true
        && base.delivery.factPersisted === true
        && base.delivery.uncertain === false
      // accepted:false + promptAccepted:true 自相矛盾：不归明确拒绝，按 unknown。
      if (projectedAccepted === false && base.delivery.promptAccepted === true) {
        return unknownOutcomeResult(id, { ...base, needsVerification: true, uncertain: true })
      }
      // accepted:false + started:true 自相矛盾：不得 ok:true，按 unknown。
      if (projectedAccepted === false && projectedStarted === true) {
        return unknownOutcomeResult(id, { ...base, needsVerification: true, uncertain: true })
      }

      // accepted:true（无论 started / delivery 是否矛盾）都必须先做事后 owner 核查，不得 early return。
      if (projectedAccepted !== true) {
        const code = serviceError?.code ?? 'implementation/start-rejected'
        return { ok: false, code, message: safeMessage(code), ...base }
      }

      try {
        // runGranted await 之后同步复查 service/agent；最后 store.read 之后再同步复查一次。
        revalidateIdentity()
        const stateAfterStart = await service.store.read()
        revalidateIdentity()
        const hubAfterStart = hubBindingOf(stateAfterStart, id)
        if (!hubAfterStart || !sameHubBinding(hubAfterStart, after.hubBinding)) {
          return {
            ok: false,
            code: 'hub/binding-changed',
            message: safeMessage('hub/binding-changed'),
            ...base,
            needsAdoption: true,
            ...(runGrantedThrewAfterResult ? { needsVerification: true, uncertain: true } : {}),
          }
        }
        if (projectedStarted !== true) {
          const code = serviceError?.code ?? 'implementation/start-rejected'
          return {
            ok: false,
            code,
            message: safeMessage(code),
            ...base,
            ...(runGrantedThrewAfterResult ? { needsVerification: true, uncertain: true } : {}),
          }
        }
        // ok:true 要求 started + accepted + 身份/归属核查有效 + delivery 一致 + outcome
        // 为 implementation_started 且无 serviceError。
        if (runGrantedThrewAfterResult || !deliveryConsistent || base.outcome !== 'implementation_started' || serviceError !== null) {
          const code = serviceError?.code ?? 'implementation/start-outcome-unknown'
          return {
            ok: false,
            code,
            message: safeMessage(code),
            ...base,
            needsVerification: true,
            uncertain: true,
          }
        }
        return {
          ok: true,
          taskId: id,
          accepted: true,
          started: true,
          outcome: base.outcome,
          dispatched: base.dispatched,
          delivery: base.delivery,
          error: serviceError,
        }
      } catch {
        // 已知 accepted/started 事实必须保留；abort/reload 不把事实改成 null。
        return {
          ok: false,
          code: 'hub/binding-unverified',
          message: safeMessage('hub/binding-unverified'),
          ...base,
          bindingUnverified: true,
        }
      }
    } catch (error) {
      return denied(error?.name === 'AbortError' ? 'confirmation-aborted' : safeCode(error?.code, 'confirmation-failed'))
    } finally {
      pending.delete(key)
    }
  }
}
