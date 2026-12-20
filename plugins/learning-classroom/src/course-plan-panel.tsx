import { useEffect, useRef, useState } from 'react'
import type { ClassroomClient } from './classroom-client.ts'
import type { ClassroomSpaceView, ClassroomView } from './contract.ts'
import {
  buildCompletionSummary,
  nextIncompleteLesson,
  type CoursePlan,
  type Draft,
} from './course-plan.ts'
import { attemptStageLabel, type PracticeRecord } from './practice.ts'
import type { SessionsLike } from './session-zone.tsx'
import { LegacyImport } from './legacy-import.tsx'
import { PlanEditor } from './plan-editor.tsx'
import { inspectTeacherSession, sendTeacherPrompt } from './teacher-send.ts'
import {
  canApplyPlanResult,
  classifyRecoveryError,
  createRequestGuard,
  type RecoveryNotice,
} from './request-guard.ts'

interface PlanProps {
  client: ClassroomClient
  sessions?: SessionsLike
  space: ClassroomSpaceView
  designSpace: { current: string | null }
  onLecture: (path: string) => void
  onPreview?: (path: string) => void
  onView: (view: ClassroomView) => void
  onPauseCheckpoint?: (lessonId: string) => void | Promise<void>
  onActiveLesson?: (lessonId: string | null) => void
}

