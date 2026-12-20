# conversation-first 阶段状态（更新至2026-11-18）

## 最新事实（覆盖下方历史计数与浏览器故障描述）

- 用户重启后原3080 GUI已实测新中枢仅1项central_agent工具；只读分析、完整findings独立审查、查询、停止/停止核实可运行。task-64bf1b436918现已停止，fixture仅原7行README。
- 接管卡取消→确认已实测：首次hub/adoption-not-confirmed，第二次adopted:true/replaced:true；同一原/目标身份显示在卡上。原中枢stop被hub/task-other-session拒绝；批准/实施/worktree均空。
- 完整材料送达后独立审查仍blocked，原因为派发/taskId回执责任混淆，非遗漏findings。未绕过。task-46在分析prompt加入已分配身份上下文，明确派发回执归中枢，不声称派发成功；review不因报告未复述身份而阻断，但保留真实缺失及证据纪律。
- task-46子代理先RED（15例3失败）后GREEN 15/15、定向29/29；主审审代码及测试后全量566/566、8 suites、0失败，56227.6664ms（强制真实Cordis）。此前工具单文件58/58；这些不代表新prompt真实模型行为已通过。
- **task-46加载后GUI已复验主干**：用户再次重启，进程26736启动17:21:36。新task-96ca2cd12cc4独立review-44b7fb52fb96 passed；取消卡返回ASK_CANCELLED，批准仍null；再次客户端确认返回approved/plan-1，approval-b4c0de32a3cb、正确隔离工作区，implementation/worktree均null。随后stop/verify/get_task可见stopped且保留批准，无回滚，目录仍仅原README。后三次输出截断，不声称完整副作用核实。
- **task-47新Host GUI主干已复验**：PID30088于18:11重启，新task-56d52244bf8e独立review-520f3f2d27d8 passed，分析摘要明确不是独立审查。新卡精确显示“仅登记范围，不开始实施”及“需要修改 / 暂不批准”，Windows路径反斜线完整。首次ASK_ABORTED后批准仍null；再次客户端自动化明确拒绝返回not-approved、批准/实施/worktree均null；18:23明确允许返回approved，可见approval-aa764ced3e59绑定plan-1与正确隔离工作区，implementation/worktree仍null。get_task截断，仅核实可见字段；不是真人身份验证。18:26停止收尾可见stopped/fence true/stopEpoch1/rollback not-performed、批准保留且implementation/worktree null；三次输出均截断，不作全量核实。fixture仍唯一README。测试历史：子代理47/47、77/77；主审强制Cordis全量571/571、8 suites、0失败，47298.6265ms；后补路径断言18/18。不修改core/Vault。
- **task-47原始问题**：plan-review呈现固定“要求修改/同意执行”，后者与仅登记范围语义不符，前者按宿主契约取消等待（ASK_CANCELLED），不是插件decline选项；详情Markdown吞Windows路径反斜线（真实批准绑定正确）；analysis报告自称独立审查但中枢正确以独立review记录为准。计划仅插件层纠正呈现和职责，不改核心/授权。上述原始问题现已由task-47新GUI主干复验覆盖（见上一条）。
- 停止/核实/get_task返回hub/output-truncated；保留originalOk:true/outcome:stopped与片段空批准/实施值。只证明可见事实，不保证完整历史外部副作用核实；停止不等于回滚。
- 主审拒绝了初版12k审查材料截断，现用真实parser上限数据证明50条证据完整保留。工具返回的12k封套与审查提示词不是同一机制。
- evidence.path长度及报告总量尚无上限，已明确记为风险；不宣称存在schema兜底。报告/attempt错配在当前单analysis-attempt状态机下不可达；未来多attempt需显式reportId一致性防御。
- **task-53 最新代码级验收**：独立开始确认已完成源码接线（仅 taskId、同步实时 agents 注册表身份桥、私有 capability、首写 guard、投递三态及事实保留）。主审强制真实 Cordis 全量 **676/676 通过、0 失败、0 跳过**；独立复审未发现可信真实路径阻断。首轮全量一条旧 preset 描述断言失败，已按新契约修正后重跑通过，未隐去失败。
- **2026-11-19 运行态增量验收**：用户已重启宿主（此前核实新 PID37356），并明确授权恢复专用调试浏览器。既有 3080 GUI 中新 Git 隔离任务 `task-729a53de29b4` 完成只读分析及独立方案审查（`plan-1` / `review-5766d4d7cfe5` passed）；用户另行授权登记范围并只取消开始卡。范围批准 `approval-c05122e32e81` 成功，独立开始卡展示正确 workspace/main/HEAD/dirty=false。自动化只选择取消，返回 `not-confirmed`（不虚构 canceled 状态），任务保持原状；磁盘 status 干净、HEAD `788336c2fe1ea57ea3f43298e4d393dee26f3640` 不变、worktree 仅主树。此证据覆盖取消分支，不证明真人身份或真实实施成功。后续 get_task 仍触发输出截断，可见 approved、无实施 attempt、worktree/implementation=null，但不能当完整任务审计；正在审计有界状态摘要方案。执行端基线测试遇 spawn EPERM，明确未验证业务断言，不能与准备阶段主审测试 1/1 通过混同。
- **task-54 代码级签收（2026-11-19）**：get_task 超限封套新增有界 taskState，原始视图在 boundedJson 前投影；完整未超限 JSON 不变，默认封套仍 ≤12000 字符、证据 ≤3000 字符。显式空值与未知/省略区分，数组保留 total/truncated，非法数量不伪造，外来证据白名单重建且扫描有界，不复制报告正文或授权凭证。主审强制真实 Cordis 全量 **709/709、0 fail、0 skip**；独立复审同环境三文件 **128/128、0 skip**，无阻断项。此前两轮返修及失败测试保留，不以全绿掩盖语义缺陷。测试注入小预算 ≥700；必要时可省 taskState 以守封套上限，900 保留仅为特定 fixture 结果。只接 get_task，未扩展 stop/verify_stop。**后续真实GUI复验通过此查询路径**：宿主PID19728于13:32:37启动；原会话第5轮13:39仅调用一次get_task，主审在轨迹工具详情直接展开taskState/approval/attempts核对。封套originalLength=12114（不是返回长度），schema=hub/task-state@1；approved/plan-1及原批准保留、唯一fixture工作区；implementation/worktree/stop显式null，attempts.total=2且truncated=false，仅analysis/reported与review/passed。此为真实摘要生效证据，不是完整任务历史或外部副作用审计；未执行任何批准、开始、接管、停止或新派发。
- 验收/集成对话入口仍未开放；通知不推送；没有真实开始实施、没有修改核心或 Vault。完整 Git 实施→独立审查→验收/集成链路未完成。真实证据矩阵见外部工作区 [U01–U15 验收矩阵](F:/dsh-space/.scratch/central-agent-v01/conversation-acceptance-matrix.md)。

