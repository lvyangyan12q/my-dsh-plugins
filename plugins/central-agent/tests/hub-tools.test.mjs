/**
 * 中枢专用 preset 的薄工具层契约测试（task-4）。
 *
 * 覆盖：
 * 1. 工具定义满足宿主 `ctx.tools.register()` 的 ToolDefinition 契约（真实注册入口）；
 * 2. 只注册一个 `central_agent`，operation 白名单固定，无 shell/fs/subagent/plugin-manager 等旁路；
 * 3. 身份只来自工具运行上下文（agent/callId/signal），拒绝模型自报 sessionId/actionId/by/messageId；
 * 4. 参数白名单按 operation 收紧（request_plan_approval 只有 taskId+planVersion）；
 * 5. facade 未就绪返回结构化 hub/not-ready，不调用业务；
 * 6. 门面契约：ok:false 原样回模型、needsAdoption 透传、不抛错；门面抛错才 fail closed；
 * 7. preset 与 package.json 的装配契约（./hub 导出、bundle patch 数组、preset 内插件清单）。
 *
 * 说明：本仓库测试环境没有 DSH 的 node_modules（`@deepseek-ai/dsh-tools` 不可解析），
 * 因此用下面的契约校验器镜像宿主 `packages/core/tools/src/index.ts:128-152` 与
 * `json-schema.ts` 的校验子集；真实 loader 注册验证留到安装验收。
 */
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, it } from 'node:test'

import {
  HUB_OPERATIONS,
  HUB_TOOL_NAME,
  HUB_TOOL_TIMEOUT_MS,
  MAX_RESULT_CHARS,
  apply as hubApply,
  buildTruncationEnvelope,
  createCentralAgentTool,
  inject,
  name,
  parseToolArgs,
  renderResult,
  resolveFacade,
} from '../src/hub-apply.js'
import { HUB_TASK_EVIDENCE, TASK_EVIDENCE_SCHEMA, projectTaskEvidence } from '../src/task-evidence.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = join(here, '..')

// ---------------------------------------------------------------- 宿主契约校验器

const SUPPORTED_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
const CONSTRAINT_KEYWORDS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const'])
const ANNOTATION_KEYWORDS = new Set(['description', 'title', 'default', 'examples'])
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null'])

/** 镜像宿主 json-schema.ts 的受支持子集校验（只覆盖本工具实际用到的关键字）。 */
function assertSupportedSchema(node, path) {
  assert.equal(typeof node, 'object', `${path} 必须是对象`)
  assert.ok(node !== null && !Array.isArray(node), `${path} 必须是 schema 对象`)
  for (const key of Object.keys(node)) {
    assert.ok(
      CONSTRAINT_KEYWORDS.has(key) || ANNOTATION_KEYWORDS.has(key),
      `${path} 含不受支持的关键字 ${key}`,
    )
  }
  if (node.type !== undefined) assert.ok(SUPPORTED_TYPES.has(node.type), `${path}.type 不受支持`)
  if (node.enum !== undefined) {
    assert.ok(Array.isArray(node.enum), `${path}.enum 必须是数组`)
    assert.ok(SCALAR_TYPES.has(node.type), `${path}.enum 只允许搭配标量 type`)
  }
  if (node.const !== undefined) assert.ok(SCALAR_TYPES.has(node.type), `${path}.const 只允许搭配标量 type`)
  if (node.type === 'object') {
    assert.equal(typeof node.properties, 'object', `${path} 对象必须有 properties`)
    assert.ok(node.properties !== null && !Array.isArray(node.properties), `${path}.properties 必须是对象`)
    for (const [key, child] of Object.entries(node.properties)) {
      assertSupportedSchema(child, `${path}.properties.${key}`)
    }
    if (node.required !== undefined) {
      assert.ok(Array.isArray(node.required), `${path}.required 必须是数组`)
      for (const key of node.required) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(node.properties, key),
          `${path}.required 引用了未声明的属性 ${key}`,
        )
      }
    }
    if (node.additionalProperties !== undefined) {
      assert.equal(typeof node.additionalProperties, 'boolean', `${path}.additionalProperties 必须是布尔`)
    }
  }
  if (node.type === 'array') {
    assert.equal(typeof node.items, 'object', `${path} 数组必须有 items`)
    assertSupportedSchema(node.items, `${path}.items`)
  }
}

/** 镜像宿主 tools/index.ts:128-152 的 ToolDefinition 校验。 */
function assertToolDefinitionContract(definition) {
  assert.ok(definition && typeof definition === 'object', '工具定义必须是对象')
  assert.equal(typeof definition.name, 'string', 'tool.name 必须是字符串')
  assert.notEqual(definition.name, 'run_code', 'run_code 是保留名')
  assert.equal(typeof definition.description, 'string', 'tool.description 必须是字符串')
  assertSupportedSchema(definition.parameters, 'parameters')
  assert.equal(typeof definition.output, 'object', 'tool.output 必须存在')
  assert.ok(definition.output !== null, 'tool.output 不能为 null')
  assert.equal(typeof definition.output.render, 'function', 'tool.output.render 必须是函数')
  assertSupportedSchema(definition.output.schema, 'output.schema')
  if (definition.presentationMeta !== undefined) {
    assert.equal(typeof definition.presentationMeta, 'function')
  }
  if (definition.timeoutMs !== undefined) {
    assert.ok(Number.isFinite(definition.timeoutMs) && definition.timeoutMs > 0, 'timeoutMs 必须是正有限数')
  }
  if (definition.isConcurrencySafe !== undefined) {
    assert.equal(typeof definition.isConcurrencySafe, 'function')
  }
}

// ---------------------------------------------------------------- 测试夹具

function createFacade(result = { ok: true }, options = {}) {
  const calls = []
  return {
    calls,
    async execute(request) {
      calls.push(request)
      if (options.throwError) throw options.throwError
      return typeof result === 'function' ? result(request) : result
    },
  }
}

/**
 * 工具注册表 fake：覆盖 preset 隔离所需的 register/getAll/definitions/restrict 与 tools/change。
 * - `globals` 模拟 root/宿主全局工具（MCP 等）；`getAll(undefined)`/`definitions(undefined)` 只返回它们；
 * - `restrictions` 模拟 scoped restriction 的叠加语义（post-register 的 deny 只增不减才算生效）；
 * - `on(..., { prepend: true })` 复刻 Cordis 监听器顺序，用于验证同步观察者看到的可见性。
 * - `legacyOnly: true` 时只提供 DSH 0.2.2 的 `definitions()`（没有 0.3 的 `getAll()`）。
 */
function createCtx({ facade, facadeService = 'centralAgent', withEffect = true, legacyOnly = false } = {}) {
  const registered = []
  const services = {}
  const globals = []
  const restrictions = []
  const listeners = new Map()
  const disposers = []
  if (facade) services[facadeService] = facade
  const emit = (event) => {
    for (const item of [...(listeners.get(event) ?? [])]) item.fn()
  }
  const on = (event, fn, options) => {
    const item = { fn }
    const list = listeners.get(event) ?? []
    if (options === true || options?.prepend === true) list.unshift(item)
    else list.push(item)
    listeners.set(event, list)
    return () => {
      const current = listeners.get(event) ?? []
      const index = current.indexOf(item)
      if (index >= 0) current.splice(index, 1)
    }
  }
  const listNames = (scope) => {
    const names = scope === undefined
      ? [...globals]
      : [...globals, ...registered.map((definition) => definition.name)]
    return names.map((name) => ({ name }))
  }
  const ctx = {
    registered,
    services,
    globals,
    restrictions,
    listeners,
    disposers,
    emit,
    on,
    addGlobalTool(name) {
      globals.push(name)
      emit('tools/change')
    },
    removeGlobalTool(name) {
      const index = globals.indexOf(name)
      if (index >= 0) globals.splice(index, 1)
      emit('tools/change')
    },
    tools: {
      register(definition) {
        registered.push(definition)
        emit('tools/change')
        return () => {
          const index = registered.indexOf(definition)
          if (index >= 0) registered.splice(index, 1)
          emit('tools/change')
        }
      },
      ...(legacyOnly ? {} : { getAll: listNames }),
      definitions(scope) {
        return listNames(scope)
      },
      restrict(filter) {
        const entry = {
          deny: new Set(filter?.deny ?? []),
          ...(filter?.allow === undefined ? {} : { allow: new Set(filter.allow) }),
        }
        restrictions.push(entry)
        emit('tools/change')
        const dispose = () => {
          const index = restrictions.indexOf(entry)
          if (index >= 0) restrictions.splice(index, 1)
          emit('tools/change')
        }
        entry.dispose = dispose
        return dispose
      },
    },
    get(serviceName) {
      return services[serviceName]
    },
  }
  if (withEffect) {
    ctx.effect = (fn) => {
      const dispose = fn()
      disposers.push(dispose)
      return dispose
    }
  }
  return ctx
}

/** fake ctx 的 agent 视图：合并 globals + registered，再按 active restriction 的 deny/allow 过滤。 */
function agentVisibleNames(ctx) {
  const denied = new Set()
  const allowed = new Set()
  let hasAllow = false
  for (const entry of ctx.restrictions) {
    for (const name of entry.deny) denied.add(name)
    if (entry.allow !== undefined) {
      hasAllow = true
      for (const name of entry.allow) allowed.add(name)
    }
  }
  const names = new Set([...ctx.globals, ...ctx.registered.map((definition) => definition.name)])
  return [...names].filter((name) => !denied.has(name) && (!hasAllow || allowed.has(name))).sort()
}

