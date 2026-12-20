/**
 * get_task 截断封套的「本次实施交付证据」（task-delivery-evidence，票 28）。
 *
 * 背景：工具层 `renderResult` 在输出超过 12k 时会把整个 `task` 丢掉，只留 preview 片段；
 * `get_task` 里本次实施交付的关键事实（正式审查编号/结论、客观差异文件、执行自报验证与
 * 未验证项、验收与集成状态）随之不可结构化读取。
 *
 * 本模块只做**只读投影**：从 `service.getTask()` 的原始视图（`boundedJson` 之前）取一组
 * 类型严格、有界的事实。不读 store、不写盘、不做授权、不复制日志/转录/输出引用/会话身份/
 * 授权凭证，也不声称重新验证过当前磁盘状态。
 *
 * 携带方式（安全边界）：投影结果只保存在**模块私有 WeakMap**，键是真实门面 `get_task`
 * 返回的 result 实例；工具层只能凭同一实例读取。任何外来对象（浅拷贝、JSON 克隆、注入的
 * `delivery`/`deliveryState` 字段、伪造 symbol）都不会被登记，因此不会被当成交付证据渲染；
 * 不存在“从字符串/普通对象反序列化出可信交付证据”的路径。工具层渲染前还须自行核对
 * `ok/operation/hubBinding==='bound'/needsAdoption===false`，非本会话绑定不输出新证据。
 *
 * 首版范围（明确声明，不静默扩展）：
 * - 仅单工作区、首轮实施（round 1）；跨工作区、返工第二轮/已宣布返工时**不回落**首轮旧结论；
 * - 先证明该轮确属当前实施，再经 `implementationReview.rounds[0]` 的 `reviewId/reviewAttemptId`
 *   精确绑定 `task.reviews` 里的正式审查记录与 review attempt（phase/forAttemptId/round/
 *   readOnlyEnforced 全部核对），不使用 latest global review；重复 attempt id 一律 fail closed；
 * - 仅「待验收」或「已验收未集成」给出 `supported:true`；已进入集成等状态显式
 *   `supported:false` + 原因码。**无法证明当前身份时不输出正式审查对象**（只记
 *   `reviewRecorded:true` 表示存在已核实的审查记录，不声称从未审查）；
 * - 审查结论非 passed（blocked / needs_rework 等）时明确 `scope:'review-not-passed'`，
 *   **不输出任何正式审查内容**，也不自动返工（本版不扩展返工范围）；
 * - 客观持久差异（objectiveVerification）、执行者自报（selfReport，仅当 attemptId 与轮次
 *   匹配）、独立审查（review record）分列；显式 `null` 原样保留，缺失/非法记入 `unavailable`，
 *   预算省略记入 `budgetOmitted`，数组一律 `{ total, truncated, items }`；
 * - 投影序列化后 <= 3000 字符（超长/转义/控制字符同样按 JSON 后长度收敛）；压缩走固定有限
 *   省略序列，仍超预算则硬降级为 tiny 的 `delivery-omitted-budget` 占位（< 700 下限）。
 */

/** 证据 schema 版本。 */
export const DELIVERY_EVIDENCE_SCHEMA = 'hub/implementation-delivery@1'

/** 生产预算：交付证据 <= 3000 字符（与 taskState 同一量级，整个封套仍 <= 12k）。 */
export const MAX_DELIVERY_CHARS = 3000
/** 压缩下限：不支持不可能的小预算（低于此值抛 RangeError）。 */
export const MIN_DELIVERY_CHARS = 700

const MAX_STATUS_CHARS = 40
const MAX_ID_CHARS = 80
const MAX_TIMESTAMP_CHARS = 40
const MAX_PATH_CHARS = 240
const MAX_COMMIT_CHARS = 64
const MAX_CODE_CHARS = 80
const MAX_PREVIEW_CHARS = 200
const MAX_SHORT_PREVIEW_CHARS = 160
const MAX_COMMAND_PREVIEW_CHARS = 160
const MAX_RESULT_CHARS = 40

const MAX_FILES = 6
const MAX_CHANGES = 4
const MAX_EXECUTOR_VERIFICATION = 4
const MAX_UNVERIFIED_ITEMS = 4
const MAX_UNAVAILABLE = 16
const MAX_UNAVAILABLE_CHARS = 64
const MAX_BUDGET_OMITTED = 16

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const hasOwn = (value, key) => isObject(value) && Object.prototype.hasOwnProperty.call(value, key)

