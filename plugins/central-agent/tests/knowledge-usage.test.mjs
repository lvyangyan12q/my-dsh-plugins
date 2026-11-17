/**
 * 接缝：分析任务派发时记录知识使用事实（票 24）。
 *
 * - 背景包读到知识条目时，任务记录保存「来源路径 + 条目标识 + 读取时间」，
 *   并记录实际读取的文件链路（政策/索引/文章）；
 * - 未使用知识时明确记录 `no-knowledge`（不是空对象、不是“成功引用”）；
 * - 派发失败（未投递成功）不伪造使用记录；
 * - 跨工作区子任务同样按自己的工作区记录使用事实。
 *
 * 样例 Vault 全在临时目录；不接触真实 Vault。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { createHarness, createTempDir } from './helpers.mjs'

/** 建立与当前工作区匹配的样例 Vault；project 取工作区目录名。 */
function createVaultFor(t, workspace) {
  const root = mkdtempSync(join(tmpdir(), 'ca-usage-vault-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const project = basename(workspace)
  mkdirSync(join(root, 'wiki', 'project-constraints'), { recursive: true })
  writeFileSync(join(root, 'knowledge-policy.md'), '# 知识政策\n\n只引用已确认知识。\n', 'utf8')
  writeFileSync(
    join(root, 'wiki', '_master-index.md'),
    ['# 主索引', '', '## 全局', '- [项目约束](wiki/project-constraints/_index.md) — 约束入口', ''].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(root, 'wiki', 'project-constraints', '_index.md'),
    [
      '# 项目约束',
      '',
      '## 全局',
      '- [提交约定](wiki/project-constraints/git.md) — 一次提交只做一件事',
      '',
      `## 项目：${project}`,
      '- [代码约定](wiki/project-constraints/conventions.md) — 禁止直接修改生成物',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(join(root, 'wiki', 'project-constraints', 'git.md'), '# 提交约定\n\n一次提交只做一件事。\n', 'utf8')
  writeFileSync(
    join(root, 'wiki', 'project-constraints', 'conventions.md'),
    '# 代码约定\n\n禁止直接修改生成物。\n',
    'utf8',
  )
  return { root, project }
}

function groundedKnowledge(root, h) {
  return { source: createFileKnowledgeSource({ root, clock: h.clock }), topic: 'project-constraints' }
}

test('背景包引用知识条目时，任务记录保存来源路径、条目标识与读取时间', async (t) => {
  const h = createHarness(t)
  const { root } = createVaultFor(t, h.workspace)
  const service = h.makeService({ knowledge: groundedKnowledge(root, h) })

  const result = await service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })
  assert.equal(result.outcome, 'dispatched')

  const usage = result.task.knowledgeUsage
  assert.ok(usage, '派发成功后必须记录知识使用事实')
  assert.equal(usage.version, 1)
  assert.equal(usage.kind, 'knowledge-usage')
  assert.equal(usage.status, 'referenced')
  assert.equal(usage.reason, null)
  assert.equal(usage.taskId, result.task.id)
  assert.equal(usage.attemptId, result.task.attempts[0].id)
  assert.equal(usage.packStatus, 'grounded')
  assert.equal(usage.degraded, false)
  assert.equal(usage.topic, 'project-constraints')
  assert.ok(usage.recordedAt, '必须记录使用事实的时间')

  // 条目：标识 + 来源路径（主题索引）+ 文章路径 + 读取时间 + 适用条件（scope/project）。
  assert.deepEqual(
    usage.entries.map((entry) => entry.title),
    ['提交约定', '代码约定'],
  )
  const [first, second] = usage.entries
  assert.equal(first.id, 'k1')
  assert.equal(first.sourcePath, join(root, 'wiki', 'project-constraints', '_index.md'))
  assert.equal(first.path, join(root, 'wiki', 'project-constraints', 'git.md'))
  assert.equal(first.readAt, result.task.knowledge.entries[0].readAt)
  assert.equal(first.scope, 'global')
  assert.equal(second.scope, 'project')
  assert.ok(second.project)

  // 读取链路：政策 / 主索引 / 主题索引 / 文章，都带路径与读取时间。
  const steps = usage.reads.map((read) => read.step)
  assert.deepEqual(steps, ['policy', 'master-index', 'topic-index', 'article', 'article'])
  assert.ok(usage.reads.every((read) => typeof read.path === 'string' && read.path !== '' && read.readAt))

  // 持久化在任务记录里，任务视图与侧栏摘要可读；正文不落盘。
  const persisted = JSON.parse(readFileSync(h.store.file, 'utf8')).tasks[result.task.id]
  assert.deepEqual(persisted.knowledgeUsage, usage)
  const view = await service.getTask(result.task.id)
  assert.deepEqual(view.knowledgeUsage, usage)
  const listed = await service.listTasks()
  assert.equal(listed[0].knowledgeUsageStatus, 'referenced')
})

test('未接入知识源时明确记录 no-knowledge，而不是空对象', async (t) => {
  const h = createHarness(t)

  const result = await h.service.submit({ workspace: h.workspace, description: '分析入口文件' })
  assert.equal(result.outcome, 'dispatched')

  const usage = result.task.knowledgeUsage
  assert.ok(usage, '未使用知识也必须留下明确的使用事实')
  assert.equal(usage.status, 'no-knowledge')
  assert.equal(usage.reason, 'knowledge-source-degraded')
  assert.deepEqual(usage.entries, [])
  assert.deepEqual(usage.reads, [])
  assert.ok(usage.gaps.some((gap) => gap.code === 'missingPolicy'))
  assert.equal(usage.packStatus, 'degraded')
  assert.equal(usage.degraded, true)

  const persisted = JSON.parse(readFileSync(h.store.file, 'utf8')).tasks[result.task.id]
  assert.equal(persisted.knowledgeUsage.status, 'no-knowledge')
  const listed = await h.service.listTasks()
  assert.equal(listed[0].knowledgeUsageStatus, 'no-knowledge')
})

test('背景包可用但没有任何条目读取成功时，记录 no-knowledge（no-read-entries）', async (t) => {
  const h = createHarness(t)
  const fakeSource = {
    async readPolicy() {
      return { ok: true, path: '/vault/knowledge-policy.md', content: '# 政策\n\n只引用确认知识。', readAt: 'T1' }
    },
    async readMasterIndex() {
      return {
        ok: true,
        path: '/vault/wiki/_master-index.md',
        content: '# 主索引\n\n- [主题](wiki/topic/_index.md) — 主题入口',
        readAt: 'T2',
      }
    },
    async readTopicIndex() {
      return {
        ok: true,
        path: '/vault/wiki/topic/_index.md',
        content: '# 主题\n\n- [缺失文章](wiki/topic/missing.md) — 索引里存在但文件缺失',
        readAt: 'T3',
      }
    },
    async readArticle() {
      return { ok: false, code: 'missingArticle', path: '/vault/wiki/topic/missing.md', message: '文章不可读' }
    },
  }
  const service = h.makeService({ knowledge: { source: fakeSource, topic: 'topic' } })

  const result = await service.submit({ workspace: h.workspace, description: '分析入口文件' })
  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.task.knowledge.status, 'grounded', '索引可读时背景包本身仍为 grounded')

  const usage = result.task.knowledgeUsage
  assert.equal(usage.status, 'no-knowledge')
  assert.equal(usage.reason, 'no-read-entries')
  assert.deepEqual(usage.entries, [])
  assert.equal(usage.unreadEntryCount, 1, '未读条目计数保留，便于解释缺口')
  assert.ok(usage.gaps.some((gap) => gap.code === 'missingArticle'))
})

test('派发失败（宿主未接纳）不记录使用事实，不假装已引用知识', async (t) => {
  const h = createHarness(t)
  const { root } = createVaultFor(t, h.workspace)
  h.gateway.behavior.promptAccepted = false
  const service = h.makeService({ knowledge: groundedKnowledge(root, h) })

  const result = await service.submit({ workspace: h.workspace, description: '分析入口文件' })
  assert.equal(result.outcome, 'attention_required')

  assert.equal(result.task.knowledgeUsage, null, '未投递成功不得记录使用事实')
  const persisted = JSON.parse(readFileSync(h.store.file, 'utf8')).tasks[result.task.id]
  assert.equal(persisted.knowledgeUsage ?? null, null)
})

test('跨工作区子任务按自己的工作区记录使用事实', async (t) => {
  const h = createHarness(t)
  const second = createTempDir(t, 'ca-usage-second-')
  const { root } = createVaultFor(t, h.workspace)
  const service = h.makeService({ knowledge: groundedKnowledge(root, h) })

  const result = await service.submit({
    workspaces: [h.workspace, second],
    description: '分析两个工作区的入口',
  })
  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.task.kind, 'cross-workspace')
  assert.equal(result.task.subtasks.length, 2)

  for (const subtask of result.task.subtasks) {
    assert.ok(subtask.knowledgeUsage, '每个子任务都必须记录自己的使用事实')
    assert.equal(subtask.knowledgeUsage.status, 'referenced')
    assert.equal(subtask.knowledgeUsage.taskId, result.task.id)
    assert.equal(subtask.knowledgeUsage.subtaskId, subtask.id)
    assert.ok(subtask.knowledgeUsage.attemptId)
    assert.ok(subtask.knowledgeUsage.entries.length > 0)
    assert.ok(subtask.knowledgeUsage.entries.every((entry) => entry.path && entry.sourcePath && entry.readAt))
  }
  // 项目隔离仍然生效：第二个工作区只拿到全局条目。
  const first = result.task.subtasks.find((subtask) => subtask.workspace.path === h.workspace)
  const other = result.task.subtasks.find((subtask) => subtask.workspace.path === second)
  assert.equal(first.knowledgeUsage.entries.length, 2)
  assert.equal(other.knowledgeUsage.entries.length, 1)
  assert.equal(other.knowledgeUsage.entries[0].scope, 'global')
})