function createExec(overrides = {}) {
  const controller = new AbortController()
  return {
    callId: 'call-hub-1',
    agent: { id: 'agent-hub', session: { id: 'session-hub', header: { origin: 'root' } } },
    signal: controller.signal,
    ...overrides,
  }
}

function install(ctx, config) {
  hubApply(ctx, config)
  assert.equal(ctx.registered.length, 1, '只注册一个中枢工具')
  return ctx.registered[0]
}

async function run(tool, args, exec = createExec()) {
  return await tool.execute(args, exec)
}

// ---------------------------------------------------------------- 模块与注册契约

describe('central-agent hub 工具层：注册契约', () => {
  it('导出插件元数据与固定 operation 白名单', () => {
    assert.equal(name, 'central-agent-hub')
    assert.deepEqual([...inject], ['tools'])
    assert.equal(typeof hubApply, 'function', '命名导出的 apply 必须是插件入口函数')
    assert.deepEqual([...HUB_OPERATIONS], [
      'submit_analysis',
      'list_tasks',
      'get_task',
      'followup',
      'stop',
      'verify_stop',
      'recovery',
      'adopt_hub',
      'request_plan_approval',
      'request_implementation_start',
      'request_result_acceptance',
      'request_analysis_revision',
    ])
    assert.equal(HUB_TOOL_NAME, 'central_agent')
    assert.ok(HUB_TOOL_TIMEOUT_MS >= 15 * 60 * 1000, '批准操作需要足够的等待时间')
  })

  it('注册的定义满足宿主 ToolDefinition 契约且只有一个工具', () => {
    const ctx = createCtx({ facade: createFacade() })
    const tool = install(ctx)
    assertToolDefinitionContract(tool)
    assert.equal(tool.name, HUB_TOOL_NAME)
    assert.equal(tool.parameters.type, 'object')
    assert.equal(tool.parameters.additionalProperties, false)
    assert.deepEqual(tool.parameters.required, ['operation'])
    assert.deepEqual([...tool.parameters.properties.operation.enum], [...HUB_OPERATIONS])
    assert.equal(
      tool.parameters.properties.sessionId,
      undefined,
      '参数表不得声明身份字段',
    )
    assert.equal(tool.parameters.properties.actionId, undefined)
    assert.equal(tool.parameters.properties.by, undefined)
    assert.equal(tool.parameters.properties.messageId, undefined)
    assert.equal(tool.timeoutMs, HUB_TOOL_TIMEOUT_MS)
    assert.equal(tool.isConcurrencySafe({}), false)
  })

  it('没有 tools 服务时 apply 直接失败（不静默降级）', () => {
    assert.throws(() => hubApply({}), /需要 tools 服务/)
    assert.throws(() => hubApply({ tools: {} }), /需要 tools 服务/)
  })

  it('无 effect 的上下文也能注册（直接注册）', () => {
    const ctx = createCtx({ facade: createFacade() })
    delete ctx.effect
    const tool = install(ctx)
    assert.equal(tool.name, HUB_TOOL_NAME)
  })

  it('loader 形状契约：unwrapExports(default ?? namespace) 后仍携带 inject（真实 preset 路径）', async () => {
    const module = await import(pathToFileURL(join(pluginRoot, 'src', 'hub-apply.js')).href)
    // 复刻 vendor/loader/lib/index.js:811-816 的 unwrapExports：default 优先，否则用 namespace。
    const plugin = module.default ?? module
    // 防假通过：函数对象的 .apply 继承自 Function.prototype，不能证明“插件暴露了 apply”。
    assert.equal(module.default, undefined, 'default 不得吞掉命名导出的 inject（Loader 会优先取 default）')
    assert.ok(Object.hasOwn(plugin, 'apply'), '插件对象必须自带 apply（不是 Function.prototype.apply）')
    assert.equal(typeof plugin.apply, 'function', '插件必须暴露 apply')
    assert.ok(
      Array.isArray(plugin.inject),
      'loader 只读 plugin.inject；导出形状必须让 inject 到达 loader（default 不得吞掉命名导出的 inject）',
    )
    assert.deepEqual([...plugin.inject], ['tools'])
  })
})

// ---------------------------------------------------------------- preset 全局工具隔离

describe('central-agent hub 工具层：preset 全局工具隔离', () => {
  it('缺少 tools.restrict/getAll+definitions 或 ctx.on 时 fail closed，不注册工具', () => {
    const shapes = [
      // 新宿主（0.3）：只有 getAll(scope?)
      { label: 'restrict', tools: { register() { throw new Error('must not register') }, getAll: () => [], restrict: () => () => {} }, remove: 'restrict' },
      { label: 'getAll', tools: { register() { throw new Error('must not register') }, getAll: () => [], restrict: () => () => {} }, remove: 'getAll' },
      // 旧宿主（0.2.2）：只有 definitions(scope?)
      { label: 'restrict', tools: { register() { throw new Error('must not register') }, definitions: () => [], restrict: () => () => {} }, remove: 'restrict' },
      { label: 'definitions', tools: { register() { throw new Error('must not register') }, definitions: () => [], restrict: () => () => {} }, remove: 'definitions' },
    ]
    for (const { label, tools, remove } of shapes) {
      const calls = []
      tools.register = (definition) => {
        calls.push(definition)
        return () => {}
      }
      delete tools[remove]
      assert.throws(
        () => hubApply({ tools, get() {}, on() { return () => {} } }),
        /隔离|restrict|getAll|definitions|on/,
        `${label} 缺失时必须明确失败`,
      )
      assert.equal(calls.length, 0, `${label} 缺失时不得注册工具`)
    }
    const noOn = {
      tools: {
        register() {
          throw new Error('must not register')
        },
        getAll: () => [],
        restrict: () => () => {},
      },
      get() {},
    }
    assert.throws(() => hubApply(noOn), /隔离|restrict|getAll|definitions|on/, 'ctx.on 缺失时必须明确失败')
  })

  it('旧宿主只有 definitions（无 getAll）时仍可隔离；新宿主只调用 getAll', () => {
    const legacy = createCtx({ legacyOnly: true })
    legacy.globals.push('tool-bash')
    install(legacy)
    const denied = new Set(legacy.restrictions.flatMap((entry) => [...entry.deny]))
    assert.ok(denied.has('tool-bash'))
    assert.equal(denied.has('central_agent'), false)

    // 新宿主（0.3）：definitions 已移除；只提供 getAll，隔离仍必须成立。
    const modern = createCtx()
    delete modern.tools.definitions
    modern.globals.push('tool-bash')
    install(modern)
    const modernDenied = new Set(modern.restrictions.flatMap((entry) => [...entry.deny]))
    assert.ok(modernDenied.has('tool-bash'))
    assert.equal(modernDenied.has('central_agent'), false)
  })

  it('用动态 deny 隔离 preset scope 的全局工具，central_agent 保持唯一', () => {
    const ctx = createCtx()
    ctx.globals.push('tool-bash', 'mcp__server__tool')
    install(ctx)
    assert.equal(ctx.registered.length, 1)
    assert.equal(ctx.registered[0].name, 'central_agent')
    const denied = new Set(ctx.restrictions.flatMap((entry) => [...entry.deny]))
    assert.deepEqual([...denied].sort(), ['mcp__server__tool', 'tool-bash'])
    assert.equal(denied.has('central_agent'), false, '不能把 preset 自己的工具 deny 掉')
  })

  it('晚注册全局工具：同步刷新，先安装新 restriction 再释放旧（无无约束可见窗口）', () => {
    const ctx = createCtx()
    ctx.globals.push('global-a')
    install(ctx)
    const snapshots = []
    ctx.on('tools/change', () => {
      snapshots.push({
        count: ctx.restrictions.length,
        denied: new Set(ctx.restrictions.flatMap((entry) => [...entry.deny])),
        globals: [...ctx.globals],
      })
    })
    ctx.addGlobalTool('mcp-late')
    assert.ok(snapshots.length > 0, '晚注册必须触发同步刷新')
    for (const snapshot of snapshots) {
      for (const name of snapshot.globals) {
        assert.ok(snapshot.denied.has(name), `同步观察者看到了未隔离的 ${name}`)
      }
      assert.ok(snapshot.count >= 1, '不得出现 restriction 数量为 0 的可见窗口')
    }
    assert.ok(snapshots.some((snapshot) => snapshot.count >= 2), '替换期间应存在新旧 restriction 叠加（先装后释放）')
    const denied = new Set(ctx.restrictions.flatMap((entry) => [...entry.deny]))
    assert.ok(denied.has('global-a') && denied.has('mcp-late'))
    assert.equal(ctx.restrictions.length, 1, '旧 restriction 最终应被释放')
  })

  it('全局工具移除后重算 deny，不残留为可见', () => {
    const ctx = createCtx()
    ctx.globals.push('global-a', 'global-b')
    install(ctx)
    ctx.removeGlobalTool('global-b')
    const denied = new Set(ctx.restrictions.flatMap((entry) => [...entry.deny]))
    assert.deepEqual([...denied].sort(), ['global-a'])
    assert.equal(ctx.restrictions.length, 1)
  })

  it('dispose 释放 restriction 与 tools/change 监听，不再拦截后续全局工具', () => {
    const ctx = createCtx()
    ctx.globals.push('global-a')
    install(ctx)
    const dispose = ctx.disposers[0]
    assert.equal(typeof dispose, 'function')
    dispose()
    assert.equal(ctx.restrictions.length, 0)
    assert.equal(ctx.registered.length, 0)
    ctx.addGlobalTool('global-after-dispose')
    assert.equal(ctx.restrictions.length, 0)
    assert.deepEqual(ctx.listeners.get('tools/change') ?? [], [])
  })

  it('全局层已有同名 central_agent（apply 前）：deny 不得隐藏 preset 自己的工具', () => {
    const ctx = createCtx()
    ctx.globals.push('central_agent', 'host-global')
    install(ctx)
    const denied = new Set(ctx.restrictions.flatMap((entry) => [...entry.deny]))
    assert.equal(denied.has('central_agent'), false, 'deny 必须排除本插件工具名')
    assert.ok(denied.has('host-global'), '其他全局工具仍必须隔离')
    assert.deepEqual(agentVisibleNames(ctx), ['central_agent'], 'agent 视图必须仍能看到 preset 的 central_agent')
  })

  it('同名 central_agent 在 apply 后晚注册：动态刷新仍不得隐藏 preset 自己的工具', () => {
    const ctx = createCtx()
    ctx.globals.push('host-global')
    install(ctx)
    ctx.addGlobalTool('central_agent')
    const denied = new Set(ctx.restrictions.flatMap((entry) => [...entry.deny]))
    assert.equal(denied.has('central_agent'), false)
    assert.deepEqual(agentVisibleNames(ctx), ['central_agent'])
  })

  it('多个 prepend listener 的 nested tools/change：最终与同步观察者都不得漏隔离', () => {
    const ctx = createCtx()
    ctx.globals.push('host-global')
    install(ctx)
    const observed = []
    let once = true
    // 后注册且 prepend：排到 hub listener 之前，并在事件处理中再注册一个全局工具（nested emit）。
    ctx.on('tools/change', () => {
      if (!once) return
      once = false
      ctx.addGlobalTool('nested-global')
    }, { prepend: true })
    ctx.on('tools/change', () => {
      observed.push(agentVisibleNames(ctx))
    })
    ctx.addGlobalTool('outer-global')
    const denied = new Set(ctx.restrictions.flatMap((entry) => [...entry.deny]))
    assert.ok(denied.has('outer-global') && denied.has('nested-global'), '外层与 nested 全局工具都必须被 deny')
    assert.deepEqual(agentVisibleNames(ctx), ['central_agent'])
    for (const visible of observed) {
      assert.deepEqual(visible, ['central_agent'], `同步观察者不得看到未隔离的全局工具：${JSON.stringify(visible)}`)
    }
    assert.equal(ctx.restrictions.length, 1, '收敛后只保留一个 restriction')
  })
})
// ---------------------------------------------------------------- 门面就绪与身份来源

