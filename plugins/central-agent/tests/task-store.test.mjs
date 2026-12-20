/**
 * 接缝：中枢任务存储的提交语义（task-store）。
 *
 * 证明四件事：
 * 1. mutate 只有草稿原子落盘（tmp + rename）成功后，才发布为内存状态；
 * 2. 写盘失败时 mutate reject，`read()` 仍返回最后一次成功落盘的快照（失败草稿被丢弃），
 *    且失败不污染后续写入（后续成功落盘内容不含失败草稿）；
 * 3. 持久化在途时并发 `read()` 不会看到尚未落盘的草稿；
 * 4. mutator 保持同步契约：被调用一次、返回值原样透传，失败后写入链继续可用。
 *
 * 区分清楚：**mutate resolve 表示本次修改已持久化**；bug 是“reject 之后 `read()` 仍看到
 * 失败的草稿”（旧实现先 `data = draft`、后 `await persistNow()`）。
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createTaskStore } from '../src/task-store.js'
import { createTempDir } from './helpers.mjs'

const FS_FAILURE_CODES = new Set(['EISDIR', 'EPERM', 'EEXIST', 'ENOTEMPTY', 'EACCES', 'ENOTDIR'])

test('写盘失败：mutate reject 且 read() 仍是最后一次落盘快照，失败草稿不污染后续写入', async (t) => {
  const dir = createTempDir(t, 'ca-store-fail-')
  const store = createTaskStore({ dir })
  await store.mutate((draft) => {
    draft.tasks.ok = { id: 'ok' }
  })

  // 真实写盘失败：把 rename 的目标 state.json 换成同名目录（tmp 写入成功、rename 失败）。
  const file = join(dir, 'state.json')
  rmSync(file)
  mkdirSync(file)
  await assert.rejects(
    store.mutate((draft) => {
      draft.tasks.broken = { id: 'broken' }
    }),
    (error) => FS_FAILURE_CODES.has(error?.code),
    '应抛出文件系统错误（rename 目标被目录占用）',
  )

  // 1) 失败草稿没有发布到内存：read() 仍是最后一次成功落盘的状态。
  const afterFailure = await store.read()
  assert.deepEqual(afterFailure.tasks, { ok: { id: 'ok' } }, 'reject 后 read() 不能看到失败草稿')
  // 2) 失败不留下临时文件。
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith('.tmp')),
    [],
    '写盘失败后不应残留 tmp 文件',
  )

  // 3) 移除障碍后写入成功：落盘内容只包含“最后成功状态 + 新写入”，不含失败草稿。
  rmSync(file, { recursive: true, force: true })
  await store.mutate((draft) => {
    draft.tasks.after = { id: 'after' }
  })
  const persisted = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(persisted.tasks, { ok: { id: 'ok' }, after: { id: 'after' } })
  assert.deepEqual(await store.read(), persisted, '成功提交后 read() 与磁盘一致')
})

test('持久化在途时并发 read() 只看到最后一次已落盘状态，不看到草稿', async (t) => {
  const dir = createTempDir(t, 'ca-store-race-')
  const store = createTaskStore({ dir })
  await store.mutate((draft) => {
    draft.marker = 'committed-1'
  })

  // mutator 是同步的：它一执行完，旧实现就会先发布草稿，然后才开始持久化。
  // 用 deferred 精确定位“mutator 已执行、落盘尚未完成”的窗口：此时 read() 不得看到草稿。
  let mutatorRan
  const ran = new Promise((resolve) => { mutatorRan = resolve })
  const pending = store.mutate((draft) => {
    draft.marker = 'in-flight'
    mutatorRan()
  })
  await ran
  const during = await store.read()
  assert.equal(during.marker, 'committed-1', '落盘完成前 read() 只能看到上次提交')
  await pending
  assert.equal((await store.read()).marker, 'in-flight', 'resolve 后 read() 看到已落盘状态')
})

test('mutator 同步执行一次并透传返回值；序列化失败不改变状态、不破坏后续写入链', async (t) => {
  const dir = createTempDir(t, 'ca-store-contract-')
  const store = createTaskStore({ dir })

  let calls = 0
  const returned = await store.mutate((draft) => {
    calls += 1
    draft.count = (draft.count ?? 0) + 1
    return 'mutator-result'
  })
  assert.equal(calls, 1, 'mutator 只被调用一次')
  assert.equal(returned, 'mutator-result', '返回值原样透传')
  assert.equal((await store.read()).count, 1)

  // 不可序列化草稿导致写盘失败（JSON.stringify 抛错）：状态不变。
  const circular = {}
  circular.self = circular
  await assert.rejects(store.mutate((draft) => {
    draft.bad = circular
  }))
  assert.equal((await store.read()).count, 1, '序列化失败不得污染内存状态')
  assert.equal((await store.read()).bad, undefined)

  // 失败后写入链继续可用，且从最后一次成功状态继续。
  await store.mutate((draft) => {
    draft.count += 1
  })
  assert.equal((await store.read()).count, 2)
  assert.equal((await store.read()).bad, undefined)
})
