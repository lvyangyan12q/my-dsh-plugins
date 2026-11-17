/**
 * 接缝：明确维护请求后的受控知识维护（票 23）。
 *
 * 公开边界是 `CentralAgentService.requestKnowledgeMaintenance`：
 * - 只有这个显式入口会调用知识写入端口；查询/审计/总结确认/复盘确认都保持只读；
 * - 政策前置：政策不可读 → `knowledge-policy-unavailable`，不写任何文件；
 * - 写入前核对 `baseHash`，不一致 → `concurrent-edit` 冲突，不覆盖；
 * - 写入后校验索引与双链，不通过 → 回滚原内容并报告，不静默成功；
 * - 成功回传修改文件清单、前后摘要/哈希、来源引用，并发出关键事件通知。
 *
 * 所有样例都在临时目录；写入端口是真实文件实现（带调用计数），政策源用真实只读源。
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { contentHash, createFileKnowledgeWriter } from '../src/knowledge-writer.js'
import { createIndexConsistencyChecker } from '../src/index-consistency.js'
import { createVault as createVaultFixture } from './fixtures.mjs'
import { createHarness, driveToReviewed, registerKnowledgeMaintenanceAction, reopenService } from './helpers.mjs'

const POLICY_TEXT = '# 知识政策\n\n只有确认过的知识可进入 Wiki；维护必须来自明确请求。\n'
const OLD_ARTICLE = '# A\n\n原始内容，参见 [[b]]。\n'
const OLD_INDEX = '# 主题 A\n\n- [A](a.md) — 原始摘要\n'
const NEW_ARTICLE = '# A\n\n已按政策整理的内容，参见 [[b]] 与 [[wiki/topic-a/b#细节]]。\n'
const NEW_INDEX = '# 主题 A\n\n- [A 已整理](a.md) — 更新后的摘要\n'

/** 临时维护根：政策 + 主题索引 + 两篇文章。 */
function createVault(t) {
  return createVaultFixture(
    t,
    {
      'knowledge-policy.md': POLICY_TEXT,
      'wiki/topic-a/a.md': OLD_ARTICLE,
      'wiki/topic-a/b.md': '# B\n\n被引用的文章。\n',
      'wiki/topic-a/_index.md': OLD_INDEX,
    },
    { prefix: 'ca-maintenance-' },
  )
}

/** 带调用计数的真实写端口（不伪造写入结果）。 */
function createSpyWriter(root, { failWritePath = null } = {}) {
  const inner = createFileKnowledgeWriter({ root })
  const calls = { read: [], write: [] }
  return {
    root: inner.root,
    calls,
    async read(path) {
      calls.read.push(path)
      return inner.read(path)
    },
    async write(path, content) {
      calls.write.push({ path, content })
      if (failWritePath !== null && path === failWritePath) {
        return { ok: false, code: 'write-failed', path, message: `注入失败：${path}` }
      }
      return inner.write(path, content)
    },
  }
}

function hashOf(root, relative) {
  return contentHash(readFileSync(join(root, relative), 'utf8'))
}

/** 维护根文件树快照（路径 + 内容哈希），用于断言“未列明文件不改动”。 */
function treeSnapshot(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.tmp'))
    .map((entry) => {
      const path = join(entry.parentPath ?? entry.path, entry.name)
      return `${path}:${contentHash(readFileSync(path, 'utf8'))}`
    })
    .sort()
}

function validChanges(root) {
  return [
    {
      kind: 'article',
      path: 'wiki/topic-a/a.md',
      index: 'wiki/topic-a/_index.md',
      baseHash: hashOf(root, 'wiki/topic-a/a.md'),
      content: NEW_ARTICLE,
    },
    {
      kind: 'index',
      path: 'wiki/topic-a/_index.md',
      baseHash: hashOf(root, 'wiki/topic-a/_index.md'),
      content: NEW_INDEX,
    },
  ]
}

function validRequest(root, taskId, overrides = {}) {
  return {
    taskId,
    requester: 'user',
    reason: '复盘确认后整理主题 A',
    scope: { topics: ['topic-a'] },
    basis: [
      { kind: 'report', ref: 'report-1' },
      { kind: 'review', ref: 'review-1' },
    ],
    changes: validChanges(root),
    ...overrides,
  }
}

