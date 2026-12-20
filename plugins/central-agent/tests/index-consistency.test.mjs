/**
 * 接缝：索引与双链一致性校验（`createIndexConsistencyChecker`，票 23）。
 *
 * 真实 Vault 的索引格式未知，这里用与票 21 `parseMarkdownIndex` 相同的**临时约定**：
 * - 索引条目 `- [标题](路径.md) — 摘要`；路径可按维护根相对（`wiki/t/_index.md` 里写
 *   `wiki/t/a.md`）或按索引所在目录相对（写 `a.md`）；
 * - 双链 `[[目标]]` / `[[目标|别名]]` / `[[目标#标题]]`；目标是相对维护根的路径，
 *   或文章同目录下的文件名（可省略 `.md`）。
 *
 * 校验的是**写入后磁盘上的内容**：索引能否解析、受影响文章在索引中是否有可解析条目、
 * 文章里的双链能否解析。不通过时返回结构化问题，由维护编排回滚原内容。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createLiveAgentLookup } from '../src/index.js'
import { createIndexConsistencyChecker } from '../src/index-consistency.js'
import { createFileKnowledgeWriter } from '../src/knowledge-writer.js'

function createRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'ca-consistency-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'wiki', 'topic-a'), { recursive: true })
  writeFileSync(join(root, 'wiki', 'topic-a', 'a.md'), '# A\n\n原始内容。\n', 'utf8')
  writeFileSync(join(root, 'wiki', 'topic-a', 'b.md'), '# B\n\n被引用的文章。\n', 'utf8')
  writeFileSync(join(root, 'wiki', 'topic-a', '_index.md'), '- [A](a.md) — 摘要 A\n', 'utf8')
  return root
}

function checkerFor(root) {
  const writer = createFileKnowledgeWriter({ root })
  return {
    writer,
    check: createIndexConsistencyChecker({ read: (path) => writer.read(path) }),
  }
}

test('索引条目与双链均可解析时通过', async (t) => {
  const root = createRoot(t)
  const { writer, check } = checkerFor(root)
  const article = '# A\n\n已整理的内容，参见 [[b]] 与 [[wiki/topic-a/b#细节]]。\n'
  await writer.write('wiki/topic-a/a.md', article)
  await writer.write('wiki/topic-a/_index.md', '- [A 已整理](a.md) — 新摘要\n')

  const result = await check({
    changes: [
      { path: 'wiki/topic-a/a.md', kind: 'article', index: 'wiki/topic-a/_index.md' },
      { path: 'wiki/topic-a/_index.md', kind: 'index' },
    ],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.problems, [])
  assert.ok(result.checked.articles >= 1)
  assert.ok(result.checked.links >= 2, '应检查文章中的双链')
})

test('索引条目按维护根相对书写也可解析', async (t) => {
  const root = createRoot(t)
  const { writer, check } = checkerFor(root)
  await writer.write('wiki/topic-a/_index.md', '- [A](wiki/topic-a/a.md) — 根相对路径\n')

  const result = await check({
    changes: [{ path: 'wiki/topic-a/a.md', kind: 'article', index: 'wiki/topic-a/_index.md' }],
  })
  assert.equal(result.ok, true)
})

test('受影响文章在索引中没有条目时报告 index-entry-missing', async (t) => {
  const root = createRoot(t)
  const { writer, check } = checkerFor(root)
  await writer.write('wiki/topic-a/_index.md', '- [B](b.md) — 只列了另一篇\n')

  const result = await check({
    changes: [{ path: 'wiki/topic-a/a.md', kind: 'article', index: 'wiki/topic-a/_index.md' }],
  })
  assert.equal(result.ok, false)
  const problem = result.problems.find((item) => item.code === 'index-entry-missing')
  assert.ok(problem, `应报告索引条目缺失：${JSON.stringify(result.problems)}`)
  assert.equal(problem.article, 'wiki/topic-a/a.md')
  assert.equal(problem.index, 'wiki/topic-a/_index.md')
})

test('索引条目指向不存在的文件时报告 unresolved-index-link', async (t) => {
  const root = createRoot(t)
  const { writer, check } = checkerFor(root)
  await writer.write('wiki/topic-a/_index.md', '- [A](a.md)\n- [丢失](missing.md)\n')

  const result = await check({
    changes: [{ path: 'wiki/topic-a/a.md', kind: 'article', index: 'wiki/topic-a/_index.md' }],
  })
  assert.equal(result.ok, false)
  assert.ok(result.problems.some((item) => item.code === 'unresolved-index-link' && item.target === 'missing.md'))
})

test('文章中的双链指向不存在的文件时报告 unresolved-wiki-link', async (t) => {
  const root = createRoot(t)
  const { writer, check } = checkerFor(root)
  await writer.write('wiki/topic-a/a.md', '# A\n\n参见 [[不存在的文章]]。\n')

  const result = await check({ changes: [{ path: 'wiki/topic-a/a.md', kind: 'article' }] })
  assert.equal(result.ok, false)
  const problem = result.problems.find((item) => item.code === 'unresolved-wiki-link')
  assert.ok(problem)
  assert.equal(problem.target, '不存在的文章')
})

test('索引无法解析时报告 index-parse-error', async (t) => {
  const root = createRoot(t)
  const { writer, check } = checkerFor(root)
  await writer.write('wiki/topic-a/_index.md', '- [坏掉的条目\n')

  const result = await check({ changes: [{ path: 'wiki/topic-a/_index.md', kind: 'index' }] })
  assert.equal(result.ok, false)
  assert.ok(result.problems.some((item) => item.code === 'index-parse-error'))
})

test('索引与文章缺失时报告结构化问题而不是抛异常', async (t) => {
  const root = createRoot(t)
  rmSync(join(root, 'wiki', 'topic-a'), { recursive: true, force: true })
  const { check } = checkerFor(root)

  const result = await check({
    changes: [{ path: 'wiki/topic-a/a.md', kind: 'article', index: 'wiki/topic-a/_index.md' }],
  })
  assert.equal(result.ok, false)
  assert.ok(result.problems.some((item) => item.code === 'index-unreadable'))
})

// ---------------------------------------------------------------- 真实 Cordis 身份桥契约
//
// task-53：开始实施确认模块要求同步 resolver；index 必须每次动态读取宿主同步权威注册表
// `ctx.agents.get(sessionId)`（sessionController 自身 live 判定的同源数据），不能缓存旧实例。
// 这里用真实 @deepseek-ai/cordis Context/Service 验证 host.get('agents') 的访问契约、
// 实例替换、端口缺失与 get 抛错；不是源码 regex。

const CORDIS_SPECIFIER = process.env.DSH_CORDIS_ENTRY?.trim() || '@deepseek-ai/cordis'
let cordis = null
try {
  cordis = await import(CORDIS_SPECIFIER)
} catch {
  cordis = null
}
const cordisSkipReason = cordis
  ? false
  : `未安装 ${CORDIS_SPECIFIER}；设置 DSH_CORDIS_ENTRY 或 DSH_REQUIRE_CORDIS_CONTRACT=1`
const realCordisTest = cordis
  ? (name, fn) => test(name, fn)
  : (name, fn) => test(name, { skip: cordisSkipReason }, fn)

function agentFor(sessionId, label) {
  return { id: sessionId, label, session: { id: sessionId, header: { id: sessionId } } }
}

/** 真实 Cordis 服务：只实现身份桥需要的同步 get。 */
function createAgentsServicePlugin() {
  const { Service } = cordis
  return class AgentsStub extends Service {
    constructor(scope) {
      super(scope, 'agents')
      this.entries = new Map()
    }

    get(id) {
      return this.entries.get(id)
    }
  }
}