function pushUnavailable(list, path) {
  if (typeof path === 'string' && path !== '' && !list.includes(path)) list.push(path)
}

/** 预算省略标记：新省略项优先保留；超上限显式标注。 */
function markBudgetOmitted(evidence, path) {
  if (!Array.isArray(evidence.budgetOmitted)) evidence.budgetOmitted = []
  if (!evidence.budgetOmitted.includes(path)) evidence.budgetOmitted.unshift(path)
  if (evidence.budgetOmitted.length > MAX_BUDGET_OMITTED) {
    evidence.budgetOmitted = evidence.budgetOmitted.slice(0, MAX_BUDGET_OMITTED)
    evidence.budgetOmittedTruncated = true
  }
}

/**
 * 去掉控制字符后按 JSON.stringify 后长度收敛；只要发生任何缩短（含转义膨胀收缩），
 * `truncated` 必须为 true（不得出现“文本已变短但仍声称未截断”）。
 * @returns {{ text: string, truncated: boolean } | undefined}
 */
function previewText(value, limit, unavailable, path) {
  if (typeof value !== 'string') {
    pushUnavailable(unavailable, path)
    return undefined
  }
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
  if (cleaned.trim() === '') return undefined
  let truncated = cleaned.length > limit
  let text = truncated ? `${cleaned.slice(0, Math.max(0, limit - 1))}…` : cleaned
  while (text.length > 0 && JSON.stringify(text).length > limit + 16) {
    text = text.slice(0, Math.max(0, Math.floor(text.length * 0.8) - 1))
    truncated = true
  }
  return { text, truncated }
}

/** 严格字符串：非字符串/空白/超长一律视为不可证据化（不截成看似有效的前缀）。 */
function readStrictString(source, key, max, unavailable, path = key) {
  if (!hasOwn(source, key)) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  const value = source[key]
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  return value
}

/** 可空严格字符串：显式 null 保留；其余同 readStrictString。 */
function readNullableStrictString(source, key, max, unavailable, path = key) {
  if (!hasOwn(source, key)) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  const value = source[key]
  if (value === null) return null
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  return value
}

/** 可空整数：显式 null 保留；仅接受安全整数。 */
function readNullableInteger(source, key, unavailable, path = key) {
  if (!hasOwn(source, key)) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  const value = source[key]
  if (value === null) return null
  if (Number.isSafeInteger(value)) return value
  pushUnavailable(unavailable, path)
  return undefined
}

/** 唯一匹配；重复 id 视为身份不可证明（fail closed，不猜第一个/最后一个）。 */
function findUniqueById(list, id) {
  if (!Array.isArray(list) || typeof id !== 'string') return null
  let found = null
  for (const item of list) {
    if (!isObject(item) || item.id !== id) continue
    if (found !== null) return null
    found = item
  }
  return found
}

function reduceArrayItems(evidence, wrapper, keep, path) {
  if (!isObject(wrapper) || !Array.isArray(wrapper.items)) return
  if (wrapper.items.length <= keep && wrapper.truncated !== true) return
  wrapper.items = wrapper.items.slice(0, keep)
  wrapper.truncated = true
  markBudgetOmitted(evidence, path)
}

/** 数组包装：`{ total, truncated, items }`，避免“只看到部分条目就断言没有”。 */
function buildArrayWrapper(source, unavailable, path) {
  if (!Array.isArray(source)) {
    pushUnavailable(unavailable, path)
    return undefined
  }
  return { total: source.length, truncated: false, items: [] }
}

