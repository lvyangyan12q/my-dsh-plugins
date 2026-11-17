/**
 * 中枢客户端面板入口（票 26）——DSH Web 的薄 React 层。
 *
 * 只做三件事：
 * 1. 在 DSH 客户端槽位注册「中枢」主面板与侧栏入口；
 * 2. 用 `src/client-data.js` 的传输层调用 Host 已有 `/api/central-agent/*` 路由；
 * 3. 把所有「服务端数据 → 界面状态」的判断交给纯视图模型 `src/client-view.js`。
 *
 * 本文件不包含业务规则：四态消息、待决策计数、审批动作白名单、证据按需展开都在视图模型里，
 * 由 `node --test` 直接覆盖。面板不写 Vault、不读取执行日志正文、不显示模拟数据。
 *
 * 构建：`node build.mjs`（esbuild）产出 `lib/client.js`；本票未安装、未构建产物入库。
 */
import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { createTransport } from './client-data.js'
import {
  EVIDENCE_SECTION_IDS,
  actionAreaView,
  applyEvidenceError,
  applyEvidenceResult,
  attachEvidenceTask,
  buildAnswerRequest,
  buildFollowupRequest,
  buildSidebar,
  buildSubmitRequest,
  collapseEvidence,
  createEvidenceDrawer,
  describeApiError,
  evidenceSectionView,
  expandEvidence,
  followupOutcomeView,
  mainAreaView,
  submitOutcomeView,
  workspaceOptions,
} from './client-view.js'

export const inject = ['slots', 'layout']

export const panelId = 'central-agent.hub'
export const panelLabel = '中枢'

const h = createElement

const TASKS_PATH = '/api/central-agent/tasks'
const TASK_PATH = '/api/central-agent/task'
const FOLLOWUP_PATH = '/api/central-agent/follow-up'

const styles = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    height: '100%',
    minHeight: 0,
    padding: '12px',
    fontSize: '13px',
    lineHeight: 1.45,
    color: 'var(--dsh-text-primary, #1f2328)',
    background: 'var(--dsh-bg-primary, #ffffff)',
  },
  banner: { border: '1px solid #d0d7de', borderRadius: '8px', padding: '8px 10px', background: '#f6f8fa' },
  bannerError: { borderColor: '#cf222e', background: '#ffebe9' },
  header: { display: 'flex', alignItems: 'center', gap: '8px' },
  title: { fontSize: '15px', fontWeight: 600, margin: 0 },
  grow: { flex: 1, minWidth: 0 },
  columns: { display: 'flex', gap: '10px', flex: 1, minHeight: 0 },
  main: { display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minWidth: 0, overflow: 'auto' },
  sidebar: { width: '300px', minWidth: '240px', overflow: 'auto', borderLeft: '1px solid #d8dee4', paddingLeft: '10px' },
  evidence: { width: '340px', minWidth: '260px', overflow: 'auto', borderLeft: '1px solid #d8dee4', paddingLeft: '10px' },
  card: { border: '1px solid #d8dee4', borderRadius: '8px', padding: '8px 10px', background: 'var(--dsh-bg-secondary, #fbfcfd)' },
  row: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  muted: { color: '#57606a', fontSize: '12px' },
  input: { border: '1px solid #d0d7de', borderRadius: '6px', padding: '4px 6px', fontSize: '13px', minWidth: 0 },
  textarea: { border: '1px solid #d0d7de', borderRadius: '6px', padding: '4px 6px', fontSize: '13px', width: '100%', boxSizing: 'border-box', minHeight: '48px' },
  button: { border: '1px solid #d0d7de', borderRadius: '6px', padding: '3px 10px', background: '#f6f8fa', cursor: 'pointer', fontSize: '12px' },
  buttonPrimary: { borderColor: '#0969da', background: '#0969da', color: '#ffffff' },
  buttonDisabled: { cursor: 'not-allowed', opacity: 0.55 },
  badge: { display: 'inline-block', minWidth: '18px', padding: '0 5px', borderRadius: '9px', background: '#0969da', color: '#fff', fontSize: '11px', textAlign: 'center' },
  badgeAttention: { background: '#cf222e' },
  taskRow: { display: 'block', width: '100%', textAlign: 'left', border: '1px solid transparent', borderRadius: '6px', padding: '5px 6px', background: 'transparent', cursor: 'pointer', fontSize: '12px' },
  taskRowActive: { borderColor: '#0969da', background: '#ddf4ff' },
  list: { margin: 0, paddingLeft: '18px' },
  sectionTitle: { fontSize: '12px', fontWeight: 600, margin: '4px 0' },
  pre: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12px' },
}

