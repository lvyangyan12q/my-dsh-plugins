import { useEffect, useMemo, useRef, useState } from 'react'
import type { ClassroomClient } from './classroom-client.ts'
import type { ClassroomLectureView, ClassroomSpaceView, LectureReadView } from './contract.ts'
import { createComposerFace, type ComposerFace, type ConversationLike } from './composer.ts'
import {
  teacherSessionSeat,
  teacherSessionSource,
  type RenderSlotLike,
  type SessionProviderLike,
  type SessionReferenceLike,
  type SessionsLike,
} from './session-zone.tsx'
import {
  checkSourceVersion,
  type SupplementItem,
  type SupplementReturnPoint,
} from './supplement.ts'

export interface SupplementPanelProps {
  space: ClassroomSpaceView
  client: ClassroomClient
  sessions?: SessionsLike
  renderSlot?: RenderSlotLike
  SessionProvider?: SessionProviderLike
  getConversation?: () => ConversationLike | undefined
  /** Current version of the active main lecture, used to warn when the original source changed. */
  currentLectureVersion?: string | null
  /** Initial supplement to open immediately (e.g. when clicked from QuestionContextBar). */
  activeSupplementId?: string | null
  /** Called when the learner explicitly returns to the main course with the frozen return point. */
  onReturnMain?: (returnPoint: SupplementReturnPoint | null) => void
  /** Called when the supplement list changes so the parent can update its badge count. */
  onSupplementsChange?: (items: SupplementItem[]) => void
  /** Optional return-point builder used when manually bookmarking a new doubt from this panel. */
  captureReturnPoint?: () => SupplementReturnPoint | null
}

const styles = `
.lc-supp{display:flex;flex-direction:column;gap:12px;padding:12px;border:1px solid var(--dsh-border,#d8dee4);border-radius:8px;background:var(--dsh-surface,#fff);min-width:0}
.lc-supp-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.lc-supp-head h2,.lc-supp-head h3{margin:0;font-size:15px}
.lc-supp-list{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.lc-supp-card{display:flex;flex-direction:column;gap:6px;padding:10px;border:1px solid var(--dsh-border,#d8dee4);border-radius:8px;background:#f6f8fa}
.lc-supp-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.lc-supp-badge{padding:1px 8px;border-radius:999px;font-size:11px;background:#eaeef2;color:#59636e}
.lc-supp-badge[data-status="active"]{background:#ddf4ff;color:#0550ae}
.lc-supp-badge[data-status="resolved"]{background:#dafbe1;color:#116329}
.lc-supp-preview{padding:8px 10px;border-left:3px solid var(--dsh-accent,#0969da);border-radius:4px;background:#fff;font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
.lc-supp-warn{margin:0;padding:6px 10px;border-radius:6px;background:#fff8c5;color:#7d4e00;font-size:12px}
.lc-supp-error{margin:0;padding:6px 10px;border-radius:6px;background:#ffebe9;color:#82071e;font-size:12px}
.lc-supp-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;min-height:240px}
@media (max-width:860px){.lc-supp-body{grid-template-columns:minmax(0,1fr)}}
.lc-supp-col{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--dsh-border,#d8dee4);border-radius:8px;min-width:0}
.lc-supp-col h4{margin:0;font-size:13px}
.lc-supp-followup{display:flex;gap:6px;align-items:center}
.lc-supp-followup input,.lc-supp-form input,.lc-supp-form textarea{box-sizing:border-box;flex:1;min-width:0;padding:6px 8px;border:1px solid var(--dsh-border,#d8dee4);border-radius:6px;font:inherit;background:#fff;color:inherit}
.lc-supp-form{display:flex;flex-direction:column;gap:6px;padding:10px;border:1px dashed var(--dsh-border,#d8dee4);border-radius:8px}
.lc-supp-session{display:flex;flex-direction:column;flex:1;min-height:200px;border:1px solid var(--dsh-border,#d8dee4);border-radius:6px;background:#fff;overflow:hidden}
.lc-supp-doc{margin:0;padding:8px;border-radius:6px;background:#f6f8fa;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
`