function projectObjectiveDiff(source, unavailable) {
  if (!isObject(source)) {
    pushUnavailable(unavailable, 'objectiveDiff')
    return undefined
  }
  const status = readStrictString(source, 'status', MAX_STATUS_CHARS, unavailable, 'objectiveDiff.status')
  if (status === undefined) return undefined
  const diff = { status }
  if (status === 'available') {
    for (const [key, max] of [['source', MAX_STATUS_CHARS], ['baseCommit', MAX_COMMIT_CHARS], ['headCommit', MAX_COMMIT_CHARS]]) {
      const value = readStrictString(source, key, max, unavailable, `objectiveDiff.${key}`)
      if (value !== undefined) diff[key] = value
    }
    const files = buildArrayWrapper(source.files, unavailable, 'objectiveDiff.files')
    if (files === undefined) return diff
    for (const item of source.files) {
      if (files.items.length >= MAX_FILES) break
      if (!isObject(item)) continue
      const path = readStrictString(item, 'path', MAX_PATH_CHARS, unavailable, 'objectiveDiff.files[].path')
      if (path === undefined) continue
      const entry = { path }
      const itemStatus = readStrictString(item, 'status', MAX_STATUS_CHARS, unavailable, 'objectiveDiff.files[].status')
      if (itemStatus !== undefined) entry.status = itemStatus
      for (const key of ['additions', 'deletions']) {
        const value = readNullableInteger(item, key, unavailable, `objectiveDiff.files[].${key}`)
        if (value !== undefined) entry[key] = value
      }
      files.items.push(entry)
    }
    files.truncated = source.files.length > files.items.length
    diff.files = files
  } else {
    const code = readStrictString(source, 'code', MAX_CODE_CHARS, unavailable, 'objectiveDiff.code')
    if (code !== undefined) diff.code = code
    const message = previewText(source.message, MAX_PREVIEW_CHARS, unavailable, 'objectiveDiff.message')
    if (message !== undefined) {
      diff.messagePreview = message.text
      if (message.truncated) diff.messagePreviewTruncated = true
    }
  }
  return diff
}

/** 执行者自报（仅在 attemptId 与轮次匹配时调用）。 */
function projectExecutor(source, unavailable) {
  const status = readStrictString(source, 'status', MAX_STATUS_CHARS, unavailable, 'executor.status')
  if (status === undefined) return undefined
  const executor = { status }
  const summary = previewText(source.summary, MAX_PREVIEW_CHARS, unavailable, 'executor.summary')
  if (summary !== undefined) {
    executor.summaryPreview = summary.text
    executor.summaryPreviewTruncated = summary.truncated
  }
  const changes = buildArrayWrapper(source.changes, unavailable, 'executor.changes')
  if (changes !== undefined) {
    for (const item of source.changes) {
      if (changes.items.length >= MAX_CHANGES) break
      if (!isObject(item)) continue
      const path = readStrictString(item, 'path', MAX_PATH_CHARS, unavailable, 'executor.changes[].path')
      if (path === undefined) continue
      const entry = { path }
      const note = previewText(item.note, MAX_SHORT_PREVIEW_CHARS, unavailable, 'executor.changes[].note')
      if (note !== undefined) {
        entry.notePreview = note.text
        if (note.truncated) entry.notePreviewTruncated = true
      }
      changes.items.push(entry)
    }
    changes.truncated = source.changes.length > changes.items.length
    executor.changes = changes
  }
  const verification = buildArrayWrapper(source.verification, unavailable, 'executor.verification')
  if (verification !== undefined) {
    for (const item of source.verification) {
      if (verification.items.length >= MAX_EXECUTOR_VERIFICATION) break
      if (!isObject(item)) continue
      const command = previewText(item.command, MAX_COMMAND_PREVIEW_CHARS, unavailable, 'executor.verification[].command')
      if (command === undefined) continue
      // 只保留自报命令与结果；outputRef/日志引用一律不复制。
      const entry = { command: command.text }
      if (command.truncated) entry.commandTruncated = true
      const result = readNullableStrictString(item, 'result', MAX_RESULT_CHARS, unavailable, 'executor.verification[].result')
      if (result !== undefined) entry.result = result
      verification.items.push(entry)
    }
    verification.truncated = source.verification.length > verification.items.length
    executor.verification = verification
  }
  return executor
}

function projectUnverified(source, unavailable) {
  const unverified = buildArrayWrapper(source, unavailable, 'unverified')
  if (unverified === undefined) return undefined
  for (const item of source) {
    if (unverified.items.length >= MAX_UNVERIFIED_ITEMS) break
    if (!isObject(item)) continue
    const code = readStrictString(item, 'code', MAX_CODE_CHARS, unavailable, 'unverified[].code')
    if (code === undefined) continue
    const entry = { code }
    const itemSource = readStrictString(item, 'source', MAX_STATUS_CHARS, unavailable, 'unverified[].source')
    if (itemSource !== undefined) entry.source = itemSource
    const message = previewText(item.message, MAX_PREVIEW_CHARS, unavailable, 'unverified[].message')
    if (message !== undefined) {
      entry.messagePreview = message.text
      if (message.truncated) entry.messagePreviewTruncated = true
    }
    unverified.items.push(entry)
  }
  unverified.truncated = source.length > unverified.items.length
  return unverified
}

