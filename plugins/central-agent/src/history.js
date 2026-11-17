/**
 * 任务历史：迟到/重复报告、无证据回执、未知会话事件等只进历史，
 * 不覆盖当前任务状态、不触发重复审查。历史只保存元数据与摘要，不保存转录。
 *
 * 历史表 `state.history` 是数组；旧 state.json 没有该表时按需补齐，版本不变。
 */
export const HISTORY_LIMIT = 500

/**
 * @param {object} state 存储草稿
 * @param {{ id?: string, kind: string, taskId?: string | null, attemptId?: string | null,
 *   sessionId?: string | null, requestId?: string | null, at: string, summary?: string | null }} entry
 */
export function appendHistory(state, entry, { limit = HISTORY_LIMIT } = {}) {
  if (!Array.isArray(state.history)) state.history = []
  state.history.push({
    id: entry.id ?? null,
    kind: entry.kind,
    taskId: entry.taskId ?? null,
    attemptId: entry.attemptId ?? null,
    sessionId: entry.sessionId ?? null,
    requestId: entry.requestId ?? null,
    at: entry.at,
    summary: entry.summary ?? null,
  })
  if (state.history.length > limit) state.history.splice(0, state.history.length - limit)
}

/** 任务视图中的历史：只给出与该任务相关的最近条目（不含其他任务/全局噪声）。 */
export function taskHistoryView(state, taskId, { limit = 50 } = {}) {
  const entries = Array.isArray(state.history) ? state.history : []
  return entries
    .filter((entry) => entry.taskId === taskId)
    .slice(-limit)
    .map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      attemptId: entry.attemptId,
      requestId: entry.requestId,
      at: entry.at,
      summary: entry.summary,
    }))
}