const errorStyle = { ...styles.banner, ...styles.bannerError }

function Btn({ disabled, primary, onClick, children, title }) {
  const style = {
    ...styles.button,
    ...(primary ? styles.buttonPrimary : null),
    ...(disabled ? styles.buttonDisabled : null),
  }
  return h('button', { type: 'button', style, disabled, onClick, title }, children)
}

function Notice({ notice }) {
  if (!notice) return null
  if (notice.error) {
    return h('div', { role: 'alert', style: errorStyle }, `${notice.error.title}：${notice.error.message}`)
  }
  return h('div', { role: 'status', style: styles.banner }, notice.message)
}

function Field({ label, children }) {
  return h('label', { style: { display: 'flex', flexDirection: 'column', gap: '2px', flex: 1, minWidth: '160px' } }, h('span', { style: styles.muted }, label), children)
}

function GapList({ gaps }) {
  if (!Array.isArray(gaps) || gaps.length === 0) return null
  return h(
    'ul',
    { style: { ...styles.list, color: '#9a6700', fontSize: '12px' } },
    gaps.map((gap, index) => h('li', { key: `${gap.code ?? 'gap'}-${index}` }, `${gap.code ?? '缺口'}：${gap.message ?? ''}`)),
  )
}

// ---------------------------------------------------------------- 状态徽标

function MessageTimeline({ messages }) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return h('p', { style: styles.muted }, '还没有补充消息。发送后会按 saved → admitted → seen → processed 显示投递证据。')
  }
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
    messages.map((message) =>
      h(
        'div',
        { key: message.id, style: styles.card },
        h(
          'div',
          { style: styles.row },
          h('strong', null, message.statusView.label),
          h('span', { style: styles.muted }, message.summary ?? '（无摘要）'),
        ),
        h(
          'div',
          { style: { ...styles.row, marginTop: '4px' } },
          message.steps.map((step) =>
            h(
              'span',
              {
                key: step.key,
                style: {
                  ...styles.muted,
                  color: step.done ? '#1a7f37' : '#8c959f',
                  textDecoration: step.done ? 'none' : 'none',
                },
                title: step.at ?? '',
              },
              `${step.done ? '●' : '○'} ${step.label}`,
            ),
          ),
        ),
        message.statusView.detail ? h('p', { style: styles.muted }, message.statusView.detail) : null,
        message.error ? h('p', { style: { ...styles.muted, color: '#cf222e' } }, `${message.error.code ?? '错误'}：${message.error.message ?? ''}`) : null,
      ),
    ),
  )
}

function QuestionCard({ card, answerText, onAnswerText, onAnswer, busy }) {
  const isPending = card.cardStatus === 'pending'
  return h(
    'div',
    { style: styles.card },
    h('div', { style: styles.row }, h('strong', null, card.question ?? '（问题内容缺失）'), h('span', { style: styles.muted }, card.statusView.label)),
    isPending
      ? h(
          'div',
          null,
          card.options.length > 0
            ? h(
                'div',
                { style: styles.row },
                card.options.map((option) =>
                  h(Btn, { key: option, onClick: () => onAnswerText(option) }, option),
                ),
              )
            : null,
          h('textarea', {
            style: styles.textarea,
            value: answerText,
            placeholder: '回答该问题（绑定原任务与 questionId）',
            onChange: (event) => onAnswerText(event.target.value),
          }),
          h(
            'div',
            { style: styles.row },
            h(Btn, { primary: true, disabled: busy || answerText.trim() === '', onClick: onAnswer }, '提交回答'),
          ),
        )
      : h(
          'p',
          { style: styles.muted },
          `已回答${card.answerSummary ? `：${card.answerSummary}` : ''}${card.answeredAt ? `（${card.answeredAt}）` : ''}`,
        ),
  )
}