describe('central-agent hub 工具层：门面与身份', () => {
  it('facade 未就绪返回结构化 hub/not-ready，且不调用任何业务', async () => {
    const ctx = createCtx()
    const tool = install(ctx)
    const text = await run(tool, { operation: 'list_tasks' })
    const body = JSON.parse(text)
    assert.equal(body.ok, false)
    assert.equal(body.code, 'hub/not-ready')
    assert.equal(body.operation, 'list_tasks')
    assert.equal(resolveFacade(ctx), null)
    assert.equal(ctx.services.centralAgent, undefined)
  })

  it('门面晚于激活就绪时仍可工作（每次调用动态解析）', async () => {
    const ctx = createCtx()
    const tool = install(ctx)
    const first = JSON.parse(await run(tool, { operation: 'recovery' }))
    assert.equal(first.code, 'hub/not-ready')
    const facade = createFacade({ ok: true, operation: 'recovery', tasks: [] })
    ctx.services.centralAgent = facade
    const text = await run(tool, { operation: 'recovery' })
    assert.deepEqual(JSON.parse(text), { ok: true, operation: 'recovery', tasks: [] })
    assert.equal(facade.calls.length, 1)
  })

  it('允许测试/替代实现通过 config.facade 注入门面', async () => {
    const facade = createFacade({ ok: true, operation: 'list_tasks', tasks: [] })
    const ctx = createCtx()
    const tool = install(ctx, { facade })
    const text = await run(tool, { operation: 'list_tasks' })
    assert.equal(JSON.parse(text).ok, true)
    assert.equal(facade.calls.length, 1)
  })

  it('缺少真实运行上下文 agent 时 fail closed，且不调用门面', async () => {
    const facade = createFacade()
    const tool = install(createCtx({ facade }))
    await assert.rejects(run(tool, { operation: 'list_tasks' }, createExec({ agent: undefined })), /agent/)
    await assert.rejects(run(tool, { operation: 'list_tasks' }, createExec({ agent: null })), /agent/)
    assert.equal(facade.calls.length, 0)
  })

  it('缺少宿主 callId / signal 时 fail closed', async () => {
    const facade = createFacade()
    const tool = install(createCtx({ facade }))
    await assert.rejects(run(tool, { operation: 'list_tasks' }, createExec({ callId: '' })), /callId/)
    await assert.rejects(run(tool, { operation: 'list_tasks' }, createExec({ signal: undefined })), /取消信号/)
    assert.equal(facade.calls.length, 0)
  })

  it('已取消的 signal 不产生任何门面调用', async () => {
    const facade = createFacade()
    const tool = install(createCtx({ facade }))
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      run(tool, { operation: 'list_tasks' }, createExec({ signal: controller.signal })),
      /已取消/,
    )
    assert.equal(facade.calls.length, 0)
  })

  it('服务已声明但当前 scope 不可读时 fail closed（直接属性访问抛错也不外溢）', async () => {
    const ctx = {
      tools: {
        register(definition) {
          this.definition = definition
          return () => {}
        },
        definitions() {
          return []
        },
        restrict() {
          return () => {}
        },
      },
      on() {
        return () => {}
      },
      get() {
        return undefined
      },
      get centralAgent() {
        // 真实 Cordis 4 在未 inject 的作用域读取已声明属性时抛这个错。
        throw new Error('cannot get property "centralAgent" without inject')
      },
    }
    hubApply(ctx)
    const tool = ctx.tools.definition
    assert.equal(typeof tool.execute, 'function')
    assert.equal(resolveFacade(ctx), null)
    const text = await run(tool, { operation: 'list_tasks' })
    assert.equal(JSON.parse(text).code, 'hub/not-ready')
  })

  it('模型自报 sessionId/actionId/by/messageId 一律拒绝，且不调用门面', async () => {
    const facade = createFacade()
    const tool = install(createCtx({ facade }))
    for (const field of ['sessionId', 'actionId', 'by', 'messageId']) {
      await assert.rejects(
        run(tool, { operation: 'list_tasks', [field]: 'x' }),
        /不接受字段/,
        `${field} 必须被拒绝`,
      )
    }
    assert.equal(facade.calls.length, 0)
  })
})

// ---------------------------------------------------------------- 参数白名单

describe('central-agent hub 工具层：参数白名单', () => {
  const facade = () => createFacade({ ok: true })

  it('未知 operation 与未知字段被拒绝', async () => {
    const f = facade()
    const tool = install(createCtx({ facade: f }))
    await assert.rejects(run(tool, { operation: 'accept_result' }), /operation/)
    await assert.rejects(run(tool, { operation: 'resume' }), /operation/)
    await assert.rejects(run(tool, { operation: 'list_tasks', extra: 1 }), /未知字段/)
    assert.equal(f.calls.length, 0)
  })

  it('字段不属于该 operation 时拒绝', async () => {
    const f = facade()
    const tool = install(createCtx({ facade: f }))
    await assert.rejects(run(tool, { operation: 'get_task', taskId: 't1', reason: 'x' }), /不属于 operation/)
    await assert.rejects(run(tool, { operation: 'list_tasks', taskId: 't1' }), /不属于 operation/)
    assert.equal(f.calls.length, 0)
  })

  it('必填字段缺失时拒绝', async () => {
    const f = facade()
    const tool = install(createCtx({ facade: f }))
    const required = [
      ['submit_analysis', 'description'],
      ['get_task', 'taskId'],
      ['followup', 'taskId'],
      ['stop', 'taskId'],
      ['verify_stop', 'taskId'],
      ['adopt_hub', 'taskId'],
      ['request_plan_approval', 'taskId'],
      ['request_implementation_start', 'taskId'],
    ]
    for (const [operation, field] of required) {
      await assert.rejects(
        run(tool, { operation }),
        new RegExp(`缺少必填字段 ${field}`),
        `${operation} 缺少 ${field} 必须被拒绝`,
      )
    }
    assert.equal(f.calls.length, 0)
  })

  it('字段类型与空值被拒绝', async () => {
    const f = facade()
    const tool = install(createCtx({ facade: f }))
    await assert.rejects(run(tool, { operation: 'submit_analysis', description: '' }), /非空字符串/)
    await assert.rejects(run(tool, { operation: 'submit_analysis', description: 'x', workspaces: [] }), /非空字符串数组/)
    await assert.rejects(
      run(tool, { operation: 'submit_analysis', description: 'x', workspaces: ['a', 1] }),
      /每一项必须是非空字符串/,
    )
    await assert.rejects(run(tool, { operation: 'stop', taskId: 't1', waitTimeoutMs: -1 }), /正数/)
    assert.equal(f.calls.length, 0)
  })

  it('request_plan_approval 只接受 taskId 与 planVersion（不接受范围/文案）', async () => {
    const f = facade()
    const tool = install(createCtx({ facade: f }))
    for (const field of ['scopeSummary', 'workspaces', 'note']) {
      await assert.rejects(
        run(tool, { operation: 'request_plan_approval', taskId: 't1', [field]: 'x' }),
        /未知字段|不属于 operation/,
        `${field} 不得进入批准请求`,
      )
    }
    assert.equal(f.calls.length, 0)
  })

  it('request_implementation_start 只接受 taskId（不接受 planVersion/能力/guard/绑定字段）', async () => {
    const f = facade()
    const tool = install(createCtx({ facade: f }))
    for (const field of ['planVersion', 'actionId', 'grantedBy', 'expectedHubBinding', 'expectedStartBinding', 'guard']) {
      await assert.rejects(
        run(tool, { operation: 'request_implementation_start', taskId: 't1', [field]: 'x' }),
        /不接受字段|未知字段|不属于 operation/,
        `${field} 不得进入开始实施确认请求`,
      )
    }
    assert.equal(f.calls.length, 0)
  })

  it('request_analysis_revision 只接受 taskId（不接受来源/阻断/版本/授权字段）', async () => {
    const f = facade()
    const tool = install(createCtx({ facade: f }))
    for (const field of ['expectedBinding', 'hubBinding', 'binding', 'actionId', 'sourceReportId', 'sourceReviewId', 'blocking', 'planVersion']) {
      await assert.rejects(
        run(tool, { operation: 'request_analysis_revision', taskId: 't1', [field]: 'x' }),
        /不接受字段|未知字段|不属于 operation/,
        `${field} 不得进入只读修订确认请求`,
      )
    }
    assert.equal(f.calls.length, 0)
  })

  it('request_result_acceptance 只接受 taskId（不接受 binding/hubBinding/actionId/能力字段）', async () => {
    const f = facade()
    const tool = install(createCtx({ facade: f }))
    for (const field of ['expectedBinding', 'expectedHubBinding', 'binding', 'hubBinding', 'actionId', 'resolver', 'resultDigest']) {
      await assert.rejects(
        run(tool, { operation: 'request_result_acceptance', taskId: 't1', [field]: 'x' }),
        /不接受字段|未知字段|不属于 operation/,
        `${field} 不得进入结果验收确认请求`,
      )
    }
    assert.equal(f.calls.length, 0)
  })
})

