import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

import { RESULT_ACCEPTANCE_BINDING_KIND } from './result-acceptance-binding.js'

/**
 * 固定 kind allowlist（task-49 L1）：plan approval 与 implementation start 各有独立语义；
 * 其余 kind（含未来验收/集成动作）在本层一律拒绝，不能复用同一确认能力。
 */
export const CAPABILITY_KINDS = Object.freeze(['plan-approval', 'implementation-start'])

/**
 * 结果验收的独立 kind（task-65）：与 plan-approval / implementation-start 完全隔离，
 * 由单独的 capability 实例承载；不注册工具、不开放 HTTP、不调用 acceptResult。
 */
export const RESULT_ACCEPTANCE_CAPABILITY_KIND = RESULT_ACCEPTANCE_BINDING_KIND
export const RESULT_ACCEPTANCE_CAPABILITY_KINDS = Object.freeze([RESULT_ACCEPTANCE_CAPABILITY_KIND])

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

/** 归一化中枢绑定代次：只接受 { sessionId, boundAt }；用于精确比较。 */
function normalizeHubBinding(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined
  if (!nonEmptyString(entry.sessionId)) return undefined
  return { sessionId: entry.sessionId.trim(), boundAt: entry.boundAt ?? null }
}

/** 校验 task-64 结果身份 binding 的形状；只做形状/必填校验，不重算摘要。 */
function validateResultAcceptanceBinding(binding) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
    throw new Error('acceptance binding invalid: object required')
  }
  if (binding.kind !== RESULT_ACCEPTANCE_CAPABILITY_KIND) {
    throw new Error('acceptance binding invalid: kind must be result-acceptance')
  }
  for (const field of [
    'taskId',
    'workspace',
    'planVersion',
    'approvalId',
    'implementationAttemptId',
    'reviewAttemptId',
    'reviewId',
    'reviewedAt',
  ]) {
    if (!nonEmptyString(binding[field])) throw new Error(`acceptance binding invalid: ${field}`)
  }
  if (!Number.isSafeInteger(binding.reviewRound) || binding.reviewRound < 1) {
    throw new Error('acceptance binding invalid: reviewRound')
  }
  if (!Number.isSafeInteger(binding.stopEpoch) || binding.stopEpoch < 0) {
    throw new Error('acceptance binding invalid: stopEpoch')
  }
  if (binding.verdict !== 'passed') throw new Error('acceptance binding invalid: verdict')
  if (!binding.worktree || typeof binding.worktree !== 'object' || Array.isArray(binding.worktree)) {
    throw new Error('acceptance binding invalid: worktree')
  }
  for (const field of ['path', 'branch', 'baseCommit']) {
    if (!nonEmptyString(binding.worktree[field])) throw new Error(`acceptance binding invalid: worktree.${field}`)
  }
  if (typeof binding.resultDigest !== 'string' || !/^[a-f0-9]{64}$/.test(binding.resultDigest)) {
    throw new Error('acceptance binding invalid: resultDigest')
  }
}

/**
 * 通用进程内单次确认能力。
 * @param {{ kinds: readonly string[], validateBinding?: ((binding: object) => void) | null,
 *   requireHubBinding?: boolean, now?: () => number, ttlMs?: number }} options
 */
