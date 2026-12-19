import { evaluateExperimentAst, ExperimentExpressionError } from './experiment-expression.ts'
import type { ExperimentSpec } from './experiment-spec.ts'

export interface ParameterConstraint {
  left: string
  right: string
  reason: string
}

export interface ComputedReadout {
  name: string
  label: string
  unit: string
  decimals: number
  value: number | null
  formatted: string
  error: string | null
}

export interface ExperimentMountBinding {
  sourceWindow: unknown
  mountId: string
  spaceId: string
  version: string | null
}

export interface ExperimentStateMessage {
  type: 'learning-experiment:state'
  mountId: string
  spaceId: string
  version: string | null
  scope: string | null
  parameters: Record<string, number>
}

export interface ExperimentPersistedState {
  spaceId: string
  path: string
  version: string | null
  scope: string | null
  parameters: Record<string, number>
  prediction: string | null
  updatedAt: string
}

export type ParameterValidationResult =
  | { ok: true; values: Record<string, number> }
  | { ok: false; reason: string; field?: string }

export type MessageValidationResult =
  | { ok: true; scope: string | null; values: Record<string, number>; readouts: ComputedReadout[] }
  | { ok: false; reason: string }

export interface RestoreExperimentResult {
  restored: boolean
  values: Record<string, number>
  scope: string | null
  prediction: string | null
  resetReason: string | null
}

export interface ExperimentValidationOptions {
  allowedScopes?: readonly string[]
  defaultScope?: string | null
  constraints?: readonly ParameterConstraint[]
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const STEP_EPSILON = 1e-9

export function defaultExperimentValues(spec: ExperimentSpec): Record<string, number> {
  const values: Record<string, number> = {}
  for (const parameter of spec.parameters) {
    values[parameter.name] = parameter.default
  }
  return values
}

export function validateParameterValues(
  spec: ExperimentSpec,
  input: unknown,
  constraints: readonly ParameterConstraint[] = [],
): ParameterValidationResult {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, reason: '参数对象不合法。' }
  }
  const raw = input as Record<string, unknown>
  const declared = new Map(spec.parameters.map(parameter => [parameter.name, parameter]))

  for (const key of Object.keys(raw)) {
    if (!declared.has(key)) {
      return { ok: false, reason: `存在未知参数：${key}`, field: key }
    }
  }

  const values: Record<string, number> = {}
  for (const parameter of spec.parameters) {
    if (!Object.prototype.hasOwnProperty.call(raw, parameter.name)) {
      return { ok: false, reason: `缺少参数：${parameter.label}（${parameter.name}）。`, field: parameter.name }
    }
    const candidate = raw[parameter.name]
    if (typeof candidate !== 'number' || !Number.isFinite(candidate)) {
      return { ok: false, reason: `参数 ${parameter.label} 必须是有限数值。`, field: parameter.name }
    }
    if (candidate < parameter.min || candidate > parameter.max) {
      return {
        ok: false,
        reason: `参数 ${parameter.label} 超出范围（${parameter.min}–${parameter.max}${parameter.unit ? ` ${parameter.unit}` : ''}）。`,
        field: parameter.name,
      }
    }
    const steps = (candidate - parameter.min) / parameter.step
    if (Math.abs(steps - Math.round(steps)) > STEP_EPSILON) {
      return {
        ok: false,
        reason: `参数 ${parameter.label} 与步长 ${parameter.step} 不符。`,
        field: parameter.name,
      }
    }
    values[parameter.name] = candidate
  }

  for (const constraint of constraints) {
    const left = values[constraint.left]
    const right = values[constraint.right]
    if (typeof left === 'number' && typeof right === 'number' && left > right) {
      return { ok: false, reason: constraint.reason, field: constraint.left }
    }
  }

  return { ok: true, values }
}

function formatNumber(value: number, decimals: number, unit: string): string {
  const fixed = Object.is(value, -0) ? (0).toFixed(decimals) : value.toFixed(decimals)
  return unit === '' ? fixed : `${fixed} ${unit}`
}