// ---------------------------------------------------------------- operation → facade 映射

describe('central-agent hub 工具层：operation 映射', () => {
  const cases = [
    ['submit_analysis', { description: '分析告警重复', workspace: 'F:/p', title: 'T', topic: 'k' }, { description: '分析告警重复', title: 'T', workspace: 'F:/p', topic: 'k' }],
    ['submit_analysis', { description: '分析告警重复', workspaces: ['F:/a', 'F:/b'], taskId: 't1' }, { description: '分析告警重复', workspaces: ['F:/a', 'F:/b'], taskId: 't1' }],
    ['list_tasks', {}, {}],
    ['get_task', { taskId: 't1' }, { taskId: 't1' }],
    ['followup', { taskId: 't1', content: '先做第一种', kind: 'answer', questionId: 'q1' }, { taskId: 't1', content: '先做第一种', kind: 'answer', questionId: 'q1' }],
    ['stop', { taskId: 't1', reason: '用户要求', waitTimeoutMs: 5000 }, { taskId: 't1', reason: '用户要求', waitTimeoutMs: 5000 }],
    ['verify_stop', { taskId: 't1', waitTimeoutMs: 3000 }, { taskId: 't1', waitTimeoutMs: 3000 }],
    ['recovery', {}, {}],
    ['adopt_hub', { taskId: 't1' }, { taskId: 't1' }],
    ['request_plan_approval', { taskId: 't1', planVersion: 'plan-2' }, { taskId: 't1', planVersion: 'plan-2' }],
    ['request_implementation_start', { taskId: 't1' }, { taskId: 't1' }],
    ['request_result_acceptance', { taskId: 't1' }, { taskId: 't1' }],
    ['request_analysis_revision', { taskId: 't1' }, { taskId: 't1' }],
  ]

  for (const [operation, args, expectedInput] of cases) {
    it(`${operation} 仅透传白名单字段并携带宿主身份`, async () => {
      const facade = createFacade({ ok: true, operation })
      const tool = install(createCtx({ facade }))
      const exec = createExec()
      const text = await run(tool, { operation, ...args }, exec)
      assert.deepEqual(JSON.parse(text), { ok: true, operation })
      assert.equal(facade.calls.length, 1)
      const request = facade.calls[0]
      assert.equal(request.operation, operation)
      assert.deepEqual(request.input, expectedInput)
      assert.equal(request.agent, exec.agent, '必须传同一个 live agent 实例')
      assert.equal(request.callId, exec.callId)
      assert.equal(request.signal, exec.signal)
      assert.equal(Object.prototype.hasOwnProperty.call(request, 'sessionId'), false)
      assert.equal(Object.prototype.hasOwnProperty.call(request, 'actionId'), false)
      assert.equal(Object.prototype.hasOwnProperty.call(request, 'by'), false)
    })
  }

  it('needsAdoption 结构化透传，不抛错、不改写', async () => {
    const facade = createFacade({
      ok: false,
      operation: 'submit_analysis',
      code: 'hub/task-unbound',
      needsAdoption: true,
      taskId: 't1',
    })
    const tool = install(createCtx({ facade }))
    const text = await run(tool, { operation: 'submit_analysis', description: 'x' })
    assert.deepEqual(JSON.parse(text), {
      ok: false,
      operation: 'submit_analysis',
      code: 'hub/task-unbound',
      needsAdoption: true,
      taskId: 't1',
    })
  })

  it('门面抛错时工具 fail closed（不吞掉故障）', async () => {
    const facade = createFacade({}, { throwError: new Error('boom') })
    const tool = install(createCtx({ facade }))
    await assert.rejects(run(tool, { operation: 'list_tasks' }), /中枢门面调用失败：boom/)
  })

  it('门面返回不可序列化结果时 fail closed', async () => {
    const circular = {}
    circular.self = circular
    const facade = createFacade(circular)
    const tool = install(createCtx({ facade }))
    await assert.rejects(run(tool, { operation: 'list_tasks' }), /不可序列化/)
  })

  it('renderResult 超限时返回可 JSON.parse 的截断封套并保留关键字段', () => {
    const big = {
      ok: false,
      operation: 'get_task',
      code: 'hub/task-unbound',
      needsAdoption: true,
      taskId: 't1',
      planVersion: 'plan-2',
      blob: 'x'.repeat(MAX_RESULT_CHARS * 2),
    }
    const text = renderResult('get_task', big)
    assert.ok(text.length <= MAX_RESULT_CHARS, '封套本身不得超过上限')
    const body = JSON.parse(text)
    assert.equal(body.ok, false)
    assert.equal(body.code, 'hub/output-truncated')
    assert.equal(body.truncated, true)
    assert.equal(body.needsAdoption, true, 'needsAdoption 必须保留')
    assert.equal(body.taskId, 't1', 'taskId 必须保留')
    assert.equal(body.planVersion, 'plan-2')
    assert.equal(body.originalOk, false)
    assert.equal(body.originalCode, 'hub/task-unbound')
    assert.equal(typeof body.preview, 'string')

    const oversizedSuccess = JSON.parse(renderResult('get_task', {
      ok: true,
      operation: 'get_task',
      task: { blob: 'y'.repeat(MAX_RESULT_CHARS * 2) },
    }))
    assert.equal(oversizedSuccess.ok, false, '超限结果不能冒充成功')
    assert.equal(oversizedSuccess.code, 'hub/output-truncated')

    assert.deepEqual(JSON.parse(renderResult('list_tasks', 'plain')), 'plain')
    assert.equal(renderResult('list_tasks', undefined), 'null')
  })

  it('renderResult 截断保留 adopt 写后事实：accepted/bindingCommitted/settledBinding/binding.bound:null', () => {
    const big = {
      ok: false,
      operation: 'adopt_hub',
      code: 'hub/binding-unverified',
      accepted: true,
      bindingCommitted: true,
      adopted: false,
      started: true,
      alreadyBound: false,
      binding: { bound: null, taskId: 't1' },
      settledBinding: { sessionId: 'hub-A', boundAt: '2026-01-01T00:00:00.000Z' },
      needsAdoption: true,
      taskId: 't1',
      task: { blob: 'x'.repeat(MAX_RESULT_CHARS * 2) },
    }
    const text = renderResult('adopt_hub', big)
    assert.ok(text.length <= MAX_RESULT_CHARS, `封套不得超过上限：${text.length}`)
    const body = JSON.parse(text)
    assert.equal(body.ok, false)
    assert.equal(body.code, 'hub/output-truncated')
    assert.equal(body.accepted, true, 'accepted 必须保留')
    assert.equal(body.bindingCommitted, true, 'bindingCommitted 必须保留')
    assert.equal(body.binding.bound, null, '已提交但未知：bound 必须是 null，不能变 false')
    assert.equal(body.binding.taskId, 't1')
    assert.deepEqual(body.settledBinding, { sessionId: 'hub-A', boundAt: '2026-01-01T00:00:00.000Z' })
    assert.equal(body.needsAdoption, true)
    assert.equal(body.adopted, false, 'adopted:false 不能变 true')
    assert.equal(body.started, true)
    assert.equal(body.alreadyBound, false)
  })

  it('renderResult 截断保留开始实施关键事实：accepted/started/dispatched/needsAdoption/bindingUnverified/needsVerification/uncertain', () => {
    const text = renderResult('request_implementation_start', {
      ok: false,
      operation: 'request_implementation_start',
      code: 'implementation/start-outcome-unknown',
      accepted: true,
      started: false,
      dispatched: null,
      needsAdoption: true,
      bindingUnverified: true,
      needsVerification: true,
      uncertain: true,
      taskId: 't1',
      blob: 'x'.repeat(MAX_RESULT_CHARS * 2),
    })
    assert.ok(text.length <= MAX_RESULT_CHARS, `封套不得超过上限：${text.length}`)
    const body = JSON.parse(text)
    assert.equal(body.code, 'hub/output-truncated')
    assert.equal(body.accepted, true)
    assert.equal(body.started, false)
    assert.equal(body.dispatched, null)
    assert.equal(body.needsAdoption, true)
    assert.equal(body.bindingUnverified, true)
    assert.equal(body.needsVerification, true)
    assert.equal(body.uncertain, true)
  })

  it('renderResult 截断不改变保留字段的布尔/null 语义', () => {
    const text = renderResult('adopt_hub', {
      ok: true,
      operation: 'adopt_hub',
      accepted: false,
      bindingCommitted: false,
      binding: { bound: null, taskId: 't1' },
      settledBinding: null,
      adopted: false,
      alreadyBound: true,
      started: false,
      task: { blob: 'z'.repeat(MAX_RESULT_CHARS * 2) },
    })
    assert.ok(text.length <= MAX_RESULT_CHARS)
    const body = JSON.parse(text)
    assert.equal(body.accepted, false)
    assert.equal(body.bindingCommitted, false)
    assert.equal(body.adopted, false)
    assert.equal(body.alreadyBound, true)
    assert.equal(body.started, false)
    assert.equal(body.binding.bound, null)
    assert.equal(body.settledBinding, null, 'null 不能变成对象或字符串')
  })

  it('renderResult 保留字段自身极大时最终 JSON 仍不超上限（不能只缩 preview）', () => {
    const text = renderResult('adopt_hub', {
      ok: true,
      operation: 'adopt_hub',
      accepted: true,
      bindingCommitted: true,
      message: 'm'.repeat(MAX_RESULT_CHARS * 2),
      settledBinding: {
        sessionId: 's'.repeat(MAX_RESULT_CHARS),
        boundAt: 'b'.repeat(MAX_RESULT_CHARS),
        huge: 'h'.repeat(MAX_RESULT_CHARS),
      },
      binding: { bound: null, taskId: 't'.repeat(20_000) },
      outcome: 'o'.repeat(20_000),
      blob: 'x'.repeat(MAX_RESULT_CHARS * 2),
    })
    assert.ok(text.length <= MAX_RESULT_CHARS, `最终 JSON 必须 <= 上限，实际 ${text.length}`)
    const body = JSON.parse(text)
    assert.equal(body.accepted, true)
    assert.equal(body.bindingCommitted, true)
    assert.equal(body.binding.bound, null)
    assert.equal(typeof body.settledBinding.sessionId, 'string')
    assert.ok(body.settledBinding.sessionId.length < MAX_RESULT_CHARS, '关键字段自身必须被有界')
    assert.ok(Array.isArray(body.settledBinding.omittedKeys) && body.settledBinding.omittedKeys.includes('huge'), '被省略字段需明确列出')
  })

  it('renderResult 未超限时原样透传（含 adopt 事实字段）', () => {
    const result = {
      ok: true,
      operation: 'adopt_hub',
      adopted: true,
      accepted: true,
      bindingCommitted: true,
      binding: { bound: true, taskId: 't1', sessionId: 'hub-A', boundAt: '2026-01-01T00:00:00.000Z' },
      settledBinding: null,
      alreadyBound: false,
      taskId: 't1',
    }
    assert.deepEqual(JSON.parse(renderResult('adopt_hub', result)), result, '未超限不得改变任何字段')
  })

  it('renderResult 反例：保留字段全为控制字符键大对象 + 20k blob，最终仍 <= 上限且不伪造布尔', () => {
    const massiveObject = () => Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => ['\u0000'.repeat(60) + i, 'x'.repeat(10)]),
    )
    const result = { blob: 'b'.repeat(20_000) }
    for (const key of [
      'operation', 'taskId', 'planVersion', 'dispatched', 'needsAdoption', 'hubBinding', 'binding',
      'outcome', 'message', 'accepted', 'bindingCommitted', 'settledBinding', 'started', 'adopted', 'alreadyBound',
    ]) {
      result[key] = massiveObject()
    }
    const text = renderResult('adopt_hub', result)
    assert.ok(text.length <= MAX_RESULT_CHARS, `最终 JSON 超限：${text.length}`)
    const body = JSON.parse(text)
    assert.equal(body.ok, false)
    assert.equal(body.code, 'hub/output-truncated')
    assert.equal(body.accepted, undefined, '无效类型必须省略，不得伪造成 Boolean')
    assert.equal(body.bindingCommitted, undefined)
    assert.equal(body.dispatched, undefined)
    // binding/settledBinding 的 schema 是“对象或 null”：对象类型有效，按低预算摘要展示而不是伪造/丢弃。
    assert.equal(typeof body.settledBinding, 'object')
    assert.ok(body.settledBinding !== null && typeof body.settledBinding.summary === 'string')
    assert.equal(typeof body.binding, 'object')
    assert.ok(body.binding !== null && typeof body.binding.summary === 'string')
    assert.ok(Array.isArray(body.omittedInvalidFields), '省略字段必须有说明')
    for (const key of [
      'accepted', 'bindingCommitted', 'started', 'adopted', 'alreadyBound', 'dispatched', 'needsAdoption',
    ]) {
      assert.ok(body.omittedInvalidFields.includes(key), `omittedInvalidFields 应包含 ${key}`)
    }
    assert.ok(body.note.includes('片段'), 'note 不得声称 preview 是完整内容')
  })

  it('renderResult 反例变体：恶意对象下 binding.bound:null 与合法布尔仍保留', () => {
    const weirdKey = '\u0000'.repeat(60) + 'k'
    const result = {
      ok: false,
      operation: 'adopt_hub',
      code: 'hub/binding-unverified',
      accepted: true,
      bindingCommitted: true,
      started: false,
      adopted: false,
      alreadyBound: false,
      binding: {
        bound: null,
        taskId: 't1',
        [weirdKey]: 'v'.repeat(20_000),
        ['\u0000'.repeat(60) + 'other']: 'w'.repeat(20_000),
      },
      blob: 'b'.repeat(20_000),
    }
    const text = renderResult('adopt_hub', result)
    assert.ok(text.length <= MAX_RESULT_CHARS, `最终 JSON 超限：${text.length}`)
    const body = JSON.parse(text)
    assert.equal(body.accepted, true)
    assert.equal(body.bindingCommitted, true)
    assert.equal(body.started, false)
    assert.equal(body.adopted, false)
    assert.equal(body.alreadyBound, false)
    assert.equal(body.binding.bound, null, 'binding.bound:null 不能被改写')
    assert.ok(Array.isArray(body.binding.omittedKeys), 'binding 内被省略 key 需说明')
  })

  const AT = '2026-11-19T10:00:00.000Z'
  const evidenceView = () => ({
    id: 'task-729a53de29b4',
    status: 'approved',
    plan: { version: 'plan-1' },
    approval: {
      id: 'approval-c05122e32e81',
      planVersion: 'plan-1',
      grantedAt: AT,
      workspaces: ['F:/ws'],
      scopeSummary: 'SECRET-SCOPE',
      grantedBy: { kind: 'user', actionId: 'SECRET-ACTION' },
    },
    activeApprovalId: 'approval-c05122e32e81',
    worktree: null,
    implementation: null,
    attempts: [{ id: 'attempt-analysis', kind: 'analysis', status: 'completed', phase: null, startedAt: AT, endedAt: AT }],
    stop: null,
    updatedAt: AT,
  })

  it('renderResult get_task 超限时保留有界 taskState（来自非枚举 symbol，不复制正文/授权凭证）', () => {
    const evidence = projectTaskEvidence(evidenceView())
    const result = {
      ok: true,
      operation: 'get_task',
      task: { id: 'task-729a53de29b4', description: 'd'.repeat(20_000) },
      hubBinding: 'bound',
      needsAdoption: false,
    }
    Object.defineProperty(result, HUB_TASK_EVIDENCE, { value: evidence, enumerable: false, configurable: false })

    const text = renderResult('get_task', result)
    assert.ok(text.length <= MAX_RESULT_CHARS, `封套不得超过上限：${text.length}`)
    const body = JSON.parse(text)
    assert.equal(body.ok, false)
    assert.equal(body.code, 'hub/output-truncated')
    assert.equal(body.originalOk, true, '读取本身成功的事实必须保留')
    assert.equal(body.taskId, 'task-729a53de29b4', 'get_task 成功结果原本无顶层 taskId，必须从证据补上')
    assert.deepEqual(body.taskState, evidence)
    assert.equal(body.taskState.worktree, null)
    assert.equal(body.taskState.implementation, null)
    assert.equal(body.taskState.attempts.total, 1)
    assert.ok(!text.includes('SECRET-SCOPE'), '不得复制批准范围正文')
    assert.ok(!text.includes('SECRET-ACTION'), '不得复制 actionId/授权凭证')
  })

  it('renderResult 未超限时完整结果不变：非枚举证据不进入 JSON', () => {
    const result = {
      ok: true,
      operation: 'get_task',
      task: { id: 'task-1', status: 'approved' },
      hubBinding: 'bound',
      needsAdoption: false,
    }
    Object.defineProperty(result, HUB_TASK_EVIDENCE, {
      value: projectTaskEvidence({ id: 'task-1', status: 'approved' }),
      enumerable: false,
      configurable: false,
    })
    const text = renderResult('get_task', result)
    assert.equal(text, JSON.stringify(result), '完整结果必须字节不变')
    assert.equal(JSON.parse(text).taskState, undefined)
  })

  it('renderResult 无 symbol 时从 task 回退投影：缺失/非法标 unavailable，不伪造 false/null', () => {
    const body = JSON.parse(renderResult('get_task', {
      ok: true,
      operation: 'get_task',
      task: { id: 123, status: 'approved', approval: false, worktree: 'x', attempts: null },
      hubBinding: 'bound',
      needsAdoption: false,
      blob: 'x'.repeat(20_000),
    }))
    assert.ok(body.taskState)
    assert.equal(Object.prototype.hasOwnProperty.call(body.taskState, 'id'), false)
    assert.ok(body.taskState.unavailable.includes('id'))
    assert.equal(Object.prototype.hasOwnProperty.call(body.taskState, 'approval'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(body.taskState, 'worktree'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(body.taskState, 'attempts'), false)
    assert.equal(body.taskState.status, 'approved')
    assert.equal(JSON.stringify(body.taskState).includes('false'), false)
  })

  it('renderResult 只对 get_task 增加 taskState；其他 operation 截断封套保持原语义', () => {
    const body = JSON.parse(renderResult('stop', {
      ok: true,
      operation: 'stop',
      outcome: 'stopping',
      task: { id: 'task-1', status: 'stopping' },
      blob: 'x'.repeat(20_000),
    }))
    assert.equal(body.code, 'hub/output-truncated')
    assert.equal(body.taskState, undefined, '本任务不扩展 stop/verify_stop 的截断证据')
    assert.equal(body.note.includes('taskState'), false)
  })

  it('renderResult 封套不变量：≤12k、taskState≤3k 且 schema 合法、note 声明截断（不断言最小封套分支）', () => {
    const long = (size) => 'x'.repeat(size)
    const worst = projectTaskEvidence({
      id: long(80),
      status: long(40),
      plan: { version: long(80) },
      approval: { id: long(80), planVersion: long(80), grantedAt: long(40), workspaces: [long(240), long(240), long(240), long(240)] },
      activeApprovalId: long(80),
      implementation: { attemptId: long(80), status: long(40), sandboxMode: long(40), startedAt: long(40) },
      worktree: { path: long(240), branch: long(200), baseCommit: long(64), created: true, reused: false, dirtyAtStart: true },
      attempts: Array.from({ length: 8 }, (_, index) => ({
        id: `attempt-${index}${long(68)}`,
        kind: long(40),
        status: long(40),
        phase: long(40),
        startedAt: long(40),
        endedAt: long(40),
      })),
      stop: { status: 'stopped', stopEpoch: 1, fence: true },
      updatedAt: long(40),
    })
    const result = {
      ok: true,
      operation: 'get_task',
      task: { id: 'task-1' },
      hubBinding: 'bound',
      needsAdoption: false,
      blob: 'b'.repeat(30_000),
    }
    Object.defineProperty(result, HUB_TASK_EVIDENCE, { value: worst, enumerable: false, configurable: false })

    const text = renderResult('get_task', result)
    assert.ok(text.length <= MAX_RESULT_CHARS, `封套不得超过上限：${text.length}`)
    const body = JSON.parse(text)
    assert.ok(body.taskState)
    assert.ok(JSON.stringify(body.taskState).length <= 3000, 'taskState 不得超过 3000')
    assert.equal(body.taskState.schema, TASK_EVIDENCE_SCHEMA)
    assert.equal(body.taskState.id, long(80))
    assert.equal(body.taskState.approval.id, long(80))
    assert.equal(body.taskState.attempts.total, 8)
    assert.equal(body.taskState.attempts.truncated, true)
    assert.equal(typeof body.preview, 'string')
    assert.ok(body.note.includes('preview'), 'note 必须声明 preview 是截断片段')

    // 病态保留字段 + 外来 symbol：任何路径仍必须 <=12k，且 taskState 缺省或 schema 合法。
    const massiveObject = () => Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => ['\u0000'.repeat(60) + index, 'x'.repeat(10)]),
    )
    const pathological = { blob: 'b'.repeat(40_000), task: { id: 'task-1' } }
    for (const key of [
      'operation', 'taskId', 'planVersion', 'dispatched', 'needsAdoption', 'hubBinding', 'binding',
      'outcome', 'message', 'accepted', 'bindingCommitted', 'settledBinding', 'started', 'adopted', 'alreadyBound',
    ]) {
      pathological[key] = massiveObject()
    }
    Object.defineProperty(pathological, HUB_TASK_EVIDENCE, {
      value: { id: 'task-1', status: 'approved', injectedKey: `LEAK-${'z'.repeat(2500)}` },
      enumerable: false,
      configurable: false,
    })
    const pathologicalText = renderResult('get_task', pathological)
    assert.ok(pathologicalText.length <= MAX_RESULT_CHARS, `病态封套不得超过上限：${pathologicalText.length}`)
    assert.ok(!pathologicalText.includes('LEAK-'), '外来 symbol 的未知正文不得进入封套')
    const pathologicalBody = JSON.parse(pathologicalText)
    if (pathologicalBody.taskState) {
      assert.equal(pathologicalBody.taskState.schema, TASK_EVIDENCE_SCHEMA)
      assert.ok(JSON.stringify(pathologicalBody.taskState).length <= 3000)
    }
  })

  it('恶意 symbol：未知键/注入正文不进入 taskState；schema 不合法时回退真实 task 投影', () => {
    const base = () => ({
      ok: true,
      operation: 'get_task',
      task: { id: 'task-1', status: 'approved', approval: { id: 'approval-real' } },
      hubBinding: 'bound',
      needsAdoption: false,
      blob: 'b'.repeat(30_000),
    })

    const wrongSchema = base()
    Object.defineProperty(wrongSchema, HUB_TASK_EVIDENCE, {
      value: { id: 'task-1', status: 'approved', approval: null, injectedKey: `LEAK-${'z'.repeat(2500)}` },
      enumerable: false,
      configurable: false,
    })
    const wrongText = renderResult('get_task', wrongSchema)
    const wrongBody = JSON.parse(wrongText)
    assert.ok(!wrongText.includes('LEAK-'))
    assert.ok(wrongBody.taskState)
    assert.equal(wrongBody.taskState.schema, TASK_EVIDENCE_SCHEMA)
    assert.equal(wrongBody.taskState.approval.id, 'approval-real', '非法 carried 必须回退真实 task 投影')
    assert.equal(wrongBody.taskState.injectedKey, undefined)

    const validSchema = base()
    Object.defineProperty(validSchema, HUB_TASK_EVIDENCE, {
      value: { schema: TASK_EVIDENCE_SCHEMA, truncated: true, id: 'task-1', status: 'approved', injectedKey: `LEAK-${'z'.repeat(2500)}` },
      enumerable: false,
      configurable: false,
    })
    const validText = renderResult('get_task', validSchema)
    const validBody = JSON.parse(validText)
    assert.ok(!validText.includes('LEAK-'), '合法 schema 也必须白名单重建，未知键不得透传')
    assert.equal(validBody.taskState.schema, TASK_EVIDENCE_SCHEMA)
    assert.equal(validBody.taskState.id, 'task-1')
    assert.equal(validBody.taskState.injectedKey, undefined)
    assert.ok(JSON.stringify(validBody.taskState).length <= 3000)
  })

  it('不可 clone/抛错 symbol 安全降级：renderResult 不抛错且封套有界', () => {
    const base = () => ({ ok: true, operation: 'get_task', hubBinding: 'bound', needsAdoption: false, blob: 'b'.repeat(30_000) })

    const withFunction = base()
    Object.defineProperty(withFunction, HUB_TASK_EVIDENCE, {
      value: { id: 'task-1', status: 'approved', f() {} },
      enumerable: false,
      configurable: false,
    })
    assert.doesNotThrow(() => renderResult('get_task', withFunction))

    const withProxy = base()
    Object.defineProperty(withProxy, HUB_TASK_EVIDENCE, {
      value: new Proxy({ id: 'task-1' }, {
        get() { throw new Error('boom-get') },
        ownKeys() { throw new Error('boom-keys') },
      }),
      enumerable: false,
      configurable: false,
    })
    assert.doesNotThrow(() => renderResult('get_task', withProxy))

    for (const result of [withFunction, withProxy]) {
      const text = renderResult('get_task', result)
      assert.ok(text.length <= MAX_RESULT_CHARS)
      assert.doesNotThrow(() => JSON.parse(text))
    }
  })

  it('固定最小封套（注入上限=900）真实执行：保留 booleanFacts/binding.bound/taskState 且 <= 上限', () => {
    const long = (size) => 'x'.repeat(size)
    const worst = projectTaskEvidence({
      id: long(80),
      status: long(40),
      plan: { version: long(80) },
      approval: { id: long(80), planVersion: long(80), grantedAt: long(40), workspaces: [long(240), long(240), long(240), long(240)] },
      attempts: Array.from({ length: 8 }, (_, index) => ({
        id: `attempt-${index}${long(68)}`,
        kind: long(40),
        status: long(40),
        phase: long(40),
        startedAt: long(40),
        endedAt: long(40),
      })),
    })
    const result = {
      ok: true,
      operation: 'get_task',
      accepted: true,
      dispatched: false,
      binding: { bound: null, taskId: 'task-1' },
      settledBinding: null,
      task: { id: 'task-1' },
      blob: 'b'.repeat(5000),
    }
    Object.defineProperty(result, HUB_TASK_EVIDENCE, { value: worst, enumerable: false, configurable: false })

    const envelope = buildTruncationEnvelope('get_task', result, 5000, { maxResultChars: 900 })
    const text = JSON.stringify(envelope)
    assert.ok(text.length <= 900, `最小封套不得超过注入上限：${text.length}`)
    assert.equal(envelope.ok, false)
    assert.equal(envelope.code, 'hub/output-truncated')
    assert.equal(envelope.truncated, true)
    assert.equal(envelope.operation, 'get_task')
    assert.equal(envelope.originalLength, 5000)
    assert.equal(envelope.note, '输出超过工具上限；仅保留关键事实字段。', '必须真实进入最小封套分支')
    assert.equal(envelope.accepted, true)
    assert.equal(envelope.dispatched, false)
    assert.deepEqual(envelope.binding, { bound: null })
    assert.equal(envelope.settledBinding, null)
    assert.ok(envelope.taskState, '最小封套仍应保留有界 taskState')
    assert.equal(envelope.taskState.schema, TASK_EVIDENCE_SCHEMA)
  })

  it('buildTruncationEnvelope 注入上限非法/小于 700 → RangeError；700 合法', () => {
    for (const bad of [0, 5, 150, 699, -1, 1.5, '700', null]) {
      assert.throws(
        () => buildTruncationEnvelope('get_task', { ok: true }, 1, { maxResultChars: bad }),
        RangeError,
        `非法/过小注入上限必须 RangeError：${String(bad)}`,
      )
    }
    assert.doesNotThrow(() => buildTruncationEnvelope('get_task', { ok: true }, 1, { maxResultChars: 700 }))
  })
})

