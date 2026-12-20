/**
 * 接缝（安全审计 P0-2）：插件入口 `apply` 的依赖与生命周期契约。
 *
 * 本文件分两部分，读者不要混淆：
 *
 * ## A. 真实 `@deepseek-ai/cordis` 集成（权威）
 * 直接 `new Context()` / `Service` 装载入口，验证：
 * - `connection` 延迟提供时才激活并注册路由（真实 `inject` 依赖语义）；
 * - 真实 Host 服务装配（不注入 `config.service`）后路由可用；
 * - 卸载后不残留 Fetch 路由，重新装载不重复注册；
 * - 路由注册失败时降级为加载但不装配 Host 服务，不留“无入口仍跑后台”的副作用。
 *
 * 解析顺序：`DSH_CORDIS_ENTRY`（file URL，本机 checkout 未 pnpm install 时使用）→
 * 裸 `@deepseek-ai/cordis`（workspace link 依赖）。都不存在时跳过并给出原因；
 * 设置 `DSH_REQUIRE_CORDIS_CONTRACT=1` 可把跳过改为失败（供 CI/主审强制）。
 *
 * ## B. 受限 fake（仅入口分支回归，**不是** Cordis 语义验证）
 * fake 只负责让 `apply` 的注入回调跑起来并暴露分支结果；它**不实现**服务作用域、
 * 依赖等待时序、effect setup 回滚、fiber 失败态等真实语义。真实注入与生命周期以 A 为准，
 * B 的任何断言都不能写成“已通过真实注入验证”。
 *
 * 不启停插件、不访问网络。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import * as plugin from '../src/index.js'
import { createHubFacade } from '../src/hub-facade.js'
import { ROUTES } from '../src/routes.js'
import { createFakeFetchRegistry } from './fake-routes.mjs'

const uniquePathCount = new Set(ROUTES.map((route) => route.path)).size

// ---------------------------------------------------------------- 真实 Cordis 解析

const CORDIS_SPECIFIER = process.env.DSH_CORDIS_ENTRY?.trim() || '@deepseek-ai/cordis'
let cordis = null
let cordisLoadError = null
try {
  cordis = await import(CORDIS_SPECIFIER)
} catch (error) {
  cordisLoadError = error
}
if (!cordis && process.env.DSH_REQUIRE_CORDIS_CONTRACT === '1') {
  throw new Error(
    `DSH_REQUIRE_CORDIS_CONTRACT=1 但无法加载真实 Cordis（${CORDIS_SPECIFIER}）：${cordisLoadError?.message ?? 'unknown'}`,
  )
}
const cordisSkipReason = cordis
  ? false
  : `未安装 ${CORDIS_SPECIFIER}（${cordisLoadError?.code ?? 'load-failed'}）：请 pnpm install，`
    + '或设置 DSH_CORDIS_ENTRY=file:///…/vendor/cordis/lib/index.js；'
    + '设置 DSH_REQUIRE_CORDIS_CONTRACT=1 可把此跳过改为失败。'
const realTest = cordis
  ? (name, fn) => test(name, fn)
  : (name, fn) => test(name, { skip: cordisSkipReason }, fn)

/** 真实 Cordis 下的最小 connection 服务：契约与 `connection.fetch.register` 一致（path 唯一）。 */
function createConnectionPlugin(records, { failAt = null } = {}) {
  const { Service } = cordis
  return class ConnectionStub extends Service {
    constructor(scope) {
      super(scope, 'connection')
      this.registerCount = 0
    }

    get fetch() {
      return {
        register: (spec) => {
          this.registerCount += 1
          if (failAt !== null && this.registerCount === failAt) {
            throw new Error(`connection: exact Fetch route ${JSON.stringify(spec.path)} failed to register (planned)`)
          }
          if (records.has(spec.path)) {
            throw new Error(`connection: exact Fetch route ${JSON.stringify(spec.path)} is already registered`)
          }
          records.set(spec.path, spec)
          return () => records.delete(spec.path)
        },
      }
    }
  }
}

/** 真实 Cordis 下提供 Host 必需服务的最小桩；`profileContext.dir` 可观测 Host 装配是否发生。 */
function createHostServicesPlugin(hostAccess, { sessionController = {} } = {}) {
  return {
    inject: [],
    apply(scope) {
      scope.provide('sessionController', sessionController)
      scope.provide('workspaceRegistry', {})
      scope.provide('sessionPersistence', {})
      scope.provide('profileContext', {
        get dir() {
          hostAccess.profileContextDirReads += 1
          return null
        },
      })
    },
  }
}

