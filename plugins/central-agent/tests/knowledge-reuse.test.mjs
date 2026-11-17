/**
 * 接缝：获准知识维护之后的后续任务复用验证与效果记录（票 24）。
 *
 * - 复用查询（`getKnowledgeReuse`）：把「某次已应用的维护」与「之后的派发知识使用事实」
 *   交叉比对，输出「被维护文件 → 引用它的任务/尝试/时间」映射；
 * - 只有确实有后续任务读取并引用了被更新文件时才 `reuseVerified=true`；
 *   没有后续引用、维护未应用、知识源不可用时一律不宣称复用成功；
 * - 真实 Vault 未接入时查询标注 `knowledge-source-degraded`，说明无法验证真实复用；
 * - 效果记录（`recordKnowledgeEffect`）允许用户/审查结果标注是否减少同类遗漏或被纠正，
 *   无证据即 `unknown`；不改任务状态，不以新增文章数代替收益；
 * - 可选提醒：维护后 N 个任务均未引用时产生 `decision` 通知，不自动重试、不改知识。
 *
 * 样例 Vault、维护根与任务数据全在临时目录。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFileKnowledgeSource } from '../src/knowledge-source.js'
import { contentHash, createFileKnowledgeWriter } from '../src/knowledge-writer.js'
import { createHarness, createTempDir, registerKnowledgeMaintenanceAction } from './helpers.mjs'

const OLD_ARTICLE_A = '# 文章 A\n\n原始经验：提交前跑测试。\n'
const NEW_ARTICLE_A = '# 文章 A\n\n整理后经验：提交前跑全部测试，并记录验证命令。\n'
const ARTICLE_B = '# 文章 B\n\n与主题 A 无关的经验。\n'

/** 两个主题的样例 Vault：主题 A 会被维护，主题 B 与维护文件无关。 */
function createReuseVault(t) {
  const root = mkdtempSync(join(tmpdir(), 'ca-reuse-vault-'))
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
      '- [主题 A](wiki/topic-a/_index.md) — 可维护经验',
      '- [主题 B](wiki/topic-b/_index.md) — 无关主题',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(root, 'wiki', 'topic-a', '_index.md'),
    '# 主题 A\n\n- [文章 A](wiki/topic-a/a.md) — 提交前验证经验\n',
    'utf8',
  )
  writeFileSync(join(root, 'wiki', 'topic-a', 'a.md'), OLD_ARTICLE_A, 'utf8')
  writeFileSync(
    join(root, 'wiki', 'topic-b', '_index.md'),
    '# 主题 B\n\n- [文章 B](wiki/topic-b/b.md) — 无关经验\n',
    'utf8',
  )
  writeFileSync(join(root, 'wiki', 'topic-b', 'b.md'), ARTICLE_B, 'utf8')
  return root
}

function maintenanceRequest(root, taskId) {
  return {
    taskId,
    requester: 'user',
    reason: '复盘确认后整理主题 A',
    scope: { topics: ['topic-a'] },
    basis: [
      { kind: 'report', ref: 'report-1' },
      { kind: 'retrospective', ref: 'retrospective-1' },
    ],
    changes: [
      {
        kind: 'article',
        path: 'wiki/topic-a/a.md',
        index: 'wiki/topic-a/_index.md',
        baseHash: contentHash(OLD_ARTICLE_A),
        content: NEW_ARTICLE_A,
      },
    ],
  }
}

/** 维护并应用一次：返回 { h, root, task, maintenance }。 */
async function applyMaintenance(t) {
  const root = createReuseVault(t)
  const h = createHarness(t, {
    knowledge: { source: createFileKnowledgeSource({ root }), topic: 'topic-a' },
    knowledgeWriter: createFileKnowledgeWriter({ root }),
  })
  const task = await driveToReviewed(h)
  const applied = await h.service.requestKnowledgeMaintenance(registerKnowledgeMaintenanceAction(h, maintenanceRequest(root, task.id)))
  assert.equal(applied.outcome, 'applied')
  return { h, root, task, maintenance: applied.maintenance }
}

/** 与 helpers 同义：把任务推进到 analyzed/reviewed（这里只需要分析派发与审查通过）。 */
async function driveToReviewed(h) {
  const submitted = await h.service.submit({ workspace: h.workspace, description: '分析入口文件与配置读取方式' })
  if (submitted.outcome !== 'dispatched') throw new Error(`提交未派发：${submitted.outcome}`)
  return h.service.getTask(submitted.task.id)
}

function vaultSnapshot(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath ?? entry.path, entry.name)
      return `${path}:${statSync(path).mtimeMs}:${contentHash(readFileSync(path, 'utf8'))}`
    })
    .sort()
    .join('\n')
}