以下保留历史阶段记录；与本节冲突时以本节为准。

- 状态：**阶段未完（in progress）**；本报告只记录当前阶段事实，**不构成整体验收完成**。
- 范围：本轮交付「专用中枢 preset + 薄工具层」纵切；Host 业务、确认/能力层、宿主修复已由并行任务推进完成（证据见下），本报告只记录当前事实。
- 关系：不修改、不替代 [acceptance-v0.1.md](acceptance-v0.1.md)（其结论与边界保持原样）；旧 README 中 2026-11-17 之前的安装/构建描述已过时，以本报告与 README 顶部同日期章节为准。

## 较早主审证据（历史，已被下方「后续实现与真实验收决策」取代）

宿主服务先就绪时的 Cordis 未声明依赖访问已修复：两种启动顺序统一进入 Host 依赖注入作用域。新增生产接线回归与旧闭包负向对照，真实门面调用已验证成功。主审在全部修复与新增测试落定后重新运行全量：**493/493 通过，0 失败、0 跳过，50.280 秒**（历史阶段证据，不是当前计数）。下文 490/490 与定向测试数字同样保留为较早阶段证据；当前证据与计数口径见 §6。真实 GUI 与新 preset 加载验收仍未完成。

### 对话入口纠偏与并发修复（后续主审）

辅助面板已改名为「任务面板（辅助）」：保留任务/证据查看和停止/停止核实，移除新建、回答、手填 actionId 与批准类入口，避免产生无法接管的新任务。开始实施、验收、集成的对话入口仍未开放，界面明确说明，不以禁用按钮假装已具备能力。客户端产物已使用本机现有 esbuild 重建并通过语法检查；这不证明运行中 GUI 已加载更新。

