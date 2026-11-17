/**
 * 接缝：最小背景包构建（`buildKnowledgeContext`）——读取顺序、来源引用、
 * 项目隔离、上限截断与缺口降级。样例 Vault 全部建在临时目录。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildKnowledgeContext, DEFAULT_KNOWLEDGE_LIMITS } from '../src/context-pack.js'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { createFakeClock } from './helpers.mjs'

const BODY_MARKER = 'ARTICLE-BODY-MARKER-不得进入背景包'
const POLICY_TEXT = '# 知识政策\n\n只引用已确认知识，不把推测写成约束。\n'

const MASTER_INDEX = [
  '# 主索引',
  '',
  '## 全局',
  '- [项目约束](wiki/project-constraints/_index.md) — 通用项目约束入口',
  '- [复盘规范](wiki/retro/_index.md) — 复盘主题入口',
  '',
].join('\n')

const TOPIC_INDEX = [
  '# 项目约束',
  '',
  '## 全局',
  '- [提交约定](wiki/project-constraints/git.md) — 一次提交只做一件事',
  '',
  '## 项目：demo',
  '- [代码约定](wiki/project-constraints/conventions.md) — 禁止直接修改生成物',
  '',
  '## 项目：other',
  '- [other 专属经验](wiki/project-constraints/other.md) — 与其他项目无关的经验',
  '',
].join('\n')

const ARTICLE_TEXT = `# 代码约定\n\n${BODY_MARKER}\n禁止直接修改生成物；生成物由构建命令产出。\n`

/** 建一个样例 Vault，返回根目录。 */
function createVault(t, { master = MASTER_INDEX, topic = TOPIC_INDEX, article = ARTICLE_TEXT } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ca-pack-vault-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'wiki', 'project-constraints'), { recursive: true })
  mkdirSync(join(root, 'wiki', 'retro'), { recursive: true })
  writeFileSync(join(root, 'knowledge-policy.md'), POLICY_TEXT, 'utf8')
  writeFileSync(join(root, 'wiki', '_master-index.md'), master, 'utf8')
  writeFileSync(join(root, 'wiki', 'project-constraints', '_index.md'), topic, 'utf8')
  writeFileSync(join(root, 'wiki', 'retro', '_index.md'), '# 复盘规范\n', 'utf8')
  if (article) {
    writeFileSync(join(root, 'wiki', 'project-constraints', 'conventions.md'), article, 'utf8')
    writeFileSync(join(root, 'wiki', 'project-constraints', 'git.md'), '# 提交约定\n\n一次提交只做一件事。\n', 'utf8')
    writeFileSync(join(root, 'wiki', 'project-constraints', 'other.md'), '# other\n\n无关经验。\n', 'utf8')
  }
  return root
}

/** 建一个名为 demo 的工作区，用于项目匹配。 */
function createWorkspace(t, name = 'demo') {
  const parent = mkdtempSync(join(tmpdir(), 'ca-pack-ws-'))
  const workspace = join(parent, name)
  mkdirSync(workspace)
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  return workspace
}

/** 记录调用顺序的 fake 知识源；未提供的响应按缺失处理。 */
function createFakeSource(responses = {}) {
  const calls = []
  const record = (name, request) => {
    calls.push({ name, request })
    return name
  }
  return {
    calls,
    async readPolicy() {
      record('readPolicy')
      return responses.policy ?? { ok: false, code: 'missingPolicy', path: null, message: '知识政策缺失' }
    },
    async readMasterIndex() {
      record('readMasterIndex')
      return responses.master ?? { ok: false, code: 'missingIndex', path: null, message: '主索引缺失' }
    },
    async readTopicIndex(request) {
      record('readTopicIndex', request)
      const response = responses.topic
      if (typeof response === 'function') return response(request)
      return response ?? { ok: false, code: 'missingIndex', path: null, message: '主题索引缺失' }
    },
    async readArticle(request) {
      record('readArticle', request)
      const response = responses.article
      if (typeof response === 'function') return response(request)
      return response ?? { ok: false, code: 'missingArticle', path: null, message: '文章缺失' }
    },
    async listDirectory() {
      record('listDirectory')
      return { ok: true, entries: [] }
    },
  }
}