// ---------------------------------------------------------------- parseToolArgs 单元

describe('central-agent hub 工具层：参数解析器', () => {
  it('拒绝非对象参数', () => {
    assert.throws(() => parseToolArgs(null), /JSON 对象/)
    assert.throws(() => parseToolArgs([]), /JSON 对象/)
    assert.throws(() => parseToolArgs('x'), /JSON 对象/)
  })

  it('null/undefined 可选字段视为省略', () => {
    assert.deepEqual(parseToolArgs({ operation: 'stop', taskId: 't1', reason: null }), {
      operation: 'stop',
      input: { taskId: 't1' },
    })
    assert.deepEqual(parseToolArgs({ operation: 'stop', taskId: 't1', reason: undefined }), {
      operation: 'stop',
      input: { taskId: 't1' },
    })
  })
})

// ---------------------------------------------------------------- preset / package 装配契约

describe('central-agent hub preset 装配契约', () => {
  const allowedPluginNames = new Set([
    '@deepseek-ai/dsh-agent-preset',
    '@deepseek-ai/dsh-persona',
    '@deepseek-ai/dsh-time-context',
    'dsh-central-agent/hub',
  ])

  it('preset patch 只挂 persona、时间上下文与中枢薄工具', () => {
    const patchPath = join(pluginRoot, 'presets', 'central-hub.patch.yml')
    assert.ok(existsSync(patchPath), 'preset patch 必须存在')
    const source = readFileSync(patchPath, 'utf8')
    const declared = [...source.matchAll(/^\s*-?\s*name:\s*'?([A-Za-z@][A-Za-z0-9@./_-]*)'?\s*$/gmu)]
      .map((match) => match[1].trim())
    assert.ok(declared.includes('@deepseek-ai/dsh-agent-preset'), '必须声明 preset 行')
    assert.ok(declared.includes('@deepseek-ai/dsh-persona'), '必须挂 persona')
    assert.ok(declared.includes('dsh-central-agent/hub'), '必须挂中枢薄工具')
    for (const pluginName of declared) {
      assert.ok(
        allowedPluginNames.has(pluginName),
        `preset 不得挂载 ${pluginName}（禁止 shell/fs/web/subagent/plugin-manager/PTC 旁路）`,
      )
    }
    assert.match(source, /id:\s*central-hub/u)
    assert.match(source, /id:\s*preset-central-hub/u)
    // 主审要求：先区分新任务/续接/信息不足；正文留执行会话不妨碍交付结论；
    // 接管调用即触发独立确认卡（不是“确认后才调用”）；不批准/不派发；
    // 未确认不写绑定，写后异常保留已提交事实、按返回核对归属、不自动回滚；
    // 开始实施/验收/集成仍未接通；不承诺全异步原子；确认端口/依赖缺失的 fail-closed 降级保留。
    assert.match(source, /新任务/u)
    assert.match(source, /followup 关联原任务/u)
    assert.match(source, /信息不足/u)
    assert.match(source, /先给结论/u)
    assert.match(source, /不会自动开始修改/u)
    assert.match(source, /接管需要\*\*独立的用户确认\*\*/u)
    assert.match(source, /应用户要求接管时调用 adopt_hub/u)
    assert.match(source, /只有卡片明确确认才写绑定/u)
    assert.match(source, /不批准方案、不派发执行/u)
    assert.match(source, /未确认不写绑定/u)
    assert.match(source, /写后异常保留已提交事实，按返回结果核对归属，不自动回滚/u)
    // L4：开始实施对话入口接通，但只经独立确认卡；不得替用户确认/自动开始；
    // 拒绝/未确认不产生实施事实；accepted/started 以真实返回核对；不承诺全异步原子。
    assert.match(source, /request_implementation_start/u)
    assert.match(source, /开始实施.*独立确认/u)
    assert.match(source, /不代表验收/u)
    assert.match(source, /不得替用户批准/u)
    assert.match(source, /用户只批准方案时不得自动确认开始/u)
    assert.match(source, /不要承诺全异步原子/u)
    assert.match(source, /确认端口未就绪或依赖缺失返回不可用/u)
    assert.doesNotMatch(source, /用户确认后才调用 adopt_hub/u)
    assert.doesNotMatch(source, /不与并发接管原子隔离/u)
  })

  it('工具描述：接管触发独立确认卡、写后异常不回滚、端口缺失 fail-closed', () => {
    const tool = createCentralAgentTool({})
    const description = tool.description
    assert.match(description, /应用户要求接管时调用 adopt_hub/u)
    assert.match(description, /独立的用户确认卡/u)
    assert.match(description, /只有卡片明确确认才写绑定/u)
    assert.match(description, /未确认不写绑定/u)
    assert.match(description, /写后异常保留已提交事实/u)
    assert.match(description, /不自动回滚/u)
    assert.match(description, /hub\/not-ready/u)
    assert.match(description, /hub\/human-confirmation-unavailable/u)
    assert.doesNotMatch(description, /确认后才调用 adopt_hub/u)
    assert.doesNotMatch(description, /未确认或失败不写绑定/u)
    assert.match(description, /request_implementation_start/u)
    assert.match(description, /taskId/u)
    assert.match(description, /不代表验收/u)
    assert.doesNotMatch(description, /不包含开始实施/u)
  })

  it('package.json 暴露 ./hub 且 bundle 同时应用宿主与 preset 两层 patch', () => {
    const manifest = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'))
    assert.equal(manifest.exports['./hub'], './src/hub-apply.js')
    assert.deepEqual(manifest.dsh.bundle.patch, [
      './cordis.patch.yml',
      './presets/central-hub.patch.yml',
    ])
    for (const relative of manifest.dsh.bundle.patch) {
      assert.ok(existsSync(join(pluginRoot, relative)), `${relative} 必须存在`)
    }
    assert.ok(manifest.files.includes('presets/*.patch.yml'))
    assert.ok(existsSync(join(pluginRoot, manifest.exports['./hub'])))
  })

  it('preset 工具定义不引入被禁止工具或身份参数', () => {
    const ctx = createCtx({ facade: createFacade() })
    const tool = install(ctx)
    const serialized = JSON.stringify(tool)
    for (const forbidden of ['tool-bash', 'tool-pwsh', 'tool-fs', 'tool-web', 'tool-subagent', 'plugin-manager', 'run_code']) {
      assert.equal(serialized.includes(forbidden), false, `工具定义不得包含 ${forbidden}`)
    }
    assert.equal(typeof createCentralAgentTool, 'function')
  })
})

