/**
 * 集成串行队列（票 15）：同一「集成目标」上的合并/验证必须排队执行。
 *
 * 目标身份 = 仓库根路径 + 目标分支；不同目标可以并行，同一目标绝不并发合并。
 * 队列是进程内运行时设施：前一个任务失败只回传给它的调用方，不阻塞后续任务；
 * 崩溃后队列本身不持久化，在途集成的恢复与对账由票 18 的只读对账处理
 * （不重放合并；确认已合并只补记事实并续跑合并后验证）。
 */
import { pathKey } from './workspace.js'

/** 集成目标键：仓库路径按平台规则规范化，大小写/分隔符差异归并为同一目标。 */
export function integrationTargetKey({ repoPath = null, branch = null } = {}) {
  const repo = String(repoPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
  return `${pathKey(repo)}#${String(branch ?? '').trim()}`
}

/**
 * 按 key 串行执行任务的队列。
 * @returns {{ run: (key: string, task: () => Promise<any>) => Promise<any>, pending: (key: string) => number }}
 */
export function createSerialQueue() {
  /** @type {Map<string, Promise<void>>} 每个 key 的队尾（永不 reject）。 */
  const tails = new Map()
  /** @type {Map<string, number>} 每个 key 未完成的排队+运行任务数。 */
  const pendingByKey = new Map()

  function track(key, delta) {
    const next = (pendingByKey.get(key) ?? 0) + delta
    if (next <= 0) pendingByKey.delete(key)
    else pendingByKey.set(key, next)
  }

  return {
    run(key, task) {
      if (typeof task !== 'function') throw new TypeError('queue.run 需要可执行任务函数')
      const normalizedKey = String(key)
      const previous = tails.get(normalizedKey) ?? Promise.resolve()
      track(normalizedKey, 1)
      // 无论前一个任务成功还是失败，都继续执行当前任务。
      const result = previous.then(
        () => task(),
        () => task(),
      )
      const tail = result.then(
        () => undefined,
        () => undefined,
      )
      tails.set(normalizedKey, tail)
      const cleanup = () => {
        track(normalizedKey, -1)
        if (tails.get(normalizedKey) === tail) tails.delete(normalizedKey)
      }
      // tail 永不 reject，因此 finally 不会产生未处理拒绝。
      tail.then(cleanup, cleanup)
      return result
    },
    pending(key) {
      return pendingByKey.get(String(key)) ?? 0
    },
  }
}
