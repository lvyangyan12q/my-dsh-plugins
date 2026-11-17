/**
 * 模拟宿主 `connection.fetch.register(spec)`：收集路由并按 Request 调用。
 * 用于 HTTP 适配层测试（查询/恢复/通知路由），不加载真实宿主。
 */
import assert from 'node:assert/strict'

export function createFakeFetchRegistry() {
  const specs = new Map()
  return {
    specs,
    register(spec) {
      specs.set(`${spec.path} ${spec.methods.join(',')}`, spec)
      return () => specs.delete(`${spec.path} ${spec.methods.join(',')}`)
    },
    async invoke(method, url, body) {
      const parsed = new URL(url, 'http://127.0.0.1:3080')
      const spec = [...specs.values()].find((item) => item.path === parsed.pathname && item.methods.includes(method))
      assert.ok(spec, `没有注册路由：${method} ${url}`)
      const init = { method, headers: {} }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = typeof body === 'string' ? body : JSON.stringify(body)
      }
      return spec.fetch(new Request(parsed, init))
    },
  }
}