test('维护后的后续任务读取并引用被更新文件：输出文件 → 任务/尝试/时间映射', async (t) => {
  const { h, task, maintenance } = await applyMaintenance(t)
  // 维护后的新任务：同样按索引背景包读取，读到的是更新后的文章。
  const later = await h.service.submit({ workspace: h.workspace, description: '后续任务：按新经验验证提交前测试' })
  assert.equal(later.outcome, 'dispatched')

  const reuse = await h.service.getKnowledgeReuse({ taskId: task.id, maintenanceId: maintenance.id })
  assert.equal(reuse.version, 1)
  assert.ok(reuse.generatedAt)
  assert.equal(reuse.maintenance.id, maintenance.id)
  assert.equal(reuse.maintenance.taskId, task.id)
  assert.equal(reuse.maintenance.status, 'applied')
  assert.deepEqual(reuse.maintenance.modifiedFiles, ['wiki/topic-a/a.md'])

  // 被维护文件 → 引用它的任务/尝试/时间。
  assert.deepEqual(Object.keys(reuse.references), ['wiki/topic-a/a.md'])
  const refs = reuse.references['wiki/topic-a/a.md']
  assert.equal(refs.length, 1, `每条引用只出现一次：${JSON.stringify(refs)}`)
  const [ref] = refs
  assert.equal(ref.taskId, later.task.id)
  assert.equal(ref.taskTitle, later.task.title)
  assert.equal(ref.attemptId, later.task.attempts[0].id)
  assert.equal(ref.title, '文章 A')
  assert.equal(ref.via, 'entry')
  assert.ok(ref.readAt, '必须记录读取时间')
  assert.ok(ref.recordedAt, '必须记录使用事实落盘时间')
  assert.equal(ref.sameTask, false)
  assert.equal(ref.taskStatus, 'analysis_running')
  assert.ok(!refs.some((item) => item.taskId === task.id), '维护前派发的使用事实不算后续复用')

  assert.equal(reuse.summary.modifiedFiles, 1)
  assert.equal(reuse.summary.referencedFiles, 1)
  assert.equal(reuse.summary.subsequentTasks, 1)
  assert.equal(reuse.summary.referencingTasks, 1)
  assert.deepEqual(reuse.summary.unreferencedTaskIds, [])

  // 读取级复用成立；但收益（效果）尚未记录，不能用文件/文章数量代替。
  assert.equal(reuse.claims.reuseVerified, true)
  assert.equal(reuse.claims.level, 'read-reference')
  assert.equal(reuse.claims.reason, 'verified')
  assert.match(reuse.claims.message, /读取级证据/)
  assert.equal(reuse.knowledgeSource.connected, true)
  assert.equal(reuse.knowledgeSource.status, 'grounded')
  assert.equal(reuse.knowledgeSource.code, null)
  assert.equal(reuse.benefit.assessed, false)
  assert.equal(reuse.benefit.reason, 'no-effect-record')
  assert.equal(reuse.effects.evaluated, 0)
})

test('没有后续任务引用时不宣称复用成功（维护前使用事实不算数）', async (t) => {
  const { h, task, maintenance } = await applyMaintenance(t)

  const reuse = await h.service.getKnowledgeReuse({ taskId: task.id, maintenanceId: maintenance.id })
  assert.deepEqual(reuse.references, {})
  assert.equal(reuse.summary.subsequentTasks, 0)
  assert.equal(reuse.summary.unreferencedTaskIds.length, 0)
  assert.equal(reuse.claims.reuseVerified, false)
  assert.equal(reuse.claims.reason, 'no-subsequent-reference')
  assert.match(reuse.claims.message, /不宣称复用成功|未引用/)
  // 关系证据缺失不影响知识源本身状态，但复用结论为“未验证”。
  assert.equal(reuse.knowledgeSource.status, 'grounded')
})

test('知识源未接入时标注 knowledge-source-degraded，不宣称真实复用', async (t) => {
  const { h, task, maintenance } = await applyMaintenance(t)
  const later = await h.service.submit({ workspace: h.workspace, description: '后续任务' })
  assert.equal(later.outcome, 'dispatched')

  // 用同一数据目录重建一个没有接入知识源的服务（模拟真实 Vault 未接入）。
  const blind = h.makeService({ knowledge: null })
  const reuse = await blind.getKnowledgeReuse({ taskId: task.id, maintenanceId: maintenance.id })
  // 历史使用事实仍然可见（它们确实发生过）……
  assert.ok(reuse.references['wiki/topic-a/a.md']?.length > 0)
  // ……但无法据此验证真实复用。
  assert.equal(reuse.knowledgeSource.connected, false)
  assert.equal(reuse.knowledgeSource.status, 'degraded')
  assert.equal(reuse.knowledgeSource.code, 'knowledge-source-degraded')
  assert.match(reuse.knowledgeSource.message, /无法验证真实复用/)
  assert.equal(reuse.claims.reuseVerified, false)
  assert.equal(reuse.claims.reason, 'knowledge-source-degraded')

  const checked = await blind.checkKnowledgeReuse({ taskId: task.id, maintenanceId: maintenance.id })
  assert.equal(checked.notification, null, '知识源降级时不产生“未引用”提醒')
})

