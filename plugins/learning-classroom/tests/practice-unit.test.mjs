import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  booksTransferQuestion,
  createEmptyPracticeRecord,
  evaluatePracticeAnswer,
  flagPracticeAttempt,
  markLessonCompleted,
  markLessonViewed,
  normalizePracticeAnswer,
  recordPracticeAttempt,
  retryPracticeFeedback,
  summarizePracticeProgress,
} from '../src/practice.ts'

test('books transfer question accepts 25% and explains the 20-novel sampling scope', () => {
  const result = evaluatePracticeAnswer(booksTransferQuestion, '25%')
  assert.equal(result.correct, true)
  assert.equal(result.normalizedAnswer, '25%')
  assert.match(result.feedback, /20/)
  assert.match(result.feedback, /80/)
  assert.match(result.feedback, /抽取范围|分母/)
  assert.equal(result.misconception, null)
})

test('books transfer question accepts bare 25 and normalizes it to 25%', () => {
  const result = evaluatePracticeAnswer(booksTransferQuestion, ' 25 ')
  assert.equal(result.correct, true)
  assert.equal(result.normalizedAnswer, '25%')
})

test('books transfer question identifies the 5/80 wrong-denominator misconception', () => {
  const result = evaluatePracticeAnswer(booksTransferQuestion, '6.25%')
  assert.equal(result.correct, false)
  assert.ok(result.misconception)
  assert.match(result.misconception, /80/)
  assert.match(result.misconception, /20/)
  assert.match(result.feedback, /误把全部 80 本书当作抽取范围/)
})

test('books transfer question identifies inverted numerator/denominator', () => {
  const result = evaluatePracticeAnswer(booksTransferQuestion, '4')
  assert.equal(result.correct, false)
  assert.ok(result.misconception)
  assert.match(result.misconception, /放反|5 ÷ 20/)
})

test('normalizePracticeAnswer keeps bare numbers distinct from percentages', () => {
  assert.equal(normalizePracticeAnswer('4'), '4')
  assert.equal(normalizePracticeAnswer('4%'), '4%')
  assert.notEqual(normalizePracticeAnswer('4'), normalizePracticeAnswer('4%'))
  assert.equal(normalizePracticeAnswer(' 25 '), '25')
  assert.equal(normalizePracticeAnswer('25 %'), '25%')
  assert.equal(normalizePracticeAnswer('25.0%'), '25%')
  assert.equal(normalizePracticeAnswer('25.0'), '25')
})

test('records first and revised attempts with question, lesson, contentVersion and attemptNumber', () => {
  let record = createEmptyPracticeRecord('space-1')
  const first = recordPracticeAttempt(record, {
    requestId: '11111111-1111-4111-8111-111111111111',
    question: booksTransferQuestion,
    lessonId: 'lesson-1',
    contentVersion: 'v1-hash',
    answer: '6.25%',
    now: '2026-12-19T12:00:00Z',
  })
  record = first.record
  assert.equal(first.deduplicated, false)
  assert.equal(first.attempt.attemptNumber, 1)
  assert.equal(first.attempt.correct, false)
  assert.equal(first.attempt.contentVersion, 'v1-hash')

  const revised = recordPracticeAttempt(record, {
    requestId: '22222222-2222-4222-8222-222222222222',
    question: booksTransferQuestion,
    lessonId: 'lesson-1',
    contentVersion: 'v1-hash',
    answer: '25%',
    now: '2026-12-19T12:01:00Z',
  })
  record = revised.record
  assert.equal(revised.deduplicated, false)
  assert.equal(revised.attempt.attemptNumber, 2)
  assert.equal(revised.attempt.correct, true)
  assert.equal(record.attempts.length, 2)
  assert.equal(record.attempts[0].answer, '6.25%')
  assert.equal(record.attempts[1].answer, '25%')
})

test('duplicate requestId is idempotent and does not append a second attempt', () => {
  const record = createEmptyPracticeRecord('space-1')
  const first = recordPracticeAttempt(record, {
    requestId: '33333333-3333-4333-8333-333333333333',
    question: booksTransferQuestion,
    lessonId: 'lesson-1',
    contentVersion: 'v1-hash',
    answer: '25%',
    now: '2026-12-19T12:00:00Z',
  })
  const duplicate = recordPracticeAttempt(first.record, {
    requestId: '33333333-3333-4333-8333-333333333333',
    question: booksTransferQuestion,
    lessonId: 'lesson-1',
    contentVersion: 'v1-hash',
    answer: '6.25%',
    now: '2026-12-19T12:00:05Z',
  })
  assert.equal(duplicate.deduplicated, true)
  assert.equal(duplicate.record.attempts.length, 1)
  assert.equal(duplicate.attempt.answer, '25%')
})

