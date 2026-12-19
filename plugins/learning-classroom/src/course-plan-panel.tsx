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
import { sendTeacherPrompt } from './teacher-send.ts'

interface PlanProps {
  client: ClassroomClient
  sessions?: SessionsLike
  space: ClassroomSpaceView
  designSpace: { current: string | null }
  onLecture: (path: string) => void
  onPreview?: (path: string) => void
  onView: (view: ClassroomView) => void
}

export function CoursePlanPanel({ client, sessions, space, designSpace, onView, onLecture, onPreview }: PlanProps) {
  const [plan, setPlan] = useState<CoursePlan | null>(null)
  const [practice, setPractice] = useState<PracticeRecord | null>(null)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [sending, setSending] = useState(false)
  const [previousLessonPath, setPreviousLessonPath] = useState<string | null>(null)
  const current = useRef<AbortController>()

  const [manual, setManual] = useState(false)
  const [waiting, setWaiting] = useState(false)

  async function requestLessonPublication(started: Draft, lessonId: string, signal: AbortSignal) {
    const request = started.lessonRequestId
    const index = started.lessons.findIndex(row => row.id === lessonId)
    const row = started.lessons[index]
    if (!row) return
    if (row.lecturePath) {
      setWaiting(false)
      onLecture(row.lecturePath)
      return
    }
    const text = [
      '只生成当前一节讲义，调用 classroom_lecture_write，必须带上以下 lessonRequestId。请用例子讲解并给出一道练习，缺少资料时 sources 写「未提供来源」。',
      'lessonRequestId = ' + started.lessonRequestId,
      '学习目标：' + started.goal,
      '第 ' + (index + 1) + ' 课：' + JSON.stringify(row),
    ].join('\n')
    await sendTeacherPrompt({ client, sessions, space, onView, signal, text })
    signal.throwIfAborted()
    async function checkPublication() {
      const saved = await client.readPlan?.(space.id, signal)
      signal.throwIfAborted()
      if (saved?.status !== 'draft' || saved.requestId !== started.requestId || saved.version !== started.version
        || saved.activeLessonId !== lessonId || (saved.lessonRequestId && saved.lessonRequestId !== request)) {
        throw new Error('课程已改变，请重新读取课表。')
      }
      const path = saved.lessons.find(item => item.id === lessonId)?.lecturePath
      if (path) {
        setPlan(saved)
        setWaiting(false)
        onLecture(path)
        return
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancel)
        void checkPublication().catch(report)
      }, 1500)
      const cancel = () => clearTimeout(timer)
      signal.addEventListener('abort', cancel, { once: true })
    }
    function report(cause: unknown) {
      if (signal.aborted) return
      setWaiting(false)
      setError(cause instanceof Error ? cause.message : '讲义请求失败')
    }
    await checkPublication()
  }

  async function startLesson(lessonId: string) {
    if (!client.startLesson || plan?.status !== 'draft' || waiting) return
    const existing = plan.lessons.find(row => row.id === lessonId)?.lecturePath
    if (!existing && manual && !window.confirm('确认发送本课讲义请求给老师？')) return
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setWaiting(true)
    setError('')
    try {
      const started = await client.startLesson({
        action: 'lesson-start', spaceId: space.id, lessonId, version: plan.version,
        requestId: plan.requestId, previous: plan.lessonRequestId ?? null,
      }, signal)
      signal.throwIfAborted()
      if (started.status !== 'draft') throw new Error('请重新读取课程计划。')
      setPlan(started)
      await requestLessonPublication(started, lessonId, signal)
    } catch (cause) {
      if (signal.aborted) return
      setWaiting(false)
      setError(cause instanceof Error ? cause.message : '讲义请求失败')
    }
  }

  async function completeAndContinue() {
    if (!client.completeLesson || plan?.status !== 'draft' || waiting) return
    const activeLesson = plan.lessons.find(row => row.id === plan.activeLessonId) ?? plan.lessons[0]
    if (!activeLesson) return
    const previewNext = nextIncompleteLesson(plan, activeLesson.id)
    if (previewNext && !previewNext.lecturePath && manual && !window.confirm('确认发送下一课讲义请求给老师？')) return
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setPreviousLessonPath(activeLesson.lecturePath)
    setWaiting(true)
    setError('')
    try {
      const result = await client.completeLesson({
        action: 'lesson-complete',
        spaceId: space.id,
        lessonId: activeLesson.id,
        requestId: plan.requestId,
        version: plan.version,
        previous: plan.lessonRequestId ?? null,
      }, signal)
      signal.throwIfAborted()
      setPlan(result.plan)
      if (result.finished || !result.nextLessonId) {
        if (client.readPractice) {
          const loadedPractice = await client.readPractice(space.id, signal)
          if (!signal.aborted) setPractice(loadedPractice)
        }
        setWaiting(false)
        return
      }
      await requestLessonPublication(result.plan, result.nextLessonId, signal)
    } catch (cause) {
      if (signal.aborted) return
      setWaiting(false)
      setError(cause instanceof Error ? cause.message : '推进下一课失败')
    }
  }

  async function skipCurrentLesson() {
    if (!client.skipLesson || plan?.status !== 'draft' || waiting) return
    const activeLesson = plan.lessons.find(row => row.id === plan.activeLessonId) ?? plan.lessons[0]
    if (!activeLesson) return
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setPreviousLessonPath(activeLesson.lecturePath)
    setWaiting(true)
    setError('')
    try {
      const result = await client.skipLesson({
        action: 'lesson-skip',
        spaceId: space.id,
        lessonId: activeLesson.id,
        requestId: plan.requestId,
        version: plan.version,
        previous: plan.lessonRequestId ?? null,
      }, signal)
      signal.throwIfAborted()
      setPlan(result.plan)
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
        await requestLessonPublication(result.plan, result.nextLessonId, signal)
      }
    } catch (cause) {
      if (signal.aborted) return
      setWaiting(false)
      setError(cause instanceof Error ? cause.message : '跳过本课失败')
    }
  }

  async function pauseForToday() {
    if (!client.pauseLesson || plan?.status !== 'draft') return
    const activeLesson = plan.lessons.find(row => row.id === plan.activeLessonId) ?? plan.lessons[0]
    if (!activeLesson) return
    current.current?.abort()
    setWaiting(false)
    setError('')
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
      setPlan(saved)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存暂停状态失败')
    }
  }

  async function resumeLearning() {
    if (!client.resumeLesson || plan?.status !== 'draft') return
    setError('')
    try {
      const saved = await client.resumeLesson({
        action: 'lesson-resume',
        spaceId: space.id,
        requestId: plan.requestId,
        version: plan.version,
      })
      setPlan(saved)
      if (saved.status === 'draft') {
        const activeLesson = saved.lessons.find(row => row.id === saved.activeLessonId) ?? saved.lessons[0]
        if (activeLesson?.lecturePath) onLecture(activeLesson.lecturePath)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '恢复学习失败')
    }
  }

  async function refresh(design = false) {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setSending(design)
    setError('')
    try {
      if (design && client.startPlan) {
        const pending = await client.startPlan(space.id, plan?.requestId ?? null, signal)
        if (signal.aborted) return
        setPlan(pending)
        const text = [
          '根据下面的学习目标倒推可检验的结课任务和完整有序课表。先修排在前面，每课一个可验证的问题。',
          '只调用 classroom_plan_write，暂不生成讲义或实验。解释基础、时长、资料对安排的影响。只引用明确提供的资料，无来源填空数组。',
          'requestId = ' + pending.requestId, '学习目标与补充信息', pending.goal,
        ].join('\n')
        await sendTeacherPrompt({ client, sessions, space, onView, signal, text })
      }
      if (signal.aborted) return
      setSending(false)
      const read = async () => {
        const saved = await client.readPlan?.(space.id, signal)
        if (signal.aborted) return
        setPlan(saved ?? null)
        if (client.readPractice && saved?.status === 'draft' && (saved.finished || saved.paused)) {
          const loadedPractice = await client.readPractice(space.id, signal).catch(() => null)
          if (!signal.aborted && loadedPractice) setPractice(loadedPractice)
        }
        setLoaded(true)
        if (saved?.status === 'pending') {
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', cancel)
            void read().catch(report)
          }, 2000)
          const cancel = () => clearTimeout(timer)
          signal.addEventListener('abort', cancel, { once: true })
        }
      }
      await read()
    } catch (cause) {
      report(cause)
    }
    function report(cause: unknown) {
      if (signal.aborted) return
      setSending(false)
      setError(cause instanceof Error ? cause.message : '排课失败')
    }
  }

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (!active) return
      const design = designSpace.current === space.id
      if (design) designSpace.current = null
      void refresh(design)
    })
    return () => { active = false; current.current?.abort() }
  }, [space.id, client])

  const active = plan?.status === 'draft'
    ? plan.lessons.find(row => row.id === plan.activeLessonId) ?? plan.lessons[0]
    : null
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
          {error}{' '}
          <button type="button" onClick={() => void refresh()}>重新读取</button>
          {previousLessonPath && (
            <>
              {' '}
              <button type="button" onClick={() => (onPreview ?? onLecture)(previousLessonPath)}>回看上一课</button>
            </>
          )}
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
              <button type="button" onClick={() => { current.current?.abort(); setWaiting(false) }}>停止等待</button>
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