test('维护未应用时不宣称闭环通过：查询返回 maintenance-not-applied', async (t) => {
  const h = createHarness(t) // 未接入知识源 → 政策不可读，维护被拒绝
  const task = await driveToReviewed(h)
  const root = createTempDir(t, 'ca-reuse-placeholder-')
  await assert.rejects(() => h.service.requestKnowledgeMaintenance(registerKnowledgeMaintenanceAction(h, maintenanceRequest(root, task.id))), /政策/)
  const [record] = await h.service.listKnowledgeMaintenance(task.id)
  assert.equal(record.status, 'rejected')

  const reuse = await h.service.getKnowledgeReuse({ taskId: task.id, maintenanceId: record.id })
  assert.equal(reuse.maintenance.status, 'rejected')
  assert.deepEqual(reuse.references, {})
  assert.equal(reuse.claims.reuseVerified, false)
  assert.equal(reuse.claims.reason, 'maintenance-not-applied')
  assert.match(reuse.claims.message, /未成功应用/)
  assert.equal(reuse.knowledgeSource.code, 'knowledge-source-degraded')
})

test('效果记录：用户/审查标注为任务事实，不改任务状态；无证据即 unknown', async (t) => {
  const { h, task, maintenance } = await applyMaintenance(t)
  const later = await h.service.submit({ workspace: h.workspace, description: '后续任务' })
  const before = await h.service.getTask(later.task.id)

  // 还没有效果记录 → 明确 unknown，不用文件/文章数代替收益。
  const empty = await h.service.getKnowledgeEffect(later.task.id)
  assert.deepEqual(empty.records, [])
  assert.equal(empty.latest, null)
  assert.equal(empty.evaluated, false)
  assert.equal(empty.status, 'unknown')
  assert.match(empty.note, /未知/)

  const recorded = await h.service.recordKnowledgeEffect(later.task.id, {
    by: 'reviewer',
    source: 'review',
    outcome: 'reduced-omission',
    corrected: false,
    evidence: ['review:review-1', 'history:history-1'],
    note: '同类遗漏未再出现',
    maintenanceIds: [maintenance.id],
  })
  assert.equal(recorded.effect.outcome, 'reduced-omission')
  assert.equal(recorded.effect.corrected, false)
  assert.equal(recorded.effect.by, 'reviewer')
  assert.equal(recorded.effect.source, 'review')
  assert.deepEqual(recorded.effect.maintenanceIds, [maintenance.id])
  assert.ok(recorded.effect.at)

  // 任务业务状态与更新时间都不变（效果记录不是状态迁移）。
  assert.equal(recorded.task.status, before.status)
  assert.equal(recorded.task.updatedAt, before.updatedAt)
  const persisted = JSON.parse(readFileSync(h.store.file, 'utf8'))
  assert.ok(persisted.knowledgeEffects[recorded.effect.id], '效果记录落盘')
  assert.ok(persisted.tasks[later.task.id].knowledgeEffectIds.includes(recorded.effect.id))
  assert.ok(
    persisted.history.some((item) => item.kind === 'knowledge-effect-recorded' && item.taskId === later.task.id),
    '效果记录进历史（可追溯）',
  )

  // 查询返回最新效果；复用查询把效果计入收益（不是文章数）。
  const view = await h.service.getKnowledgeEffect(later.task.id)
  assert.equal(view.evaluated, true)
  assert.equal(view.latest.id, recorded.effect.id)
  const reuse = await h.service.getKnowledgeReuse({ taskId: task.id, maintenanceId: maintenance.id })
  assert.equal(reuse.benefit.assessed, true)
  assert.equal(reuse.effects.evaluated, 1)
  assert.equal(reuse.effects.reducedOmission, 1)
  assert.equal(reuse.references['wiki/topic-a/a.md'][0].effect.outcome, 'reduced-omission')

  // 校验：非 unknown 结论必须有证据；非法枚举与未知维护记录被拒绝。
  await assert.rejects(
    () => h.service.recordKnowledgeEffect(later.task.id, { outcome: 'reduced-omission' }),
    (error) => error.code === 'knowledge-effect-evidence-required',
  )
  await assert.rejects(
    () => h.service.recordKnowledgeEffect(later.task.id, { outcome: 'great-success', evidence: ['x'] }),
    (error) => error.code === 'knowledge-effect-outcome-invalid',
  )
  await assert.rejects(
    () => h.service.recordKnowledgeEffect(later.task.id, { outcome: 'reduced-omission', evidence: ['x'], maintenanceIds: ['missing'] }),
    (error) => error.code === 'knowledge-effect-maintenance-not-found',
  )
  await assert.rejects(() => h.service.recordKnowledgeEffect('task-missing', {}), (error) => error.code === 'task-not-found')
  await assert.rejects(() => h.service.getKnowledgeEffect('task-missing'), (error) => error.code === 'task-not-found')
})

