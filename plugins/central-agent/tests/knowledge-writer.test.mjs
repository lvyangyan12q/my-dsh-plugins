/**
 * 接缝：知识写入端口（`createFileKnowledgeWriter`）。
 *
 * 用临时目录验证：只按显式路径读写、路径必须落在给定根内、缺失返回结构化缺口、
 * 写入是原子的（不留下临时文件）、没有删除 API。不接触真实 Vault。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { contentHash, createFileKnowledgeWriter } from '../src/knowledge-writer.js'

/** 临时维护根 + 已存在的样例文件。 */
function createRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'ca-writer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'wiki', 'topic-a'), { recursive: true })
  writeFileSync(join(root, 'wiki', 'topic-a', 'article.md'), '# 文章\n\n原始内容。\n', 'utf8')
  return root
}

test('SHA-256 内容哈希使用已知答案（不是实现自证）', () => {
  assert.equal(
    contentHash('hello'),
    '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  )
})

test('按显式路径读取并返回内容、哈希与字节数', async (t) => {
  const root = createRoot(t)
  const writer = createFileKnowledgeWriter({ root })

  const result = await writer.read('wiki/topic-a/article.md')
  assert.equal(result.ok, true)
  assert.equal(result.path, join(root, 'wiki', 'topic-a', 'article.md'))
  assert.equal(result.content, '# 文章\n\n原始内容。\n')
  assert.equal(result.hash, contentHash(result.content))
  assert.equal(result.bytes, Buffer.byteLength(result.content, 'utf8'))
})

test('读取不存在的文件返回 missing，不抛异常', async (t) => {
  const writer = createFileKnowledgeWriter({ root: createRoot(t) })
  const missing = await writer.read('wiki/topic-a/nope.md')
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'missing')
  assert.equal(missing.path, join(writer.root, 'wiki', 'topic-a', 'nope.md'))
})

test('写入只作用于显式路径并原子替换，不留下临时文件', async (t) => {
  const root = createRoot(t)
  const writer = createFileKnowledgeWriter({ root })
  const next = '# 文章\n\n已整理的新内容。\n'

  const written = await writer.write('wiki/topic-a/article.md', next)
  assert.equal(written.ok, true)
  assert.equal(written.hash, contentHash(next))
  assert.equal(written.bytes, Buffer.byteLength(next, 'utf8'))
  assert.equal(readFileSync(join(root, 'wiki', 'topic-a', 'article.md'), 'utf8'), next)

  const files = readdirSync(join(root, 'wiki', 'topic-a'))
  assert.deepEqual(files, ['article.md'], '写入后不应残留临时文件')
  assert.equal(readdirSync(root).sort().join(','), 'wiki', '写入不应创建额外目录')
})

test('越界路径拒绝读写：../ 逃逸与根外绝对路径', async (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'ca-writer-parent-'))
  const root = join(parent, 'vault')
  mkdirSync(join(root, 'wiki'), { recursive: true })
  writeFileSync(join(parent, 'outside.md'), '# 根外文件\n', 'utf8')
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const writer = createFileKnowledgeWriter({ root })

  const readEscape = await writer.read('../outside.md')
  assert.equal(readEscape.ok, false)
  assert.equal(readEscape.code, 'outside-root')

  const writeEscape = await writer.write('../outside.md', '篡改')
  assert.equal(writeEscape.ok, false)
  assert.equal(writeEscape.code, 'outside-root')
  assert.equal(readFileSync(join(parent, 'outside.md'), 'utf8'), '# 根外文件\n', '根外文件不得被改写')

  const absoluteOutside = await writer.read(join(parent, 'outside.md'))
  assert.equal(absoluteOutside.ok, false)
  assert.equal(absoluteOutside.code, 'outside-root')

  const absoluteInside = await writer.read(join(root, 'wiki'))
  assert.notEqual(absoluteInside.code, 'outside-root', '根内绝对路径允许（解析仍限制在根内）')
})

test('端口没有删除 API，不提供删除/改名动作', () => {
  const writer = createFileKnowledgeWriter({ root: createRoot({ after: () => {} }) })
  for (const name of ['delete', 'remove', 'unlink', 'rename', 'mkdir']) {
    assert.equal(typeof writer[name], 'undefined', `写端口不应暴露 ${name}（不删除文件/不建目录）`)
  }
})

test('根目录配置非法时在构造期显式失败', () => {
  assert.throws(() => createFileKnowledgeWriter(), /根目录/)
  assert.throws(() => createFileKnowledgeWriter({ root: '  ' }), /根目录/)
})