/** 验收记录投影：只读白名单字段（不含 by/source/actionId 授权信息）。 */
function projectAcceptance(source, unavailable) {
  const id = readStrictString(source, 'id', MAX_ID_CHARS, unavailable, 'acceptance.id')
  if (id === undefined) return undefined
  const acceptance = { id }
  for (const [key, max, path] of [
    ['taskId', MAX_ID_CHARS, 'acceptance.taskId'],
    ['executionAttemptId', MAX_ID_CHARS, 'acceptance.executionAttemptId'],
    ['reviewId', MAX_ID_CHARS, 'acceptance.reviewId'],
    ['reviewAttemptId', MAX_ID_CHARS, 'acceptance.reviewAttemptId'],
    ['planVersion', MAX_ID_CHARS, 'acceptance.planVersion'],
  ]) {
    const value = readStrictString(source, key, max, unavailable, path)
    if (value !== undefined) acceptance[key] = value
  }
  const reviewRound = readNullableInteger(source, 'reviewRound', unavailable, 'acceptance.reviewRound')
  if (reviewRound !== undefined) acceptance.reviewRound = reviewRound
  const acceptedAt = readNullableStrictString(source, 'acceptedAt', MAX_TIMESTAMP_CHARS, unavailable, 'acceptance.acceptedAt')
  if (acceptedAt !== undefined) acceptance.acceptedAt = acceptedAt
  return acceptance
}

/** 集成状态投影：只保留状态类事实，不携带授权标识/仓库路径。 */
function projectIntegration(source, unavailable) {
  const status = readStrictString(source, 'status', MAX_STATUS_CHARS, unavailable, 'integration.status')
  if (status === undefined) return undefined
  const integration = { status }
  if (isObject(source.verification) && typeof source.verification.passed === 'boolean') {
    integration.verificationPassed = source.verification.passed
  }
  const completedAt = readNullableStrictString(source, 'completedAt', MAX_TIMESTAMP_CHARS, unavailable, 'integration.completedAt')
  if (completedAt !== undefined) integration.completedAt = completedAt
  return integration
}

function finishEvidence(evidence, unavailable) {
  if (unavailable.length > 0) {
    evidence.unavailable = unavailable.slice(0, MAX_UNAVAILABLE).map((item) => item.slice(0, MAX_UNAVAILABLE_CHARS))
    if (unavailable.length > MAX_UNAVAILABLE) evidence.unavailableTruncated = true
  }
  return compactDeliveryEvidence(evidence)
}

/**
 * 从原始 getTask 视图投影本次实施交付证据；与交付无关（既无 implementation 也无
 * implementationReview）时返回 null，避免给所有任务的截断封套塞无关字段。
 * @param {unknown} view `service.getTask()` 返回的原始视图（尚未 boundedJson）
 * @returns {Record<string, unknown> | null}
 */
