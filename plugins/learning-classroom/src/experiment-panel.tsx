import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { buildExperimentSrcdoc } from './experiment-runtime.ts'
import type { ExperimentSpec } from './experiment-spec.ts'
import {
  defaultExperimentValues,
  formatExperimentSummary,
  loadExperimentStateFromStorage,
  recomputeExperimentReadouts,
  restoreExperimentState,
  saveExperimentStateToStorage,
  validateExperimentMessage,
  validateParameterValues,
  type ParameterConstraint,
  type StorageLike,
} from './experiment-state.ts'

import { excerptForQuestion, type AskTeacher, type ExperimentSnapshotMeta } from './question-context.ts'

export interface ExperimentScope {
  id: string
  label: string
}

export interface ExperimentPredictionOption {
  id: string
  label: string
}

/** Frozen snapshot emitted by `ExperimentPanel` for context-aware Q&A. */
export interface ExperimentSnapshot {
  spaceId: string
  spaceTitle: string
  title: string
  path: string
  version: string | null
  scope: string | null
  scopeLabel: string | null
  summary: string
  meta: ExperimentSnapshotMeta
}

export interface ExperimentPanelProps {
  spec: ExperimentSpec
  spaceId: string
  spaceTitle?: string
  path: string
  version: string | null
  scopes?: readonly ExperimentScope[]
  constraints?: readonly ParameterConstraint[]
  predictionOptions?: readonly ExperimentPredictionOption[]
  storage?: StorageLike | null
  askTeacher?: AskTeacher
  onSnapshotChange?: (snapshot: ExperimentSnapshot) => void
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

const experimentPanelStyles = `
.lc-exp-section{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--dsh-border,#d8dee4);border-radius:8px;background:var(--dsh-surface,#fff)}
.lc-exp-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lc-exp-section button[aria-pressed="true"]{border-color:#0969da;background:#ddf4ff;color:#0550ae;font-weight:600}
.lc-exp-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
.lc-exp-control{display:flex;flex-direction:column;gap:4px;font-size:13px}
.lc-exp-control input[type="range"]{width:100%}
.lc-exp-readouts{display:flex;flex-wrap:wrap;gap:10px}
.lc-exp-readout{display:flex;flex-direction:column;gap:2px;padding:8px 12px;border:1px solid var(--dsh-border,#d8dee4);border-radius:8px;background:#f6f8fa;font-size:13px}
.lc-exp-readout strong{font-size:17px;font-variant-numeric:tabular-nums;color:#0969da}
.lc-exp-summary{margin:0;font-size:12px;color:var(--dsh-text-secondary,#59636e);line-height:1.6}
.lc-exp-alert{margin:0;padding:6px 10px;border-radius:6px;background:#ffebe9;color:#cf222e;font-size:12px}
.lc-exp-status{margin:0;padding:6px 10px;border-radius:6px;background:#ddf4ff;color:#0550ae;font-size:12px}
@media (prefers-reduced-motion:reduce){.lc-lecture-experiment,.lc-lecture-experiment *{animation:none!important;transition:none!important}}
`

const EMPTY_SCOPES: readonly ExperimentScope[] = []
const EMPTY_CONSTRAINTS: readonly ParameterConstraint[] = []
const EMPTY_PREDICTIONS: readonly ExperimentPredictionOption[] = []

export function ExperimentPanel(props: ExperimentPanelProps) {
  const {
    spec,
    spaceId,
    spaceTitle = '',
    path,
    version,
    scopes = EMPTY_SCOPES,
    constraints = EMPTY_CONSTRAINTS,
    predictionOptions = EMPTY_PREDICTIONS,
    askTeacher,
    onSnapshotChange,
  } = props
  const storage = props.storage === undefined ? browserStorage() : props.storage
  const mountId = useId()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const srcdoc = useMemo(() => buildExperimentSrcdoc(spec), [spec])
  const allowedScopes = useMemo(() => scopes.map(scope => scope.id), [scopes])
  const defaultScope = scopes[0]?.id ?? null

  const initial = useMemo(() => restoreExperimentState(
    loadExperimentStateFromStorage(storage, spaceId, path),
    { spaceId, path, version },
    spec,
    { allowedScopes: scopes.length > 0 ? allowedScopes : undefined, defaultScope, constraints },
  ), [spec, spaceId, path, version, storage, allowedScopes, defaultScope, constraints, scopes.length])

  const [values, setValues] = useState<Record<string, number>>(initial.values)
  const [scope, setScope] = useState<string | null>(initial.scope)
  const [prediction, setPrediction] = useState<string | null>(initial.prediction)
  const [resetReason, setResetReason] = useState<string | null>(initial.resetReason)
  const [errorMessage, setErrorMessage] = useState('')
  const [askNotice, setAskNotice] = useState('')
  const [askError, setAskError] = useState('')
  const askBusy = useRef(false)

  useEffect(() => {
    setValues(initial.values)
    setScope(initial.scope)
    setPrediction(initial.prediction)
    setResetReason(initial.resetReason)
    setErrorMessage('')
  }, [initial])

  const persist = (nextValues: Record<string, number>, nextScope: string | null, nextPrediction: string | null) => {
    saveExperimentStateToStorage(storage, {
      spaceId,
      path,
      version,
      scope: nextScope,
      parameters: nextValues,
      prediction: nextPrediction,
      updatedAt: new Date().toISOString(),
    })
  }

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const sourceWindow = iframeRef.current?.contentWindow ?? null
      const result = validateExperimentMessage(
        event.data,
        event.source,
        { sourceWindow, mountId, spaceId, version },
        spec,
        { allowedScopes: scopes.length > 0 ? allowedScopes : undefined, constraints },
      )
      if (!result.ok) {
        return
      }
      setErrorMessage('')
      setResetReason(null)
      setValues(result.values)
      if (result.scope !== null) setScope(result.scope)
      persist(result.values, result.scope ?? scope, prediction)
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [mountId, spaceId, version, spec, allowedScopes, constraints, scopes.length, scope, prediction])