async function withRealContext(fn) {
  const { Context } = cordis
  const ctx = new Context()
  try {
    return await fn(ctx)
  } finally {
    await ctx.fiber.dispose()
  }
}

realTest('真实 Cordis：connection 延迟提供后才注册全部路由，卸载后无残留、重载不重复', async () => {
  const { Context } = cordis
  const ctx = new Context()
  const records = new Map()
  try {
    // connection 尚未提供：入口因 inject 依赖保持 pending，不得注册任何路由。
    const pending = ctx.plugin(plugin, {})
    await Promise.resolve()
    assert.equal(ctx.get('connection'), undefined, 'connection 未提供时不应有该服务')
    assert.equal(records.size, 0, 'connection 未就绪前不得注册路由')

    // 提供 connection 后，真实 Cordis 才激活入口。
    await ctx.plugin(createConnectionPlugin(records))
    await pending
    assert.equal(records.size, uniquePathCount, 'connection 就绪后应注册全部唯一路径路由')
    const tasks = records.get('/api/central-agent/tasks')
    assert.ok(tasks, '同路径多方法必须聚合成一条路由')
    assert.deepEqual(tasks.methods, ['POST', 'GET'])
    assert.equal(tasks.requestBody, 'buffered')

    // 卸载入口：所有 exact Fetch 路由必须撤销。
    await pending.dispose()
    assert.equal(records.size, 0, '卸载必须撤销全部 Fetch 路由')

    // 重载：真实 Cordis 用新 fiber 再激活，不得触发 already registered。
    const reloaded = await ctx.plugin(plugin, {})
    assert.equal(records.size, uniquePathCount, '重载后应重新注册全部路由')
    await reloaded.dispose()
    assert.equal(records.size, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})

realTest('真实 Cordis：真实 Host 服务装配（不使用 config.service）后路由可用，卸载后无残留', async () => {
  const { Context } = cordis
  const dir = mkdtempSync(join(tmpdir(), 'central-agent-host-'))
  const ctx = new Context()
  const records = new Map()
  const hostAccess = { profileContextDirReads: 0 }
  try {
    await ctx.plugin(createConnectionPlugin(records))
    await ctx.plugin(createHostServicesPlugin(hostAccess))

    // 不注入 config.service：走 createHostService 真实装配路径（真实任务存储目录）。
    const fiber = await ctx.plugin(plugin, { dataDir: dir })
    assert.equal(records.size, uniquePathCount)
    const tasks = records.get('/api/central-agent/tasks')
    const response = await tasks.fetch(new Request('http://central-agent.local/api/central-agent/tasks', { method: 'GET' }))
    assert.equal(response.status, 200, '真实 Host 装配后应能读到空任务列表（不是 503）')
    assert.deepEqual((await response.json()).tasks, [])

    await fiber.dispose()
    assert.equal(records.size, 0, '卸载后不得残留路由')
    // 重新装载仍可用（同一 connection，无重复注册）。
    const reloaded = await ctx.plugin(plugin, { dataDir: dir })
    assert.equal(records.size, uniquePathCount)
    const again = await records
      .get('/api/central-agent/tasks')
      .fetch(new Request('http://central-agent.local/api/central-agent/tasks', { method: 'GET' }))
    assert.equal(again.status, 200)
    await reloaded.dispose()
    assert.equal(records.size, 0)
  } finally {
    await ctx.fiber.dispose()
    // 启动对账是异步 fire-and-forget：等它落定再删临时目录，避免测试残留。
    await new Promise((resolve) => setTimeout(resolve, 25))
    rmSync(dir, { recursive: true, force: true })
  }
})

realTest('真实 Cordis：路由注册失败时加载但不装配 Host 服务（不留不可见后台副作用）', async () => {
  const { Context } = cordis
  const ctx = new Context()
  const records = new Map()
  const hostAccess = { profileContextDirReads: 0 }
  try {
    await ctx.plugin(createConnectionPlugin(records, { failAt: 3 }))
    // Host 服务已就绪：若入口在注册失败后继续装配，就会读取 profileContext 并启动网关/对账。
    await ctx.plugin(createHostServicesPlugin(hostAccess))

    const fiber = await ctx.plugin(plugin, {})
    await fiber // 加载本身不应把插件 fiber 打成 failed（失败只降级）
    assert.equal(records.size, 0, '注册失败必须回滚，不残留半套路由')
    assert.equal(
      hostAccess.profileContextDirReads,
      0,
      '注册失败后不得装配 Host 服务：否则网关订阅、启动对账/复盘会在没有任何 HTTP 入口时继续产生副作用',
    )
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(hostAccess.profileContextDirReads, 0, '不得延迟装配（无重试路径会变成不可控后台）')
  } finally {
    await ctx.fiber.dispose()
  }
})

// ---------------------------------------------------------------- B. 受限 fake（仅分支回归）

/**
 * 受限 fake 上下文。**明确限制**（不可当作真实验证）：
 * - 不模拟 Cordis 服务作用域/依赖就绪时序（注入回调在依赖满足时同步调用）；
 * - 不模拟 effect setup 失败时的 fiber 回滚与失败态；
 * - 属性访问仅允许 `own` 方法或已声明依赖，未声明即抛错（此点与 Cordis 一致，
 *   但不足以证明其他语义）；`get()` 直读服务表（与 Cordis `reflect.get` 一致）。
 * 用途仅为：在无 cordis 安装时，仍能回归 `apply` 的路由注册失败/缺注册表/不探测 webServer
 * 三个**分支**行为。真实注入与生命周期断言只存在于上面的 A 部分。
 */
function createLimitedFakeRuntime() {
  const services = new Map()
  const warnings = []
  const effectDisposers = []
  const accessed = new Set()
  let pending = []
  let disposed = false

  const logger = {
    warn: (message) => warnings.push(String(message)),
    error: () => {},
    info: () => {},
  }

  function flush() {
    if (disposed) return
    for (const item of [...pending]) {
      if (!item.deps.every((name) => services.has(name))) continue
      pending = pending.filter((entry) => entry !== item)
      item.callback(makeContext(item.deps))
    }
  }

  function makeContext(deps = []) {
    const own = {
      logger,
      provide(name, value) {
        if (disposed) throw new Error('fake: cannot provide on a disposed runtime')
        services.set(name, value)
        flush()
      },
      inject(names, callback) {
        if (disposed) throw new Error('fake: cannot inject on a disposed context')
        const item = { deps: [...names], callback }
        pending.push(item)
        flush()
        // 与 Cordis Disposable 对齐：dispose 后仍未触发的注入回调作废。
        return {
          dispose() {
            pending = pending.filter((entry) => entry !== item)
          },
        }
      },
      effect(factory) {
        // 限制：不做 Cordis 的 setup 回滚；factory 抛错会原样冒泡（与真实 effect 的重抛一致）。
        const dispose = factory()
        if (typeof dispose === 'function') effectDisposers.push(dispose)
        return dispose
      },
      get(name) {
        accessed.add(name)
        return services.get(name)
      },
    }
    return new Proxy(own, {
      get(target, prop) {
        if (prop in target) return target[prop]
        if (typeof prop === 'symbol') return undefined
        accessed.add(String(prop))
        if (!deps.includes(prop) && !services.has(prop)) {
          throw new Error(`cannot get property "${String(prop)}" without inject`)
        }
        return services.get(prop)
      },
    })
  }

  const root = makeContext([])
  return {
    root,
    warnings,
    accessed,
    services,
    provide(name, value) {
      if (disposed) throw new Error('fake: cannot provide on a disposed runtime')
      services.set(name, value)
      flush()
      return value
    },
    dispose() {
      disposed = true
      pending = []
      while (effectDisposers.length > 0) effectDisposers.pop()()
    },
  }
}

test('入口静态声明 connection 依赖（不依赖任何上下文语义）', () => {
  assert.deepEqual(plugin.inject, ['connection'], '入口必须声明 export const inject')
  assert.equal(typeof plugin.apply, 'function')
})

test('受限 fake：注册失败时回滚、告警并跳过 Host 装配（分支回归，非注入验证）', () => {
  const runtime = createLimitedFakeRuntime()
  const registry = createFakeFetchRegistry({ failAt: 3 })
  const hostAccess = { reads: 0 }
  runtime.provide('connection', { fetch: registry })
  runtime.provide('sessionController', {})
  runtime.provide('workspaceRegistry', {})
  runtime.provide('sessionPersistence', {})
  runtime.provide('profileContext', {
    get dir() {
      hostAccess.reads += 1
      return null
    },
  })

  assert.doesNotThrow(() => plugin.apply(runtime.root, {}))
  assert.equal(registry.size, 0, '注册失败必须回滚')
  assert.match(runtime.warnings.join('\n'), /路由注册失败/)
  assert.match(runtime.warnings.join('\n'), /跳过 Host 服务装配/)
  assert.equal(hostAccess.reads, 0, '注册失败后不得继续读取 Host 服务')
  runtime.dispose()
})

test('受限 fake：缺少 connection.fetch 时只告警、不抛错、不注册、不装配 Host（分支回归）', () => {
  const runtime = createLimitedFakeRuntime()
  const hostAccess = { reads: 0 }
  runtime.provide('connection', {})
  runtime.provide('sessionController', {})
  runtime.provide('workspaceRegistry', {})
  runtime.provide('sessionPersistence', {})
  runtime.provide('profileContext', {
    get dir() {
      hostAccess.reads += 1
      return null
    },
  })

  assert.doesNotThrow(() => plugin.apply(runtime.root, {}))
  assert.match(runtime.warnings.join('\n'), /connection\.fetch/)
  assert.equal(hostAccess.reads, 0, '没有路由入口时不得启动 Host 装配')
  runtime.dispose()
})

test('受限 fake：入口不再探测 webServer（分支回归）', () => {
  const runtime = createLimitedFakeRuntime()
  const registry = createFakeFetchRegistry()
  runtime.provide('connection', { fetch: registry })

  plugin.apply(runtime.root, { service: Object.freeze({ marker: 'injected-service' }) })
  assert.equal(registry.size, uniquePathCount)
  assert.equal(runtime.accessed.has('webServer'), false, '移除 HTTP 适配后入口不应读取 webServer')
  runtime.dispose()
})

// ------------------------------------------- A2. 生产接线回归（Host 服务先就绪 + 真实 facade）

/**
 * 真实 Cordis 下提供 Host 必需服务；`sessionController.resolveAgent` 返回真实工具上下文里的
 * 同一个 agent 实例（门面用实例相等判定 live agent）。
 */
function createWiredHostServices(agent, hostAccess) {
  return {
    inject: [],
    apply(scope) {
      scope.provide('sessionController', {
        async resolveAgent(sessionId) {
          hostAccess.resolveAgentCalls += 1
          hostAccess.resolveAgentArgs.push(sessionId)
          return { agent }
        },
        async state() {
          return { active: true, running: false, queue: [], pendingInput: [] }
        },
        async wait() {
          return { reason: 'idle', state: { active: true, running: false } }
        },
      })
      scope.provide('workspaceRegistry', {
        async create(path) {
          return { id: `ws:${path}`, path }
        },
      })
      scope.provide('sessionPersistence', {
        async stat() {
          return undefined
        },
        async flush() {},
        async open() {
          throw new Error('unused')
        },
      })
    },
  }
}

realTest('生产接线：Host 服务先就绪时，facade.execute 真正解析 live agent 并成功（不再是 hub/session-not-live）', async () => {
  const { Context } = cordis
  const ctx = new Context()
  const dir = mkdtempSync(join(tmpdir(), 'central-agent-wiring-'))
  const records = new Map()
  const agent = { session: { id: 'hub-session-1', header: { origin: 'web' } } }
  const hostAccess = { resolveAgentCalls: 0, resolveAgentArgs: [] }
  try {
    // 顺序关键：Host 必需服务先就绪，再装载 central-agent（复刻真实 profile：base 插件先加载）。
    await ctx.plugin(createConnectionPlugin(records))
    await ctx.plugin(createWiredHostServices(agent, hostAccess))
    const fiber = await ctx.plugin(plugin, { dataDir: dir })

    assert.equal(records.size, uniquePathCount, '入口必须注册全部唯一路径路由')
    const facade = ctx.get('centralAgent')
    assert.equal(typeof facade?.execute, 'function', 'apply 必须提供稳定的 centralAgent facade 服务')

    const result = await facade.execute({
      operation: 'list_tasks',
      input: {},
      agent,
      signal: AbortSignal.timeout(5000),
      callId: 'call-wiring-1',
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.operation, 'list_tasks')
    assert.deepEqual(result.tasks, [])
    assert.equal(hostAccess.resolveAgentCalls, 1, 'facade 必须真实调用 sessionController.resolveAgent')
    assert.deepEqual(hostAccess.resolveAgentArgs, ['hub-session-1'])

    await fiber.dispose()
    assert.equal(records.size, 0, '卸载后不得残留路由')
  } finally {
    await ctx.fiber.dispose()
    // 启动对账是 fire-and-forget：等它落定再删临时目录。
    await new Promise((resolve) => setTimeout(resolve, 25))
    rmSync(dir, { recursive: true, force: true })
  }
})

realTest('负向对照（隔离旧闭包）：只 inject connection 的上下文直接属性访问会抛错并被 facade 判 session-not-live', async () => {
  const { Context } = cordis
  const ctx = new Context()
  const records = new Map()
  const agent = { session: { id: 'hub-session-1', header: { origin: 'web' } } }
  const hostAccess = { resolveAgentCalls: 0, resolveAgentArgs: [] }
  let child = null
  try {
    await ctx.plugin(createConnectionPlugin(records))
    await ctx.plugin(createWiredHostServices(agent, hostAccess))
    // 复刻旧 index.js 的 attach(child)：child 只声明 connection 依赖。
    await ctx.plugin({
      inject: ['connection'],
      apply(scope) {
        child = scope
      },
    })
    assert.ok(child, '必须拿到只注入 connection 的上下文')

    // 机制证据：未注入的属性访问抛 Cordis 错误；ctx.get 读取正常。
    let directError = null
    try {
      void child.sessionController
    } catch (error) {
      directError = error
    }
    assert.match(
      String(directError?.message),
      /cannot get property "sessionController" without inject/,
      '旧闭包在未注入上下文里的直接属性访问必须抛错',
    )
    assert.notEqual(child.get('sessionController'), undefined, 'ctx.get 在没有 inject 声明时仍可读取服务')

    // 旧 index.js 闭包等价实现：直接属性访问 → 门面把异常吞成 session-not-live。
    const oldFacade = createHubFacade({
      resolveService: () => null,
      resolveAgent: async (id) => (await child.sessionController.resolveAgent(id))?.agent ?? null,
    })
    const failed = await oldFacade.execute({
      operation: 'list_tasks',
      input: {},
      agent,
      signal: AbortSignal.timeout(5000),
      callId: 'call-old',
    })
    assert.equal(failed.ok, false)
    assert.equal(failed.code, 'hub/session-not-live', JSON.stringify(failed))

    // 修复等价实现：ctx.get 读取 → live 校验通过，失败点后移到“服务未就绪”。
    const fixedFacade = createHubFacade({
      resolveService: () => null,
      resolveAgent: async (id) => (await child.get('sessionController').resolveAgent(id))?.agent ?? null,
    })
    const passedLive = await fixedFacade.execute({
      operation: 'list_tasks',
      input: {},
      agent,
      signal: AbortSignal.timeout(5000),
      callId: 'call-fixed',
    })
    assert.equal(passedLive.ok, false)
    assert.equal(passedLive.code, 'hub/not-ready', JSON.stringify(passedLive))
    assert.equal(hostAccess.resolveAgentCalls, 1, '只有 ctx.get 版本真正调用了 resolveAgent')
  } finally {
    await ctx.fiber.dispose()
  }
})

/** 真实 Cordis 下的最小 userQuestions 服务（回答由 behavior 提供，记录请求供断言）。 */
function createUserQuestionsPlugin(behavior) {
  const { Service } = cordis
  return class UserQuestionsStub extends Service {
    constructor(scope) {
      super(scope, 'userQuestions')
    }

    async ask(request) {
      behavior.calls.push(request)
      return behavior.ask(request)
    }
  }
}

function adoptApprove(request) {
  const q = request.questions[0]
  return { answers: [{ id: q.id, selected: ['接管到当前会话'] }] }
}

async function postClarificationTask(records, description) {
  const response = await records.get('/api/central-agent/tasks').fetch(
    new Request('http://central-agent.local/api/central-agent/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description }),
    }),
  )
  assert.equal(response.status, 200)
  const body = await response.json()
  return body.task.id
}

async function readState(dir) {
  return JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))
}