test('没有知识源时降级为无知识依据，不读取任何索引', async (t) => {
  const workspace = createWorkspace(t)
  const pack = await buildKnowledgeContext({ source: null, workspace, clock: createFakeClock() })

  assert.equal(pack.status, 'degraded')
  assert.equal(pack.degraded, true)
  assert.match(pack.note, /无知识依据/)
  assert.equal(pack.policy, null)
  assert.deepEqual(pack.trace, [])
  assert.deepEqual(pack.entries, [])
  assert.deepEqual(pack.omitted, [])
  assert.equal(pack.truncated, false)
  assert.deepEqual(
    pack.gaps.map((gap) => gap.code),
    ['missingPolicy'],
    '政策不可读是当前默认缺口，必须结构化报告',
  )
})

test('政策缺失时只报告 missingPolicy，不继续读索引', async (t) => {
  const workspace = createWorkspace(t)
  const source = createFakeSource()
  const pack = await buildKnowledgeContext({ source, workspace, clock: createFakeClock() })

  assert.equal(pack.status, 'degraded')
  assert.deepEqual(
    source.calls.map((call) => call.name),
    ['readPolicy'],
    '政策未就绪时不得跳过索引直接读文章',
  )
  assert.equal(pack.gaps[0].code, 'missingPolicy')
})

test('按主索引 → 主题索引 → 文章顺序读取，并记录路径、读取时间与来源摘要', async (t) => {
  const root = createVault(t)
  const workspace = createWorkspace(t)
  const clock = createFakeClock()
  const source = createFileKnowledgeSource({ root, clock })
  const pack = await buildKnowledgeContext({ source, workspace, topic: 'project-constraints', clock })

  assert.equal(pack.status, 'grounded')
  assert.equal(pack.degraded, false)
  assert.equal(pack.note, null)
  assert.equal(pack.project, 'demo')
  assert.equal(pack.topic, 'project-constraints')

  assert.deepEqual(
    pack.trace.map((item) => item.step),
    ['policy', 'master-index', 'topic-index', 'article', 'article'],
    '读取顺序必须是政策 → 主索引 → 主题索引 → 文章',
  )
  assert.equal(pack.trace[0].path, join(root, 'knowledge-policy.md'))
  assert.equal(pack.trace[1].path, join(root, 'wiki', '_master-index.md'))
  assert.equal(pack.trace[2].path, join(root, 'wiki', 'project-constraints', '_index.md'))
  for (const item of pack.trace) {
    assert.equal(item.outcome, 'read')
    assert.match(item.readAt, /^\d{4}-\d{2}-\d{2}T/)
  }

  assert.equal(pack.policy.path, join(root, 'knowledge-policy.md'))
  assert.match(pack.policy.summary, /只引用已确认知识/)

  const convention = pack.entries.find((entry) => entry.title === '代码约定')
  assert.ok(convention, '项目约束条目应进入背景包')
  assert.equal(convention.scope, 'project')
  assert.equal(convention.project, 'demo')
  assert.equal(convention.summary, '禁止直接修改生成物')
  assert.equal(convention.path, join(root, 'wiki', 'project-constraints', 'conventions.md'))
  assert.equal(convention.sourcePath, join(root, 'wiki', 'project-constraints', '_index.md'))
  assert.equal(convention.read, true)
  assert.match(convention.readAt, /^\d{4}-\d{2}-\d{2}T/)

  // 背景包只含引用与摘要：文章正文不得进入包。
  assert.ok(!JSON.stringify(pack).includes(BODY_MARKER), '文章正文不得进入背景包')
  assert.ok(pack.entries.every((entry) => !JSON.stringify(entry).includes(BODY_MARKER)))
})

