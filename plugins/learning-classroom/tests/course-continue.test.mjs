import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  buildCompletionSummary,
  nextIncompleteLesson,
  validatePlan,
} from '../src/course-plan.ts'
import { createEmptyPracticeRecord, recordPracticeAttempt, flagPracticeAttempt, subwayConditionQuestion } from '../src/practice.ts'
import { classroomFixture } from './support/fixture.mjs'
import { createTeacherTools } from '../src/teacher-tools.ts'

const makeLesson = (id, overrides = {}) => ({
  id,
  question: `问题 ${id}`,
  outcome: `成果 ${id}`,
  minutes: 15,
  prerequisites: [],
  concepts: [`概念 ${id}`],
  sources: [],
  lecturePath: null,
  ...overrides,
})

const makeDraft = (overrides = {}) => validatePlan({
  spaceId: 'space-1',
  requestId: '11111111-1111-4111-8111-111111111111',
  goal: '理解条件概率',
  version: 1,
  status: 'draft',
  confirmed: true,
  finalTask: '完成三道分母判断',
  rationale: '按先修顺序排列',
  lessons: [
    makeLesson('l1', { lecturePath: '讲义/01.md' }),
    makeLesson('l2', { lecturePath: '讲义/02.md' }),
    makeLesson('l3'),
  ],
  ...overrides,
}, 'space-1')

test('nextIncompleteLesson advances past completed and skipped lessons and returns null on last lesson', () => {
  const plan = makeDraft({
    completedLessonIds: ['l1'],
    skippedLessonIds: ['l2'],
  })
  assert.equal(nextIncompleteLesson(plan, 'l1')?.id, 'l3')
  assert.equal(nextIncompleteLesson(plan, 'l3'), null)

  const plan2 = makeDraft({
    completedLessonIds: ['l1', 'l3'],
    skippedLessonIds: [],
  })
  assert.equal(nextIncompleteLesson(plan2, 'l3')?.id, 'l2')
})

test('buildCompletionSummary lists attempts, review items, skipped lessons, and clean state', () => {
  const plan = makeDraft({
    completedLessonIds: ['l1', 'l2', 'l3'],
    skippedLessonIds: [],
  })
  const empty = createEmptyPracticeRecord('space-1')
  const cleanSummary = buildCompletionSummary(plan, empty)
  assert.equal(cleanSummary.finalTask, '完成三道分母判断')
  assert.equal(cleanSummary.attempts.length, 0)
  assert.equal(cleanSummary.reviewItems.length, 0)
  assert.equal(cleanSummary.skippedLessons.length, 0)
  assert.equal(cleanSummary.allClean, true)

  const wrong = recordPracticeAttempt(empty, {
    requestId: '22222222-2222-4222-8222-222222222222',
    question: subwayConditionQuestion,
    lessonId: 'l1',
    contentVersion: 'v1',
    answer: '30%',
  }).record
  const flagged = flagPracticeAttempt(wrong, '22222222-2222-4222-8222-222222222222', { flaggedForReview: true }).record

  const planWithSkip = makeDraft({
    completedLessonIds: ['l1', 'l3'],
    skippedLessonIds: ['l2'],
  })
  const dirtySummary = buildCompletionSummary(planWithSkip, flagged)
  assert.equal(dirtySummary.attempts.length, 1)
  assert.equal(dirtySummary.reviewItems.length, 1)
  assert.equal(dirtySummary.skippedLessons.map(item => item.id).join(','), 'l2')
  assert.equal(dirtySummary.allClean, false)
})