/** 经服务边界发起维护请求：先登记模拟宿主的 knowledge-maintenance 可信动作。 */
function requestMaintenance(service, h, input) {
  return service.requestKnowledgeMaintenance(registerKnowledgeMaintenanceAction(h, input))
}

/** 建立临时 Vault + 服务（知识源与写端口都指向同一临时根）。 */
async function createMaintenanceHarness(t, { withKnowledge = true, writer = null } = {}) {
  const root = createVault(t)
  const resolvedWriter = writer ?? createSpyWriter(root)
  const knowledge = withKnowledge ? { source: createFileKnowledgeSource({ root }) } : null
  const h = createHarness(t, { knowledge, knowledgeWriter: resolvedWriter })
  const task = await driveToReviewed(h)
  return { h, root, writer: resolvedWriter, task }
}

test('普通查询、审计、总结确认与复盘确认都不触发知识写入', async (t) => {
  const { h, writer, task } = await createMaintenanceHarness(t)

  await h.service.getTask(task.id)
  await h.service.listTasks()
  await h.service.recoveryPackage()
  await h.service.listNotifications({ status: 'all' })
  await h.service.getFollowups(task.id)
  await h.service.getRetrospective(task.id)
  await assert.rejects(() => h.service.confirmRetrospective(task.id, { decision: 'confirmed' }), /复盘/)
  await h.accept(task.id, { note: '验收' })

  assert.deepEqual(writer.calls.write, [], '只读操作不得调用知识写入端口')
  assert.deepEqual(writer.calls.read, [], '只读操作不得调用知识写入端口')
})

test('政策不可读时拒绝维护并返回 knowledge-policy-unavailable，零写入', async (t) => {
  const { h, root, writer, task } = await createMaintenanceHarness(t, { withKnowledge: false })
  const before = treeSnapshot(root)

  await assert.rejects(
    () => requestMaintenance(h.service, h, validRequest(root, task.id)),
    (error) => {
      assert.equal(error.code, 'knowledge-policy-unavailable')
      assert.equal(error.status, 409)
      return true
    },
  )
  assert.deepEqual(writer.calls.write, [])
  assert.deepEqual(treeSnapshot(root), before, '政策不可读时不得写任何文件')

  const failures = await h.service.listNotifications({ taskId: task.id, type: 'failure' })
  assert.ok(
    failures.some((item) => item.kind === 'knowledge-policy-unavailable'),
    '政策不可读应产生可查的关键事件通知',
  )
  const records = JSON.parse(readFileSync(h.store.file, 'utf8')).knowledgeMaintenance ?? {}
  assert.equal(Object.values(records)[0]?.status, 'rejected', '维护请求本身应留痕（不含文件写入）')
})

