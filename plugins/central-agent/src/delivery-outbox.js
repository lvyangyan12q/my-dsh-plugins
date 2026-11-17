/**
 * 待投递正文的持久化 outbox（票 17）。
 *
 * 契约要求「持久化先于投递」：消息以 `saved` 落盘并带稳定 `messageId`，再调用宿主；
 * 崩溃后要能用同一 `messageId` 重建未完成投递。`state.json` 仍只保存摘要与元数据
 * （不把长正文写进中枢任务存储），待投递正文单独放数据目录下的 outbox：
 *
 * - 一条消息一个文件 `<dir>/<sha256(messageId)>.json`，tmp + rename 原子写入；
 * - 文件名用 messageId 的哈希，避免调用方传入任意字符串造成路径穿越；
 * - 宿主确认接纳（或明确拒绝）后删除；恢复流程负责清理孤儿/陈旧文件。
 *
 * outbox 不是权威业务状态：是否已投递只由消息状态与宿主证据决定。outbox 只回答
 * 「这条未完成消息要投递的正文是什么」。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const DELIVERY_OUTBOX_VERSION = 1

const fileKey = (messageId) =>
  createHash('sha256').update(String(messageId)).digest('hex').slice(0, 40)

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

/**
 * @param {{ dir: string }} options outbox 目录（调用方传入数据目录下的子目录）
 */
export function createDeliveryOutbox({ dir } = {}) {
  if (!nonEmptyString(dir)) throw new Error('投递 outbox 需要目录（dir）')
  const root = dir.trim()

  async function put(messageId, payload) {
    if (!nonEmptyString(messageId)) throw new Error('outbox 需要 messageId')
    await mkdir(root, { recursive: true })
    const body = JSON.stringify(
      { version: DELIVERY_OUTBOX_VERSION, messageId, persistedAt: new Date().toISOString(), ...payload },
      null,
      2,
    )
    const file = join(root, `${fileKey(messageId)}.json`)
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    try {
      await writeFile(tmp, body, 'utf8')
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true }).catch(() => {})
    }
  }

  async function read(messageId) {
    if (!nonEmptyString(messageId)) return null
    try {
      const text = await readFile(join(root, `${fileKey(messageId)}.json`), 'utf8')
      const parsed = JSON.parse(text)
      return parsed && parsed.messageId === messageId ? parsed : null
    } catch {
      return null
    }
  }

  async function remove(messageId) {
    if (!nonEmptyString(messageId)) return
    await rm(join(root, `${fileKey(messageId)}.json`), { force: true }).catch(() => {})
  }

  /** 列出全部可解析条目；不可解析的计为 unreadable（恢复报告需要如实说明）。 */
  async function list() {
    let names
    try {
      names = await readdir(root)
    } catch (error) {
      if (error?.code === 'ENOENT') return { entries: [], unreadable: 0 }
      throw error
    }
    const entries = []
    let unreadable = 0
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      try {
        const parsed = JSON.parse(await readFile(join(root, name), 'utf8'))
        if (parsed && nonEmptyString(parsed.messageId)) entries.push(parsed)
        else unreadable += 1
      } catch {
        unreadable += 1
      }
    }
    return { entries, unreadable }
  }

  return { dir: root, put, read, remove, list }
}
