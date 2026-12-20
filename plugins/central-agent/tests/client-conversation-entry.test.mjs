/**
 * UX 纠偏源码契约测试（**不是真实 UI 测试**）。
 *
 * 本文件只读取 `src/client.js` 与 `presets/central-hub.patch.yml` 的文本并断言结构，
 * 不渲染 React、不加载 DSH Web、不启服务、不联网；真实面板长什么样仍需安装后在浏览器验收。
 *
 * 约束来源（2026-11-17 lead 批准的最小纠偏）：
 * - 面板降级为辅助：侧栏名「任务面板（辅助）」，顶部提示去「中枢」对话；
 * - 移除面板新建任务提交表单（避免创建无法 adopt 的 unbound 任务）；
 * - ActionArea 只保留停止/核实，移除 actionId 与批准/实施/验收/集成日常入口；
 * - 不删除模型底层 API 与服务路由（本文件断言注册入口仍在）。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..')

async function readText(relative) {
  return readFile(join(pluginDir, relative), 'utf8')
}

test('侧栏入口降级为辅助：名称「任务面板（辅助）」且顶部提示去「中枢」对话', async () => {
  const source = await readText('src/client.js')
  assert.match(source, /export const panelLabel = '任务面板（辅助）'/)
  assert.match(source, /新建会话/, '顶部提示必须说明新建会话')
  assert.match(source, /「中枢」/, '顶部提示必须点名「中枢」预设')
  assert.match(source, /提需求/, '顶部提示必须说明在对话中提需求')
  assert.match(source, /任务与证据辅助查看/, '顶部提示必须说明本页是辅助查看')
  assert.match(source, /仅保留停止与停止核实/, '必须说明本页保留的真实写动作')
  assert.match(source, /不提供新建、批准或实施入口/, '必须明确不提供新建/批准/实施入口')
  // 开始实施与验收经独立确认卡；集成仍未接通。
  assert.match(source, /开始实施与验收也经对话独立确认卡；集成尚未接通/, '必须明确当前已接通/未接通入口')
  assert.doesNotMatch(source, /只在「中枢」对话中完成/, '不得把未接通能力写成“只在对话中完成”')
  // 矛盾文案防线：面板含真实 stop/verify-stop 写动作，不得整体宣称“只读/仅用于辅助查看”。
  assert.doesNotMatch(source, /本页面仅用于辅助查看|本页面只用于辅助查看/)
  // 面板样式作用域必须跟随新 aria-label，否则辅助面板会失去宿主主题样式
  assert.match(source, /section\[aria-label="任务面板（辅助）"\]/)
  assert.doesNotMatch(source, /section\[aria-label="中枢面板"\]/)
})

test('辅助面板不再创建任务：无提交表单与提交构建器，只保留只读查询', async () => {
  const source = await readText('src/client.js')
  assert.doesNotMatch(source, /提交只读分析请求/, '必须移除新建任务表单标题')
  assert.doesNotMatch(source, /提交分析/, '必须移除提交按钮')
  assert.doesNotMatch(source, /buildSubmitRequest|submitOutcomeView/, '不得再引入提交构建器')
  assert.doesNotMatch(
    source,
    /\/api\/central-agent\/(approve|integrate|accept|implement)/,
    '不得保留权威动作请求路径',
  )
  // 只读查询必须保留：任务列表与任务详情
  assert.match(source, /const TASKS_PATH = '\/api\/central-agent\/tasks'/)
  assert.match(source, /const TASK_PATH = '\/api\/central-agent\/task'/)
  assert.match(source, /method: 'GET'/)
})

test('ActionArea 只保留停止/停止核实；移除 actionId 与权威动作输入', async () => {
  const source = await readText('src/client.js')
  assert.match(source, /const SAFE_ACTION_IDS = new Set\(\['stop', 'verify-stop'\]\)/)
  assert.match(source, /actions\.filter\(\(action\) => SAFE_ACTION_IDS\.has\(action\.id\)\)/)
  assert.match(source, /不接受 actionId/, '动作区需明确不接受 actionId')
  assert.doesNotMatch(source, /通过确认卡完成|请在「中枢」对话中通过确认卡/, '不得把未接通动作写成“在对话中完成”')
  assert.doesNotMatch(source, /label: 'actionId'/, '不得再向用户索要 actionId')
  assert.doesNotMatch(source, /宿主动作引用/, '不得再展示权威动作引用说明')
  assert.doesNotMatch(source, /目标分支|目标提交|范围摘要/, '不得再出现批准/集成输入')
})

test('面板不承载跟进/回答写操作；问题与消息只读展示', async () => {
  const source = await readText('src/client.js')
  assert.doesNotMatch(source, /buildFollowupRequest|buildAnswerRequest|followupOutcomeView/)
  assert.doesNotMatch(source, /发送补充|提交回答/)
  assert.match(source, /本页仅只读展示该问题/, '只读声明必须限定在问题展示本身，而非整个面板')
  assert.match(source, /消息与证据（只读）/)
})

test('preset 描述明确当前能力与仍未接通入口，不宣称已激活', async () => {
  const preset = await readText('presets/central-hub.patch.yml')
  for (const capability of ['提需求', '查进度', '停止', '批准', '接管']) {
    assert.match(preset, new RegExp(capability), `描述应说明能力：${capability}`)
  }
  // 接管已接通：需要独立用户确认，只变更归属，不批准方案、不派发执行。
  assert.match(preset, /接管任务（需独立用户确认，只变更归属，不批准方案、不派发执行）/)
  // 开始实施与验收已接通但仅经独立确认卡；集成仍未接通。
  assert.match(preset, /开始实施仅经独立确认卡/, '开始实施仅在独立确认卡后发生')
  assert.match(preset, /验收仅经独立确认卡/, '验收仅在独立确认卡后记录')
  assert.match(preset, /集成仍未接通/, '集成仍未接通')
  assert.match(preset, /不表示已激活/, '描述不得暗示已激活/已验收')
  assert.doesNotMatch(preset, /已验收完成|验收完成/)
  // 面板在 preset persona 中定位为辅助查看；保留 stop/verify-stop 写动作，不得笼统称“只读”。
  assert.match(preset, /任务面板（辅助）/)
  assert.match(preset, /仅保留停止与停止核实/)
  assert.match(preset, /不提供新建、批准或实施入口/)
  assert.doesNotMatch(preset, /只读查看/, 'panel 含真实停止动作，不得整体称只读')
})

test('preset persona 精确表述接管确认、接纳前归属校验与非原子边界', async () => {
  const preset = await readText('presets/central-hub.patch.yml')
  // 接管：调用工具触发独立确认卡（避免“确认后才调用”的流程死锁）；只改归属、不批准/不派发。
  assert.match(preset, /接管需要\*\*独立的用户确认\*\*/)
  assert.match(preset, /应用户要求接管时调用 adopt_hub/)
  assert.match(preset, /由该调用展示独立确认卡/)
  assert.match(preset, /只有卡片明确确认才写绑定/)
  assert.doesNotMatch(preset, /用户确认后才调用 adopt_hub/, '调用工具本身触发确认卡，避免流程死锁')
  assert.match(preset, /接管确认只变更任务归属，不批准方案、不派发执行/)
  // 写后异常可能已提交：保留事实、按返回核对归属、不自动回滚（不得承诺“失败不写绑定”）。
  assert.match(preset, /未确认不写绑定/)
  assert.match(preset, /写后异常保留已提交事实，按返回结果核对归属，不自动回滚/)
  assert.doesNotMatch(preset, /未确认或失败不写绑定/, '写后失败可能已提交绑定')
  assert.match(preset, /不得自行 adopt、不得覆盖他人绑定、不得重试 submit_analysis/)
  // 确认端口缺失/依赖缺失的 fail-closed 降级说明保留（服务可能未就绪，与生产已接线不矛盾）。
  assert.match(preset, /确认端口未就绪或依赖缺失返回不可用/)
  assert.match(preset, /hub\/human-confirmation-unavailable/)
  // 命令边界：接纳前校验，接纳后接管不撤销事实；不承诺全异步原子。
  assert.match(preset, /命令接纳前的归属校验在受理时执行/)
  assert.match(preset, /命令接纳后若发生接管，不撤销已经发生的事实/)
  assert.match(preset, /不要承诺全异步原子/)
  assert.doesNotMatch(preset, /不与并发接管原子隔离/, '旧的笼统非原子表述应被替换')
  assert.match(preset, /不要宣称“已原子授权\/已确保执行\/跨等待期完全一致”/)
  assert.match(preset, /不要承诺全异步原子/)
  assert.doesNotMatch(preset, /已激活验收|真实验收通过/)
})

test('注册入口与底层 API 未被删除：apply/inject/slots 与 GET 查询仍在', async () => {
  const source = await readText('src/client.js')
  assert.match(source, /export const inject = \['slots', 'layout'\]/)
  assert.match(source, /export function apply\(ctx\)/)
  assert.match(source, /ctx\.slots\.inject\('main'/)
  assert.match(source, /ctx\.slots\.inject\('sidebar\.panellist'/)
  assert.match(source, /label: \(\) => panelLabel/)
  assert.match(source, /from '\.\/client-view\.js'/, '视图模型仍被引用（未删除）')
  assert.match(source, /from '\.\/client-data\.js'/, '传输层仍被引用（未删除）')
})
