import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { classroomFixture } from './support/fixture.mjs'
import { createTeacherTools } from '../src/teacher-tools.ts'
import { subwayConditionQuestion } from '../src/practice.ts'

async function setupCourse(t) {
  const linkFile = async (existingPath, newPath) => {
    const content = await readFile(existingPath)
    await writeFile(newPath, content, { flag: 'wx' })
  }
  const f = await classroomFixture({ linkFile })
  t.after(() => f.close())
  const space = (await f.post({ action: 'space-create', vaultPath: f.vault, title: '概率', goal: '理解条件概率' })).body.spaces[0]
  await f.post({ action: 'session-open', spaceId: space.id, sessionId: 'teacher' })
  const pending = (await f.post({ action: 'plan-start', spaceId: space.id, previous: null })).body
  const tools = createTeacherTools(f.app)
  const planTool = tools.find(item => item.definition.name === 'classroom_plan_write').definition
  const lectureTool = tools.find(item => item.definition.name === 'classroom_lecture_write').definition
  await planTool.execute({
    requestId: pending.requestId,
    finalTask: '完成三道分母判断',
    rationale: '按先修顺序',
    lessons: [
      { id: 'l1', question: '第一课', outcome: '成果一', minutes: 10, prerequisites: [], concepts: ['样本'], sources: [] },
      { id: 'l2', question: '第二课', outcome: '成果二', minutes: 15, prerequisites: ['l1'], concepts: ['分母'], sources: [] },
      { id: 'l3', question: '第三课', outcome: '成果三', minutes: 15, prerequisites: ['l2'], concepts: ['迁移'], sources: [] },
    ],
  }, { agent: { id: 'teacher' }, signal: new AbortController().signal })
  const plan = (await f.post({ action: 'plan-read', spaceId: space.id })).body
  return { f, space, plan, planTool, lectureTool }
}

test('lesson-stop fences late classroom_lecture_write without discarding drafts or history', async t => {
  const { f, space, plan, lectureTool } = await setupCourse(t)

  const started = (await f.post({
    action: 'lesson-start',
    spaceId: space.id,
    lessonId: 'l1',
    requestId: plan.requestId,
    version: plan.version,
    previous: null,
  })).body
  assert.ok(started.lessonRequestId)

  // User explicitly stops generation for l1
  const stopped = await f.post({
    action: 'lesson-stop',
    spaceId: space.id,
    lessonId: 'l1',
    requestId: started.requestId,
    version: started.version,
    lessonRequestId: started.lessonRequestId,
  })
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body))
  assert.equal(stopped.body.lessonRequestId, undefined)
  assert.equal(stopped.body.activeLessonId, 'l1')
  assert.equal(stopped.body.lessons.length, 3)

  // A late teacher write carrying the stopped lessonRequestId must be refused
  await assert.rejects(
    () => lectureTool.execute({
      lessonRequestId: started.lessonRequestId,
      fileName: '01-迟到讲义.md',
      title: '迟到讲义',
      body: '不应写入',
      sources: ['未提供来源'],
    }, { agent: { id: 'teacher' }, signal: new AbortController().signal }),
    /过期|lesson-stale/,
  )

  const files = await readdir(join(space.cwd, '讲义')).catch(() => [])
  assert.deepEqual(files, [])
})