test('feedback failure saves the attempt and retrying feedback never duplicates the attempt', () => {
  const record = createEmptyPracticeRecord('space-1')
  const failed = recordPracticeAttempt(record, {
    requestId: '44444444-4444-4444-8444-444444444444',
    question: booksTransferQuestion,
    lessonId: 'lesson-1',
    contentVersion: 'v1-hash',
    answer: '25%',
    feedbackFailed: true,
    now: '2026-12-19T12:00:00Z',
  })
  assert.equal(failed.attempt.status, 'feedback-failed')
  assert.equal(failed.attempt.feedback, null)
  assert.equal(failed.attempt.answer, '25%')

  const retried = retryPracticeFeedback(
    failed.record,
    '44444444-4444-4444-8444-444444444444',
    booksTransferQuestion,
  )
  assert.equal(retried.record.attempts.length, 1)
  assert.equal(retried.attempt.status, 'submitted')
  assert.equal(retried.attempt.answer, '25%')
  assert.equal(retried.attempt.correct, true)
  assert.ok(retried.attempt.feedback)
  assert.match(retried.attempt.feedback, /20/)
})

test('can flag wrong attempt for review and record doubt note on correct attempt', () => {
  let record = createEmptyPracticeRecord('space-1')
  const wrong = recordPracticeAttempt(record, {
    requestId: '55555555-5555-4555-8555-555555555555',
    question: booksTransferQuestion,
    lessonId: 'lesson-1',
    contentVersion: 'v1',
    answer: '6.25%',
    now: '2026-12-19T12:00:00Z',
  })
  record = flagPracticeAttempt(wrong.record, wrong.attempt.requestId, {
    flaggedForReview: true,
  }).record
  assert.equal(record.attempts[0].flaggedForReview, true)

  const right = recordPracticeAttempt(record, {
    requestId: '66666666-6666-4666-8666-666666666666',
    question: booksTransferQuestion,
    lessonId: 'lesson-1',
    contentVersion: 'v1',
    answer: '25%',
    now: '2026-12-19T12:01:00Z',
  })
  record = flagPracticeAttempt(right.record, right.attempt.requestId, {
    stillHasDoubt: true,
    doubtNote: '为什么不能直接用 80 本书做分母？',
  }).record
  assert.equal(record.attempts[1].stillHasDoubt, true)
  assert.equal(record.attempts[1].doubtNote, '为什么不能直接用 80 本书做分母？')
})

test('progress distinguishes viewed, answered, and completed; single correct never implies long-term mastery', () => {
  let record = createEmptyPracticeRecord('space-1')
  const initial = summarizePracticeProgress(record, 'lesson-1', booksTransferQuestion.id)
  assert.equal(initial.viewed, false)
  assert.equal(initial.answered, false)
  assert.equal(initial.completed, false)

  record = markLessonViewed(record, 'lesson-1')
  const viewedOnly = summarizePracticeProgress(record, 'lesson-1', booksTransferQuestion.id)
  assert.equal(viewedOnly.viewed, true)
  assert.equal(viewedOnly.answered, false)
  assert.equal(viewedOnly.completed, false)

  record = recordPracticeAttempt(record, {
    requestId: '77777777-7777-4777-8777-777777777777',
    question: booksTransferQuestion,
    lessonId: 'lesson-1',
    contentVersion: 'v1',
    answer: '25%',
    now: '2026-12-19T12:00:00Z',
  }).record
  const answeredCorrect = summarizePracticeProgress(record, 'lesson-1', booksTransferQuestion.id)
  assert.equal(answeredCorrect.viewed, true)
  assert.equal(answeredCorrect.answered, true)
  assert.equal(answeredCorrect.correctOnce, true)
  assert.equal(answeredCorrect.completed, false)
  assert.doesNotMatch(answeredCorrect.statusLabel, /长期掌握|已掌握/)
  assert.match(answeredCorrect.statusLabel, /本次答对/)

  record = markLessonCompleted(record, 'lesson-1')
  const completed = summarizePracticeProgress(record, 'lesson-1', booksTransferQuestion.id)
  assert.equal(completed.completed, true)
  assert.doesNotMatch(completed.statusLabel, /长期掌握/)
})