export function CoursePlanPanel({
  client,
  sessions,
  space,
  designSpace,
  onView,
  onLecture,
  onPreview,
  onPauseCheckpoint,
  onActiveLesson,
}: PlanProps) {
  const [plan, setPlan] = useState<CoursePlan | null>(null)
  const planRef = useRef<CoursePlan | null>(null)
  const [practice, setPractice] = useState<PracticeRecord | null>(null)
  const [error, setError] = useState('')
  const [recovery, setRecovery] = useState<RecoveryNotice | null>(null)
  const [reconcileNotice, setReconcileNotice] = useState('')
  const [stoppedNotice, setStoppedNotice] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [sending, setSending] = useState(false)
  const [previousLessonPath, setPreviousLessonPath] = useState<string | null>(null)
  const guardRef = useRef(createRequestGuard())
  const pendingLessonRef = useRef<{ lessonId: string; requestId: string; version: number; lessonRequestId: string } | null>(null)

  const [manual, setManual] = useState(false)
  const [waiting, setWaiting] = useState(false)

  function applyPlan(next: CoursePlan | null): boolean {
    if (!canApplyPlanResult(planRef.current, next)) return false
    planRef.current = next
    setPlan(next)
    return true
  }

  function showFailure(cause: unknown, fallback: string) {
    const notice = classifyRecoveryError(cause instanceof Error ? cause : new Error(fallback))
    setRecovery(notice)
    setError(notice.message)
  }

  function clearFeedback() {
    setError('')
    setRecovery(null)
    setStoppedNotice('')
  }

  function stopWaiting() {
    const pending = pendingLessonRef.current
    pendingLessonRef.current = null
    guardRef.current.stop()
    setWaiting(false)
    setSending(false)
    setStoppedNotice('已停止等待，迟到结果及旧计划结果不会覆盖当前课或跳课；已有内容仍可阅读，可随时核对或重试。')
    if (pending && client.stopLesson) {
      void client.stopLesson({
        action: 'lesson-stop',
        spaceId: space.id,
        lessonId: pending.lessonId,
        requestId: pending.requestId,
        version: pending.version,
        lessonRequestId: pending.lessonRequestId,
      }).then(updated => {
        if (updated.spaceId === space.id && canApplyPlanResult(planRef.current, updated)) {
          applyPlan(updated)
        }
      }).catch(() => { /* stop fence is best-effort when offline */ })
    }
  }

  async function requestLessonPublication(started: Draft, lessonId: string, ticket: ReturnType<typeof guardRef.current.begin>) {
    const { signal } = ticket
    const request = started.lessonRequestId
    const index = started.lessons.findIndex(row => row.id === lessonId)
    const row = started.lessons[index]
    if (!row) return
    if (row.lecturePath) {
      pendingLessonRef.current = null
      setWaiting(false)
      if (ticket.isCurrent()) onLecture(row.lecturePath)
      return
    }
    if (request) {
      pendingLessonRef.current = {
        lessonId,
        requestId: started.requestId,
        version: started.version,
        lessonRequestId: request,
      }
    }
    const text = [
      '只生成当前一节讲义，调用 classroom_lecture_write，必须带上以下 lessonRequestId。请用例子讲解并给出一道练习，缺少资料时 sources 写「未提供来源」。',
      'lessonRequestId = ' + started.lessonRequestId,
      '学习目标：' + started.goal,
      '第 ' + (index + 1) + ' 课：' + JSON.stringify(row),
    ].join('\n')
    await sendTeacherPrompt({ client, sessions, space, onView, signal, text })
    if (!ticket.isCurrent()) return
    async function checkPublication() {
      const saved = await client.readPlan?.(space.id, signal)
      if (!ticket.isCurrent()) return
      if (saved?.status !== 'draft' || saved.requestId !== started.requestId || saved.version !== started.version
        || saved.activeLessonId !== lessonId || (saved.lessonRequestId && saved.lessonRequestId !== request)) {
        pendingLessonRef.current = null
        setWaiting(false)
        setReconcileNotice('检测到课程状态已更新，已忽略过期结果。请先核对最新课表。')
        return
      }
      const path = saved.lessons.find(item => item.id === lessonId)?.lecturePath
      if (path) {
        pendingLessonRef.current = null
        if (applyPlan(saved)) {
          setWaiting(false)
          onLecture(path)
        }
        return
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancel)
        if (ticket.isCurrent()) void checkPublication().catch(report)
      }, 1500)
      const cancel = () => clearTimeout(timer)
      signal.addEventListener('abort', cancel, { once: true })
    }
    function report(cause: unknown) {
      if (!ticket.isCurrent()) return
      pendingLessonRef.current = null
      setWaiting(false)
      showFailure(cause, '讲义请求失败')
    }
    await checkPublication()
  }

  async function startLesson(lessonId: string) {
    if (!client.startLesson || plan?.status !== 'draft' || waiting || guardRef.current.isActive()) return
    const existing = plan.lessons.find(row => row.id === lessonId)?.lecturePath
    if (!existing && manual && !window.confirm('确认发送本课讲义请求给老师？')) return
    const ticket = guardRef.current.begin()
    setWaiting(true)
    clearFeedback()
    setReconcileNotice('')
    try {
      const started = await client.startLesson({
        action: 'lesson-start', spaceId: space.id, lessonId, version: plan.version,
        requestId: plan.requestId, previous: plan.lessonRequestId ?? null,
      }, ticket.signal)
      if (!ticket.isCurrent()) return
      if (started.status !== 'draft') {
        showFailure(new Error('请重新读取课程计划。'), '请重新读取课程计划。')
        return
      }
      if (!applyPlan(started)) {
        setWaiting(false)
        setReconcileNotice('已忽略旧计划或低版本结果，未覆盖当前课。')
        return
      }
      await requestLessonPublication(started, lessonId, ticket)
    } catch (cause) {
      if (!ticket.isCurrent()) return
      pendingLessonRef.current = null
      setWaiting(false)
      showFailure(cause, '讲义请求失败')
    } finally {
      guardRef.current.finish(ticket.epoch)
    }
  }

  async function completeAndContinue() {
    if (!client.completeLesson || plan?.status !== 'draft' || waiting || guardRef.current.isActive()) return
    const activeLesson = plan.lessons.find(row => row.id === plan.activeLessonId) ?? plan.lessons[0]
    if (!activeLesson) return
    const previewNext = nextIncompleteLesson(plan, activeLesson.id)
    if (previewNext && !previewNext.lecturePath && manual && !window.confirm('确认发送下一课讲义请求给老师？')) return
    const ticket = guardRef.current.begin()
    setPreviousLessonPath(activeLesson.lecturePath)
    setWaiting(true)
    clearFeedback()
    setReconcileNotice('')
    try {
      const result = await client.completeLesson({
        action: 'lesson-complete',
        spaceId: space.id,
        lessonId: activeLesson.id,
        requestId: plan.requestId,
        version: plan.version,
        previous: plan.lessonRequestId ?? null,
      }, ticket.signal)
      if (!ticket.isCurrent()) return
      if (!applyPlan(result.plan)) {
        setWaiting(false)
        setReconcileNotice('已忽略过期推进结果，未覆盖当前课。')
        return
      }
      if (result.finished || !result.nextLessonId) {
        if (client.readPractice) {
          const loadedPractice = await client.readPractice(space.id, ticket.signal)
          if (ticket.isCurrent()) setPractice(loadedPractice)
        }
        setWaiting(false)
        return
      }
      if (result.alreadyCompleted) {
        const nextRow = result.plan.lessons.find(row => row.id === result.nextLessonId)
        setWaiting(false)
        if (nextRow?.lecturePath) onLecture(nextRow.lecturePath)
        return
      }
      await requestLessonPublication(result.plan, result.nextLessonId, ticket)
    } catch (cause) {
      if (!ticket.isCurrent()) return
      setWaiting(false)
      showFailure(cause, '推进下一课失败')
    } finally {
      guardRef.current.finish(ticket.epoch)
    }
  }

  async function skipCurrentLesson() {
    if (!client.skipLesson || plan?.status !== 'draft' || waiting || guardRef.current.isActive()) return
    const activeLesson = plan.lessons.find(row => row.id === plan.activeLessonId) ?? plan.lessons[0]
    if (!activeLesson) return
    const ticket = guardRef.current.begin()
    setPreviousLessonPath(activeLesson.lecturePath)
    setWaiting(true)
    clearFeedback()
    setReconcileNotice('')
    try {
      const result = await client.skipLesson({
        action: 'lesson-skip',
        spaceId: space.id,
        lessonId: activeLesson.id,
        requestId: plan.requestId,
        version: plan.version,
        previous: plan.lessonRequestId ?? null,
      }, ticket.signal)
      if (!ticket.isCurrent()) return
      if (!applyPlan(result.plan)) {
        setWaiting(false)
        return
      }
      if (!result.nextLessonId) {
        setWaiting(false)
        return
      }
      const nextRow = result.plan.lessons.find(row => row.id === result.nextLessonId)
      if (nextRow?.lecturePath) {
        setWaiting(false)
        onLecture(nextRow.lecturePath)
      } else if (manual && !window.confirm('确认发送下一课讲义请求给老师？')) {
        setWaiting(false)
      } else {
        await requestLessonPublication(result.plan, result.nextLessonId, ticket)
      }
    } catch (cause) {
      if (!ticket.isCurrent()) return
      setWaiting(false)
      showFailure(cause, '跳过本课失败')
    } finally {
      guardRef.current.finish(ticket.epoch)
    }
  }

  async function pauseForToday() {
    if (!client.pauseLesson || plan?.status !== 'draft') return
    const activeLesson = plan.lessons.find(row => row.id === plan.activeLessonId) ?? plan.lessons[0]
    if (!activeLesson) return
    guardRef.current.stop()
    setWaiting(false)
    clearFeedback()
    try {
      const latestPractice = client.readPractice ? await client.readPractice(space.id) : practice
      if (latestPractice) setPractice(latestPractice)
      const latestAttempt = latestPractice?.attempts.filter(item => item.lessonId === activeLesson.id || item.lessonId === activeLesson.lecturePath).at(-1)
      const skippedSet = new Set(plan.skippedLessonIds ?? [])
      const completedSet = new Set(plan.completedLessonIds ?? [])
      const todos = [
        ...plan.lessons.filter(row => skippedSet.has(row.id) && !completedSet.has(row.id)).map(row => `回补已跳过课节：${row.question}`),
        ...(latestPractice?.attempts.filter(item => item.flaggedForReview || item.stillHasDoubt).map(item => `待复习作答：${item.questionId}（${item.answer}）`) ?? []),
      ]
      const stage = activeLesson.lecturePath ? `学习中 · ${activeLesson.question}` : `待生成讲义 · ${activeLesson.question}`
      const saved = await client.pauseLesson({
        action: 'lesson-pause',
        spaceId: space.id,
        lessonId: activeLesson.id,
        requestId: plan.requestId,
        version: plan.version,
        stage,
        ...(latestAttempt?.feedback ? { feedback: latestAttempt.feedback } : {}),
        todos,
      })
      applyPlan(saved)
      await onPauseCheckpoint?.(activeLesson.id)
    } catch (cause) {
      showFailure(cause, '保存暂停状态失败')
    }
  }

  async function resumeLearning() {
    if (!client.resumeLesson || plan?.status !== 'draft') return
    clearFeedback()
    try {
      const saved = await client.resumeLesson({
        action: 'lesson-resume',
        spaceId: space.id,
        requestId: plan.requestId,
        version: plan.version,
      })
      applyPlan(saved)
      if (saved.status === 'draft') {
        const activeLesson = saved.lessons.find(row => row.id === saved.activeLessonId) ?? saved.lessons[0]
        if (activeLesson?.lecturePath) onLecture(activeLesson.lecturePath)
      }
    } catch (cause) {
      showFailure(cause, '恢复学习失败')
    }
  }

  async function refresh(design = false) {
    const ticket = guardRef.current.begin()
    const { signal } = ticket
    setSending(design)
    clearFeedback()
    if (design) setReconcileNotice('')
    try {
      if (design && client.startPlan) {
        const pending = await client.startPlan(space.id, plan?.requestId ?? null, signal)
        if (!ticket.isCurrent()) return
        applyPlan(pending)
        const text = [
          '根据下面的学习目标倒推可检验的结课任务和完整有序课表。先修排在前面，每课一个可验证的问题。',
          '只调用 classroom_plan_write，暂不生成讲义或实验。解释基础、时长、资料对安排的影响。只引用明确提供的资料，无来源填空数组。',
          'requestId = ' + pending.requestId, '学习目标与补充信息', pending.goal,
        ].join('\n')
        await sendTeacherPrompt({ client, sessions, space, onView, signal, text })
      }
      if (!ticket.isCurrent()) return
      setSending(false)
      const read = async () => {
        const saved = await client.readPlan?.(space.id, signal)
        if (!ticket.isCurrent()) return
        const nextPlan = saved ?? null
        if (nextPlan !== null && !applyPlan(nextPlan)) {
          setReconcileNotice('已忽略旧计划结果，保留当前课表。')
          setLoaded(true)
          return
        }
        if (nextPlan === null && planRef.current === null) {
          setLoaded(true)
          return
        }
        if (client.readPractice && nextPlan?.status === 'draft' && (nextPlan.finished || nextPlan.paused)) {
          const loadedPractice = await client.readPractice(space.id, signal).catch(() => null)
          if (ticket.isCurrent() && loadedPractice) setPractice(loadedPractice)
        }
        setLoaded(true)

        // On reconnect/reconcile, inspect native session status and published file
        // BEFORE ever asking the user to retry. Never blindly resend a prompt.
        const hasPendingLesson = nextPlan?.status === 'draft'
          && Boolean(nextPlan.lessonRequestId)
          && nextPlan.lessons.some(item => item.id === nextPlan.activeLessonId && !item.lecturePath)
        if (!design && (nextPlan?.status === 'pending' || hasPendingLesson)) {
          const health = await inspectTeacherSession({ sessions, sessionId: space.sessionId, signal })
          if (!ticket.isCurrent()) return
          const existingNote = nextPlan?.status === 'draft' && nextPlan.lessons.some(item => item.lecturePath)
            ? '已有内容仍可阅读。'
            : ''
          setReconcileNotice(`已核对原生任务与已发布文件：${health.message} 请求结果未确认前不会盲目重发。${existingNote}`)
        } else if (!design) {
          setReconcileNotice('')
        }

        if (nextPlan?.status === 'pending') {
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', cancel)
            if (ticket.isCurrent()) void read().catch(report)
          }, 2000)
          const cancel = () => clearTimeout(timer)
          signal.addEventListener('abort', cancel, { once: true })
        }
      }
      await read()
    } catch (cause) {
      report(cause)
    } finally {
      guardRef.current.finish(ticket.epoch)
    }
    function report(cause: unknown) {
      if (!ticket.isCurrent()) return
      setSending(false)
      showFailure(cause, '排课失败')
    }
  }

  function handleRecoveryAction() {
    if (recovery?.kind === 'approval-denied' || recovery?.kind === 'bind-failed' || recovery?.kind === 'session-unavailable') {
      if (plan?.status === 'draft' && active && !active.lecturePath && client.startLesson) {
        void startLesson(active.id)
        return
      }
      if (plan?.status === 'pending' && client.startPlan) {
        void refresh(true)
        return
      }
    }
    void refresh(false)
  }

  useEffect(() => {
    let activeMount = true
    queueMicrotask(() => {
      if (!activeMount) return
      const design = designSpace.current === space.id
      if (design) designSpace.current = null
      void refresh(design)
    })
    return () => {
      activeMount = false
      // Closing the panel only cancels client listeners/polling and fences
      // late UI callbacks. It does NOT cancel the host's in-flight request so
      // reopening can reconcile the native task and published file.
      guardRef.current.close()
    }
  }, [space.id, client])

  const active = plan?.status === 'draft'
    ? plan.lessons.find(row => row.id === plan.activeLessonId) ?? plan.lessons[0]
    : null
  useEffect(() => {
    onActiveLesson?.(active?.id ?? null)
  }, [active?.id, onActiveLesson])
  const completedSet = new Set(plan?.status === 'draft' ? plan.completedLessonIds ?? [] : [])
  const skippedSet = new Set(plan?.status === 'draft' ? plan.skippedLessonIds ?? [] : [])
  const isLastCandidate = plan?.status === 'draft' && active
    ? nextIncompleteLesson(plan, active.id) === null
    : false
  const completion = plan?.status === 'draft' && plan.finished
    ? buildCompletionSummary(plan, practice)
    : null

  if (!plan && !error && !sending) return loaded && client.revisePlan
    ? <LegacyImport client={client} spaceId={space.id} save={client.revisePlan} onSaved={setPlan} />
    : null

  return (
    <section aria-label="课程计划" style={{ overflow: 'auto', overflowWrap: 'anywhere', maxHeight: '45%', flexShrink: 0 }}>
      {error && (
        <p role="alert">
          {recovery?.title ? <strong>{recovery.title}：</strong> : null}
          {error}{' '}
          <button type="button" onClick={handleRecoveryAction}>{recovery?.retryLabel ?? '重新读取'}</button>
          {recovery?.retryLabel !== '重新读取' && (
            <>
              {' '}
              <button type="button" className="lc-secondary" onClick={() => void refresh(false)}>重新读取</button>
            </>
          )}
          {previousLessonPath && (
            <>
              {' '}
              <button type="button" onClick={() => (onPreview ?? onLecture)(previousLessonPath)}>回看上一课</button>
            </>
          )}
        </p>
      )}
      {!error && stoppedNotice && (
        <p role="status">
          {stoppedNotice}{' '}
          <button type="button" className="lc-secondary" onClick={() => void refresh(false)}>核对状态</button>
        </p>
      )}
      {!error && reconcileNotice && (
        <p role="status">
          {reconcileNotice}{' '}
          <button type="button" className="lc-secondary" onClick={() => void refresh(false)}>核对状态</button>
        </p>
      )}
      {plan?.status === 'draft' ? (
        <>
          {!plan.confirmed && <p>开始即确认课表。讲义逐课生成，本次只请求第一课，已有讲义会直接打开。</p>}
          {plan.paused && (
            <div role="status" style={{ padding: '8px 10px', marginBottom: '8px', border: '1px solid var(--dsh-border,#d8dee4)', borderRadius: '6px', background: '#f6f8fa' }}>
              <p style={{ margin: 0 }}>
                <strong>已暂停（今天到这里）</strong> · 阶段：{plan.paused.stage}
              </p>
              {plan.paused.feedback && <p style={{ margin: '4px 0 0' }}>反馈：{plan.paused.feedback}</p>}
              {plan.paused.todos && plan.paused.todos.length > 0 && (
                <ul style={{ margin: '4px 0 0', paddingLeft: '20px' }}>
                  {plan.paused.todos.map((todo, idx) => <li key={idx}>{todo}</li>)}
                </ul>
              )}
              {client.resumeLesson && (
                <button type="button" style={{ marginTop: '6px' }} onClick={() => void resumeLearning()}>继续学习</button>
              )}
            </div>
          )}
          {completion && (
            <section aria-label="结课汇总" style={{ padding: '10px 12px', marginBottom: '8px', border: '1px solid var(--dsh-border,#d8dee4)', borderRadius: '8px', background: '#f6f8fa' }}>
              <h3 style={{ margin: '0 0 6px', fontSize: '15px' }}>结课汇总</h3>
              <p style={{ margin: '0 0 6px' }}><strong>结课任务</strong>：{completion.finalTask}</p>
              {completion.allClean ? (
                <p style={{ margin: '0 0 6px' }}>已完成记录 · 无错题与待复习项，不额外生成课节。</p>
              ) : (
                <>
                  {completion.reviewItems.length > 0 && (
                    <div style={{ marginBottom: '6px' }}>
                      <strong>待复习项（{completion.reviewItems.length}）</strong>
                      <ul style={{ margin: '4px 0 0', paddingLeft: '20px' }}>
                        {completion.reviewItems.map(item => (
                          <li key={item.requestId}>
                            <code>{item.questionId}</code> · 答案 <code>{item.answer}</code> · {item.correct ? '已答对（标记/存疑）' : '待修正'}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {completion.skippedLessons.length > 0 && (
                    <div style={{ marginBottom: '6px' }}>
                      <strong>待回补课节（{completion.skippedLessons.length}）</strong>
                      <ul style={{ margin: '4px 0 0', paddingLeft: '20px' }}>
                        {completion.skippedLessons.map(row => (
                          <li key={row.id}>
                            {row.question}{' '}
                            {client.startLesson && <button type="button" onClick={() => void startLesson(row.id)}>回补</button>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
              {completion.attempts.length > 0 && (
                <details>
                  <summary>历次作答（{completion.attempts.length} 条）</summary>
                  <ul style={{ margin: '4px 0 0', paddingLeft: '20px' }}>
                    {completion.attempts.map(item => (
                      <li key={item.requestId}>
                        {attemptStageLabel(item.attemptNumber)} · <code>{item.questionId}</code> · 答案 <code>{item.answer}</code> · 版本 <code>{item.contentVersion}</code> · {item.correct ? '本次答对' : '待修正'}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}
          {waiting ? (
            <p role="status">等待讲义发布，可在老师会话审批或停止。
              <button type="button" onClick={stopWaiting}>停止等待</button>
              {previousLessonPath && (
                <>
                  {' '}
                  <button type="button" onClick={() => (onPreview ?? onLecture)(previousLessonPath)}>回看上一课</button>
                </>
              )}
            </p>
          ) : active && !plan.finished && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
              {client.startLesson && (
                <button type="button" onClick={() => void startLesson(active.id)}>
                  {active.lecturePath && plan.confirmed ? '打开本课' : plan.confirmed ? '重试生成本课' : '开始第一课'}
                </button>
              )}
              {plan.confirmed && client.completeLesson && (
                <button type="button" onClick={() => void completeAndContinue()}>
                  {isLastCandidate ? '完成结课' : '完成并继续'}
                </button>
              )}
              {plan.confirmed && client.skipLesson && !completedSet.has(active.id) && (
                <button type="button" className="lc-secondary" onClick={() => void skipCurrentLesson()}>
                  跳过此课
                </button>
              )}
              {plan.confirmed && client.pauseLesson && !plan.paused && (
                <button type="button" className="lc-secondary" onClick={() => void pauseForToday()}>
                  今天到这里
                </button>
              )}
              {client.startLesson && !active.lecturePath && (
                <label>
                  <input type="checkbox" checked={manual} onChange={event => setManual(event.target.checked)} />
                  每次生成讲义前手动确认
                </label>
              )}
            </div>
          )}
          <details open={!plan.confirmed}>
            <summary>{plan.confirmed ? '已确认课表' : '课程草稿'} · 第 {plan.version} 版 · 共 {plan.lessons.length} 节</summary>
            <p style={{ whiteSpace: 'pre-wrap' }}>{plan.goal}</p>
            <p><strong>结课任务</strong> {plan.finalTask}</p>
            <p>排课依据 · {plan.rationale}</p>
            {client.revisePlan && <PlanEditor base={plan} spaceId={space.id} save={client.revisePlan} onSaved={setPlan} />}
            {plan.archivedLessons?.length ? <details><summary>历史课节</summary>
              {plan.archivedLessons.map(row => <p key={row.id}>{row.question} · {row.lecturePath ?? '未生成讲义'}</p>)}
            </details> : null}
            <ol>
              {plan.lessons.map(row => {
                const isCompleted = completedSet.has(row.id)
                const isSkipped = skippedSet.has(row.id) && !isCompleted
                const isActive = active?.id === row.id
                return (
                  <li key={row.id}>
                    <strong>{row.question}</strong> · {row.minutes} 分钟 · {row.lecturePath ?? '讲义待生成'}
                    {isCompleted && ' · 已完成'}
                    {isSkipped && ' · 已跳过（未完成）'}
                    {isActive && plan.confirmed && !plan.finished && ' · 当前课'}
                    {row.lecturePath && onPreview && (
                      <>
                        {' '}
                        <button type="button" className="lc-secondary" onClick={() => onPreview(row.lecturePath!)}>预习</button>
                      </>
                    )}
                    {isSkipped && client.startLesson && (
                      <>
                        {' '}
                        <button type="button" className="lc-secondary" onClick={() => void startLesson(row.id)}>回补</button>
                      </>
                    )}
                    <div>成果 · {row.outcome}</div>
                    <div>先修 · {row.prerequisites.map(id => plan.lessons.find(item => item.id === id)?.question).join('、') || '无'}</div>
                    <div>概念 · {row.concepts.join('、')}</div>
                    <div>来源 · {row.sources.join('、') || '未提供来源'}</div>
                  </li>
                )
              })}
            </ol>
          </details>
        </>
      ) : (
        <>
          {plan && <p style={{ whiteSpace: 'pre-wrap' }}>{plan.goal}</p>}
          {!error && <span role="status">{sending ? '正在请求老师排课…' : '等待课表发布，可在老师会话查看进度。'}</span>}
          {!sending && client.startPlan && <button type="button" onClick={() => void refresh(true)}>重新排课</button>}
        </>
      )}
    </section>
  )
}
