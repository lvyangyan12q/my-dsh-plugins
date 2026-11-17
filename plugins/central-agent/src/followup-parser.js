/**
 * 补充通道的结构化解析：
 * - 回执：执行会话在回合输出中给出 `{ kind:'followup-ack', handled:[messageId...] }`，
 *   是“已业务处理”的证据；没有它就不把消息标成 processed。
 * - 提问：执行会话给出 `{ kind:'question', question, options? }`，由中枢呈现给用户。
 *
 * 只解析结构化摘要，不保存或回传完整转录。
 */
import { parseJsonObjects } from './report-parser.js'

const MAX_HANDLED = 50
const MAX_QUESTION_LENGTH = 2000
const MAX_OPTIONS = 10
const MAX_OPTION_LENGTH = 200

function truncate(value, limit) {
  const text = String(value).trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/**
 * @param {string} text
 * @returns {{ handled: string[] } | null}
 */
export function parseFollowupAck(text) {
  const objects = parseJsonObjects(text)
  const ack = objects.find((value) => value?.kind === 'followup-ack')
  if (!ack || !Array.isArray(ack.handled)) return null
  const handled = []
  const seen = new Set()
  for (const item of ack.handled) {
    if (typeof item !== 'string' || item.trim() === '' || seen.has(item.trim())) continue
    seen.add(item.trim())
    handled.push(item.trim())
    if (handled.length >= MAX_HANDLED) break
  }
  return handled.length > 0 ? { handled } : null
}

/**
 * @param {string} text
 * @returns {{ question: string, options: string[] } | null}
 */
export function parseExecutionQuestion(text) {
  const objects = parseJsonObjects(text)
  const selected = objects.find(
    (value) => value?.kind === 'question' && typeof value.question === 'string' && value.question.trim() !== '',
  )
  if (!selected) return null
  const options = []
  if (Array.isArray(selected.options)) {
    for (const option of selected.options) {
      if (typeof option !== 'string' || option.trim() === '') continue
      options.push(truncate(option, MAX_OPTION_LENGTH))
      if (options.length >= MAX_OPTIONS) break
    }
  }
  return { question: truncate(selected.question, MAX_QUESTION_LENGTH), options }
}