function ActionArea({ actions, actionContext, onContextChange, onRun, busy }) {
  if (!Array.isArray(actions) || actions.length === 0) return null
  return h(
    'div',
    { style: styles.card },
    h('div', { style: styles.sectionTitle }, '审批与动作'),
    h(
      'details',
      null,
      h('summary', { style: styles.muted }, '宿主动作引用（批准/集成需要；模型文本不构成授权）'),
      h(
        'div',
        { style: { ...styles.row, marginTop: '4px' } },
        h(Field, { label: 'actionId' }, h('input', { style: styles.input, value: actionContext.actionId, onChange: (e) => onContextChange({ ...actionContext, actionId: e.target.value }) })),
        h(Field, { label: '目标分支' }, h('input', { style: styles.input, value: actionContext.targetBranch, onChange: (e) => onContextChange({ ...actionContext, targetBranch: e.target.value }) })),
        h(Field, { label: '目标提交' }, h('input', { style: styles.input, value: actionContext.targetCommit, onChange: (e) => onContextChange({ ...actionContext, targetCommit: e.target.value }) })),
        h(Field, { label: '范围摘要' }, h('input', { style: styles.input, value: actionContext.scopeSummary, onChange: (e) => onContextChange({ ...actionContext, scopeSummary: e.target.value }) })),
      ),
    ),
    h(
      'div',
      { style: { ...styles.row, marginTop: '6px' } },
      actions.map((action) =>
        h(
          'span',
          { key: action.id, style: { display: 'inline-flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' } },
          h(
            Btn,
            {
              primary: action.enabled && action.id !== 'stop',
              disabled: busy || !action.enabled,
              onClick: () => onRun(action),
              title: action.reason ?? action.description,
            },
            action.label,
          ),
          action.enabled
            ? h('span', { style: styles.muted }, action.description)
            : h('span', { style: { ...styles.muted, color: '#9a6700', maxWidth: '220px' } }, `不可用：${action.reason}`),
        ),
      ),
    ),
  )
}

function EvidenceDrawer({ evidence, onToggle }) {
  return h(
    'aside',
    { style: styles.evidence, 'aria-label': '证据抽屉' },
    h('div', { style: styles.row }, h('h3', { style: styles.title }, '证据'), h('span', { style: styles.muted }, evidence.taskId ? `任务 ${evidence.taskId}` : '未选择任务')),
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' } },
      EVIDENCE_SECTION_IDS.map((sectionId) => {
        const section = evidenceSectionView(evidence, sectionId)
        const expanded = section.status !== 'collapsed'
        return h(
          'div',
          { key: sectionId, style: styles.card },
          h('div', { style: styles.row }, h('strong', null, section.label), h(Btn, { onClick: () => onToggle(sectionId) }, expanded ? '折叠' : '展开')),
          section.status === 'loading' ? h('p', { style: styles.muted }, '正在按需读取…') : null,
          section.status === 'error' ? h('p', { role: 'alert', style: { ...styles.muted, color: '#cf222e' } }, `${section.error.title}：${section.error.message}`) : null,
          section.status === 'ready' ? h(EvidenceBody, { section }) : null,
        )
      }),
    ),
  )
}

function EvidenceBody({ section }) {
  const data = section.data ?? {}
  if (section.sectionId === 'task-detail') {
    return h(
      'div',
      { style: styles.muted },
      h('div', null, `标题：${data.title ?? '未知'}`),
      h('div', null, `状态：${data.status ?? '未知'}`),
      h('div', null, `工作区：${data.workspace ?? '未记录'}`),
      h('p', { style: styles.pre }, data.description ?? '（没有描述）'),
    )
  }
  if (section.sectionId === 'report-summary') {
    return h(
      'div',
      { style: styles.muted },
      data.available
        ? h('div', null, h('p', { style: styles.pre }, data.summary ?? ''), h('div', null, `发现 ${data.findingsCount} 条 · 证据 ${data.evidenceCount} 条 · 审查 ${data.reviewVerdict ?? '无结论'}`))
        : h('div', null, h('p', null, '报告摘要不可用。'), h(GapList, { gaps: data.gaps })),
    )
  }
  if (section.sectionId === 'review-conclusion') {
    return h(
      'div',
      { style: styles.muted },
      (data.reviews ?? []).length === 0
        ? h('p', null, '没有审查记录。')
        : data.reviews.map((review) =>
            h('div', { key: review.id, style: { marginBottom: '6px' } }, h('div', null, `${review.verdict ?? '未知结论'}（${review.phase ?? '阶段未知'}${review.round ? ` · 第 ${review.round} 轮` : ''}）`), h('p', { style: styles.pre }, review.summary ?? '')),
          ),
    )
  }
  return h(
    'div',
    { style: styles.muted },
    h('div', null, `生成时间：${data.generatedAt ?? '未知'}`),
    h('div', null, `待决策项：${data.pendingDecisionCount ?? 0} · 记录缺口：${data.gapCount ?? 0}`),
    (data.pendingDecisions ?? []).map((item, index) => h('p', { key: `${item.taskId ?? 'task'}-${index}`, style: styles.pre }, `${item.kind ?? '未知'}：${item.ask ?? ''}`)),
    h(GapList, { gaps: data.gaps }),
  )
}

