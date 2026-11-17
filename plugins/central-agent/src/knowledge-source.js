/**
 * 知识源端口 + 真实文件系统实现（票 21）。
 *
 * 端口只做**只读**文档读取，不解析、不判断知识内容；解析与最小背景包在
 * `context-pack.js`。缺失不是异常：返回结构化缺口码（`missingPolicy` /
 * `missingIndex` / `missingArticle`），由上层按契约降级。
 *
 * 真实 Vault 的政策与索引格式尚未确认（见 `research/vault-readiness.md`），
 * 因此入口路径全部显式配置：政策候选路径、主索引路径、主题索引模式与文章根。
 * 默认值取自现有 Vault 根指令的约定（`knowledge-policy`、`wiki/_master-index.md`、
 * 每主题 `_index.md`），不代表已验证过的真实布局。
 *
 * 安全：所有相对路径都解析到 Vault 根内（Windows 大小写不敏感比较），
 * 用 `open(path, 'r')` 只读句柄读取；本模块没有任何写 API。
 */
import { open, readdir } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { systemClock } from './clock.js'

export const DEFAULT_POLICY_PATHS = Object.freeze(['knowledge-policy.md'])
export const DEFAULT_MASTER_INDEX_PATH = 'wiki/_master-index.md'
export const DEFAULT_TOPIC_INDEX_PATTERN = 'wiki/{topic}/_index.md'

const isWindows = process.platform === 'win32'
const pathKey = (value) => (isWindows ? String(value).toLowerCase() : String(value))