服务重载/卸载拒绝确认的专门回归已补齐。主审此前全量 **515/515 通过，0 skip**，但独立安全审查随后发现既有任务重新提交分析缺少入口归属 guard；已补代码及竞态回归，主审修复后统一复跑 **519/519 通过，0 失败、0 跳过，44.428 秒**（要求真实 Cordis），这曾是当时的最新全量证据（历史）。独立安全复核已关闭该 P1：原竞态复现现为零 attempt、零 gateway，新任务仍正常派发；定向 32/32 通过、0 skip。该结论仅覆盖本轮 submit/clarify 归属漏洞，不代表整个产品已验收。浏览器连接仍超时，未修改 profile、未重启服务，也未完成真实对话验收。

### 后续实现与真实验收决策

任务接管确认已完成生产接线与独立安全复核（阻断项 0）：独立的严格单选确认卡，只转移任务归属；事务内校验冻结绑定、服务身份与插件生命周期，不产生方案批准或自动派发。写后再次检查归属、生命周期和服务身份，失败仍保留真实已提交事实，以 accepted/bindingCommitted 与未知归属区分未写入。返修后四组定向测试 69/69 通过，真实 Cordis 强制；主审本轮实际读取测试输出（`.test-round3.log` 第 563–570 行；该日志不作为长期跟踪文件）：**全量 548/548 通过，0 失败、0 跳过，45546.3029 ms**；独立安全审查（task-32）按现行 schema 复核无阻断，`hub-tools` 单文件定向 46/46。工具输出截断封套已审通过：12k 上限、合法 JSON、`accepted`/`bindingCommitted` 与 `binding.bound:null` 保真、非法类型省略并明示、不保证完整 task 内容保留；封套 schema 变化须同步有界与类型测试。以上仍不证明当前 GUI 已加载。开始实施仍未开放：持久方案批准是必要条件，但工具可由模型调用，必须再有独立开始确认及首写事务内状态/批准重验；不能把命令已接纳表述成实施已成功。

已调查官方非浏览器入口：headless/SDK/ACP 的通用真实模型会话不能直接作为当前中枢 preset 的验收替代。未启动这些入口、未申请或读取凭据、未构造带桩的替代验收。真实浏览器恢复后仍需在现有 GUI 创建隔离测试会话，完成 preset 激活与真实业务路径验收；当前浏览器连接超时，测试全绿不覆盖这一层。

## 1. 一句话状态

中枢可以用**专用 preset + 对话工具**完成「提交只读分析 → 跟进/查询 → 停止 → 请求方案批准（仅登记）」的主干；`adopt_hub` 已接独立确认卡（只变更归属，不批准、不派发；未确认不写绑定，写后异常保留已提交事实、不自动回滚）、开始实施/验收/集成仍未开放、通知不推送；确认只证明“本 profile 客户端交互”，不能证明真人；生命周期与整链竞态已有真实内存/落盘测试，工具输出截断封套已审通过（12k、合法 JSON、关键布尔/null 事实保真、不保证完整内容），但**真实 GUI/现有 3080 运行态未验收**。

## 2. 本轮交付

| 文件 | 作用 | 契约要点 |
| --- | --- | --- |
| `presets/central-hub.patch.yml`（新） | 专用中枢 preset 声明（`id: central-hub`） | 子插件仅 `@deepseek-ai/dsh-persona`、`@deepseek-ai/dsh-time-context`、`dsh-central-agent/hub`；无 shell/fs/web/subagent/plugin-manager/PTC 旁路 |
| `src/hub-apply.js`（新，包导出 `./hub`） | 薄工具层：唯一工具 `central_agent` | 9 个 operation 白名单；只调用 `centralAgent.execute({ operation, input, agent, signal, callId })`；`agent/callId/signal` 只来自真实工具运行上下文；拒绝模型自报 `sessionId/actionId/by/messageId`；门面未就绪返回结构化 `hub/not-ready`；15 分钟超时；输出为**可 JSON.parse 的有界封套** |
| `package.json` | 暴露 `./hub`、`presets/*.patch.yml` 打包、`dsh.bundle.patch` 数组（宿主行 + preset 层） | preset 与 Host 行由同一 bundle 安装 |
| `tests/hub-tools.test.mjs`（新） | 工具契约定向测试 | 当时 39/39 通过（历史；此后新增 preset/工具描述/截断封套合同；当前口径见 §6：**本单文件 46/46**，三文件 52/52 为历史、不混用）；含**真实 Cordis + 真实 SystemPrompt + 真实 ToolsService** 注册/返回类型契约（非镜像、未 skip） |

