/**
 * 结果验收的独立对话确认卡（task-68）。
 *
 * 只接收 taskId；卡片事实全部由服务端只读派生（task-64 binding + 中枢归属 + 任务视图），
 * 用户通过官方 ask 客户端确认；确认后使用同一个 task-65 单次能力消费，并以同一
 * binding/hubBinding 调用已签收的 service.acceptResult。取消/超时/变化零写入；
 * 服务结果未知不得当成功、不自动重试。
 */
import { isDeepStrictEqual } from 'node:util'

import { hubBindingOf, sameHubBinding } from './hub-binding.js'
import { deriveResultAcceptanceBinding } from './result-acceptance-binding.js'
import { nonEmptyString } from './util/strings.js'

const MAX_DETAIL_LENGTH = 24_000
const DEFAULT_TIMEOUT_MS = 120_000
const APPROVE_LABEL = '验收（仅记录结果，不合并、不集成）'
const CANCEL_LABEL = '取消'

const SAFE_MESSAGES = Object.freeze({
  'confirmation-unavailable': '用户确认服务尚未就绪或已失效',
  'confirmation-pending': '该任务已有待回答的结果验收确认卡',
  'confirmation-aborted': '结果验收确认已取消或超时',
  'confirmation-too-large': '验收材料过长，无法完整展示；请缩小结果范围',
  'confirmation-failed': '结果验收确认失败；未产生验收记录',
  'not-confirmed': '未获得明确的结果验收确认，任务保持原状',
  'hub/task-required': '结果验收需要 taskId',
  'hub/task-not-found': '未知任务',
  'hub/task-unbound': '任务尚未绑定到当前中枢会话；不能从当前对话验收',
  'hub/task-other-session': '任务属于另一个中枢会话；不能从当前对话验收',
  'acceptance/not-reviewed': '任务尚未通过独立审查，不能验收',
  'acceptance/already-accepted': '任务已有验收记录',
  'acceptance/already-accepted-other-result': '任务已有另一份结果的验收记录；不能覆盖',
  'acceptance/result-changed': '结果在确认期间发生变化；需要重新确认',
  'acceptance/binding-required': '缺少结果身份；不能验收',
  'acceptance-capability-unavailable': '本地验收确认能力不可用；未记录验收',
  'acceptance-source-untrusted': '验收来源不可信；未记录验收',
  'acceptance/stopped': '任务已停止或停止代次已变化；不能验收',
  'hub/binding-changed': '中枢绑定在确认期间发生变化；需要重新确认',
  'acceptance/outcome-unknown': '确认已消费，但验收结果未知；需要人工核实，不自动重试',
})

function safeCode(code, fallback = 'confirmation-failed') {
  return typeof code === 'string' && Object.hasOwn(SAFE_MESSAGES, code) ? code : fallback
}

function denied(code, extra = {}) {
  const safe = safeCode(code)
  return { ok: false, code: safe, message: SAFE_MESSAGES[safe], ...extra }
}

function codeBlock(text) {
  const raw = String(text ?? '')
  const fence = '`'.repeat(Math.max(3, (raw.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0) + 1))
  return `${fence}\n${raw}\n${fence}`
}

function displaySnapshot(state, task, binding) {
  const latest = task?.implementationReview?.rounds?.at(-1) ?? null
  const review = latest && nonEmptyString(latest.reviewId) ? state?.reviews?.[latest.reviewId] ?? null : null
  const unverified = unverifiedProjection(latest, review)
  return {
    title: typeof task?.title === 'string' ? task.title : null,
    workspace: binding.workspace,
    planVersion: binding.planVersion,
    approvalId: binding.approvalId,
    implementationAttemptId: binding.implementationAttemptId,
    reviewRound: binding.reviewRound,
    reviewId: binding.reviewId,
    reviewedAt: binding.reviewedAt,
    verdict: typeof latest?.verdict === 'string' ? latest.verdict : null,
    reviewSummary: typeof latest?.reviewSummary === 'string'
      ? latest.reviewSummary
      : (typeof review?.summary === 'string' ? review.summary : null),
    blockingCount: Array.isArray(latest?.blocking) ? latest.blocking.length : null,
    unverified,
    worktree: { ...binding.worktree },
  }
}

