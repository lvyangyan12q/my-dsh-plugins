import { z } from 'zod'
import { ClassroomError } from './errors.ts'

export const checkpointFileName = '断点记录.json'
export const maxCheckpointBytes = 1024 * 1024

export const mainCheckpointSchema = z.strictObject({
  lecturePath: z.string().max(400).nullable().default(null),
  lectureVersion: z.string().max(200).nullable().default(null),
  lessonId: z.string().max(400).nullable().default(null),
  questionId: z.string().max(120).nullable().default(null),
  stage: z.string().max(120).default('reading'),
  experimentValues: z.record(z.string(), z.number().finite()).default({}),
  experimentScope: z.string().max(120).nullable().default(null),
  prediction: z.string().max(200).nullable().default(null),
  options: z.record(z.string(), z.string().max(500)).default({}),
  inputDraft: z.string().max(16000).default(''),
  sourceExcerpt: z.string().max(4000).nullable().default(null),
  anchor: z.string().max(400).nullable().default(null),
  scrollTop: z.number().finite().min(0).max(10_000_000).default(0),
  panelMode: z.enum(['classroom', 'canvas']).default('classroom'),
  updatedAt: z.string().min(1).max(64),
})

export type MainCheckpoint = z.infer<typeof mainCheckpointSchema>
export type MainCheckpointInput = Omit<MainCheckpoint, 'updatedAt'>

export const browsePositionSchema = z.strictObject({
  kind: z.enum(['lecture', 'preview', 'map', 'review']),
  lecturePath: z.string().max(400).nullable().default(null),
  lectureVersion: z.string().max(200).nullable().default(null),
  lessonId: z.string().max(400).nullable().default(null),
  anchor: z.string().max(400).nullable().default(null),
  scrollTop: z.number().finite().min(0).max(10_000_000).default(0),
  updatedAt: z.string().min(1).max(64),
})

export type BrowsePosition = z.infer<typeof browsePositionSchema>
export type BrowsePositionInput = Omit<BrowsePosition, 'updatedAt'>

export const supplementCheckpointSchema = z.strictObject({
  supplementId: z.string().trim().min(1).max(64),
  lecturePath: z.string().max(400).nullable().default(null),
  lectureVersion: z.string().max(200).nullable().default(null),
  scrollTop: z.number().finite().min(0).max(10_000_000).default(0),
  inputDraft: z.string().max(16000).default(''),
  updatedAt: z.string().min(1).max(64),
})

export type SupplementCheckpoint = z.infer<typeof supplementCheckpointSchema>
export type SupplementCheckpointInput = Omit<SupplementCheckpoint, 'updatedAt'>

export const checkpointRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  spaceId: z.string().trim().min(1).max(64),
  main: mainCheckpointSchema.nullable().default(null),
  browse: browsePositionSchema.nullable().default(null),
  activeSupplementId: z.string().trim().min(1).max(64).nullable().default(null),
  supplements: z.record(z.string(), supplementCheckpointSchema).default({}),
})

export type CheckpointRecord = z.infer<typeof checkpointRecordSchema>

export function createEmptyCheckpointRecord(spaceId: string): CheckpointRecord {
  return {
    schemaVersion: 1,
    spaceId,
    main: null,
    browse: null,
    activeSupplementId: null,
    supplements: {},
  }
}

export function parseCheckpointRecord(raw: string, expectedSpaceId: string): CheckpointRecord {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    throw new ClassroomError('checkpoint-corrupt', '断点记录文件不是合法 JSON，已拒绝覆盖。', 409)
  }
  const result = checkpointRecordSchema.safeParse(parsedJson)
  if (!result.success) {
    throw new ClassroomError('checkpoint-corrupt', '断点记录文件结构不合法，已拒绝覆盖。', 409)
  }
  if (result.data.spaceId !== expectedSpaceId) {
    throw new ClassroomError('checkpoint-space-mismatch', '断点记录不属于当前学习空间。', 409)
  }
  return result.data
}