export function projectDeliveryEvidence(view) {
  if (!isObject(view)) return null
  const implementation = view.implementation
  const reviewFact = isObject(view.implementationReview) ? view.implementationReview : null
  if (!isObject(implementation) && reviewFact === null) return null

  const unavailable = []
  const evidence = { schema: DELIVERY_EVIDENCE_SCHEMA, truncated: true, supported: false }
  const status = readStrictString(view, 'status', MAX_STATUS_CHARS, unavailable, 'status')
  if (status !== undefined) evidence.status = status

  const unsupported = (scope) => {
    evidence.supported = false
    evidence.scope = scope
    return finishEvidence(evidence, unavailable)
  }
  const unsupportedWithReview = (scope) => {
    // 无法证明当前身份：不输出旧 formalReview/旧差异/自报，只标注“确有已核实审查记录”。
    evidence.supported = false
    evidence.scope = scope
    evidence.reviewRecorded = true
    return finishEvidence(evidence, unavailable)
  }

  // 首版只支持单工作区：跨工作区明确声明，不回落单工作区首轮结论。
  const crossWorkspace =
    view.kind === 'cross-workspace'
    || (Array.isArray(view.subtasks) && view.subtasks.length > 0)
    || (view.crossWorkspaceExecution !== null && view.crossWorkspaceExecution !== undefined)
    || (Array.isArray(view.workspaces) && view.workspaces.length > 1)
  if (crossWorkspace) return unsupported('cross-workspace-unsupported')

  if (reviewFact === null || !Array.isArray(reviewFact.rounds) || reviewFact.rounds.length === 0) {
    return unsupported(isObject(implementation) ? 'review-missing' : 'scope-unavailable')
  }
  const rounds = reviewFact.rounds
  const declaredRound = Number.isSafeInteger(reviewFact.round) ? reviewFact.round : null
  if (rounds.length > 1 || (declaredRound !== null && declaredRound > 1)) {
    return unsupported('rework-round-unsupported')
  }
  const round = rounds[0]
  if (!isObject(round) || round.round !== 1) return unsupported('rounds-malformed')
  evidence.round = 1
  // 已宣布返工但第二轮尚未开始：首轮结论不是当前交付，绝不回落到旧审查。
  if (isObject(reviewFact.rework)) return unsupported('rework-pending')

  // 先证明该轮确属当前实施（attempt 身份唯一、状态、轮次）。
  const impl = isObject(implementation) ? implementation : null
  const implAttemptId = readStrictString(impl ?? {}, 'attemptId', MAX_ID_CHARS, unavailable, 'implementation.attemptId')
  if (implAttemptId === undefined) return unsupported('implementation-not-current')
  const implAttempt = findUniqueById(view.attempts, implAttemptId)
  const implAttemptOk =
    isObject(implAttempt)
    && implAttempt.kind === 'implementation'
    && implAttempt.status === 'reported'
    && (implAttempt.reworkRound === null || implAttempt.reworkRound === undefined)
  if (!implAttemptOk || round.executionAttemptId !== implAttemptId) {
    return unsupported('implementation-not-current')
  }
  evidence.implementation = { attemptId: implAttemptId, status: 'reported' }

  const roundVerdict = typeof round.verdict === 'string' ? round.verdict : null
  if (roundVerdict === null) {
    return ['review_pending', 'review_running'].includes(reviewFact.status)
      ? unsupported('review-pending')
      : unsupported('formal-review-incomplete')
  }
  if (roundVerdict !== 'passed') return unsupported('review-not-passed')

  // 正式审查对象/尝试/阶段/轮次/只读约束精确绑定（来自轮次记录，而不是 latest global review）。
  const reviewId = readStrictString(round, 'reviewId', MAX_ID_CHARS, unavailable, 'round.reviewId')
  const reviewAttemptId = readStrictString(round, 'reviewAttemptId', MAX_ID_CHARS, unavailable, 'round.reviewAttemptId')
  const reviewedAt = readStrictString(round, 'reviewedAt', MAX_TIMESTAMP_CHARS, unavailable, 'round.reviewedAt')
  if (reviewId === undefined || reviewAttemptId === undefined || reviewedAt === undefined) {
    return unsupported('formal-review-incomplete')
  }
  const reviewAttempt = findUniqueById(view.attempts, reviewAttemptId)
  const review =
    Array.isArray(view.reviews) && view.reviews.filter((item) => isObject(item) && item.id === reviewId).length === 1
      ? view.reviews.find((item) => isObject(item) && item.id === reviewId)
      : null
  const bindingOk =
    isObject(reviewAttempt)
    && reviewAttempt.kind === 'review'
    && reviewAttempt.phase === 'implementation'
    && reviewAttempt.status === 'passed'
    && reviewAttempt.forAttemptId === implAttemptId
    && reviewAttempt.reviewRound === 1
    && isObject(review)
    && review.attemptId === reviewAttemptId
    && review.phase === 'implementation'
    && review.round === 1
    && review.forAttemptId === implAttemptId
    && review.reviewedAt === reviewedAt
    && review.verdict === 'passed'
  if (!bindingOk) return unsupported('formal-review-mismatch')
  if (reviewAttempt.readOnlyEnforced !== true) return unsupported('review-read-only-unverified')

  const formalReview = {
    id: reviewId,
    attemptId: reviewAttemptId,
    phase: 'implementation',
    round: 1,
    forAttemptId: implAttemptId,
    verdict: 'passed',
    readOnlyEnforced: true,
    reviewedAt,
  }
  const summary = previewText(review.summary, MAX_PREVIEW_CHARS, unavailable, 'formalReview.summary')
  if (summary !== undefined) {
    formalReview.summaryPreview = summary.text
    formalReview.summaryPreviewTruncated = summary.truncated
  }
  if (Array.isArray(review.blocking)) formalReview.blockingCount = review.blocking.length
  else pushUnavailable(unavailable, 'formalReview.blocking')
  if (Array.isArray(review.unverified)) formalReview.unverifiedCount = review.unverified.length
  else pushUnavailable(unavailable, 'formalReview.unverified')
  if (typeof review.scopeExpansion === 'boolean') formalReview.scopeExpansion = review.scopeExpansion

  // 验收：显式 null 保留；非 null 必须绑定同一交付（taskId/planVersion/审查/实施），否则不证实。
  const rawAcceptance = view.acceptance
  let projectedAcceptance
  if (rawAcceptance === null) projectedAcceptance = null
  else if (isObject(rawAcceptance)) projectedAcceptance = projectAcceptance(rawAcceptance, unavailable)
  else {
    pushUnavailable(unavailable, 'acceptance')
    projectedAcceptance = undefined
  }
  const planVersion = typeof view.plan?.version === 'string' ? view.plan.version : null
  const acceptanceOk =
    isObject(projectedAcceptance)
    && projectedAcceptance.taskId === view.id
    && projectedAcceptance.reviewId === reviewId
    && projectedAcceptance.reviewAttemptId === reviewAttemptId
    && projectedAcceptance.reviewRound === 1
    && projectedAcceptance.executionAttemptId === implAttemptId
    && typeof projectedAcceptance.planVersion === 'string'
    && projectedAcceptance.planVersion === planVersion
  if (isObject(projectedAcceptance) && !acceptanceOk) return unsupportedWithReview('acceptance-mismatch')

  // 集成：显式 null 才是“确实没有集成记录”；缺失/非法是未知，不当作未集成。
  const rawIntegration = view.integration
  let projectedIntegration
  if (rawIntegration === null) projectedIntegration = null
  else if (isObject(rawIntegration)) projectedIntegration = projectIntegration(rawIntegration, unavailable)
  else {
    pushUnavailable(unavailable, 'integration')
    projectedIntegration = undefined
  }

  const attachFacts = () => {
    evidence.formalReview = formalReview
    const objectiveDiff = projectObjectiveDiff(view.objectiveVerification, unavailable)
    if (objectiveDiff !== undefined) evidence.objectiveDiff = objectiveDiff
    // 执行自报必须与自己所属的轮次 attempt 匹配，否则不得展示（防止错绑/旧自报）。
    if (isObject(view.selfReport) && view.selfReport.attemptId === round.executionAttemptId) {
      const executor = projectExecutor(view.selfReport, unavailable)
      if (executor !== undefined) evidence.executor = executor
    } else {
      pushUnavailable(unavailable, 'executor.attemptId')
    }
    const unverified = projectUnverified(view.unverifiedItems, unavailable)
    if (unverified !== undefined) evidence.unverified = unverified
  }

  if (status === 'reviewed') {
    const pending =
      projectedAcceptance === null
      && projectedIntegration === null
      && reviewFact.status === 'reviewed'
      && view.currentAttemptId === reviewAttemptId
    if (!pending) return unsupportedWithReview('result-not-current')
    attachFacts()
    evidence.supported = true
    evidence.scope = 'pending-acceptance'
    evidence.acceptance = null
    evidence.integration = null
    return finishEvidence(evidence, unavailable)
  }
  if (status === 'accepted') {
    if (!isObject(projectedAcceptance)) return unsupportedWithReview('acceptance-missing')
    if (projectedIntegration === undefined) {
      evidence.supported = false
      evidence.scope = 'integration-unknown'
      evidence.reviewRecorded = true
      evidence.acceptance = projectedAcceptance
      return finishEvidence(evidence, unavailable)
    }
    if (projectedIntegration !== null) {
      evidence.supported = false
      evidence.scope = 'integration-started'
      evidence.reviewRecorded = true
      evidence.acceptance = projectedAcceptance
      evidence.integration = projectedIntegration
      return finishEvidence(evidence, unavailable)
    }
    attachFacts()
    evidence.supported = true
    evidence.scope = 'accepted-not-integrated'
    evidence.acceptance = projectedAcceptance
    evidence.integration = null
    return finishEvidence(evidence, unavailable)
  }
  if (['integrating', 'integration_failed', 'completed'].includes(status)) {
    evidence.supported = false
    evidence.scope = 'integration-started'
    evidence.reviewRecorded = true
    if (isObject(projectedAcceptance)) evidence.acceptance = projectedAcceptance
    if (isObject(projectedIntegration)) evidence.integration = projectedIntegration
    return finishEvidence(evidence, unavailable)
  }
  if (['implementing', 'review_pending', 'review_running'].includes(status)) {
    return unsupportedWithReview('result-not-current')
  }
  return unsupported('scope-unavailable')
}

