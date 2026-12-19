import assert from 'node:assert/strict'
import { test } from 'node:test'

const {
  checkpointFileName,
  createEmptyCheckpointRecord,
  parseCheckpointRecord,
  updateMainCheckpoint,
  updateBrowsePosition,
  updateSupplementCheckpoint,
  relinkCheckpointSource,
  resolveCheckpointSource,
} = await import('../src/checkpoint.ts')

test('empty checkpoint record has separate main, browse, and supplement slots and enforces spaceId', () => {
  assert.equal(checkpointFileName, '断点记录.json')
  const empty = createEmptyCheckpointRecord('space-a')
  assert.equal(empty.schemaVersion, 1)
  assert.equal(empty.spaceId, 'space-a')
  assert.equal(empty.main, null)
  assert.equal(empty.browse, null)
  assert.equal(empty.activeSupplementId, null)
  assert.deepEqual(empty.supplements, {})

  const roundTrip = parseCheckpointRecord(JSON.stringify(empty), 'space-a')
  assert.deepEqual(roundTrip, empty)

  assert.throws(() => parseCheckpointRecord(JSON.stringify(empty), 'space-b'), /不属于当前学习空间/)
  assert.throws(() => parseCheckpointRecord('{not-json', 'space-a'), /合法 JSON/)
})

test('browse position (map, preview, review) never overwrites or advances main checkpoint', () => {
  let record = createEmptyCheckpointRecord('space-a')
  record = updateMainCheckpoint(record, {
    lecturePath: '讲义/01-条件概率实验.html',
    lectureVersion: 'v1-exp',
    lessonId: 'lesson-1',
    questionId: 'cond-prob-subway-base',
    stage: 'experiment',
    experimentValues: { overlap: 30, subway: 50 },
    experimentScope: 'subway',
    prediction: '60%',
    options: { selectedChoice: 'B' },
    inputDraft: '为什么分母变成 50？',
    sourceExcerpt: '100 人中 40 人坐地铁，交集 30，改为 50 人后为 60%。',
    anchor: '条件概率实验',
    scrollTop: 320,
    panelMode: 'classroom',
  }, '2026-12-19T10:00:00.000Z')

  const mainBefore = record.main

  record = updateBrowsePosition(record, {
    kind: 'preview',
    lecturePath: '讲义/02-全概率.md',
    lectureVersion: 'v1-next',
    lessonId: 'lesson-2',
    anchor: '全概率公式',
    scrollTop: 120,
  }, '2026-12-19T10:01:00.000Z')

  assert.deepEqual(record.main, mainBefore)
  assert.equal(record.browse?.kind, 'preview')
  assert.equal(record.browse?.lecturePath, '讲义/02-全概率.md')

  record = updateBrowsePosition(record, {
    kind: 'map',
    lecturePath: null,
    lectureVersion: null,
    lessonId: 'lesson-3',
    anchor: null,
    scrollTop: 40,
  }, '2026-12-19T10:02:00.000Z')

  assert.deepEqual(record.main, mainBefore)
  assert.equal(record.browse?.kind, 'map')

  record = updateBrowsePosition(record, {
    kind: 'review',
    lecturePath: '讲义/01-条件概率.md',
    lectureVersion: 'v0-old',
    lessonId: 'lesson-1',
    anchor: '错题回顾',
    scrollTop: 88,
  }, '2026-12-19T10:03:00.000Z')

  assert.deepEqual(record.main, mainBefore)
  assert.equal(record.browse?.kind, 'review')
  assert.equal(record.browse?.lectureVersion, 'v0-old')
})

