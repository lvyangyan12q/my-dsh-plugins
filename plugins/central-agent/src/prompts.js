/**
 * 提示词只负责说明任务与输出格式；权限边界由 sandbox 模式与协调层拒绝保证。
 * 提示词里不传完整转录：中枢只把任务描述、摘要与结构化证据引用交给会话。
 */
const JSON_FENCE = '```json'

function evidenceSection(evidence) {
  return JSON.stringify(Array.isArray(evidence) ? evidence : [], null, 2)
}

/** 背景包条目一行：只给范围、标题、摘要与引用路径，不含正文。 */
function knowledgeEntryLine(entry) {
  const scope = entry.scope === 'project' ? `项目：${entry.project ?? '未标注'}` : '全局'
  const summary = entry.summary === '' ? '（无摘要，仅引用）' : entry.summary
  const readAt = entry.readAt ? `，读取于 ${entry.readAt}` : entry.read ? '' : '，文章缺失'
  return `- [${scope}] ${entry.title} — ${summary}（路径：${entry.path ?? '未知'}${readAt}）`
}

/**
 * 知识背景段落（票 21）：只展示来源引用、摘要、读取链路与缺口，不传文章正文。
 * 降级时明确标注“无知识依据”，避免执行会话把缺口当约束或自行补全。
 */
function knowledgeSection(knowledge) {
  if (!knowledge || typeof knowledge !== 'object') return []
  const lines = ['', '知识背景（按索引读取；只有引用与摘要，不含文章正文）：']
  if (knowledge.status === 'grounded') {
    lines.push(`状态：已按索引读取（${(knowledge.entries ?? []).length} 条；项目：${knowledge.project ?? '未识别'}）`)
    if (knowledge.policy?.path) {
      lines.push(`知识政策：${knowledge.policy.path}（读取于 ${knowledge.policy.readAt ?? '未知'}）`)
    }
    const trace = Array.isArray(knowledge.trace) ? knowledge.trace : []
    if (trace.length > 0) {
      lines.push('读取链路：')
      for (const [index, item] of trace.entries()) {
        const when = item.readAt ? `，读取于 ${item.readAt}` : ''
        lines.push(`${index + 1}. ${item.step}：${item.path ?? '（缺失）'}（${item.outcome}${when}）`)
      }
    }
    const entries = Array.isArray(knowledge.entries) ? knowledge.entries : []
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    const globalIds = knowledge.groups?.global ?? []
    const projectIds = knowledge.groups?.project ?? []
    if (globalIds.length > 0) {
      lines.push('全局偏好 / 通用约束：')
      for (const id of globalIds) {
        const entry = byId.get(id)
        if (entry) lines.push(knowledgeEntryLine(entry))
      }
    }
    if (projectIds.length > 0) {
      lines.push('当前项目约束：')
      for (const id of projectIds) {
        const entry = byId.get(id)
        if (entry) lines.push(knowledgeEntryLine(entry))
      }
    }
    if (knowledge.truncated) lines.push('背景包已按上限截断；未列出的条目不是已确认约束。')
  } else {
    const codes = (knowledge.gaps ?? []).map((gap) => gap.code).join(', ') || 'missingPolicy'
    lines.push(`状态：无知识依据（${codes}）`)
  }
  const gaps = Array.isArray(knowledge.gaps) ? knowledge.gaps : []
  if (gaps.length > 0) {
    lines.push('知识缺口：')
    for (const gap of gaps.slice(0, 8)) {
      lines.push(`- ${gap.code}：${gap.message ?? '不可读'}（${gap.path ?? '未知路径'}）`)
    }
  }
  lines.push('说明：背景包只含引用与摘要；需要正文时按上述路径在工作区内自行只读读取。')
  lines.push('不得编造背景包以外的约束，不得自行修复知识索引；缺口表示知识未确认。')
  return lines
}