// ---------------------------------------------------------------- 真实 Cordis / 真实 tools 契约

/**
 * 真实宿主契约测试：加载 checkout 里已构建的 Cordis、SystemPrompt、ToolsService，
 * 不镜像任何校验逻辑。找不到构建产物时 skip（本仓库自身没有 DSH node_modules）。
 * checkout 可用 `DSH_CHECKOUT` 覆盖，默认 F:/ai-project/deepseek-harness。
 */
const CHECKOUT = (process.env.DSH_CHECKOUT ?? 'F:/ai-project/deepseek-harness').trim()
const REAL_MODULE_PATHS = {
  cordis: join(CHECKOUT, 'vendor', 'cordis', 'lib', 'index.js'),
  tools: join(CHECKOUT, 'packages', 'core', 'tools', 'lib', 'index.js'),
  systemPrompt: join(CHECKOUT, 'packages', 'core', 'system-prompt', 'lib', 'index.js'),
  scope: join(CHECKOUT, 'packages', 'core', 'scope', 'lib', 'index.js'),
  nativeToolRegistry: join(CHECKOUT, 'packages', 'core', 'tool-registry-native', 'lib', 'index.js'),
}

async function loadRealDsh() {
  for (const filePath of Object.values(REAL_MODULE_PATHS)) {
    if (!existsSync(filePath)) return null
  }
  try {
    const [cordis, tools, systemPrompt, scope, nativeRegistry] = await Promise.all([
      import(pathToFileURL(REAL_MODULE_PATHS.cordis).href),
      import(pathToFileURL(REAL_MODULE_PATHS.tools).href),
      import(pathToFileURL(REAL_MODULE_PATHS.systemPrompt).href),
      import(pathToFileURL(REAL_MODULE_PATHS.scope).href),
      import(pathToFileURL(REAL_MODULE_PATHS.nativeToolRegistry).href),
    ])
    if (typeof cordis.Context !== 'function') return null
    if (typeof cordis.Service !== 'function') return null
    if (typeof tools.ToolsService !== 'function' || typeof tools.assertSupportedJsonSchema !== 'function') return null
    if (typeof systemPrompt.SystemPrompt !== 'function') return null
    if (typeof scope.createScope !== 'function' || typeof scope.bindScopeParent !== 'function') return null
    if (typeof nativeRegistry.apply !== 'function') return null
    return {
      Context: cordis.Context,
      Service: cordis.Service,
      ToolsService: tools.ToolsService,
      assertSupportedJsonSchema: tools.assertSupportedJsonSchema,
      SystemPrompt: systemPrompt.SystemPrompt,
      createScope: scope.createScope,
      bindScopeParent: scope.bindScopeParent,
      // 0.4 起 ToolsService 需要作用域选定根注册表（原生或 PTC）后才能 getAll；测试挂真实原生根。
      nativeToolRegistry: nativeRegistry,
    }
  } catch {
    return null
  }
}

