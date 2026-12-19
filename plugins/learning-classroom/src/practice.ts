import { z } from 'zod'
import { ClassroomError } from './errors.ts'

export const practiceFileName = '练习记录.json'
export const maxPracticeBytes = 1024 * 1024

export const practiceQuestionSchema = z.strictObject({
  id: z.string().trim().min(1).max(120),
  lessonId: z.string().trim().min(1).max(400),
  prompt: z.string().trim().min(1).max(2000),
  scopeHint: z.string().trim().min(1).max(1000),
  correctAnswer: z.string().trim().min(1).max(200),
  explanation: z.string().trim().min(1).max(2000),
  misconceptions: z.record(z.string().trim().min(1), z.string().trim().min(1).max(1000)).optional(),
  defaultMisconception: z.string().trim().min(1).max(1000).optional(),
  transferOf: z.string().trim().min(1).max(120).optional(),
  sourceExcerpt: z.string().trim().max(2000).optional(),
})

export type PracticeQuestion = z.infer<typeof practiceQuestionSchema>

export const practiceAttemptSchema = z.strictObject({
  requestId: z.uuid(),
  questionId: z.string().trim().min(1).max(120),
  lessonId: z.string().trim().min(1).max(400),
  contentVersion: z.string().trim().min(1).max(200),
  attemptNumber: z.int().positive(),
  answer: z.string().trim().min(1).max(200),
  correct: z.boolean(),
  status: z.enum(['submitted', 'feedback-failed']),
  feedback: z.string().nullable(),
  misconception: z.string().nullable(),
  flaggedForReview: z.boolean(),
  stillHasDoubt: z.boolean(),
  doubtNote: z.string().max(1000).nullable(),
  sourceExcerpt: z.string().max(2000).nullable(),
  createdAt: z.string().min(1).max(64),
})

export type PracticeAttempt = z.infer<typeof practiceAttemptSchema>

export const practiceRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  spaceId: z.string().trim().min(1).max(64),
  attempts: z.array(practiceAttemptSchema).max(5000),
  viewedLessons: z.array(z.string().trim().min(1).max(400)).max(1000),
  completedLessons: z.array(z.string().trim().min(1).max(400)).max(1000),
})

export type PracticeRecord = z.infer<typeof practiceRecordSchema>

export interface PracticeEvaluation {
  normalizedAnswer: string
  correct: boolean
  feedback: string
  misconception: string | null
}

export interface PracticeProgressSummary {
  viewed: boolean
  answered: boolean
  correctOnce: boolean
  completed: boolean
  attemptCount: number
  flaggedForReview: boolean
  stillHasDoubt: boolean
  statusLabel: string
}

/**
 * Built-in primary example question (100 people / 40 take subway / 30 overlap).
 */
export const subwayConditionQuestion: PracticeQuestion = {
  id: 'cond-prob-subway-base',
  lessonId: 'default',
  prompt: '100 人中有 40 人坐地铁，其中 30 人同时符合目标条件。如果只看坐地铁的乘客，符合条件的概率是多少？',
  scopeHint: '抽取范围限定在 40 名坐地铁乘客中，而不是全部 100 人。',
  correctAnswer: '75%',
  explanation: '因为题目限定「只看坐地铁的乘客」，所以抽取范围（分母）是 40 人，而不是全部 100 人。交集有 30 人，因此概率为 30 ÷ 40 = 75%。',
  misconceptions: {
    '30%': '误把全部 100 人当作抽取范围（30 ÷ 100 = 30%）。这里只看 40 名坐地铁的乘客，分母应为 40。',
    '40%': '误把坐地铁的人数占比（40 ÷ 100 = 40%）当作条件概率。需要用交集 30 除以坐地铁人数 40。',
  },
  defaultMisconception: '抽取范围应限定在 40 名坐地铁乘客内（分母为 40，分子为 30），请再检查一下分子与分母。',
  sourceExcerpt: '100 人中有 40 人坐地铁，交集 30；只看地铁乘客为 75%。',
}

/**
 * Built-in transfer verification question required by ticket 07:
 * 80 books, 20 novels, 5 award-winning novels -> 5 / 20 = 25%.
 */
