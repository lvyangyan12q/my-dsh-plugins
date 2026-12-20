/**
 * 客户端面板入口（票 26；2026-11-17 起降级为**辅助面板**，对话为主入口）。
 *
 * 定位：
 * 1. 在 DSH 客户端槽位注册「任务面板（辅助）」与侧栏入口；
 * 2. 用 `src/client-data.js` 的传输层做任务/证据的**辅助查看**（GET 查询）；
 * 3. 仅保留服务端已实现的停止/停止核实动作；不提供新建任务、批准、实施入口。
 * 新建任务与方案批准在「中枢」预设的对话中完成；开始实施与验收也经对话独立确认卡；集成尚未接通。
 *
 * 本文件不包含业务规则：消息状态、待决策计数、证据按需展开都在纯视图模型里，
 * 由 `node --test` 直接覆盖。面板不写 Vault、不读取执行日志正文、不显示模拟数据。
 *
 * 构建：`node build.mjs`（esbuild）产出 `lib/client.js`。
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
  buildSidebar,
  collapseEvidence,
  createEvidenceDrawer,
  describeApiError,
  evidenceSectionView,
  expandEvidence,
  mainAreaView,
} from './client-view.js'

export const inject = ['slots', 'layout']

export const panelId = 'central-agent.hub'
export const panelLabel = '任务面板（辅助）'

const h = createElement

const TASKS_PATH = '/api/central-agent/tasks'
const TASK_PATH = '/api/central-agent/task'

const styles = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    height: '100%',
    minHeight: 0,
    padding: '20px 24px',
    fontSize: 'var(--dsh-content-font-size, 14px)',
    lineHeight: 1.45,
    color: 'var(--dsw-alias-label-primary)',
    background: 'var(--dsw-alias-bg-base)',
    fontFamily: 'inherit',
    boxSizing: 'border-box',
  },
  banner: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '12px', padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1)' },
  bannerError: { borderColor: 'var(--dsw-alias-state-error-primary)', background: 'var(--dsw-alias-bg-layer-2)' },
  header: { display: 'flex', alignItems: 'center', gap: '8px' },
  title: { fontSize: '18px', fontWeight: 600, margin: 0 },
  grow: { flex: 1, minWidth: 0 },
  columns: { display: 'flex', gap: '14px', flex: 1, minHeight: 0 },
  main: { display: 'flex', flexDirection: 'column', gap: '12px', flex: 1, minWidth: 0, maxWidth: '880px', overflow: 'auto' },
  sidebar: { width: '288px', minWidth: '232px', overflow: 'auto', background: 'var(--dsw-alias-bg-layer-1)', borderRadius: '12px', padding: '12px' },
  evidence: { width: '340px', minWidth: '260px', overflow: 'auto', background: 'var(--dsw-alias-bg-layer-1)', borderRadius: '12px', padding: '12px' },
  card: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '12px', padding: '12px 14px', background: 'var(--dsw-alias-card-fill)', boxShadow: 'var(--dsw-elevation-soft)' },
  row: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  muted: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12.5px' },
  input: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '7px 9px', fontSize: 'var(--dsh-content-font-size, 14px)', minWidth: 0 },
  textarea: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '8px 9px', fontSize: 'var(--dsh-content-font-size, 14px)', width: '100%', boxSizing: 'border-box', minHeight: '48px' },
  button: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '6px 12px', background: 'var(--dsw-alias-bg-layer-1)', cursor: 'pointer', fontSize: '12.5px' },
  buttonPrimary: { borderColor: 'var(--dsw-alias-state-business-primary)', background: 'var(--dsw-alias-state-business-primary)', color: 'var(--dsw-alias-label-on-color)', fontWeight: 600 },
  buttonDisabled: { cursor: 'not-allowed', opacity: 0.55 },
  badge: { display: 'inline-block', minWidth: '18px', padding: '0 5px', borderRadius: '9px', background: 'var(--dsw-alias-state-business-primary)', color: 'var(--dsw-alias-label-on-color)', fontSize: '11px', textAlign: 'center' },
  badgeAttention: { background: 'var(--dsw-alias-state-error-primary)' },
  taskRow: { display: 'block', width: '100%', textAlign: 'left', border: '1px solid transparent', borderRadius: '8px', padding: '7px 8px', background: 'transparent', cursor: 'pointer', fontSize: '12.5px' },
  taskRowActive: { borderColor: 'var(--dsw-alias-button-primary-fill)', background: 'var(--dsw-alias-interactive-bg-active)' },
  list: { margin: 0, paddingLeft: '18px' },
  sectionTitle: { fontSize: '13px', fontWeight: 600, margin: '2px 0 6px' },
  pre: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12.5px' },
}

const errorStyle = { ...styles.banner, ...styles.bannerError }

/** Panel-scoped polish: hover/focus/scrollbar use host theme tokens, so light and dark both hold. */
const PANEL_CSS = `
section[aria-label="任务面板（辅助）"] { box-sizing: border-box; }
section[aria-label="任务面板（辅助）"] button { color: var(--dsw-alias-label-primary); transition: background 120ms ease, border-color 120ms ease; }
section[aria-label="任务面板（辅助）"] button:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l3); }
section[aria-label="任务面板（辅助）"] button:not(:disabled):active { background: var(--dsw-alias-interactive-bg-active); }
section[aria-label="任务面板（辅助）"] button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--dsw-alias-state-business-primary); }
section[aria-label="任务面板（辅助）"] input { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }
section[aria-label="任务面板（辅助）"] input:focus { outline: none; border-color: var(--dsw-alias-border-selected); }
section[aria-label="任务面板（辅助）"] ::-webkit-scrollbar { width: 8px; height: 8px; }
section[aria-label="任务面板（辅助）"] ::-webkit-scrollbar-thumb { background: var(--dsw-alias-scrollbar-hover-l1); border-radius: 8px; }
section[aria-label="任务面板（辅助）"] ::-webkit-scrollbar-track { background: transparent; }
`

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
    { style: { ...styles.list, color: 'var(--dsw-alias-label-secondary)', fontSize: '12.5px' } },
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
                  color: step.done ? 'var(--dsw-alias-state-done-primary)' : 'var(--dsw-alias-label-tertiary)',
                  textDecoration: step.done ? 'none' : 'none',
                },
                title: step.at ?? '',
              },
              `${step.done ? '●' : '○'} ${step.label}`,
            ),
          ),
        ),
        message.statusView.detail ? h('p', { style: styles.muted }, message.statusView.detail) : null,
        message.error ? h('p', { style: { ...styles.muted, color: 'var(--dsw-alias-state-error-primary)' } }, `${message.error.code ?? '错误'}：${message.error.message ?? ''}`) : null,
      ),
    ),
  )
}

