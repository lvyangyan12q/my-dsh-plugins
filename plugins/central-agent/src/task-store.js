/**
 * 版本化 JSON 任务存储：单文件 `state.json`，原子替换（tmp + rename），
 * 写入串行化。数据目录由调用方注入（profile 数据目录或测试临时目录）。
 *
 * 逻辑表：tasks / attempts / messages / reports / reviews / questions / history /
 * approvals / notifications / retrospectives / knowledgeMaintenance / recovery / reconciliation。
 * 只保存中枢事实（摘要、引用、状态），执行会话完整转录不进入本存储。
 * 新增表对旧 state.json 向后兼容：缺表按空表加载，`STORE_VERSION` 不变。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { HubError } from './errors.js'

export const STORE_VERSION = 1

const clone = (value) => structuredClone(value)

export function createEmptyState() {
  return {
    version: STORE_VERSION,
    tasks: {},
    subtasks: {},
    attempts: {},
    messages: {},
    reports: {},
    reviews: {},
    questions: {},
    history: [],
    approvals: {},
    notifications: {},
    recovery: { latest: null, runs: [] },
    // 票 18：执行/集成中断对账报告（最近一次完整报告 + 运行摘要）。追加表，旧 state.json 缺表即补空。
    reconciliation: { latest: null, runs: [] },
    // 票 22：任务级复盘记录（草稿、知识依据、确认状态）。追加表，旧 state.json 缺表即补空。
    retrospectives: {},
    // 票 23：显式知识维护请求的记录（状态、前后哈希、差异、问题）。追加表，缺表即补空。
    knowledgeMaintenance: {},
    // 票 24：知识复用效果标注（用户/审查结果，带证据引用）。追加表，缺表即补空。
    knowledgeEffects: {},
  }
}

/**
 * @param {{ dir: string }} options
 */
export function createTaskStore({ dir } = {}) {
  if (typeof dir !== 'string' || dir.trim() === '') {
    throw new HubError('store/no-dir', '任务存储需要数据目录', { status: 500 })
  }
  const root = dir.trim()
  const file = join(root, 'state.json')
  let data = null
  let loading = null
  let writeChain = Promise.resolve()

  async function load() {
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') {
        data = createEmptyState()
        return
      }
      throw new HubError('store/read-failed', `读取任务存储失败：${error?.message ?? error}`, { status: 500 })
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new HubError('store/corrupt', `任务存储不是合法 JSON：${file}`, { status: 500 })
    }
    if (parsed?.version !== STORE_VERSION) {
      throw new HubError('store/bad-version', `任务存储版本不支持：${String(parsed?.version)}`, {
        status: 500,
        details: { expected: STORE_VERSION },
      })
    }
    if (!parsed.tasks || typeof parsed.tasks !== 'object') {
      throw new HubError('store/corrupt', `任务存储缺少 tasks 对象：${file}`, { status: 500 })
    }
    for (const table of [
      'subtasks',
      'attempts',
      'messages',
      'reports',
      'reviews',
      'questions',
      'approvals',
      'notifications',
      'retrospectives',
      'knowledgeMaintenance',
      'knowledgeEffects',
    ]) {
      if (!parsed[table] || typeof parsed[table] !== 'object') parsed[table] = {}
    }
    if (!Array.isArray(parsed.history)) parsed.history = []
    // 票 17 追加表：投递恢复报告（旧 state.json 缺表即补空，不需要迁移）。
    if (!parsed.recovery || typeof parsed.recovery !== 'object') parsed.recovery = { latest: null, runs: [] }
    // 票 18 追加表：执行/集成对账报告（旧 state.json 缺表即补空，不需要迁移）。
    if (!parsed.reconciliation || typeof parsed.reconciliation !== 'object') {
      parsed.reconciliation = { latest: null, runs: [] }
    }
    data = parsed
  }

  function ready() {
    loading ??= load()
    return loading
  }

  /**
   * 把一份状态快照原子写入 `state.json`（tmp + rename）。调用方传入要落盘的快照，
   * 而不是读取模块级 `data`：提交语义要求“落盘成功才发布内存状态”。
   * @param {object} snapshot 要持久化的完整状态快照
   */
  async function persistNow(snapshot) {
    await mkdir(root, { recursive: true })
    const body = JSON.stringify(snapshot, null, 2)
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, body, 'utf8')
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true }).catch(() => {})
    }
  }

  /** 读取完整状态快照（深拷贝，调用方不能借此绕过写入串行化）。 */
  async function read() {
    await ready()
    return clone(data)
  }

  /**
   * 串行化的读-改-写：mutator 在状态草稿上同步修改，草稿原子落盘（rename）成功后
   * 才发布为内存状态。
   *
   * 提交语义：
   * - mutate resolve ⇒ 本次修改已持久化（`read()` 立即返回它）；
   * - 写盘失败 ⇒ mutate reject 且内存状态不变（失败草稿被丢弃，`read()` 仍是最后一次
   *   成功落盘的快照）；后续 mutate 从该快照继续，不会携带失败草稿；
   * - mutator 必须同步：返回值原样透传，失败后写入链继续可用。
   * @template T
   * @param {(draft: object) => T} mutator
   * @returns {Promise<T>}
   */
  function mutate(mutator) {
    const run = writeChain.then(async () => {
      await ready()
      const draft = clone(data)
      const result = mutator(draft)
      // 先落盘、后发布：旧实现先 `data = draft` 再持久化，写盘 reject 时内存已变更，
      // 会让 read() 看到失败的草稿并被后续成功写入静默持久化。
      await persistNow(draft)
      data = draft
      return result
    })
    // 一次失败不能让后续写入永久失败。
    writeChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async function flush() {
    await ready()
    await writeChain
  }

  return { dir: root, file, read, mutate, flush }
}
