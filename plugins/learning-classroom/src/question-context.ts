/**
 * The frozen question-context text contract.
 *
 * "Ask the teacher" never hands the composer a live reference to a lecture or a
 * note. It builds one plain-text block here — space, material, file version and
 * excerpt — and appends that block to the learner's existing native draft.
 * Because the block is text, switching topics, lecture files or note versions
 * afterwards cannot rewrite what was already asked; the native Session history
 * is the only place the sent question is stored (no second chat database).
 */

/** Which material the excerpt came from; the reader names it in the block. */
export type QuestionContextKind = 'lecture' | 'lecture-selection' | 'note-selection' | 'experiment-snapshot'

/** Structured facts frozen when the learner asks about a dynamic experiment. */
export interface ExperimentSnapshotMeta {
  scopeLabel: string | null
  parameters: readonly { name: string; label: string; value: number; unit: string }[]
  readouts: readonly { name: string; label: string; formatted: string; error: string | null }[]
  sources: readonly string[]
}

/** Everything the block freezes at the moment the learner asks. */
export interface QuestionContextInput {
  kind: QuestionContextKind
  /** Learning space title, the learner's theme for this conversation. */
  spaceTitle: string
  /** Material title, derived from the file when the Host has one. */
  title: string
  /** Space-relative path of the material file. */
  path: string
  /** Content version read from the Host; null when the Host has no version. */
  version: string | null
  /** A note excerpt taken from unsaved editor text rather than the disk copy. */
  unsaved: boolean
  excerpt: string
  truncated: boolean
  /** Present only when `kind === 'experiment-snapshot'`. */
  snapshot?: ExperimentSnapshotMeta
}

/** Maximum excerpt length: one material fragment, never the vault. */
export const questionExcerptLimit = 4000

/** One context block the learner appended, kept for viewing and removal. */
export interface AskedContext extends QuestionContextInput {
  /** Local identity for the context bar; not persisted and not sent. */
  id: string
  /** The exact text appended to the draft. */
  block: string
}

/** Outcome of asking the teacher; a refusal always explains itself. */
export type AskQuestionResult = { ok: true } | { ok: false; reason: string }

/** The classroom's "ask the teacher" capability handed to the reading zones. */
export interface AskTeacher {
  /** Whether the native append seam is available right now. */
  available: boolean
  /** Why asking is unavailable; '' while it is available. */
  reason: string
  ask(input: QuestionContextInput): Promise<AskQuestionResult>
}

/** Build one frozen context record and the exact text appended to the draft. */
export function createAskedContext(input: QuestionContextInput, id: string): AskedContext {
  return { ...input, id, block: formatQuestionBlock(input, id) }
}

/** Material label shown in the context strip and used as its button label. */
export function questionMaterialLabel(input: Pick<QuestionContextInput, 'kind' | 'title'>): string {
  if (input.kind === 'experiment-snapshot') return `实验《${input.title}》快照`
  if (input.kind === 'note-selection') return `笔记《${input.title}》`
  if (input.kind === 'lecture-selection') return `讲义《${input.title}》选段`
  return `讲义《${input.title}》`
}

/**
 * Normalize learner-selected or material text into a bounded excerpt.
 * Line endings are unified, edge whitespace and runs of blank lines are
 * collapsed, and an over-long excerpt is cut by UTF-16 length rather than
 * silently dropped.
 */
export function excerptForQuestion(
  text: string,
  limit: number = questionExcerptLimit,
): { text: string; truncated: boolean } {
  const normalized = text
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
  if (normalized === '') return { text: '', truncated: false }
  if (normalized.length <= limit) return { text: normalized, truncated: false }
  return { text: normalized.slice(0, limit), truncated: true }
}

/** Quote the excerpt so it reads as source material in the native message. */
function quoteExcerpt(excerpt: string): string {
  return excerpt.split('\n').map(line => (line === '' ? '>' : `> ${line}`)).join('\n')
}

function hasVersion(version: string | null | undefined): version is string {
  return typeof version === 'string' && version.trim() !== ''
}

