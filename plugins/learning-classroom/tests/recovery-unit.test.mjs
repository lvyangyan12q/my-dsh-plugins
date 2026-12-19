import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canApplyPlanResult,
  classifyRecoveryError,
  createRequestGuard,
} from '../src/request-guard.ts'
import {
  TeacherSendError,
  inspectTeacherSession,
  sendTeacherPrompt,
} from '../src/teacher-send.ts'

test('request guard fences superseded, stopped, and closed tickets and blocks synchronous double-entry', () => {
  const guard = createRequestGuard()
  assert.equal(guard.isActive(), false)

  const first = guard.begin()
  assert.equal(guard.isActive(), true)
  assert.equal(first.isCurrent(), true)
  assert.equal(first.signal.aborted, false)

  // Starting a second request supersedes and aborts the first
  const second = guard.begin()
  assert.equal(first.isCurrent(), false)
  assert.equal(first.signal.aborted, true)
  assert.equal(second.isCurrent(), true)
  assert.equal(second.signal.aborted, false)

  // Finishing an old epoch does not clear the current active flag
  guard.finish(first.epoch)
  assert.equal(guard.isActive(), true)

  // Stop invalidates the current ticket and marks inactive
  guard.stop()
  assert.equal(second.isCurrent(), false)
  assert.equal(second.signal.aborted, true)
  assert.equal(guard.isActive(), false)

  // Close also invalidates a later ticket
  const third = guard.begin()
  assert.equal(third.isCurrent(), true)
  guard.close()
  assert.equal(third.isCurrent(), false)
  assert.equal(third.signal.aborted, true)
  assert.equal(guard.isActive(), false)
})

test('canApplyPlanResult rejects stale plan requestId, lower version, pending over draft, and wrong spaceId', () => {
  const draftV2 = {
    spaceId: 'space-1',
    requestId: '11111111-1111-4111-8111-111111111111',
    goal: '目标',
    version: 2,
    status: 'draft',
    finalTask: '结课',
    rationale: '依据',
    lessons: [],
  }

  // Initial load always accepted
  assert.equal(canApplyPlanResult(null, draftV2), true)
  assert.equal(canApplyPlanResult(draftV2, null), false)

  // Different space rejected
  assert.equal(canApplyPlanResult(draftV2, { ...draftV2, spaceId: 'space-2' }), false)

  // Pending must not overwrite draft
  assert.equal(canApplyPlanResult(draftV2, {
    spaceId: 'space-1',
    requestId: '11111111-1111-4111-8111-111111111111',
    goal: '目标',
    version: 2,
    status: 'pending',
  }), false)

  // Old plan requestId must not overwrite current draft
  assert.equal(canApplyPlanResult(draftV2, {
    ...draftV2,
    requestId: '22222222-2222-4222-8222-222222222222',
    version: 5,
  }), false)

  // Older version must not overwrite newer version
  assert.equal(canApplyPlanResult(draftV2, { ...draftV2, version: 1 }), false)

  // Same requestId and >= version allowed
  assert.equal(canApplyPlanResult(draftV2, { ...draftV2, version: 2 }), true)
  assert.equal(canApplyPlanResult(draftV2, { ...draftV2, version: 3 }), true)
})

test('classifyRecoveryError categorizes network, approval, session, bind, and conflict failures', () => {
  const net = classifyRecoveryError(new TypeError('Failed to fetch'))
  assert.equal(net.kind, 'network')
  assert.equal(net.retryLabel, '核对状态')

  const approval = classifyRecoveryError(Object.assign(new Error('用户拒绝了工具审批'), { code: 'approval-denied' }))
  assert.equal(approval.kind, 'approval-denied')
  assert.match(approval.message, /草稿/)

  const unavail = classifyRecoveryError(Object.assign(new Error('无法打开老师会话'), { code: 'session-unavailable' }))
  assert.equal(unavail.kind, 'session-unavailable')
  assert.equal(unavail.retryLabel, '重试绑定会话')

  const bind = classifyRecoveryError(Object.assign(new Error('绑定失败'), { code: 'session-bind-failed' }))
  assert.equal(bind.kind, 'bind-failed')
  assert.equal(bind.retryLabel, '重试绑定会话')

  const conflict = classifyRecoveryError(Object.assign(new Error('课程状态已更新'), { code: 'lesson-conflict' }))
  assert.equal(conflict.kind, 'conflict')
  assert.equal(conflict.retryLabel, '重新读取')
})

test('inspectTeacherSession reports unbound, unavailable, open, and removed states without creating a session', async () => {
  let created = 0
  const sessions = {
    create: async () => { created++; return 'new-id' },
    retain: sessionId => ({
      sessionId,
      ready: Promise.resolve(),
      release() {},
      binding: {
        sessionId,
        session: {
          sessionId,
          getSnapshot: () => sessionId === 'gone'
            ? { openState: 'error', removed: true, openError: { message: '会话已被移除' } }
            : { openState: 'open' },
          prompt: async () => ({ ok: true }),
        },
      },
    }),
  }

  assert.equal((await inspectTeacherSession({ sessions, sessionId: null })).status, 'unbound')
  assert.equal((await inspectTeacherSession({ sessions: undefined, sessionId: 's1' })).status, 'unavailable')
  assert.equal((await inspectTeacherSession({ sessions, sessionId: 's1' })).status, 'open')
  const gone = await inspectTeacherSession({ sessions, sessionId: 'gone' })
  assert.equal(gone.status, 'removed')
  assert.match(gone.message, /移除/)
  assert.equal(created, 0)
})

test('sendTeacherPrompt classifies bind failure, keeps unbound session for retry, and classifies approval rejection', async () => {
  let createdCount = 0
  let bindShouldFail = true
  let promptResult = { ok: false, error: { message: '用户拒绝审批' } }
  const boundIds = []

  const sessions = {
    create: async () => {
      createdCount++
      return `teacher-bind-${createdCount}`
    },
    retain: sessionId => ({
      sessionId,
      ready: Promise.resolve(),
      release() {},
      binding: {
        sessionId,
        session: {
          sessionId,
          getSnapshot: () => ({ openState: 'open' }),
          prompt: async () => promptResult,
        },
      },
    }),
  }

  const client = {
    command: async input => {
      boundIds.push(input.sessionId)
      if (bindShouldFail) throw new Error('写入绑定失败')
      return { spaces: [{ id: 'space-bind', cwd: '/tmp/bind', sessionId: input.sessionId }] }
    },
  }

  const space = { id: 'space-bind', cwd: '/tmp/bind', sessionId: null }

  // First attempt fails during session-open bind
  await assert.rejects(
    () => sendTeacherPrompt({ sessions, space, client, text: 'hi', signal: new AbortController().signal }),
    err => err instanceof TeacherSendError && err.code === 'session-bind-failed',
  )
  assert.equal(createdCount, 1)

  // Retry reuses the same created session and hits approval-denied on prompt
  bindShouldFail = false
  await assert.rejects(
    () => sendTeacherPrompt({ sessions, space, client, text: 'hi', signal: new AbortController().signal }),
    err => err instanceof TeacherSendError && err.code === 'approval-denied',
  )
  assert.equal(createdCount, 1, '重试绑定应复用原会话，不重复创建')
  assert.deepEqual(boundIds, ['teacher-bind-1', 'teacher-bind-1'])
})