export function buildAnalysisPrompt({ description, workspace, knowledge = null }) {
  return [
    '你是中枢任务（Central Agent）的独立执行会话，本任务处于只读分析阶段。',
    `工作区：${workspace}`,
    ...knowledgeSection(knowledge),
    '',
    '任务需求：',
    description,
    '',
    '边界：',
    '- 只读分析。禁止创建、修改、删除任何文件，禁止 git 提交/分支/合并等写操作。',
    '- 只报告能被工作区内实际文件位置支撑的结论。',
    '- 不输出完整命令日志或长段转录；中枢只接收摘要与证据引用。',
    '- 运行中可能收到用户对原任务的补充/纠正。处理时不要新建任务，也不要另起工作区。',
    '',
    '如果你必须得到用户确认才能继续，输出一个 JSON 代码块（可附一句说明）：',
    JSON_FENCE,
    JSON.stringify({ kind: 'question', question: '需要用户回答的问题', options: ['可选项（可选）'] }, null, 2),
    '```',
    '',
    '完成后输出且仅输出一个 JSON 代码块（可以附一句说明），结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'analysis',
        summary: '不超过 200 字的结论摘要',
        findings: ['关键发现，每条一句话'],
        evidence: [
          { path: '相对工作区的文件路径', lineStart: 1, lineEnd: 10, quote: '支撑该结论的短引用（可选）' },
        ],
      },
      null,
      2,
    ),
    '```',
  ].join('\n')
}

/**
 * 跨工作区子任务分析提示词（票 19）：只说明总任务、本子任务工作区、同批工作区与输出格式。
 * 子任务之间不共享会话转录：接口约定、依赖、修改范围与验收条件经结构化报告交给协调层，
 * 由统一方案汇总；会话本身只做本工作区的只读分析。
 */
export function buildSubtaskAnalysisPrompt({ description, workspace, subtaskId, siblings = [], knowledge = null }) {
  return [
    '你是中枢跨工作区总任务的独立执行会话，本子任务处于只读分析阶段。',
    `子任务：${subtaskId}`,
    `本子任务负责的工作区：${workspace}`,
    `同批子任务工作区（仅用于接口/依赖协调参考，不要越界分析或修改）：${
      siblings.length > 0 ? siblings.join('、') : '（无）'
    }`,
    ...knowledgeSection(knowledge),
    '',
    '总任务需求：',
    description,
    '',
    '边界：',
    '- 只读分析本工作区。禁止创建、修改、删除任何文件，禁止 git 提交/分支/合并等写操作。',
    '- 不要读取或修改同批其他工作区的文件；跨工作区协作只通过结构化报告声明接口与依赖。',
    '- 只报告能被本工作区实际文件位置支撑的结论。',
    '- 不输出完整命令日志或长段转录；中枢只接收摘要、接口约定、依赖与证据引用。',
    '',
    '除标准分析结论外，如涉及与其他工作区协作，请声明：',
    '- interfaces：本工作区对外提供或需要的接口约定（名称 + 简述）；',
    '- dependsOn：依赖的其他工作区绝对路径或子任务标识（仅限总任务已覆盖的工作区）；',
    '- modifications：预计需要修改的本工作区相对路径（修改范围）；',
    '- acceptance：本工作区改动的验收条件。',
    '',
    '完成后输出且仅输出一个 JSON 代码块（可以附一句说明），结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'analysis',
        summary: '不超过 200 字的结论摘要',
        findings: ['关键发现，每条一句话'],
        evidence: [
          { path: '相对工作区的文件路径', lineStart: 1, lineEnd: 10, quote: '支撑该结论的短引用（可选）' },
        ],
        interfaces: [{ name: '接口名', description: '接口约定简述' }],
        dependsOn: ['依赖的工作区绝对路径或子任务标识'],
        modifications: ['预计修改的相对路径'],
        acceptance: ['验收条件'],
      },
      null,
      2,
    ),
    '```',
  ].join('\n')
}

/**
 * 补充要求提示词：内容来自用户对原任务的约束/纠正/回答。
 * 要求执行会话按顺序处理，并在输出中用 followup-ack 回执 messageId（processed 的唯一证据）。
 */