工具层不实现 Host 业务、不写 store、不创建会话；业务写入与批准事实由 Host 门面与协调/确认模块负责。

## 3. 当前入口能做 / 不能做

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 提交只读分析（`submit_analysis`） | 可用（依赖门面就绪） | 门面未就绪返回 `hub/not-ready`，不冒充可用 |
| 跟进 / 回答执行会话提问（`followup`） | 可用 | `messageId` 由宿主派生，工具不接受模型传入 |
| 查询任务 / 恢复包（`list_tasks`、`get_task`、`recovery`） | 可用 | 返回任务摘要、阶段、待决策项与证据引用；不含完整日志 |
| 停止 / 停止核实（`stop`、`verify_stop`） | 可用 | 停止不自动回滚；命令接纳前做归属校验，接纳后发生接管不撤销已发生事实；不承诺全异步原子（见 §4） |
| 请求方案批准（`request_plan_approval`） | 可用（仅登记） | 要求任务已绑定当前中枢会话；用户在对话确认卡中确认后**只登记范围批准，不自动开始实施** |
| 绑定任务到中枢（`adopt_hub`） | **可用（需独立用户确认）** | 应用户要求接管时调用即展示独立严格单选确认卡；只有卡片明确确认才写绑定。确认只变更归属，不批准方案、不派发执行；未确认不写绑定，写后异常保留已提交事实、按返回结果核对归属、不自动回滚；确认端口未就绪/依赖缺失时 fail closed 返回不可用（如 `hub/not-ready`、`hub/human-confirmation-unavailable`），如实告知用户 |
| 开始实施 / 验收 / 集成 | **仍未开放** | 工具层没有 start implementation / accept / integrate 操作；不得声称已开始修改/已验收/已集成 |
| 通知推送 / 主动唤醒 | **未实现** | 关键事件只写持久通知记录；中枢需主动查询任务/恢复包 |

## 4. 信任与安全边界

1. **确认来源**：方案批准确认来自 `userQuestions` 的 plan-review 阻塞提问，由当前 profile 中接入该会话的客户端应答。它只能证明“**本 profile 的客户端交互**”，**不能证明真人、本人、唯一用户或输入设备**；同一 profile 的其它进程/窗口/自动化客户端、注册了应答者的第三方插件、或被改动的宿主代码都可能代答。该措辞必须随验收记录，不得简写为“真人批准”。
2. **批准仅登记**：批准记录由服务端确认模块基于真实 store 事实登记（回调里的 `facts` 只是有界展示上下文，`displayOnly:true`，**不是批准真相**）；批准不会触发实施、验收、合并、推送或知识写入。
3. **接管确认（独立卡）**：`adopt_hub` 由工具调用触发独立的严格单选确认卡（不是“确认后才调用工具”，避免流程死锁）；只有卡片明确确认才写绑定。事务内校验冻结绑定、服务身份与插件生命周期，写后再次检查归属/生命周期/服务身份；确认只变更归属，不产生方案批准或自动派发。未确认不写绑定；写后异常保留真实已提交事实（以 accepted/bindingCommitted 与未知归属区分未写入），不自动回滚。确认端口未就绪/依赖缺失时 fail closed 返回不可用，如实告知用户，不反复重试或绕过。
4. **模型不能自授权**：工具参数不接受 `sessionId/actionId/by/messageId`；能力 id 仅在宿主进程内短生命使用，不进入模型可见内容、不接入 HTTP/面板、不跨调用复用；拒绝/跳过/自定义文本/中止/超时都不产生批准。
5. **命令接纳与后续事实分开**：既有任务的 `submit_analysis`、`followup`、`stop` 在 service 首写事务内比较冻结归属；`verify_stop` 在宿主副作用前做原子校验（已停止的幂等只读返回除外）。接纳前归属不符则拒绝，不产生业务写入或网关调用；接纳后被接管不会撤销命令，延续事实仍需落盘，门面保留真实 outcome 并报告归属变化。无每任务长锁，不阻塞等待批准卡期间的停止。HTTP/面板 legacy 路径不属于对话入口，不在本报告保证范围；不宣称所有操作全程原子隔离。
6. **输出边界**：门面输出有界且始终是合法 JSON；工具层二次裁剪也不会输出半截 JSON（超限返回 `ok:false` + `code:'hub/output-truncated'` 封套）。截断封套已审通过：12k 上限、合法 JSON、schema 合法的布尔/null 事实（`accepted`、`bindingCommitted`、`binding.bound:null` 等）保真；非法/未知类型省略并在封套中明示；**不保证完整 task 内容保留**。封套 schema 变化必须同步有界与类型测试。