function versionLine(input: QuestionContextInput): string {
  if (input.unsaved) {
    return hasVersion(input.version)
      ? `版本：未保存（基于磁盘版本 ${input.version}）`
      : '版本：未保存（磁盘基础版本未知）'
  }
  if (!hasVersion(input.version)) return '版本：未知（宿主未提供文件版本）'
  return `版本：${input.version}`
}

function materialLine(input: QuestionContextInput): string {
  if (input.kind === 'experiment-snapshot') return `材料：实验《${input.title}》快照 · ${input.path}`
  if (input.kind === 'note-selection') {
    return input.unsaved
      ? `材料：笔记《${input.title}》 · ${input.path}（未保存，取自当前编辑内容）`
      : `材料：笔记《${input.title}》 · ${input.path}`
  }
  if (input.kind === 'lecture-selection') return `材料：讲义《${input.title}》选段 · ${input.path}`
  return `材料：讲义《${input.title}》 · ${input.path}`
}

/**
 * Format the frozen context block. Pure text: the learner can see exactly what
 * will be sent before sending, and the block never changes after it is built.
 *
 * A visible per-block token (`编号`) keeps two questions about the same material
 * distinguishable: without it a repeated ask would produce byte-identical
 * blocks, and removing either copy would be a guess.
 */
export function formatQuestionBlock(input: QuestionContextInput, token?: string): string {
  const sources = input.snapshot?.sources ?? []
  const lines = [
    '【提问上下文】',
    ...token === undefined || token.trim() === '' ? [] : [`编号：${token.trim()}`],
    `主题：${input.spaceTitle}`,
    materialLine(input),
    versionLine(input),
    ...sources.length > 0 ? [`来源：${sources.join('、')}`] : [],
    '摘录：',
    quoteExcerpt(input.excerpt),
  ]
  if (input.truncated) lines.push('> ……（摘录过长，已截断）')
  return lines.join('\n')
}

/**
 * Append a block below the learner's existing draft. Existing text is kept
 * byte-for-byte (a whitespace-only draft is still learner text); only an
 * exactly-empty draft takes the block as its whole content.
 */
export function appendContextBlock(draft: string, block: string): string {
  if (draft === '') return block
  return `${draft}\n\n${block}`
}

/** Result of taking one previously appended block back out of a draft. */
export type RemoveContextResult =
  | { status: 'removed'; draft: string }
  | { status: 'missing' }
  | { status: 'ambiguous' }

/**
 * Remove exactly one appended block and restore the surrounding draft.
 *
 * The block itself is the only text this function owns. When it sits after the
 * learner's text, the single blank line our append introduced before it belongs
 * to neither side and goes with the block; everything else — including blank
 * lines the learner typed before or after — is returned untouched. There is no
 * trimming, so the pre-append draft comes back byte-for-byte.
 *
 * The block must occur exactly once: a repeated block would make removal a
 * guess about which question the learner meant to change.
 */
export function removeContextBlock(draft: string, block: string): RemoveContextResult {
  const first = draft.indexOf(block)
  if (first < 0) return { status: 'missing' }
  if (draft.indexOf(block, first + block.length) >= 0) return { status: 'ambiguous' }
  const start = first >= 2 && draft.slice(first - 2, first) === '\n\n' ? first - 2 : first
  return { status: 'removed', draft: draft.slice(0, start) + draft.slice(first + block.length) }
}

/** Result of replacing one previously appended block in place. */
export type ReplaceContextResult =
  | { status: 'replaced'; draft: string }
  | { status: 'missing' }
  | { status: 'ambiguous' }

/**
 * Replace exactly one appended block in place while preserving every byte of
 * surrounding learner text. Used when the learner explicitly updates a frozen
 * experiment snapshot before sending.
 */
export function replaceContextBlock(draft: string, oldBlock: string, newBlock: string): ReplaceContextResult {
  const first = draft.indexOf(oldBlock)
  if (first < 0) return { status: 'missing' }
  if (draft.indexOf(oldBlock, first + oldBlock.length) >= 0) return { status: 'ambiguous' }
  return {
    status: 'replaced',
    draft: draft.slice(0, first) + newBlock + draft.slice(first + oldBlock.length),
  }
}