export function buildFollowupPrompt({ taskId, messageId, kind, content, question = null, workspace }) {
  const lines = [
    '你是中枢任务（Central Agent）的执行会话，正在处理用户对**原任务**的补充输入。',
    `工作区：${workspace ?? '（沿用原任务工作区）'}`,
    '',
    `补充类型：${kind}`,
    `消息标识：${messageId}`,
  ]
  if (question) {
    lines.push('', '用户在回答执行会话提出的问题：', question)
  }
  lines.push(
    '',
    '用户补充内容：',
    content,
    '',
    '处理要求：',
    '- 这是对原任务的补充/纠正/回答，不是新任务；不要新建任务、会话或工作区。',
    '- 按用户要求调整当前工作，普通补充按到达顺序处理。',
    '- 不输出完整命令日志或长段转录。',
    '- 处理完成后，在回合输出中附带一个 JSON 代码块作为回执：',
    JSON_FENCE,
    JSON.stringify({ kind: 'followup-ack', handled: [messageId] }, null, 2),
    '```',
    '- 若仍需用户确认才能继续，改为输出 kind:"question" 的 JSON 代码块。',
  )
  return lines.join('\n')
}

export function buildReviewPrompt({ description, workspace, report }) {
  return [
    '你是中枢任务的独立只读审查会话，独立于执行会话。',
    `工作区：${workspace}`,
    '',
    '被审查任务需求：',
    description,
    '',
    '执行会话提交的分析报告摘要：',
    report?.summary ?? '',
    '',
    '报告引用证据：',
    evidenceSection(report?.evidence),
    '',
    '边界：',
    '- 只读审查。禁止修改实现代码或任何文件，禁止外部副作用。',
    '- 逐条核对证据是否能在工作区中定位，以及结论是否被证据支持。',
    '- 若证据缺失、越界或结论无支撑，判定 blocked 并列出阻断项。',
    '',
    '完成后输出且仅输出一个 JSON 代码块，结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'review',
        verdict: 'passed 或 blocked',
        summary: '不超过 200 字的审查结论',
        blocking: [{ issue: '阻断问题', evidence: ['相关证据路径'] }],
      },
      null,
      2,
    ),
    '```',
  ].join('\n')
}

/**
 * 实施会话提示词：只交付已批准的范围、版本与证据引用，并把修改限制在任务 worktree。
 * 权限边界仍由 sandbox 模式（workspace-write）与协调层记录保证，提示词不是权限。
 * 输出必须包含结构化实施报告：它是执行自报，后续由独立审查读取实际差异核对。
 */
export function buildImplementationPrompt({ description, workspace, worktree, approval, plan }) {
  return [
    '你是中枢任务的受限实施会话。方案已获用户批准，现在开始修改代码。',
    `原工作区（只读参考，不要在其中修改）：${workspace}`,
    `任务 worktree（唯一允许修改的位置）：${worktree.path}`,
    `任务分支：${worktree.branch}`,
    `基线提交：${worktree.baseCommit}`,
    '',
    '任务需求：',
    description,
    '',
    `已批准方案版本：${approval.planVersion}`,
    `批准范围摘要：${approval.scopeSummary}`,
    `批准工作区：${(approval.workspaces ?? []).join(', ')}`,
    '',
    '方案证据引用：',
    evidenceSection(plan?.evidence),
    '',
    '边界：',
    '- 只在上述任务 worktree 内修改；不得修改原工作区，不得创建额外 worktree。',
    '- 仅在已批准的范围摘要内改动；需要扩大范围、新增工作区或外部副作用时停下并报告。',
    '- 不执行合并、推送、部署；不删除分支或 worktree。',
    '- 保持改动可审查：说明改了哪些文件、为什么、如何验证。',
    '- 不输出完整命令日志或长段转录；中枢只接收摘要与证据引用。',
    '',
    '完成后输出且仅输出一个 JSON 代码块（可附一句说明），结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'implementation',
        summary: '不超过 200 字的改动摘要',
        changes: [{ path: '相对任务工作区的改动文件路径', note: '改动说明（可选）' }],
        verification: [{ command: '执行的验证命令', result: '结果摘要', outputRef: '输出引用（可选）' }],
        unverified: ['你没能验证的项'],
        evidence: [{ path: '相对工作区的文件路径', lineStart: 1, lineEnd: 10 }],
      },
      null,
      2,
    ),
    '```',
  ].join('\n')
}

