/**
 * 知识写入端口 + 真实文件系统实现（票 23）。
 *
 * 与只读知识源（`knowledge-source.js`）分开：本模块提供**受控写入**能力，但仍只是
 * 机制层——写什么、是否允许写由知识政策与上层维护编排决定，本模块不解释政策。
 *
 * 安全约束：
 * - 所有路径解析到构造时给定的**维护根**内（Windows 大小写不敏感）；越界返回
 *   `outside-root`，不读不写；
 * - 只有 `read` / `write` 两个动作，**没有删除、改名、建目录 API**（不删除文件、
 *   不创建第二知识库）；
 * - 写入用同目录临时文件 + rename 原子替换，成功后不残留临时文件；
 * - 目标文件必须已存在（父目录不存在时写入失败，不自动 mkdir）。
 *
 * 真实 Vault 的入口与政策格式尚未确认（见 `research/vault-readiness.md`），本模块
 * 只在显式配置的维护根（测试用临时目录）上工作，不猜真实路径。
 */
import { createHash, randomUUID } from 'node:crypto'
import { open, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { isPathInside } from './knowledge-source.js'

export const WRITER_CODES = Object.freeze([
  'outside-root',
  'invalid-path',
  'invalid-content',
  'missing',
  'read-failed',
  'write-failed',
])

/** 内容 SHA-256（十六进制）。与请求准备阶段计算 `baseHash` 使用同一算法。 */
export function contentHash(content) {
  return createHash('sha256').update(String(content), 'utf8').digest('hex')
}

const isNonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

/**
 * 创建文件系统知识写入端口。
 * @param {{ root: string }} options 维护根（必须是显式给定的已存在或可写目录）
 */
export function createFileKnowledgeWriter({ root } = {}) {
  if (!isNonEmptyString(root)) throw new Error('知识写入端口需要维护根目录（root）')
  const writerRoot = resolve(root.trim())

  function resolveTarget(path) {
    if (!isNonEmptyString(path)) {
      return { ok: false, code: 'invalid-path', message: '写入路径不能为空' }
    }
    const raw = path.trim()
    const resolved = isAbsolute(raw) ? resolve(raw) : resolve(writerRoot, raw)
    if (!isPathInside(writerRoot, resolved)) {
      return {
        ok: false,
        code: 'outside-root',
        path: resolved,
        message: `路径不在维护根内：${raw}`,
      }
    }
    return { ok: true, path: resolved, relative: raw }
  }

  async function read(path) {
    const target = resolveTarget(path)
    if (target.ok !== true) return target
    let handle
    try {
      handle = await open(target.path, 'r')
      const content = await handle.readFile({ encoding: 'utf8' })
      return {
        ok: true,
        path: target.path,
        content,
        hash: contentHash(content),
        bytes: Buffer.byteLength(content, 'utf8'),
      }
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { ok: false, code: 'missing', path: target.path, message: '目标文件不存在' }
      }
      return {
        ok: false,
        code: 'read-failed',
        path: target.path,
        message: `读取目标文件失败：${String(error?.message ?? error)}`,
      }
    } finally {
      if (handle) await handle.close().catch(() => {})
    }
  }

  async function write(path, content) {
    const target = resolveTarget(path)
    if (target.ok !== true) return target
    if (typeof content !== 'string') {
      return {
        ok: false,
        code: 'invalid-content',
        path: target.path,
        message: '写入内容必须是文本（不支持二进制/删除）',
      }
    }
    const tmp = join(dirname(target.path), `.${basename(target.path)}.${process.pid}.${randomUUID()}.tmp`)
    try {
      await writeFile(tmp, content, 'utf8')
      await rename(tmp, target.path)
      return {
        ok: true,
        path: target.path,
        hash: contentHash(content),
        bytes: Buffer.byteLength(content, 'utf8'),
      }
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {})
      return {
        ok: false,
        code: 'write-failed',
        path: target.path,
        message: `写入目标文件失败：${String(error?.message ?? error)}`,
      }
    }
  }

  return { root: writerRoot, read, write }
}
