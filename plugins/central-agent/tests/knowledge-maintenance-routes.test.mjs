/**
 * 接缝：知识维护 HTTP 路由（票 23）——显式维护请求与记录查询的薄适配，
 * 不接触真实 Vault（临时目录 + fake 注册表）。
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { contentHash, createFileKnowledgeWriter } from '../src/knowledge-writer.js'
import { registerRoutes } from '../src/routes.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'
import { createVault as createVaultFixture } from './fixtures.mjs'
import { createHarness, driveToReviewed, registerKnowledgeMaintenanceAction } from './helpers.mjs'

const OLD_ARTICLE = '# A\n\n原始内容。\n'
const NEW_ARTICLE = '# A\n\n整理后的内容。\n'
const OLD_INDEX = '# 主题 A\n\n- [A](a.md) — 原始摘要\n'

function createVault(t) {
  return createVaultFixture(
    t,
    {
      'knowledge-policy.md': '# 知识政策\n\n维护必须有明确请求。\n',
      'wiki/topic-a/a.md': OLD_ARTICLE,
      'wiki/topic-a/_index.md': OLD_INDEX,
    },
    { prefix: 'ca-maintenance-routes-' },
  )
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

async function setup(t, { withKnowledge = true } = {}) {
  const root = createVault(t)
  const knowledge = withKnowledge ? { source: createFileKnowledgeSource({ root }) } : null
  const writer = createFileKnowledgeWriter({ root })
  const h = createHarness(t, { knowledge, knowledgeWriter: writer })
  const task = await driveToReviewed(h)
  const registry = createFakeFetchRegistry()
  registerRoutes(registry, h.service)
  return { root, h, task, registry }
}

test('POST 显式维护请求返回已应用的差异；GET 按任务查询维护记录', async (t) => {
  const { root, h, task, registry } = await setup(t)

  const body = registerKnowledgeMaintenanceAction(h, requestFor(root, task.id))
  const response = await registry.invoke('POST', '/api/central-agent/knowledge-maintenance', body)
  assert.equal(response.status, 200)
  const bodyJson = await response.json()
  assert.equal(bodyJson.outcome, 'applied')
  assert.equal(bodyJson.maintenance.modifiedFiles.length, 1)
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), NEW_ARTICLE)

  const listed = await registry.invoke('GET', `/api/central-agent/knowledge-maintenance?taskId=${task.id}`)
  assert.equal(listed.status, 200)
  const { maintenances } = await listed.json()
  assert.equal(maintenances.length, 1)
  assert.equal(maintenances[0].id, bodyJson.maintenance.id)

  const persisted = JSON.parse(readFileSync(h.store.file, 'utf8')).knowledgeMaintenance[bodyJson.maintenance.id]
  assert.equal(persisted.status, 'applied')
  assert.equal(persisted.source.actionId, body.actionId)
})

test('政策不可读时路由返回 409 knowledge-policy-unavailable，不写文件', async (t) => {
  const { root, h, task, registry } = await setup(t, { withKnowledge: false })
  const body = registerKnowledgeMaintenanceAction(h, requestFor(root, task.id))
  const response = await registry.invoke('POST', '/api/central-agent/knowledge-maintenance', body)
  assert.equal(response.status, 409)
  assert.equal((await response.json()).code, 'knowledge-policy-unavailable')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), OLD_ARTICLE)
})

test('请求形状错误返回 422；并发冲突返回 409；未知任务查询返回 404', async (t) => {
  const { root, h, task, registry } = await setup(t)

  // 可信来源通过后，才轮到形状校验：缺 requester/scope/basis 等仍 422。
  const shaped = await registry.invoke(
    'POST',
    '/api/central-agent/knowledge-maintenance',
    registerKnowledgeMaintenanceAction(h, { taskId: task.id }),
  )
  assert.equal(shaped.status, 422)
  assert.equal((await shaped.json()).code, 'knowledge-maintenance-scope-required')

  const request = registerKnowledgeMaintenanceAction(h, requestFor(root, task.id))
  writeFileSync(join(root, 'wiki/topic-a/a.md'), '# A\n\n用户并发修改。\n', 'utf8')
  const conflicted = await registry.invoke('POST', '/api/central-agent/knowledge-maintenance', request)
  assert.equal(conflicted.status, 409)
  assert.equal((await conflicted.json()).code, 'concurrent-edit')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), '# A\n\n用户并发修改。\n')

  const missing = await registry.invoke('GET', '/api/central-agent/knowledge-maintenance?taskId=task-missing')
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).code, 'task-not-found')

  const badQuery = await registry.invoke('GET', '/api/central-agent/knowledge-maintenance')
  assert.equal(badQuery.status, 400)
})

test('维护路由缺少可信用户动作时 403 fail closed，且零写入', async (t) => {
  const root = createVault(t)
  // 显式不注入用户动作注册表：模拟宿主未提供可信来源。
  const h = createHarness(t, {
    userActionResolver: null,
    knowledge: { source: createFileKnowledgeSource({ root }) },
    knowledgeWriter: createFileKnowledgeWriter({ root }),
  })
  const task = await driveToReviewed(h)
  const registry = createFakeFetchRegistry()
  registerRoutes(registry, h.service)
  const before = readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8')

  const response = await registry.invoke(
    'POST',
    '/api/central-agent/knowledge-maintenance',
    { ...requestFor(root, task.id), actionId: 'forged-user-action' },
  )
  assert.equal(response.status, 403)
  assert.equal((await response.json()).code, 'knowledge-maintenance-source-untrusted')
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), before, '拒绝时不得写任何文件')
  const state = JSON.parse(readFileSync(h.store.file, 'utf8'))
  assert.deepEqual(state.knowledgeMaintenance ?? {}, {}, '拒绝时不得留下维护记录')
})