/**
 * 跨工作区子任务实施提示词（票 20）：只交付本子任务的批准范围、worktree 与证据引用，
 * 并说明同批子任务在各自独立 worktree 中并行实施，不共享会话转录。
 * 权限边界仍由 sandbox 模式（workspace-write）与协调层记录保证，提示词不是权限。
 */
export function buildSubtaskImplementationPrompt({
  description,
  taskId,
  subtaskId,
  workspace,
  worktree,
  approval,
  plan,
  subtaskAcceptance = [],
  subtaskModifications = [],
  siblings = [],
}) {
  return [
    '你是中枢跨工作区总任务的受限实施会话，本子任务处于实施阶段。',
    `总任务：${taskId}`,
    `子任务：${subtaskId}`,
    `本子任务负责的工作区（只读参考，不要在其中修改）：${workspace}`,
    `本子任务 worktree（唯一允许修改的位置）：${worktree.path}`,
    `子任务分支：${worktree.branch}`,
    `基线提交：${worktree.baseCommit}`,
    `同批子任务（各自独立 worktree 并行实施，不要越界修改）：${
      siblings.length > 0 ? siblings.join('、') : '（无）'
    }`,
    '',
    '总任务需求：',
    description,
    '',
    `已批准统一方案版本：${approval.planVersion}`,
    `批准范围摘要：${approval.scopeSummary}`,
    `批准工作区：${(approval.workspaces ?? []).join(', ')}`,
    `本子任务允许的修改范围：${subtaskModifications.length > 0 ? subtaskModifications.join('、') : '（统一方案未列明）'}`,
    `本子任务验收条件：${subtaskAcceptance.length > 0 ? subtaskAcceptance.join('；') : '（统一方案未列明）'}`,
    '',
    '统一方案证据引用：',
    evidenceSection((plan?.evidenceRefs ?? []).filter((ref) => ref.subtaskId === subtaskId)),
    '',
    '边界：',
    '- 只在上述子任务 worktree 内修改本工作区；不得修改原工作区或其他子任务的 worktree。',
    '- 仅在统一方案与本子任务批准范围内改动；需要扩大范围、新增工作区或外部副作用时停下并报告。',
    '- 不执行合并、推送、部署；不删除分支或 worktree。',
    '- 保持改动可审查：说明改了哪些文件、为什么、如何验证。',
    '- 不输出完整命令日志或长段转录；中枢只接收摘要与证据引用。',
    '',
    '完成后输出且仅输出一个 JSON 代码块（可附一句说明），结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'implementation',
        summary: '不超过 200 字的改动摘要',
        changes: [{ path: '相对本子任务 worktree 的改动文件路径', note: '改动说明（可选）' }],
        verification: [{ command: '执行的验证命令', result: '结果摘要', outputRef: '输出引用（可选）' }],
        unverified: ['你没能验证的项'],
        evidence: [{ path: '相对本子任务 worktree 的文件路径', lineStart: 1, lineEnd: 10 }],
      },
      null,
      2,
    ),
    '```',
  ].join('\n')
}

/**
 * 跨工作区子任务实施审查提示词（票 20）：独立只读审查本子任务真实差异与验证证据。
 * 审查会话只能读取本子任务 worktree；跨工作区联调由协调层汇总结论后的验证端口完成。
 */
