import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { booksTransferQuestion } from '../src/practice.ts'
import { classroomFixture } from './support/fixture.mjs'

async function prepare(fixture, title = '概率论') {
  const chosen = await fixture.post({ action: 'vault-choose', path: fixture.vault })
  assert.equal(chosen.status, 200)
  const created = await fixture.post({ action: 'space-create', title, goal: '判断条件概率的分母。' })
  assert.equal(created.status, 200)
  return created.body.spaces.find(space => space.title === title)
}

test('练习记录落盘到 练习记录.json，重开不丢失且重复提交不重复记录', async () => {
  const fixture = await classroomFixture()
  try {
    const space = await prepare(fixture)
    const empty = await fixture.post({ action: 'practice-read', spaceId: space.id })
    assert.equal(empty.status, 200)
    assert.deepEqual(empty.body.attempts, [])
    assert.deepEqual(empty.body.viewedLessons, [])
    assert.deepEqual(empty.body.completedLessons, [])

    const requestId = '11111111-1111-4111-8111-111111111111'
    const first = await fixture.post({
      action: 'practice-submit',
      spaceId: space.id,
      requestId,
      lessonId: '讲义/01-条件概率.md',
      questionId: booksTransferQuestion.id,
      contentVersion: 'hash-v1',
      answer: '6.25%',
    })
    assert.equal(first.status, 200)
    assert.equal(first.body.deduplicated, false)
    assert.equal(first.body.attempt.correct, false)
    assert.equal(first.body.attempt.attemptNumber, 1)
    assert.match(first.body.attempt.misconception, /80/)

    // Re-submitting the same requestId is idempotent.
    const dup = await fixture.post({
      action: 'practice-submit',
      spaceId: space.id,
      requestId,
      lessonId: '讲义/01-条件概率.md',
      questionId: booksTransferQuestion.id,
      contentVersion: 'hash-v1',
      answer: '25%',
    })
    assert.equal(dup.status, 200)
    assert.equal(dup.body.deduplicated, true)
    assert.equal(dup.body.record.attempts.length, 1)
    assert.equal(dup.body.attempt.answer, '6.25%')

    // Revised attempt records as attempt #2.
    const revised = await fixture.post({
      action: 'practice-submit',
      spaceId: space.id,
      requestId: '22222222-2222-4222-8222-222222222222',
      lessonId: '讲义/01-条件概率.md',
      questionId: booksTransferQuestion.id,
      contentVersion: 'hash-v1',
      answer: '25%',
    })
    assert.equal(revised.status, 200)
    assert.equal(revised.body.attempt.attemptNumber, 2)
    assert.equal(revised.body.attempt.correct, true)
    assert.match(revised.body.attempt.feedback, /20/)

    // Persisted on disk as readable JSON.
    const raw = await readFile(join(fixture.vault, space.directory, '练习记录.json'), 'utf8')
    const disk = JSON.parse(raw)
    assert.equal(disk.attempts.length, 2)
    assert.equal(disk.attempts[0].answer, '6.25%')
    assert.equal(disk.attempts[1].answer, '25%')

    // Survives host restart.
    await fixture.restart()
    const after = await fixture.post({ action: 'practice-read', spaceId: space.id })
    assert.equal(after.status, 200)
    assert.equal(after.body.attempts.length, 2)
  } finally {
    await fixture.close()
  }
})

test('反馈失败仅重试反馈，不重复作答；可标记待复习与仍有疑问', async () => {
  const fixture = await classroomFixture()
  try {
    const space = await prepare(fixture)
    const requestId = '33333333-3333-4333-8333-333333333333'
    const failed = await fixture.post({
      action: 'practice-submit',
      spaceId: space.id,
      requestId,
      lessonId: '讲义/01-条件概率.md',
      questionId: booksTransferQuestion.id,
      contentVersion: 'hash-v1',
      answer: '25%',
      simulateFeedbackFailure: true,
    })
    assert.equal(failed.status, 200)
    assert.equal(failed.body.attempt.status, 'feedback-failed')
    assert.equal(failed.body.attempt.feedback, null)

    const retried = await fixture.post({
      action: 'practice-feedback-retry',
      spaceId: space.id,
      requestId,
    })
    assert.equal(retried.status, 200)
    assert.equal(retried.body.record.attempts.length, 1)
    assert.equal(retried.body.attempt.status, 'submitted')
    assert.equal(retried.body.attempt.answer, '25%')
    assert.match(retried.body.attempt.feedback, /20/)

    const flagged = await fixture.post({
      action: 'practice-flag',
      spaceId: space.id,
      requestId,
      flaggedForReview: true,
      stillHasDoubt: true,
      doubtNote: '换到 3 层条件怎么确定分母？',
    })
    assert.equal(flagged.status, 200)
    assert.equal(flagged.body.attempt.flaggedForReview, true)
    assert.equal(flagged.body.attempt.stillHasDoubt, true)
    assert.equal(flagged.body.attempt.doubtNote, '换到 3 层条件怎么确定分母？')
  } finally {
    await fixture.close()
  }
})

test('区分浏览与完成状态，并独立记录', async () => {
  const fixture = await classroomFixture()
  try {
    const space = await prepare(fixture)
    const viewed = await fixture.post({
      action: 'practice-view',
      spaceId: space.id,
      lessonId: '讲义/01-条件概率.md',
    })
    assert.equal(viewed.status, 200)
    assert.deepEqual(viewed.body.viewedLessons, ['讲义/01-条件概率.md'])
    assert.deepEqual(viewed.body.completedLessons, [])
    assert.deepEqual(viewed.body.attempts, [])

    const completed = await fixture.post({
      action: 'practice-complete',
      spaceId: space.id,
      lessonId: '讲义/01-条件概率.md',
    })
    assert.equal(completed.status, 200)
    assert.deepEqual(completed.body.viewedLessons, ['讲义/01-条件概率.md'])
    assert.deepEqual(completed.body.completedLessons, ['讲义/01-条件概率.md'])
    assert.deepEqual(completed.body.attempts, [])
  } finally {
    await fixture.close()
  }
})
