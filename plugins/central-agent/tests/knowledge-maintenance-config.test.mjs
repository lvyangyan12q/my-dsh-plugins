/**
 * 接缝：知识维护的注入配置（票 23）。
 *
 * 关键安全语义：配置了只读知识源**不等于**获得写权限；写入端口必须显式配置维护根，
 * 或由宿主显式注入。未配置时维护请求 fail closed（503），不会退化为“就地写 Vault”。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createService, resolveKnowledgeMaintenanceConfig } from '../src/index.js'
import { createTaskStore } from '../src/task-store.js'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { contentHash } from '../src/knowledge-writer.js'
import { createFakeClock, createFakeGateway, createFakeIds } from './helpers.mjs'
import { createVault as createVaultFixture } from './fixtures.mjs'
import { createUserActionResolver } from './fake-git.mjs'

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
    { prefix: 'ca-maintenance-config-' },
  )
}

function requestFor(taskId) {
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

async function createWiredService(t, config) {
  const root = createVault(t)
  const dataDir = mkdtempSync(join(tmpdir(), 'ca-maintenance-data-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const workspace = mkdtempSync(join(tmpdir(), 'ca-maintenance-ws-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const gateway = createFakeGateway()
  const resolver = createUserActionResolver()
  const service = createService({
    deps: {
      gateway,
      store: createTaskStore({ dir: dataDir }),
      clock: createFakeClock(),
      ids: createFakeIds(),
      userActionResolver: resolver,
      knowledge: { source: createFileKnowledgeSource({ root }) },
    },
    knowledgeMaintenance: { root },
    ...config,
  })
  assert.ok(service, '应组装出服务')
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  assert.equal(submitted.outcome, 'dispatched')
  return { service, root, taskId: submitted.task.id, resolver }
}

test('只读知识源不授予写权限：未显式配置维护根时维护请求 fail closed', async (t) => {
  const root = createVault(t)
  const resolved = resolveKnowledgeMaintenanceConfig({ knowledge: { root } })
  assert.equal(resolved.writer, null, '只配置只读知识源不得自动获得写入端口')

  const dataDir = mkdtempSync(join(tmpdir(), 'ca-maintenance-data-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const workspace = mkdtempSync(join(tmpdir(), 'ca-maintenance-ws-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const resolver = createUserActionResolver()
  const service = createService({
    deps: {
      gateway: createFakeGateway(),
      store: createTaskStore({ dir: dataDir }),
      clock: createFakeClock(),
      ids: createFakeIds(),
      userActionResolver: resolver,
      knowledge: { source: createFileKnowledgeSource({ root }) },
    },
  })
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  resolver.register('maintenance-action-config', { taskId: submitted.task.id, kind: 'knowledge-maintenance' })

  await assert.rejects(
    () =>
      service.requestKnowledgeMaintenance({
        ...requestFor(submitted.task.id),
        actionId: 'maintenance-action-config',
      }),
    (error) => {
      assert.equal(error.code, 'knowledge-maintenance-unavailable')
      assert.equal(error.status, 503)
      return true
    },
  )
  assert.equal(readFileSync(join(root, 'wiki', 'topic-a', 'a.md'), 'utf8'), OLD_ARTICLE)
})

test('显式配置维护根后，经 createService 组装的维护请求可写入并回传差异', async (t) => {
  const { service, root, taskId, resolver } = await createWiredService(t, {})
  resolver.register('maintenance-action-wired', { taskId, kind: 'knowledge-maintenance' })

  const result = await service.requestKnowledgeMaintenance({
    ...requestFor(taskId),
    actionId: 'maintenance-action-wired',
  })
  assert.equal(result.outcome, 'applied')
  assert.deepEqual(result.maintenance.modifiedFiles, ['wiki/topic-a/a.md'])
  assert.equal(readFileSync(join(root, 'wiki/topic-a/a.md'), 'utf8'), NEW_ARTICLE)
})

test('显式注入的写入端口优先于配置维护根', async (t) => {
  const root = createVault(t)
  const calls = []
  const injected = {
    root: 'injected-root',
    async read(path) {
      calls.push(['read', path])
      return { ok: false, code: 'missing', path, message: '不读取' }
    },
    async write(path) {
      calls.push(['write', path])
      return { ok: false, code: 'write-failed', path, message: '不写入' }
    },
  }
  const resolved = resolveKnowledgeMaintenanceConfig(
    { knowledgeMaintenance: { root: join(root, 'other') } },
    { knowledgeWriter: injected },
  )
  assert.equal(resolved.writer, injected, '显式注入端口必须优先')
})