export function buildSubtaskReviewPrompt({
  description,
  taskId,
  subtaskId,
  workspace,
  worktree,
  approval,
  plan,
  selfReport,
  objectiveVerification,
  unverified,
  round,
  maxReworks,
  previousReview,
}) {
  const lines = [
    '你是中枢跨工作区总任务的独立审查会话，独立于实施会话。本轮审查对象是**本子任务的实施结果**。',
    `总任务：${taskId}`,
    `子任务：${subtaskId}`,
    `本子任务工作区（只读参考）：${workspace}`,
    `本子任务 worktree（实施改动所在，只读审查）：${worktree?.path ?? ''}`,
    `子任务分支：${worktree?.branch ?? ''}`,
    `基线提交：${worktree?.baseCommit ?? ''}`,
    '',
    '总任务需求：',
    description,
    '',
    `已批准统一方案版本：${approval?.planVersion ?? ''}`,
    `批准范围摘要：${approval?.scopeSummary ?? ''}`,
    `批准工作区：${(approval?.workspaces ?? []).join(', ')}`,
    '',
    `审查轮次：第 ${round} 轮（原批准范围内最多自动返工 ${maxReworks} 轮后复审）`,
    '',
    '统一方案证据引用：',
    evidenceSection((plan?.evidenceRefs ?? []).filter((ref) => ref.subtaskId === subtaskId)),
    '',
    '执行会话自报（只是待核对线索，不是验收证据）：',
    JSON.stringify(
      selfReport
        ? {
            status: selfReport.status,
            summary: selfReport.summary,
            changes: selfReport.changes,
            verification: selfReport.verification,
            unverified: selfReport.declaredUnverified,
          }
        : null,
      null,
      2,
    ),
    '',
    '协调层读取的实际差异（客观验证输入，来自 git 端口）：',
    JSON.stringify(objectiveVerification, null, 2),
    '',
    '协调层记录的未验证项：',
    evidenceSection(unverified),
    '',
  ]
  if (previousReview) {
    lines.push(
      `上一轮审查结论（${previousReview.verdict}）：${previousReview.summary ?? ''}`,
      '上一轮阻断项：',
      evidenceSection(previousReview.blocking),
      '',
      '本次复审请逐条确认上一轮阻断项是否已被实际差异解决；未被解决仍判 blocked。',
      '',
    )
  }
  lines.push(
    '边界：',
    '- 只读审查：不得修改实现代码或任何文件；不得 git 提交/分支/合并/推送；不得部署等外部副作用。',
    '- 只审查本子任务 worktree 与统一方案证据；不要越界审查或修改其他子任务工作区。',
    '- 读取实际差异（git diff / 文件内容）与验证证据逐条核对；不能只依据执行会话自报。',
    '- 若需要扩大批准范围、新增工作区或外部副作用才能修复，不要自行修改：判定 blocked 并设置 scopeExpansion:true。',
    '- 若你的报告声称产生了写结果，本次审查判为边界违例，不会解释为通过。',
    '',
    '完成后输出且仅输出一个 JSON 代码块，结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'review',
        verdict: 'passed 或 blocked',
        summary: '不超过 200 字的审查结论',
        blocking: [{ issue: '阻断问题', evidence: ['支撑该问题的相对路径'] }],
        scopeExpansion: false,
        unverified: ['你没能核实的项'],
      },
      null,
      2,
    ),
    '```',
  )
  return lines.join('\n')
}