const REAL_DSH = await loadRealDsh()
const realSkip = REAL_DSH === null ? `未找到真实 DSH 构建：${CHECKOUT}` : false

describe('central-agent hub 工具层：真实 Cordis 契约', () => {
  it('ctx.get 无需声明 inject 即可动态读取；子上下文可见；缺失返回 undefined 而不是抛错', { skip: realSkip }, async () => {
    const { Context } = REAL_DSH
    const root = new Context()
    // Cordis get(name, strict=true)：未提供时返回 undefined（vendor/cordis/lib/index.js:1141-1154）。
    assert.equal(root.get('centralAgent'), undefined, '缺失服务必须返回 undefined')

    const facade = createFacade({ ok: true, operation: 'list_tasks', tasks: [] })
    const registered = []
    root.provide('centralAgent', facade)
    root.provide('tools', {
      register(definition) {
        registered.push(definition)
        return () => {}
      },
      getAll() {
        return []
      },
      definitions() {
        return []
      },
      restrict() {
        return () => {}
      },
    })
    const child = root.extend({})
    assert.equal(child.get('centralAgent'), facade, 'preset 子作用域必须能看到 Host 提供的服务')

    hubApply(child)
    assert.equal(registered.length, 1)
    const text = await registered[0].execute({ operation: 'list_tasks' }, createExec())
    assert.equal(JSON.parse(text).ok, true)
    assert.equal(facade.calls.length, 1)

    // 另一个没有门面的真实上下文：工具返回结构化 hub/not-ready，不抛错。
    const bare = new Context()
    const bareRegistered = []
    bare.provide('tools', {
      register(definition) {
        bareRegistered.push(definition)
        return () => {}
      },
      getAll() {
        return []
      },
      definitions() {
        return []
      },
      restrict() {
        return () => {}
      },
    })
    hubApply(bare)
    const notReady = JSON.parse(await bareRegistered[0].execute({ operation: 'recovery' }, createExec()))
    assert.equal(notReady.code, 'hub/not-ready')
  })

  it('真实 SystemPrompt + ToolsService 接受本工具定义；execute 返回 output.schema 声明的字符串', { skip: realSkip }, async () => {
    const { Context, ToolsService, SystemPrompt, assertSupportedJsonSchema } = REAL_DSH
    const root = new Context()
    const facade = createFacade({ ok: true, operation: 'get_task', task: { id: 't1', status: 'reviewed' } })
    root.provide('centralAgent', facade)
    new SystemPrompt(root, SystemPrompt.Config({}))
    new ToolsService(root)

    const definition = createCentralAgentTool(root, {})
    // 真实 tools 校验子集（不是镜像实现），证明参数 schema 在宿主被接受。
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.parameters))
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.output.schema))

    const dispose = root.tools.register(definition)
    assert.equal(typeof dispose, 'function')

    const canonical = await definition.execute(
      { operation: 'get_task', taskId: 't1' },
      createExec(),
    )
    // ToolDefinition.execute 必须返回 output.schema 声明的 canonical JSON 值（此处为 string）。
    assert.equal(typeof canonical, 'string')
    assert.equal(JSON.parse(canonical).task.id, 't1')
    // 真实宿主用 output.render(args, canonical) 产出模型可见 ContentBlock。
    assert.deepEqual(definition.output.render({ operation: 'get_task' }, canonical), [
      { type: 'text', text: canonical },
    ])
    dispose()
  })

  it('真实 tools 注册会拒绝缺少 output.render 的定义（对照，证明测试确实经过宿主校验）', { skip: realSkip }, () => {
    const { Context, ToolsService, SystemPrompt } = REAL_DSH
    const root = new Context()
    new SystemPrompt(root, SystemPrompt.Config({}))
    new ToolsService(root)
    assert.throws(
      () => root.tools.register({ name: 'broken', description: 'x', parameters: { type: 'object', properties: {} } }),
      /output/,
    )
  })

  it('真实 Cordis loader 形状激活：namespace 插件在 sibling tools fiber 下激活并注册工具', { skip: realSkip }, async () => {
    const { Context, Service } = REAL_DSH
    // tools 由 sibling 插件 fiber 提供（与真实 loader entry 拓扑一致），而不是 root 直接 provide。
    class ToolsStub extends Service {
      constructor(scope) {
        super(scope, 'tools')
        this.registered = []
      }
      register(definition) {
        this.registered.push(definition)
        return () => {}
      }
      getAll() {
        return []
      }
      definitions() {
        return []
      }
      restrict() {
        return () => {}
      }
    }
    const root = new Context()
    const facade = createFacade({ ok: true, operation: 'list_tasks', tasks: [] })
    root.provide('centralAgent', facade)
    await root.plugin(ToolsStub)
    const module = await import(pathToFileURL(join(pluginRoot, 'src', 'hub-apply.js')).href)
    // 复刻真实 loader：generated row 经 vendor/loader/lib/index.js:583-591 + :811-816 后拿到这个 plugin。
    const plugin = module.default ?? module
    await root.plugin(plugin, {})
    const registered = root.get('tools').registered
    assert.equal(registered.length, 1, '激活后必须注册 central_agent 工具')
    // 覆盖 ctx.get('centralAgent') 动态解析（不要求 inject centralAgent）。
    const body = JSON.parse(await registered[0].execute({ operation: 'list_tasks' }, createExec()))
    assert.equal(body.ok, true)
    assert.equal(facade.calls.length, 1)
  })

  it('负向对照：无 inject 的旧插件形状在同一 sibling tools 拓扑下复现 GUI 错误', { skip: realSkip }, async () => {
    const { Context, Service } = REAL_DSH
    class ToolsStub extends Service {
      constructor(scope) {
        super(scope, 'tools')
        this.registered = []
      }
      register(definition) {
        this.registered.push(definition)
        return () => {}
      }
      getAll() {
        return []
      }
      definitions() {
        return []
      }
      restrict() {
        return () => {}
      }
    }
    const root = new Context()
    await root.plugin(ToolsStub)
    const module = await import(pathToFileURL(join(pluginRoot, 'src', 'hub-apply.js')).href)
    // 命名 apply 函数本身没有 inject 属性——等价于“default 导出胜出后丢失 inject”的旧形状。
    let failure = null
    try {
      await root.plugin(module.apply, {})
    } catch (error) {
      failure = error
    }
    assert.equal(
      failure?.message,
      'cannot get property "tools" without inject',
      '该负向对照保证上一条用例确实覆盖了 GUI preset broken 的缺 inject 路径，而不是假通过',
    )
  })

  it('真实 Cordis+scope：preset scope 隔离全局工具，central_agent 唯一；晚注册/移除/释放同步生效', { skip: realSkip }, async () => {
    const { Context, ToolsService, SystemPrompt, createScope, bindScopeParent, nativeToolRegistry } = REAL_DSH
    const toolOf = (name) => ({
      name,
      description: name,
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: () => [] },
      execute: async () => 'ok',
    })
    const root = new Context()
    new SystemPrompt(root, SystemPrompt.Config({}))
    new ToolsService(root)
    await root.plugin(nativeToolRegistry)
    root.tools.register(toolOf('host-global'))
    const presetKey = {}
    const preset = createScope(root, presetKey)
    const module = await import(pathToFileURL(join(pluginRoot, 'src', 'hub-apply.js')).href)
    await preset.ctx.plugin(module.default ?? module)
    const agentKey = {}
    const agent = createScope(root, agentKey)
    bindScopeParent(agentKey, presetKey)
    // 宿主 API 随版本变化：0.3.x 用 getAll(scope)，0.2.2 用 definitions(scope)。
    const listTools = typeof root.tools.getAll === 'function'
      ? (scope) => root.tools.getAll(scope)
      : (scope) => root.tools.definitions(scope)
    const names = (scope) => listTools(scope).map((tool) => tool.name).sort()

    assert.deepEqual(names(agentKey), ['central_agent'], 'agent scope 只应看到 preset 工具')
    assert.ok(names(undefined).includes('host-global'), 'root 全局视图不受 preset restriction 影响')
    const otherKey = {}
    const other = createScope(root, otherKey)
    assert.ok(names(otherKey).includes('host-global'), '其他 scope 不受影响')

    // 晚注册：同一 tools/change 批次里，后续同步观察者就必须看到隔离已生效（prepend 顺序）。
    const observed = []
    root.on('tools/change', () => { observed.push(names(agentKey)) })
    const disposeLate = root.tools.register(toolOf('mcp-late'))
    assert.deepEqual(names(agentKey), ['central_agent'])
    assert.ok(observed.length > 0, '晚注册必须触发同步刷新')
    assert.ok(observed.every((visible) => !visible.includes('mcp-late')), '同步观察者不得看到晚注册的全局工具')

    disposeLate()
    assert.deepEqual(names(agentKey), ['central_agent'])

    await preset.dispose()
    assert.ok(names(agentKey).includes('host-global'), 'preset 释放后 restriction 必须移除')
    assert.equal(names(agentKey).includes('central_agent'), false)

    await agent.dispose()
    await other.dispose()
  })
})
