import assert from 'node:assert/strict'
import { constants, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installClassroom } from '../src/host.ts'
import { emptyClassroomState } from '../src/state.ts'
import { createFileStore } from './support/file-store.mjs'
import { request } from './support/http.mjs'

async function post(host, body) {
  return request(host.handle, { method: 'POST', body })
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'lc-supplement-'))
  const vaultDir = join(dir, 'vault')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(vaultDir, { recursive: true })
  const store = await createFileStore(join(dir, 'state.json'), emptyClassroomState())
  const host = installClassroom({
    store,
    homeDir: dir,
    linkFile: (src, dest) => copyFile(src, dest, constants.COPYFILE_EXCL),
  })

  const choose = await post(host, { action: 'vault-choose', path: vaultDir })
  assert.equal(choose.status, 200)
  const created = await post(host, { action: 'space-create', title: '概率论', goal: '理解条件概率分母' })
  assert.equal(created.status, 200)
  const space = created.body.spaces[0]
  const spaceDir = join(vaultDir, space.directory)

  // Write a main-course lecture
  const mainLectureRel = '讲义/01-条件概率.md'
  const mainLectureV1 = '---\ntitle: 条件概率\norder: 1\n---\n\n100 人中 40 人坐地铁，交集 30，只看地铁乘客是 75%。\n'
  await writeFile(join(spaceDir, mainLectureRel), mainLectureV1, 'utf8')

  // Bind main course session
  const boundMain = await post(host, { action: 'session-open', spaceId: space.id, sessionId: 'main-sess-1' })
  assert.equal(boundMain.status, 200)

  // Read main lecture to get its v1 content version
  const mainRead = await post(host, { action: 'lecture-read', spaceId: space.id, path: mainLectureRel })
  assert.equal(mainRead.status, 200)

  return {
    dir,
    vaultDir,
    spaceDir,
    spaceId: space.id,
    store,
    host,
    mainLectureRel,
    mainLectureVersion: mainRead.body.version,
    async cleanup() {
      await host.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

test('two supplements have isolated sessions, lectures, practice, and do not advance main course', async () => {
  const ctx = await setup()
  try {
    // Bookmark two doubts without creating sessions
    const b1 = await post(ctx.host, {
      action: 'supplement-bookmark',
      spaceId: ctx.spaceId,
      title: '为什么 30/50 = 60%？',
      question: '地铁人数从 40 改到 50，分母为什么跟着变？',
      source: {
        kind: 'experiment-snapshot',
        title: '条件概率实验',
        path: ctx.mainLectureRel,
        version: ctx.mainLectureVersion,
        unsaved: false,
        excerpt: '100 人中 40 人坐地铁，交集 30，改为 50 人后为 60%。',
        truncated: false,
      },
      returnPoint: {
        lecturePath: ctx.mainLectureRel,
        lectureVersion: ctx.mainLectureVersion,
        lessonId: 'lesson-1',
        questionId: 'cond-prob-subway-base',
        experimentValues: { overlap: 30, subway: 50 },
        experimentScope: 'subway',
        prediction: '60%',
        options: { choice: 'B' },
        inputDraft: '我的草稿：为什么分母是 50',
        anchor: '条件概率',
        scrollTop: 180,
        panelMode: 'classroom',
      },
    })
    assert.equal(b1.status, 200)
    assert.equal(b1.body.status, 'saved')
    assert.equal(b1.body.sessionId, null)

    const b2 = await post(ctx.host, {
      action: 'supplement-bookmark',
      spaceId: ctx.spaceId,
      title: '交集和并集怎么区分？',
      question: '为什么分子只算交集 30？',
      source: {
        kind: 'lecture-selection',
        title: '条件概率',
        path: ctx.mainLectureRel,
        version: ctx.mainLectureVersion,
        unsaved: false,
        excerpt: '交集 30，只看地铁乘客。',
        truncated: false,
      },
      returnPoint: null,
    })
    assert.equal(b2.status, 200)
    assert.equal(b2.body.status, 'saved')

    // Bind distinct native sessions
    const bind1 = await post(ctx.host, {
      action: 'supplement-session-bind',
      spaceId: ctx.spaceId,
      supplementId: b1.body.id,
      sessionId: 'supp-sess-1',
    })
    assert.equal(bind1.status, 200)
    assert.equal(bind1.body.sessionId, 'supp-sess-1')
    assert.equal(bind1.body.status, 'active')
    assert.equal(ctx.host.hasBoundSession('supp-sess-1'), true)

    const bind2 = await post(ctx.host, {
      action: 'supplement-session-bind',
      spaceId: ctx.spaceId,
      supplementId: b2.body.id,
      sessionId: 'supp-sess-2',
    })
    assert.equal(bind2.status, 200)
    assert.equal(bind2.body.sessionId, 'supp-sess-2')

    // Write generated lectures through real executing session ids
    const w1 = await ctx.host.writeGenerated('supp-sess-1', 'lecture', {
      fileName: '01-分母变化.md',
      title: '为什么分母变成 50',
      body: '当只看地铁乘客时，样本空间缩小为 50 人。',
      sources: ['条件概率讲义'],
    })
    assert.equal(w1.path, `课外/${b1.body.id}/讲义/01-分母变化.md`)

    const w2 = await ctx.host.writeGenerated('supp-sess-2', 'lecture', {
      fileName: '01-交集理解.md',
      title: '交集与分子',
      body: '分子同时满足两个条件。',
      sources: ['条件概率讲义'],
    })
    assert.equal(w2.path, `课外/${b2.body.id}/讲义/01-交集理解.md`)

    // Main course lecture list must NOT contain supplement lectures
    const mainList = await post(ctx.host, { action: 'lecture-list', spaceId: ctx.spaceId })
    assert.equal(mainList.status, 200)
    assert.deepEqual(mainList.body.lectures.map(l => l.path), [ctx.mainLectureRel])

    // Each supplement lists only its own lectures
    const list1 = await post(ctx.host, { action: 'supplement-lecture-list', spaceId: ctx.spaceId, supplementId: b1.body.id })
    assert.equal(list1.status, 200)
    assert.deepEqual(list1.body.lectures.map(l => l.path), [w1.path])

    const list2 = await post(ctx.host, { action: 'supplement-lecture-list', spaceId: ctx.spaceId, supplementId: b2.body.id })
    assert.equal(list2.status, 200)
    assert.deepEqual(list2.body.lectures.map(l => l.path), [w2.path])

    // Independent practice in supplement 1 does NOT touch supplement 2 or main practice
    const p1 = await post(ctx.host, {
      action: 'supplement-practice-submit',
      spaceId: ctx.spaceId,
      supplementId: b1.body.id,
      requestId: '22222222-2222-4222-8222-222222222222',
      lessonId: 'supp-1-lesson',
      contentVersion: w1.version,
      answer: '75%',
    })
    assert.equal(p1.status, 200)
    assert.equal(p1.body.practice.attempts.length, 1)

    const mainPractice = await post(ctx.host, { action: 'practice-read', spaceId: ctx.spaceId })
    assert.equal(mainPractice.status, 200)
    assert.equal(mainPractice.body.attempts.length, 0)
    assert.equal(mainPractice.body.completedLessons.length, 0)

    const allSupps = await post(ctx.host, { action: 'supplement-list', spaceId: ctx.spaceId })
    assert.equal(allSupps.status, 200)
    assert.equal(allSupps.body.items.find(i => i.id === b2.body.id).practice.attempts.length, 0)

    // Verify independent resolve/reopen
    const resolved = await post(ctx.host, { action: 'supplement-resolve', spaceId: ctx.spaceId, supplementId: b1.body.id })
    assert.equal(resolved.status, 200)
    assert.equal(resolved.body.status, 'resolved')
    assert.equal(resolved.body.sessionId, 'supp-sess-1')

    const reopened = await post(ctx.host, { action: 'supplement-reopen', spaceId: ctx.spaceId, supplementId: b1.body.id })
    assert.equal(reopened.status, 200)
    assert.equal(reopened.body.status, 'active')
    assert.equal(reopened.body.sessionId, 'supp-sess-1')

    // Modify the original main lecture on disk; supplement still keeps original excerpt
    await writeFile(join(ctx.spaceDir, ctx.mainLectureRel), '---\ntitle: 条件概率\norder: 1\n---\n\n改版后的内容。\n', 'utf8')
    const afterEdit = await post(ctx.host, { action: 'supplement-list', spaceId: ctx.spaceId })
    const item1 = afterEdit.body.items.find(i => i.id === b1.body.id)
    assert.equal(item1.source.excerpt, '100 人中 40 人坐地铁，交集 30，改为 50 人后为 60%。')
    assert.equal(item1.source.version, ctx.mainLectureVersion)

    // Saved JSON file lives independently in vault
    const raw = await readFile(join(ctx.spaceDir, '课外课堂.json'), 'utf8')
    assert.match(raw, /supp-sess-1/)
  } finally {
    await ctx.cleanup()
  }
})

test('rejects unbound, ambiguous, and cross-classroom tool writes', async () => {
  const ctx = await setup()
  try {
    const b1 = await post(ctx.host, {
      action: 'supplement-bookmark',
      spaceId: ctx.spaceId,
      title: '补课问题',
      question: '问题内容',
      source: {
        kind: 'manual',
        title: '手动提问',
        path: '',
        version: null,
        unsaved: false,
        excerpt: '用户自己记录的疑问',
        truncated: false,
      },
      returnPoint: null,
    })
    assert.equal(b1.status, 200)

    // Cannot bind main course session to a supplement
    const bindMainToSupp = await post(ctx.host, {
      action: 'supplement-session-bind',
      spaceId: ctx.spaceId,
      supplementId: b1.body.id,
      sessionId: 'main-sess-1',
    })
    assert.equal(bindMainToSupp.status, 409)
    assert.equal(bindMainToSupp.body.code, 'session-ambiguous')

    // Bind a valid supplement session
    const bind1 = await post(ctx.host, {
      action: 'supplement-session-bind',
      spaceId: ctx.spaceId,
      supplementId: b1.body.id,
      sessionId: 'supp-sess-only',
    })
    assert.equal(bind1.status, 200)

    // Unbound session write is rejected
    await assert.rejects(
      () => ctx.host.writeGenerated('unknown-sess', 'lecture', {
        fileName: 'a.md',
        title: '未绑定',
        body: '内容',
        sources: ['来源'],
      }),
      err => err.code === 'session-unbound',
    )

    // Supplement session cannot call writePlan (cross-classroom write)
    await assert.rejects(
      () => ctx.host.writePlan('supp-sess-only', {
        requestId: '33333333-3333-4333-8333-333333333333',
        finalTask: '尝试修改主课',
        rationale: '跨课堂',
        lessons: [{
          id: 'l1',
          question: 'q',
          outcome: 'o',
          minutes: 10,
          prerequisites: [],
          concepts: ['c'],
          sources: [],
        }],
      }, new AbortController().signal),
      err => err.code === 'cross-classroom-write',
    )

    // Supplement session cannot write a main-course lessonRequestId
    await assert.rejects(
      () => ctx.host.writeGenerated('supp-sess-only', 'lecture', {
        lessonRequestId: '44444444-4444-4444-8444-444444444444',
        fileName: 'hijack.md',
        title: '跨课堂写入',
        body: '试图写进主课',
        sources: ['来源'],
      }),
      err => err.code === 'cross-classroom-write',
    )

    // Ambiguous binding persisted on disk is rejected on writeGenerated
    const state = ctx.store.read()
    const space = state.spaces[0]
    await ctx.store.write({
      ...state,
      spaces: [{ ...space, sessionId: 'supp-sess-only' }],
    })
    await assert.rejects(
      () => ctx.host.writeGenerated('supp-sess-only', 'lecture', {
        fileName: 'ambig.md',
        title: '歧义会话',
        body: '同时绑定主课和补课',
        sources: ['来源'],
      }),
      err => err.code === 'session-ambiguous',
    )
  } finally {
    await ctx.cleanup()
  }
})

test('hasBoundSession finds a persisted supplement session on cold start before loadSupplements runs', async () => {
  const ctx = await setup()
  let restarted = null
  try {
    const bookmarked = await post(ctx.host, {
      action: 'supplement-bookmark',
      spaceId: ctx.spaceId,
      title: '冷启动会话检查',
      question: '重启后 hasBoundSession 应立即识别已绑定的课外课堂会话',
      source: {
        kind: 'lecture',
        title: '条件概率',
        path: ctx.mainLectureRel,
        version: ctx.mainLectureVersion,
        unsaved: false,
        excerpt: '100 人中 40 人坐地铁。',
        truncated: false,
      },
      returnPoint: null,
    })
    assert.equal(bookmarked.status, 200)
    const bound = await post(ctx.host, {
      action: 'supplement-session-bind',
      spaceId: ctx.spaceId,
      supplementId: bookmarked.body.id,
      sessionId: 'supp-cold-start-1',
    })
    assert.equal(bound.status, 200)
    assert.equal(ctx.host.hasBoundSession('supp-cold-start-1'), true)

    // Restart with a fresh host instance sharing the same store & vault on disk.
    await ctx.host.close()
    restarted = installClassroom({
      store: ctx.store,
      homeDir: ctx.dir,
      linkFile: (src, dest) => copyFile(src, dest, constants.COPYFILE_EXCL),
    })

    // Cold start: no supplement-list or loadSupplements call has run yet.
    assert.equal(restarted.hasBoundSession('supp-cold-start-1'), true)
    assert.equal(restarted.hasBoundSession('supp-never-bound'), false)
  } finally {
    if (restarted) await restarted.close()
    await ctx.cleanup()
  }
})