test('维护后 N 个任务均未引用：产生 decision 通知提醒，但不改知识/任务状态', async (t) => {
  const { h, root, task, maintenance } = await applyMaintenance(t)

  // 后续 3 个任务只读无关主题 B，不引用被维护文章。
  const laterIds = []
  for (let index = 0; index < 3; index += 1) {
    const submitted = await h.service.submit({
      workspace: h.workspace,
      description: `无关后续任务 ${index + 1}`,
      topic: 'topic-b',
    })
    assert.equal(submitted.outcome, 'dispatched')
    laterIds.push(submitted.task.id)
  }
  const snapshotBefore = vaultSnapshot(root)
  const statusesBefore = (await h.service.listTasks()).map((item) => [item.id, item.status])

  const checked = await h.service.checkKnowledgeReuse({ taskId: task.id, maintenanceId: maintenance.id, threshold: 3 })
  assert.equal(checked.verification.claims.reuseVerified, false)
  assert.equal(checked.verification.claims.reason, 'no-subsequent-reference')
  assert.equal(checked.verification.summary.subsequentTasks, 3)
  assert.equal(checked.verification.summary.unreferencedTaskIds.length, 3)
  assert.ok(checked.notification, '达到阈值应产生提醒')
  assert.equal(checked.notification.kind, 'knowledge-reuse-not-observed')

  const decisions = await h.service.listNotifications({ taskId: task.id, type: 'decision' })
  const alert = decisions.find((item) => item.kind === 'knowledge-reuse-not-observed')
  assert.ok(alert, '提醒进入待处理通知表')
  assert.match(alert.detail, /未引用/)
  assert.match(alert.detail, /未宣称|不宣称/)
  assert.equal(alert.count, 1)

  // 重复检查在合并窗口内合并为同一条，不刷屏。
  const again = await h.service.checkKnowledgeReuse({ taskId: task.id, maintenanceId: maintenance.id, threshold: 3 })
  assert.equal(again.notification.notificationId, checked.notification.notificationId)
  const after = await h.service.listNotifications({ taskId: task.id, type: 'decision', status: 'all' })
  assert.equal(after.filter((item) => item.kind === 'knowledge-reuse-not-observed').length, 1)
  assert.equal(after.find((item) => item.kind === 'knowledge-reuse-not-observed').count, 2)

  // 不自动重试、不改知识、不改任务状态。
  assert.equal(vaultSnapshot(root), snapshotBefore, '提醒不得修改知识文件')
  assert.deepEqual(
    (await h.service.listTasks()).map((item) => [item.id, item.status]),
    statusesBefore,
  )
  assert.ok(laterIds.every((id) => statusesBefore.some(([statusId]) => statusId === id)))
  const maintenanceNow = await h.service.listKnowledgeMaintenance(task.id)
  assert.equal(maintenanceNow[0].status, 'applied')
})

test('跨工作区子任务的后续引用也进入复用映射（带 subtaskId）', async (t) => {
  const { h, task, maintenance } = await applyMaintenance(t)
  const second = createTempDir(t, 'ca-reuse-second-')
  const later = await h.service.submit({
    workspaces: [h.workspace, second],
    description: '后续跨工作区任务',
    topic: 'topic-a',
  })
  assert.equal(later.outcome, 'dispatched')
  assert.equal(later.task.kind, 'cross-workspace')

  const reuse = await h.service.getKnowledgeReuse({ taskId: task.id, maintenanceId: maintenance.id })
  const refs = reuse.references['wiki/topic-a/a.md'] ?? []
  assert.equal(refs.length, 2)
  for (const ref of refs) {
    assert.equal(ref.taskId, later.task.id)
    assert.ok(ref.subtaskId, '子任务引用带 subtaskId')
    assert.ok(ref.attemptId)
    assert.ok(ref.readAt)
  }
  assert.equal(reuse.summary.subsequentTasks, 1, '同一总任务只算一个后续任务')
  assert.equal(reuse.summary.referencingTasks, 1)
})
