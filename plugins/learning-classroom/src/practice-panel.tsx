import { useEffect, useState } from 'react'
import type { ClassroomClient } from './classroom-client.ts'
import {
  attemptStageLabel,
  booksTransferQuestion,
  createEmptyPracticeRecord,
  subwayConditionQuestion,
  summarizePracticeProgress,
  type PracticeAttempt,
  type PracticeQuestion,
  type PracticeRecord,
} from './practice.ts'

export interface PracticePanelProps {
  client: Pick<
    ClassroomClient,
    'readPractice' | 'submitPractice' | 'retryPracticeFeedback' | 'flagPracticeAttempt' | 'markPracticeViewed' | 'markPracticeCompleted'
  >
  spaceId: string
  lessonId: string
  contentVersion: string | null
  questions?: PracticeQuestion[]
  /** Optional handler to jump back to an attempt's original version without moving the main checkpoint. */
  onReviewAttempt?: (attempt: PracticeAttempt) => void
}

function makeRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  // RFC 4122 v4 fallback for environments without crypto.randomUUID
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = Math.floor(Math.random() * 16)
    const v = ch === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

const practiceStyles = `
.lc-practice{margin-top:16px;padding:12px 14px;border:1px solid var(--dsh-border,#d8dee4);border-radius:8px;background:var(--dsh-surface,#fff);display:flex;flex-direction:column;gap:10px}
.lc-practice-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.lc-practice-head h4{margin:0;font-size:14px}
.lc-practice-badges{display:flex;flex-wrap:wrap;gap:6px;font-size:12px}
.lc-practice-badge{padding:2px 8px;border-radius:999px;border:1px solid var(--dsh-border,#d8dee4);background:#f6f8fa}
.lc-practice-prompt{margin:0;font-size:14px;line-height:1.6}
.lc-practice-form{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lc-practice-form input{padding:5px 8px;border:1px solid var(--dsh-border,#d8dee4);border-radius:6px;font:inherit;min-width:160px}
.lc-practice-feedback{padding:8px 10px;border-radius:6px;border:1px solid var(--dsh-border,#d8dee4);background:#f6f8fa;display:flex;flex-direction:column;gap:6px;font-size:13px;line-height:1.5}
.lc-practice-feedback p{margin:0}
.lc-practice-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.lc-practice-doubt{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.lc-practice-doubt input{flex:1;min-width:180px;padding:4px 8px;border:1px solid var(--dsh-border,#d8dee4);border-radius:6px;font:inherit}
.lc-practice-history{margin:0;padding-left:20px;font-size:12px;line-height:1.6}
`

