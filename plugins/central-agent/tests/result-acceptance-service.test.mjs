/**
 * task-66：结果验收的离线服务层（不接对话入口、不跑真实任务）。
 *
 * 复用 task-64 binding 投影 + task-65 本地单次确认能力：
 * - 代码任务必须携带 expectedBinding + expectedHubBinding，旧裸 actionId 拒绝；
 * - resolver 只能由服务构造注入，调用参数携带 resolver 直接拒绝；
 * - 消费后在同一 store.mutate 重新派生当前结果并核对精确 hubBinding/stop；
 * - 确认消费后写入失败不得误报 accepted，不自动重试；
 * - 纯分析保持既有行为；跨工作区沿用既有受支持路径。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CentralAgentService } from '../src/index.js'
import { createResultAcceptanceCapability } from '../src/user-action-capability.js'
import { deriveResultAcceptanceBinding } from '../src/result-acceptance-binding.js'
import {
  createHarness,
  driveToImplemented,
  driveToReviewed,
  implementationReportText,
  reviewVerdictText,
} from './helpers.mjs'

const HUB_BINDING = Object.freeze({
  sessionId: 'hub-session-1',
  boundAt: '2026-11-21T00:00:00.000Z',
})

function serviceWithResolver(h, resolver) {
  return new CentralAgentService({
    store: h.store,
    gateway: h.gateway,
    clock: h.clock,
    ids: h.ids,
    git: h.git,
    worktreeRoot: h.worktreeRoot,
    userActionResolver: h.userActionResolver,
    resultAcceptanceResolver: resolver,
  })
}

function serviceWithStore(h, resolver, store) {
  return new CentralAgentService({
    store,
    gateway: h.gateway,
    clock: h.clock,
    ids: h.ids,
    git: h.git,
    worktreeRoot: h.worktreeRoot,
    userActionResolver: h.userActionResolver,
    resultAcceptanceResolver: resolver,
  })
}

function proxyStore(base, mutate) {
  return {
    dir: base.dir,
    read: (...args) => base.read(...args),
    mutate,
  }
}

async function reviewedCodeTask(t) {
  const h = createHarness(t)
  const flow = await driveToImplemented(h, { scopeSummary: '只调整 src/index.js 的入口装配' })
  await h.service.onSessionTurnEnd(flow.implSession, {
    requestId: flow.implAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: implementationReportText(),
  })
  const pending = await h.service.getTask(flow.task.id)
  const reviewAttempt = pending.attempts.filter((attempt) => attempt.kind === 'review' && attempt.phase === 'implementation').at(-1)
  assert.ok(reviewAttempt, '应有实施审查尝试')
  await h.service.onSessionTurnEnd(reviewAttempt.sessionId, {
    requestId: reviewAttempt.requestId,
    reason: { kind: 'completed' },
    finalText: reviewVerdictText({ verdict: 'passed', summary: '通过' }),
  })
  await h.store.mutate((draft) => {
    draft.hubBindings ??= {}
    draft.hubBindings[flow.task.id] = { ...HUB_BINDING }
  })
  const state = await h.store.read()
  const derived = deriveResultAcceptanceBinding(state, flow.task.id)
  assert.equal(derived.ok, true)
  return { h, taskId: flow.task.id, binding: derived.binding, state }
}

test('代码任务：注入 resolver + binding 成功验收一次，写 acceptance 但 integration=null', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  const gitOpsBefore = h.git.operations().length

  const view = await capability.runGranted(binding, async (actionId) => {
    return service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
  }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING })

  assert.equal(view.status, 'accepted')
  assert.equal(view.integration, null)
  const state = await h.store.read()
  const task = state.tasks[taskId]
  assert.equal(task.acceptance.resultDigest, binding.resultDigest)
  assert.deepEqual(task.acceptance.resultBinding, binding)
  assert.deepEqual(task.acceptance.hubBinding, HUB_BINDING)
  assert.equal(task.integration, undefined)
  const gitOpsAfter = h.git.operations().slice(gitOpsBefore)
  assert.ok(!gitOpsAfter.includes('merge'), '验收不得触发合并')
})

test('代码任务旧裸 actionId 拒绝；调用参数不能携带 resolver', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)

  await assert.rejects(
    service.acceptResult(taskId, { actionId: 'legacy-bare-action' }),
    (error) => error.code === 'acceptance/binding-required',
  )

  let resolverCalled = false
  const forgedResolver = { async consume() { resolverCalled = true; return { ok: true } } }
  await assert.rejects(
    service.acceptResult(taskId, {
      actionId: 'x',
      expectedBinding: binding,
      expectedHubBinding: HUB_BINDING,
      resolver: forgedResolver,
    }),
    (error) => error.code === 'acceptance/resolver-forbidden',
  )
  assert.equal(resolverCalled, false)
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('未注入 result-acceptance resolver：代码任务 fail closed', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const service = serviceWithResolver(h, null)
  await assert.rejects(
    service.acceptResult(taskId, { actionId: 'x', expectedBinding: binding, expectedHubBinding: HUB_BINDING }),
    (error) => error.code === 'acceptance-capability-unavailable',
  )
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('卡后最后快照后仅变正式 review.unverified：真实服务拒绝旧 binding、不写验收', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const state = await h.store.read()
  const latest = state.tasks[taskId].implementationReview.rounds.at(-1)
  const capability = createResultAcceptanceCapability()
  let consumeCount = 0
  const countingResolver = {
    async consume(request) {
      consumeCount += 1
      return capability.resolver.consume(request)
    },
  }
  const service = serviceWithResolver(h, countingResolver)

  // 模拟“卡片最后快照已展示旧 binding，之后、service 写入前只改正式 review.unverified”。
  await h.store.mutate((draft) => {
    draft.reviews[latest.reviewId].unverified = ['卡后新限制']
  })

  await assert.rejects(
    capability.runGranted(binding, async (actionId) => {
      await service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
    }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING }),
    (error) => error.code === 'acceptance/result-changed',
  )
  assert.equal(consumeCount, 0, '写入前重派生失败不得消费能力')
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('结果在确认前变化：预检拒绝，不消费 action、不写验收', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  await h.store.mutate((draft) => {
    draft.tasks[taskId].implementationReview.rounds.at(-1).reviewSummary = '结果已变化'
  })
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  await assert.rejects(
    capability.runGranted(binding, async (actionId) => {
      await service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
    }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING }),
    (error) => error.code === 'acceptance/result-changed',
  )
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('确认已消费但 mutate 内结果变化：不得误报 accepted，actionConsumed 明确', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const racingResolver = {
    async consume(request) {
      const result = await capability.resolver.consume(request)
      // 消费后、service mutate 前改变结果；service 必须在 mutate 内重派生并失败。
      await h.store.mutate((draft) => {
        draft.tasks[taskId].plan.version = 'plan-2'
      })
      return result
    },
  }
  const service = serviceWithResolver(h, racingResolver)
  await assert.rejects(
    capability.runGranted(binding, async (actionId) => {
      await service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
    }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING }),
    (error) => {
      assert.equal(error.code, 'acceptance/outcome-unknown')
      assert.equal(error.details?.actionConsumed, true)
      assert.equal(error.details?.needsVerification, true)
      return true
    },
  )
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('消费后 mutate 抛错但已落盘：读回同 binding 才能认定 accepted', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const base = h.store
  const afterWriteThrowStore = proxyStore(base, async (fn) => {
    const result = await base.mutate(fn)
    if (result === true) throw new Error('throw-after-write')
    return result
  })
  const service = serviceWithStore(h, capability.resolver, afterWriteThrowStore)

  const view = await capability.runGranted(binding, async (actionId) => {
    return service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
  }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING })

  assert.equal(view.status, 'accepted')
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].acceptance.resultDigest, binding.resultDigest)
  assert.deepEqual(state.tasks[taskId].acceptance.resultBinding, binding)
})

test('消费后 mutate 抛错且读回不是同 binding：unknown/needsVerification，不重试', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const base = h.store
  const wrongWriteThenThrowStore = proxyStore(base, async (fn) => {
    const result = await base.mutate(fn)
    if (result === true) {
      await base.mutate((draft) => {
        draft.tasks[taskId].acceptance.resultDigest = 'c'.repeat(64)
      })
      throw new Error('throw-after-wrong-write')
    }
    return result
  })
  const service = serviceWithStore(h, capability.resolver, wrongWriteThenThrowStore)

  await assert.rejects(
    capability.runGranted(binding, async (actionId) => {
      await service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
    }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING }),
    (error) => {
      assert.equal(error.code, 'acceptance/outcome-unknown')
      assert.equal(error.details?.actionConsumed, true)
      assert.equal(error.details?.needsVerification, true)
      return true
    },
  )
  // 未自动重试：只发生一次验收写入（且被读回判定为不匹配）。
  assert.equal((await h.store.read()).tasks[taskId].acceptance.resultDigest, 'c'.repeat(64))
})

test('消费后 mutate 抛错且未落盘：unknown/needsVerification，不误报 accepted', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const beforeWriteThrowStore = proxyStore(h.store, async () => {
    throw new Error('throw-before-write')
  })
  const service = serviceWithStore(h, capability.resolver, beforeWriteThrowStore)

  await assert.rejects(
    capability.runGranted(binding, async (actionId) => {
      await service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
    }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING }),
    (error) => {
      assert.equal(error.code, 'acceptance/outcome-unknown')
      assert.equal(error.details?.actionConsumed, true)
      assert.equal(error.details?.needsVerification, true)
      return true
    },
  )
  assert.equal((await h.store.read()).tasks[taskId].acceptance, undefined)
})

test('幂等快分支：相同 digest 但不同 reviewId 不得 already_accepted，且不消费第二次', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  let consumeCount = 0
  const countingResolver = {
    async consume(request) {
      consumeCount += 1
      return capability.resolver.consume(request)
    },
  }
  const service = serviceWithResolver(h, countingResolver)
  const first = await capability.runGranted(binding, async (actionId) => {
    return service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
  }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING })
  assert.equal(first.status, 'accepted')
  const acceptanceId = (await h.store.read()).tasks[taskId].acceptance.id
  consumeCount = 0

  const forgedBinding = { ...binding, reviewId: 'review-other' } // 故意保持相同 resultDigest
  await assert.rejects(
    capability.runGranted(forgedBinding, async (actionId) => {
      await service.acceptResult(taskId, { actionId, expectedBinding: forgedBinding, expectedHubBinding: HUB_BINDING })
    }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING }),
    (error) => error.code === 'acceptance/already-accepted-other-result',
  )
  assert.equal(consumeCount, 0, '已验收快分支不得再次消费能力')
  assert.equal((await h.store.read()).tasks[taskId].acceptance.id, acceptanceId)
})

test('幂等快分支：错误/过时 hubBinding 不得 already_accepted，且不消费第二次', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  let consumeCount = 0
  const countingResolver = {
    async consume(request) {
      consumeCount += 1
      return capability.resolver.consume(request)
    },
  }
  const service = serviceWithResolver(h, countingResolver)
  const first = await capability.runGranted(binding, async (actionId) => {
    return service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
  }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING })
  assert.equal(first.status, 'accepted')
  consumeCount = 0

  const staleHub = { ...HUB_BINDING, boundAt: '2026-11-21T00:00:01.000Z' }
  await assert.rejects(
    capability.runGranted(binding, async (actionId) => {
      await service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: staleHub })
    }, { hubSessionId: staleHub.sessionId, hubBinding: staleHub }),
    (error) => error.code === 'hub/binding-changed',
  )
  assert.equal(consumeCount, 0)

  // 当前任务 hubBinding 已变化时，旧 expected 也不得 already_accepted。
  await h.store.mutate((draft) => {
    draft.hubBindings[taskId] = { ...HUB_BINDING, boundAt: '2026-11-21T00:00:02.000Z' }
  })
  await assert.rejects(
    capability.runGranted(binding, async (actionId) => {
      await service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
    }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING }),
    (error) => error.code === 'hub/binding-changed',
  )
  assert.equal(consumeCount, 0)
})

test('mutate 内竞态：同 binding 已落盘则 already_accepted，不同 binding 不覆盖', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const base = h.store
  const sameBindingRaceStore = proxyStore(base, async (fn) => {
    await base.mutate(fn)
    return false // 模拟 mutate 返回 false 但实际已落盘
  })
  const service = serviceWithStore(h, capability.resolver, sameBindingRaceStore)
  const result = await capability.runGranted(binding, async (actionId) => {
    return service.integration.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
  }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING })
  assert.equal(result.outcome, 'already_accepted')
  assert.deepEqual((await base.read()).tasks[taskId].acceptance.resultBinding, binding)

  // 为“mutate 内出现不同结果”重置为未验收，避免被预检已验收快分支截住。
  await base.mutate((draft) => {
    delete draft.tasks[taskId].acceptance
    draft.tasks[taskId].status = 'reviewed'
  })
  const wrongRaceStore = proxyStore(base, async (fn) => {
    await base.mutate(fn)
    await base.mutate((draft) => {
      draft.tasks[taskId].acceptance.resultDigest = 'c'.repeat(64)
    })
    return false
  })
  const wrongService = serviceWithStore(h, capability.resolver, wrongRaceStore)
  await assert.rejects(
    capability.runGranted(binding, async (actionId) => {
      await wrongService.integration.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
    }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING }),
    (error) => error.code === 'acceptance/already-accepted-other-result',
  )
  assert.equal((await base.read()).tasks[taskId].acceptance.resultDigest, 'c'.repeat(64), '不得重写/覆盖竞态中的不同结果')
})

test('并发重复确认：第二份返回 already_accepted，不重复写', async (t) => {
  const { h, taskId, binding } = await reviewedCodeTask(t)
  const capability = createResultAcceptanceCapability()
  const service = serviceWithResolver(h, capability.resolver)
  const first = await capability.runGranted(binding, async (actionId) => {
    return service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
  }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING })
  assert.equal(first.status, 'accepted')

  const second = await capability.runGranted(binding, async (actionId) => {
    return service.acceptResult(taskId, { actionId, expectedBinding: binding, expectedHubBinding: HUB_BINDING })
  }, { hubSessionId: HUB_BINDING.sessionId, hubBinding: HUB_BINDING })
  assert.equal(second.status, 'accepted')
  const state = await h.store.read()
  assert.equal(state.tasks[taskId].acceptance.id, first.acceptance.id)
  assert.equal(state.tasks[taskId].acceptance.resultDigest, binding.resultDigest)
})

test('纯分析任务保持既有验收行为（不要求结果 binding）', async (t) => {
  const h = createHarness(t)
  const task = await driveToReviewed(h)
  const actionId = h.registerAction('acceptance', task.id)
  const view = await h.service.acceptResult(task.id, { actionId })
  assert.equal(view.status, 'completed')
  assert.ok(view.acceptance?.id)
  assert.equal(view.acceptance.resultDigest, undefined)
})