async function setupThreeLessons(t) {
  const f = await classroomFixture()
  t.after(() => f.close())
  const space = (await f.post({ action: 'space-create', vaultPath: f.vault, title: '概率', goal: '理解条件概率' })).body.spaces[0]
  await f.post({ action: 'session-open', spaceId: space.id, sessionId: 'teacher' })
  const pending = (await f.post({ action: 'plan-start', spaceId: space.id, previous: null })).body
  const tool = createTeacherTools(f.app).find(item => item.definition.name === 'classroom_plan_write').definition
  await tool.execute({
    requestId: pending.requestId,
    finalTask: '完成三道分母判断',
    rationale: '三节递增',
    lessons: [
      { id: 'l1', question: '第一课问题', outcome: '成果一', minutes: 10, prerequisites: [], concepts: ['样本空间'], sources: [] },
      { id: 'l2', question: '第二课问题', outcome: '成果二', minutes: 15, prerequisites: ['l1'], concepts: ['条件分母'], sources: [] },
      { id: 'l3', question: '第三课问题', outcome: '成果三', minutes: 15, prerequisites: ['l2'], concepts: ['换题验证'], sources: [] },
    ],
  }, { agent: { id: 'teacher' }, signal: new AbortController().signal })
  await mkdir(join(space.cwd, '讲义'), { recursive: true })
  await writeFile(join(space.cwd, '讲义/01.md'), '# 第一课')
  await writeFile(join(space.cwd, '讲义/02.md'), '# 第二课')
  const plan = (await f.post({ action: 'plan-read', spaceId: space.id })).body
  plan.confirmed = true
  plan.activeLessonId = 'l1'
  plan.lessons[0].lecturePath = '讲义/01.md'
  plan.lessons[1].lecturePath = '讲义/02.md'
  await writeFile(join(space.cwd, '课程计划.json'), JSON.stringify(plan))
  return { f, space, plan }
}

test('lesson-complete advances across three lessons idempotently and finishes without extra lesson', async t => {
  const { f, space, plan } = await setupThreeLessons(t)

  const c1 = await f.post({
    action: 'lesson-complete',
    spaceId: space.id,
    lessonId: 'l1',
    requestId: plan.requestId,
    version: plan.version,
    previous: null,
  })
  assert.equal(c1.status, 200, JSON.stringify(c1.body))
  assert.equal(c1.body.nextLessonId, 'l2')
  assert.equal(c1.body.finished, false)
  assert.equal(c1.body.alreadyCompleted, false)
  assert.deepEqual(c1.body.plan.completedLessonIds, ['l1'])
  assert.equal(c1.body.plan.activeLessonId, 'l2')
  assert.equal(c1.body.plan.lessonRequestId, undefined)

  // Completing l1 again does not duplicate completedLessonIds
  const c1Again = await f.post({
    action: 'lesson-complete',
    spaceId: space.id,
    lessonId: 'l1',
    requestId: plan.requestId,
    version: plan.version,
    previous: null,
  })
  assert.equal(c1Again.status, 200)
  assert.equal(c1Again.body.alreadyCompleted, true)
  assert.deepEqual(c1Again.body.plan.completedLessonIds, ['l1'])

  // Completing l2 advances to l3 (which has no lecturePath, so lessonRequestId is generated)
  const c2 = await f.post({
    action: 'lesson-complete',
    spaceId: space.id,
    lessonId: 'l2',
    requestId: plan.requestId,
    version: plan.version,
    previous: null,
  })
  assert.equal(c2.status, 200)
  assert.equal(c2.body.nextLessonId, 'l3')
  assert.equal(c2.body.finished, false)
  assert.ok(c2.body.plan.lessonRequestId)

  // Completing l3 finishes the course without creating an extra lesson or lessonRequestId
  const c3 = await f.post({
    action: 'lesson-complete',
    spaceId: space.id,
    lessonId: 'l3',
    requestId: plan.requestId,
    version: plan.version,
    previous: c2.body.plan.lessonRequestId,
  })
  assert.equal(c3.status, 200)
  assert.equal(c3.body.nextLessonId, null)
  assert.equal(c3.body.finished, true)
  assert.equal(c3.body.plan.finished, true)
  assert.equal(c3.body.plan.lessonRequestId, undefined)
  assert.deepEqual(c3.body.plan.completedLessonIds, ['l1', 'l2', 'l3'])
  assert.equal(c3.body.plan.lessons.length, 3)

  // Practice record also reflects completed lessons
  const practice = (await f.post({ action: 'practice-read', spaceId: space.id })).body
  assert.ok(practice.completedLessons.includes('l1'))
  assert.ok(practice.completedLessons.includes('l2'))
  assert.ok(practice.completedLessons.includes('l3'))
})