test('项目隔离：无关项目的专属经验不注入；全局偏好与项目约束分开标注', async (t) => {
  const root = createVault(t)
  const workspace = createWorkspace(t, 'demo')
  const source = createFileKnowledgeSource({ root, clock: createFakeClock() })
  const pack = await buildKnowledgeContext({ source, workspace, topic: 'project-constraints', clock: createFakeClock() })

  const titles = pack.entries.map((entry) => entry.title)
  assert.ok(titles.includes('提交约定'), '全局条目应注入')
  assert.ok(titles.includes('代码约定'), '当前项目条目应注入')
  assert.ok(!titles.includes('other 专属经验'), '无关项目专属经验不得注入')

  assert.deepEqual(pack.groups.global, ['k1'])
  assert.deepEqual(pack.groups.project, ['k2'])
  const globalEntry = pack.entries.find((entry) => entry.id === 'k1')
  const projectEntry = pack.entries.find((entry) => entry.id === 'k2')
  assert.equal(globalEntry.scope, 'global')
  assert.equal(globalEntry.project, null)
  assert.equal(projectEntry.scope, 'project')
  assert.equal(projectEntry.project, 'demo')

  const excluded = pack.omitted.find((item) => item.title === 'other 专属经验')
  assert.ok(excluded, '被项目隔离排除的条目要报告省略')
  assert.equal(excluded.reason, 'project-mismatch')
})

test('背景包设置条数与字符上限，超出时截断并报告省略项', async (t) => {
  const root = createVault(t)
  const workspace = createWorkspace(t, 'demo')
  const source = createFileKnowledgeSource({ root, clock: createFakeClock() })

  const byEntries = await buildKnowledgeContext({
    source,
    workspace,
    topic: 'project-constraints',
    limits: { ...DEFAULT_KNOWLEDGE_LIMITS, maxEntries: 1 },
    clock: createFakeClock(),
  })
  assert.equal(byEntries.status, 'grounded')
  assert.equal(byEntries.entries.length, 1)
  assert.equal(byEntries.truncated, true)
  assert.equal(byEntries.limits.maxEntries, 1)
  const entryOmitted = byEntries.omitted.find((item) => item.reason === 'entry-limit')
  assert.ok(entryOmitted, '条数超限需报告省略项')

  const byChars = await buildKnowledgeContext({
    source,
    workspace,
    topic: 'project-constraints',
    limits: { ...DEFAULT_KNOWLEDGE_LIMITS, maxChars: 5 },
    clock: createFakeClock(),
  })
  assert.equal(byChars.entries.length, 0)
  assert.equal(byChars.truncated, true)
  assert.ok(byChars.omitted.some((item) => item.reason === 'char-limit'))
})

test('主索引缺失时降级为无知识依据，不读主题索引与文章', async (t) => {
  const workspace = createWorkspace(t)
  const source = createFakeSource({
    policy: { ok: true, path: 'C:/vault/knowledge-policy.md', content: POLICY_TEXT, readAt: '2026-01-01T00:00:00.000Z' },
  })
  const pack = await buildKnowledgeContext({ source, workspace, clock: createFakeClock() })

  assert.equal(pack.status, 'degraded')
  assert.ok(pack.gaps.some((gap) => gap.code === 'missingIndex'))
  assert.deepEqual(
    source.calls.map((call) => call.name),
    ['readPolicy', 'readMasterIndex'],
  )
  assert.equal(pack.entries.length, 0)
})

test('主题索引缺失时降级并报告 missingIndex，不伪造条目', async (t) => {
  const root = createVault(t)
  const workspace = createWorkspace(t)
  const source = createFileKnowledgeSource({ root, clock: createFakeClock() })
  const pack = await buildKnowledgeContext({ source, workspace, topic: '不存在的主题', clock: createFakeClock() })

  assert.equal(pack.status, 'degraded')
  assert.ok(pack.gaps.every((gap) => gap.code === 'missingIndex'))
  assert.equal(pack.entries.length, 0)
})

test('索引列出的文章缺失时报告 missingArticle，其余条目仍可用', async (t) => {
  const root = createVault(t)
  const workspace = createWorkspace(t, 'demo')
  const source = createFileKnowledgeSource({ root, clock: createFakeClock() })

  // 删除索引指向的一篇文章，模拟“索引与文章不一致”。
  rmSync(join(root, 'wiki', 'project-constraints', 'conventions.md'))
  const packAfter = await buildKnowledgeContext({ source, workspace, topic: 'project-constraints', clock: createFakeClock() })
  const missing = packAfter.gaps.find((gap) => gap.code === 'missingArticle')
  assert.ok(missing, '文章缺失必须结构化报告')
  assert.equal(missing.path, join(root, 'wiki', 'project-constraints', 'conventions.md'))
  const entry = packAfter.entries.find((item) => item.title === '代码约定')
  assert.ok(entry, '索引条目仍保留（来自索引摘要）')
  assert.equal(entry.read, false)
  assert.equal(entry.readAt, null)
  assert.equal(packAfter.status, 'grounded')
})