export function updateMainCheckpoint(
  record: CheckpointRecord,
  input: MainCheckpointInput,
  now?: string,
): CheckpointRecord {
  const nextMain = mainCheckpointSchema.parse({
    ...input,
    updatedAt: now ?? new Date().toISOString(),
  })
  return { ...record, main: nextMain }
}

export function updateBrowsePosition(
  record: CheckpointRecord,
  input: BrowsePositionInput,
  now?: string,
): CheckpointRecord {
  const nextBrowse = browsePositionSchema.parse({
    ...input,
    updatedAt: now ?? new Date().toISOString(),
  })
  return { ...record, browse: nextBrowse }
}

export function updateSupplementCheckpoint(
  record: CheckpointRecord,
  input: { activeSupplementId: string | null; checkpoint?: SupplementCheckpointInput | null },
  now?: string,
): CheckpointRecord {
  const timestamp = now ?? new Date().toISOString()
  let supplements = record.supplements
  if (input.checkpoint) {
    const parsed = supplementCheckpointSchema.parse({
      ...input.checkpoint,
      updatedAt: timestamp,
    })
    supplements = { ...record.supplements, [parsed.supplementId]: parsed }
  }
  return {
    ...record,
    activeSupplementId: input.activeSupplementId,
    supplements,
  }
}

export function relinkCheckpointSource(
  record: CheckpointRecord,
  input: { target: 'main' | 'supplement'; supplementId?: string; newPath: string; newVersion: string | null },
  now?: string,
): CheckpointRecord {
  const timestamp = now ?? new Date().toISOString()
  if (input.target === 'main') {
    if (!record.main) {
      throw new ClassroomError('checkpoint-missing', '没有可重新关联的主课断点。', 404)
    }
    return {
      ...record,
      main: {
        ...record.main,
        lecturePath: input.newPath,
        lectureVersion: input.newVersion,
        updatedAt: timestamp,
      },
    }
  }
  const suppId = input.supplementId ?? ''
  const existing = record.supplements[suppId]
  if (!existing) {
    throw new ClassroomError('checkpoint-missing', `没有可重新关联的补课断点：${suppId}`, 404)
  }
  return {
    ...record,
    supplements: {
      ...record.supplements,
      [suppId]: {
        ...existing,
        lecturePath: input.newPath,
        lectureVersion: input.newVersion,
        updatedAt: timestamp,
      },
    },
  }
}

export interface CheckpointFileEntry {
  path: string
  version: string | null
}

export interface ResolvedCheckpointSource {
  status: 'matched' | 'version-changed' | 'missing'
  originalPath: string
  originalVersion: string | null
  currentVersion: string | null
  excerpt: string | null
  relinkRequired: boolean
  autoMatched: false
  candidates: string[]
  message: string | null
}

/**
 * Resolve a checkpoint's referenced source file strictly by exact path.
 * Never auto-matches a different file that happens to share the same basename.
 */
export function resolveCheckpointSource(
  target: { path: string; version: string | null; excerpt: string | null },
  availableFiles: readonly CheckpointFileEntry[],
): ResolvedCheckpointSource {
  const exact = availableFiles.find(file => file.path === target.path)
  if (!exact) {
    return {
      status: 'missing',
      originalPath: target.path,
      originalVersion: target.version,
      currentVersion: null,
      excerpt: target.excerpt,
      relinkRequired: true,
      autoMatched: false,
      candidates: availableFiles.map(file => file.path),
      message: `原文件「${target.path}」已改名或删除；已保留原摘录，不会按同名自动匹配，请手动重新关联。`,
    }
  }
  if (target.version && exact.version && target.version !== exact.version) {
    return {
      status: 'version-changed',
      originalPath: target.path,
      originalVersion: target.version,
      currentVersion: exact.version,
      excerpt: target.excerpt,
      relinkRequired: false,
      autoMatched: false,
      candidates: [],
      message: `文件「${target.path}」内容已改版；下方保留当时记录的原摘录。`,
    }
  }
  return {
    status: 'matched',
    originalPath: target.path,
    originalVersion: target.version,
    currentVersion: exact.version,
    excerpt: target.excerpt,
    relinkRequired: false,
    autoMatched: false,
    candidates: [],
    message: null,
  }
}
