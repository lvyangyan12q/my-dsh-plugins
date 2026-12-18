import { useEffect, useRef, useState } from 'react'
import type { ClassroomClient } from './classroom-client.ts'
import type { ClassroomSpaceView, ClassroomView } from './contract.ts'
import type { CoursePlan } from './course-plan.ts'
import type { SessionsLike } from './session-zone.tsx'
import { LegacyImport } from './legacy-import.tsx'
import { PlanEditor } from './plan-editor.tsx'
import { sendTeacherPrompt } from './teacher-send.ts'

interface PlanProps {
  client: ClassroomClient
  sessions?: SessionsLike
  space: ClassroomSpaceView
  designSpace: { current: string | null }
  onView: (view: ClassroomView) => void
}

export function CoursePlanPanel({ client, sessions, space, designSpace, onView }: PlanProps) {
  const [plan, setPlan] = useState<CoursePlan | null>(null)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [sending, setSending] = useState(false)
  const current = useRef<AbortController>()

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

  if (!plan && !error && !sending) return loaded && client.revisePlan
    ? <LegacyImport client={client} spaceId={space.id} save={client.revisePlan} onSaved={setPlan} />
    : null
  return (
    <section aria-label="课程计划" style={{ overflow: 'auto', overflowWrap: 'anywhere', maxHeight: '40%', flexShrink: 0 }}>
      {error && <p role="alert">{error} <button onClick={() => void refresh()}>重新读取</button></p>}
      {plan?.status === 'draft' ? (
        <details open>
          <summary>课程草稿 · 第 {plan.version} 版 · 共 {plan.lessons.length} 节</summary>
          <p style={{ whiteSpace: 'pre-wrap' }}>{plan.goal}</p>
          <p><strong>结课任务</strong> {plan.finalTask}</p>
          <p>排课依据 · {plan.rationale}</p>
          {client.revisePlan && <PlanEditor base={plan} spaceId={space.id} save={client.revisePlan} onSaved={setPlan} />}
          {plan.archivedLessons?.length ? <details><summary>历史课节</summary>
            {plan.archivedLessons.map(row => <p key={row.id}>{row.question} · {row.lecturePath ?? '未生成讲义'}</p>)}
          </details> : null}
          <ol>
            {plan.lessons.map(row => (
              <li key={row.id}>
                <strong>{row.question}</strong> · {row.minutes} 分钟 · {row.lecturePath ?? '讲义待生成'}
                <div>成果 · {row.outcome}</div>
                <div>先修 · {row.prerequisites.map(id => plan.lessons.find(item => item.id === id)?.question).join('、') || '无'}</div>
                <div>概念 · {row.concepts.join('、')}</div>
                <div>来源 · {row.sources.join('、') || '未提供来源'}</div>
              </li>
            ))}
          </ol>
        </details>
      ) : (
        <>
          {plan && <p style={{ whiteSpace: 'pre-wrap' }}>{plan.goal}</p>}
          {!error && <span role="status">{sending ? '正在请求老师排课…' : '等待课表发布，可在老师会话查看进度。'}</span>}
          {!sending && client.startPlan && <button onClick={() => void refresh(true)}>重新排课</button>}
        </>
      )}
    </section>
  )
}
