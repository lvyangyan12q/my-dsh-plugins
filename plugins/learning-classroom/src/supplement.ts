import { z } from 'zod'
import { ClassroomError } from './errors.ts'
import {
  createEmptyPracticeRecord,
  markLessonCompleted,
  markLessonViewed,
  practiceRecordSchema,
  recordPracticeAttempt,
  resolvePracticeQuestion,
  type PracticeAttempt,
  type PracticeQuestion,
  type PracticeRecord,
} from './practice.ts'

export const supplementFileName = '课外课堂.json'
export const supplementRootFolder = '课外'
export const maxSupplementBytes = 2 * 1024 * 1024

export const supplementIdSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, '课外课堂编号只能包含字母、数字、下划线和连字符')

export const supplementSnapshotMetaSchema = z.strictObject({
  scopeLabel: z.string().nullable(),
  parameters: z.array(z.strictObject({
    name: z.string(),
    label: z.string(),
    value: z.number().finite(),
    unit: z.string(),
  })).max(32),
  readouts: z.array(z.strictObject({
    name: z.string(),
    label: z.string(),
    formatted: z.string(),
    error: z.string().nullable(),
  })).max(32),
  sources: z.array(z.string()).max(50),
})

export const supplementSourceSchema = z.strictObject({
  kind: z.enum(['lecture', 'lecture-selection', 'note-selection', 'experiment-snapshot', 'manual']),
  title: z.string().trim().min(1).max(200),
  path: z.string().max(400),
  version: z.string().max(200).nullable(),
  unsaved: z.boolean().default(false),
  excerpt: z.string().max(4000),
  truncated: z.boolean().default(false),
  snapshot: supplementSnapshotMetaSchema.optional(),
})

export type SupplementSource = z.infer<typeof supplementSourceSchema>

export const supplementReturnPointSchema = z.strictObject({
  lecturePath: z.string().max(400).nullable().default(null),
  lectureVersion: z.string().max(200).nullable().default(null),
  lessonId: z.string().max(400).nullable().default(null),
  questionId: z.string().max(120).nullable().default(null),
  experimentValues: z.record(z.string(), z.number().finite()).default({}),
  experimentScope: z.string().max(120).nullable().default(null),
  prediction: z.string().max(200).nullable().default(null),
  options: z.record(z.string(), z.string().max(500)).default({}),
  inputDraft: z.string().max(16000).default(''),
  anchor: z.string().max(400).nullable().default(null),
  scrollTop: z.number().finite().min(0).max(10_000_000).default(0),
  panelMode: z.enum(['classroom', 'canvas']).default('classroom'),
})

export type SupplementReturnPoint = z.infer<typeof supplementReturnPointSchema>

export const supplementStatusSchema = z.enum(['saved', 'active', 'resolved'])
export type SupplementStatus = z.infer<typeof supplementStatusSchema>

export const supplementItemSchema = z.strictObject({
  id: supplementIdSchema,
  title: z.string().trim().min(1).max(160),
  question: z.string().trim().min(1).max(4000),
  status: supplementStatusSchema,
  sessionId: z.string().trim().min(1).max(200).nullable(),
  source: supplementSourceSchema,
  returnPoint: supplementReturnPointSchema.nullable(),
  practice: practiceRecordSchema,
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
  resolvedAt: z.string().min(1).max(64).nullable(),
})

export type SupplementItem = z.infer<typeof supplementItemSchema>

export const supplementRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  spaceId: z.string().trim().min(1).max(64),
  items: z.array(supplementItemSchema).max(500),
})

export type SupplementRecord = z.infer<typeof supplementRecordSchema>

/** Space-relative lecture directory belonging strictly to one supplement classroom. */
export function supplementLectureFolder(supplementId: string): string {
  const id = supplementIdSchema.parse(supplementId)
  return `${supplementRootFolder}/${id}/讲义`
}

export function createEmptySupplementRecord(spaceId: string): SupplementRecord {
  return {
    schemaVersion: 1,
    spaceId,
    items: [],
  }
}