// ---------------------------------------------------------------- 有界压缩

function dropKey(evidence, key, path) {
  if (!hasOwn(evidence, key)) return
  if (evidence[key] === null) return // 显式 null 不因预算删除
  delete evidence[key]
  markBudgetOmitted(evidence, path ?? key)
}

function shrinkPreview(evidence, parent, key, limit, path) {
  if (!isObject(parent) || typeof parent[key] !== 'string') return
  if (parent[key].length <= limit && parent[`${key}Truncated`] !== true) return
  parent[key] = `${parent[key].slice(0, Math.max(0, limit - 1))}…`
  parent[`${key}Truncated`] = true
  markBudgetOmitted(evidence, path)
}

/** 硬降级：可证明最小的交付占位（远小于 700 下限）；仅用于压缩无进展的极端预算。 */
function hardMinimalDelivery() {
  return { schema: DELIVERY_EVIDENCE_SCHEMA, truncated: true, supported: false, scope: 'delivery-omitted-budget' }
}

/** 极端预算下的最小交付核心：保留身份/结论/验收/集成状态与显式 null。 */
function coreDelivery(evidence, maxChars) {
  const core = { schema: DELIVERY_EVIDENCE_SCHEMA, truncated: true, supported: evidence.supported === true }
  for (const key of ['scope', 'status']) {
    if (typeof evidence[key] === 'string') core[key] = evidence[key]
  }
  if (evidence.reviewRecorded === true) core.reviewRecorded = true
  if (Number.isSafeInteger(evidence.round)) core.round = evidence.round
  if (evidence.formalReview !== undefined) {
    const review = evidence.formalReview
    const minimal = { id: review.id, attemptId: review.attemptId, phase: review.phase, round: review.round, verdict: review.verdict }
    if (typeof review.reviewedAt === 'string') minimal.reviewedAt = review.reviewedAt
    if (typeof review.readOnlyEnforced === 'boolean') minimal.readOnlyEnforced = review.readOnlyEnforced
    core.formalReview = minimal
  }
  for (const key of ['acceptance', 'integration']) {
    if (!hasOwn(evidence, key)) continue
    const value = evidence[key]
    if (value === null || isObject(value)) core[key] = value === null ? null : { ...value }
  }
  for (const key of ['unavailable', 'budgetOmitted']) {
    if (Array.isArray(evidence[key])) core[key] = evidence[key].slice(0, 8)
  }
  markBudgetOmitted(core, 'delivery-budget')
  const size = () => {
    try {
      return JSON.stringify(core).length
    } catch {
      return Infinity
    }
  }
  // 固定有限省略序列（顺序删减，不循环）：先删正式审查的非核心字段/容器，再删验收/集成/状态。
  // 若删完仍超预算，直接硬降级为 tiny 的“预算省略”占位，绝不空转、绝不超上限。
  const removals = [
    () => {
      if (!isObject(core.formalReview)) return
      for (const key of ['forAttemptId', 'reviewedAt', 'readOnlyEnforced']) {
        if (!hasOwn(core.formalReview, key)) continue
        delete core.formalReview[key]
        markBudgetOmitted(core, `formalReview.${key}`)
      }
    },
    () => { if (isObject(core.formalReview) && hasOwn(core.formalReview, 'attemptId')) { delete core.formalReview.attemptId; markBudgetOmitted(core, 'formalReview.attemptId') } },
    () => { if (isObject(core.formalReview) && hasOwn(core.formalReview, 'phase')) { delete core.formalReview.phase; markBudgetOmitted(core, 'formalReview.phase') } },
    () => { if (isObject(core.formalReview) && hasOwn(core.formalReview, 'round')) { delete core.formalReview.round; markBudgetOmitted(core, 'formalReview.round') } },
    () => { if (isObject(core.formalReview)) { delete core.formalReview; markBudgetOmitted(core, 'formalReview') } },
    () => { if (!hasOwn(core, 'integration')) return; delete core.integration; markBudgetOmitted(core, 'integration') },
    () => { if (!hasOwn(core, 'acceptance')) return; delete core.acceptance; markBudgetOmitted(core, 'acceptance') },
    () => { if (typeof core.status === 'string') delete core.status },
    () => { if (Number.isSafeInteger(core.round)) delete core.round },
    () => { if (typeof core.scope === 'string') delete core.scope },
    () => { if (core.reviewRecorded === true) delete core.reviewRecorded },
    () => { if (Array.isArray(core.budgetOmitted) && core.budgetOmitted.length > 0) core.budgetOmitted.pop() },
    () => { if (Array.isArray(core.unavailable) && core.unavailable.length > 0) core.unavailable.pop() },
  ]
  for (const remove of removals) {
    if (size() <= maxChars) break
    remove()
  }
  return size() > maxChars ? hardMinimalDelivery() : core
}