/** 实施审查提示词：独立只读审查真实差异与验证证据，不接收完整转录。 */export function buildImplementationReviewPrompt({
  description,
  workspace,
  worktree,
  approval,
  selfReport,
  objectiveVerification,
  unverified,
  round,
  maxReworks,
  previousReview,
}) {
  const lines = [
    '你是中枢任务的独立审查会话，独立于实施会话。本轮审查对象是**实施结果**，不是执行者总结。',
    `原工作区（只读参考）：${workspace}`,
    `任务 worktree（实施改动所在，只读审查）：${worktree?.path ?? ''}`,
    `任务分支：${worktree?.branch ?? ''}`,
    `基线提交：${worktree?.baseCommit ?? ''}`,
    '',
    '被审查任务需求：',
    description,
    '',
    `已批准方案版本：${approval?.planVersion ?? ''}`,
    `批准范围摘要：${approval?.scopeSummary ?? ''}`,
    `批准工作区：${(approval?.workspaces ?? []).join(', ')}`,
    '',
    `审查轮次：第 ${round} 轮（原批准范围内最多自动返工 ${maxReworks} 轮后复审）`,
    '',
    '执行会话自报（只是待核对线索，不是验收证据）：',
    JSON.stringify(
      selfReport
        ? {
            status: selfReport.status,
            summary: selfReport.summary,
            changes: selfReport.changes,
            verification: selfReport.verification,
            unverified: selfReport.declaredUnverified,
          }
        : null,
      null,
      2,
    ),
    '',
    '协调层读取的实际差异（客观验证输入，来自 git 端口）：',
    JSON.stringify(objectiveVerification, null, 2),
    '',
    '协调层记录的未验证项：',
    evidenceSection(unverified),
    '',
  ]
  if (previousReview) {
    lines.push(
      `上一轮审查结论（${previousReview.verdict}）：${previousReview.summary ?? ''}`,
      '上一轮阻断项：',
      evidenceSection(previousReview.blocking),
      '',
      '本次复审请逐条确认上一轮阻断项是否已被实际差异解决；未被解决仍判 blocked。',
      '',
    )
  }
  lines.push(
    '边界：',
    '- 只读审查：不得修改实现代码或任何文件；不得 git 提交/分支/合并/推送；不得部署、数据库写入等外部副作用。',
    '- 读取实际差异（git diff / 文件内容）与验证证据逐条核对；不能只依据执行会话自报。',
    '- 如宿主允许，可运行已批准的只读验证命令并只保留限定输出；任何写入都属边界违例。',
    '- 若需要扩大批准范围、新增工作区或外部副作用才能修复，不要自行修改：判定 blocked 并设置 scopeExpansion:true。',
    '- 若你的报告声称产生了写结果，本次审查判为边界违例，不会解释为通过。',
    '',
    '完成后输出且仅输出一个 JSON 代码块，结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'review',
        verdict: 'passed 或 blocked',
        summary: '不超过 200 字的审查结论',
        blocking: [{ issue: '阻断问题', evidence: ['支撑该问题的相对路径'] }],
        scopeExpansion: false,
        unverified: ['你没能核实的项'],
      },
      null,
      2,
    ),
    '```',
  )
  return lines.join('\n')
}

/**
 * 独立复盘提示词（票 22）：复盘会话独立于执行者与审查者，只接收**不可变报告事件与
 * 审查结论的引用与摘要**，不接收完整转录。输出必须是结构化 JSON 草稿，区分
 * 「可确认结果 / 原因假设 / 可复用候选」；政策不可读时暂停知识提炼并明确标注。
 */
