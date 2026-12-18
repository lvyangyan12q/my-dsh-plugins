import { z } from 'zod'
import { ClassroomError } from './errors.ts'

const text = z.string().trim().min(1).max(2000)
const id = z.string().trim().min(1).max(64)
const lesson = z.strictObject({
  id, question: text, outcome: text, minutes: z.int().positive().max(1440),
  prerequisites: z.array(id).max(100), concepts: z.array(text).min(1).max(50), sources: z.array(text).max(50),
})
export const planSubmission = z.strictObject({
  requestId: z.uuid(), finalTask: text, rationale: text, lessons: z.array(lesson).min(1).max(100),
})
export type PlanSubmission = z.infer<typeof planSubmission>
const identity = {
  spaceId: id, requestId: z.uuid(), goal: z.string().min(1), version: z.int().positive(),
}
const savedLesson = lesson.extend({ lecturePath: text.nullable() })
const planSchema = z.discriminatedUnion('status', [
  z.strictObject({ ...identity, status: z.literal('pending') }),
  planSubmission.extend({
    ...identity, status: z.literal('draft'),
    confirmed: z.boolean().optional(), activeLessonId: id.optional(), completedLessonIds: z.array(id).optional(),
    lessonRequestId: z.uuid().optional(),
    archivedLessons: z.array(savedLesson).optional(),
    lessons: z.array(savedLesson).min(1).max(100),
  }),
])
export type CoursePlan = z.infer<typeof planSchema>

export type Draft = Extract<CoursePlan, { status: 'draft' }>
export const revisionSchema = z.strictObject({
  action: z.literal('plan-revise'), spaceId: id, base: planSchema.nullable(), lessons: z.array(savedLesson).min(1).max(100),
})
export type Revision = z.infer<typeof revisionSchema>

export function validatePlan(input: unknown, spaceId: string): CoursePlan {
  const result = planSchema.safeParse(input)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new ClassroomError('plan-invalid', '课程计划字段无效：' + issue.path.join('.') + ' ' + issue.message)
  }
  const plan = result.data
  if (plan.spaceId !== spaceId) throw new ClassroomError('plan-space', '课程计划不属于当前主题')
  if (plan.status === 'pending') return plan
  validateDependencies(plan.lessons)
  return plan
}

export function validateDependencies(rows: Draft['lessons'], labels = false) {
  const label = (key: string) => labels ? rows.find(row => row.id === key)?.question ?? key : key
  const requirements = new Map<string, string[]>()
  for (const row of rows) {
    if (requirements.has(row.id)) throw new ClassroomError('plan-invalid', '课节身份重复：' + row.id)
    requirements.set(row.id, row.prerequisites)
  }
  const done = new Set<string>()
  function visit(key: string, path: string[]) {
    if (done.has(key)) return
    if (path.includes(key)) throw new ClassroomError('plan-invalid', '先修循环：' + [...path, key].map(label).join(' → '))
    const deps = requirements.get(key)
    if (!deps) throw new ClassroomError('plan-invalid', label(path.at(-1) ?? '') + ' 的先修不存在：' + key)
    for (const dep of deps) visit(dep, [...path, key])
    done.add(key)
  }
  for (const key of requirements.keys()) visit(key, [])
}