function createCapability({
  kinds,
  validateBinding = null,
  requireHubBinding = false,
  now = Date.now,
  ttlMs = 60_000,
}) {
  const frames = new AsyncLocalStorage()
  const entries = new Map()
  const pending = new Set()
  let disposed = false

  const resolver = {
    // 裸 actionId / 其它业务动作一律不授予；只有 runGranted 的 ALS 帧内可消费。
    resolve: async () => ({ ok: false, reason: 'confirmation-required' }),
    async consume(input = {}) {
      const { actionId, taskId, kind, binding } = input ?? {}
      if (!nonEmptyString(actionId)) return { ok: false, reason: 'action-id-missing' }
      const entry = entries.get(actionId.trim())
      if (!entry || frames.getStore() !== entry) return { ok: false, reason: 'not-trusted' }
      if (entry.used) return { ok: false, reason: 'already-consumed' }
      const at = now()
      if (at >= entry.expiresAt) return { ok: false, reason: 'expired' }
      if (!kinds.includes(kind)) return { ok: false, reason: 'unsupported-kind' }

      if (requireHubBinding) {
        if (!nonEmptyString(input.hubSessionId)) return { ok: false, reason: 'hub-session-missing' }
        const hubBinding = normalizeHubBinding(input.hubBinding)
        if (!hubBinding) return { ok: false, reason: 'hub-binding-missing' }
        if (
          hubBinding.sessionId !== input.hubSessionId.trim()
          || hubBinding.sessionId !== entry.hubSessionId
        ) {
          return { ok: false, reason: 'hub-session-mismatch' }
        }
        if (!isDeepStrictEqual(hubBinding, entry.hubBinding)) {
          return { ok: false, reason: 'hub-binding-mismatch' }
        }
      }

      if (
        taskId !== entry.binding.taskId
        || kind !== entry.binding.kind
        || !isDeepStrictEqual(binding, entry.binding)
      ) {
        return { ok: false, reason: 'binding-mismatch' }
      }
      // No await between checking and consuming: concurrent callers cannot double spend.
      entry.used = true
      const result = {
        ok: true,
        actor: 'local-client',
        binding: structuredClone(entry.binding),
        hubSessionId: entry.hubSessionId,
        consumedAt: new Date(at).toISOString(),
      }
      if (requireHubBinding) result.hubBinding = structuredClone(entry.hubBinding)
      return result
    },
  }

  return {
    // 供消费端识别能力支持的动作种类；不包含动作参数或 id，不泄漏能力内容。
    kinds,
    resolver,
    dispose() {
      disposed = true
      entries.clear()
      pending.clear()
    },
    async runGranted(binding, callback, options = {}) {
      if (disposed) throw new Error('confirmation capability disposed')
      if (!binding || typeof binding !== 'object' || !kinds.includes(binding.kind) || !nonEmptyString(binding.taskId)) {
        throw new Error('unsupported confirmation binding')
      }
      if (validateBinding) validateBinding(binding)

      let hubSessionId = null
      let hubBinding = null
      if (requireHubBinding) {
        if (!nonEmptyString(options?.hubSessionId)) {
          throw new Error('acceptance capability requires hub session')
        }
        hubBinding = normalizeHubBinding(options?.hubBinding)
        if (!hubBinding) throw new Error('acceptance capability requires hub binding')
        if (hubBinding.sessionId !== options.hubSessionId.trim()) {
          throw new Error('acceptance capability requires matching hub session')
        }
        hubSessionId = hubBinding.sessionId
      } else {
        hubSessionId = nonEmptyString(options?.hubSessionId) ? options.hubSessionId.trim() : null
      }

      const key = `${binding.kind}:${binding.taskId}`
      if (pending.has(key)) throw new Error('confirmation already in progress')
      const actionId = randomUUID()
      const entry = {
        binding: structuredClone(binding),
        hubSessionId,
        hubBinding,
        used: false,
        expiresAt: now() + ttlMs,
      }
      pending.add(key)
      entries.set(actionId, entry)
      try {
        return await frames.run(entry, () => callback(actionId))
      } finally {
        entries.delete(actionId)
        pending.delete(key)
      }
    },
  }
}

/** 现有 plan-approval / implementation-start 能力：行为保持不变。 */
export function createUserActionCapabilities({ now = Date.now, ttlMs = 60_000 } = {}) {
  return createCapability({ kinds: CAPABILITY_KINDS, now, ttlMs })
}

/**
 * 结果验收的独立单次确认能力（task-65）。
 *
 * 与现有能力的区别：
 * - kind 固定为 `result-acceptance`，不混入 plan-approval / implementation-start；
 * - binding 必须是 task-64 派生结果身份（形状校验，不重算摘要）；
 * - 额外冻结并精确核对中枢会话与绑定代次 `{ sessionId, boundAt }`；
 * - consume 必须同时传入 actionId + 精确 binding + hubSessionId + hubBinding，缺一/变更/异会话/重放拒绝。
 *
 * @param {{ now?: () => number, ttlMs?: number }} [options]
 */
export function createResultAcceptanceCapability({ now = Date.now, ttlMs = 60_000 } = {}) {
  return createCapability({
    kinds: RESULT_ACCEPTANCE_CAPABILITY_KINDS,
    validateBinding: validateResultAcceptanceBinding,
    requireHubBinding: true,
    now,
    ttlMs,
  })
}
