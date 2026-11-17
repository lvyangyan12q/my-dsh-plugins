/**
 * 接缝：知识源端口（`createFileKnowledgeSource`）——用临时目录里的样例 Vault
 * 验证按需读取、来源路径、缺失缺口与只读。不接触真实 Vault。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { createFakeClock } from './helpers.mjs'

const POLICY_TEXT = '# 知识政策\n\n只允许引用已确认的知识；不得把推测写成约束。\n'
const MASTER_INDEX_TEXT = [
  '# 主索引',
  '',
  '## 全局',
  '- [项目约束](wiki/project-constraints/_index.md) — 通用项目约束入口',
  '',
].join('\n')
const TOPIC_INDEX_TEXT = [
  '# 项目约束',
  '',
  '## 项目：demo',
  '- [代码约定](wiki/project-constraints/conventions.md) — 禁止直接修改生成物',
  '',
].join('\n')
const ARTICLE_TEXT = '# 代码约定\n\n禁止直接修改生成物；生成物由构建命令产出。\n'

/** 建立最小样例 Vault（只含政策、主索引、一个主题索引与一篇文章）。 */
function createVault(t, { policy = true, master = true, topic = true, article = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ca-knowledge-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'wiki', 'project-constraints'), { recursive: true })
  if (policy) writeFileSync(join(root, 'knowledge-policy.md'), POLICY_TEXT, 'utf8')
  if (master) writeFileSync(join(root, 'wiki', '_master-index.md'), MASTER_INDEX_TEXT, 'utf8')
  if (topic) writeFileSync(join(root, 'wiki', 'project-constraints', '_index.md'), TOPIC_INDEX_TEXT, 'utf8')
  if (article) writeFileSync(join(root, 'wiki', 'project-constraints', 'conventions.md'), ARTICLE_TEXT, 'utf8')
  return root
}

test('按路径读取政策、主索引、主题索引与文章，并记录真实路径与读取时间', async (t) => {
  const root = createVault(t)
  const clock = createFakeClock()
  const source = createFileKnowledgeSource({ root, clock })

  const policy = await source.readPolicy()
  assert.equal(policy.ok, true)
  assert.equal(policy.path, join(root, 'knowledge-policy.md'))
  assert.equal(policy.content, POLICY_TEXT)
  assert.equal(policy.readAt, '2026-01-01T00:00:00.000Z')

  const master = await source.readMasterIndex()
  assert.equal(master.ok, true)
  assert.equal(master.path, join(root, 'wiki', '_master-index.md'))
  assert.equal(master.readAt, '2026-01-01T00:00:01.000Z')

  const topic = await source.readTopicIndex({ topic: 'project-constraints', path: 'wiki/project-constraints/_index.md' })
  assert.equal(topic.ok, true)
  assert.equal(topic.path, join(root, 'wiki', 'project-constraints', '_index.md'))
  assert.equal(topic.content, TOPIC_INDEX_TEXT)

  const article = await source.readArticle('wiki/project-constraints/conventions.md')
  assert.equal(article.ok, true)
  assert.equal(article.path, join(root, 'wiki', 'project-constraints', 'conventions.md'))
  assert.equal(article.content, ARTICLE_TEXT)
  assert.equal(article.readAt, '2026-01-01T00:00:03.000Z')
})

test('政策/索引/文章缺失时返回结构化缺口码，不抛异常', async (t) => {
  const root = createVault(t, { policy: false, master: false, topic: false, article: false })
  const source = createFileKnowledgeSource({ root })

  const policy = await source.readPolicy()
  assert.equal(policy.ok, false)
  assert.equal(policy.code, 'missingPolicy')
  assert.ok(Array.isArray(policy.tried) && policy.tried.length > 0, '应记录尝试过的候选路径')
  assert.match(policy.message, /知识政策/)

  const master = await source.readMasterIndex()
  assert.equal(master.ok, false)
  assert.equal(master.code, 'missingIndex')

  const topic = await source.readTopicIndex({ topic: 'nope', path: 'wiki/nope/_index.md' })
  assert.equal(topic.ok, false)
  assert.equal(topic.code, 'missingIndex')

  const article = await source.readArticle('wiki/nope/article.md')
  assert.equal(article.ok, false)
  assert.equal(article.code, 'missingArticle')
})

test('政策候选路径按顺序探测，命中第一个可读文件', async (t) => {
  const root = createVault(t, { policy: false })
  writeFileSync(join(root, 'policy.md'), POLICY_TEXT, 'utf8')
  const source = createFileKnowledgeSource({
    root,
    policyPaths: ['knowledge-policy.md', 'policy.md'],
  })

  const policy = await source.readPolicy()
  assert.equal(policy.ok, true)
  assert.equal(policy.path, join(root, 'policy.md'))
  assert.deepEqual(policy.tried, [join(root, 'knowledge-policy.md'), join(root, 'policy.md')])
})

test('列目录只返回元数据，不读取文件内容', async (t) => {
  const root = createVault(t)
  const source = createFileKnowledgeSource({ root })

  const listed = await source.listDirectory('wiki')
  assert.equal(listed.ok, true)
  const names = listed.entries.map((entry) => entry.name).sort()
  assert.deepEqual(names, ['_master-index.md', 'project-constraints'])
  const topicDir = listed.entries.find((entry) => entry.name === 'project-constraints')
  assert.equal(topicDir.type, 'directory')
})

test('路径越界（../ 或绝对路径逃逸）不读取根外文件', async (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'ca-knowledge-parent-'))
  const root = join(parent, 'vault')
  mkdirSync(root)
  writeFileSync(join(parent, 'outside.md'), '# 外部机密\n', 'utf8')
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const source = createFileKnowledgeSource({ root })

  const escaped = await source.readArticle('../outside.md')
  assert.equal(escaped.ok, false)
  assert.equal(escaped.code, 'missingArticle')

  const listed = await source.listDirectory('../')
  assert.equal(listed.ok, false)
})

test('读取不写入 Vault：文件内容、mtime 与目录清单在读取前后一致', async (t) => {
  const root = createVault(t)
  const snapshot = () =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .map((entry) => {
        const path = join(entry.parentPath ?? entry.path, entry.name)
        if (!entry.isFile()) return `${entry.name}:dir`
        return `${path}:${statSync(path).mtimeMs}:${readFileSync(path, 'utf8')}`
      })
      .sort()
      .join('\n')
  const before = snapshot()

  const source = createFileKnowledgeSource({ root })
  await source.readPolicy()
  await source.readMasterIndex()
  await source.readTopicIndex({ topic: 'project-constraints', path: 'wiki/project-constraints/_index.md' })
  await source.readArticle('wiki/project-constraints/conventions.md')
  await source.listDirectory('wiki')

  assert.equal(snapshot(), before, '读取路径不得创建、修改或删除任何文件')
})

test('根目录配置非法时在构造期显式失败', () => {
  assert.throws(() => createFileKnowledgeSource(), /根目录/)
  assert.throws(() => createFileKnowledgeSource({ root: '  ' }), /根目录/)
})