  const readouts = useMemo(() => recomputeExperimentReadouts(spec, values), [spec, values])
  const activeScopeLabel = scopes.find(item => item.id === scope)?.label ?? null
  const summaryText = useMemo(
    () => formatExperimentSummary(spec, values, readouts, activeScopeLabel),
    [spec, values, readouts, activeScopeLabel],
  )
  const currentSnapshot = useMemo<ExperimentSnapshot>(() => ({
    spaceId,
    spaceTitle,
    title: spec.title,
    path,
    version,
    scope,
    scopeLabel: activeScopeLabel,
    summary: summaryText,
    meta: {
      scopeLabel: activeScopeLabel,
      parameters: spec.parameters.map(parameter => ({
        name: parameter.name,
        label: parameter.label,
        value: values[parameter.name] ?? parameter.default,
        unit: parameter.unit,
      })),
      readouts: readouts.map(readout => ({
        name: readout.name,
        label: readout.label,
        formatted: readout.formatted,
        error: readout.error,
      })),
      sources: [...spec.sources],
    },
  }), [spaceId, spaceTitle, spec, path, version, scope, activeScopeLabel, summaryText, values, readouts])

  useEffect(() => {
    onSnapshotChange?.(currentSnapshot)
  }, [currentSnapshot, onSnapshotChange])

  const askWithSnapshot = async () => {
    if (askTeacher === undefined || askTeacher.available === false || askBusy.current) return
    const bounded = excerptForQuestion(currentSnapshot.summary)
    if (bounded.text === '') {
      setAskNotice('')
      setAskError('当前实验没有可附加的读数快照。')
      return
    }
    askBusy.current = true
    try {
      const result = await askTeacher.ask({
        kind: 'experiment-snapshot',
        spaceTitle: currentSnapshot.spaceTitle,
        title: currentSnapshot.title,
        path: currentSnapshot.path,
        version: currentSnapshot.version,
        unsaved: false,
        excerpt: bounded.text,
        truncated: bounded.truncated,
        snapshot: currentSnapshot.meta,
      })
      if (result.ok) {
        setAskError('')
        setAskNotice('已把当前实验快照追加到老师输入框，未发送。')
      } else {
        setAskNotice('')
        setAskError(result.reason)
      }
    } finally {
      askBusy.current = false
    }
  }

  const changeParameter = (name: string, rawValue: number) => {
    const candidate = { ...values, [name]: rawValue }
    const check = validateParameterValues(spec, candidate, constraints)
    if (!check.ok) {
      setErrorMessage(check.reason)
      return
    }
    setErrorMessage('')
    setResetReason(null)
    setValues(check.values)
    persist(check.values, scope, prediction)
  }

  const chooseScope = (nextScope: string) => {
    setErrorMessage('')
    setResetReason(null)
    setScope(nextScope)
    persist(values, nextScope, prediction)
  }

  const choosePrediction = (nextPrediction: string) => {
    setPrediction(nextPrediction)
    persist(values, scope, nextPrediction)
  }

  const resetToDefaults = () => {
    const defaults = defaultExperimentValues(spec)
    setErrorMessage('')
    setResetReason('已重置为默认参数与观察范围。')
    setValues(defaults)
    setScope(defaultScope)
    setPrediction(null)
    persist(defaults, defaultScope, null)
  }