realCordisTest('真实 Cordis：身份桥每次动态读取 agents.get，替换实例立即生效且不缓存', async () => {
  const { Context } = cordis
  const ctx = new Context()
  try {
    const provider = await ctx.plugin(createAgentsServicePlugin())
    const registry = ctx.get('agents')
    assert.ok(registry && typeof registry.get === 'function', '真实 Cordis 中应能通过 get 读取 agents 服务')
    const agentA = agentFor('s1', 'A')
    const agentB = agentFor('s1', 'B')
    registry.entries.set('s1', agentA)

    const lookup = createLiveAgentLookup(ctx)
    assert.equal(lookup('s1'), agentA, '必须返回同一 live 实例')
    assert.equal(lookup('missing'), null)

    registry.entries.set('s1', agentB)
    assert.equal(lookup('s1'), agentB, '实例替换后必须读到新实例，不能缓存')
    assert.notEqual(lookup('s1'), agentA)

    // 在真实子注入 scope 内使用（与 index attach(host) 的访问方式一致）。
    let scopedLookup = null
    await ctx.plugin({
      inject: ['agents'],
      apply(scope) {
        scopedLookup = createLiveAgentLookup(scope)
      },
    })
    assert.equal(scopedLookup('s1'), agentB, '注入 scope 内的 get 访问契约必须可用')

    // get 抛错 → failclosed null（不抛出到调用方）。
    const originalGet = registry.get.bind(registry)
    registry.get = () => {
      throw new Error('registry disposed')
    }
    assert.equal(lookup('s1'), null, 'get 抛错必须 failclosed 为 null')
    registry.get = originalGet

    // 端口卸载/实例替换后旧引用不得继续提供 live 身份。
    await provider.dispose()
    assert.equal(lookup('s1'), null, 'agents 端口缺失后必须 failclosed，不能回退缓存')
  } finally {
    await ctx.fiber.dispose()
  }
})

realCordisTest('真实 Cordis：缺少 agents 服务时身份桥 failclosed', async () => {
  const { Context } = cordis
  const ctx = new Context()
  try {
    const lookup = createLiveAgentLookup(ctx)
    assert.equal(lookup('s1'), null, '缺少宿主 agents 服务时不得用缓存/异步回退')
  } finally {
    await ctx.fiber.dispose()
  }
})
