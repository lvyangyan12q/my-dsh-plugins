import { validateDependencies, validatePlan, type Draft } from './course-plan.ts'
import { ClassroomError } from './errors.ts'

export function locked(plan: Draft, id: string) {
  return plan.activeLessonId === id || !!plan.completedLessonIds?.includes(id)
}

export function checkOrder(rows: Draft['lessons']) {
  validateDependencies(rows, true)
  const seen = new Set<string>()
  for (const row of rows) {
    for (const id of row.prerequisites) {
      if (!seen.has(id)) {
        const dep = rows.find(item => item.id === id)
        throw new ClassroomError('plan-invalid', row.question + ' 的先修须排在前面：' + (dep?.question ?? id))
      }
    }
    seen.add(row.id)
  }
}

export function revisedPlan(base: Draft, lessons: Draft['lessons']) {
  const removed = base.lessons.filter(row => !lessons.some(item => item.id === row.id))
  const archivedLessons = [...base.archivedLessons ?? [], ...removed]
  for (const [i, row] of base.lessons.entries()) {
    if (locked(base, row.id) && JSON.stringify(lessons[i]) !== JSON.stringify(row)) {
      throw new ClassroomError('plan-invalid', '不能修改或移动当前课与已完成课：' + row.question)
    }
  }
  for (const row of lessons) {
    const original = base.lessons.find(item => item.id === row.id)
    if (archivedLessons.some(item => item.id === row.id) || row.lecturePath !== (original?.lecturePath ?? null)) {
      throw new ClassroomError('plan-invalid', '不能复用历史身份或改绑讲义：' + row.question)
    }
  }
  const next = validatePlan({ ...base, version: base.version + 1, lessons, archivedLessons }, base.spaceId)
  checkOrder(lessons)
  return next
}
