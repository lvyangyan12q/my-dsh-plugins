/**
 * 同任务只读修订的独立确认卡（task-73）。
 *
 * 只接收 taskId；卡片事实来自一次 `prepareAnalysisRevision` 只读预检快照；
 * 用户通过官方 ask 确认后，使用注入的单次 capability 消费，并以同一
 * binding/hubBinding 调用协调层。取消/超时/归属变化/来源变化零派发；未知不自动重试。
 */
import { isDeepStrictEqual } from 'node:util'

import { hubBindingOf, sameHubBinding } from './hub-binding.js'
import { nonEmptyString } from './util/strings.js'

const MAX_DETAIL_LENGTH = 24_000
const DEFAULT_TIMEOUT_MS = 120_000
const APPROVE_LABEL = '开始只读修订'
const CANCEL_LABEL = '取消'

const SAFE_MESSAGES = Object.freeze({
  'confirmation-unavailable': '修订确认服务尚未就绪或已失效',
  'confirmation-pending': '该任务已有待回答的修订确认卡',
  'confirmation-aborted': '修订确认已取消或超时',
  'confirmation-too-large': '修订材料过长，无法完整展示',
  'confirmation-failed': '修订确认失败；未产生修订派发',
  'not-confirmed': '未获得明确的修订确认，任务保持原状',
  'hub/task-required': '修订需要 taskId',
  'hub/task-not-found': '未知任务',
  'hub/task-unbound': '任务尚未绑定到当前中枢会话；不能从当前对话发起修订',
  'hub/task-other-session': '任务属于另一个中枢会话；不能从当前对话发起修订',
  'hub/binding-changed': '中枢绑定在确认期间发生变化；请重新确认',
  'analysis-revision/source-changed': '修订来源在确认期间发生变化；请重新确认',
  'analysis-revision/capability-unavailable': '修订授权能力不可用；未派发',
  'analysis-revision/authorization-failed': '修订授权校验失败；未派发',
  'analysis-revision/dispatch-unknown': '修订派发结果未知；不自动重试，需人工核实',
  'analysis-revision/prompt-unknown': '修订提示投递结果未知；不自动重试，需人工核实',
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

function unknown(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : '未知（未提供）'
}

function cardDetail({ display }) {
  const blocking = Array.isArray(display.blocking) ? display.blocking : []
  const blockingLines = blocking.length > 0
    ? blocking.slice(0, 10).map((item) => `- ${item.issue || '（无 issue 文本）'}${
        Array.isArray(item.evidence) && item.evidence.length > 0
          ? `\n  证据：${item.evidence.join('、')}`
          : ''
      }`).join('\n')
    : '（无阻断项记录）'
  const findings = Array.isArray(display.reportFindings) ? display.reportFindings.slice(0, 10) : []
  return [
    '任务：', codeBlock(display.taskId),
    '标题：', codeBlock(unknown(display.title)),
    '工作区：', codeBlock(unknown(display.workspace)),
    '来源报告：', codeBlock(display.reportId),
    '报告摘要：', codeBlock(unknown(display.reportSummary)),
    '报告发现（有界引用）：', codeBlock(findings.length > 0 ? findings.map((line) => `- ${line}`).join('\n') : '（无）'),
    '来源审查：', codeBlock(`${display.reviewId} / ${display.reviewVerdict}`),
    '审查摘要：', codeBlock(unknown(display.reviewSummary)),
    '原审查阻断事项：', codeBlock(blockingLines),
    '来源方案版本：', codeBlock(unknown(display.planVersion)),
    '方案摘要：', codeBlock(unknown(display.planSummary)),
    '含义：',
    codeBlock('本卡只发起一次同任务只读修订：不修改旧报告/审查/方案；新报告必须重新独立审查；不批准、不实施、不集成、不上线。'),
  ].join('\n\n')
}

/**
 * @param {{ resolveService?: Function | null, resolveAgent?: Function | null,
 *   ask?: Function | null, capabilities?: { runGranted?: Function } | null,
 *   timeoutMs?: number }} [options]
 */
export function createHubAnalysisRevisionConfirmation({
  resolveService = null,
  resolveAgent = null,
  ask = null,
  capabilities = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const pending = new Set()
  return async function requestAnalysisRevision(input = {}) {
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
    const key = `analysis-revision:${sessionId}:${id}`
    if (pending.has(key)) return denied('confirmation-pending')
    pending.add(key)
    try {
      const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      const throwIfAborted = () => {
        if (combined.aborted) throw Object.assign(new Error(SAFE_MESSAGES['confirmation-aborted']), { code: 'confirmation-aborted' })
      }
      const service = await resolveService()
      throwIfAborted()
      if (!service || typeof service.prepareAnalysisRevision !== 'function' || typeof service.startAnalysisRevision !== 'function') {
        return denied('confirmation-unavailable')
      }
      const liveAgent = await resolveAgent(sessionId)
      throwIfAborted()
      if (!liveAgent || liveAgent !== agent) return denied('confirmation-unavailable')

      const state = await service.store.read()
      throwIfAborted()
      if (!state.tasks?.[id]) return denied('hub/task-not-found', { taskId: id })
      const hubBinding = hubBindingOf(state, id)
      if (!hubBinding) return denied('hub/task-unbound', { taskId: id })
      if (hubBinding.sessionId !== sessionId) return denied('hub/task-other-session', { taskId: id })

      const prepared = await service.prepareAnalysisRevision(id)
      throwIfAborted()
      if (!prepared?.ok) {
        return {
          ok: false,
          code: safeCode(prepared?.code, 'confirmation-failed'),
          message: prepared?.message ?? SAFE_MESSAGES['confirmation-failed'],
        }
      }
      const detail = cardDetail({ display: prepared.display })
      if (detail.length > MAX_DETAIL_LENGTH) return denied('confirmation-too-large')

      const cardId = `hub-analysis-revision-${id}-${Date.now()}`
      const answer = await ask({
        agent,
        signal: combined,
        callId,
        questions: [{
          id: cardId,
          question: `是否对任务 ${id} 发起只读方案修订？`,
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
      ) return denied('not-confirmed')
      if (row.custom !== undefined && row.custom !== null && row.custom !== '') return denied('not-confirmed')

      const afterState = await service.store.read()
      throwIfAborted()
      const afterHubBinding = hubBindingOf(afterState, id)
      if (!sameHubBinding(afterHubBinding, hubBinding)) return denied('hub/binding-changed', { taskId: id })
      const afterPrepared = await service.prepareAnalysisRevision(id)
      throwIfAborted()
      if (!afterPrepared?.ok) {
        return {
          ok: false,
          code: safeCode(afterPrepared?.code, 'analysis-revision/source-changed'),
          message: afterPrepared?.message ?? SAFE_MESSAGES['analysis-revision/source-changed'],
        }
      }
      if (!isDeepStrictEqual(afterPrepared.binding, prepared.binding)) {
        return denied('analysis-revision/source-changed', { taskId: id })
      }

      let started
      try {
        started = await capabilities.runGranted(
          prepared.binding,
          async (actionId) => service.startAnalysisRevision(id, {
            expectedBinding: prepared.binding,
            expectedHubBinding: hubBinding,
            actionId,
          }),
          { hubSessionId: hubBinding.sessionId, hubBinding },
        )
      } catch {
        return {
          ok: false,
          code: 'analysis-revision/outcome-unknown',
          message: '修订启动异常；结果未知，不自动重试，需人工核实',
          needsVerification: true,
          uncertain: true,
        }
      }

      if (started?.ok === true && started.outcome === 'revision_dispatched') {
        const revision = started.task?.analysisRevision ?? null
        const revisionId = nonEmptyString(revision?.revisionId) ? revision.revisionId : null
        const attemptId = nonEmptyString(revision?.attemptId) ? revision.attemptId : null
        const requestId = nonEmptyString(revision?.requestId) ? revision.requestId : null
        if (revisionId === null || attemptId === null || requestId === null) {
          return {
            ok: false,
            code: 'analysis-revision/outcome-unknown',
            message: '修订已返回派发结果，但关键事实缺失；不能当作成功，需人工核实，不自动重试',
            needsVerification: true,
            uncertain: true,
          }
        }
        return {
          ok: true,
          taskId: id,
          outcome: 'revision_dispatched',
          revisionId,
          attemptId,
          requestId,
          needsVerification: false,
        }
      }
      const code = safeCode(started?.code, 'analysis-revision/outcome-unknown')
      const needsVerification = code.includes('dispatch-unknown')
        || code.includes('prompt-unknown')
        || code.includes('outcome-unknown')
        || started?.outcome === 'ignored'
        || started?.outcome === 'unknown'
      return {
        ok: false,
        code,
        message: SAFE_MESSAGES[code] ?? '修订未派发或结果未知',
        needsVerification,
        uncertain: needsVerification,
      }
    } catch (error) {
      if (error?.code === 'confirmation-aborted' || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        return denied('confirmation-aborted')
      }
      return denied('confirmation-failed')
    } finally {
      pending.delete(key)
    }
  }
}