export function parseSupplementRecord(raw: string, expectedSpaceId: string): SupplementRecord {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    throw new ClassroomError('supplement-corrupt', '课外课堂记录文件不是合法 JSON，已拒绝覆盖。', 409)
  }
  const result = supplementRecordSchema.safeParse(parsedJson)
  if (!result.success) {
    throw new ClassroomError('supplement-corrupt', '课外课堂记录文件结构不合法，已拒绝覆盖。', 409)
  }
  if (result.data.spaceId !== expectedSpaceId) {
    throw new ClassroomError('supplement-space-mismatch', '课外课堂记录不属于当前学习空间。', 409)
  }
  return result.data
}

export interface BookmarkSupplementInput {
  id: string
  title: string
  question: string
  source: SupplementSource
  returnPoint: SupplementReturnPoint | null
  now?: string
}

/** Save a doubt/question for later or before starting a supplement. Never binds a session. */
export function bookmarkSupplement(
  record: SupplementRecord,
  input: BookmarkSupplementInput,
): { record: SupplementRecord; item: SupplementItem } {
  const id = supplementIdSchema.parse(input.id)
  if (record.items.some(existing => existing.id === id)) {
    throw new ClassroomError('supplement-exists', `课外课堂已存在：${id}`, 409)
  }
  const timestamp = input.now ?? new Date().toISOString()
  const item: SupplementItem = {
    id,
    title: input.title.trim(),
    question: input.question.trim(),
    status: 'saved',
    sessionId: null,
    source: supplementSourceSchema.parse(input.source),
    returnPoint: input.returnPoint === null ? null : supplementReturnPointSchema.parse(input.returnPoint),
    practice: createEmptyPracticeRecord(record.spaceId),
    createdAt: timestamp,
    updatedAt: timestamp,
    resolvedAt: null,
  }
  return {
    record: { ...record, items: [...record.items, item] },
    item,
  }
}

/**
 * Bind a real native Session to one supplement classroom. Idempotent when
 * binding the exact same sessionId; refuses overwriting with a different session
 * or reusing a sessionId already bound to another supplement in this space.
 */
export function bindSupplementSession(
  record: SupplementRecord,
  supplementId: string,
  sessionId: string,
  now?: string,
): { record: SupplementRecord; item: SupplementItem; reused: boolean } {
  const trimmedSession = sessionId.trim()
  if (trimmedSession === '') {
    throw new ClassroomError('session-unbound', '会话编号不能为空。', 400)
  }
  const target = record.items.find(item => item.id === supplementId)
  if (!target) {
    throw new ClassroomError('supplement-not-found', `课外课堂不存在：${supplementId}`, 404)
  }
  const other = record.items.find(item => item.id !== supplementId && item.sessionId === trimmedSession)
  if (other) {
    throw new ClassroomError('session-ambiguous', `该会话已被课外课堂「${other.title}」绑定，拒绝重复绑定。`, 409)
  }
  if (target.sessionId !== null && target.sessionId !== trimmedSession) {
    throw new ClassroomError('supplement-session-conflict', `课外课堂「${target.title}」已绑定另一个会话，不能覆盖。`, 409)
  }
  const reused = target.sessionId === trimmedSession
  const timestamp = now ?? new Date().toISOString()
  const updated: SupplementItem = {
    ...target,
    sessionId: trimmedSession,
    status: target.status === 'resolved' ? 'resolved' : 'active',
    updatedAt: reused ? target.updatedAt : timestamp,
  }
  return {
    record: { ...record, items: record.items.map(item => (item.id === supplementId ? updated : item)) },
    item: updated,
    reused,
  }
}

/** Mark a supplement resolved without touching its session, lectures, practice, or return point. */
export function resolveSupplement(
  record: SupplementRecord,
  supplementId: string,
  now?: string,
): { record: SupplementRecord; item: SupplementItem } {
  const target = record.items.find(item => item.id === supplementId)
  if (!target) {
    throw new ClassroomError('supplement-not-found', `课外课堂不存在：${supplementId}`, 404)
  }
  const timestamp = now ?? new Date().toISOString()
  const updated: SupplementItem = {
    ...target,
    status: 'resolved',
    resolvedAt: target.resolvedAt ?? timestamp,
    updatedAt: timestamp,
  }
  return {
    record: { ...record, items: record.items.map(item => (item.id === supplementId ? updated : item)) },
    item: updated,
  }
}