export function PracticePanel({ client, spaceId, lessonId, contentVersion, questions, onReviewAttempt }: PracticePanelProps) {
  const questionList = questions && questions.length > 0
    ? questions
    : [subwayConditionQuestion, booksTransferQuestion]
  const [questionIndex, setQuestionIndex] = useState(0)
  const [record, setRecord] = useState<PracticeRecord>(() => createEmptyPracticeRecord(spaceId))
  const [answer, setAnswer] = useState('')
  const [retryingInput, setRetryingInput] = useState(false)
  const [doubtDraft, setDoubtDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [requestId, setRequestId] = useState<string>(() => makeRequestId())

  const activeQuestion = questionList[questionIndex] ?? questionList[0]
  const versionKey = contentVersion ?? 'unversioned'

  useEffect(() => {
    let active = true
    setQuestionIndex(0)
    setAnswer('')
    setRetryingInput(false)
    setError('')
    setRequestId(makeRequestId())
    const load = async () => {
      try {
        const loaded = client.readPractice ? await client.readPractice(spaceId) : createEmptyPracticeRecord(spaceId)
        if (!active) return
        setRecord(loaded)
        if (client.markPracticeViewed && !loaded.viewedLessons.includes(lessonId)) {
          const updated = await client.markPracticeViewed(spaceId, lessonId)
          if (active) setRecord(updated)
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : '无法读取练习记录。')
      }
    }
    void load()
    return () => { active = false }
  }, [client, spaceId, lessonId])

  const lessonAttempts = record.attempts.filter(item => item.lessonId === lessonId)
  const questionAttempts = lessonAttempts.filter(item => item.questionId === activeQuestion.id)
  const latestAttempt = questionAttempts.at(-1) ?? null
  const progress = summarizePracticeProgress(record, lessonId, activeQuestion.id)
  const showForm = latestAttempt === null || retryingInput

  const submit = async () => {
    if (!client.submitPractice || busy) return
    const trimmed = answer.trim()
    if (trimmed === '') {
      setError('请先填写答案再提交。')
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await client.submitPractice({
        action: 'practice-submit',
        spaceId,
        requestId,
        lessonId,
        questionId: activeQuestion.id,
        contentVersion: versionKey,
        answer: trimmed,
        sourceExcerpt: activeQuestion.sourceExcerpt ?? null,
        question: activeQuestion,
      })
      setRecord(result.record)
      setRetryingInput(false)
      setRequestId(makeRequestId())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '提交答案失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  const retryFeedback = async () => {
    if (!client.retryPracticeFeedback || !latestAttempt || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await client.retryPracticeFeedback({
        action: 'practice-feedback-retry',
        spaceId,
        requestId: latestAttempt.requestId,
        question: activeQuestion,
      })
      setRecord(result.record)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '重试反馈失败，请稍后再试。')
    } finally {
      setBusy(false)
    }
  }

  const flagReview = async () => {
    if (!client.flagPracticeAttempt || !latestAttempt || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await client.flagPracticeAttempt({
        action: 'practice-flag',
        spaceId,
        requestId: latestAttempt.requestId,
        flaggedForReview: !latestAttempt.flaggedForReview,
      })
      setRecord(result.record)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '更新待复习状态失败。')
    } finally {
      setBusy(false)
    }
  }

  const recordDoubt = async () => {
    if (!client.flagPracticeAttempt || !latestAttempt || busy) return
    setBusy(true)
    setError('')
    try {
      const note = doubtDraft.trim() || null
      const result = await client.flagPracticeAttempt({
        action: 'practice-flag',
        spaceId,
        requestId: latestAttempt.requestId,
        stillHasDoubt: true,
        doubtNote: note,
      })
      setRecord(result.record)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '记录疑问失败。')
    } finally {
      setBusy(false)
    }
  }

  const markCompleted = async () => {
    if (!client.markPracticeCompleted || busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await client.markPracticeCompleted(spaceId, lessonId)
      setRecord(updated)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '标记本节完成失败。')
    } finally {
      setBusy(false)
    }
  }

  const switchToTransfer = () => {
    const nextIndex = (questionIndex + 1) % questionList.length
    setQuestionIndex(nextIndex)
    setAnswer('')
    setRetryingInput(false)
    setDoubtDraft('')
    setError('')
    setRequestId(makeRequestId())
  }

  const startRetry = () => {
    setRetryingInput(true)
    setAnswer('')
    setError('')
    setRequestId(makeRequestId())
  }

  if (!client.readPractice) return null

  return (
    <section className="lc-practice" aria-label="随堂练习与理解反馈">
      <style>{practiceStyles}</style>
      <div className="lc-practice-head">
        <h4>{activeQuestion.transferOf ? '换题验证' : '随堂练习'}</h4>
        <div className="lc-practice-badges" aria-label="学习状态">
          <span className="lc-practice-badge">{progress.viewed ? '已浏览' : '未浏览'}</span>
          <span className="lc-practice-badge">{progress.answered ? `已作答（${progress.attemptCount} 次）` : '未作答'}</span>
          <span className="lc-practice-badge">{progress.completed ? '已完成本节' : '未完成本节'}</span>
          {progress.correctOnce && <span className="lc-practice-badge">本次答对（待跨情境复验）</span>}
        </div>
      </div>

      <p className="lc-practice-prompt">{activeQuestion.prompt}</p>
      <p className="lc-hint">
        出处版本：<code>{versionKey}</code> · {activeQuestion.scopeHint}
      </p>

      {error !== '' && <p role="alert">{error}</p>}

      {showForm && (
        <form
          className="lc-practice-form"
          onSubmit={event => {
            event.preventDefault()
            void submit()
          }}
        >
          <input
            type="text"
            aria-label="你的答案"
            placeholder="例如：25% 或 75%"
            value={answer}
            disabled={busy}
            onChange={event => setAnswer(event.target.value)}
          />
          <button type="submit" disabled={busy}>提交答案</button>
        </form>
      )}

      {latestAttempt && !showForm && (
        <div className="lc-practice-feedback" role="status">
          <p>
            <strong>{attemptStageLabel(latestAttempt.attemptNumber)}作答：</strong>
            <span>{latestAttempt.answer}</span>
            {latestAttempt.status === 'feedback-failed' && ' · 反馈暂时失败（已保留本次答案）'}
            {latestAttempt.status === 'submitted' && (latestAttempt.correct ? ' · 本次答对' : ' · 需要再想一想')}
          </p>

          {latestAttempt.status === 'feedback-failed' ? (
            <div className="lc-practice-actions">
              <button type="button" className="lc-secondary" disabled={busy} onClick={() => void retryFeedback()}>
                仅重试反馈
              </button>
            </div>
          ) : (
            <>
              <p>{latestAttempt.feedback}</p>
              <div className="lc-practice-actions">
                {!latestAttempt.correct && (
                  <>
                    <button type="button" disabled={busy} onClick={startRetry}>重试</button>
                    <button type="button" className="lc-secondary" disabled={busy} onClick={() => void flagReview()}>
                      {latestAttempt.flaggedForReview ? '已标记待复习' : '标记待复习'}
                    </button>
                  </>
                )}
                {latestAttempt.correct && (
                  <>
                    {questionList.length > 1 && (
                      <button type="button" disabled={busy} onClick={switchToTransfer}>
                        {activeQuestion.transferOf ? '回到原题' : '换题验证'}
                      </button>
                    )}
                    <button type="button" className="lc-secondary" disabled={busy} onClick={() => void recordDoubt()}>
                      {latestAttempt.stillHasDoubt ? '已记录仍有疑问' : '仍有疑问'}
                    </button>
                  </>
                )}
                {!progress.completed && (
                  <button type="button" className="lc-secondary" disabled={busy} onClick={() => void markCompleted()}>
                    标记本节完成
                  </button>
                )}
              </div>
              {latestAttempt.correct && (
                <div className="lc-practice-doubt">
                  <input
                    type="text"
                    aria-label="疑问备注"
                    placeholder="可选：写下你还不确定的地方"
                    value={doubtDraft}
                    disabled={busy}
                    onChange={event => setDoubtDraft(event.target.value)}
                  />
                </div>
              )}
            </>
          )}
        </div>
      )}

      {lessonAttempts.length > 0 && (
        <details open={lessonAttempts.length > 1}>
          <summary>作答记录（{lessonAttempts.length} 条）</summary>
          <ul className="lc-practice-history">
            {lessonAttempts.map(item => (
              <li key={item.requestId}>
                <strong>{attemptStageLabel(item.attemptNumber)}</strong> · 题目 <code>{item.questionId}</code> · 答案 <code>{item.answer}</code> ·
                版本 <code>{item.contentVersion}</code> ·{' '}
                {item.status === 'feedback-failed' ? '反馈失败' : item.correct ? '本次答对' : '待修正'}
                {item.flaggedForReview ? ' · 待复习' : ''}
                {item.stillHasDoubt ? ` · 仍有疑问${item.doubtNote ? `：${item.doubtNote}` : ''}` : ''}
                {(item.flaggedForReview || !item.correct) && onReviewAttempt && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="lc-secondary"
                      onClick={() => onReviewAttempt(item)}
                    >
                      回看当时版本
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
