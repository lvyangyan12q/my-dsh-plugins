import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { classroomFixture } from './support/fixture.mjs'
import { createTeacherTools } from '../src/teacher-tools.ts'

const goal = '理解概率\n每天时长：15分钟'
const lesson = { id:'a', question:'分母是什么？', outcome:'选取样本空间', minutes:15, prerequisites:[], concepts:['分母'], sources:[] }
async function setup(t) {
  const f = await classroomFixture()
  t.after(() => f.close())
  const space = (await f.post({ action:'space-create', vaultPath:f.vault, title:'概率', goal })).body.spaces[0]
  const spaceId = space.id
  await f.post({ action:'session-open', spaceId, sessionId:'teacher' })
  const start = previous => f.post({ action:'plan-start', spaceId, previous })
  const pending = await start(null)
  assert.equal(pending.status, 200, JSON.stringify(pending.body))
  const tool = createTeacherTools(f.app).find(t => t.definition.name === 'classroom_plan_write').definition
  const publish = (lessons, requestId = pending.body.requestId) => tool.execute({
    requestId, lessons, finalTask:'判断分母', rationale:'每节15分钟'
  }, { agent:{ id:'teacher' }, signal:new AbortController().signal })
  return { f, space, publish, start, pending:pending.body }
}

test('排课工具保留目标与稳定课节，重启可读，无讲义也能查看', async t => {
  const { f, space, publish } = await setup(t)
  await publish([lesson])
  await f.restart()
  const plan = (await f.post({ action:'plan-read', spaceId:space.id })).body
  assert.equal(plan.goal, goal)
  assert.equal(plan.status, 'draft')
  assert.deepEqual(plan.lessons, [{ ...lesson, lecturePath:null }])
  assert.equal(plan.version, 1)
  assert.deepEqual(JSON.parse(await readFile(join(space.cwd,'课程计划.json'),'utf8')), plan)
})
test('重复、悬空和循环先修逐节报错，重试后拒收旧结果', async t => {
  const { start, publish, pending } = await setup(t)
  await assert.rejects(publish([lesson,lesson]), /重复.*a/)
  await assert.rejects(publish([{...lesson,prerequisites:['x']}]), /a.*x/)
  await assert.rejects(publish([{...lesson,prerequisites:['b']},{...lesson,id:'b',prerequisites:['a']}]), /循环.*a.*b/)
  const next = await start(pending.requestId)
  await assert.rejects(publish([lesson]), /过期/)
  await publish([lesson], next.body.requestId)
})
test('老师会话真实绑定后才发送，宿主拒收时释放引用', async () => {
  const { sendTeacherPrompt } = await import('../src/teacher-send.ts')
  const events = []
  const sessionId = 'teacher'
  const session = {
    sessionId, getSnapshot: () => ({ openState:'open' }),
    prompt: async (parts, mode) => {
      events.push([parts,mode])
      return { ok:false, error:{ message:'服务不可用' } }
    }
  }
  const sessions = {
    create:async () => sessionId,
    retain:() => ({ sessionId, ready:Promise.resolve(), binding:{ sessionId, session }, release:() => events.push('released') })
  }
  const space = { id:'a', cwd:'here', sessionId:null }
  const client = { command:async cmd => {
    events.push(cmd.action)
    return { spaces:[{...space,sessionId}] }
  } }
  await assert.rejects(sendTeacherPrompt({ sessions, space, client, text:'排课', signal:new AbortController().signal }), /服务不可用/)
  assert.deepEqual(events,['session-open',[[{ type:'text',text:'排课' }],'queue'],'released'])
})

test('确认调整只更新未学部分，保留进度与旧讲义，拒绝冲突或过期预览', async t => {
  const { f, space, publish } = await setup(t)
  await publish(['a','b','c','d'].map(id => ({ ...lesson, id })))
  const file = join(space.cwd,'课程计划.json')
  const base = JSON.parse(await readFile(file,'utf8'))
  Object.assign(base,{ confirmed:true, activeLessonId:'b', completedLessonIds:['a'] })
  const [a,b,c,d] = base.lessons
  a.lecturePath = '讲义/已完成.md'
  d.lecturePath = '讲义/曾预习.md'
  await writeFile(file, JSON.stringify(base))
  const revise = lessons => f.post({ action:'plan-revise', spaceId:space.id, base, lessons })
  const added = { ...c, id:'e', question:'如何迁移？', prerequisites:['c'] }
  const changed = { ...c, minutes:20 }
  const result = await revise([a,b,changed,added])
  assert.equal(result.status,200,JSON.stringify(result.body))
  assert.deepEqual(result.body,{ ...base, version:2, lessons:[a,b,changed,added], archivedLessons:[d] })
  await f.restart()
  assert.equal((await revise([a,b,c])).status,409)
  Object.assign(base,result.body)
  for (const rows of [[b,c],[a,c],[a,{...b,minutes:30},c],[a,b,added,c],[a,b,d]]) {
    assert.ok((await revise(rows)).status >= 400)
  }
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),result.body)
})
test('整理只接受目录中的讲义，保留旧主题文件、批注和老师会话', async t => {
  const f = await classroomFixture()
  t.after(() => f.close())
  const { id:spaceId, cwd, notePath } = (await f.post({ action:'space-create', vaultPath:f.vault, title:'旧主题', goal })).body.spaces[0]
  await f.post({ action:'session-open', spaceId, sessionId:'original' })
  const lecturePath = '讲义/原稿.md'
  const files = [[lecturePath,'# 原文'],[notePath,'笔记与批注'],['脉络.canvas','{"nodes":[],"edges":[]}']]
  for (const [path,content] of files) await writeFile(join(cwd,path), content)
  assert.equal((await f.post({action:'lecture-read',spaceId,path:lecturePath})).status,200)
  const before = (await f.get()).body
  const organize = path => f.post({action:'plan-revise',spaceId,base:null,lessons:[{...lesson,lecturePath:path}]})
  assert.ok((await organize(notePath)).status >= 400)
  const result = await organize(lecturePath)
  assert.equal(result.status,200,JSON.stringify(result.body))
  assert.equal(result.body.goal,goal)
  assert.equal(result.body.lessons[0].lecturePath,lecturePath)
  assert.equal((await organize(lecturePath)).status,409)
  await f.restart()
  assert.deepEqual((await f.get()).body,before)
  for (const [path,content] of files) assert.equal(await readFile(join(cwd,path),'utf8'),content)
})