/**
 * 把交付证据压到给定预算：先省略非核心明细（文件/条目/预览），最后才省略容器；
 * 显式 null 永不因预算删除；每次省略记入 `budgetOmitted`。
 * @param {unknown} evidence
 * @param {number} [maxChars] 合法范围 >= 700；默认 3000
 * @returns {Record<string, unknown>}
 * @throws {RangeError} maxChars 非法或 < 700
 */
export function compactDeliveryEvidence(evidence, maxChars = MAX_DELIVERY_CHARS) {
  if (!Number.isSafeInteger(maxChars) || maxChars < MIN_DELIVERY_CHARS) {
    throw new RangeError(`compactDeliveryEvidence maxChars 必须是 >= ${MIN_DELIVERY_CHARS} 的安全整数`)
  }
  if (!isObject(evidence)) {
    return { schema: DELIVERY_EVIDENCE_SCHEMA, truncated: true, supported: false, scope: 'evidence-invalid' }
  }
  let out
  try {
    out = structuredClone(evidence)
  } catch {
    return { schema: DELIVERY_EVIDENCE_SCHEMA, truncated: true, supported: false, scope: 'evidence-invalid' }
  }
  const size = () => {
    try {
      return JSON.stringify(out).length
    } catch {
      return Infinity
    }
  }
  const actions = [
    () => reduceArrayItems(out, out.objectiveDiff?.files, 3, 'objectiveDiff.files'),
    () => reduceArrayItems(out, out.executor?.changes, 2, 'executor.changes'),
    () => reduceArrayItems(out, out.executor?.verification, 2, 'executor.verification'),
    () => reduceArrayItems(out, out.unverified, 2, 'unverified'),
    () => shrinkPreview(out, out.formalReview, 'summaryPreview', 80, 'formalReview.summaryPreview'),
    () => shrinkPreview(out, out.executor, 'summaryPreview', 80, 'executor.summaryPreview'),
    () => dropKey(out, 'objectiveDiff'),
    () => dropKey(out, 'executor'),
    () => dropKey(out, 'unverified'),
    () => shrinkPreview(out, out.formalReview, 'summaryPreview', 40, 'formalReview.summaryPreview'),
  ]
  for (const action of actions) {
    if (size() <= maxChars) break
    action()
  }
  while (size() > maxChars) {
    const before = size()
    if (isObject(out.objectiveDiff)) dropKey(out, 'objectiveDiff')
    else if (isObject(out.executor)) dropKey(out, 'executor')
    else if (isObject(out.unverified)) dropKey(out, 'unverified')
    else if (typeof out.formalReview?.summaryPreview === 'string') {
      delete out.formalReview.summaryPreview
      delete out.formalReview.summaryPreviewTruncated
      markBudgetOmitted(out, 'formalReview.summaryPreview')
    } else if (before === size()) {
      break
    }
  }
  if (size() > maxChars) {
    const core = coreDelivery(out, maxChars)
    // 硬 cap 兜底：coreDelivery 已保证 <= maxChars（或 tiny 占位），此处再防御一次。
    return JSON.stringify(core).length <= maxChars ? core : hardMinimalDelivery()
  }
  return out
}

