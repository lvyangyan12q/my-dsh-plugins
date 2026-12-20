import { useState } from 'react'
import type { ClassroomClient } from './classroom-client.ts'
import type { Draft } from './course-plan.ts'

type Mapping = { title:string; paths:string[]; selected:string }

export function LegacyImport({ client, spaceId, save, onSaved }: {
  client: ClassroomClient
  spaceId: string
  save: NonNullable<ClassroomClient['revisePlan']>
  onSaved: (draft: Draft) => void
}) {
  const [mapping, setMapping] = useState<Mapping[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function proceed() {
    setBusy(true)
    setError('')
    try {
      if (!mapping) {
        const { lectures } = await client.listLectures(spaceId)
        const groups = new Map<string,string[]>()
        for (const row of lectures) {
          if (row.missing) continue
          const title = row.title || row.fileName
          groups.set(title, [...groups.get(title) ?? [], row.path])
        }
        setMapping(Array.from(groups, ([title, paths]) => ({ title, paths, selected:paths.length === 1 ? paths[0] : '' })))
      } else {
        const lessons = mapping.filter(row => row.selected !== '-').map(({ title, selected }) => ({
          id: crypto.randomUUID(), question:'如何解释「' + title + '」？', outcome:'能解释「' + title + '」',
          minutes:15, prerequisites:[], concepts:[title], sources:[selected], lecturePath:selected,
        }))
        onSaved(await save({ action:'plan-revise', spaceId, base:null, lessons }))
      }
    } catch (cause) { setError((cause as Error).message) }
    finally { setBusy(false) }
  }
  const count = mapping?.filter(row => row.selected !== '-').length ?? 0
  return <section aria-label="整理旧讲义" style={{ overflow:'auto', maxHeight:'40%', overflowWrap:'anywhere', flexShrink:0 }}>
    {!mapping ? <button disabled={busy} onClick={() => void proceed()}>整理为课程</button> : <>
      <p>{mapping.length ? '每个标题选一份讲义，每节暂定 15 分钟。确认只新增课表，原文件保留。' : '暂无可用讲义，请先添加或关联文件。'}</p>
      {mapping.map((row,i) => <div key={row.title}>
        {row.title} → {row.selected && row.selected !== '-' && row.selected}
        <select aria-label={row.title + ' 讲义'} disabled={busy} style={{maxWidth:'100%'}} value={row.selected}
          onChange={e => setMapping(mapping.map((item,j) => i === j ? {...item,selected:e.target.value} : item))}>
          {row.paths.length > 1 && <option value="">同名，请选择路径</option>}
          {row.paths.map(path => <option key={path}>{path}</option>)}
          <option value="-">暂不整理</option>
        </select>
      </div>)}
      {count > 100 && <p>课表最多 100 节，请减少所选讲义。</p>}
      <button disabled={busy || !count || count > 100 || mapping.some(row => !row.selected)} onClick={() => void proceed()}>确认整理</button>
      <button disabled={busy} onClick={() => { setMapping(null); setError('') }}>取消整理</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}
