/**
 * 索引与双链一致性校验（票 23）。
 *
 * **临时约定**：真实 Vault 的索引格式与双链解析规则尚未确认（见
 * `research/vault-readiness.md`），本模块只实现与票 21 `parseMarkdownIndex` 一致的
 * 可测试约定，供维护编排在写入后校验；真实格式就绪后应替换本校验器（或注入替代实现），
 * 不能把这里的约定当成真实知识政策。
 *
 * 校验对象是**写入后的磁盘内容**（通过注入的 `read` 端口读取）：
 * 1. 受影响文章在索引中必须有可解析条目（`index-entry-missing`）；
 * 2. 改动索引中的每条文件链接都必须能解析（`unresolved-index-link`）；
 * 3. 受影响文章中的 `[[双链]]` 必须能解析（`unresolved-wiki-link`）。
 *
 * 索引链接解析顺序：维护根相对路径 → 索引所在目录相对路径；无扩展名时补 `.md`。
 * 双链解析顺序：同目录相对文件名（可省略 `.md`）→ 维护根相对路径。外部 URL 与
 * `#锚点` 不判为文件链接。
 */
import { posix } from 'node:path'
import { parseMarkdownIndex } from './context-pack.js'

const WIKI_LINK = /\[\[([^[\]|#]+)(?:#[^[\]|]*)?(?:\|[^[\]]*)?\]\]/g
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

const normalizePath = (value) =>
  String(value)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/')
    .replace(/\/$/, '')

const samePath = (left, right) => normalizePath(left).toLowerCase() === normalizePath(right).toLowerCase()

/** 从 `fromFile` 出发，把链接 target 展开为按优先级尝试的相对路径。 */
export function resolveLinkCandidates(fromFile, target) {
  const cleaned = String(target ?? '').trim()
  if (cleaned === '' || EXTERNAL.test(cleaned)) return []
  const withoutAnchor = cleaned.split('#')[0].split('?')[0].trim()
  if (withoutAnchor === '') return []
  const variants = []
  const push = (value) => {
    const normalized = normalizePath(value)
    if (normalized !== '' && !variants.includes(normalized)) variants.push(normalized)
  }
  const addWithExtension = (value) => {
    push(value)
    if (!/\.md$/i.test(value)) push(`${value}.md`)
  }
  const dir = posix.dirname(normalizePath(fromFile))
  // 同目录相对路径优先（双链/索引条目最常见），随后才是维护根相对路径。
  if (dir !== '' && dir !== '.') addWithExtension(posix.join(dir, withoutAnchor))
  addWithExtension(withoutAnchor)
  return variants
}

async function readContent(read, path) {
  try {
    const result = await read(path)
    if (result && result.ok === true) return { ok: true, path, content: result.content, resolvedPath: result.path ?? path }
    return { ok: false, path, message: result?.message ?? '读取失败' }
  } catch (error) {
    return { ok: false, path, message: String(error?.message ?? error) }
  }
}

/** 尝试候选路径；返回第一个可读结果。 */
async function resolveFirst(read, candidates) {
  for (const candidate of candidates) {
    const result = await readContent(read, candidate)
    if (result.ok) return result
  }
  return null
}

/**
 * 创建默认索引/双链一致性校验器。
 * @param {{ read: (path: string) => Promise<{ ok: boolean, path?: string, content?: string }> }} options
 *   `read` 应为知识写入端口的只读方法（相对维护根的路径）。
 * @returns {(input: { changes: Array<{ path: string, kind: string, index?: string | null }> }) => Promise<{
 *   ok: boolean, problems: object[], checked: { indexes: number, articles: number, entries: number, links: number },
 * }>}
 */
export function createIndexConsistencyChecker({ read } = {}) {
  if (typeof read !== 'function') throw new Error('索引一致性校验器需要可注入的只读端口（read）')

  async function checkIndexFile(indexPath, articlePaths, problems, checked) {
    const readResult = await readContent(read, indexPath)
    if (!readResult.ok) {
      problems.push({ code: 'index-unreadable', index: indexPath, message: readResult.message })
      return
    }
    checked.indexes += 1
    const parsed = parseMarkdownIndex(readResult.content)
    if (!parsed.ok) {
      problems.push({ code: 'index-parse-error', index: indexPath, message: parsed.message })
      return
    }
    for (const entry of parsed.entries) {
      checked.entries += 1
      const candidates = resolveLinkCandidates(indexPath, entry.path)
      if (candidates.length === 0) continue // 外部链接/锚点不判为文件条目
      const resolved = await resolveFirst(read, candidates)
      if (!resolved) {
        problems.push({
          code: 'unresolved-index-link',
          index: indexPath,
          target: entry.path,
          line: entry.line ?? null,
        })
      }
    }
    if (articlePaths.size === 0) return
    for (const articlePath of articlePaths) {
      const indexed = parsed.entries.some((entry) =>
        resolveLinkCandidates(indexPath, entry.path).some((candidate) => samePath(candidate, articlePath)),
      )
      if (!indexed) {
        problems.push({ code: 'index-entry-missing', index: indexPath, article: articlePath })
      }
    }
  }

  async function checkArticleLinks(articlePath, problems, checked) {
    const readResult = await readContent(read, articlePath)
    if (!readResult.ok) {
      problems.push({ code: 'article-unreadable', article: articlePath, message: readResult.message })
      return
    }
    checked.articles += 1
    const seen = new Set()
    for (const match of readResult.content.matchAll(WIKI_LINK)) {
      const target = match[1].trim()
      const key = `${articlePath}\u0000${target}`
      if (seen.has(key)) continue
      seen.add(key)
      checked.links += 1
      const candidates = resolveLinkCandidates(articlePath, target)
      if (candidates.length === 0) continue
      const resolved = await resolveFirst(read, candidates)
      if (!resolved) problems.push({ code: 'unresolved-wiki-link', article: articlePath, target })
    }
  }

  return async function checkIndexConsistency({ changes } = {}) {
    const list = Array.isArray(changes) ? changes : []
    const problems = []
    const checked = { indexes: 0, articles: 0, entries: 0, links: 0 }
    const indexChanges = list.filter((change) => change?.kind === 'index' && typeof change.path === 'string')
    const articleChanges = list.filter((change) => change?.kind === 'article' && typeof change.path === 'string')

    if (list.length === 0) {
      return { ok: true, problems, checked }
    }

    // 1. 受影响文章所在的索引：优先取文章显式声明的 index，其次取索引改动清单。
    const articlesByIndex = new Map()
    for (const article of articleChanges) {
      const indexPath = typeof article.index === 'string' && article.index.trim() !== '' ? article.index : null
      if (indexPath === null) {
        problems.push({ code: 'index-reference-missing', article: article.path })
        continue
      }
      if (!articlesByIndex.has(indexPath)) articlesByIndex.set(indexPath, new Set())
      articlesByIndex.get(indexPath).add(article.path)
    }
    for (const indexChange of indexChanges) {
      if (!articlesByIndex.has(indexChange.path)) articlesByIndex.set(indexChange.path, new Set())
    }
    for (const [indexPath, articlePaths] of articlesByIndex) {
      await checkIndexFile(indexPath, articlePaths, problems, checked)
    }

    // 2. 受影响文章中的双链。
    for (const article of articleChanges) {
      await checkArticleLinks(article.path, problems, checked)
    }

    return { ok: problems.length === 0, problems, checked }
  }
}