test('明确维护请求：只写列明对象，回传前后哈希/摘要与来源引用，并发出就绪通知', async (t) => {
  const { h, root, writer, task } = await createMaintenanceHarness(t)
  const before = treeSnapshot(root)
  const request = validRequest(root, task.id)

  const result = await requestMaintenance(h.service, h, request)

  assert.equal(result.outcome, 'applied')
  const record = result.maintenance
  assert.equal(record.status, 'applied')
  assert.equal(record.taskId, task.id)
  // 请求者来自可信用户动作的 actor（不是调用方自报的 requester）。
  assert.equal(record.requester, 'user:test')
  assert.equal(record.source.kind, 'user-action')
  assert.match(record.source.actionId, /^maintenance-action-/)
  assert.equal(record.source.actor, 'user:test')
  assert.equal(record.policy.path, join(root, 'knowledge-policy.md'))
  assert.deepEqual(record.basis, request.basis)
  assert.deepEqual(record.scope.topics, ['topic-a'])
  assert.deepEqual(record.modifiedFiles, ['wiki/topic-a/a.md', 'wiki/topic-a/_index.md'])

  const article = record.changes.find((change) => change.path === 'wiki/topic-a/a.md')
  assert.equal(article.beforeHash, request.changes[0].baseHash)
  assert.equal(article.afterHash, contentHash(NEW_ARTICLE))
  assert.match(article.beforeSummary, /原始内容/)
  assert.match(article.afterSummary, /已按政策整理/)
  assert.equal(article.bytesBefore, Buffer.byteLength(OLD_ARTICLE, 'utf8'))
  assert.equal(article.bytesAfter, Buffer.byteLength(NEW_ARTICLE, 'utf8'))
  const index = record.changes.find((change) => change.path === 'wiki/topic-a/_index.md')
  assert.match(index.afterSummary, /更新后的摘要/)

  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), NEW_ARTICLE)
  assert.equal(readFileSync(join(root, 'wiki/topic-a/_index.md'), 'utf8'), NEW_INDEX)

  // 只写列明对象：其余文件（政策、b.md）保持不变。
  const after = treeSnapshot(root)
  const changed = after.filter((line) => !before.includes(line))
  assert.equal(changed.length, 2, `实际改动文件应恰好是列明的两个：${JSON.stringify(changed)}`)

  const persisted = JSON.parse(readFileSync(h.store.file, 'utf8')).knowledgeMaintenance[record.id]
  assert.equal(persisted.status, 'applied')

  const notifications = await h.service.listNotifications({ taskId: task.id, type: 'delivery' })
  const applied = notifications.find((item) => item.kind === 'knowledge-maintenance-applied')
  assert.ok(applied, '维护成功应产生交付类关键事件通知')
  const listed = await h.service.listKnowledgeMaintenance(task.id)
  assert.equal(listed[0].id, record.id)
})

test('写入前发现并发编辑：返回 concurrent-edit 冲突，不覆盖任何目标', async (t) => {
  const { h, root, writer, task } = await createMaintenanceHarness(t)
  const request = validRequest(root, task.id)
  // 请求准备后，用户手动改了文章内容（模拟并发编辑）。
  writeFileSync(join(root, 'wiki/topic-a/a.md'), '# A\n\n用户刚改的内容。\n', 'utf8')

  await assert.rejects(
    () => requestMaintenance(h.service, h, request),
    (error) => {
      assert.equal(error.code, 'concurrent-edit')
      assert.equal(error.status, 409)
      assert.equal(error.details.conflicts.length, 1)
      assert.equal(error.details.conflicts[0].path, 'wiki/topic-a/a.md')
      assert.equal(error.details.conflicts[0].expectedHash, request.changes[0].baseHash)
      assert.equal(error.details.conflicts[0].actualHash, contentHash('# A\n\n用户刚改的内容。\n'))
      return true
    },
  )
  assert.deepEqual(writer.calls.write, [], '冲突时不得写入任何文件')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), '# A\n\n用户刚改的内容。\n')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/_index.md'), 'utf8'), OLD_INDEX)

  const decisions = await h.service.listNotifications({ taskId: task.id, type: 'decision' })
  assert.ok(decisions.some((item) => item.kind === 'knowledge-maintenance-conflict'), '冲突应产生决策类通知')

  // 重新读取后更新 baseHash 再请求 → 成功（“需重新读取后再写”）。
  request.changes[0].baseHash = hashOf(root, 'wiki/topic-a/a.md')
  const retried = await requestMaintenance(h.service, h, request)
  assert.equal(retried.outcome, 'applied')
})

test('越界路径拒绝：维护根之外的路径不读不写', async (t) => {
  const { h, root, writer, task } = await createMaintenanceHarness(t)
  const outside = join(root, '..', `outside-${Date.now()}.md`)
  writeFileSync(outside, '# 根外文件\n', 'utf8')
  t.after(() => rmSync(outside, { force: true }))
  const request = validRequest(root, task.id)
  request.changes[0] = {
    ...request.changes[0],
    path: '../outside.md',
    baseHash: contentHash('# 根外文件\n'),
  }

  await assert.rejects(
    () => requestMaintenance(h.service, h, request),
    (error) => {
      assert.equal(error.code, 'knowledge-path-outside-root')
      assert.equal(error.status, 422)
      return true
    },
  )
  assert.deepEqual(writer.calls.write, [])
  assert.equal(readFileSync(outside, 'utf8'), '# 根外文件\n')
})

