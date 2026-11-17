/**
 * 接缝：知识复用验证 / 效果记录的 HTTP 路由（票 24）——薄适配，
 * 不接触真实 Vault（临时目录 + fake 注册表）。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { contentHash, createFileKnowledgeWriter } from '../src/knowledge-writer.js'
import { registerRoutes } from '../src/routes.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'
import { createHarness } from './helpers.mjs'

const OLD_ARTICLE = '# 文章 A\n\n原始经验。\n'
const NEW_ARTICLE = '# 文章 A\n\n整理后经验。\n'

function createVault(t) {
  const root = mkdtempSync(join(tmpdir(), 'ca-reuse-routes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'wiki', 'topic-a'), { recursive: true })
  mkdirSync(join(root, 'wiki', 'topic-b'), { recursive: true })
  writeFileSync(join(root, 'knowledge-policy.md'), '# 知识政策\n\n维护必须有明确请求。\n', 'utf8')
  writeFileSync(
    join(root, 'wiki', '_master-index.md'),
    [
      '# 主索引',
      '',
      '## 全局',
      '- [主题 A](wiki/topic-a/_index.md) — 经验',
      '- [主题 B](wiki/topic-b/_index.md) — 无关经验',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(join(root, 'wiki', 'topic-a', '_index.md'), '# 主题 A\n\n- [文章 A](wiki/topic-a/a.md) — 经验\n', 'utf8')
  writeFileSync(join(root, 'wiki', 'topic-a', 'a.md'), OLD_ARTICLE, 'utf8')
  writeFileSync(join(root, 'wiki', 'topic-b', '_index.md'), '# 主题 B\n\n- [文章 B](wiki/topic-b/b.md) — 无关\n', 'utf8')
  writeFileSync(join(root, 'wiki', 'topic-b', 'b.md'), '# 文章 B\n\n无关经验。\n', 'utf8')
  return root
}

function requestFor(root, taskId) {
  return {
    taskId,
    requester: 'user',
    scope: { topics: ['topic-a'] },
    basis: [{ kind: 'retrospective', ref: 'retro-1' }],
    changes: [
      {
        kind: 'article',
        path: 'wiki/topic-a/a.md',
        index: 'wiki/topic-a/_index.md',
        baseHash: contentHash(OLD_ARTICLE),
        content: NEW_ARTICLE,
      },
    ],
  }
}

async function setup(t) {
  const root = createVault(t)
  const h = createHarness(t, {
    knowledge: { source: createFileKnowledgeSource({ root }), topic: 'topic-a' },
    knowledgeWriter: createFileKnowledgeWriter({ root }),
  })
  const submitted = await h.service.submit({ workspace: h.workspace, description: '维护来源任务' })
  const task = await h.service.getTask(submitted.task.id)
  const applied = await h.service.requestKnowledgeMaintenance(requestFor(root, task.id))
  assert.equal(applied.outcome, 'applied')
  const registry = createFakeFetchRegistry()
  registerRoutes(registry, h.service)
  return { root, h, task, maintenance: applied.maintenance, registry }
}

test('GET 复用查询返回文件 → 任务/尝试/时间映射；缺查询目标 400、未知目标 404', async (t) => {
  const { h, task, maintenance, registry } = await setup(t)
  const later = await h.service.submit({ workspace: h.workspace, description: '后续任务' })
  assert.equal(later.outcome, 'dispatched')

  const response = await registry.invoke(
    'GET',
    `/api/central-agent/knowledge-reuse?taskId=${task.id}&maintenanceId=${maintenance.id}`,
  )
  assert.equal(response.status, 200)
  const { reuse } = await response.json()
  assert.equal(reuse.maintenance.id, maintenance.id)
  assert.equal(reuse.claims.reuseVerified, true)
  assert.equal(reuse.references['wiki/topic-a/a.md'][0].taskId, later.task.id)

  const missing = await registry.invoke('GET', '/api/central-agent/knowledge-reuse')
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).code, 'knowledge-reuse-target-required')

  const unknownTask = await registry.invoke('GET', '/api/central-agent/knowledge-reuse?taskId=task-missing')
  assert.equal(unknownTask.status, 404)
  assert.equal((await unknownTask.json()).code, 'task-not-found')

  const unknownMaintenance = await registry.invoke(
    'GET',
    `/api/central-agent/knowledge-reuse?maintenanceId=maintenance-missing`,
  )
  assert.equal(unknownMaintenance.status, 404)
  assert.equal((await unknownMaintenance.json()).code, 'knowledge-maintenance-not-found')
})

test('POST 效果标注写入任务事实；GET 查询效果；无证据 422', async (t) => {
  const { h, task, registry } = await setup(t)
  const later = await h.service.submit({ workspace: h.workspace, description: '后续任务' })
  const before = await h.service.getTask(later.task.id)

  const shaped = await registry.invoke('POST', '/api/central-agent/knowledge-effect', {
    taskId: later.task.id,
    outcome: 'reduced-omission',
  })
  assert.equal(shaped.status, 422)
  assert.equal((await shaped.json()).code, 'knowledge-effect-evidence-required')

  const recorded = await registry.invoke('POST', '/api/central-agent/knowledge-effect', {
    taskId: later.task.id,
    by: 'reviewer',
    source: 'review',
    outcome: 'reduced-omission',
    corrected: false,
    evidence: ['review:review-1'],
    note: '同类遗漏未再出现',
  })
  assert.equal(recorded.status, 200)
  const body = await recorded.json()
  assert.equal(body.effect.outcome, 'reduced-omission')
  assert.equal(body.effect.source, 'review')
  assert.equal(body.task.status, before.status)

  const fetched = await registry.invoke('GET', `/api/central-agent/knowledge-effect?taskId=${later.task.id}`)
  assert.equal(fetched.status, 200)
  const { effect } = await fetched.json()
  assert.equal(effect.evaluated, true)
  assert.equal(effect.latest.id, body.effect.id)

  const badQuery = await registry.invoke('GET', '/api/central-agent/knowledge-effect')
  assert.equal(badQuery.status, 400)
  assert.equal((await badQuery.json()).code, 'task-id-required')

  const started = await h.service.getTask(task.id)
  assert.equal(started.knowledgeEffect.records.length, 0)
})

test('POST 复用提醒：维护后 N 个任务均未引用时返回 decision 通知', async (t) => {
  const { h, task, maintenance, registry } = await setup(t)
  for (let index = 0; index < 3; index += 1) {
    await h.service.submit({ workspace: h.workspace, description: `无关任务 ${index}`, topic: 'topic-b' })
  }

  const response = await registry.invoke('POST', '/api/central-agent/knowledge-reuse-check', {
    taskId: task.id,
    maintenanceId: maintenance.id,
    threshold: 3,
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.verification.claims.reuseVerified, false)
  assert.equal(body.notification.kind, 'knowledge-reuse-not-observed')
  const decisions = await h.service.listNotifications({ taskId: task.id, type: 'decision' })
  assert.ok(decisions.some((item) => item.kind === 'knowledge-reuse-not-observed'))
})