realTest('真实 Cordis：index 接线 adopt_hub 接管确认（userQuestions），确认后绑定落盘', async () => {
  const { Context } = cordis
  const ctx = new Context()
  const dir = mkdtempSync(join(tmpdir(), 'central-agent-adopt-'))
  const records = new Map()
  const behavior = { calls: [], ask: adoptApprove }
  const agent = { session: { id: 'hub-A', header: {} } }
  try {
    await ctx.plugin(createConnectionPlugin(records))
    await ctx.plugin(createHostServicesPlugin({ profileContextDirReads: 0 }, {
      sessionController: { resolveAgent: async (id) => (id === 'hub-A' ? { agent } : null) },
    }))
    await ctx.plugin(createUserQuestionsPlugin(behavior))
    const fiber = await ctx.plugin(plugin, { dataDir: dir })
    const taskId = await postClarificationTask(records, '待澄清需求')

    const facade = ctx.get('centralAgent')
    const adopted = await facade.execute({ operation: 'adopt_hub', input: { taskId }, agent })
    assert.equal(adopted.ok, true, JSON.stringify(adopted))
    assert.equal(adopted.adopted, true)

    const state = await readState(dir)
    assert.equal(state.hubBindings?.[taskId]?.sessionId, 'hub-A', '确认后绑定落盘')
    assert.equal(behavior.calls.length, 1)
    assert.equal(behavior.calls[0].agent, agent, 'ask 收到真实 agent（assertLiveRoot）')
    const question = behavior.calls[0].questions[0]
    assert.ok(question.question.includes(taskId))
    assert.ok(question.question.includes('未绑定'))
    assert.ok(question.question.includes('hub-A'))

    // 已绑定后 adopt 幂等返回 alreadyBound。
    const again = await facade.execute({ operation: 'adopt_hub', input: { taskId }, agent })
    assert.equal(again.ok, true)
    assert.equal(again.alreadyBound, true)

    // 卸载：待确认卡被生命周期 abort，不写绑定。
    const task2 = await postClarificationTask(records, '第二个待澄清需求')
    behavior.ask = (request) => new Promise((resolve, reject) => {
      request.signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      }, { once: true })
    })
    const pendingAdopt = facade.execute({ operation: 'adopt_hub', input: { taskId: task2 }, agent })
    await new Promise((resolve) => setTimeout(resolve, 30))
    await fiber.dispose()
    const aborted = await pendingAdopt
    assert.equal(aborted.ok, false)
    assert.ok(
      ['hub/adoption-not-confirmed', 'hub/aborted'].includes(aborted.code),
      `卸载中的接管应结构化失败：${JSON.stringify(aborted)}`,
    )
    const finalState = await readState(dir)
    assert.equal(finalState.hubBindings?.[task2], undefined, '卸载后不得写入绑定')
  } finally {
    await ctx.fiber.dispose()
    await new Promise((resolve) => setTimeout(resolve, 25))
    rmSync(dir, { recursive: true, force: true })
  }
})

