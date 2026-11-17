/**
 * 工作区检查：把用户给定的目标规范化，并记录它是否是 Git 仓库。
 * 本票只做分析：非 Git 目录同样可分析，不做初始化、不创建 worktree。
 */
import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { ValidationError } from './errors.js'

const isWindows = process.platform === 'win32'

/** 路径比较键：Windows 大小写不敏感。 */
export function pathKey(path) {
  return isWindows ? path.toLowerCase() : path
}

export function samePath(a, b) {
  return typeof a === 'string' && typeof b === 'string' && pathKey(a) === pathKey(b)
}

/**
 * 检查单个候选工作区。
 * @param {string} raw
 * @returns {{ requested: string, canonical: string, isGit: boolean }}
 */
export function inspectWorkspace(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ValidationError('workspace-required', '工作区路径不能为空', { details: { field: 'workspace' } })
  }
  const requested = raw.trim()
  if (!isAbsolute(requested)) {
    throw new ValidationError('workspace-not-absolute', `工作区必须是绝对路径：${requested}`, {
      details: { field: 'workspace', value: requested },
    })
  }
  let canonical
  try {
    canonical = realpathSync(requested)
  } catch {
    throw new ValidationError('workspace-not-found', `工作区不存在或不可访问：${requested}`, {
      details: { field: 'workspace', value: requested },
    })
  }
  let stat
  try {
    stat = statSync(canonical)
  } catch {
    throw new ValidationError('workspace-not-found', `工作区无法读取：${canonical}`, {
      details: { field: 'workspace', value: canonical },
    })
  }
  if (!stat.isDirectory()) {
    throw new ValidationError('workspace-not-directory', `工作区不是目录：${canonical}`, {
      details: { field: 'workspace', value: canonical },
    })
  }
  return { requested, canonical, isGit: existsSync(join(canonical, '.git')) }
}
