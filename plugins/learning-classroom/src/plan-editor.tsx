import { useState } from 'react'
import type { Draft, Revision } from './course-plan.ts'
import { checkOrder, locked } from './plan-revision.ts'

type Row = Draft['lessons'][number]
interface Props {
  base: Draft
  spaceId: string
  save: (input: Revision) => Promise<Draft>
  onSaved: (next: Draft) => void
}

function differences(before: Row[], rows: Row[]) {
  const lines = before.filter(old => !rows.some(row => row.id === old.id)).map(old => '删除 · ' + old.question)
  rows.forEach((row, i) => {
    const j = before.findIndex(old => old.id === row.id)
    const old = before[j]
    if (!old) lines.push('新增 · ' + row.question + ' · 第 ' + (i + 1) + ' 节 · ' + row.minutes + ' 分钟')
    else {
      if (j !== i) lines.push(row.question + ' · 顺序 ' + (j + 1) + ' → ' + (i + 1))
      if (old.minutes !== row.minutes) lines.push(row.question + ' · ' + old.minutes + ' → ' + row.minutes + ' 分钟')
      if (old.prerequisites.join() !== row.prerequisites.join()) lines.push(row.question + ' · 先修 ' + (old.prerequisites.join() || '无') + ' → ' + (row.prerequisites.join() || '无'))
    }
  })
  return lines
}

export function PlanEditor({ base, spaceId, save, onSaved }: Props) {
  const [draft, setDraft] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!draft) return <button onClick={() => setDraft(base.lessons)}>调整课程</button>
  const rows = draft
  const changes = differences(base.lessons, rows)
  let conflict = ''
  try { checkOrder(rows) } catch (cause) { conflict = (cause as Error).message }
  const fixed = (i: number) => !rows[i] || locked(base, rows[i].id)
  const update = (i: number, patch: Partial<Row>) => setDraft(rows.map((row,j) => i === j ? { ...row, ...patch } : row))
  const move = (i: number, j: number) => {
    const copy = [...rows]
    copy.splice(j, 0, ...copy.splice(i, 1))
    setDraft(copy)
  }
  async function confirm() {
    setBusy(true)
    setError('')
    try {
      onSaved(await save({ action:'plan-revise', spaceId, base, lessons:rows }))
      setDraft(null)
    } catch (cause) { setError((cause as Error).message) }
    finally { setBusy(false) }
  }
  return <fieldset disabled={busy} style={{ minWidth:0 }}>
    <legend>调整课程</legend>
    {rows.map((row,i) => <div key={row.id}>
      {i+1}. {row.question}
      {fixed(i) ? ' · 已锁定' : <>
        {!base.lessons.some(item => item.id === row.id) && <>
          <label>问题<input value={row.question} onChange={e => update(i,{question:e.target.value, concepts:[e.target.value]})}/></label>
          <label>成果<input value={row.outcome} onChange={e => update(i,{outcome:e.target.value})}/></label>
        </>}
        <input aria-label={row.question + ' 用时'} type="number" min={1} max={1440} style={{width:65}}
          value={row.minutes || ''} onChange={e => update(i,{minutes:Number(e.target.value)})}/> 分钟
        {i > 0 && <button disabled={fixed(i-1)} onClick={() => move(i,i-1)}>上移</button>}
        {i+1 < rows.length && <button disabled={fixed(i+1)} onClick={() => move(i,i+1)}>下移</button>}
        <button disabled={rows.slice(i+1).some(item => locked(base,item.id))} onClick={() => setDraft(rows.filter(item => item !== row))}>删除</button>
        <details><summary>编辑先修</summary>
          {rows.filter(item => item !== row).map(item => <label key={item.id}>
            <input type="checkbox" checked={row.prerequisites.includes(item.id)}
              onChange={e => update(i,{prerequisites:e.target.checked ? [...row.prerequisites,item.id] : row.prerequisites.filter(id => id !== item.id)})}/>
            {item.question}
          </label>)}
          {row.prerequisites.filter(id => !rows.some(item => item.id === id)).map(id =>
            <button key={id} onClick={() => update(i,{ prerequisites:row.prerequisites.filter(key => key !== id) })}>移除失效先修 {id}</button>)}
        </details>
      </>}
    </div>)}
    <button disabled={rows.length >= 100} onClick={() => setDraft([...rows,{
      id:crypto.randomUUID(), question:'', outcome:'', concepts:[], sources:[], minutes:15, prerequisites:[], lecturePath:null,
    }])}>添加课节</button>
    <div aria-live="polite">变更预览{changes.map((line,i) => <div key={i}>{line}</div>)}</div>
    {conflict && <p role="alert">{conflict}</p>}
    {error && <p role="alert">{error}</p>}
    <button disabled={!changes.length || !!conflict || !rows.length || rows.some(r => !r.question.trim() || !r.outcome.trim() || !Number.isInteger(r.minutes) || r.minutes < 1 || r.minutes > 1440)}
      onClick={() => void confirm()}>确认调整</button>
    <button onClick={() => { setDraft(null); setError('') }}>取消调整</button>
  </fieldset>
}