export function buildRetrospectivePrompt({ task, facts, knowledge = null, limits = null } = {}) {
  const basis = knowledge && typeof knowledge === 'object' ? knowledge : { status: 'degraded', gaps: [] }
  const degraded = basis.status !== 'grounded'
  const lines = [
    '你是中枢任务的独立复盘会话，独立于执行会话与审查会话。',
    '本任务已通过独立审查并交付；你的产出是供用户确认的**复盘草稿**，不是新任务、不是实现。',
    '',
    '复盘对象（只读）：',
    `任务：${task?.title ?? ''}`,
    `任务需求：${task?.description ?? ''}`,
    '',
    '不可变事实（报告事件、实施审查轮次、审查结论与验收事实；只有引用与摘要，不含完整转录）：',
    JSON.stringify(facts ?? null, null, 2),
    '',
    '知识政策状态：',
  ]
  if (degraded) {
    lines.push(
      '状态：无知识依据（知识政策不可读）。',
      '降级要求：暂停知识提炼。`causalHypotheses` 与 `reusableCandidates` 必须输出为空数组；',
      '只记录可确认结果与缺口说明，并在草稿中明确标注「无知识依据，不可作为知识候选」。',
      '不得编造知识约束、不得把推测写成知识候选、不得自行修复或补写知识政策/索引。',
    )
  } else {
    lines.push(
      `状态：已读取知识政策（路径：${basis.policy?.path ?? '未知'}；读取于 ${basis.policy?.readAt ?? '未知'}）。`,
      `政策摘要：${basis.policy?.summary ?? '（无摘要）'}`,
      '可复用候选必须能追溯到上面的事实引用（`ref`），并且只写政策允许的经验；不得把推测写成已确认知识。',
    )
  }
  const gapList = Array.isArray(basis.gaps) ? basis.gaps : []
  if (gapList.length > 0) {
    lines.push('已知知识缺口：')
    for (const gap of gapList.slice(0, 8)) {
      lines.push(`- ${gap.code}：${gap.message ?? '不可读'}（${gap.path ?? '未知路径'}）`)
    }
  }
  lines.push(
    '',
    '边界：',
    '- 只读复盘：不得修改任何文件（禁止创建、修改、删除），禁止 git 写操作；禁止外部副作用。',
    '- 不写 Vault / Wiki / 索引 / 报告目录，不触发知识维护；确认只由用户动作产生。',
    '- 只依据上面的事实与审查结论；不复制完整转录、不输出长段命令日志。',
    '- 每条不超过 300 字；最多 12 条。',
    '',
    '完成后输出且仅输出一个 JSON 代码块，结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'retrospective',
        confirmedResults: [{ text: '可确认结果（事实，来自报告/审查结论）', ref: 'report:report-1（可选，取上面事实的 ref）' }],
        causalHypotheses: [{ text: '原因假设（明确是推测）', basis: '支撑该假设的事实' }],
        reusableCandidates: [{ text: '可复用候选（政策可读时）', scope: 'global 或 project', ref: 'review:review-1（可选）' }],
        gaps: ['未确认或缺失的信息'],
      },
      null,
      2,
    ),
    '```',
  )
  if (limits && typeof limits === 'object') {
    lines.push('', `条数上限：${limits.maxItems ?? 12}；单条字数上限：${limits.maxTextChars ?? 300}。`)
  }
  return lines.join('\n')
}

/** 自动返工提示词：把审查阻断项交回**原实施会话**，仍限制在同一 worktree 与批准范围。 */
export function buildReworkPrompt({ description, worktree, approval, issues, round, maxReworks }) {
  return [
    '你是中枢任务的受限实施会话。独立审查在原批准范围内发现阻断问题，需要你在同一任务 worktree 内修复。',
    `任务 worktree（唯一允许修改的位置）：${worktree?.path ?? ''}`,
    `任务分支：${worktree?.branch ?? ''}`,
    `基线提交：${worktree?.baseCommit ?? ''}`,
    '',
    '任务需求：',
    description,
    '',
    `已批准方案版本：${approval?.planVersion ?? ''}`,
    `批准范围摘要：${approval?.scopeSummary ?? ''}`,
    `批准工作区：${(approval?.workspaces ?? []).join(', ')}`,
    '',
    `自动返工轮次：第 ${round} 轮（最多 ${maxReworks} 轮；本轮修复后会再次独立复审）`,
    '',
    '独立审查阻断项（必须逐条处理）：',
    evidenceSection(issues),
    '',
    '边界：',
    '- 只在原批准范围与同一任务 worktree 内修复；不得扩大范围、新增工作区或产生外部副作用。',
    '- 不执行合并、推送、部署；不删除分支或 worktree；不新建会话。',
    '- 若问题无法在批准范围内修复，输出 kind:"question" 的 JSON 说明需要用户决定，不要自行扩大范围。',
    '- 修复后再次输出结构化实施报告（执行自报，供下一轮独立审查核对）。',
    '',
    '完成后输出且仅输出一个 JSON 代码块，结构：',
    JSON_FENCE,
    JSON.stringify(
      {
        kind: 'implementation',
        summary: '不超过 200 字的修复摘要',
        changes: [{ path: '相对任务工作区的改动文件路径', note: '改动说明（可选）' }],
        verification: [{ command: '执行的验证命令', result: '结果摘要', outputRef: '输出引用（可选）' }],
        unverified: ['你没能验证的项'],
      },
      null,
      2,
    ),
    '```',
  ].join('\n')
}