function QuestionCard({ card }) {
  const isPending = card.cardStatus === 'pending'
  return h(
    'div',
    { style: styles.card },
    h('div', { style: styles.row }, h('strong', null, card.question ?? '（问题内容缺失）'), h('span', { style: styles.muted }, card.statusView.label)),
    isPending
      ? h('p', { style: styles.muted }, '请在「中枢」对话中回答该问题；本页仅只读展示该问题，不提供回答入口。')
      : h(
          'p',
          { style: styles.muted },
          `已回答${card.answerSummary ? `：${card.answerSummary}` : ''}${card.answeredAt ? `（${card.answeredAt}）` : ''}`,
        ),
  )
}

/** 辅助面板只保留安全动作：停止与停止核实；其余日常动作在「中枢」对话中完成。 */
const SAFE_ACTION_IDS = new Set(['stop', 'verify-stop'])

function ActionArea({ actions, actionContext, onContextChange, onRun, busy }) {
  const safeActions = Array.isArray(actions)
    ? actions.filter((action) => SAFE_ACTION_IDS.has(action.id))
    : []
  if (safeActions.length === 0) return null
  return h(
    'div',
    { style: styles.card },
    h('div', { style: styles.sectionTitle }, '安全动作'),
    h(
      'p',
      { style: styles.muted },
      '仅保留停止与停止核实。新建、方案批准、开始实施与验收请使用「中枢」对话（开始实施与验收均需独立确认卡）；集成尚未接通。本页面不提供这些入口，也不接受 actionId。',
    ),
    h(
      'div',
      { style: { ...styles.row, marginTop: '6px' } },
      h(Field, {
        label: '停止原因（可选）',
        children: h('input', {
          style: styles.input,
          value: actionContext.stopReason,
          placeholder: '例如：先停一下，保留现状',
          onChange: (event) => onContextChange({ ...actionContext, stopReason: event.target.value }),
        }),
      }),
    ),
    h(
      'div',
      { style: { ...styles.row, marginTop: '6px' } },
      safeActions.map((action) =>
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
            : h('span', { style: { ...styles.muted, color: 'var(--dsw-alias-label-secondary)', maxWidth: '220px' } }, `不可用：${action.reason}`),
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
          section.status === 'error' ? h('p', { role: 'alert', style: { ...styles.muted, color: 'var(--dsw-alias-state-error-primary)' } }, `${section.error.title}：${section.error.message}`) : null,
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
  const [actionContext, setActionContext] = useState({ stopReason: '' })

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
    { style: styles.root, 'aria-label': '任务面板（辅助）' },
    h('style', null, PANEL_CSS),
    h(
      'header',
      { style: styles.header },
      h('h2', { style: styles.title }, '任务面板（辅助）'),
      activeTaskId ? h('span', { style: styles.muted }, `当前任务：${activeTaskId}${stageLabel ? ` · ${stageLabel}` : ''}`) : h('span', { style: styles.muted }, '辅助查看任务与证据；日常在「中枢」对话操作，本页仅保留停止与停止核实'),
      h('span', { style: styles.grow }),
      h(Btn, { disabled: busy, onClick: () => void refreshTasks() }, '刷新任务'),
    ),
    h(
      'div',
      { role: 'note', style: { ...styles.banner, borderColor: 'var(--dsw-alias-state-business-primary)' } },
      h('strong', null, '日常请在「中枢」对话中操作。'),
      h('span', { style: styles.muted }, ' 任务与证据辅助查看；仅保留停止与停止核实，不提供新建、批准或实施入口。新建会话时在工作区旁选择「中枢」预设，在对话中提需求、查进度或请求方案批准。'),
    ),
    h(Notice, { notice }),
    h(
      'div',
      { style: styles.columns },
      h(
        'main',
        { style: styles.main },
        main.mode === 'idle'
          ? h(
              'div',
              { style: styles.card },
              h('div', { style: styles.sectionTitle }, '还没有选中任务'),
              h('p', { style: styles.muted }, main.message),
              h(
                'ul',
                { style: { ...styles.list, marginTop: '6px' } },
                h('li', { style: styles.muted }, '日常操作请新建会话并在工作区旁选择「中枢」预设，在对话中提需求、查进度、停止任务或请求方案批准。'),
                h('li', { style: styles.muted }, '本页面用于辅助查看任务阶段、待决策项、结果摘要与按需展开的证据；仅保留停止与停止核实。'),
                h('li', { style: styles.muted }, '新建、方案批准、开始实施与验收请使用「中枢」对话（开始实施与验收均需独立确认卡）；集成尚未接通。'),
              ),
            )
          : null,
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
              main.questions.length > 0
                ? h(
                    'div',
                    { style: styles.card },
                    h('div', { style: styles.sectionTitle }, '执行会话提问'),
                    main.questions.map((card) =>
                      h(QuestionCard, { key: card.id, card }),
                    ),
                  )
                : null,
              h(
                'div',
                { style: styles.card },
                h('div', { style: styles.sectionTitle }, '消息与证据（只读）'),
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
        sidebar.status === 'error' ? h('p', { role: 'alert', style: styles.muted }, '无法读取任务列表：' + sidebar.error.message) : null,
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
      task ? h(EvidenceDrawer, { evidence, onToggle: (sectionId) => void onToggleEvidence(sectionId) }) : null,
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