function isInside(root, candidate) {
  const child = pathKey(candidate)
  const parent = pathKey(root)
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`)
}

function toList(value, fallback) {
  if (Array.isArray(value)) {
    const list = value.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
    if (list.length > 0) return list
  }
  if (typeof value === 'string' && value.trim() !== '') return [value.trim()]
  return [...fallback]
}

/** 只读打开文本文件；不存在抛 ENOENT，其它错误抛原错误。 */
async function readTextReadOnly(path) {
  const handle = await open(path, 'r')
  try {
    return await handle.readFile({ encoding: 'utf8' })
  } finally {
    await handle.close()
  }
}

function topicRequest(request) {
  if (typeof request === 'string' && request.trim() !== '') return { topic: request.trim(), path: null }
  if (request && typeof request === 'object') {
    return {
      topic: typeof request.topic === 'string' && request.topic.trim() !== '' ? request.topic.trim() : null,
      path: typeof request.path === 'string' && request.path.trim() !== '' ? request.path.trim() : null,
    }
  }
  return { topic: null, path: null }
}

/**
 * 创建文件系统知识源。
 * @param {{ root: string, policyPaths?: string[] | string, masterIndexPath?: string,
 *   topicIndexPattern?: string, articleRoot?: string, clock?: { now: () => string } }} options
 */
export function createFileKnowledgeSource({
  root,
  policyPaths = DEFAULT_POLICY_PATHS,
  masterIndexPath = DEFAULT_MASTER_INDEX_PATH,
  topicIndexPattern = DEFAULT_TOPIC_INDEX_PATTERN,
  articleRoot = '',
  clock = systemClock,
} = {}) {
  if (typeof root !== 'string' || root.trim() === '') {
    throw new Error('文件知识源需要 Vault 根目录（root）')
  }
  const vaultRoot = resolve(root.trim())
  const policies = toList(policyPaths, DEFAULT_POLICY_PATHS)
  const masterPath = typeof masterIndexPath === 'string' && masterIndexPath.trim() !== ''
    ? masterIndexPath.trim()
    : DEFAULT_MASTER_INDEX_PATH
  const pattern =
    typeof topicIndexPattern === 'string' && topicIndexPattern.includes('{topic}')
      ? topicIndexPattern
      : DEFAULT_TOPIC_INDEX_PATTERN
  const articleBase = resolve(vaultRoot, typeof articleRoot === 'string' ? articleRoot : '')

  function resolveInBase(base, candidate) {
    const resolved = isAbsolute(candidate) ? resolve(candidate) : resolve(base, candidate)
    return isInside(vaultRoot, resolved) ? resolved : null
  }

  /**
   * 依次尝试候选路径，返回第一个可读文档；全部缺失/不可读时返回缺口。
   * @param {string[]} relativeCandidates
   * @param {'missingPolicy' | 'missingIndex'} code
   */
  async function readFirst(relativeCandidates, code, label) {
    const tried = []
    let lastAbsolute = null
    for (const candidate of relativeCandidates) {
      const absolute = resolveInBase(vaultRoot, candidate)
      if (!absolute) {
        tried.push(resolve(vaultRoot, candidate))
        continue
      }
      tried.push(absolute)
      lastAbsolute = absolute
      try {
        const content = await readTextReadOnly(absolute)
        return {
          ok: true,
          kind: code === 'missingPolicy' ? 'policy' : 'index',
          path: absolute,
          content,
          readAt: clock.now(),
          tried,
        }
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        return {
          ok: false,
          code,
          path: absolute,
          tried,
          message: `${label}不可读：${String(error?.message ?? error)}`,
        }
      }
    }
    return {
      ok: false,
      code,
      path: lastAbsolute,
      tried,
      message: `未找到${label}（候选：${relativeCandidates.join(', ')}）`,
    }
  }

  async function readPolicy() {
    return readFirst(policies, 'missingPolicy', '知识政策')
  }

  async function readMasterIndex() {
    return readFirst([masterPath], 'missingIndex', '主索引')
  }

  async function readTopicIndex(request) {
    const { topic, path } = topicRequest(request)
    const candidates = []
    if (path) candidates.push(path)
    if (topic) candidates.push(pattern.replace('{topic}', topic))
    if (candidates.length === 0) {
      return { ok: false, code: 'missingIndex', path: null, tried: [], message: '主题索引请求缺少 topic 或 path' }
    }
    return readFirst(candidates, 'missingIndex', '主题索引')
  }

  async function readArticle(reference) {
    const raw = typeof reference === 'string' ? reference : reference?.path
    const cleaned = typeof raw === 'string' ? raw.trim().split('#')[0] : ''
    if (cleaned === '') {
      return { ok: false, code: 'missingArticle', path: null, message: '文章引用缺少路径' }
    }
    const absolute = resolveInBase(articleBase, cleaned)
    if (!absolute) {
      return {
        ok: false,
        code: 'missingArticle',
        path: resolve(articleBase, cleaned),
        message: `文章路径不在 Vault 根内：${cleaned}`,
      }
    }
    try {
      const content = await readTextReadOnly(absolute)
      return { ok: true, kind: 'article', path: absolute, content, readAt: clock.now() }
    } catch (error) {
      return {
        ok: false,
        code: 'missingArticle',
        path: absolute,
        message: `文章不可读：${String(error?.message ?? error)}`,
      }
    }
  }

  async function listDirectory(path = '') {
    const target = resolveInBase(vaultRoot, typeof path === 'string' && path !== '' ? path : '.')
    if (!target) {
      return { ok: false, path: resolve(vaultRoot, String(path)), message: `目录不在 Vault 根内：${String(path)}` }
    }
    try {
      const dirents = await readdir(target, { withFileTypes: true })
      const entries = dirents
        .map((dirent) => ({
          name: dirent.name,
          path: resolve(target, dirent.name),
          type: dirent.isDirectory() ? 'directory' : dirent.isFile() ? 'file' : 'other',
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
      return { ok: true, path: target, entries }
    } catch (error) {
      return { ok: false, path: target, message: `目录不可读：${String(error?.message ?? error)}` }
    }
  }

  return { root: vaultRoot, readPolicy, readMasterIndex, readTopicIndex, readArticle, listDirectory }
}

/** 判断路径是否在根内（测试与 adapter 复用）。 */
export function isPathInside(root, candidate) {
  return isInside(resolve(root), resolve(candidate))
}

/** 相对路径辅助：把绝对路径转成 Vault 根内相对路径（用于展示）。 */
export function toVaultRelative(root, absolute) {
  return relative(resolve(root), resolve(absolute)).split(sep).join('/')
}
