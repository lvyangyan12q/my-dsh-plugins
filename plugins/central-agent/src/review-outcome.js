/**
 * 实施审查结论的纯决策逻辑（票 14）：不触碰存储、会话或 git，便于单测与复用。
 *
 * 决策口径（契约 §8）：
 * - 审查通过 → 任务可进入用户验收（代码任务的验收/集成属票 15）。
 * - 审查 blocked 且在原批准范围内 → 最多自动返工一轮。
 * - 第二轮仍 blocked、或审查认为需要扩大范围/新增工作区 → 交回用户决定，不无限循环。
 */

/** 原批准范围内允许的自动返工轮数（首版固定一轮）。 */
export const MAX_AUTOMATIC_REWORKS = 1

/**
 * 由审查结论与已用轮次得出下一步动作。
 * @param {{ verdict: { verdict: string, scopeExpansion?: boolean }, round: number, maxReworks?: number }} input
 * @returns {{ action: 'passed' } | { action: 'rework' } | { action: 'needs_attention', reason: string }}
 */
export function decideImplementationReviewOutcome({
  verdict,
  round,
  maxReworks = MAX_AUTOMATIC_REWORKS,
} = {}) {
  if (!verdict || typeof verdict.verdict !== 'string') {
    return { action: 'needs_attention', reason: 'review-verdict-missing' }
  }
  if (verdict.verdict === 'passed') return { action: 'passed' }
  if (verdict.scopeExpansion === true) return { action: 'needs_attention', reason: 'scope-expansion-required' }
  const completedReworks = Math.max(0, Number(round ?? 1) - 1)
  if (completedReworks >= Math.max(0, Number(maxReworks ?? MAX_AUTOMATIC_REWORKS))) {
    return { action: 'needs_attention', reason: 'rework-exhausted' }
  }
  return { action: 'rework' }
}

/**
 * 未验证项：独立于执行自报与审查结论的记录，说明哪些事实尚未被独立核实。
 * 自报的验证结果不算客观验证；协调层读取不到实际差异时也必须显式留下缺口。
 * @param {{ selfReport?: object | null, objectiveVerification?: object | null }} input
 * @returns {{ code: string, message: string, source: string }[]}
 */
export function buildUnverifiedItems({ selfReport = null, objectiveVerification = null } = {}) {
  const items = []
  if (!selfReport || selfReport.status !== 'reported') {
    items.push({
      code: 'self-report-unstructured',
      message: '执行会话没有输出结构化实施报告；只能依据实际差异与独立审查判断',
      source: 'executor',
    })
  } else {
    for (const text of selfReport.declaredUnverified ?? []) {
      items.push({ code: 'executor-declared-unverified', message: String(text), source: 'executor' })
    }
    const verification = Array.isArray(selfReport.verification) ? selfReport.verification : []
    if (verification.length > 0) {
      items.push({
        code: 'executor-reported-verification',
        message: `执行者自报 ${verification.length} 项验证结果；协调层没有受限验证命令通道，未独立复跑`,
        source: 'executor',
      })
    }
  }
  if (!objectiveVerification || objectiveVerification.status !== 'available') {
    items.push({
      code: objectiveVerification?.code ?? 'change-set-unavailable',
      message: objectiveVerification?.message ?? '未能读取实际差异',
      source: 'coordination',
    })
  }
  return items
}

/**
 * 审查结论中自带的未验证项（审查者声明自己没能核实的部分）转为统一记录。
 * @param {string[]} list
 */
export function reviewUnverifiedItems(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter((item) => typeof item === 'string' && item.trim() !== '')
    .slice(0, 20)
    .map((item) => ({ code: 'review-declared-unverified', message: item.trim(), source: 'reviewer' }))
}

/**
 * needs_attention 时的错误码与说明：区分「返工已用尽」与「需要扩大批准范围」。
 * @param {{ reason: string, blocking?: object[] }} input
 */
export function reviewAttention({ reason, blocking = [] } = {}) {
  if (reason === 'scope-expansion-required') {
    return {
      code: 'review-scope-expansion-required',
      message: '独立审查认为需要在原批准范围之外修复（扩大范围/新增工作区）；已停止自动返工，等待用户决定',
    }
  }
  return {
    code: 'rework-exhausted',
    message: `自动返工一轮后独立审查仍阻断（${blocking.length} 项）；已停止自动派发，等待用户决定`,
  }
}
