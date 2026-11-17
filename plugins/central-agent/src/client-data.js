/**
 * 中枢客户端传输层（票 26）。
 *
 * 只把视图模型构造的请求描述符（`{ method, path, query, body }`）发到 Host 已有的
 * `connection.fetch` 路由，并把响应归一成 `{ ok, status, body }` / `{ ok:false, status, transportError }`。
 * 视图层再用 `describeApiError` 把失败映射为可读状态。
 *
 * 边界：
 * - 不重试、不缓存、不补数据；
 * - 不抛异常给 UI（网络错误也返回结果对象），避免 React 渲染中断；
 * - 浏览器侧使用同源 `fetch`；`connection.fetch` 路由在真实浏览器中的可达性尚未验收
 *   （Host README 已标注），失败会显示明确错误，不用模拟数据兜底。
 */

const JSON_CONTENT_TYPE = 'application/json'

function unavailableTransport(reason) {
  return { ok: false, status: 0, body: null, transportError: reason }
}

/**
 * 创建传输函数。
 * @param {{ fetchImpl?: ((input: string, init: object) => Promise<Response>) | null, basePath?: string }} [options]
 *   `fetchImpl` 省略时用全局 `fetch`；显式传 `null` 表示当前环境没有可用传输。
 * @returns {(request: { method?: string, path: string, query?: Record<string, string | number | boolean>, body?: unknown, signal?: AbortSignal }) => Promise<object>}
 */
export function createTransport({ fetchImpl, basePath = '' } = {}) {
  const doFetch = fetchImpl === undefined ? globalThis.fetch?.bind(globalThis) : fetchImpl

  return async function request(descriptor = {}) {
    if (typeof doFetch !== 'function') {
      return unavailableTransport('当前环境没有可用的 fetch 实现，无法连接中枢服务')
    }
    if (typeof descriptor.path !== 'string' || descriptor.path.trim() === '') {
      return unavailableTransport('请求缺少 path，未发送')
    }
    const method = (descriptor.method ?? 'GET').toUpperCase()
    const query = descriptor.query && typeof descriptor.query === 'object' ? descriptor.query : null
    let url = `${basePath}${descriptor.path}`
    if (query) {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue
        params.set(key, String(value))
      }
      const serialized = params.toString()
      if (serialized !== '') url += `?${serialized}`
    }
    const init = { method, headers: {} }
    if (descriptor.signal) init.signal = descriptor.signal
    if (method !== 'GET' && method !== 'HEAD' && descriptor.body !== undefined) {
      init.headers['content-type'] = JSON_CONTENT_TYPE
      init.body = JSON.stringify(descriptor.body)
    }

    let response
    try {
      response = await doFetch(url, init)
    } catch (error) {
      return unavailableTransport(String(error?.message ?? error))
    }
    if (!response || typeof response.status !== 'number') {
      return unavailableTransport('中枢服务返回了无法识别的响应对象')
    }

    let body = null
    let parseError = null
    try {
      const text = await response.text()
      if (text !== '') body = JSON.parse(text)
    } catch (error) {
      parseError = String(error?.message ?? error)
    }

    if (!response.ok) {
      // 错误体不是 JSON 时保持 body=null，由 describeApiError 按状态码给出明确错误。
      return { ok: false, status: response.status, body: body && typeof body === 'object' ? body : null }
    }
    if (parseError !== null) {
      return {
        ok: false,
        status: response.status,
        body: null,
        transportError: `中枢服务响应不是合法 JSON：${parseError}`,
      }
    }
    return { ok: true, status: response.status, body }
  }
}