## 5. 安装与运行态（旧 README 过时项）

| 旧 README 描述（2026-11-17 之前） | 2026-11-17 实况 | 仍然缺 |
| --- | --- | --- |
| “未安装到任何 DSH profile” | bundle 已链接进 `~/.dsh/profiles/web`（依赖 + `dsh.profile.bundles`） | 本轮新 preset **尚未 reload / 加载验收** |
| “未构建、未入库产物、面板不可用” | `lib/client.js` 客户端已构建并重建过（不证明运行中 GUI 已加载） | 真实浏览器渲染与交互未验收 |
| “任务 API 404 / HTTP 适配未通过” | 宿主路由注册与 `/api` 桥接已由并行任务修复（以对应任务证据为准） | 真实 3080 实例未验收 |
| “装上即可用”判断 | 不再成立 | 本轮新 preset 未加载，真实 GUI 未验收 |
| 测试数量即产品可用 | 不成立 | 历史测试数字（如 490/490）只是测试证据，不等于真实运行态验收；当前计数口径见 §6 |

补充：浏览器控制工具本轮再次 `REQUEST_TIMEOUT`；现有 `http://127.0.0.1:3080` 实例未做 GUI 验收（未重试、未启动新 server）。profile **未 reload** 本轮新 preset。

## 6. 测试与证据分层（真实内存/落盘 vs 真实 GUI）

- **真实（已有证据）**：
  - Cordis 生命周期：apply/注册/释放；生产确认生命周期使用 `AbortController` + `dispose` 撤销，能力撤销有测试覆盖；`hub-confirmation` 快照按 `resolveService() === captured service` 做**服务卸载/重载 guard**（避免旧服务实例上的确认继续生效）。
  - 真实 Cordis 上下文与真实 `SystemPrompt`/`ToolsService` 注册校验：工具定义被宿主真实校验接受，`execute` 返回 `output.schema` 声明的字符串，`output.render` 产出 text block（`tests/hub-tools.test.mjs`；当时 39/39，历史数字；当前口径见下）。
  - 真实内存状态与真实落盘：任务存储串行 mutate、CAS 绑定、能力同栈消费等整链竞态测试。
  - 当前定向证据：`tests/hub-tools.test.mjs` **单文件 46/46**（task-32 按现行 schema 安全复核无阻断；含 preset/工具描述/截断封套合同）。**历史定向证据**：三文件合计 52/52（`hub-tools` + `client-conversation-entry` + `client-entry`）是历史阶段计数，不是当前计数，也不得当作 hub-tools 单文件。
  - 全量：主审实际读取测试输出（`.test-round3.log` 第 563–570 行；该日志不作为长期跟踪文件）：**548/548 通过，0 失败、0 跳过，45546.3029 ms**。
  - 较早阶段 490/493/515/519 全量、capability+整链 13/13、confirmation+整链 12/12、接管定向 69/69 均为**历史阶段证据**，不是当前全量计数；接管 69/69 仍作为接管增量的定向证据。
- **未覆盖（不得混同）**：
  - 真实 GUI 运行态（3080）、真实模型回合、浏览器交互与视觉；
  - 安装后 preset 激活、persona/time-context 在 preset scope 生效、`dsh-central-agent/hub` 子路径解析、`dsh.bundle.patch` 数组在真实 loader 的生效；
  - 真实 DSH 只读/写沙箱与 Windows 权限边界；
  - 真实 Vault 知识闭环。
  - 真实 GUI/真实模型下超大输出与截断封套的呈现效果（封套行为本身已审通过；真实 GUI 运行态未验收）。
- 旧验收报告（`docs/acceptance-v0.1.md`）的“fake 网关 + 真实 git、不代表真实宿主”结论仍然有效，本报告不推翻也不扩写它。

## 7. 已知缺口（按优先级）

