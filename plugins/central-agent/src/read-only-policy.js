/**
 * 只读策略：分析尝试上允许的动作用白名单表达，实施类动作一律由协调层拒绝。
 * 这是实现层边界，不依赖提示词自律；有效率的真实边界仍是宿主 sandbox 模式。
 */
import { BadRequestError } from './errors.js'
import { ReadOnlyViolationError } from './errors.js'

export const READ_ONLY = 'read-only'

/** 只读尝试允许的动作（读取、定位、分析、报告、审查）。 */
export const READ_ONLY_ACTIONS = Object.freeze([
  'read',
  'list',
  'search',
  'glob',
  'stat',
  'analyze',
  'report',
  'review',
])

/** 实施类动作：只读尝试必须拒绝（写文件、改代码、git 变更、外部副作用）。 */
export const IMPLEMENTATION_ACTIONS = Object.freeze([
  'write',
  'edit',
  'create',
  'append',
  'delete',
  'remove',
  'move',
  'rename',
  'apply-patch',
  'checkout',
  'reset',
  'commit',
  'merge',
  'rebase',
  'push',
  'install',
  'deploy',
  'create-worktree',
])

const READ_SET = new Set(READ_ONLY_ACTIONS)
const IMPLEMENTATION_SET = new Set(IMPLEMENTATION_ACTIONS)

function normalizeAction(action) {
  if (typeof action !== 'string' || action.trim() === '') {
    throw new BadRequestError('action-required', '动作名不能为空', { details: { field: 'action' } })
  }
  // 允许 `fs.write` 这类命名空间写法，按最后一段判断。
  return action.trim().split('.').pop().toLowerCase()
}

export function isReadOnlyAction(action) {
  return READ_SET.has(normalizeAction(action))
}

export function isImplementationAction(action) {
  return IMPLEMENTATION_SET.has(normalizeAction(action))
}

/**
 * 在某个执行尝试上校验动作是否允许。
 * 只读尝试（sandbox=read-only 或实施审查尝试）上出现实施类动作时抛出
 * 403 read-only-violation（协调层拒绝，无副作用）。
 * @param {{ id?: string, sandboxMode?: string, phase?: string } | null | undefined} attempt
 * @param {string} action
 * @returns {{ allowed: true, action: string }}
 */
export function assertActionAllowed(attempt, action) {
  const normalized = normalizeAction(action)
  if (!attempt) {
    throw new BadRequestError('invalid-attempt', '没有可用的执行尝试', { details: { field: 'attempt' } })
  }
  // 审查尝试按一次性只读上下文处理：即使宿主 sandbox 记录异常，也不允许实施类动作。
  const readOnlyAttempt = attempt.sandboxMode === READ_ONLY || attempt.phase === 'implementation'
  if (readOnlyAttempt && IMPLEMENTATION_SET.has(normalized)) {
    throw new ReadOnlyViolationError(`只读尝试拒绝实施类动作：${normalized}`, {
      details: {
        attemptId: attempt.id ?? null,
        action: normalized,
        sandboxMode: attempt.sandboxMode ?? null,
        phase: attempt.phase ?? null,
      },
    })
  }
  return { allowed: true, action: normalized }
}