export const booksTransferQuestion: PracticeQuestion = {
  id: 'cond-prob-books-transfer',
  lessonId: 'default',
  transferOf: subwayConditionQuestion.id,
  prompt: '一个书架上有 80 本书，其中 20 本是小说，这 20 本小说里有 5 本获奖。如果只从小说中随机抽一本，获奖的概率是多少？',
  scopeHint: '抽取范围是 20 本小说，而不是全部 80 本书。',
  correctAnswer: '25%',
  explanation: '因为题目限定「只从小说中随机抽一本」，所以抽取范围（分母）是 20 本小说，而不是全部 80 本书。获奖小说有 5 本，因此概率为 5 ÷ 20 = 25%。',
  misconceptions: {
    '6.25%': '误把全部 80 本书当作抽取范围（5 ÷ 80 = 6.25%）。题目限定只从 20 本小说中抽取，分母应为 20。',
    '5/80': '误把全部 80 本书当作抽取范围（5 ÷ 80 = 6.25%）。题目限定只从 20 本小说中抽取，分母应为 20。',
    '4': '分子和分母放反了（20 ÷ 5 = 4）。应是用获奖小说数除以小说总数：5 ÷ 20 = 25%。',
    '20%': '误把小说总数 20 直接当作百分比。概率应是获奖小说 5 除以小说总数 20，等于 25%。',
    '5%': '误把获奖本数 5 直接当作百分比。需要计算 5 ÷ 20 = 25%。',
  },
  defaultMisconception: '抽取范围应限定在 20 本小说内（分母为 20，分子为 5），请再检查一下抽取范围与比值。',
  sourceExcerpt: '换题验证：80 本书中有 20 本小说、5 本获奖，只从小说抽取的概率为 25%。',
}

export const builtinPracticeQuestions: Record<string, PracticeQuestion> = {
  [subwayConditionQuestion.id]: subwayConditionQuestion,
  [booksTransferQuestion.id]: booksTransferQuestion,
}

export function createEmptyPracticeRecord(spaceId: string): PracticeRecord {
  return {
    schemaVersion: 1,
    spaceId,
    attempts: [],
    viewedLessons: [],
    completedLessons: [],
  }
}

export function parsePracticeRecord(raw: unknown, spaceId: string): PracticeRecord {
  const result = practiceRecordSchema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new ClassroomError('practice-invalid', `练习记录格式无效：${issue.path.join('.')} ${issue.message}`)
  }
  if (result.data.spaceId !== spaceId) {
    throw new ClassroomError('practice-space', '练习记录不属于当前学习空间。')
  }
  return result.data
}

/**
 * Normalize whitespace and canonical numeric formatting while keeping bare
 * numbers ("4", "25") distinct from percentages ("4%", "25%").
 */
export function normalizePracticeAnswer(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, '')
  if (trimmed === '') return ''
  // Fraction like "5/20" or "5/80" is preserved if exact match exists in misconceptions
  const numericMatch = /^(-?\d+(?:\.\d+)?)(%)?$/.exec(trimmed)
  if (numericMatch !== null) {
    const value = Number(numericMatch[1])
    if (Number.isFinite(value)) {
      const canonical = Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)))
      return numericMatch[2] === '%' ? `${canonical}%` : canonical
    }
  }
  return trimmed
}

export function evaluatePracticeAnswer(question: PracticeQuestion, rawAnswer: string): PracticeEvaluation {
  const trimmed = rawAnswer.trim()
  const normalized = normalizePracticeAnswer(trimmed)
  const expected = normalizePracticeAnswer(question.correctAnswer)

  if (normalized === '' || trimmed === '') {
    const misconception = '还没有输入答案，请先写下你的判断再提交。'
    return { normalizedAnswer: '', correct: false, feedback: misconception, misconception }
  }

  const matchesBarePercent = expected.endsWith('%')
    && /^(-?\d+(?:\.\d+)?)$/.test(normalized)
    && `${normalized}%` === expected

  if (normalized === expected || matchesBarePercent || trimmed === question.correctAnswer.trim()) {
    return {
      normalizedAnswer: expected,
      correct: true,
      feedback: `${question.explanation}（${question.scopeHint}）`,
      misconception: null,
    }
  }

  const specific = question.misconceptions?.[normalized]
    ?? question.misconceptions?.[trimmed]
    ?? question.defaultMisconception
    ?? `回答「${normalized}」与正确答案不符。${question.scopeHint}`

  return {
    normalizedAnswer: normalized,
    correct: false,
    feedback: specific,
    misconception: specific,
  }
}

export function resolvePracticeQuestion(questionId: string, provided?: PracticeQuestion): PracticeQuestion {
  if (provided !== undefined) {
    return practiceQuestionSchema.parse(provided)
  }
  const builtin = builtinPracticeQuestions[questionId]
  if (builtin !== undefined) return builtin
  throw new ClassroomError('practice-question-unknown', `未找到练习题「${questionId}」。`)
}