1. **加载验收**：reload profile → 新会话选择「中枢」preset → 确认工具面只含 `central_agent`（无 shell/fs 等）→ 走一次“提需求/查询/停止/请求批准”的最小对话路径。
2. **`adopt_hub` 真实 GUI 端到端**：接线与定向证据已有（接管定向 69/69）；仍缺加载后真实 GUI 的并发接管 CAS（`hub/binding-changed`）与“不覆盖他人绑定”验证。
3. **非原子窗口（残余）**：服务不做任务级长锁；命令接纳前做归属校验，接纳后发生接管不撤销已发生事实，不承诺跨等待期完全一致（不再计划任务级串行化）。
4. **通知推送/唤醒**：重要事件回到绑定中枢会话；当前仅持久记录。
5. **后续阶段工具**：开始实施、验收、集成（当前刻意不暴露）；批准的“登记→显式开始修改”链路需单独验收。
6. **面板与对话的关系**：面板保留为辅助（任务列表/证据/待决策），对话工具为主入口；二者共用同一持久事实。

## 8. 复现与检查

```powershell
# 工具层定向测试（真实 Cordis 契约，非镜像）
node --test --test-concurrency=1 "plugins/central-agent/tests/hub-tools.test.mjs"

# 该测试需要 checkout 的真实构建；可用 DSH_CHECKOUT 指定，默认 F:/ai-project/deepseek-harness
# 若构建不存在，真实 Cordis 用例会显式 skip（本机实际未 skip）
```

全量测试由 lead 统一执行：本轮 **548/548 通过，0 失败、0 跳过，45546.3029 ms**（主审实际读取 `.test-round3.log` 第 563–570 行；该日志不作为长期跟踪文件）；`git diff --check` 无错误。

## 9. 不声称清单

- 不声称 v0.1 整体验收完成（A/B/C 阶段仍未完成）。
- 不声称真实 DSH/GUI/模型运行态验收通过；现有 3080 实例与浏览器交互未验收。
- 不声称批准来自“真人/本人/唯一用户”；只能证明当前 profile 客户端交互。
- 不声称通知已送达/已唤醒模型。
- 不声称开始实施、验收、集成可用；`adopt_hub` 仅在独立确认卡下可用，但其真实 GUI 运行态未验收（写后异常按“保留已提交事实、不自动回滚”表述，不承诺失败不写绑定）。
- 不声称所有操作原子授权或已确保执行。
- 不声称截断封套保留完整 task 内容；只保证已审的 12k 上限、合法 JSON、合法布尔/null 事实保真与非法类型省略明示。
- 不修改、不推翻 `docs/acceptance-v0.1.md` 的历史结论。

## 10. 变更记录

- 2026-11-17：新增专用 `central-hub` preset 与薄工具层（`./hub`）；宿主路由/网关/store/门面/确认与能力层由并行任务推进；补工具契约测试与真实 Cordis 契约测试；新增本状态报告与 README 顶部同日期章节。阶段未完。
- 2026-11-17（文档收口）：纠正统计口径——52/52 是 `hub-tools` + `client-conversation-entry` + `client-entry` **三文件合计**，不把历史单文件 39 直接替换成 52 仍写单文件；历史 39/490/493/515/519 保留并标注为历史证据。全量改为“最新一次退出码 0、零失败，具体计数待最终重跑补明确数字”，不把他处提到的数字当作原始证据。`adopt_hub` 更新为已接线（独立确认卡、只改归属、不批准/不派发、写后异常保留已提交事实不自动回滚）；开始实施/验收/集成仍未开放；历史段只加标注、不逐行改写。工具输出截断修复进行中、未验收。
- 2026-11-17（最终文档收尾）：全量证据更新为 **548/548 通过，0 失败、0 跳过，45546.3029 ms**（主审实际读取 `.test-round3.log` 第 563–570 行；该日志不作为长期跟踪文件）；当前定向为 `hub-tools` **单文件 46/46**（task-32 按现行 schema 无阻断），三文件 52/52 保留为历史、不与单文件混用。截断封套审通过：12k 上限、合法 JSON、`accepted`/`bindingCommitted`/`binding.bound:null` 保真、非法类型省略并明示、不保证完整 task 内容保留；封套 schema 变化须同步有界与类型测试。GUI 仍未验收，开始实施仍未开放。