// ---------------------------------------------------------------- 私有携带通道

/**
 * 模块私有：只有本模块能写入；键是真实门面返回的 result 实例，值是已压缩投影。
 * 浅拷贝/JSON 克隆/伪造字段都不会命中，因此不能被渲染成可信交付证据。
 */
const deliveryEvidenceByResult = new WeakMap()

/**
 * 由真实门面在 `get_task` 成功后调用：把原始视图投影登记到 result 实例上。
 * 非对象 result / 投影为 null（与交付无关）时不登记。
 * @param {unknown} result 真实门面返回的 result 实例
 * @param {unknown} view `service.getTask()` 原始视图
 */
export function attachDeliveryEvidence(result, view) {
  if (!isObject(result)) return
  const evidence = projectDeliveryEvidence(view)
  if (evidence !== null) deliveryEvidenceByResult.set(result, evidence)
}

/**
 * 工具层读取：只接受同一 result 实例的登记值；未登记/已释放返回 null。
 * 调用方仍须自行核对 ok/operation/绑定，本函数不承担授权判断。
 * @param {unknown} result
 * @returns {Record<string, unknown> | null}
 */
export function readDeliveryEvidence(result) {
  if (!isObject(result)) return null
  return deliveryEvidenceByResult.get(result) ?? null
}