test('索引解析失败时报告 parseError，不跳过索引直塞全文', async (t) => {
  const malformed = ['# 主索引', '', '- [坏链接]', '- [缺摘要](wiki/x.md) — ok', ''].join('\n')
  const root = createVault(t, { master: malformed })
  const workspace = createWorkspace(t)
  const source = createFileKnowledgeSource({ root, clock: createFakeClock() })
  const pack = await buildKnowledgeContext({ source, workspace, clock: createFakeClock() })

  assert.equal(pack.status, 'degraded')
  const gap = pack.gaps.find((item) => item.code === 'parseError')
  assert.ok(gap, '解析失败必须结构化报告')
  assert.equal(gap.path, join(root, 'wiki', '_master-index.md'))
  assert.equal(pack.entries.length, 0)
  assert.match(pack.note, /无知识依据/)
})

test('知识源读取抛错时降级为 parseError 缺口，不向派发链路抛异常', async (t) => {
  const workspace = createWorkspace(t)
  const source = createFakeSource()
  // 直接让 readPolicy 抛错，覆盖端口异常路径。
  source.readPolicy = async () => {
    throw new Error('vault 不可读')
  }
  const pack = await buildKnowledgeContext({ source, workspace, clock: createFakeClock() })

  assert.equal(pack.status, 'degraded')
  assert.ok(pack.gaps.some((gap) => gap.code === 'parseError'))
  assert.match(pack.note, /无知识依据/)
})

test('显式主题只读取匹配的主题索引，不加载无关主题', async (t) => {
  const workspace = createWorkspace(t)
  const source = createFakeSource({
    policy: { ok: true, path: 'C:/vault/knowledge-policy.md', content: POLICY_TEXT, readAt: '2026-01-01T00:00:00.000Z' },
    master: {
      ok: true,
      path: 'C:/vault/wiki/_master-index.md',
      readAt: '2026-01-01T00:00:01.000Z',
      content: [
        '# 主索引',
        '- [项目约束](wiki/project-constraints/_index.md) — 约束',
        '- [复盘规范](wiki/retro/_index.md) — 复盘',
        '',
      ].join('\n'),
    },
    topic: {
      ok: true,
      path: 'C:/vault/wiki/project-constraints/_index.md',
      readAt: '2026-01-01T00:00:02.000Z',
      content: [
        '# 项目约束',
        '## 项目：demo',
        '- [代码约定](wiki/project-constraints/conventions.md) — 禁止直接改生成物',
        '',
      ].join('\n'),
    },
    article: {
      ok: true,
      path: 'C:/vault/wiki/project-constraints/conventions.md',
      readAt: '2026-01-01T00:00:03.000Z',
      content: '# 代码约定\n\n禁止直接改生成物\n',
    },
  })
  const pack = await buildKnowledgeContext({ source, workspace, topic: 'project-constraints', clock: createFakeClock() })

  const topicCalls = source.calls.filter((call) => call.name === 'readTopicIndex')
  assert.equal(topicCalls.length, 1)
  assert.equal(topicCalls[0].request.path, 'wiki/project-constraints/_index.md')
  assert.equal(pack.status, 'grounded')
  assert.deepEqual(pack.entries.map((entry) => entry.title), ['代码约定'])
})

test('背景包默认上限是工程默认值且可配置覆盖', async (t) => {
  assert.ok(DEFAULT_KNOWLEDGE_LIMITS.maxEntries > 0)
  assert.ok(DEFAULT_KNOWLEDGE_LIMITS.maxChars > 0)
  const workspace = createWorkspace(t)
  const pack = await buildKnowledgeContext({
    source: null,
    workspace,
    limits: { maxEntries: 3, maxChars: 100 },
    clock: createFakeClock(),
  })
  assert.deepEqual(pack.limits, { ...DEFAULT_KNOWLEDGE_LIMITS, maxEntries: 3, maxChars: 100 })
})