test('维护只更新已存在对象：目标缺失时拒绝，不新建文件', async (t) => {
  const { h, root, writer, task } = await createMaintenanceHarness(t)
  const request = validRequest(root, task.id)
  request.changes[0] = {
    ...request.changes[0],
    path: 'wiki/topic-a/new-article.md',
    baseHash: '0'.repeat(64),
  }

  await assert.rejects(
    () => requestMaintenance(h.service, h, request),
    (error) => {
      assert.equal(error.code, 'knowledge-target-missing')
      assert.equal(error.status, 422)
      return true
    },
  )
  assert.deepEqual(writer.calls.write, [])
  assert.throws(() => readFileSync(join(root, 'wiki/topic-a/new-article.md'), 'utf8'), /ENOENT/)
})

test('请求形状不完整时拒绝且不写：缺依据引用、空内容、缺 baseHash', async (t) => {
  const { h, root, writer, task } = await createMaintenanceHarness(t)
  const base = validRequest(root, task.id)

  const cases = [
    [{ basis: [] }, 'knowledge-maintenance-basis-required'],
    [{ scope: { topics: [] } }, 'knowledge-maintenance-scope-required'],
    [{ changes: [] }, 'knowledge-maintenance-changes-required'],
    [{ changes: [{ ...base.changes[0], content: '' }] }, 'knowledge-maintenance-content-required'],
    [{ changes: [{ ...base.changes[0], baseHash: undefined }] }, 'knowledge-maintenance-base-hash-required'],
    [{ changes: [{ ...base.changes[0], index: undefined }] }, 'knowledge-maintenance-index-reference-required'],
  ]
  for (const [patch, code] of cases) {
    await assert.rejects(
      () => requestMaintenance(h.service, h, { ...base, ...patch }),
      (error) => {
        assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}: ${error.message}`)
        return true
      },
    )
  }
  assert.deepEqual(writer.calls.write, [])
  assert.deepEqual(writer.calls.read, [], '形状校验失败不应触碰写入端口')

  await assert.rejects(
    () => requestMaintenance(h.service, h, { ...base, taskId: 'task-missing' }),
    (error) => {
      assert.equal(error.code, 'task-not-found')
      assert.equal(error.status, 404)
      return true
    },
  )
})

test('一致性校验失败：报告问题并回滚原内容，不静默成功', async (t) => {
  const failingChecker = async () => ({
    ok: false,
    problems: [{ code: 'index-entry-missing', index: 'wiki/topic-a/_index.md', article: 'wiki/topic-a/a.md' }],
    checked: { indexes: 1, articles: 1, entries: 1, links: 0 },
  })
  const { h, root, task } = await createMaintenanceHarness(t)
  const writer = createSpyWriter(root)
  const service = h.makeService({
    knowledgeWriter: writer,
    knowledge: { source: createFileKnowledgeSource({ root }) },
    knowledgeMaintenanceChecker: failingChecker,
  })

  const outcome = await requestMaintenance(service, h, validRequest(root, task.id))
  assert.equal(outcome.outcome, 'inconsistent')
  assert.equal(outcome.maintenance.status, 'inconsistent')
  assert.equal(outcome.maintenance.restored, true)
  assert.equal(outcome.maintenance.problems[0].code, 'index-entry-missing')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), OLD_ARTICLE, '不一致时必须保留原内容')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/_index.md'), 'utf8'), OLD_INDEX)

  const decisions = await service.listNotifications({ taskId: task.id, type: 'decision' })
  assert.ok(decisions.some((item) => item.kind === 'knowledge-maintenance-inconsistent'))
})

test('默认校验器拦截“索引条目指向缺失文件”的请求：回滚并报告缺口', async (t) => {
  const { h, root, task } = await createMaintenanceHarness(t)
  const writer = createSpyWriter(root)
  const service = h.makeService({
    knowledgeWriter: writer,
    knowledge: { source: createFileKnowledgeSource({ root }) },
  })
  const brokenIndex = '# 主题 A\n\n- [丢失](missing.md) — 指向不存在的文章\n'
  const request = validRequest(root, task.id)
  request.changes = [
    {
      kind: 'article',
      path: 'wiki/topic-a/a.md',
      index: 'wiki/topic-a/_index.md',
      baseHash: hashOf(root, 'wiki/topic-a/a.md'),
      content: '# A\n\n第二次整理。\n',
    },
    {
      kind: 'index',
      path: 'wiki/topic-a/_index.md',
      baseHash: hashOf(root, 'wiki/topic-a/_index.md'),
      content: brokenIndex,
    },
  ]

  const result = await requestMaintenance(service, h, request)
  assert.equal(result.outcome, 'inconsistent')
  assert.ok(result.maintenance.problems.some((item) => item.code === 'unresolved-index-link'))
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), OLD_ARTICLE, '文章应回滚到请求前内容')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/_index.md'), 'utf8'), OLD_INDEX, '索引应回滚到请求前内容')
})

test('写入端口失败：回滚已写文件并报告失败，产生失败通知', async (t) => {
  const { h, root, task } = await createMaintenanceHarness(t)
  // 索引写入失败；文章先写成功，随后应被回滚。
  const writer = createSpyWriter(root, { failWritePath: 'wiki/topic-a/_index.md' })
  const service = h.makeService({
    knowledgeWriter: writer,
    knowledge: { source: createFileKnowledgeSource({ root }) },
    knowledgeMaintenanceChecker: createIndexConsistencyChecker({ read: (path) => writer.read(path) }),
  })

  const outcome = await requestMaintenance(service, h, validRequest(root, task.id))
  assert.equal(outcome.outcome, 'failed')
  assert.equal(outcome.maintenance.status, 'failed')
  assert.equal(outcome.maintenance.error.code, 'knowledge-write-failed')
  assert.equal(outcome.maintenance.restored, true, '已写文件应回滚')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), OLD_ARTICLE)
  assert.equal(readFileSync(join(root, 'wiki/topic-a/_index.md'), 'utf8'), OLD_INDEX)

  const failures = await service.listNotifications({ taskId: task.id, type: 'failure' })
  assert.ok(failures.some((item) => item.kind === 'knowledge-maintenance-failed'))
})

test('维护来源必须是可信用户动作：未注入 resolver 或动作未注册一律 403，且零写入', async (t) => {
  const { h, root, writer, task } = await createMaintenanceHarness(t)
  const before = treeSnapshot(root)

  // 1) 有 resolver，但动作未注册（调用方自报 requester/actionId 无效）。
  await assert.rejects(
    () => h.service.requestKnowledgeMaintenance({ ...validRequest(root, task.id), actionId: 'forged-maintenance' }),
    (error) => {
      assert.equal(error.code, 'knowledge-maintenance-source-untrusted')
      assert.equal(error.status, 403)
      assert.match(error.details.reason, /unknown-action|not-trusted/)
      return true
    },
  )
  // 2) 完全没有 resolver（宿主未提供用户动作注册表）。
  const bare = reopenService(h, {
    userActionResolver: null,
    knowledgeWriter: writer,
    knowledge: { source: createFileKnowledgeSource({ root }) },
  })
  await assert.rejects(
    () => bare.requestKnowledgeMaintenance({ ...validRequest(root, task.id), actionId: 'forged-maintenance' }),
    (error) => {
      assert.equal(error.code, 'knowledge-maintenance-source-untrusted')
      assert.equal(error.details.reason, 'resolver-missing')
      return true
    },
  )
  await assert.rejects(() => bare.requestKnowledgeMaintenance(validRequest(root, task.id)), (error) => {
    assert.equal(error.code, 'knowledge-maintenance-source-untrusted')
    assert.equal(error.details.reason, 'action-id-missing')
    return true
  })

  // 零写入、零维护记录：来源校验失败发生在政策读取与写入端口之前。
  assert.deepEqual(writer.calls.write, [], '来源不可信时不得调用写入端口')
  assert.deepEqual(writer.calls.read, [], '来源不可信时不得读取维护目标')
  assert.deepEqual(treeSnapshot(root), before, '拒绝时不得改动任何文件')
  const persisted = JSON.parse(readFileSync(h.store.file, 'utf8')).knowledgeMaintenance ?? {}
  assert.deepEqual(persisted, {}, '拒绝时不得留下维护记录')
})
