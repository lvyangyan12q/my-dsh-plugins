/**
 * 模拟宿主 `connection.fetch.register(spec)` 的**真实契约**（安全审计 P0-1 修复）。
 *
 * 真实宿主的 exact Fetch 路由以 **path** 为键：同一路径第二次注册直接抛错，`methods` 只是
 * 该路由声明可处理的方法集合；浏览器 `/api` 前缀桥接层按 pathname 命中路由，再按请求方法
 * 调用同一个 `fetch`。参见 DSH 实现
 * `packages/client/connection/src/rpc-host.ts`（`fetchRoutes.has(route.path)` 抛错、
 * `route.methods.has(request.method)` 命中）与 `createSharedFetchHandler`。
 *
 * 本 fake 刻意**不做** `path+method` 粒度注册：只有这样，"同路径多方法"在真实宿主上的
 * 注册失败才会在测试里暴露。同时校验路径位于 `/api` 之下、methods 非空且不重复。
 *
 * 兼容既有调用方：
 * - `register(spec)` 返回注销函数；
 * - `specs` 是 `Map<path, spec>`（spec.methods 是聚合后的数组）；
 * - `invoke(method, url, body)` 按真实命中顺序（pathname → method）调用，未命中抛错。
 */
import assert from 'node:assert/strict'

const API_BASE = '/api/'
const FETCH_METHODS = new Set(['GET', 'HEAD', 'POST'])

function assertRoute(spec) {
  assert.equal(typeof spec?.path, 'string', 'exact Fetch 路由必须有 path')
  assert.ok(spec.path.startsWith(API_BASE), `exact Fetch 路由必须位于 /api 之下：${spec.path}`)
  assert.ok(!spec.path.endsWith('/'), `exact Fetch 路由不能以 / 结尾：${spec.path}`)
  assert.ok(
    Array.isArray(spec.methods) && spec.methods.length > 0,
    `exact Fetch 路由必须声明至少一个方法：${spec.path}`,
  )
  const methods = new Set(spec.methods)
  assert.equal(methods.size, spec.methods.length, `exact Fetch 路由重复声明方法：${spec.path}`)
  for (const method of spec.methods) {
    assert.ok(FETCH_METHODS.has(method), `exact Fetch 路由声明了不支持的方法 ${method}：${spec.path}`)
  }
  assert.equal(typeof spec.fetch, 'function', `exact Fetch 路由必须有 fetch：${spec.path}`)
}

/**
 * @param {{ failAt?: number | null }} [options] `failAt`：第 N 次 register 抛错（1 起算），
 *   用于断言 `registerRoutes` 的失败回滚。
 */
export function createFakeFetchRegistry({ failAt = null } = {}) {
  /** @type {Map<string, { path: string, methods: string[], requestBody: string, fetch: Function }>} */
  const specs = new Map()
  let registerCount = 0

  return {
    specs,
    get size() {
      return specs.size
    },
    register(spec) {
      registerCount += 1
      if (failAt !== null && registerCount === failAt) {
        throw new Error(`fake 注册表按计划失败（第 ${registerCount} 次 register）`)
      }
      assertRoute(spec)
      if (specs.has(spec.path)) {
        throw new Error(`connection: exact Fetch route ${JSON.stringify(spec.path)} is already registered`)
      }
      const entry = {
        path: spec.path,
        methods: [...spec.methods],
        // null 表示注册方没有声明：POST 路由必须显式声明 buffered（真实契约里该字段必填）。
        requestBody: 'requestBody' in spec ? spec.requestBody : null,
        fetch: spec.fetch,
      }
      specs.set(spec.path, entry)
      return () => {
        specs.delete(spec.path)
      }
    },
    async invoke(method, url, body) {
      const parsed = new URL(url, 'http://127.0.0.1:3080')
      const spec = specs.get(parsed.pathname)
      if (!spec || !spec.methods.includes(method)) {
        throw new Error(`没有注册路由：${method} ${url}`)
      }
      const init = { method, headers: {} }
      if (body !== undefined) {
        // 与真实桥接一致：有 body 即按 JSON 声明 content-type；非 JSON 文本仍走 415 分支。
        init.headers['content-type'] = 'application/json'
        init.body = typeof body === 'string' ? body : JSON.stringify(body)
      }
      return spec.fetch(new Request(parsed, init))
    },
  }
}