/** Reopen a resolved supplement, preserving its bound session and history. */
export function reopenSupplement(
  record: SupplementRecord,
  supplementId: string,
  now?: string,
): { record: SupplementRecord; item: SupplementItem } {
  const target = record.items.find(item => item.id === supplementId)
  if (!target) {
    throw new ClassroomError('supplement-not-found', `课外课堂不存在：${supplementId}`, 404)
  }
  const timestamp = now ?? new Date().toISOString()
  const updated: SupplementItem = {
    ...target,
    status: target.sessionId !== null ? 'active' : 'saved',
    resolvedAt: null,
    updatedAt: timestamp,
  }
  return {
    record: { ...record, items: record.items.map(item => (item.id === supplementId ? updated : item)) },
    item: updated,
  }
}

export interface SupplementPracticeInput {
  requestId: string
  lessonId: string
  contentVersion: string
  answer: string
  questionId?: string
  question?: PracticeQuestion
  sourceExcerpt?: string | null
  now?: string
}

/** Record an independent practice attempt strictly inside one supplement classroom. */
export function recordSupplementPractice(
  record: SupplementRecord,
  supplementId: string,
  input: SupplementPracticeInput,
): { record: SupplementRecord; item: SupplementItem; attempt: PracticeAttempt; practice: PracticeRecord; deduplicated: boolean } {
  const target = record.items.find(item => item.id === supplementId)
  if (!target) {
    throw new ClassroomError('supplement-not-found', `课外课堂不存在：${supplementId}`, 404)
  }
  const question = resolvePracticeQuestion(input.questionId ?? 'cond-prob-subway-base', input.question)
  const result = recordPracticeAttempt(target.practice, {
    requestId: input.requestId,
    question,
    lessonId: input.lessonId,
    contentVersion: input.contentVersion,
    answer: input.answer,
    sourceExcerpt: input.sourceExcerpt ?? target.source.excerpt,
    now: input.now,
  })
  const updated: SupplementItem = result.deduplicated
    ? target
    : { ...target, practice: result.record, updatedAt: input.now ?? new Date().toISOString() }
  return {
    record: result.deduplicated
      ? record
      : { ...record, items: record.items.map(item => (item.id === supplementId ? updated : item)) },
    item: updated,
    attempt: result.attempt,
    practice: updated.practice,
    deduplicated: result.deduplicated,
  }
}

export function markSupplementLessonViewed(
  record: SupplementRecord,
  supplementId: string,
  lessonId: string,
): { record: SupplementRecord; item: SupplementItem } {
  const target = record.items.find(item => item.id === supplementId)
  if (!target) throw new ClassroomError('supplement-not-found', `课外课堂不存在：${supplementId}`, 404)
  const nextPractice = markLessonViewed(target.practice, lessonId)
  if (nextPractice === target.practice) return { record, item: target }
  const updated: SupplementItem = { ...target, practice: nextPractice, updatedAt: new Date().toISOString() }
  return {
    record: { ...record, items: record.items.map(item => (item.id === supplementId ? updated : item)) },
    item: updated,
  }
}

export function markSupplementLessonCompleted(
  record: SupplementRecord,
  supplementId: string,
  lessonId: string,
): { record: SupplementRecord; item: SupplementItem } {
  const target = record.items.find(item => item.id === supplementId)
  if (!target) throw new ClassroomError('supplement-not-found', `课外课堂不存在：${supplementId}`, 404)
  const nextPractice = markLessonCompleted(target.practice, lessonId)
  if (nextPractice === target.practice) return { record, item: target }
  const updated: SupplementItem = { ...target, practice: nextPractice, updatedAt: new Date().toISOString() }
  return {
    record: { ...record, items: record.items.map(item => (item.id === supplementId ? updated : item)) },
    item: updated,
  }
}

export type SourceVersionStatus = 'match' | 'changed' | 'unknown'

/** Compare a frozen source version with the currently read material version. */
export function checkSourceVersion(
  source: Pick<SupplementSource, 'version'>,
  currentVersion: string | null | undefined,
): SourceVersionStatus {
  if (!source.version || !currentVersion) return 'unknown'
  return source.version === currentVersion ? 'match' : 'changed'
}