function statusLabel(status: SupplementItem['status']): string {
  if (status === 'active') return '进行中'
  if (status === 'resolved') return '已解决'
  return '已收藏'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '课外课堂操作失败。'
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const rand = Math.floor(Math.random() * 16)
    const val = char === 'x' ? rand : ((rand & 0x3) | 0x8)
    return val.toString(16)
  })
}

export function SupplementPanel(props: SupplementPanelProps) {
  const {
    space,
    client,
    sessions,
    renderSlot,
    SessionProvider,
    getConversation,
    currentLectureVersion,
    activeSupplementId,
    onReturnMain,
    onSupplementsChange,
    captureReturnPoint,
  } = props

  const [items, setItems] = useState<SupplementItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(activeSupplementId ?? null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const [reference, setReference] = useState<SessionReferenceLike | null>(null)
  const [sessionState, setSessionState] = useState<'idle' | 'creating' | 'connecting' | 'ready' | 'error'>('idle')
  const [sessionError, setSessionError] = useState('')
  const [unsavedSession, setUnsavedSession] = useState<{ supplementId: string; sessionId: string } | null>(null)

  const [lectures, setLectures] = useState<ClassroomLectureView[]>([])
  const [selectedLecture, setSelectedLecture] = useState<LectureReadView | null>(null)
  const [followup, setFollowup] = useState('')
  const [followupNotice, setFollowupNotice] = useState('')
  const [practiceAnswer, setPracticeAnswer] = useState('')
  const [practiceNotice, setPracticeNotice] = useState('')

  const [newTitle, setNewTitle] = useState('')
  const [newQuestion, setNewQuestion] = useState('')

  const alive = useRef(true)
  const activeRef = useRef<SessionReferenceLike | null>(null)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    if (activeSupplementId) setOpenId(activeSupplementId)
  }, [activeSupplementId])

  const syncItems = (next: SupplementItem[]) => {
    setItems(next)
    onSupplementsChange?.(next)
  }

  useEffect(() => {
    if (!client.listSupplements) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError('')
    client.listSupplements(space.id, controller.signal).then(record => {
      if (!controller.signal.aborted && alive.current) syncItems(record.items)
    }).catch(cause => {
      if (!controller.signal.aborted && alive.current) setError(messageOf(cause))
    }).finally(() => {
      if (!controller.signal.aborted && alive.current) setLoading(false)
    })
    return () => controller.abort()
  }, [client, space.id])

  const activeItem = useMemo(
    () => (openId === null ? null : items.find(item => item.id === openId) ?? null),
    [items, openId],
  )

  const activeSessionId = activeItem?.sessionId ?? null

  useEffect(() => {
    if (!sessions || !activeSessionId) {
      setReference(null)
      setSessionState(activeSessionId ? 'error' : 'idle')
      if (activeSessionId && !sessions) setSessionError('宿主未提供原生会话服务。')
      return
    }
    const controller = new AbortController()
    let disposed = false
    let owned: SessionReferenceLike
    setSessionState('connecting')
    setSessionError('')
    setReference(null)
    try {
      owned = sessions.retain(activeSessionId, { source: teacherSessionSource, signal: controller.signal })
    } catch (cause) {
      setSessionState('error')
      setSessionError(messageOf(cause))
      return
    }
    activeRef.current = owned
    owned.ready.then(() => {
      if (disposed) return
      setReference(owned)
      setSessionState('ready')
    }, cause => {
      if (disposed || controller.signal.aborted) return
      if (activeRef.current === owned) activeRef.current = null
      owned.release()
      setReference(null)
      setSessionState('error')
      setSessionError(messageOf(cause))
    })
    return () => {
      disposed = true
      controller.abort()
      if (activeRef.current === owned) {
        activeRef.current = null
        owned.release()
      }
      if (alive.current) setReference(null)
    }
  }, [sessions, activeSessionId])

  useEffect(() => {
    if (!activeItem || !client.listSupplementLectures) {
      setLectures([])
      setSelectedLecture(null)
      return
    }
    const controller = new AbortController()
    client.listSupplementLectures(space.id, activeItem.id, controller.signal).then(res => {
      if (!controller.signal.aborted && alive.current) setLectures(res.lectures)
    }).catch(() => {
      if (!controller.signal.aborted && alive.current) setLectures([])
    })
    return () => controller.abort()
  }, [client, space.id, activeItem?.id])

  const composerFace = useMemo<ComposerFace | null>(
    () => (reference === null ? null : createComposerFace({
      spaceId: `${space.id}:${activeItem?.id ?? ''}`,
      reference,
      conversation: () => getConversation?.(),
    })),
    [reference, space.id, activeItem?.id, getConversation],
  )

  const upsertItem = (updated: SupplementItem) => {
    syncItems(items.some(item => item.id === updated.id)
      ? items.map(item => (item.id === updated.id ? updated : item))
      : [...items, updated])
  }

  const startOrEnter = async (item: SupplementItem) => {
    setError('')
    setSessionError('')
    setFollowupNotice('')
    setPracticeNotice('')
    setOpenId(item.id)
    if (item.sessionId !== null) return
    if (!sessions || !client.bindSupplementSession) {
      setSessionState('error')
      setSessionError('宿主未提供原生会话服务或绑定接口，无法开设课外课堂。')
      return
    }
    if (busyId !== null) return
    setBusyId(item.id)
    setSessionState('creating')
    try {
      const pending = unsavedSession?.supplementId === item.id ? unsavedSession.sessionId : null
      const sessionId = pending ?? await sessions.create({ cwd: space.cwd ?? undefined, agentPreset: 'standard' })
      if (!pending) setUnsavedSession({ supplementId: item.id, sessionId })
      const updated = await client.bindSupplementSession(space.id, item.id, sessionId)
      if (!alive.current) return
      setUnsavedSession(null)
      upsertItem(updated)
    } catch (cause) {
      if (!alive.current) return
      setSessionState('error')
      setSessionError(`课外课堂会话绑定失败：${messageOf(cause)}`)
    } finally {
      if (alive.current) setBusyId(null)
    }
  }

  const handleResolve = async (item: SupplementItem) => {
    if (!client.resolveSupplement || busyId !== null) return
    setBusyId(item.id)
    setError('')
    try {
      const updated = await client.resolveSupplement(space.id, item.id)
      if (alive.current) upsertItem(updated)
    } catch (cause) {
      if (alive.current) setError(messageOf(cause))
    } finally {
      if (alive.current) setBusyId(null)
    }
  }

  const handleReopen = async (item: SupplementItem) => {
    if (!client.reopenSupplement || busyId !== null) return
    setBusyId(item.id)
    setError('')
    try {
      const updated = await client.reopenSupplement(space.id, item.id)
      if (!alive.current) return
      upsertItem(updated)
      setOpenId(updated.id)
    } catch (cause) {
      if (alive.current) setError(messageOf(cause))
    } finally {
      if (alive.current) setBusyId(null)
    }
  }

  const handleBookmarkManual = async () => {
    if (!client.bookmarkSupplement || !newTitle.trim() || !newQuestion.trim()) return
    setError('')
    try {
      const created = await client.bookmarkSupplement({
        action: 'supplement-bookmark',
        spaceId: space.id,
        title: newTitle.trim(),
        question: newQuestion.trim(),
        source: {
          kind: 'manual',
          title: newTitle.trim(),
          path: '',
          version: null,
          unsaved: false,
          excerpt: newQuestion.trim(),
          truncated: false,
        },
        returnPoint: captureReturnPoint?.() ?? null,
      })
      if (!alive.current) return
      upsertItem(created)
      setNewTitle('')
      setNewQuestion('')
    } catch (cause) {
      if (alive.current) setError(messageOf(cause))
    }
  }

  const handleFollowup = () => {
    if (!followup.trim()) return
    if (!composerFace) {
      setFollowupNotice('补课会话尚未准备好，请稍候再试。')
      return
    }
    const result = composerFace.append(followup.trim())
    if (result.ok) {
      setFollowup('')
      setFollowupNotice('已追加到本次补课会话草稿，不会自动发送。')
    } else {
      setFollowupNotice(result.reason)
    }
  }

  const handleReadLecture = async (lecture: ClassroomLectureView) => {
    if (!activeItem || !client.readSupplementLecture) return
    try {
      const doc = await client.readSupplementLecture(space.id, activeItem.id, lecture.path)
      if (alive.current) setSelectedLecture(doc)
    } catch (cause) {
      if (alive.current) setError(messageOf(cause))
    }
  }

  const handleSubmitPractice = async () => {
    if (!activeItem || !client.submitSupplementPractice || !practiceAnswer.trim()) return
    setError('')
    try {
      const updated = await client.submitSupplementPractice({
        action: 'supplement-practice-submit',
        spaceId: space.id,
        supplementId: activeItem.id,
        requestId: makeUuid(),
        lessonId: `supplement-${activeItem.id}`,
        contentVersion: activeItem.source.version ?? 'unknown',
        answer: practiceAnswer.trim(),
        sourceExcerpt: activeItem.source.excerpt,
      })
      if (!alive.current) return
      upsertItem(updated)
      setPracticeAnswer('')
      const latest = updated.practice.attempts.at(-1)
      setPracticeNotice(latest ? (latest.feedback ?? '已记录作答。') : '已记录作答。')
    } catch (cause) {
      if (alive.current) setError(messageOf(cause))
    }
  }

  const versionStatus = activeItem ? checkSourceVersion(activeItem.source, currentLectureVersion) : 'unknown'

  return (
    <section className="lc-supp" aria-label="课外课堂">
      <style>{styles}</style>
      <div className="lc-supp-head">
        <h2>{activeItem ? `课外课堂：${activeItem.title}` : `课外课堂（${items.length}）`}</h2>
        <div className="lc-supp-row">
          {activeItem && (
            <>
              <button type="button" className="lc-secondary" onClick={() => setOpenId(null)}>
                全部疑问
              </button>
              {activeItem.status === 'resolved'
                ? (
                  <button type="button" className="lc-secondary" disabled={busyId === activeItem.id} onClick={() => void handleReopen(activeItem)}>
                    重新打开
                  </button>
                )
                : (
                  <button type="button" className="lc-secondary" disabled={busyId === activeItem.id} onClick={() => void handleResolve(activeItem)}>
                    标记已解决
                  </button>
                )}
            </>
          )}
          {onReturnMain && (
            <button type="button" className="lc-secondary" onClick={() => onReturnMain(activeItem?.returnPoint ?? null)}>
              返回主课
            </button>
          )}
        </div>
      </div>

      {error && <p className="lc-supp-error" role="alert">{error}</p>}

      {!activeItem && (
        <>
          {loading && <p role="status">正在读取课外课堂…</p>}
          {!loading && items.length === 0 && (
            <p className="lc-hint">还没有收藏的疑问。收藏不会创建会话或请求模型；点击“开课外课堂”才会建立独立对话与资料。</p>
          )}
          {items.length > 0 && (
            <ul className="lc-supp-list">
              {items.map(item => (
                <li key={item.id} className="lc-supp-card">
                  <div className="lc-supp-row">
                    <strong>{item.title}</strong>
                    <span className="lc-supp-badge" data-status={item.status}>{statusLabel(item.status)}</span>
                    {item.sessionId && <span className="lc-supp-badge">独立会话已绑定</span>}
                    <span className="lc-supp-badge">练习 {item.practice.attempts.length} 次</span>
                  </div>
                  <p className="lc-hint">{item.question}</p>
                  <div className="lc-supp-row">
                    <button
                      type="button"
                      className="lc-secondary"
                      onClick={() => setPreviewId(cur => (cur === item.id ? null : item.id))}
                    >
                      {previewId === item.id ? '收起预览' : '预览来源'}
                    </button>
                    {item.status === 'resolved'
                      ? (
                        <button type="button" className="lc-secondary" disabled={busyId === item.id} onClick={() => void handleReopen(item)}>
                          重新打开
                        </button>
                      )
                      : (
                        <button type="button" className="lc-secondary" disabled={busyId === item.id} onClick={() => void startOrEnter(item)}>
                          {item.sessionId ? '进入课外课堂' : '开课外课堂'}
                        </button>
                      )}
                    {item.status !== 'resolved' && (
                      <button type="button" className="lc-secondary" disabled={busyId === item.id} onClick={() => void handleResolve(item)}>
                        标记已解决
                      </button>
                    )}
                  </div>
                  {previewId === item.id && (
                    <div className="lc-supp-preview">
                      <div>来源：{item.source.title}{item.source.path ? ` · ${item.source.path}` : ''}</div>
                      <div>版本：{item.source.version ?? '未知'}</div>
                      <div>原摘录：{item.source.excerpt}</div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {client.bookmarkSupplement && (
            <div className="lc-supp-form">
              <strong>收藏新疑问（不发送模型请求）</strong>
              <input
                aria-label="疑问标题"
                placeholder="疑问标题，例如：为什么分母变成 50？"
                value={newTitle}
                onChange={e => setNewTitle(e.target.value)}
              />
              <textarea
                aria-label="疑问内容"
                placeholder="写下你想深入弄懂的问题"
                rows={2}
                value={newQuestion}
                onChange={e => setNewQuestion(e.target.value)}
              />
              <div>
                <button
                  type="button"
                  className="lc-secondary"
                  disabled={!newTitle.trim() || !newQuestion.trim()}
                  onClick={() => void handleBookmarkManual()}
                >
                  收藏疑问
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {activeItem && (
        <>
          <div className="lc-supp-row">
            <span className="lc-supp-badge" data-status={activeItem.status}>{statusLabel(activeItem.status)}</span>
            {activeItem.sessionId && <span className="lc-supp-badge">会话：{activeItem.sessionId}</span>}
          </div>

          {versionStatus === 'changed' && (
            <p className="lc-supp-warn" role="status">
              原文已改版：下面保留提问时的原摘录（版本 {activeItem.source.version}），不受主课修改影响。
            </p>
          )}
          <div className="lc-supp-preview">
            <div>问题：{activeItem.question}</div>
            <div>来源：{activeItem.source.title}{activeItem.source.path ? ` · ${activeItem.source.path}` : ''}</div>
            <div>原摘录：{activeItem.source.excerpt}</div>
          </div>

          <div className="lc-supp-body">
            <div className="lc-supp-col">
              <h4>独立补课会话</h4>
              {sessionState === 'creating' && <p role="status">正在创建独立补课会话…</p>}
              {sessionState === 'connecting' && <p role="status">正在恢复独立补课会话…</p>}
              {sessionState === 'error' && (
                <div className="lc-supp-error" role="alert">
                  <p>{sessionError}</p>
                  <button type="button" className="lc-secondary" onClick={() => void startOrEnter(activeItem)}>
                    重试绑定
                  </button>
                </div>
              )}
              {sessionState === 'ready' && reference && SessionProvider && renderSlot && (
                <div className="lc-supp-session">
                  <SessionProvider session={reference}>{renderSlot(teacherSessionSeat, {})}</SessionProvider>
                </div>
              )}
              <div className="lc-supp-followup">
                <input
                  aria-label="继续追问"
                  placeholder="继续追问（复用当前补课会话）"
                  value={followup}
                  onChange={e => setFollowup(e.target.value)}
                />
                <button type="button" className="lc-secondary" disabled={!followup.trim()} onClick={handleFollowup}>
                  继续追问
                </button>
              </div>
              {followupNotice && <p className="lc-hint" role="status">{followupNotice}</p>}
            </div>

            <div className="lc-supp-col">
              <h4>独立讲义与练习</h4>
              {lectures.length === 0
                ? <p className="lc-hint">此课外课堂还没有生成讲义（保存位置：课外/{activeItem.id}/讲义/）。</p>
                : (
                  <ul>
                    {lectures.map(lec => (
                      <li key={lec.path}>
                        <button type="button" className="lc-secondary" onClick={() => void handleReadLecture(lec)}>
                          {lec.title}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              {selectedLecture?.content && (
                <pre className="lc-supp-doc">{selectedLecture.content}</pre>
              )}

              <h4>补课练习（独立记录，不影响主课进度）</h4>
              <p className="lc-hint">已提交 {activeItem.practice.attempts.length} 次尝试。</p>
              <div className="lc-supp-followup">
                <input
                  aria-label="补课练习答案"
                  placeholder="输入答案，例如 75%"
                  value={practiceAnswer}
                  onChange={e => setPracticeAnswer(e.target.value)}
                />
                <button type="button" className="lc-secondary" disabled={!practiceAnswer.trim()} onClick={() => void handleSubmitPractice()}>
                  提交练习
                </button>
              </div>
              {practiceNotice && <p className="lc-hint" role="status">{practiceNotice}</p>}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