export function recomputeExperimentReadouts(
  spec: ExperimentSpec,
  values: Readonly<Record<string, number>>,
): ComputedReadout[] {
  return spec.readouts.map(readout => {
    try {
      const value = evaluateExperimentAst(readout.ast, values)
      return {
        name: readout.name,
        label: readout.label,
        unit: readout.unit,
        decimals: readout.decimals,
        value,
        formatted: formatNumber(value, readout.decimals, readout.unit),
        error: null,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '无法计算'
      if (error instanceof ExperimentExpressionError && message.includes('除零')) {
        return {
          name: readout.name,
          label: readout.label,
          unit: readout.unit,
          decimals: readout.decimals,
          value: null,
          formatted: '分母为零',
          error: '分母为零：当前参数或观察范围下分母为 0，无法计算比例。',
        }
      }
      return {
        name: readout.name,
        label: readout.label,
        unit: readout.unit,
        decimals: readout.decimals,
        value: null,
        formatted: '无法计算',
        error: message,
      }
    }
  })
}

export function validateExperimentMessage(
  message: unknown,
  eventSource: unknown,
  binding: ExperimentMountBinding,
  spec: ExperimentSpec,
  options: ExperimentValidationOptions = {},
): MessageValidationResult {
  if (eventSource === null || eventSource === undefined || eventSource !== binding.sourceWindow) {
    return { ok: false, reason: '已拒绝来自旧窗口或未知窗口的消息。' }
  }
  if (message === null || typeof message !== 'object' || Array.isArray(message)) {
    return { ok: false, reason: '实验消息格式不合法。' }
  }
  const raw = message as Record<string, unknown>
  if (raw.type !== 'learning-experiment:state') {
    return { ok: false, reason: '不支持的实验消息类型。' }
  }
  if (raw.mountId !== binding.mountId) {
    return { ok: false, reason: '实验挂载标识不匹配，已忽略过期消息。' }
  }
  if (raw.spaceId !== binding.spaceId) {
    return { ok: false, reason: '实验消息来自其他主题，已拒绝。' }
  }
  const incomingVersion = raw.version ?? null
  if (incomingVersion !== binding.version) {
    return { ok: false, reason: '实验版本不一致，已拒绝更新。' }
  }
  const scope = typeof raw.scope === 'string' ? raw.scope : raw.scope === null || raw.scope === undefined ? null : '__invalid__'
  if (scope === '__invalid__') {
    return { ok: false, reason: '观察范围格式不合法。' }
  }
  if (scope !== null && options.allowedScopes !== undefined && !options.allowedScopes.includes(scope)) {
    return { ok: false, reason: `不支持的观察范围：${scope}` }
  }
  const validated = validateParameterValues(spec, raw.parameters, options.constraints)
  if (!validated.ok) {
    return { ok: false, reason: validated.reason }
  }
  const readouts = recomputeExperimentReadouts(spec, validated.values)
  return { ok: true, scope, values: validated.values, readouts }
}

export function restoreExperimentState(
  saved: unknown,
  binding: { spaceId: string; path: string; version: string | null },
  spec: ExperimentSpec,
  options: ExperimentValidationOptions = {},
): RestoreExperimentResult {
  const defaults = defaultExperimentValues(spec)
  const defaultScope = options.defaultScope ?? null

  if (saved === null || saved === undefined) {
    return { restored: false, values: defaults, scope: defaultScope, prediction: null, resetReason: null }
  }
  if (typeof saved !== 'object' || Array.isArray(saved)) {
    return {
      restored: false,
      values: defaults,
      scope: defaultScope,
      prediction: null,
      resetReason: '已保存的实验状态损坏，已重置为默认值。',
    }
  }
  const raw = saved as Record<string, unknown>
  if (raw.spaceId !== binding.spaceId) {
    return {
      restored: false,
      values: defaults,
      scope: defaultScope,
      prediction: null,
      resetReason: '已保存的实验状态属于其他主题，已重置为默认值。',
    }
  }
  if (raw.path !== binding.path) {
    return {
      restored: false,
      values: defaults,
      scope: defaultScope,
      prediction: null,
      resetReason: '已保存的实验状态与当前讲义路径不符，已重置为默认值。',
    }
  }
  const savedVersion = raw.version ?? null
  if (savedVersion !== binding.version) {
    return {
      restored: false,
      values: defaults,
      scope: defaultScope,
      prediction: null,
      resetReason: '实验版本已更新，已保存参数无法恢复，已重置为默认值。',
    }
  }
  const scope = typeof raw.scope === 'string' ? raw.scope : raw.scope === null || raw.scope === undefined ? defaultScope : '__invalid__'
  if (scope === '__invalid__' || (scope !== null && options.allowedScopes !== undefined && !options.allowedScopes.includes(scope))) {
    return {
      restored: false,
      values: defaults,
      scope: defaultScope,
      prediction: null,
      resetReason: `无法恢复观察范围（${String(raw.scope)}），已重置为默认值。`,
    }
  }
  const validated = validateParameterValues(spec, raw.parameters, options.constraints)
  if (!validated.ok) {
    return {
      restored: false,
      values: defaults,
      scope: defaultScope,
      prediction: null,
      resetReason: `无法恢复已保存参数（${validated.reason}），已重置为默认值。`,
    }
  }
  const prediction = typeof raw.prediction === 'string' && raw.prediction.trim() !== '' ? raw.prediction : null
  return {
    restored: true,
    values: validated.values,
    scope,
    prediction,
    resetReason: null,
  }
}

export function formatExperimentSummary(
  spec: ExperimentSpec,
  values: Readonly<Record<string, number>>,
  readouts: readonly ComputedReadout[],
  scopeLabel?: string | null,
): string {
  const parts: string[] = []
  if (scopeLabel !== null && scopeLabel !== undefined && scopeLabel.trim() !== '') {
    parts.push(`观察范围：${scopeLabel.trim()}`)
  }
  const params = spec.parameters.map(parameter => {
    const value = values[parameter.name]
    const suffix = parameter.unit === '' ? '' : ` ${parameter.unit}`
    return `${parameter.label} ${value}${suffix}`
  })
  if (params.length > 0) parts.push(`参数：${params.join('，')}`)
  const results = readouts.map(readout =>
    readout.error !== null
      ? `${readout.label} ${readout.formatted}（${readout.error}）`
      : `${readout.label} ${readout.formatted}`,
  )
  if (results.length > 0) parts.push(`读数：${results.join('，')}`)
  return parts.join('；')
}

export function experimentStorageKey(spaceId: string, path: string): string {
  return `lc:experiment:${spaceId}:${path}`
}

export function loadExperimentStateFromStorage(
  storage: StorageLike | null,
  spaceId: string,
  path: string,
): unknown {
  if (storage === null) return null
  try {
    const raw = storage.getItem(experimentStorageKey(spaceId, path))
    if (raw === null || raw === '') return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function saveExperimentStateToStorage(
  storage: StorageLike | null,
  state: ExperimentPersistedState,
): void {
  if (storage === null) return
  try {
    storage.setItem(experimentStorageKey(state.spaceId, state.path), JSON.stringify(state))
  } catch {
    // Storage failures (quota/privacy mode) must never break reading.
  }
}
