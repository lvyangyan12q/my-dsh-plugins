/**
 * 接缝：分析任务派发接入知识背景包（票 21）——背景包进入任务记录与提示词输入，
 * 无知识来源时明确降级但不阻塞派发；读取不写 Vault。样例 Vault 建在临时目录。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { createHarness, promptText } from './helpers.mjs'

const BODY_MARKER = 'ARTICLE-BODY-MARKER-不得进入提示词'

/** 建立与当前工作区匹配的样例 Vault；project 取工作区目录名。 */
function createVaultFor(t, workspace) {
  const root = mkdtempSync(join(tmpdir(), 'ca-dispatch-vault-'))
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
      '## 项目：other',
      '- [other 专属经验](wiki/project-constraints/other.md) — 与当前项目无关',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(join(root, 'wiki', 'project-constraints', 'git.md'), '# 提交约定\n\n一次提交只做一件事。\n', 'utf8')
  writeFileSync(
    join(root, 'wiki', 'project-constraints', 'conventions.md'),
    `# 代码约定\n\n${BODY_MARKER}\n禁止直接修改生成物。\n`,
    'utf8',
  )
  writeFileSync(join(root, 'wiki', 'project-constraints', 'other.md'), '# other\n\n无关经验。\n', 'utf8')
  return { root, project }
}

test('未接入知识源时派发照常进行，背景包明确标注“无知识依据”', async (t) => {
  const h = createHarness(t)

  const result = await h.service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })

  assert.equal(result.outcome, 'dispatched', '知识缺失不阻塞分析任务')
  assert.equal(result.task.status, 'analysis_running')
  assert.equal(h.gateway.calls.create.length, 1)
  assert.equal(h.gateway.calls.prompt.length, 1)

  assert.ok(result.task.knowledge, '任务记录必须带背景包字段')
  assert.equal(result.task.knowledge.status, 'degraded')
  assert.equal(result.task.knowledge.degraded, true)
  assert.match(result.task.knowledge.note, /无知识依据/)
  assert.deepEqual(
    result.task.knowledge.gaps.map((gap) => gap.code),
    ['missingPolicy'],
  )

  const prompt = promptText(h.gateway.calls.prompt[0])
  assert.match(prompt, /知识背景/)
  assert.match(prompt, /无知识依据/)
  assert.match(prompt, /不得编造|不得自行修复|不得把未读到的知识/)
})

test('按索引读取的背景包进入任务记录、任务视图与提示词输入（不含文章正文）', async (t) => {
  const h = createHarness(t)
  const { root, project } = createVaultFor(t, h.workspace)
  const snapshot = () =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .map((entry) => {
        const path = join(entry.parentPath ?? entry.path, entry.name)
        return entry.isFile() ? `${path}:${statSync(path).mtimeMs}` : `${path}:dir`
      })
      .sort()
      .join('\n')
  const before = snapshot()

  const service = h.makeService({
    knowledge: {
      source: createFileKnowledgeSource({ root, clock: h.clock }),
      topic: 'project-constraints',
    },
  })
  const submitted = await service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })
  assert.equal(submitted.outcome, 'dispatched')

  assert.ok(submitted.task.knowledge, '派发时必须构建背景包')
  assert.equal(submitted.task.knowledge.status, 'grounded')
  assert.equal(submitted.task.knowledge.project, project)
  assert.equal(submitted.task.knowledge.topic, 'project-constraints')
  assert.deepEqual(
    submitted.task.knowledge.trace.map((item) => item.step),
    ['policy', 'master-index', 'topic-index', 'article', 'article'],
  )
  const titles = submitted.task.knowledge.entries.map((entry) => entry.title)
  assert.deepEqual(titles, ['提交约定', '代码约定'])
  assert.ok(
    submitted.task.knowledge.entries.every((entry) => entry.summary && entry.path && entry.readAt),
    '条目必须带引用路径、读取时间与来源摘要',
  )

  // 提示词带引用与摘要，不带文章正文；无关项目经验不进入提示词。
  const prompt = promptText(h.gateway.calls.prompt.at(-1))
  assert.match(prompt, /知识背景/)
  assert.match(prompt, /禁止直接修改生成物/)
  assert.match(prompt, new RegExp(project))
  assert.ok(!prompt.includes(BODY_MARKER), '文章正文不得进入提示词')
  assert.ok(!prompt.includes('other 专属经验'), '无关项目专属经验不得注入')

  // 背景包持久化在任务记录，任务视图与侧栏可读；正文不落盘。
  const persisted = JSON.parse(readFileSync(h.store.file, 'utf8'))
  const record = persisted.tasks[submitted.task.id]
  assert.equal(record.knowledge.status, 'grounded')
  assert.equal(record.knowledge.entries.length, 2)
  assert.ok(!readFileSync(h.store.file, 'utf8').includes(BODY_MARKER), '文章正文不得写入中枢存储')

  const view = await service.getTask(submitted.task.id)
  assert.deepEqual(view.knowledge, submitted.task.knowledge)
  const listed = await service.listTasks()
  assert.equal(listed[0].knowledgeStatus, 'grounded')

  // 读取路径不写 Vault。
  assert.equal(snapshot(), before, '知识读取不得修改临时 Vault')
})

test('知识源读取失败时降级为缺口并继续派发，不进入 needs_attention', async (t) => {
  const h = createHarness(t)
  const broken = {
    async readPolicy() {
      throw new Error('Vault 不可读')
    },
  }
  const service = h.makeService({ knowledge: { source: broken } })

  const result = await service.submit({
    workspace: h.workspace,
    description: '分析入口文件',
  })
  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.task.status, 'analysis_running')
  assert.equal(result.task.knowledge.status, 'degraded')
  assert.ok(result.task.knowledge.gaps.some((gap) => gap.code === 'parseError'))
})

test('知识源配置可注入服务：构造参数 knowledge 传入 source 与主题', async (t) => {
  const h = createHarness(t)
  const { root } = createVaultFor(t, h.workspace)
  const source = createFileKnowledgeSource({ root, clock: h.clock })
  const service = h.makeService({ knowledge: { source, topic: 'project-constraints' } })

  const result = await service.submit({ workspace: h.workspace, description: '分析入口文件' })
  assert.equal(result.outcome, 'dispatched')
  assert.equal(result.task.knowledge.status, 'grounded')
  assert.equal(result.task.knowledge.topic, 'project-constraints')
})