  return (
    <div className="lc-lecture-experiment" aria-label="动态实验">
      <style>{experimentPanelStyles}</style>
      <p className="lc-experiment-note" role="note">
        实验由固定可信 runtime 渲染声明式参数与图形，不执行模型 HTML/JS；iframe 仅允许内联脚本、无同源权限，也不接收外部消息或联网。拖动参数只在本地重算，不请求模型。
      </p>

      {resetReason !== null && (
        <p className="lc-exp-status" role="status">{resetReason}</p>
      )}
      {errorMessage !== '' && (
        <p className="lc-exp-alert" role="alert">{errorMessage}</p>
      )}

      <fieldset className="lc-exp-section">
        <legend>先预测</legend>
        <div className="lc-exp-row">
          {predictionOptions.map(option => (
            <button
              key={option.id}
              type="button"
              className="lc-secondary"
              aria-pressed={prediction === option.id}
              onClick={() => choosePrediction(option.id)}
            >
              {option.label}
            </button>
          ))}
          <button
            type="button"
            className="lc-secondary"
            aria-pressed={prediction === 'unsure'}
            onClick={() => choosePrediction('unsure')}
          >
            还不确定
          </button>
        </div>
      </fieldset>

      <section className="lc-exp-section" aria-label="实验参数与读数">
        {scopes.length > 0 && (
          <div className="lc-exp-row" role="group" aria-label="观察范围">
            <strong>观察范围</strong>
            {scopes.map(item => (
              <button
                key={item.id}
                type="button"
                className="lc-secondary"
                aria-pressed={scope === item.id}
                onClick={() => chooseScope(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        <div className="lc-exp-controls">
          {spec.parameters.map(parameter => {
            const currentValue = values[parameter.name] ?? parameter.default
            return (
              <label key={parameter.name} className="lc-exp-control">
                <span>{parameter.label}</span>
                <input
                  type="range"
                  min={parameter.min}
                  max={parameter.max}
                  step={parameter.step}
                  value={currentValue}
                  aria-label={parameter.label}
                  onInput={event => {
                    const next = Number((event.target as HTMLInputElement).value)
                    changeParameter(parameter.name, next)
                  }}
                  onChange={event => {
                    const next = Number((event.target as HTMLInputElement).value)
                    changeParameter(parameter.name, next)
                  }}
                />
                <output>{currentValue}{parameter.unit === '' ? '' : ` ${parameter.unit}`}</output>
              </label>
            )
          })}
        </div>

        <div className="lc-exp-readouts">
          {readouts.map(readout => (
            <div key={readout.name} className="lc-exp-readout">
              <span>{readout.label}</span>
              <strong>{readout.formatted}</strong>
              {readout.error !== null && <span className="lc-exp-alert" role="alert">{readout.error}</span>}
            </div>
          ))}
        </div>

        <div className="lc-exp-row">
          <p className="lc-exp-summary" aria-live="polite">{summaryText}</p>
          {askTeacher !== undefined && (
            <button
              type="button"
              className="lc-secondary"
              disabled={askTeacher.available === false}
              title={askTeacher.available ? '把当前范围、参数、读数和版本冻结追加到老师输入框，不自动发送' : askTeacher.reason}
              onClick={() => { void askWithSnapshot() }}
            >
              用当前快照问老师
            </button>
          )}
          <button type="button" className="lc-secondary" onClick={resetToDefaults}>
            重置为默认值
          </button>
        </div>
        {askNotice !== '' && <p className="lc-exp-status" role="status">{askNotice}</p>}
        {askError !== '' && <p className="lc-exp-alert" role="alert">{askError}</p>}
      </section>

      <iframe
        ref={iframeRef}
        className="lc-experiment-frame"
        title={`动态实验：${spec.title}`}
        sandbox="allow-scripts"
        allow=""
        referrerPolicy="no-referrer"
        srcDoc={srcdoc}
      />

      {(spec.parameters.length > 0 || spec.sources.length > 0) && (
        <div className="lc-experiment-meta">
          {spec.parameters.length > 0 && (
            <section aria-label="实验参数">
              <strong>实验参数</strong>
              <ul>
                {spec.parameters.map(parameter => (
                  <li key={parameter.name}>
                    <code>{parameter.name}</code> {parameter.label}：{parameter.min}–{parameter.max}
                    {parameter.unit === '' ? '' : ` ${parameter.unit}`}，步长 {parameter.step}，默认 {parameter.default}
                    {parameter.unit === '' ? '' : ` ${parameter.unit}`}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {spec.sources.length > 0 && (
            <section aria-label="实验来源">
              <strong>来源</strong>
              <ul>{spec.sources.map((source, index) => <li key={index}>{source}</li>)}</ul>
            </section>
          )}
        </div>
      )}
    </div>
  )
}