/** 未验证项：只有实际记录过数组才认定“已知”；缺失明确显示未知，不显示“无”。 */
function normalizeUnverifiedItem(item) {
  if (typeof item === 'string') {
    const text = item.trim()
    return text === '' ? null : { kind: 'text', text }
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const code = typeof item.code === 'string' && item.code.trim() !== '' ? item.code.trim() : null
  const message = typeof item.message === 'string' && item.message.trim() !== ''
    ? item.message.trim()
    : (typeof item.text === 'string' && item.text.trim() !== '' ? item.text.trim() : null)
  if (code === null && message === null) return null
  return { kind: 'object', code, message }
}

function unverifiedProjection(latest, review) {
  const arrays = []
  let known = false
  for (const value of [latest?.unverified, review?.unverified]) {
    if (!Array.isArray(value)) continue
    known = true
    arrays.push(...value)
  }
  if (!known) return { known: false, items: [], invalidCount: 0 }
  const seen = new Set()
  const items = []
  let invalidCount = 0
  for (const item of arrays) {
    const normalized = normalizeUnverifiedItem(item)
    if (normalized === null) {
      invalidCount += 1
      continue
    }
    // 去重只合并语义相同的条目（同一文本即使一处是 string、一处是 {code,message} 也只显示一次）；
    // 不同文本/不同 message 必须保留。
    const text = normalized.kind === 'text' ? normalized.text : normalized.message
    const key = text !== null
      ? `text\u0000${text}`
      : `code\u0000${normalized.code ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    items.push(normalized)
  }
  return { known: true, items, invalidCount }
}

function unverifiedLine(item) {
  if (item.kind === 'text') return `- ${item.text}`
  if (item.code !== null && item.message !== null) return `- ${item.code}：${item.message}`
  return `- ${item.code ?? item.message}`
}

function unknown(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : '未知（未提供）'
}

function resultBindingMatches(acceptance, expectedBinding) {
  if (!acceptance || !expectedBinding) return false
  if (acceptance.resultDigest !== expectedBinding.resultDigest) return false
  if (!acceptance.resultBinding || !isDeepStrictEqual(acceptance.resultBinding, expectedBinding)) return false
  return true
}

/** 记录 binding、记录 hubBinding、当前 hubBinding 三者都精确匹配，才允许“同一次”判定。 */
function acceptanceMatches(acceptance, expectedBinding, expectedHubBinding, currentHubBinding) {
  if (!resultBindingMatches(acceptance, expectedBinding)) return false
  if (!acceptance.hubBinding || !sameHubBinding(acceptance.hubBinding, expectedHubBinding)) return false
  return sameHubBinding(currentHubBinding, expectedHubBinding)
}

function cardDetail({ taskId, display }) {
  let unverifiedText
  if (!display.unverified.known) unverifiedText = '未知（未提供）'
  else if (display.unverified.items.length > 0) {
    const lines = display.unverified.items.slice(0, 10).map(unverifiedLine)
    if (display.unverified.items.length > lines.length) lines.push(`- 另有 ${display.unverified.items.length - lines.length} 项未验证`)
    unverifiedText = lines.join('\n')
  } else if (display.unverified.invalidCount > 0) unverifiedText = '未知（记录无法识别）'
  else unverifiedText = '无（已记录为空）'
  return [
    '任务：', codeBlock(taskId),
    '标题：', codeBlock(unknown(display.title)),
    '工作区：', codeBlock(display.workspace),
    '方案/批准：', codeBlock(`${display.planVersion} / ${display.approvalId}`),
    '实施尝试：', codeBlock(display.implementationAttemptId),
    '审查轮次：', codeBlock(`round ${display.reviewRound} / ${display.reviewId}`),
    '审查时间：', codeBlock(unknown(display.reviewedAt)),
    '审查结论：', codeBlock(unknown(display.reviewSummary ?? display.verdict)),
    '未验证项：', codeBlock(unverifiedText),
    '工作树：', codeBlock(`${display.worktree.branch} @ ${display.worktree.baseCommit}`),
    '含义：',
    codeBlock('本卡仅记录：你已审阅并接受这一份已通过独立审查的实施结果。\n不验证、不认证工作树或磁盘当前内容；不合并、不集成、不推送、不部署；不改变权限。'),
  ].join('\n\n')
}

/**
 * @param {{ resolveService?: Function | null, resolveAgent?: Function | null,
 *   ask?: Function | null, capabilities?: { runGranted?: Function } | null,
 *   timeoutMs?: number }} [options]
 */
export function createHubResultAcceptanceConfirmation({
  resolveService = null,
  resolveAgent = null,
  ask = null,
  capabilities = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const pending = new Set()
  return async function requestResultAcceptance(input = {}) {
    const { agent, signal, callId, facts } = input ?? {}
    const sessionId = agent?.session?.id
    const taskId = facts?.taskId

    if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return denied('confirmation-failed')
    if (Object.keys(facts).some((key) => key !== 'taskId')) return denied('confirmation-failed')
    if (!nonEmptyString(taskId)) return denied('hub/task-required')
    if (!nonEmptyString(callId)) return denied('confirmation-failed')
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) return denied('confirmation-failed')
    if (!signal || typeof signal !== 'object' || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function') {
      return denied('confirmation-failed')
    }
    if (signal.aborted) return denied('confirmation-aborted')
    if (
      typeof resolveService !== 'function'
      || typeof resolveAgent !== 'function'
      || typeof ask !== 'function'
      || !capabilities
      || typeof capabilities.runGranted !== 'function'
    ) return denied('confirmation-unavailable')
    if (!nonEmptyString(sessionId)) return denied('confirmation-unavailable')
    if (agent?.session?.header?.origin === 'subagent') return denied('confirmation-unavailable')

    const id = taskId.trim()
    const key = `accept:${sessionId}:${id}`
    if (pending.has(key)) return denied('confirmation-pending')
    pending.add(key)
    try {
      const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      const throwIfAborted = () => {
        if (combined.aborted) throw Object.assign(new Error(SAFE_MESSAGES['confirmation-aborted']), { code: 'confirmation-aborted' })
      }
      const service = await resolveService()
      throwIfAborted()
      if (!service) return denied('confirmation-unavailable')
      const liveAgent = await resolveAgent(sessionId)
      throwIfAborted()
      if (!liveAgent || liveAgent !== agent) return denied('confirmation-unavailable')

      const snapshot = async (expectedBinding = null) => {
        throwIfAborted()
        const state = await service.store.read()
        throwIfAborted()
        const task = state.tasks?.[id]
        if (!task) return { failure: denied('hub/task-not-found', { taskId: id }) }
        const hubBinding = hubBindingOf(state, id)
        if (!hubBinding) return { failure: denied('hub/task-unbound', { taskId: id }) }
        if (hubBinding.sessionId !== sessionId) return { failure: denied('hub/task-other-session', { taskId: id }) }
        const derived = deriveResultAcceptanceBinding(state, id)
        if (!derived.ok) {
          if (derived.code === 'acceptance/already-accepted') {
            // 前置无卡：只报告已有历史事实，不认定本次成功；卡后由调用方精确比较。
            return {
              historical: true,
              task,
              acceptance: task.acceptance ?? null,
              taskId: id,
              hubBinding,
              binding: null,
              display: expectedBinding ? displaySnapshot(state, task, expectedBinding) : null,
            }
          }
          return { failure: denied(derived.code, { taskId: id }) }
        }
        return {
          task,
          acceptance: null,
          taskId: id,
          binding: derived.binding,
          hubBinding,
          display: displaySnapshot(state, task, derived.binding),
        }
      }

      const before = await snapshot()
      if (before.failure) return before.failure
      if (before.historical) {
        return denied('acceptance/already-accepted', {
          taskId: id,
          accepted: false,
          alreadyAccepted: true,
          historical: true,
          acceptanceId: before.acceptance?.id ?? null,
          needsVerification: false,
        })
      }
      const detail = cardDetail({ taskId: id, display: before.display })
      if (detail.length > MAX_DETAIL_LENGTH) return denied('confirmation-too-large')

      const cardId = `hub-accept-${id}-${Date.now()}`
      const answer = await ask({
        agent,
        signal: combined,
        callId,
        questions: [{
          id: cardId,
          question: `是否验收任务 ${id} 的这份实施结果？`,
          detail,
          options: [{ label: APPROVE_LABEL }, { label: CANCEL_LABEL }],
        }],
      })
      throwIfAborted()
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
      const custom = row.custom
      if (custom !== undefined && custom !== null && custom !== '') return denied('not-confirmed')

      const after = await snapshot(before.binding)
      if (after.failure) return after.failure
      if (after.historical) {
        // 卡后竞态：必须精确核对记录 binding、记录 hubBinding 与当前 binding。
        if (acceptanceMatches(after.acceptance, before.binding, before.hubBinding, after.hubBinding)) {
          if (after.display && !isDeepStrictEqual(after.display.unverified, before.display?.unverified)) {
            return denied('acceptance/result-changed', { taskId: id, field: 'unverified' })
          }
          return { ok: true, taskId: id, accepted: true, outcome: 'already_accepted', acceptanceId: after.acceptance?.id ?? null }
        }
        if (resultBindingMatches(after.acceptance, before.binding)) {
          return denied('hub/binding-changed', { taskId: id })
        }
        return denied('acceptance/already-accepted-other-result', {
          taskId: id,
          accepted: false,
          alreadyAccepted: true,
          needsVerification: false,
        })
      }
      if (!isDeepStrictEqual(after.binding, before.binding)) return denied('acceptance/result-changed', { taskId: id })
      if (!sameHubBinding(after.hubBinding, before.hubBinding)) return denied('hub/binding-changed', { taskId: id })
      // 卡片展示的未验证内容（含正式 review.unverified）在确认前后必须一致；只变它也必须拒绝旧卡。
      if (!isDeepStrictEqual(after.display?.unverified, before.display?.unverified)) {
        return denied('acceptance/result-changed', { taskId: id, field: 'unverified' })
      }

      let view
      try {
        view = await capabilities.runGranted(
          before.binding,
          async (actionId) => {
            throwIfAborted()
            return service.acceptResult(id, {
              actionId,
              expectedBinding: before.binding,
              expectedHubBinding: before.hubBinding,
            })
          },
          { hubSessionId: before.hubBinding.sessionId, hubBinding: before.hubBinding },
        )
      } catch (error) {
        const code = safeCode(error?.code, 'acceptance/outcome-unknown')
        return denied(code, {
          taskId: id,
          accepted: false,
          needsVerification: true,
          uncertain: true,
          actionConsumed: error?.details?.actionConsumed === true,
        })
      }

      if (!view || view.status !== 'accepted' || !view.acceptance?.id) {
        return denied('acceptance/outcome-unknown', {
          taskId: id,
          accepted: false,
          needsVerification: true,
          uncertain: true,
        })
      }
      return { ok: true, taskId: id, accepted: true, outcome: 'accepted', acceptanceId: view.acceptance.id }
    } catch (error) {
      if (error?.code === 'confirmation-aborted' || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        return denied('confirmation-aborted')
      }
      return denied(safeCode(error?.code, 'confirmation-failed'))
    } finally {
      pending.delete(key)
    }
  }
}