test('supplement checkpoint tracks active supplement independently of main checkpoint', () => {
  let record = createEmptyCheckpointRecord('space-a')
  record = updateMainCheckpoint(record, {
    lecturePath: '讲义/01-条件概率实验.html',
    lectureVersion: 'v1-exp',
    lessonId: 'lesson-1',
    questionId: 'cond-prob-subway-base',
    stage: 'experiment',
    experimentValues: { overlap: 30, subway: 50 },
    experimentScope: 'subway',
    prediction: '60%',
    options: {},
    inputDraft: '未发送草稿：分母为什么从 40 变 50',
    sourceExcerpt: '交集 30，地铁 50',
    anchor: '条件概率实验',
    scrollTop: 240,
    panelMode: 'classroom',
  }, '2026-12-19T10:00:00.000Z')

  record = updateSupplementCheckpoint(record, {
    activeSupplementId: 'supp-30-50',
    checkpoint: {
      supplementId: 'supp-30-50',
      lecturePath: '课外/supp-30-50/讲义/01-分母变化.md',
      lectureVersion: 'v-supp-1',
      scrollTop: 150,
      inputDraft: '如果地铁再增加到 60 呢？',
    },
  }, '2026-12-19T10:05:00.000Z')

  assert.equal(record.activeSupplementId, 'supp-30-50')
  assert.equal(record.supplements['supp-30-50'].inputDraft, '如果地铁再增加到 60 呢？')
  assert.deepEqual(record.main?.experimentValues, { overlap: 30, subway: 50 })
  assert.equal(record.main?.inputDraft, '未发送草稿：分母为什么从 40 变 50')
  assert.equal(record.main?.scrollTop, 240)
})

test('resolveCheckpointSource preserves excerpt and never auto-matches a same-basename file', () => {
  const files = [
    { path: '讲义/第二章/01-条件概率.md', version: 'hash-other-folder' },
    { path: '讲义/第一章/01-条件概率-改名后.md', version: 'hash-renamed' },
  ]

  const result = resolveCheckpointSource({
    path: '讲义/第一章/01-条件概率.md',
    version: 'hash-original',
    excerpt: '原文摘录：只看地铁乘客时分母为 40。',
  }, files)

  assert.equal(result.status, 'missing')
  assert.equal(result.originalPath, '讲义/第一章/01-条件概率.md')
  assert.equal(result.originalVersion, 'hash-original')
  assert.equal(result.excerpt, '原文摘录：只看地铁乘客时分母为 40。')
  assert.equal(result.relinkRequired, true)
  assert.equal(result.autoMatched, false)
  assert.deepEqual(result.candidates, [
    '讲义/第二章/01-条件概率.md',
    '讲义/第一章/01-条件概率-改名后.md',
  ])

  const versionChanged = resolveCheckpointSource({
    path: '讲义/第二章/01-条件概率.md',
    version: 'hash-original',
    excerpt: '旧版摘录',
  }, files)

  assert.equal(versionChanged.status, 'version-changed')
  assert.equal(versionChanged.excerpt, '旧版摘录')
  assert.equal(versionChanged.currentVersion, 'hash-other-folder')

  const matched = resolveCheckpointSource({
    path: '讲义/第二章/01-条件概率.md',
    version: 'hash-other-folder',
    excerpt: '旧版摘录',
  }, files)

  assert.equal(matched.status, 'matched')
  assert.equal(matched.relinkRequired, false)
})

test('relinkCheckpointSource updates only the targeted checkpoint slot to the user-chosen path', () => {
  let record = createEmptyCheckpointRecord('space-a')
  record = updateMainCheckpoint(record, {
    lecturePath: '讲义/旧文件.md',
    lectureVersion: 'hash-old',
    lessonId: 'lesson-1',
    questionId: 'q1',
    stage: 'reading',
    experimentValues: {},
    experimentScope: null,
    prediction: null,
    options: {},
    inputDraft: '草稿保留',
    sourceExcerpt: '原摘录保留',
    anchor: '第一节',
    scrollTop: 180,
    panelMode: 'classroom',
  }, '2026-12-19T10:00:00.000Z')

  record = relinkCheckpointSource(record, {
    target: 'main',
    newPath: '讲义/新文件.md',
    newVersion: 'hash-new',
  }, '2026-12-19T10:10:00.000Z')

  assert.equal(record.main?.lecturePath, '讲义/新文件.md')
  assert.equal(record.main?.lectureVersion, 'hash-new')
  assert.equal(record.main?.sourceExcerpt, '原摘录保留')
  assert.equal(record.main?.inputDraft, '草稿保留')
  assert.equal(record.main?.scrollTop, 180)
})