export function recordPracticeAttempt(
  record: PracticeRecord,
  input: {
    requestId: string
    question: PracticeQuestion
    lessonId: string
    contentVersion: string
    answer: string
    sourceExcerpt?: string | null
    feedbackFailed?: boolean
    now?: string
  },
): { record: PracticeRecord; attempt: PracticeAttempt; deduplicated: boolean } {
  const existing = record.attempts.find(item => item.requestId === input.requestId)
  if (existing !== undefined) {
    return { record, attempt: existing, deduplicated: true }
  }

  const trimmed = input.answer.trim()
  if (trimmed === '') {
    throw new ClassroomError('practice-answer-empty', '请先填写答案再提交。')
  }

  const normalizedAnswer = normalizePracticeAnswer(trimmed)
  const evaluation = evaluatePracticeAnswer(input.question, trimmed)
  const attemptNumber = record.attempts.filter(
    item => item.questionId === input.question.id && item.lessonId === input.lessonId,
  ).length + 1

  const attempt: PracticeAttempt = {
    requestId: input.requestId,
    questionId: input.question.id,
    lessonId: input.lessonId,
    contentVersion: input.contentVersion,
    attemptNumber,
    answer: normalizedAnswer || trimmed,
    correct: evaluation.correct,
    status: input.feedbackFailed ? 'feedback-failed' : 'submitted',
    feedback: input.feedbackFailed ? null : evaluation.feedback,
    misconception: input.feedbackFailed ? null : evaluation.misconception,
    flaggedForReview: false,
    stillHasDoubt: false,
    doubtNote: null,
    sourceExcerpt: input.sourceExcerpt ?? input.question.sourceExcerpt ?? null,
    createdAt: input.now ?? new Date().toISOString(),
  }

  return {
    record: {
      ...record,
      attempts: [...record.attempts, attempt],
    },
    attempt,
    deduplicated: false,
  }
}

export function retryPracticeFeedback(
  record: PracticeRecord,
  requestId: string,
  question: PracticeQuestion,
): { record: PracticeRecord; attempt: PracticeAttempt } {
  const index = record.attempts.findIndex(item => item.requestId === requestId)
  if (index === -1) {
    throw new ClassroomError('practice-attempt-missing', '未找到要重试反馈的作答记录。', 404)
  }

  const current = record.attempts[index]
  const evaluation = evaluatePracticeAnswer(question, current.answer)
  const updated: PracticeAttempt = {
    ...current,
    correct: evaluation.correct,
    status: 'submitted',
    feedback: evaluation.feedback,
    misconception: evaluation.misconception,
  }

  const attempts = [...record.attempts]
  attempts[index] = updated
  return { record: { ...record, attempts }, attempt: updated }
}

export function flagPracticeAttempt(
  record: PracticeRecord,
  requestId: string,
  patch: { flaggedForReview?: boolean; stillHasDoubt?: boolean; doubtNote?: string | null },
): { record: PracticeRecord; attempt: PracticeAttempt } {
  const index = record.attempts.findIndex(item => item.requestId === requestId)
  if (index === -1) {
    throw new ClassroomError('practice-attempt-missing', '未找到对应的作答记录。', 404)
  }

  const current = record.attempts[index]
  const updated: PracticeAttempt = {
    ...current,
    flaggedForReview: patch.flaggedForReview ?? current.flaggedForReview,
    stillHasDoubt: patch.stillHasDoubt ?? current.stillHasDoubt,
    doubtNote: patch.doubtNote === undefined ? current.doubtNote : patch.doubtNote,
  }

  const attempts = [...record.attempts]
  attempts[index] = updated
  return { record: { ...record, attempts }, attempt: updated }
}

export function markLessonViewed(record: PracticeRecord, lessonId: string): PracticeRecord {
  if (record.viewedLessons.includes(lessonId)) return record
  return { ...record, viewedLessons: [...record.viewedLessons, lessonId] }
}

export function markLessonCompleted(record: PracticeRecord, lessonId: string): PracticeRecord {
  if (record.completedLessons.includes(lessonId)) return record
  return { ...record, completedLessons: [...record.completedLessons, lessonId] }
}

export function summarizePracticeProgress(
  record: PracticeRecord,
  lessonId: string,
  questionId?: string,
): PracticeProgressSummary {
  const relevant = record.attempts.filter(
    item => item.lessonId === lessonId && (questionId === undefined || item.questionId === questionId),
  )
  const viewed = record.viewedLessons.includes(lessonId)
  const answered = relevant.length > 0
  const correctOnce = relevant.some(item => item.status === 'submitted' && item.correct)
  const completed = record.completedLessons.includes(lessonId)
  const flaggedForReview = relevant.some(item => item.flaggedForReview)
  const stillHasDoubt = relevant.some(item => item.stillHasDoubt)

  let statusLabel = '未开始'
  if (correctOnce) {
    statusLabel = completed
      ? '已完成 · 本次答对（待跨情境复验）'
      : '已作答 · 本次答对（待跨情境复验）'
  } else if (answered) {
    statusLabel = completed
      ? '已完成 · 待修正'
      : '已作答（待修正）'
  } else if (completed) {
    statusLabel = '已完成（未作答）'
  } else if (viewed) {
    statusLabel = '已浏览（未作答）'
  }

  return {
    viewed,
    answered,
    correctOnce,
    completed,
    attemptCount: relevant.length,
    flaggedForReview,
    stillHasDoubt,
    statusLabel,
  }
}

export function attemptStageLabel(attemptNumber: number): string {
  return attemptNumber <= 1 ? '首次' : `修正 #${attemptNumber}`
}