// ---------------------------------------------------------------- 主面板

export function CentralAgentPanel({ transport }) {
  // 传输函数必须稳定：每次渲染都 createTransport() 会让 refreshTasks 依赖变化并反复拉取。
  const [send] = useState(() => transport ?? createTransport())
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const [tasksState, setTasksState] = useState({ status: 'loading' })
  const [activeTaskId, setActiveTaskId] = useState(null)
  const [taskState, setTaskState] = useState({ status: 'idle' })
  const [evidence, setEvidence] = useState(() => createEvidenceDrawer(null))
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ workspace: '', description: '' })
  const [followupText, setFollowupText] = useState('')
  const [answerTexts, setAnswerTexts] = useState({})
  const [actionContext, setActionContext] = useState({ actionId: '', targetBranch: '', targetCommit: '', scopeSummary: '', stopReason: '', preservedRefs: [] })

  const refreshTasks = useCallback(async () => {
    setTasksState({ status: 'loading' })
    const reply = await send({ method: 'GET', path: TASKS_PATH })
    if (!alive.current) return
    if (reply.ok && Array.isArray(reply.body?.tasks)) {
      setTasksState({ status: 'ready', tasks: reply.body.tasks })
    } else if (reply.ok) {
      setTasksState({ status: 'error', reply: { status: 200, transportError: '任务列表响应缺少 tasks 数组' } })
    } else {
      setTasksState({ status: 'error', reply })
    }
  }, [send])

  const loadTask = useCallback(
    async (taskId) => {
      setTaskState({ status: 'loading', taskId })
      setEvidence(createEvidenceDrawer(taskId))
      const reply = await send({ method: 'GET', path: TASK_PATH, query: { taskId } })
      if (!alive.current) return
      if (reply.ok) {
        const task = reply.body?.task ?? null
        setTaskState({ status: 'ready', taskId, task })
        setEvidence((previous) => attachEvidenceTask(previous, task))
      } else {
        setTaskState({ status: 'error', taskId, reply })
        setEvidence((previous) => applyEvidenceError(attachEvidenceTask(previous, null), 'task-detail', reply))
      }
    },
    [send],
  )

  useEffect(() => {
    void refreshTasks()
  }, [refreshTasks])

  const selectTask = useCallback(
    (taskId) => {
      setActiveTaskId(taskId)
      setFollowupText('')
      setAnswerTexts({})
      void loadTask(taskId)
    },
    [loadTask],
  )

  const applyTaskFromBody = useCallback(
    (body) => {
      const task = body?.task ?? null
      if (task?.id) {
        setTaskState({ status: 'ready', taskId: task.id, task })
        setEvidence((previous) => attachEvidenceTask(previous, task))
      }
      void refreshTasks()
    },
    [refreshTasks],
  )

  const runSubmit = useCallback(
    async (prepared) => {
      setBusy(true)
      setNotice(null)
      try {
        const reply = await send(prepared.request)
        if (!alive.current) return
        if (!reply.ok) {
          setNotice({ level: 'error', error: describeApiError(reply) })
          return
        }
        const outcome = submitOutcomeView(reply.body)
        if (outcome.notice) setNotice(outcome.notice)
        else if (outcome.kind === 'clarification') setNotice({ level: 'info', message: outcome.clarification.message })
        if (outcome.task?.id) {
          applyTaskFromBody({ task: outcome.task })
        } else {
          void refreshTasks()
        }
      } finally {
        if (alive.current) setBusy(false)
      }
    },
    [applyTaskFromBody, refreshTasks, send],
  )

  const onSubmitAnalysis = useCallback(() => {
    const prepared = buildSubmitRequest(form)
    if (!prepared.ok) {
      setNotice({ level: 'error', message: prepared.errors.map((error) => error.message).join('；') })
      return
    }
    void runSubmit(prepared)
  }, [form, runSubmit])

  const onClarificationCandidate = useCallback(
    (candidate) => {
      if (!candidate.request) {
        setNotice({ level: 'error', message: '该候选工作区无法生成重新提交请求；请手动输入绝对路径。' })
        return
      }
      void runSubmit({ request: candidate.request })
    },
    [runSubmit],
  )

  const runFollowupRequest = useCallback(
    async (prepared) => {
      setBusy(true)
      setNotice(null)
      try {
        const reply = await send(prepared.request)
        if (!alive.current) return
        if (!reply.ok) {
          setNotice({ level: 'error', error: describeApiError(reply) })
          return
        }
        const outcome = followupOutcomeView(reply.body)
        if (outcome.notice) setNotice(outcome.notice)
        else if (outcome.gap) setNotice({ level: 'error', message: outcome.gap.message })
        if (reply.body?.task?.id) applyTaskFromBody({ task: reply.body.task })
      } finally {
        if (alive.current) setBusy(false)
      }
    },
    [applyTaskFromBody, send],
  )

  const onSendFollowup = useCallback(() => {
    const prepared = buildFollowupRequest({ taskId: activeTaskId, content: followupText })
    if (!prepared.ok) {
      setNotice({ level: 'error', message: prepared.errors.map((error) => error.message).join('；') })
      return
    }
    void runFollowupRequest(prepared).then(() => {
      if (alive.current) setFollowupText('')
    })
  }, [activeTaskId, followupText, runFollowupRequest])

  const onAnswer = useCallback(
    (questionId) => {
      const prepared = buildAnswerRequest({ taskId: activeTaskId, questionId, content: answerTexts[questionId] ?? '' })
      if (!prepared.ok) {
        setNotice({ level: 'error', message: prepared.errors.map((error) => error.message).join('；') })
        return
      }
      void runFollowupRequest(prepared).then(() => {
        if (alive.current) setAnswerTexts((previous) => ({ ...previous, [questionId]: '' }))
      })
    },
    [activeTaskId, answerTexts, runFollowupRequest],
  )

  const onRunAction = useCallback(
    async (action) => {
      if (!action?.request) return
      setBusy(true)
      setNotice(null)
      try {
        const reply = await send(action.request)
        if (!alive.current) return
        if (!reply.ok) {
          setNotice({ level: 'error', error: describeApiError(reply) })
          return
        }
        setNotice({ level: 'info', message: `${action.label}：请求已被中枢接受；请查看任务阶段与证据。` })
        if (reply.body?.task?.id) applyTaskFromBody({ task: reply.body.task })
        else if (activeTaskId) await loadTask(activeTaskId)
        else void refreshTasks()
      } finally {
        if (alive.current) setBusy(false)
      }
    },
    [activeTaskId, applyTaskFromBody, loadTask, refreshTasks, send],
  )

  const onToggleEvidence = useCallback(
    async (sectionId) => {
      const current = evidence.sections[sectionId]
      // 加载中重复点击不改变状态，避免请求返回后把用户刚折叠的分区重新展开。
      if (current === 'loading') return
      if (current === 'ready') {
        setEvidence((previous) => collapseEvidence(previous, sectionId))
        return
      }
      const expanded = expandEvidence(evidence, sectionId)
      setEvidence(expanded.state)
      if (!expanded.request) return
      const reply = await send(expanded.request)
      if (!alive.current) return
      if (reply.ok) setEvidence((previous) => applyEvidenceResult(previous, sectionId, reply.body ?? {}))
      else setEvidence((previous) => applyEvidenceError(previous, sectionId, reply))
    },
    [evidence, send],
  )

  const sidebarTasks = tasksState.status === 'ready' ? tasksState.tasks : undefined
  const sidebar = buildSidebar(sidebarTasks, {
    activeTaskId,
    error: tasksState.status === 'error' ? tasksState.reply : null,
  })
  const workspaces = workspaceOptions(sidebarTasks)
  const task = taskState.status === 'ready' ? taskState.task : null
  const main = mainAreaView({
    taskId: activeTaskId,
    task,
    loading: taskState.status === 'loading',
    error: taskState.status === 'error' ? taskState.reply : null,
    actionContext,
  })
  const actions = task ? actionAreaView(task, actionContext).actions : []
  const stageLabel = main.stage?.label ?? null

  return h(
    'section',
    { style: styles.root, 'aria-label': '中枢面板' },
    h(
      'header',
      { style: styles.header },
      h('h2', { style: styles.title }, '中枢'),
      activeTaskId ? h('span', { style: styles.muted }, `当前任务：${activeTaskId}${stageLabel ? ` · ${stageLabel}` : ''}`) : h('span', { style: styles.muted }, '选择一个任务，或提交新的只读分析请求'),
      h('span', { style: styles.grow }),
      h(Btn, { disabled: busy, onClick: () => void refreshTasks() }, '刷新任务'),
    ),
    h(Notice, { notice }),
    h(
      'div',
      { style: styles.columns },
      h(
        'main',
        { style: styles.main },
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.sectionTitle }, '提交只读分析请求'),
          h(
            'div',
            { style: styles.row },
            h(
              Field,
              { label: '工作区（绝对路径）' },
              h('input', {
                style: styles.input,
                value: form.workspace,
                list: 'central-agent-workspaces',
                placeholder: 'F:/path/to/project',
                onChange: (event) => setForm({ ...form, workspace: event.target.value }),
              }),
            ),
            h(
              Field,
              { label: '分析需求' },
              h('input', {
                style: styles.input,
                value: form.description,
                placeholder: '只读分析入口与配置读取方式',
                onChange: (event) => setForm({ ...form, description: event.target.value }),
              }),
            ),
            h(Btn, { primary: true, disabled: busy, onClick: onSubmitAnalysis }, '提交分析'),
          ),
          h(
            'datalist',
            { id: 'central-agent-workspaces' },
            workspaces.options.map((option) => h('option', { key: option.path, value: option.path })),
          ),
          h(GapList, { gaps: workspaces.gaps }),
        ),
        main.mode === 'idle' ? h('p', { style: styles.muted }, main.message) : null,
        main.mode === 'loading' ? h('p', { role: 'status', style: styles.muted }, main.message) : null,
        main.mode === 'error'
          ? h('div', { role: 'alert', style: errorStyle }, h('strong', null, main.error.title), h('p', { style: styles.pre }, main.error.message), main.gap ? h('p', { style: styles.muted }, `缺口：${main.gap.code}`) : null)
          : null,
        main.mode === 'ready'
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              h(
                'div',
                { style: styles.card },
                h('div', { style: styles.row }, h('strong', null, main.stage.title ?? main.taskId), main.stage.attention ? h('span', { style: { ...styles.badge, ...styles.badgeAttention } }, '需关注') : null),
                h('p', { style: styles.muted }, `阶段：${main.stage.label}${main.stage.known ? '' : '（状态未知）'} · 待决策 ${main.stage.decisionCount}`),
                h(GapList, { gaps: main.stage.gap ? [main.stage.gap] : [] }),
              ),
              h(
                'div',
                { style: styles.card },
                h('div', { style: styles.sectionTitle }, '结果摘要'),
                main.result.available
                  ? h('div', null, h('p', { style: styles.pre }, main.result.summary ?? ''), h('p', { style: styles.muted }, `发现 ${main.result.findingsCount} 条 · 证据 ${main.result.evidenceCount} 条 · 审查 ${main.result.reviewVerdict ?? '无结论'}`))
                  : h('div', null, h('p', { style: styles.muted }, '没有可用摘要。'), h(GapList, { gaps: main.result.gaps })),
              ),
              main.clarification.required
                ? h(
                    'div',
                    { style: errorStyle },
                    h('strong', null, '需要确认工作区归属'),
                    h('p', null, main.clarification.message),
                    h(
                      'div',
                      { style: styles.row },
                      main.clarification.candidates.map((candidate) => h(Btn, { key: candidate.path, disabled: busy, onClick: () => onClarificationCandidate(candidate) }, candidate.path)),
                    ),
                    h(GapList, { gaps: main.clarification.gaps }),
                  )
                : null,
              main.questions.length > 0
                ? h(
                    'div',
                    { style: styles.card },
                    h('div', { style: styles.sectionTitle }, '执行会话提问'),
                    main.questions.map((card) =>
                      h(QuestionCard, {
                        key: card.id,
                        card,
                        answerText: answerTexts[card.id] ?? '',
                        busy,
                        onAnswerText: (value) => setAnswerTexts((previous) => ({ ...previous, [card.id]: value })),
                        onAnswer: () => onAnswer(card.id),
                      }),
                    ),
                  )
                : null,
              h(
                'div',
                { style: styles.card },
                h('div', { style: styles.sectionTitle }, '补充要求'),
                h('textarea', {
                  style: styles.textarea,
                  value: followupText,
                  placeholder: '对原任务补充约束或纠正方向；重复提交同一 messageId 不会产生第二条',
                  onChange: (event) => setFollowupText(event.target.value),
                }),
                h('div', { style: styles.row }, h(Btn, { primary: true, disabled: busy || followupText.trim() === '', onClick: onSendFollowup }, '发送补充')),
                h(MessageTimeline, { messages: main.messages }),
              ),
              h(ActionArea, { actions, actionContext, busy, onContextChange: setActionContext, onRun: (action) => void onRunAction(action) }),
            )
          : null,
      ),
      h(
        'nav',
        { style: styles.sidebar, 'aria-label': '任务侧栏' },
        h('div', { style: styles.row }, h('h3', { style: styles.title }, '任务'), sidebar.totals ? h('span', { style: styles.muted }, `${sidebar.totals.taskCount} 个 · 待决策 ${sidebar.totals.decisionCount}`) : null),
        sidebar.status === 'loading' ? h('p', { role: 'status', style: styles.muted }, sidebar.message) : null,
        sidebar.status === 'error' ? h('div', { role: 'alert', style: errorStyle }, h('strong', null, sidebar.error.title), h('p', { style: styles.pre }, sidebar.error.message)) : null,
        sidebar.status === 'ready' && sidebar.empty ? h('p', { style: styles.muted }, sidebar.emptyMessage) : null,
        sidebar.status === 'ready'
          ? sidebar.groups.map((group) =>
              h(
                'div',
                { key: group.label, style: { marginTop: '8px' } },
                h('div', { style: styles.row }, h('strong', { style: styles.sectionTitle }, group.label), group.decisionCount > 0 ? h('span', { style: styles.badge }, String(group.decisionCount)) : null),
                group.tasks.map((row) =>
                  h(
                    'button',
                    {
                      key: row.id,
                      type: 'button',
                      style: { ...styles.taskRow, ...(row.active ? styles.taskRowActive : null) },
                      onClick: () => selectTask(row.id),
                    },
                    h('div', { style: styles.row }, h('span', { style: styles.grow }, row.title ?? row.id), row.attention ? h('span', { style: { ...styles.badge, ...styles.badgeAttention } }, '!') : null),
                    h('div', { style: styles.muted }, `${row.phaseLabel}${row.decisionCount > 0 ? ` · 待决策 ${row.decisionCount}` : ''}`),
                  ),
                ),
              ),
            )
          : null,
        h(GapList, { gaps: sidebar.gaps }),
      ),
      h(EvidenceDrawer, { evidence, onToggle: (sectionId) => void onToggleEvidence(sectionId) }),
    ),
  )
}

export function apply(ctx) {
  ctx.effect(function* registerCentralAgentSurfaces() {
    yield ctx.slots.inject('main', () =>
      ctx.slots.register({ name: 'main', key: panelId, inject: () => ({ transport: createTransport() }) }, CentralAgentPanel),
    )
    yield ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: panelId, order: 40, label: () => panelLabel }, () =>
        h('span', { 'aria-hidden': 'true' }, '枢'),
      ),
    )
  }, 'central-agent client panel')
}