test('lesson-skip keeps lesson incomplete and allows catching up later', async t => {
  const { f, space, plan } = await setupThreeLessons(t)

  const skipped = await f.post({
    action: 'lesson-skip',
    spaceId: space.id,
    lessonId: 'l1',
    requestId: plan.requestId,
    version: plan.version,
    previous: null,
  })
  assert.equal(skipped.status, 200)
  assert.equal(skipped.body.nextLessonId, 'l2')
  assert.deepEqual(skipped.body.plan.skippedLessonIds, ['l1'])
  assert.deepEqual(skipped.body.plan.completedLessonIds ?? [], [])

  // Catch up l1 and complete it -> removed from skippedLessonIds, added to completedLessonIds
  const caughtUp = await f.post({
    action: 'lesson-complete',
    spaceId: space.id,
    lessonId: 'l1',
    requestId: plan.requestId,
    version: plan.version,
    previous: null,
  })
  assert.equal(caughtUp.status, 200)
  assert.deepEqual(caughtUp.body.plan.skippedLessonIds, [])
  assert.deepEqual(caughtUp.body.plan.completedLessonIds, ['l1'])
})

test('lesson-pause persists stage, feedback, and todos across restart; resume clears pause', async t => {
  const { f, space, plan } = await setupThreeLessons(t)

  const paused = await f.post({
    action: 'lesson-pause',
    spaceId: space.id,
    lessonId: 'l1',
    requestId: plan.requestId,
    version: plan.version,
    stage: '随堂练习后',
    feedback: '分母应为 40 名坐地铁乘客',
    todos: ['复习第 1 题', '补看第 2 课'],
  })
  assert.equal(paused.status, 200)
  assert.equal(paused.body.paused.stage, '随堂练习后')
  assert.equal(paused.body.paused.feedback, '分母应为 40 名坐地铁乘客')
  assert.deepEqual(paused.body.paused.todos, ['复习第 1 题', '补看第 2 课'])

  await f.restart()
  const readAfter = (await f.post({ action: 'plan-read', spaceId: space.id })).body
  assert.equal(readAfter.paused.stage, '随堂练习后')
  assert.equal(readAfter.paused.feedback, '分母应为 40 名坐地铁乘客')
  assert.deepEqual(readAfter.paused.todos, ['复习第 1 题', '补看第 2 课'])

  const resumed = await f.post({
    action: 'lesson-resume',
    spaceId: space.id,
    requestId: plan.requestId,
    version: plan.version,
  })
  assert.equal(resumed.status, 200)
  assert.equal(resumed.body.paused, undefined)
})

test('previewing a lecture does not change main course lecturePath or activeLessonId', async t => {
  const { f, space } = await setupThreeLessons(t)
  await f.post({ action: 'lecture-read', spaceId: space.id, path: '讲义/01.md' })
  const beforeView = await f.get()
  assert.equal(beforeView.body.spaces[0].lecturePath, '讲义/01.md')

  const previewed = await f.post({ action: 'lecture-read', spaceId: space.id, path: '讲义/02.md', preview: true })
  assert.equal(previewed.status, 200)
  const afterView = await f.get()
  assert.equal(afterView.body.spaces[0].lecturePath, '讲义/01.md')
  const plan = (await f.post({ action: 'plan-read', spaceId: space.id })).body
  assert.equal(plan.activeLessonId, 'l1')
})
