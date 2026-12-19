import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ClassroomClient } from './classroom-client.ts'
import type { CoursePlan } from './course-plan.ts'
import type { SupplementItem } from './supplement.ts'
import { parseMarkdown } from './markdown.ts'
import { MarkdownBlocks } from './markdown-view.tsx'

type Plan = Extract<CoursePlan, { status: 'draft' }>
type Lesson = Plan['lessons'][number]

export function CourseMap({ client, spaceId, active, onOpenSupplement, children }: {
  client: ClassroomClient
  spaceId: string
  active: boolean
  onOpenSupplement?: (supplementId: string) => void
  children: ReactNode
}) {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [supplements, setSupplements] = useState<SupplementItem[]>([])
  const [error, setError] = useState('')
  const [hand, setHand] = useState(false)
  const [selected, setSelected] = useState('')
  const [preview, setPreview] = useState(false)
  const trigger = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (!active || !client.readPlan) return
    const controller = new AbortController()
    client.readPlan(spaceId, controller.signal).then(next => {
      if (controller.signal.aborted) return
      setPlan(next?.status === 'draft' && next.confirmed ? next : null)
      setError('')
    }).catch(reason => {
      if (!controller.signal.aborted) {
        setPlan(null)
        setError(String(reason))
      }
    })
    if (client.listSupplements) {
      client.listSupplements(spaceId, controller.signal).then(record => {
        if (!controller.signal.aborted) setSupplements(record.items)
      }).catch(() => {
        if (!controller.signal.aborted) setSupplements([])
      })
    }
    return () => controller.abort()
  }, [client, spaceId, active])

  const download = useMemo(() => plan && canvasCopy(plan), [plan])
  useEffect(() => {
    if (!preview && active && !hand) trigger.current?.focus({ preventScroll: true })
  }, [preview])
  if (!plan) return <>{error && <p role="alert">{error}</p>}{children}</>
  const lessons = new Map(plan.lessons.map(row => [row.id, row]))
  const current = lessons.get(selected)
  const back = () => {
    setPreview(false)
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, gap: 8 }}>
      <div>
        <button onClick={() => setHand(false)} aria-pressed={!hand}>课程脉络</button>
        <button onClick={() => setHand(true)} aria-pressed={hand}>手绘画布</button>
        {!hand && download && <a download={`课程脉络-v${plan.version}.canvas`} href={download}>另存 Canvas</a>}
      </div>
      <div style={{ display: hand ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0 }}>{children}</div>
      <div style={{ display: hand ? 'none' : 'flex', position: 'relative', flex: 1, minHeight: 0 }}>
        <section aria-label="课程脉络" style={{ overflow: 'auto', flex: 1, overflowWrap: 'anywhere', visibility: preview && current ? 'hidden' : 'visible' }}>
          <p>先修 · 基础概念 → 后续概念　应用 · 概念 → 要解决的问题</p>
          {plan.lessons.map((row, i) => {
            const linkedSupps = supplements.filter(
              item => item.returnPoint?.lessonId === row.id || (row.lecturePath !== null && item.source.path === row.lecturePath),
            )
            return (
              <div key={row.id} style={{ padding: 12, borderBlockStart: '1px solid #8885' }}>
                <button aria-pressed={selected === row.id} style={{ fontWeight: selected === row.id ? 700 : 400 }}
                  onClick={event => {
                    trigger.current = event.currentTarget
                    setSelected(row.id)
                    setPreview(true)
                    client.saveBrowsePosition?.(spaceId, {
                      kind: 'preview',
                      lecturePath: row.lecturePath,
                      lectureVersion: null,
                      lessonId: row.id,
                      anchor: null,
                      scrollTop: 0,
                    }).catch(() => undefined)
                  }}>
                  {i + 1} · {row.concepts.join('、')}
                </button>
                {row.prerequisites.map(id => <div key={id}>先修 · {lessons.get(id)?.concepts.join('、')} → {row.concepts.join('、')}</div>)}
                <div>应用 · {row.concepts.join('、')} → {row.question}</div>
                {linkedSupps.length > 0 && (
                  <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span>补课关联：</span>
                    {linkedSupps.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onOpenSupplement?.(item.id)}
                      >
                        {item.title}（{item.status === 'resolved' ? '已解决' : item.status === 'active' ? '进行中' : '已收藏'}）
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </section>
        {preview && current && <Preview key={JSON.stringify([current.id, current.lecturePath])} onUpdate={setPlan} client={client} plan={plan} row={current} back={back} />}
      </div>
    </div>
  )
}

function Preview({ client, plan, row, back, onUpdate }: { onUpdate: (plan: Plan) => void; client: ClassroomClient; plan: Plan; row: Lesson; back: () => void }) {
  const [body, setBody] = useState('')
  const [failure, setFailure] = useState('')
  useEffect(() => {
    if (!row.lecturePath || !client.previewLecture) return
    const controller = new AbortController()
    client.previewLecture(plan.spaceId, row.lecturePath, controller.signal).then(doc => {
      if (!controller.signal.aborted) setBody(doc.content ?? doc.title)
    }).catch(reason => {
      if (!controller.signal.aborted) setFailure(String(reason))
    })
    return () => controller.abort()
  }, [client, plan.spaceId, row.lecturePath])
  return (
    <article aria-label="课节预览" className="lc-lecture-doc" style={{ position: 'absolute', inset: 0, overflow: 'auto' }}
      onKeyDown={event => { if (event.key === 'Escape') back() }}>
      <button autoFocus onClick={back}>返回脉络</button>
      <h3>{row.question}</h3>
      <p>目标 · {row.outcome}</p>
      <p>来源 · {row.sources.join('、') || '未提供来源'}</p>
      {!row.lecturePath && <p>讲义待生成</p>}
      {failure && <p role="alert">讲义引用失效 · {row.lecturePath} · {failure}</p>}
      {failure && client.relinkPlan && <form onSubmit={event => {
        event.preventDefault()
        const path = (event.currentTarget.elements.namedItem('path') as HTMLInputElement).value.trim()
        client.relinkPlan?.({ action: 'plan-relink', requestId: plan.requestId, spaceId: plan.spaceId,
          version: plan.version, lessonId: row.id, path }).then(next => {
          if (next.status === 'draft') onUpdate(next)
        }).catch(reason => setFailure(String(reason)))
      }}>
        <label>现有讲义路径 <input name="path" required placeholder="讲义/新文件.md" /></label>
        <button>重新关联</button>
      </form>}
      {body && <MarkdownBlocks blocks={parseMarkdown(body)} tableClassName="lc-lecture-table" />}
    </article>
  )
}

function canvasCopy(plan: Plan) {
  const nodes = plan.lessons.flatMap((row, i) => [
    { id: 'concept-' + row.id, type: 'text', x: 0, y: i * 210, width: 320, height: 140, text: row.concepts.join('、') },
    { id: 'question-' + row.id, type: 'text', x: 480, y: i * 210, width: 360, height: 140, text: row.question },
  ])
  const edges = plan.lessons.flatMap(row => [
    ...row.prerequisites.map(id => ({ fromNode: 'concept-' + id, toNode: 'concept-' + row.id, label: '先修' })),
    { fromNode: 'concept-' + row.id, toNode: 'question-' + row.id, label: '应用' },
  ]).map((edge, i) => ({ ...edge, id: 'edge-' + i, fromEnd: 'none', toEnd: 'arrow' }))
  return 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify({ nodes, edges }))
}
