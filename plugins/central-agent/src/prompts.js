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
  ].join('\n')
}