test('concurrent lecture publish, practice submit, and two-view lesson-complete produce exactly one publish, one attempt, and one advance', async t => {
  const { f, space, plan, lectureTool } = await setupCourse(t)

  // Start l1 so it has a lessonRequestId
  const started = (await f.post({
    action: 'lesson-start',
    spaceId: space.id,
    lessonId: 'l1',
    requestId: plan.requestId,
    version: plan.version,
    previous: null,
  })).body

  // Two concurrent classroom_lecture_write calls with the same lessonRequestId
  const writeResults = await Promise.allSettled([
    lectureTool.execute({
      lessonRequestId: started.lessonRequestId,
      fileName: '01-第一课.md',
      title: '第一课',
      body: '内容 A',
      sources: ['未提供来源'],
    }, { agent: { id: 'teacher' }, signal: new AbortController().signal }),
    lectureTool.execute({
      lessonRequestId: started.lessonRequestId,
      fileName: '01-第一课-重复.md',
      title: '第一课重复',
      body: '内容 B',
      sources: ['未提供来源'],
    }, { agent: { id: 'teacher' }, signal: new AbortController().signal }),
  ])
  const fulfilled = writeResults.filter(r => r.status === 'fulfilled')
  const rejected = writeResults.filter(r => r.status === 'rejected')
  assert.equal(fulfilled.length, 1, '并发写入只应发布一份讲义: ' + rejected.map(r => r.reason?.message).join(' | '))
  assert.equal(rejected.length, 1)

  const files = await readdir(join(space.cwd, '讲义'))
  assert.equal(files.length, 1)

  // Concurrent practice submit with same requestId -> exactly one recorded attempt
  const reqId = '99999999-9999-4999-8999-999999999999'
  const [sub1, sub2] = await Promise.all([
    f.post({
      action: 'practice-submit',
      spaceId: space.id,
      requestId: reqId,
      lessonId: 'l1',
      questionId: subwayConditionQuestion.id,
      contentVersion: 'v1',
      answer: '75%',
    }),
    f.post({
      action: 'practice-submit',
      spaceId: space.id,
      requestId: reqId,
      lessonId: 'l1',
      questionId: subwayConditionQuestion.id,
      contentVersion: 'v1',
      answer: '75%',
    }),
  ])
  assert.equal(sub1.status, 200)
  assert.equal(sub2.status, 200)
  const practice = (await f.post({ action: 'practice-read', spaceId: space.id })).body
  assert.equal(practice.attempts.length, 1, '并发提交同一作答只应记录一次')

  // Prepare l2 with no lecturePath, then simulate two views concurrently completing l1
  const currentPlan = (await f.post({ action: 'plan-read', spaceId: space.id })).body
  const [c1, c2] = await Promise.all([
    f.post({
      action: 'lesson-complete',
      spaceId: space.id,
      lessonId: 'l1',
      requestId: currentPlan.requestId,
      version: currentPlan.version,
      previous: null,
    }),
    f.post({
      action: 'lesson-complete',
      spaceId: space.id,
      lessonId: 'l1',
      requestId: currentPlan.requestId,
      version: currentPlan.version,
      previous: null,
    }),
  ])
  const okCount = [c1, c2].filter(res => res.status === 200).length
  const conflictCount = [c1, c2].filter(res => res.status === 409).length
  assert.equal(okCount, 1, '两视图并发完成未就绪下一课时，仅一次应成功推进')
  assert.equal(conflictCount, 1, '另一次并发请求应被版本/请求号冲突拦截')
  const afterPlan = (await f.post({ action: 'plan-read', spaceId: space.id })).body
  assert.deepEqual(afterPlan.completedLessonIds, ['l1'])
  assert.equal(afterPlan.activeLessonId, 'l2')

  // A stale repeat completion of l1 when l2 ALREADY has a lecturePath must NOT overwrite activeLessonId or regenerate lessonRequestId
  await writeFile(join(space.cwd, '讲义/02.md'), '# 第二课')
  afterPlan.lessons[1].lecturePath = '讲义/02.md'
  delete afterPlan.lessonRequestId
  await writeFile(join(space.cwd, '课程计划.json'), JSON.stringify(afterPlan))

  // Complete l2 -> moves to l3 (which has no lecturePath, gets a lessonRequestId)
  const l2Done = await f.post({
    action: 'lesson-complete',
    spaceId: space.id,
    lessonId: 'l2',
    requestId: afterPlan.requestId,
    version: afterPlan.version,
    previous: null,
  })
  assert.equal(l2Done.status, 200)
  assert.equal(l2Done.body.plan.activeLessonId, 'l3')
  const l3RequestId = l2Done.body.plan.lessonRequestId
  assert.ok(l3RequestId)

  // Stale repeat completion of l2 with l3's requestId (or old l1 completion) must NOT change activeLessonId or l3RequestId
  const staleRepeat = await f.post({
    action: 'lesson-complete',
    spaceId: space.id,
    lessonId: 'l2',
    requestId: afterPlan.requestId,
    version: afterPlan.version,
    previous: l3RequestId,
  })
  assert.equal(staleRepeat.status, 200)
  assert.equal(staleRepeat.body.alreadyCompleted, true)
  assert.equal(staleRepeat.body.plan.activeLessonId, 'l3')
  assert.equal(staleRepeat.body.plan.lessonRequestId, l3RequestId, '重复完成不应重新生成 lessonRequestId')
})

test('stale plan writePlan with old requestId is rejected and does not overwrite current plan', async t => {
  const { f, space, plan, planTool } = await setupCourse(t)

  await assert.rejects(
    () => planTool.execute({
      requestId: '00000000-0000-4000-8000-000000000000',
      finalTask: '旧计划覆盖尝试',
      rationale: '不应生效',
      lessons: [
        { id: 'old1', question: '旧课', outcome: '旧成果', minutes: 10, prerequisites: [], concepts: ['旧'], sources: [] },
      ],
    }, { agent: { id: 'teacher' }, signal: new AbortController().signal }),
    /过期|plan-stale/,
  )

  const latest = (await f.post({ action: 'plan-read', spaceId: space.id })).body
  assert.equal(latest.requestId, plan.requestId)
  assert.equal(latest.lessons[0].id, 'l1')
})
