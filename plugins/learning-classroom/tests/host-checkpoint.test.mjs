import assert from 'node:assert/strict'
import { constants, copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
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

async function setupTwoSpaces() {
  const dir = await mkdtemp(join(tmpdir(), 'lc-checkpoint-'))
  const vaultDir = join(dir, 'vault')
  const statePath = join(dir, 'state.json')
  await mkdir(vaultDir, { recursive: true })
  const store = await createFileStore(statePath, emptyClassroomState())
  const host = installClassroom({
    store,
    homeDir: dir,
    linkFile: (src, dest) => copyFile(src, dest, constants.COPYFILE_EXCL),
  })

  await post(host, { action: 'vault-choose', path: vaultDir })
  const createdA = await post(host, { action: 'space-create', title: '概率论', goal: '掌握条件概率' })
  const spaceA = createdA.body.spaces[0]
  const spaceADir = join(vaultDir, spaceA.directory)

  const createdB = await post(host, { action: 'space-create', title: '线性代数', goal: '理解矩阵秩' })
  const spaceB = createdB.body.spaces.find(s => s.title === '线性代数')
  const spaceBDir = join(vaultDir, spaceB.directory)

  await mkdir(join(spaceADir, '讲义/第一章'), { recursive: true })
  await mkdir(join(spaceADir, '讲义/第二章'), { recursive: true })
  await mkdir(join(spaceBDir, '讲义'), { recursive: true })

  await writeFile(join(spaceADir, '讲义/第一章/01-条件概率.md'), '---\ntitle: 条件概率\norder: 1\n---\n\n交集 30，地铁人数 50，比例 60%。\n', 'utf8')
  await writeFile(join(spaceADir, '讲义/02-全概率.md'), '---\ntitle: 全概率\norder: 2\n---\n\n全概率预览。\n', 'utf8')
  await writeFile(join(spaceBDir, '讲义/01-矩阵秩.md'), '---\ntitle: 矩阵秩\norder: 1\n---\n\n矩阵秩定义。\n', 'utf8')

  await post(host, { action: 'session-open', spaceId: spaceA.id, sessionId: 'sess-main-a' })
  await post(host, { action: 'session-open', spaceId: spaceB.id, sessionId: 'sess-main-b' })

  const readA = await post(host, { action: 'lecture-read', spaceId: spaceA.id, path: '讲义/第一章/01-条件概率.md' })

  return {
    dir,
    vaultDir,
    statePath,
    spaceA,
    spaceB,
    spaceADir,
    spaceBDir,
    host,
    lectureAVersion: readA.body.version,
    async restart() {
      await this.host.close()
      const nextStore = await createFileStore(this.statePath, emptyClassroomState())
      this.host = installClassroom({
        store: nextStore,
        homeDir: this.dir,
        linkFile: (src, dest) => copyFile(src, dest, constants.COPYFILE_EXCL),
      })
      return this.host
    },
    async cleanup() {
      await this.host.close()
      await rm(this.dir, { recursive: true, force: true })
    },
  }
}

test('30/50 supplement and main checkpoint survive space switch and host restart', async () => {
  const ctx = await setupTwoSpaces()
  try {
    const supp = await post(ctx.host, {
      action: 'supplement-bookmark',
      spaceId: ctx.spaceA.id,
      id: 'supp-30-50',
      title: '分母为什么变成 50',
      question: '30/50 为什么是 60%？',
      source: {
        kind: 'experiment-snapshot',
        title: '条件概率实验',
        path: '讲义/第一章/01-条件概率.md',
        version: ctx.lectureAVersion,
        unsaved: false,
        excerpt: '交集 30，地铁人数 50，比例 60%。',
        truncated: false,
      },
      returnPoint: {
        lecturePath: '讲义/第一章/01-条件概率.md',
        lectureVersion: ctx.lectureAVersion,
        lessonId: 'lesson-1',
        questionId: 'cond-prob-subway-base',
        experimentValues: { overlap: 30, subway: 50 },
        experimentScope: 'subway',
        prediction: '60%',
        options: { choice: 'B' },
        inputDraft: '未发送草稿：我想知道分母为什么变了',
        anchor: '条件概率实验',
        scrollTop: 300,
        panelMode: 'classroom',
      },
    })
    assert.equal(supp.status, 200)

    const saveMain = await post(ctx.host, {
      action: 'checkpoint-save-main',
      spaceId: ctx.spaceA.id,
      checkpoint: {
        lecturePath: '讲义/第一章/01-条件概率.md',
        lectureVersion: ctx.lectureAVersion,
        lessonId: 'lesson-1',
        questionId: 'cond-prob-subway-base',
        stage: 'experiment',
        experimentValues: { overlap: 30, subway: 50 },
        experimentScope: 'subway',
        prediction: '60%',
        options: { choice: 'B' },
        inputDraft: '未发送草稿：我想知道分母为什么变了',
        sourceExcerpt: '交集 30，地铁人数 50，比例 60%。',
        anchor: '条件概率实验',
        scrollTop: 300,
        panelMode: 'classroom',
      },
    })
    assert.equal(saveMain.status, 200)

    const saveSupp = await post(ctx.host, {
      action: 'checkpoint-save-supplement',
      spaceId: ctx.spaceA.id,
      activeSupplementId: 'supp-30-50',
      checkpoint: {
        supplementId: 'supp-30-50',
        lecturePath: null,
        lectureVersion: null,
        scrollTop: 42,
        inputDraft: '补课追问草稿',
      },
    })
    assert.equal(saveSupp.status, 200)

    // Switch to space B and save unrelated browse position
    await post(ctx.host, { action: 'space-open', spaceId: ctx.spaceB.id })
    await post(ctx.host, {
      action: 'checkpoint-save-browse',
      spaceId: ctx.spaceA.id,
      browse: {
        kind: 'preview',
        lecturePath: '讲义/02-全概率.md',
        lectureVersion: null,
        lessonId: 'lesson-2',
        anchor: '全概率',
        scrollTop: 55,
      },
    })
    // Preview read must not advance main lecture selection either
    await post(ctx.host, { action: 'lecture-read', spaceId: ctx.spaceA.id, path: '讲义/02-全概率.md', preview: true })

    // Restart host (new instance over same store & vault)
    await ctx.restart()

    const view = await ctx.host.getView()
    assert.equal(view.currentSpaceId, ctx.spaceB.id)

    const restoredA = await post(ctx.host, { action: 'checkpoint-read', spaceId: ctx.spaceA.id })
    assert.equal(restoredA.status, 200)
    assert.equal(restoredA.body.record.activeSupplementId, 'supp-30-50')
    assert.equal(restoredA.body.record.supplements['supp-30-50'].inputDraft, '补课追问草稿')
    assert.equal(restoredA.body.record.main.questionId, 'cond-prob-subway-base')
    assert.deepEqual(restoredA.body.record.main.experimentValues, { overlap: 30, subway: 50 })
    assert.equal(restoredA.body.record.main.experimentScope, 'subway')
    assert.equal(restoredA.body.record.main.inputDraft, '未发送草稿：我想知道分母为什么变了')
    assert.equal(restoredA.body.record.main.scrollTop, 300)
    assert.equal(restoredA.body.record.browse.kind, 'preview')
    assert.equal(restoredA.body.record.browse.lecturePath, '讲义/02-全概率.md')
    assert.equal(restoredA.body.mainSource.status, 'matched')
  } finally {
    await ctx.cleanup()
  }
})

test('renamed or deleted source preserves excerpt without same-basename auto-match and supports explicit relink', async () => {
  const ctx = await setupTwoSpaces()
  try {
    await post(ctx.host, {
      action: 'checkpoint-save-main',
      spaceId: ctx.spaceA.id,
      checkpoint: {
        lecturePath: '讲义/第一章/01-条件概率.md',
        lectureVersion: ctx.lectureAVersion,
        lessonId: 'lesson-1',
        questionId: 'cond-prob-subway-base',
        stage: 'reading',
        experimentValues: {},
        experimentScope: null,
        prediction: null,
        options: {},
        inputDraft: '保留我的草稿',
        sourceExcerpt: '交集 30，地铁人数 50，比例 60%。',
        anchor: '条件概率',
        scrollTop: 120,
        panelMode: 'classroom',
      },
    })

    // Rename file to another folder with the EXACT SAME basename
    await rename(
      join(ctx.spaceADir, '讲义/第一章/01-条件概率.md'),
      join(ctx.spaceADir, '讲义/第二章/01-条件概率.md'),
    )

    const checked = await post(ctx.host, { action: 'checkpoint-read', spaceId: ctx.spaceA.id })
    assert.equal(checked.status, 200)
    assert.equal(checked.body.mainSource.status, 'missing')
    assert.equal(checked.body.mainSource.autoMatched, false)
    assert.equal(checked.body.mainSource.relinkRequired, true)
    assert.equal(checked.body.mainSource.excerpt, '交集 30，地铁人数 50，比例 60%。')
    assert.equal(checked.body.record.main.lecturePath, '讲义/第一章/01-条件概率.md')
    assert.ok(checked.body.mainSource.candidates.includes('讲义/第二章/01-条件概率.md'))

    const relinked = await post(ctx.host, {
      action: 'checkpoint-relink',
      spaceId: ctx.spaceA.id,
      target: 'main',
      newPath: '讲义/第二章/01-条件概率.md',
    })
    assert.equal(relinked.status, 200)
    assert.equal(relinked.body.record.main.lecturePath, '讲义/第二章/01-条件概率.md')
    assert.equal(relinked.body.record.main.sourceExcerpt, '交集 30，地铁人数 50，比例 60%。')
    assert.equal(relinked.body.record.main.inputDraft, '保留我的草稿')
    assert.equal(relinked.body.mainSource.status, 'matched')
  } finally {
    await ctx.cleanup()
  }
})

test('two courses keep independent progress, native session, notes, practice attempts, and checkpoints', async () => {
  const ctx = await setupTwoSpaces()
  try {
    // Space A: note, practice attempt, checkpoint
    const noteA = await post(ctx.host, { action: 'note-read', spaceId: ctx.spaceA.id, path: ctx.spaceA.notePath })
    await post(ctx.host, {
      action: 'note-save',
      spaceId: ctx.spaceA.id,
      path: ctx.spaceA.notePath,
      content: '概率论个人笔记',
      version: noteA.body.version,
    })
    await post(ctx.host, {
      action: 'practice-submit',
      spaceId: ctx.spaceA.id,
      requestId: '11111111-1111-4111-8111-111111111111',
      lessonId: 'lesson-a1',
      questionId: 'cond-prob-subway-base',
      contentVersion: ctx.lectureAVersion,
      answer: '75%',
    })
    await post(ctx.host, {
      action: 'checkpoint-save-main',
      spaceId: ctx.spaceA.id,
      checkpoint: {
        lecturePath: '讲义/第一章/01-条件概率.md',
        lectureVersion: ctx.lectureAVersion,
        lessonId: 'lesson-a1',
        questionId: 'q-a',
        stage: 'reading',
        experimentValues: { overlap: 30, subway: 50 },
        experimentScope: 'subway',
        prediction: null,
        options: {},
        inputDraft: 'A 草稿',
        sourceExcerpt: 'A 摘录',
        anchor: null,
        scrollTop: 100,
        panelMode: 'classroom',
      },
    })

    // Space B: note, practice attempt, checkpoint
    const noteB = await post(ctx.host, { action: 'note-read', spaceId: ctx.spaceB.id, path: ctx.spaceB.notePath })
    await post(ctx.host, {
      action: 'note-save',
      spaceId: ctx.spaceB.id,
      path: ctx.spaceB.notePath,
      content: '线性代数个人笔记',
      version: noteB.body.version,
    })
    await post(ctx.host, {
      action: 'practice-submit',
      spaceId: ctx.spaceB.id,
      requestId: '22222222-2222-4222-8222-222222222222',
      lessonId: 'lesson-b1',
      questionId: 'cond-prob-books-transfer',
      contentVersion: 'v-b',
      answer: '25%',
    })

    await ctx.restart()

    const view = await ctx.host.getView()
    const reloadedA = view.spaces.find(s => s.id === ctx.spaceA.id)
    const reloadedB = view.spaces.find(s => s.id === ctx.spaceB.id)
    assert.equal(reloadedA.sessionId, 'sess-main-a')
    assert.equal(reloadedB.sessionId, 'sess-main-b')

    const readNoteA = await post(ctx.host, { action: 'note-read', spaceId: ctx.spaceA.id, path: ctx.spaceA.notePath })
    const readNoteB = await post(ctx.host, { action: 'note-read', spaceId: ctx.spaceB.id, path: ctx.spaceB.notePath })
    assert.equal(readNoteA.body.content, '概率论个人笔记')
    assert.equal(readNoteB.body.content, '线性代数个人笔记')

    const pracA = await post(ctx.host, { action: 'practice-read', spaceId: ctx.spaceA.id })
    const pracB = await post(ctx.host, { action: 'practice-read', spaceId: ctx.spaceB.id })
    assert.equal(pracA.body.attempts.length, 1)
    assert.equal(pracA.body.attempts[0].answer, '75%')
    assert.equal(pracB.body.attempts.length, 1)
    assert.equal(pracB.body.attempts[0].answer, '25%')

    const cpA = await post(ctx.host, { action: 'checkpoint-read', spaceId: ctx.spaceA.id })
    const cpB = await post(ctx.host, { action: 'checkpoint-read', spaceId: ctx.spaceB.id })
    assert.equal(cpA.body.record.main.inputDraft, 'A 草稿')
    assert.equal(cpB.body.record.main, null)
  } finally {
    await ctx.cleanup()
  }
})
