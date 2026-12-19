import assert from 'node:assert/strict'
import { test } from 'node:test'

const {
  supplementFileName,
  supplementLectureFolder,
  createEmptySupplementRecord,
  parseSupplementRecord,
  bookmarkSupplement,
  bindSupplementSession,
  resolveSupplement,
  reopenSupplement,
  recordSupplementPractice,
  checkSourceVersion,
} = await import('../src/supplement.ts')

const sampleSource = {
  kind: 'experiment-snapshot',
  title: '条件概率实验',
  path: '讲义/01-条件概率实验.html',
  version: 'v1-hash',
  unsaved: false,
  excerpt: '100 人中 40 人坐地铁，交集 30，改为 50 人后为 60%。',
  truncated: false,
  snapshot: {
    scopeLabel: '只看地铁乘客',
    parameters: [
      { name: 'overlap', label: '交集人数', value: 30, unit: '人' },
      { name: 'subway', label: '地铁人数', value: 50, unit: '人' },
    ],
    readouts: [
      { name: 'conditional', label: '条件概率', formatted: '60%', error: null },
    ],
    sources: ['概率论导论 第 2 章'],
  },
}

const sampleReturnPoint = {
  lecturePath: '讲义/01-条件概率实验.html',
  lectureVersion: 'v1-hash',
  lessonId: 'lesson-1',
  questionId: 'cond-prob-subway-base',
  experimentValues: { overlap: 30, subway: 50 },
  experimentScope: 'subway',
  prediction: '60%',
  options: { selectedChoice: 'B' },
  inputDraft: '我想确认为什么分母变成 50',
  anchor: '条件概率实验',
  scrollTop: 240,
  panelMode: 'classroom',
}

test('bookmark creates saved supplement without session id and preserves frozen source and return point', () => {
  const empty = createEmptySupplementRecord('space-1')
  assert.equal(supplementFileName, '课外课堂.json')
  assert.equal(empty.schemaVersion, 1)
  assert.equal(empty.items.length, 0)

  const { record, item } = bookmarkSupplement(empty, {
    id: 'supp-1',
    title: '为什么分母变成 50？',
    question: '地铁人数从 40 改为 50，为什么条件概率变成 60%？',
    source: sampleSource,
    returnPoint: sampleReturnPoint,
    now: '2026-12-19T00:00:00.000Z',
  })

  assert.equal(item.status, 'saved')
  assert.equal(item.sessionId, null)
  assert.equal(item.resolvedAt, null)
  assert.deepEqual(item.source, sampleSource)
  assert.deepEqual(item.returnPoint, sampleReturnPoint)
  assert.equal(item.practice.spaceId, 'space-1')
  assert.equal(item.practice.attempts.length, 0)
  assert.equal(supplementLectureFolder(item.id), '课外/supp-1/讲义')

  const parsed = parseSupplementRecord(JSON.stringify(record), 'space-1')
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.items[0].id, 'supp-1')
})

test('bindSupplementSession activates saved item, reuses same id, and refuses conflicting rebind', () => {
  const { record: r1 } = bookmarkSupplement(createEmptySupplementRecord('space-1'), {
    id: 'supp-1',
    title: '问题一',
    question: '问题一内容',
    source: sampleSource,
    returnPoint: sampleReturnPoint,
  })
  const { record: r2 } = bookmarkSupplement(r1, {
    id: 'supp-2',
    title: '问题二',
    question: '问题二内容',
    source: { ...sampleSource, kind: 'lecture-selection', excerpt: '另一个摘录' },
    returnPoint: null,
  })

  const bound = bindSupplementSession(r2, 'supp-1', 'sess-supp-1')
  assert.equal(bound.item.status, 'active')
  assert.equal(bound.item.sessionId, 'sess-supp-1')

  // Idempotent reuse keeps the exact same sessionId.
  const reused = bindSupplementSession(bound.record, 'supp-1', 'sess-supp-1')
  assert.equal(reused.item.sessionId, 'sess-supp-1')
  assert.equal(reused.reused, true)

  // Cannot silently replace an existing session binding with another sessionId.
  assert.throws(() => bindSupplementSession(bound.record, 'supp-1', 'sess-other'), /已绑定/)

  // Cannot bind the same sessionId to a second supplement in the same space.
  assert.throws(() => bindSupplementSession(bound.record, 'supp-2', 'sess-supp-1'), /已被/)
})

test('resolve and reopen are independent and preserve sessionId and practice progress', () => {
  const { record: r1 } = bookmarkSupplement(createEmptySupplementRecord('space-1'), {
    id: 'supp-1',
    title: '问题一',
    question: '问题一内容',
    source: sampleSource,
    returnPoint: sampleReturnPoint,
  })
  const { record: r2 } = bindSupplementSession(r1, 'supp-1', 'sess-supp-1')
  const { record: r3 } = recordSupplementPractice(r2, 'supp-1', {
    requestId: '11111111-1111-4111-8111-111111111111',
    lessonId: 'supp-lesson-1',
    contentVersion: 'v1-hash',
    answer: '75%',
  })
  assert.equal(r3.items[0].practice.attempts.length, 1)

  const resolved = resolveSupplement(r3, 'supp-1', '2026-12-19T01:00:00.000Z')
  assert.equal(resolved.item.status, 'resolved')
  assert.equal(resolved.item.resolvedAt, '2026-12-19T01:00:00.000Z')
  assert.equal(resolved.item.sessionId, 'sess-supp-1')
  assert.equal(resolved.item.practice.attempts.length, 1)

  const reopened = reopenSupplement(resolved.record, 'supp-1', '2026-12-19T02:00:00.000Z')
  assert.equal(reopened.item.status, 'active')
  assert.equal(reopened.item.resolvedAt, null)
  assert.equal(reopened.item.sessionId, 'sess-supp-1')
  assert.equal(reopened.item.practice.attempts.length, 1)
})

test('checkSourceVersion detects match, changed, and unknown versions', () => {
  assert.equal(checkSourceVersion(sampleSource, 'v1-hash'), 'match')
  assert.equal(checkSourceVersion(sampleSource, 'v2-hash'), 'changed')
  assert.equal(checkSourceVersion({ ...sampleSource, version: null }, 'v2-hash'), 'unknown')
  assert.equal(checkSourceVersion(sampleSource, null), 'unknown')
})
