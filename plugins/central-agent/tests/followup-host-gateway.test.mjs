/**
 * 接缝：真实 Host 适配器与补充要求通道的衔接。
 * 证明：补充消息投递到宿主实际会话；user/message 事件成为 seen 证据；
 * 同一会话里分析请求与补充请求同时在途时，各自按 turn 关联回报（不互相吞掉）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHostService } from '../src/index.js'
import { analysisReportText, createTempDir } from './helpers.mjs'
import { createFakeHost } from './fake-host.mjs'

function hostHarness(t) {
  const workspace = createTempDir(t)
  const profileDir = createTempDir(t)
  const host = createFakeHost({ profileDir })
  const { service, gateway } = createHostService(host)
  t.after(() => gateway.dispose())
  return { workspace, profileDir, host, service, gateway }
}

test('补充消息经 Host 网关投递到原会话；user/message 事件推进为 seen', async (t) => {
  const { workspace, host, service, gateway } = hostHarness(t)
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  const taskId = submitted.task.id

  const followup = await service.addFollowup(taskId, { messageId: 'gw-followup', content: '补充：检查配置版本。' })
  assert.equal(followup.outcome, 'admitted')
  assert.equal(followup.message.status, 'admitted')
  // 没有为补充创建新会话：只有分析会话一次创建。
  assert.equal(host.calls.create.length, 1)
  const promptCall = host.calls.prompt.at(-1)
  assert.equal(promptCall.sessionId, submitted.task.analysis.sessionId)
  assert.equal(promptCall.requestId, `${taskId}:followup:gw-followup`)

  // 宿主把用户消息插入会话：适配器上报事件，服务层推进 seen。
  host.emit(submitted.task.analysis.sessionId, 'user/message', {
    message: { role: 'user', content: [] },
    source: { rpcId: `${taskId}:followup:gw-followup` },
  })
  await gateway.whenIdle()

  const view = await service.getTask(taskId)
  assert.equal(view.followups[0].status, 'seen')
  assert.equal(view.followups[0].seenAt !== null, true)
})

test('同一会话中分析请求与补充请求同时在途时，按 turn 分别回报', async (t) => {
  const { workspace, host, service, gateway } = hostHarness(t)
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  const taskId = submitted.task.id
  const analysisRequestId = submitted.task.attempts[0].requestId
  const analysisSession = submitted.task.analysis.sessionId
  await service.addFollowup(taskId, { messageId: 'gw-concurrent', content: '补充：检查依赖。' })
  const followupRequestId = `${taskId}:followup:gw-concurrent`

  host.emit(analysisSession, 'turn/start', { turn: 1 })
  host.emit(analysisSession, 'user/message', {
    message: { role: 'user', content: [] },
    source: { rpcId: analysisRequestId },
  })
  host.emit(analysisSession, 'user/message', {
    message: { role: 'user', content: [] },
    source: { rpcId: followupRequestId },
  })
  host.emit(analysisSession, 'assistant/message', {
    turn: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: analysisReportText() }], source: { kind: 'model' } },
  })
  host.emit(analysisSession, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await gateway.whenIdle()

  // 分析请求正常完成并派发独立审查；补充请求的回报没有打断或覆盖它。
  const view = await service.getTask(taskId)
  assert.equal(view.status, 'review_running')
  assert.equal(view.reports.length, 1)
  assert.equal(view.followups[0].status, 'seen')
  assert.equal(host.calls.create.length, 2)
})

test('宿主拒绝补充投递时记录 failed 状态，可重试且不改变任务运行状态', async (t) => {
  const { workspace, host, service } = hostHarness(t)
  const submitted = await service.submit({ workspace, description: '分析入口文件' })
  host.behavior.promptThrows = new Error('宿主队列拒绝')

  const failed = await service.addFollowup(submitted.task.id, { messageId: 'gw-retry', content: '补充：检查配置。' })
  assert.equal(failed.outcome, 'delivery_failed')
  assert.equal(failed.message.status, 'failed')

  host.behavior.promptThrows = null
  const retried = await service.addFollowup(submitted.task.id, { messageId: 'gw-retry', content: '补充：检查配置。' })
  assert.equal(retried.outcome, 'admitted')
  const view = await service.getTask(submitted.task.id)
  assert.equal(view.status, 'analysis_running')
  assert.equal(view.followups.length, 1)
  assert.equal(view.followups[0].deliveryAttempts, 2)
})
