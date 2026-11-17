/**
 * 接缝：按「集成目标」串行化执行（票 15，纯模块）。
 *
 * 同一目标的合并/验证必须排队、不并发；不同目标互不阻塞；
 * 前一个任务失败不能让后续任务永久卡住或乱序。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSerialQueue, integrationTargetKey } from '../src/integration-queue.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('同一集成目标串行：前一个完成后才开始下一个，顺序与入队一致', async () => {
  const queue = createSerialQueue()
  const order = []
  let active = 0
  let maxActive = 0
  const gate = deferred()

  const run = (name) =>
    queue.run('repo#main', async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      order.push(`start:${name}`)
      if (name === 'a') await gate.promise
      order.push(`end:${name}`)
      active -= 1
    })

  const first = run('a')
  const second = run('b')
  const third = run('c')
  // 只让第一个真正开始，后续必须排队等待。
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(order, ['start:a'])
  assert.equal(active, 1)
  gate.resolve()
  await Promise.all([first, second, third])

  assert.equal(maxActive, 1, '同一目标不得并发执行')
  assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c'])
})

test('不同集成目标互不阻塞，可以并行执行', async () => {
  const queue = createSerialQueue()
  const gate = deferred()
  const events = []
  const first = queue.run('repo#main', async () => {
    events.push('main:start')
    await gate.promise
    events.push('main:end')
  })
  const second = queue.run('repo#release', async () => {
    events.push('release:start')
    events.push('release:end')
  })
  await second
  assert.deepEqual(events, ['main:start', 'release:start', 'release:end'])
  gate.resolve()
  await first
})

test('前一个任务抛错不阻塞后续任务，错误只回传给对应调用方', async () => {
  const queue = createSerialQueue()
  const completed = []
  const failed = queue.run('repo#main', async () => {
    throw new Error('boom')
  })
  const next = queue.run('repo#main', async () => {
    completed.push('next')
  })
  await assert.rejects(failed, /boom/)
  await next
  assert.deepEqual(completed, ['next'])
})

test('目标键规范化：仓库路径分隔符差异视为同一目标，分支不同即不同目标', (t) => {
  const a = integrationTargetKey({ repoPath: 'F:\\Repo\\Demo', branch: 'main' })
  const b = integrationTargetKey({ repoPath: 'F:/Repo/Demo/', branch: 'main' })
  const otherBranch = integrationTargetKey({ repoPath: 'F:\\Repo\\Demo', branch: 'release' })
  assert.equal(a, b)
  assert.notEqual(a, otherBranch)
  if (process.platform === 'win32') {
    assert.equal(a, integrationTargetKey({ repoPath: 'f:/repo/demo', branch: 'main' }), 'Windows 路径大小写不敏感')
  } else {
    t.diagnostic('非 Windows 平台：路径大小写敏感，不做大小写等价断言')
  }
})