realTest('真实 Cordis：缺少 userQuestions 时 adopt_hub 结构化 unavailable（不崩溃/不写绑定）', async () => {
  const { Context } = cordis
  const ctx = new Context()
  const dir = mkdtempSync(join(tmpdir(), 'central-agent-adopt-missing-'))
  const records = new Map()
  const agent = { session: { id: 'hub-A', header: {} } }
  try {
    await ctx.plugin(createConnectionPlugin(records))
    await ctx.plugin(createHostServicesPlugin({ profileContextDirReads: 0 }, {
      sessionController: { resolveAgent: async (id) => (id === 'hub-A' ? { agent } : null) },
    }))
    const fiber = await ctx.plugin(plugin, { dataDir: dir })
    const taskId = await postClarificationTask(records, '待澄清需求')
    const facade = ctx.get('centralAgent')
    const result = await facade.execute({ operation: 'adopt_hub', input: { taskId }, agent })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'hub/human-confirmation-unavailable', JSON.stringify(result))
    const state = await readState(dir)
    assert.equal(state.hubBindings?.[taskId], undefined)
    await fiber.dispose()
  } finally {
    await ctx.fiber.dispose()
    await new Promise((resolve) => setTimeout(resolve, 25))
    rmSync(dir, { recursive: true, force: true })
  }
})