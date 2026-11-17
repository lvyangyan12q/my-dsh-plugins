/**
 * 标识生成。任务身份与宿主会话身份分开：session() 生成的是**请求值**，
 * 真正生效的 sessionId 永远以宿主返回值为准（见 hub-service）。
 */
import { randomUUID } from 'node:crypto'

const token = () => randomUUID().replace(/-/g, '').slice(0, 12)

export function createIdFactory() {
  return {
    task: () => `task-${token()}`,
    subtask: () => `subtask-${token()}`,
    attempt: () => `attempt-${token()}`,
    session: () => `hub-analysis-${token()}`,
    message: () => `msg-${token()}`,
    report: () => `report-${token()}`,
    review: () => `review-${token()}`,
    question: () => `question-${token()}`,
    history: () => `history-${token()}`,
    approval: () => `approval-${token()}`,
    acceptance: () => `acceptance-${token()}`,
    notification: () => `notification-${token()}`,
    // 票 23：知识维护请求记录（与任务/尝试身份分开）。
    knowledgeMaintenance: () => `maintenance-${token()}`,
    // 票 24：知识复用效果标注记录。
    knowledgeEffect: () => `knowledge-effect-${token()}`,
  }
}
