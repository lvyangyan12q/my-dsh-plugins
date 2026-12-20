# 中枢（central-agent）v0.1（Host 侧协调层 + Web 客户端面板）

> **票据与规格索引**：本插件的规格（spec）、票 09–26 与 contracts 位于**外部工作区**
> `F:\dsh-space\.scratch\central-agent-v01`；本仓库内的验收报告见
> [docs/acceptance-v0.1.md](docs/acceptance-v0.1.md)。索引与“为何放在仓库外”的说明见
> [docs/agents/issue-tracker.md](../../docs/agents/issue-tracker.md)。
> `.scratch/` 是本地忽略目录：规划与票据不随本仓库分发，也不与真实 Obsidian 知识库混放。

## 2026-12-20 DSH 0.3.0-rc.4 兼容（优先于下文历史记录）

- **`engines.dsh` 扩到 `>=0.2.2-rc.1 <0.4.0-0`**：此前声明 `<0.3.0-0`，rc.4 宿主会按插件兼容门禁拒绝加载；代码对 0.2.2 与 0.3.x 同时兼容。
- **global 工具清单读取兼容两代 API**：0.3.x 移除了 `tools.definitions(scope?)`，改用 `tools.getAll(scope?)`；`src/hub-apply.js` 优先用 `getAll`，旧宿主回退 `definitions`。隔离仍以 `tools.restrict({ deny })` + `tools/change` 完成，缺任一 API 仍 fail closed。
- **`lib/client.js` 预构建入库**：按仓库 rc.4 Git 加载约定（[docs/plugin-development.md](../../docs/plugin-development.md)），根 `.gitignore` 放行 `plugins/central-agent/lib/`，插件 `.gitignore` 不再忽略 `lib/`，`lib/client.js` 由 `node build.mjs` 重新构建后提交。
- 本轮全量测试：**842/842 通过、0 失败、0 跳过**（设置 `DSH_CORDIS_ENTRY=file:///F:/ai-project/deepseek-harness/vendor/cordis/lib/index.js` 使 10 个真实 Cordis 契约用例实际执行）。
- 这只是兼容性改动，**不代表整体验收完成**；真实 GUI 与 preset 运行态仍未加载验收。

## 2026-11-19 最新状态（优先于下文历史记录）

- **整体尚未完成验收**。交互以中枢对话为主，面板是辅助；范围批准不等于开始实施。
- **独立开始确认已接线**：真实隔离 Git 任务完成只读分析、独立方案审查与范围批准后，开始确认卡已实测取消，返回 `not-confirmed`。未授权或执行真实实施；fixture 的 HEAD、干净状态与单主 worktree 保持不变。确认交互不证明真人身份。
- **task-54 查询证据修复已通过代码级验收**：get_task 超限时增加有界 taskState，默认封套 ≤12000 字符、证据 ≤3000 字符；显式空值与不可用/省略区分，数量不自洽时不伪造。未超限完整结果不变；不保证完整任务历史，未扩展停止查询。
- 主审强制真实 Cordis 全量 **709/709、0 失败、0 跳过**；独立复审定向 **128/128、0 跳过**，无阻断项。**宿主重启后真实 GUI 查询路径已复验**：原会话仅查询一次，主审直接展开工具结果核对 taskState；原批准保留，implementation/worktree 显式 null，2 项 attempts 完整列出且无实施尝试。此证明该摘要在真实路径生效，不代表完整任务/外部副作用审计或整体项目验收。
- 验收/集成对话入口未开放，通知不推送；完整实施→独立审查→验收/集成与知识闭环仍未验证。未修改 DSH 核心或 Vault。
- 当前证据与历史边界以 [阶段状态](docs/conversation-first-status.md) 为准；下方旧进程号、浏览器故障和“开始实施未接线”等仅为历史记录。

## 2026-11-18 验收补充（历史，受上节覆盖）

- **仍未整体验收完成**。用户重启后，现有3080 GUI已验证新中枢仅有 `central_agent` 1项工具；隔离只读分析、独立审查、查询、停止/停止核实链路实际运行。
- 接管独立卡已实测取消→明确确认：取消不接管，确认仅变更归属；原中枢随后调用stop被 `hub/task-other-session` 拒绝。测试任务已停止，批准/实施/worktree仍为空，隔离目录未出现实现文件。停止输出被12k封套截断，不代表完整外部副作用核实。
- 完整findings送达后，新审查暴露协调职责混淆：分析报告未拿到taskId/派发回执被判blocked。未绕过审查或批准；task-46补任务身份上下文及职责分离，不把身份冒充回执，不禁止如实报告缺失。
- task-46主审已复核；定向29/29，主审强制真实Cordis全量 **566/566，8 suites，0失败，56.2秒**。工具单文件58/58为此前有效证据。
- **task-46重启后GUI主干复验通过**：17:21重启后新task-96ca2cd12cc4独立审查passed；取消卡不批准；再次明确客户端确认登记plan-1，实施/worktree仍null。已停止该任务，目录仍仅原说明文件；停止后输出截断，只确认可见事实。此确认是客户端自动化验收，不证明真人身份。
- **task-47修复与回归完成，GUI尚待加载验证**：已改普通确认问题，批准选项明确“仅登记范围，不开始实施”，拒绝选项为“需要修改 / 暂不批准”；动态围栏按字面展示路径/事实；分析角色明确不是独立审查。子代理RED→GREEN，主审强制真实Cordis全量 **571/571、8 suites、0失败、47.3秒**。不修改核心/授权。当前进程26736仍为17:21启动的旧Host，不能用页面刷新代替加载；新版本明确拒绝/允许分支须在重启后新建隔离任务验证。
- 批准仍只登记，开始实施/验收/集成仍未开放。
- 已知限制：通知仅持久记录、不推送；工具输出12k截断不保证完整任务内容；报告 evidence.path 与总量尚无上限（提示词不二次截断证据）。
- 详细历史和边界见 [阶段状态](docs/conversation-first-status.md)。

## 2026-11-17 conversation-first 阶段状态（历史，受上述补充覆盖）

> 本章只记录当前阶段状态；下方既有章节是 2026-11-17 之前的实现说明，保留原文不改写。
> 两者冲突时以本章与 [docs/conversation-first-status.md](docs/conversation-first-status.md) 为准。
> **本章不构成整体验收完成，也不替代 [docs/acceptance-v0.1.md](docs/acceptance-v0.1.md) 的结论边界。**

- **本轮交付**：新增专用中枢 preset（`presets/central-hub.patch.yml`，preset id `central-hub`）与薄工具层（`src/hub-apply.js`，包导出 `dsh-central-agent/hub`）。工具只把模型操作映射到 Host 门面 `centralAgent.execute({ operation, input, agent, signal, callId })`，不实现 Host 业务；`agent`/`callId`/`signal` 只取真实工具运行上下文，拒绝模型自报 `sessionId`/`actionId`/`by`/`messageId`；门面未就绪返回结构化 `hub/not-ready`，不调用业务。
- **中枢会话当前可做**：提交只读分析（`submit_analysis`）、向原任务跟进/回答执行会话提问（`followup`）、查询任务与恢复包（`list_tasks`/`get_task`/`recovery`）、停止与停止核实（`stop`/`verify_stop`）、请求方案批准（`request_plan_approval`，**只登记范围批准，不自动开始实施**）、接管任务（`adopt_hub`，**需独立确认卡：只变更归属，不批准、不派发**）。
- **接管已接线（需独立确认）**：`adopt_hub` 由工具调用触发独立严格单选确认卡；只有卡片明确确认才写绑定。确认只变更归属，不批准方案、不派发执行；未确认不写绑定，写后异常保留已提交事实、按返回结果核对归属、不自动回滚；确认端口未就绪/依赖缺失时 fail closed 返回不可用（如 `hub/not-ready`、`hub/human-confirmation-unavailable`），如实告知用户，不反复重试。
- **仍未开放**：开始实施、验收、集成（工具没有 start implementation / accept / integrate 操作）；不得声称已开始修改、已验收或已集成。
- **通知不推送**：关键事件只写持久通知记录，中枢需要主动查询任务/恢复包；尚未实现主动唤醒或通知投递。
- **确认信任边界**：批准确认只能证明“当前 profile 中接入该会话的客户端交互”，**不能证明真人、本人或唯一用户**；同一 profile 的其它进程/窗口/自动化客户端、注册应答者的第三方插件或被改动的宿主代码都可能代答。该边界必须随验收记录，不得宣称“绝对真人批准”。接管确认（`adopt_hub`）同样只证明“当前 profile 中接入该会话的客户端交互”，不能证明真人；它只转移任务归属，不产生批准或派发。
- **验证边界**：生命周期（apply/注册/释放；`AbortController` + `dispose` 撤销）与整链竞态（真实 Cordis、真实内存状态、真实落盘）已有测试覆盖。全量：**548/548 通过，0 失败、0 跳过，45546.3029 ms**（主审实际读取 `.test-round3.log` 第 563–570 行；该日志不作为长期跟踪文件）；当前定向为 `tests/hub-tools.test.mjs` **单文件 46/46**（task-32 按现行 schema 复核无阻断）。历史三文件合计 52/52、490/493/515/519、13/13、12/12 仅为历史证据，不与当前单文件计数混用。工具输出截断封套已审通过：12k 上限、合法 JSON、`accepted`/`bindingCommitted`/`binding.bound:null` 保真、非法类型省略并明示、不保证完整 task 内容保留；封套 schema 变化须同步有界与类型测试。**真实 GUI 运行态未验收**：浏览器控制仍 `REQUEST_TIMEOUT`，现有 `127.0.0.1:3080` 实例未验收，且本轮新 preset 尚未 reload/加载验收。
- **历史表述过时提示**：下文“未构建、未入库产物、未安装到 profile、面板现在不可用”等是 2026-11-17 之前的描述；当前 bundle 已链接到 web profile、`lib/client.js` 客户端已构建并重建过（这不证明运行中 GUI 已加载），但**新 preset 与真实运行态仍未经过加载验收**。

> **历史段落说明**：以下为 2026-11-17 之前的实现与限制记录（保留原文，不逐行改写）。其中“面板 actionId / userActionResolver 未接 / 未构建未安装”等表述已被顶部章节取代，不再作为当前事实；真实 GUI/运行态验收仍以顶部章节为准。

`dsh-central-agent` 是中枢（central-agent）v0.1 的 Host 侧协调层与 DSH Web 客户端面板。已实现十五个 Host 垂直切片与票 26 客户端面板：

- **票 09（只读分析）**：用户提交「工作区 + 分析需求」→ 中枢创建独立执行会话（显式 read-only）→ 执行只读分析 → 回报结构化摘要与证据引用 → 派发**执行会话之外的独立只读审查会话** → 记录审查结论 `passed` / `blocked` → 用户接受后任务完成。
- **票 10（向原任务可靠补充要求）**：执行过程中用户可以对**原任务**补充约束、纠正方向或回答执行会话提出的问题。补充投递到原任务绑定的执行会话（不新建任务、不换工作区），消息状态按证据分级显示 `saved → admitted → seen → processed`；同一 `messageId` 重复提交不产生第二条业务命令；旧尝试/重复报告只进历史，不覆盖当前状态。
- **票 12（批准方案 → 按需进入 worktree）**：用户对具体方案版本批准后任务进入 `approved`（**此阶段不创建 worktree**）；只有显式「开始修改」动作才确认仓库身份/分支/基线提交/未提交修改处理方式，创建或复用任务 worktree 与分支，并切换到受限实施会话（`workspace-write`）；脏基线不自动 stash/提交/复制，非 Git 工作区拒绝进入实施。
- **票 14（实施结果独立审查 + 一轮自动返工）**：实施尝试结束后，中枢记录**执行自报**、由协调层读取**实际差异**与未验证项，派发执行会话之外的**只读审查会话**；审查 `passed` 才进入 `reviewed`，`blocked` 且在原批准范围内自动把问题交回**原实施会话**返工一轮并复审；第二轮仍阻断或审查要求扩大范围 → `needs_attention`，等待用户决定。审查尝试上的写/提交动作被拒绝，审查报告声称有写入即判边界违例。
- **票 15（验收后单独批准串行集成）**：代码任务审查通过后，用户**验收**只记录验收事实并进入 `accepted`；必须**单独**批准集成（绑定目标分支/提交范围与可信用户动作）才会合并；同一集成目标（仓库 + 目标分支）上的合并/验证**串行排队**，合并后必须用注入的验证端口**重新验证**，通过才 `completed`；冲突/验证失败进入 `integration_failed` 并保留证据、通知用户，不宣称完成、不自动回滚其他已合入任务。集成批准**不含推送、部署、删除远程分支**。
- **票 16（满足条件后安全清理任务环境）**：集成验证成功且任务 `completed` 后，只有 **worktree 无未提交改动、任务分支无未合并提交、必要证据/产物已保存到 worktree 之外**（注入的 `artifacts` 端口确认或显式 `preservedRefs` 声明）全部满足，才删除任务专属 worktree 与**已合入**的本地 `central-agent/` 任务分支；任一条件不满足只保留环境并报告缺失条件与检查依据，不删除、不宣称成功。绝不删除原工作区/仓库根、目标分支、其他任务环境与远程分支；清理幂等（重复调用 `already-cleaned`）。跨工作区总任务逐子任务检查/清理，部分不满足时保留该子任务环境、其余可清理，总任务标记 `partially-cleaned`。清理事实写入 `task.cleanup`、任务视图与恢复包可查，完成/保留/失败产生关键事件通知。
- **票 11（换会话恢复）**：新中枢会话可请求**恢复包**（活跃任务索引、每任务阶段与工作区、待决策项、批准引用、未交付结果摘要、最近失败/停止状态、待处理通知、记录缺口），只来自持久任务记录，不复制聊天/日志/报告正文；关键事件（待决策 / 失败 / 停止 / 交付）生成可恢复、可去重的通知记录，普通进度只落任务记录。
- **票 13（停止任务并核实）**：用户要求停止时先**持久推进 `stopEpoch` 并把任务标记 `stopping`**（此后该任务禁止任何新派发），再尽力取消当前活动尝试、移除/取代残留输入、处置后台任务与子会话；只有拿到宿主停止证据才进入 `stopped`，否则保持 `stopping`（仍在收敛）或 `stop_failed`（无法确认）。停止不自动回滚，只报告已产生的 worktree/实施会话/基线等影响；`stopped` / `stop_failed` 产生 `stop` 类关键事件通知；用户可显式恢复（停止代次不变、批准与证据不变）。
- **票 17（输入投递中断后恢复）**：待投递正文先写入数据目录下的投递 outbox，消息记录以 `saved` 落盘后才调用宿主；重启时对未完成消息做一次对账：确认未投递才用同一 `messageId`/`requestId` 重投，已接纳/已消费的只按宿主证据推进、绝不重放业务命令，无法核实的进入 `needs_attention` 并说明缺口。每次恢复产出可查询的报告。
- **票 18（实施/集成中断后核查副作用并隔离旧报告）**：服务启动（或显式调用）时对每个未完成的执行尝试（`dispatching` / `running` / `processing` / `stopping`）与在途集成只读核查真实状态：会话是否存活、回合是否结束、worktree/提交是否变化、后台任务是否收敛、目标分支是否已合入。**先核查再续接，不盲目重放**：不重复合并、不重复提交、不重放提示、不重建会话、不自动重试失败集成；确认已发生的只补记事实（合并已落盘则补记并续跑合并后验证），确认未发生的标记失败交用户重新决定，无法确认的进入 `needs_attention` 并写明依据（产生 `decision` 通知）。旧执行尝试（旧停止代次/已被更新尝试取代/任务已终结）的迟到报告只进历史，不覆盖当前状态、不重复触发审查或复盘。每次对账产出可查询报告并写入任务视图与恢复包（`capabilities.crashReconciliation=true`）。
- **票 19（跨工作区分析 → 统一方案）**：一次提交多个工作区 → 总任务 + 每工作区子任务，各自建立独立只读分析会话并行派发；子任务只把摘要、接口约定、依赖、修改范围、验收条件与证据引用交给协调层，不复制会话转录；全部子任务有终态后汇总统一方案（覆盖工作区集合、每工作区修改范围、依赖顺序、验收条件、证据引用）并登记方案版本；单个子任务失败/阻断不阻塞其他子任务，但总任务不因此判完成；批准按总任务绑定统一方案覆盖的工作区集合与子任务，范围外工作区需另行批准。
- **票 20（按统一批准执行跨工作区修改与联调）**：统一批准后显式「开始修改」为**每个已批准子任务工作区**分别确认基线并创建/复用该子任务的 worktree 与分支，切换到受限实施会话（`workspace-write`）；各子任务在独立 worktree 并行实施，实施结果由**每个子任务自己的独立只读审查会话**给出结论（原批准范围内最多一轮自动返工后复审）；全部子任务审查通过后，协调层用注入的 `verification` 端口汇总**联调证据**，才进入用户验收；缺联调证据不得验收。新增工作区、追加未批准子任务或扩大范围一律 403，需重新批准。任何子任务实施/审查/合并失败时如实展示已成功与失败范围，总任务进入 `needs_attention`，不判完成、不擅自回滚其他子任务。验收只记录事实并绑定各子任务尝试与审查轮次；集成是**单独**批准动作，按「仓库 + 目标分支」串行合并、每合并一个子任务后重新验证，部分失败保留证据、不宣称完成。
- **票 21（按索引最小知识背景）**：分析任务派发前按 `政策 → 主索引 → 主题索引 → 文章` 顺序读取，构建只含来源引用与摘要的**最小背景包**，随任务记录与提示词下发；项目范围隔离、上限截断、政策/索引缺失时显式降级标注「无知识依据」，任务照常派发；读取全程只读，不写回 Vault。
- **票 22（独立复盘 + 用户确认）**：任务审查通过（实施审查）或纯分析任务验收后，只在任务记录里**登记**复盘待派发（同步、不建会话、不阻塞结果回传）；后台运行器单并发派发独立于执行者/审查者的只读复盘会话，依据不可变报告事件与审查结论生成草稿，区分「可确认结果 / 原因假设 / 可复用候选」；知识政策不可读时暂停知识提炼并标注「无知识依据，不可作为知识候选」；用户确认/纠正只追加任务记录中的确认状态（谁、何时、内容哈希），**不写 Vault/Wiki/索引/报告目录，不触发知识维护**。
- **票 23（明确请求后的受控知识维护）**：只有显式维护请求入口（请求者、任务、主题范围、依据引用、受影响对象清单）会写知识文件；**政策前置**（不可读即 409 `knowledge-policy-unavailable`，零写入）、**范围受限**（只写列明对象，路径必须落在注入的维护根内，无删除/建目录动作）、**并发编辑检测**（`baseHash` 不一致即 409 `concurrent-edit`，不覆盖）、**写入后索引与双链校验**（不通过回滚原内容并报告，不静默成功）；成功回传修改文件清单、前后摘要/哈希与来源引用，产生 `delivery`/`decision`/`failure` 关键事件通知。
- **票 24（后续任务正确复用获准更新的知识）**：分析任务派发**成功**后，把背景包里实际读到的知识条目记成可追溯的使用事实（条目标识 + 来源索引路径 + 文章路径 + 读取时间 + 适用条件），未使用知识时明确 `no-knowledge`；复用查询把「某次已应用维护」与「之后的派发使用事实」交叉比对，输出「被维护文件 → 引用它的任务/尝试/时间」映射，没有后续引用、维护未应用或知识源不可用时**不宣称复用成功**（`knowledge-source-degraded`）；效果（是否减少同类遗漏 / 是否被纠正）必须由用户或审查结果显式标注且带证据，无证据即 `unknown`，**不以新增/引用文章数代替收益**；可选提醒：维护后 N 个任务均未引用时产生 `decision` 通知，不自动重试、不改知识。
- **票 26（客户端面板）**：在 DSH Web 注册「中枢」面板（对话主区 + 任务侧栏 + 证据抽屉）。只调用既有 `/api/central-agent/*` 路由，不新增 Host 接口：主区提交工作区分析请求、显示阶段与报告摘要、歧义时给候选工作区、补充消息按 `saved/admitted/seen/processed` 四态展示、待回答提问成卡片并绑定原任务；侧栏按工作区分组并给出阶段与待决策数量；证据抽屉默认折叠，展开才请求任务详情/报告摘要/审查结论/恢复包；审批动作区只映射已实现且服务端会校验的动作，缺可信输入时禁用并说明原因。视图模型是纯函数（`src/client-view.js`），由 `node --test` 覆盖，不依赖 React 渲染测试。

Host 侧是纯 ESM JavaScript，**无构建步骤**。客户端面板源码同为 ESM，但**必须先构建**才能安装：`lib/client.js` 由 `node build.mjs` 用 esbuild 生成，本仓库**未构建、未入库产物、未安装到 profile**，且当前环境**没有安装 esbuild**；因此面板现在**不可用**，不能声称“装上即可用”。Host 侧测试只依赖 Node 内置 `node --test`，不需要 `pnpm install`。

## 验收（v0.1 隔离项目整体验收）

- 验收脚本：`tests/acceptance-e2e.test.mjs` —— 用**真实临时 Git 仓库**（`git init` + 初始提交）跑完整流程（分析 → 补充 → 方案批准 → worktree 实施 → 独立审查 → 验收 → 单独集成批准 → 串行合并与验证 → 安全清理），另含停止竞态、重启对账、跨工作区部分失败与失败验证端口路径；会话回合由 fake 网关模拟，worktree/merge/branch/清理执行真实 git 命令。
- 验收报告：[docs/acceptance-v0.1.md](docs/acceptance-v0.1.md) —— 逐条对照票 25 验收条件与 spec T01–T29，标注通过 / 部分通过 / 未验证，并列出发现的缺陷、修复与不能声称的边界。
- 运行：`node --test "plugins/central-agent/tests/acceptance-e2e.test.mjs"`（环境无 `git` 时整体 skip）。

> 该验收**不是**真实 DSH 运行态验收：未安装到 profile、未跑真实模型、未验证真实只读沙箱/Windows 权限；真实 Vault 未接入，知识闭环未验证。详情与结论边界见验收报告。

## 当前边界（重要）

- 实现「分析闭环 + 补充要求通道 + 方案批准/进入实施 + 实施结果独立审查/一轮返工 + 验收/单独集成批准/串行合并与合并后验证 + 换会话恢复 + 停止与停止核实 + 输入投递恢复 + 按索引最小知识背景 + 独立复盘草稿与用户确认 + 跨工作区分析/统一方案 + 按统一批准执行跨工作区实施/独立审查/联调/验收/串行集成 + 明确请求后的受控知识维护 + 知识使用记录与后续任务复用验证 + 满足条件后的任务环境安全清理 + 实施/集成中断对账与旧报告隔离」。
- 复盘是**后台旁路**：登记同步完成，实际会话由宿主适配层在回合结束后/启动时触发 `runRetrospectives()`（也可用 `POST /retrospective-run` 手动触发）。复盘失败、超时或迟到只记录在复盘自身（`retrospective.status='failed'` + `failure` 通知），**不改变任务业务状态、不重试同一事件**。没有定时器 worker；票 26 的客户端面板只展示复盘状态与确认动作，不负责派发复盘；进程在「复盘会话运行中」崩溃会留下 `running` 记录，需要人工处理（执行对账不接管复盘旁路，见票 18 范围）。
- 投递恢复（票 17）只覆盖**补充要求通道的消息**（票 10 的四级状态机记录）。票 09/12 的分析/审查出站请求仍在 `prompt` 返回后才写 `accepted` 消息记录，**没有做投递前持久化**；恢复报告会把这类遗留记录列入 `gaps`，但不改写其尝试状态（属后续票据）。
- 恢复**不承诺外部副作用恰好执行一次**：只有「宿主日志确认没有该请求」或「从未发起投递」才重投；无法核实时一律停在 `needs_attention`。真实宿主上 `rpcId` / `turn` 语义与 `sessionPersistence.open` 读取能力**尚未做运行态验收**。
- 换会话恢复只给**索引与摘要**；崩溃后的执行/集成对账（票 18）独立实现，`capabilities.crashReconciliation=true`，恢复包新增 `reconciliation` 段（最近一次对账的需人工项/隔离项/端口可用性）。执行对账只做只读核查与按证据续接，不重放合并、提交、提示或重建会话；记录缺失/不一致仍写进恢复包 `gaps`，不由模型猜测补齐；`state.json` 版本不符时恢复请求显式失败（500 `store/bad-version`），不返回空包。
- 通知只生成**持久化记录**，尚未实现通知投递/确认（ack）与真实唤醒宿主模型；待处理通知会保留到后续票据处理，不能把“有通知记录”当成“用户已收到”。
- 代码任务审查通过后**不能直接完成**：`acceptResult` 只记录验收并进入 `accepted`；必须**单独**调用 `approveIntegration` 绑定目标分支/提交范围，经同一目标串行合并 + 合并后验证通过后才 `completed`。未验收申请集成返回 409 `task-not-accepted`。
- 集成合并/验证端口必须由宿主注入：缺验证端口时集成批准 fail closed（500 `integration-ports-missing`），**不会先合并再无法验证**。真实 DSH 侧还没有验证命令通道，因此真实宿主上集成默认不可用（需宿主提供验证端口），这是刻意的诚实降级。
- 集成队列是**进程内**设施：同一目标并发合并串行化；进程重启后 `integrating` 任务由票 18 的启动对账只读核查（排队未开始 → 标记失败待重新批准；合并中 → 核查目标分支后补记事实并续跑合并后验证；确认未合并 → 不自动重试；已部分成功 → 标记部分失败）。不自动重试失败集成、不自动回滚已合入任务。
- 集成批准**不含推送、部署、删除远程分支**；请求中出现 `push` / `deploy` / `deleteRemoteBranch` / `force` / `remote` 一律 400 `integration-action-out-of-scope`。真实 git 端口只做本地合并与冲突检测。
- **环境清理（16）需要先证明条件满足**：只有集成验证通过、任务 `completed`、worktree 干净、任务分支已合入目标分支、必要证据/产物已保存到 worktree 之外才删除；任一条不满足只保留环境并给出缺失条件（含检查依据）。自动清理只在注入 `artifacts` 端口（能程序化确认产物已保存）时尝试；未注入时必须显式调用 `cleanEnvironment()` 并给出 `preservedRefs` 声明，否则一律保留。真实 git 清理端口只删除任务记录中的 worktree 与 `central-agent/` 已合并本地分支：不 push、不删除远程分支、不碰原工作区/仓库根与其他任务环境；删除失败如实报告部分完成，不宣称成功。进程重启后不会自动重跑清理（崩溃对账属票 18），`preserved` / `partially-cleaned` 可显式重试。
- 知识维护（23）默认**不启用**：只配置只读知识源不会获得写权限，必须显式配置维护根或注入写入端口，否则维护请求 fail closed（503 `knowledge-maintenance-unavailable`）。维护内容由调用方按真实政策/整理 Skill 准备好后传入；本实现不解释政策文本、不自动生成待写入内容、不初始化 Vault。
- 原批准范围内自动返工**只有一轮**（`maxReworks=1`）；第二轮仍 blocked 或审查声明需要扩大范围/新增工作区时只转 `needs_attention`，不自动继续派发。
- 批准后**不会**自动创建 worktree；worktree 只在 `startImplementation` 通过全部校验后创建或复用。失败时不会把未确认的 worktree 写成「已创建」。
- 跨工作区实施（20）只对**统一方案覆盖且批准列明**的工作区/子任务执行：`workspaces` / `subtaskIds` 只能收窄，新增工作区或追加子任务 403，未批准 409 `approval-required`，方案不完整 409 `plan-incomplete`。每个子任务一个独立 worktree + 分支，全部创建/复用后才并发投递实施请求；单个子任务失败只影响自己，总任务 `needs_attention` 并列出已成功/失败/进行中范围，不判完成、不自动回滚。
- 跨工作区**联调验证端口**必须由宿主注入（与集成验证共用 `integrationVerification`）：全部子任务独立审查通过后自动调用一次，缺端口或验证不通过时总任务停在 `needs_attention`（`joint-verification-unavailable` / `joint-verification-failed`），**验收被拒绝**（409 `task-not-reviewable`）。子任务级自动返工同样只有一轮（`maxReworks=1`）。
- 跨工作区集成批准是**单独**动作（验收之后），绑定验收、方案版本与逐子任务来源分支；合并按「仓库 + 目标分支」串行（与单任务集成共用同一进程内队列），每合并一个子任务后用验证端口重新验证。所有子任务合入同一个 `targetBranch`（在各子任务自己仓库的该分支上）；不支持每仓库不同目标分支。部分成功时 `integration_failed` 保留逐子任务合并/验证证据，不宣称完成、不自动回滚已成功部分。失败子任务的**重试/补派执行**仍未实现（票 18 只做只读对账与部分成功标记，不重试子任务），总任务停在 `needs_attention` 等待用户决定。
- **批准/验收/知识维护来源必须由宿主记录的真实用户动作校验**。本包通过注入端口 `userActionResolver` 校验四类动作：方案批准（`kind:'plan-approval'`）、集成批准（`kind:'integration-approval'`）、用户验收（`kind:'acceptance'`）、知识维护请求（`kind:'knowledge-maintenance'`）。真实 DSH 的用户动作注册表**尚未接入**，默认未注入时这四条路径一律 fail closed（批准 `403 approval-source-untrusted`；验收 `403 acceptance-source-untrusted`；知识维护 `403 knowledge-maintenance-source-untrusted`，且零写入）。模型输出、聊天文本、调用参数中的「用户已批准/已接受」都不产生授权；验收人/知识维护 `requester` 由可信动作的 actor 派生，不再采信调用方自报。
- 补充要求只投递给**原任务当前运行中的分析尝试**；任务/尝试不存在、已结束或进入不可接收状态时返回明确错误，不静默丢弃。`processed` 需要执行会话的结构化回执，宿主只返回接纳时状态停在 `admitted`。
- 真实 DSH 宿主上的只读强制边界**尚未做运行态验收**。票 01 已记录：当前 DSH 没有开箱的只读预设；`read-only` 是 sandbox 模式，需要显式写入并验证。本适配器会写入 `sandbox/mode` 并核对；核对不了就返回 `readOnlyEnforced:false`，服务层随即 fail closed（不投递请求），不会假装边界已生效。
- worktree 实施会话使用 `workspace-write` sandbox 模式，并核对宿主回读；无法确认时同样 fail closed（不投递实施请求）。但「cwd 指向 worktree」**不是授权根**：宿主 sandbox 的写入边界与进程可见性仍需运行态验证（票 01 缺口）。
- 客户端面板由**票 26** 提供（`dsh.client` + `src/client.js`）：对话主区、任务侧栏、证据抽屉与审批动作区；它只调用本包已有路由，未安装到任何 profile，也未在真实 DSH Web 渲染验收（见「客户端面板（票 26）」的未验证项）。
- 未安装到任何 DSH profile、未 push、未修改 DSH 核心。

## 命名取舍

- **对外名称统一为 `central-agent`**：包名 `dsh-central-agent`、路由前缀 `/api/central-agent/*`、客户端 panel id 前缀与 `.scratch` 票据目录都用它。
- **中文文档统一称“中枢”**（不再混用“中枢 Agent”“Hub”）。旧标题里的“中枢 Agent”已改为“中枢（central-agent）”。
- **内部历史标识保留、不重命名**：`HubError`、`src/hub-service.js`、`hub-analysis-*` 会话 id、恢复包 `kind: 'hub-recovery'` 都是既有约定/持久化字段；大范围重命名会破坏旧 `state.json` 读取与测试，收益低、风险高，因此保留并在文档中说明。新代码新增概念时优先用 `central-agent` / “中枢”。
- **共享实现**：`nonEmptyString` 已抽到 `src/util/strings.js`（`src/client-view.js` 因“纯视图模型不得 import”的测试约定保留本地副本）；测试夹具（真实 git 仓库、临时 Vault、fake 路由）已抽到 `tests/fixtures.mjs` / `tests/fake-routes.mjs`。

## 接入方式

`package.json` 声明 Host bundle patch：

```yaml
# cordis.patch.yml
- insert:
    - id: central-agent
      name: dsh-central-agent
```

`apply(ctx, config)` 通过 `ctx.inject(['connection'], ...)` 挂载路由与宿主网关：

1. **路由先注册**：`ctx.connection.fetch` 上注册 `/api/central-agent/*`。服务未就绪时返回 503（带原因），不会变成 404。
2. 服务组装优先级：
   - `config.service`：宿主/测试显式注入整服务；
   - `config.deps.gateway` + `config.deps.store`（或 `config.dataDir`）：显式注入依赖；
   - 真实 DSH 服务：`sessionController` + `workspaceRegistry` + `sessionPersistence` 组成 `HostSessionGateway`。
3. 实施/集成相关依赖：`git`（缺省 `createGitWorktreePort()`，真实 `git worktree add` / 只读 `summarizeChanges` / 票 15 本地 `merge` / 票 18 只读 `inspectMerge` / 票 16 `inspectWorktree`、`removeWorktree`、`deleteMergedBranch`）、`worktreeRoot`（缺省 `<dataDir>/worktrees`）、`userActionResolver`（**无默认值；未注入则方案批准、集成批准、用户验收、知识维护均 403 fail closed**）、`implementationSandboxMode`（缺省 `workspace-write`）、`integrationVerification`（**无默认值；未注入则集成批准 500 fail closed**）、`integrationQueue`（缺省进程内按目标串行队列）、`artifacts`（**无默认值**；清理前置的产物保存校验端口，未注入时自动清理跳过、显式清理需 `preservedRefs`）。
4. 补充通道事件：`HostSessionGateway` 订阅宿主 `session/event`，把 `user/message`（带 `source.rpcId`）上报给服务层的 `onSessionEvent`，用作消息 `seen` 证据；测试可直接调用该方法注入事件。
5. 通知合并窗口：`notificationMergeWindowMs`（缺省 15 分钟，见 `src/notifications.js`）。
6. 数据目录：`config.dataDir` > `<profileContext.dir>/central-agent`；不写被分析工作区。待投递正文写在 `<dataDir>/delivery-outbox/`，宿主给出接纳/拒绝结论后删除。
7. 恢复核查能力：`HostSessionGateway.inspectDelivery({ sessionId, requestId })` 只读会话持久化日志，返回该请求是否到达/可见、回合是否结束与最后 assistant 文本。适配器不支持或读取失败时恢复流程按「无法判定」处理，不重投。
8. 启动恢复：`createService` / `createHostService` 组装服务后异步执行一次 `recoverDeliveries()`，随后执行一次执行/集成对账 `reconcileExecution({ source: 'startup' })`；失败不阻止插件加载。投递恢复报告可通过 `GET /api/central-agent/delivery-recovery` 查询，也可用 `POST /api/central-agent/delivery-recover` 手动触发；执行对账报告通过 `GET /api/central-agent/execution-reconciliation` 查询，用 `POST /api/central-agent/execution-reconcile` 手动触发。
9. 停止端口使用宿主 `sessionController.cancel/state/updateQueue/wait` 与可选服务 `jobs`、`subagents`：未挂载后两者时后台任务/子会话核查能力如实标为不可用，停止不会凭“没看到”宣称完成。
10. 知识维护（票 23）：`config.knowledgeMaintenance = { root, checker? }` 显式配置维护根后启用真实文件写入端口；也可用 `config.deps.knowledgeWriter` / `config.knowledgeWriter` 注入替代端口（测试/宿主适配）。只读知识源 `config.knowledge.root` **不会**自动变成维护根。
11. 环境清理（票 16）：`config.artifacts` / `config.deps.artifacts` 注入产物保存校验端口（`verify(request) → {preserved:true, refs[]}`），`config.cleanupService` / `config.deps.cleanupService` 可注入替代清理协调器；真实 git 端口缺省已带清理方法。缺 artifacts 端口时自动清理跳过，显式调用 `POST /api/central-agent/cleanup` 必须带 `preservedRefs`。
12. 知识复用验证（票 24）**没有新增配置**：使用既有只读知识源（`knowledge.source`）判断「知识源是否接入」并用既有 `knowledgeMaintenance` 记录确定维护起点；效果标注只写任务事实，不需要写入端口。真实 Vault 未接入时查询一律标注 `knowledge-source-degraded`。
13. 缺少宿主服务时插件仍加载，路由返回 503 并说明缺哪些服务。

## 对外 API

### 服务层（`src/hub-service.js`）

```js
new CentralAgentService({
  store, gateway, clock, ids, inspector, reviewScheduler, // 票 09
  git, worktreeRoot, userActionResolver, implementationSandboxMode, implementationService, // 票 12
  implementationReviewService, // 票 14（可注入替代实现）
  subtaskCoordinator, // 票 19（可注入替代实现；缺省用内置跨工作区协调器）
  crossWorkspaceService, // 票 20（可注入替代实现；缺省用内置跨工作区执行协调器）
  retrospectiveService, retrospective, // 票 22：{ enabled } 关闭后台复盘；可注入替代实现
  integrationService, integrationVerification, integrationQueue, // 票 15 / 票 20
  artifacts, cleanupService, // 票 16：产物保存校验端口与清理协调器（可注入替代实现）
  knowledge, // 票 21：{ source, topic?, limits? }；缺省无知识来源（降级）
  knowledgeWriter, knowledgeMaintenanceChecker, knowledgeMaintenanceService, // 票 23：写入端口/一致性校验端口（显式注入）
  executionReconciliation, // 票 18（可注入替代实现；缺省用内置只读对账）
  notificationMergeWindowMs, // 票 11（缺省 15 分钟）
})
```

依赖全部通过参数注入：`store`（任务存储）、`gateway`（会话网关）、`clock`（时钟）、`ids`（标识生成）、`reviewScheduler`（**分析**审查调度端口，缺省时用内置的独立只读审查派发）；`git`（worktree 端口：`inspect` / `ensureWorktree` / 只读 `summarizeChanges` / 票 15 的 `merge` / 票 16 的 `inspectWorktree`、`removeWorktree`、`deleteMergedBranch`）、`worktreeRoot`（任务 worktree 父目录）、`userActionResolver`（宿主真实用户动作校验端口；集成批准要求 `kind:'integration-approval'`，验收要求 `kind:'acceptance'`，知识维护要求 `kind:'knowledge-maintenance'`，方案批准要求 `kind:'plan-approval'` 的注册动作）、`implementationSandboxMode`（缺省 `workspace-write`）、`integrationVerification`（集成合并后的验证端口，缺省 null → 集成批准 fail closed）。批准与实施编排住在 `src/implementation-service.js`，校验纯函数住在 `src/approval.js`，worktree 计划与真实 git 端口（含 `merge` 与票 16 清理方法）住在 `src/worktree.js`；补充要求通道住在 `src/followup-service.js`（状态机 `src/message-states.js`、历史 `src/history.js`、回执/提问解析 `src/followup-parser.js`）；**实施结果的审查与返工住在 `src/review-service.js`，审查结论的纯决策口径住在 `src/review-outcome.js`**；**验收绑定住在 `src/acceptance.js`，集成批准/串行合并/合并后验证住在 `src/integration-service.js`，按目标串行排队住在 `src/integration-queue.js`**；**独立复盘编排住在 `src/retrospective-service.js`，草稿的纯函数（事实打包、解析、降级、内容哈希）住在 `src/retrospective-draft.js`**；**受控知识维护编排住在 `src/knowledge-maintenance.js`，受控写入端口在 `src/knowledge-writer.js`，默认索引/双链校验在 `src/index-consistency.js`**；**知识使用事实（派发时记录条目/读取链路）住在 `src/knowledge-usage.js`，复用验证查询/效果汇总与复用编排（`KnowledgeReuseCoordinator`）住在 `src/reuse-verification.js`，效果标注校验/视图住在 `src/knowledge-effect.js`**；**跨工作区实施/独立审查/联调汇总/验收/串行集成统一住在 `src/cross-workspace-execution.js`**（与票 15 共享同一个 `integrationQueue` 实例；`integrationVerification` 同时用于逐子任务合并后验证与总任务联调验证）；**环境安全清理的编排住在 `src/cleanup-service.js`，清理条件/安全边界/聚合状态的纯逻辑住在 `src/cleanup-checks.js`**。测试用 fake 实现这些端口。

| 方法 | 说明 |
| --- | --- |
| `submit({ workspace, workspaces?, description, title?, taskId?, intent?, topic? })` | 提交分析指令。单工作区（`workspace` 或只含一个路径的 `workspaces`）走既有单任务流程；**一次提交 2 个及以上不同工作区**时创建跨工作区总任务 + 每工作区子任务（票 19），并行派发独立只读分析会话。`topic` 是可选知识主题提示（缺省按项目范围从主索引选择）。返回 `{ outcome, task }`；`outcome` 为 `dispatched` / `clarification_required` / `attention_required`（全部子任务派发失败时）。 |
| `getTask(taskId)` | 任务视图；未知返回 `null`。跨工作区总任务额外给出 `kind`、`workspaces`、`subtasks`（含实施阶段/`worktree`/审查结论字段）、`unifiedPlan`、`crossWorkspaceExecution`（逐子任务阶段、worktree、审查轮次与联调证据状态）、`pendingDecisions`。代码任务另给 `cleanup`（票 16 环境清理事实）。 |
| `listTasks()` | 任务侧栏摘要（按 `updatedAt` 倒序，含 `pendingQuestionCount`；总任务另含 `kind` / `workspaceCount` / `subtaskCount` / `subtaskStatusCounts` / `unifiedPlanStatus` / `crossWorkspaceExecutionStatus` / `jointVerificationStatus` / `subtaskExecutionStatusCounts`）。 |
| `onSessionTurnEnd(sessionId, { requestId, reason, finalText })` | 接收执行/审查会话回合结束事实；只处理当前 `running` 尝试与匹配的 `requestId`，重复/迟到回报只进历史。实施尝试回合结束会记录执行自报/实际差异并派发独立审查；实施审查回合结束会记录结论并决定通过/返工/交回用户。 |
| `onSessionEvent(sessionId, { type: 'user/message', data: { source: { rpcId }, turn } })` | 接收宿主会话事件；`user/message` 的 `rpcId` 命中补充消息时记录模型可见证据（`seen`）。 |
| `addFollowup(taskId, { messageId?, content, kind?, questionId? })` | 对原任务补充要求/纠正/回答问题。返回 `{ outcome, message, task }`；`outcome` 为 `admitted` / `duplicate` / `delivery_failed`。`kind` 为 `supplement`（默认）/ `correction` / `answer`。 |
| `getFollowups(taskId)` | 任务的补充消息与问题（含消息状态与证据历史）；未知任务 404。 |
| `acceptResult(taskId, { actionId, note? })` | 用户验收。**来源必须是宿主记录的真实用户动作**（`kind:'acceptance'`）：resolver 未注入/动作未注册/跨任务复用一律 403 `acceptance-source-untrusted`，且不写任何验收事实；`actionId` 之外不存在调用方自报的 `by` 授权，验收人由可信动作 actor 派生并记录 `acceptance.source`。只有 `reviewed` 状态可验收；纯分析任务验收即 `completed`；代码任务记录绑定任务/执行尝试/审查轮次/方案的验收事实并进入 `accepted`（**不完成、不合并**）。跨工作区总任务还要求**全部子任务独立审查通过 + 联调证据已汇总**（缺证据 409 `task-not-reviewable`，`details.reason='joint-verification-missing'`），验收记录额外绑定 `subtaskEvidence[]`（各子任务实施尝试/审查尝试/审查结论/轮次/worktree）与 `jointVerification`。重复验收幂等，不改写首次验收记录（仍要求可信来源）。 |
| `approveIntegration(taskId, { targetBranch, targetCommit?, actionId, note? })` | **单独**批准集成：要求先验收、来源必须是宿主记录的用户动作（`kind:'integration-approval'`）；绑定目标分支/提交范围与来源分支，任务进入 `integrating`，按集成目标串行合并 + 合并后验证，通过才 `completed`。跨工作区总任务绑定**逐子任务来源分支**，每个子任务合并后都重新验证；部分失败 `integration_failed` 保留逐子任务证据。返回 `{ outcome, task }`；`outcome` 为 `integration_completed` / `integration_failed` / `already_integrated` / `integration_in_progress`。拒绝 `push`/`deploy`/`deleteRemoteBranch` 等越界动作。 |
| `cleanEnvironment(taskId, { preservedRefs?, by?, note? })` | **任务环境安全清理（票 16）**：集成验证成功且任务 `completed` 后，先经注入的 git 端口检查 worktree 是否干净、任务分支是否已合入目标分支，并确认必要证据/产物已保存（`preservedRefs` 声明或 `artifacts` 端口），全部满足才删除任务 worktree 与已合并本地任务分支。返回 `{ outcome, cleanup, task }`；`outcome` 为 `cleaned` / `preserved` / `partially-cleaned` / `failed` / `already-cleaned` / `not-applicable`；`cleanup.preservedReasons[]` 给出缺失条件与检查依据。幂等、并发安全，条件不满足不删除。 |
| `recoverDeliveries()` | 执行一次投递恢复与对账（票 17）。可重复调用；同一实例并发调用合并为一次。返回恢复报告（同时持久化为 `state.recovery.latest`）。 |
| `getRecoveryReport()` | 最近一次恢复报告；从未恢复过返回 `null`。 |
| `reconcileExecution({ source? })` | 执行/集成中断对账（票 18）。`source` 为 `startup`（重启后首次对账，会处理 `dispatching` 崩溃残留）或 `manual`（缺省，显式调用，跳过可能与进行中派发竞争的 `dispatching` 尝试）。只读核查会话/回合/worktree/提交/后台收敛/目标分支合并状态，按证据续接；不重放合并、提交、提示或重建会话。同一实例并发调用合并为一次。返回对账报告（同时持久化为 `state.reconciliation.latest`）。 |
| `getExecutionReconciliationReport()` | 最近一次执行对账报告；从未对账过返回 `null`。报告含每条尝试/集成的处置、结论代码、只读依据（evidence）、需人工项与核查端口可用性。 |
| `approvePlan(taskId, { planVersion, scopeSummary, workspaces?, actionId })` | 记录方案批准：绑定任务、计划版本、工作区集合、范围摘要与可信用户动作来源；任务进入 `approved`，**不创建 worktree**。跨工作区总任务从 `plan_ready` 批准，绑定统一方案覆盖的工作区集合与子任务（`subtaskIds`）；`workspaces` 缺省为整个覆盖集合，显式只能缩小到子集，集合外工作区 403 `approval-workspace-out-of-scope`；方案不完整 409 `plan-incomplete`。 |
| `startImplementation(taskId, { planVersion?, workspace?, workspaces?, subtaskIds?, scopeSummary?, baselinePolicy?, handoffReason? })` | 显式「开始修改」：校验批准 → 确认基线 → 创建/复用 worktree → 切到受限实施会话并记录交接。`baselinePolicy` 为 `head-only`（保留原工作区未提交修改、以 HEAD 为基线）或 `cancel`。`outcome` 可为 `implementation_started` / `baseline_confirmation_required` / `implementation_cancelled` / `dispatch_blocked_by_stop` / `attention_required`。跨工作区总任务（20）按统一批准为**每个子任务工作区**分别确认基线并创建独立 worktree/分支，再并发投递实施请求；`workspaces` / `subtaskIds` 只能收窄到批准范围（范围外 403），`baseline_confirmation_required` 时 `task.crossWorkspaceExecution.baselines` 给出逐工作区脏基线事实。 |
| `stopTask(taskId, { reason?, by?, waitTimeoutMs? })` | 停止任务：先持久推进 `stopEpoch`、标记 `stopping` 并禁止后续派发，再取消活动会话、处置残留输入/后台任务/子会话，按证据返回 `stopped` / `stopping` / `stop_failed`。已 `stopped` 时幂等（不推进代次）；已完成任务 409 `task-not-stoppable`。 |
| `verifyStop(taskId, { waitTimeoutMs? })` | 再次核实停止：把 `stopping` 推进到 `stopped` / `stop_failed`；`stop_failed` 在宿主恢复后可重试核实；`stopped` 幂等返回。不推进停止代次。 |
| `resumeTask(taskId, { by?, note? })` | 显式恢复：只解除停止栅栏，**不推进 `stopEpoch`、不改已有批准与证据**。仍在 `stopping` 时恢复停止前状态；已确认停止时任务进入 `needs_attention`（原执行尝试不复活，`attention.code=resume-after-stopped-attempt`）。 |
| `assertAction(attemptIdOrSessionId, action)` | 动作边界校验：只读尝试上的实施类动作抛 403 `read-only-violation`；实施尝试（`workspace-write`）允许写入。 |
| `recoveryPackage()` | 换会话恢复包：只从持久记录生成活跃任务索引、阶段/工作区、待决策项、批准引用、未交付结果摘要、最近失败/停止状态、待处理通知与缺口；不复制聊天/日志/报告正文。见下文「换会话恢复与通知」。 |
| `listNotifications({ taskId?, type?, status? })` | 读取通知记录；默认 `status:'pending'`，`type` 为 `decision`/`failure`/`delivery`/`stop`，`status` 支持 `pending`/`acknowledged`/`all`。 |
| `runRetrospectives()` | 后台复盘运行器（票 22）：单并发，同一时刻最多派发一个复盘会话；只派发已登记的复盘。开关关闭返回 `{outcome:'disabled'}`；无待派发返回 `idle`；有运行中复盘返回 `busy`。失败返回 `{outcome:'failed', error}` 且不改变任务结果。 |
| `setRetrospectiveEnabled(enabled)` | 后台复盘开关（票 22）：关闭后不派发新复盘；已登记未派发的在重新开启后才运行。返回 `{enabled}`。 |
| `getRetrospective(taskId)` | 任务复盘草稿与确认状态（只读）；未知任务 404，没有复盘返回 `null`。 |
| `confirmRetrospective(taskId, { by, decision, note?, correction? })` | 用户确认/纠正复盘（票 22）：`decision` 为 `confirmed` / `corrected`（纠正必须给 `correction`）。**只追加任务记录中的确认状态**（谁、何时、内容哈希），不写 Vault/Wiki/索引/报告目录、不触发知识维护；草稿未就绪 409。 |
| `requestKnowledgeMaintenance(input)` | 显式知识维护请求（票 23），**唯一会写知识文件的入口**。**来源必须是宿主记录的真实用户动作**（`kind:'knowledge-maintenance'`）：`input.actionId` 缺失/resolver 未注入/动作未注册一律 403 `knowledge-maintenance-source-untrusted`，在读取政策与写入之前拒绝（**零写入**）；`requester` 由可信动作 actor 派生（记录在 `maintenance.source`），调用方自报值被覆盖。其余 `input` 含 `taskId` / `scope.topics[]` / `scope.paths[]?` / `basis[]` / `changes[]`（每项 `kind:'article'\|'index'`、`path`、`baseHash`、`content`，文章另需 `index`）。成功返回 `{ outcome:'applied', maintenance }`；一致性不通过返回 `{ outcome:'inconsistent', maintenance }`（已回滚）；写入失败返回 `{ outcome:'failed', maintenance }`；政策不可读 409 `knowledge-policy-unavailable`、并发编辑 409 `concurrent-edit`、越界路径 422、未配置维护根 503。 |
| `listKnowledgeMaintenance(taskId)` | 任务的知识维护记录（只读，按 `requestedAt` 倒序；未知任务 404）。 |
| `getKnowledgeReuse({ taskId?, maintenanceId? })` | 知识复用查询（票 24，只读）。把某次已应用维护之后的任务/子任务知识使用事实与被更新文件交叉比对，返回 `{ version, maintenance, window, knowledgeSource, references, summary, effects, benefit, claims, note }`。`references` 是「被维护文件 → 引用它的任务/尝试/时间」映射（含 `via`、`entryId`、`title`、`readAt`、`recordedAt`、`sameTask`、`effect`）。只有维护已应用、知识源可用且确有后续引用时 `claims.reuseVerified=true`；否则为 `no-subsequent-reference` / `maintenance-not-applied` / `knowledge-source-degraded`（后者带 `knowledge-source-degraded` 缺口说明）。未知任务/维护记录 404，缺查询目标 400。 |
| `checkKnowledgeReuse({ taskId?, maintenanceId?, threshold? })` | 复用提醒（票 24，可选）：在查询基础上，若 `claims.reason='no-subsequent-reference'` 且「维护后未引用任务数 ≥ threshold（默认 3）」，产生 `decision/knowledge-reuse-not-observed` 通知并返回 `{ verification, notification }`；**不自动重试、不改知识、不改任务状态**。知识源降级或维护未应用时不提醒。 |
| `recordKnowledgeEffect(taskId, { by?, source?, outcome?, corrected?, evidence?, note?, maintenanceIds? })` | 记录知识复用效果标注（票 24）：`source` 为 `user`/`review`，`outcome` 为 `reduced-omission`/`not-reduced`/`unknown`（默认 unknown），`corrected` 为布尔或 null。非 `unknown` 结论**必须带 `evidence[]`**（否则 422 `knowledge-effect-evidence-required`）；`maintenanceIds[]` 必须指向已存在的维护记录。只追加任务事实（`knowledgeEffects` + `task.knowledgeEffectIds` + history），**不改任务业务状态与更新时间**；未知任务 404。返回 `{ effect, task }`。 |
| `getKnowledgeEffect(taskId)` | 任务的知识效果记录汇总（只读）：`{ latest, records, evaluated, status, note }`；没有记录时 `evaluated:false` 且明确「收益未知」。未知任务 404。 |

### HTTP 路由（`src/routes.js`）

宿主注册契约是 `connection.fetch.register({ path, methods, fetch })`。

| 方法与路径 | 作用 |
| --- | --- |
| `POST /api/central-agent/tasks` | 提交指令，body：`workspace` / `workspaces` / `description` / `taskId` / `topic`；返回 `{ outcome, task }`。缺少工作区时 `outcome=clarification_required`；多个工作区时创建跨工作区总任务（票 19）。 |
| `GET /api/central-agent/tasks` | 任务侧栏摘要 `{ tasks: [...] }`。 |
| `GET /api/central-agent/task?taskId=...` | 任务详情 `{ task }`；未知 404。 |
| `GET /api/central-agent/recovery` | 换会话恢复包 `{ recovery }`（见下文）；存储版本不符时 500 `store/bad-version`。 |
| `GET /api/central-agent/notifications?taskId=&type=&status=` | 通知记录 `{ notifications }`；默认 `status=pending`；`type` 非法 400 `notification-type-invalid`。 |
| `POST /api/central-agent/accept` | 验收，body：`{ taskId, by?, note? }`；未审查通过 409。 |
| `POST /api/central-agent/follow-up` | 补充要求/回答，body：`{ taskId, content, messageId?, kind?, questionId? }`；返回 `{ outcome, message, task }`。 |
| `GET /api/central-agent/follow-ups?taskId=...` | 补充消息与问题 `{ messages, questions, pendingQuestions }`；未知任务 404。 |
| `POST /api/central-agent/approve` | 方案批准，body：`{ taskId, planVersion, scopeSummary, actionId, workspaces? }`；`actionId` 是宿主记录的用户动作引用。返回 `{ outcome, task }`；来源不可信 403、版本不符 409。跨工作区总任务另受统一方案覆盖集合约束（集合外 403、方案不完整 409）。 |
| `POST /api/central-agent/implement` | 显式开始修改，body：`{ taskId, planVersion?, workspace?, scopeSummary?, baselinePolicy?, handoffReason? }`。返回 `{ outcome, task }`；缺失批准 409、越界批准 403、非 Git 422、脏基线未决时 `outcome=baseline_confirmation_required`（200）。 |
| `POST /api/central-agent/stop` | 停止任务，body：`{ taskId, reason?, by?, waitTimeoutMs? }`。返回 `{ outcome, task, stop }`；`outcome` 为 `stopped` / `stopping` / `stop_failed`。未知任务 404、已完成任务 409 `task-not-stoppable`。 |
| `POST /api/central-agent/stop-verify` | 再次核实停止，body：`{ taskId, waitTimeoutMs? }`。返回 `{ outcome, task, stop }`；无停止记录 409 `task-not-stopping`。 |
| `POST /api/central-agent/resume` | 显式恢复，body：`{ taskId, by?, note? }`。返回 `{ outcome: 'resumed', restoredStatus, task, stop }`；不在停止栅栏 409 `task-not-stopped`。 |
| `POST /api/central-agent/integrate` | **单独**批准集成，body：`{ taskId, targetBranch, targetCommit?, actionId, note? }`。返回 `{ outcome, task }`；未验收 409 `task-not-accepted`、来源不可信 403、缺验证/合并端口 500 `integration-ports-missing`、越界动作（`push`/`deploy`/`deleteRemoteBranch`/`force`/`remote`）400 `integration-action-out-of-scope`。成功时同步完成合并与合并后验证（同目标并发请求排队）。 |
| `POST /api/central-agent/cleanup` | 任务环境安全清理（票 16），body：`{ taskId, preservedRefs?, by?, note? }`。返回 `{ outcome, cleanup, task }`；条件不满足时 `outcome=preserved`（200，附缺失条件），缺清理 git 端口 500 `cleanup-ports-missing`，未知任务 404，`preservedRefs` 形状非法 400 `preserved-refs-invalid`。 |
| `GET /api/central-agent/delivery-recovery` | 最近一次投递恢复报告 `{ report }`；从未恢复过为 `{ report: null }`。 |
| `POST /api/central-agent/delivery-recover` | 手动触发一次投递恢复（可空 body）。返回 `{ report }`。 |
| `GET /api/central-agent/execution-reconciliation` | 最近一次执行/集成对账报告 `{ report }`；从未对账过为 `{ report: null }`。 |
| `POST /api/central-agent/execution-reconcile` | 手动触发一次执行/集成对账（可空 body；可选 `{ source: 'startup' \| 'manual' }`）。返回 `{ report }`。 |
| `GET /api/central-agent/retrospective?taskId=...` | 任务复盘草稿与确认状态 `{ retrospective }`（票 22）；未知任务 404，没有复盘为 `null`。 |
| `POST /api/central-agent/retrospective-confirm` | 确认/纠正复盘，body：`{ taskId, by?, decision?, note?, correction? }`；返回 `{ retrospective, task }`；草稿未就绪 409。 |
| `POST /api/central-agent/retrospective-run` | 手动触发后台复盘运行器（可空 body）。返回 `{ result }`（`dispatched` / `idle` / `busy` / `disabled` / `failed`）。 |
| `POST /api/central-agent/knowledge-maintenance` | 显式知识维护请求（票 23），body 即维护请求（`taskId` / `requester` / `scope` / `basis` / `changes`）。返回 `{ outcome, maintenance }`；错误码见下文「受控知识维护（票 23）」。 |
| `GET /api/central-agent/knowledge-maintenance?taskId=...` | 任务的知识维护记录 `{ maintenances }`；未知任务 404，缺 `taskId` 400。 |
| `GET /api/central-agent/knowledge-reuse?taskId=&maintenanceId=` | 知识复用查询 `{ reuse }`（票 24）。`taskId` 与 `maintenanceId` 至少给一个；未知任务/维护记录 404，都没给 400 `knowledge-reuse-target-required`。 |
| `POST /api/central-agent/knowledge-reuse-check` | 复用提醒检查（票 24），body：`{ taskId?, maintenanceId?, threshold? }`。返回 `{ verification, notification }`；达到阈值时写入 `decision` 通知（同任务同类型窗口内合并）。 |
| `POST /api/central-agent/knowledge-effect` | 效果标注（票 24），body：`{ taskId, by?, source?, outcome?, corrected?, evidence?, note?, maintenanceIds? }`。返回 `{ effect, task }`；非 unknown 无证据 422、引用的维护记录不存在 422。 |
| `GET /api/central-agent/knowledge-effect?taskId=...` | 任务效果记录汇总 `{ effect }`（票 24）；未知任务 404，缺 `taskId` 400。 |

错误体统一为 `{ code, message, details? }`：400（输入形状/越界集成动作）、403（只读违例/来源不可信/越界批准）、404（未知任务/尝试/问题）、409（状态冲突：任务/尝试不接收补充、messageId 冲突、问题已回答、批准冲突、未验收即集成、集成进行中、集成批准过期、目标分支未检出/已移动/有未提交修改等）、415（非 JSON）、422（路径/意图/内容校验）、500（内部/端口缺失）、503（服务未就绪）。

> 说明：`connection.fetch` 是宿主 RPC 通道；真实浏览器普通 `fetch` 若需要 webServer exact 路由，属后续接入工作，本票未实现也不声称已完成。

## 任务事实与状态

数据落盘为 `<dataDir>/state.json`（版本化单文件，tmp + rename 原子替换，写入串行化），逻辑表：`tasks` / `subtasks` / `attempts` / `messages` / `reports` / `reviews` / `questions` / `history` / `approvals` / `notifications` / `recovery` / `reconciliation` / `retrospectives` / `knowledgeMaintenance` / `knowledgeEffects`。待投递正文单独保存在 `<dataDir>/delivery-outbox/<sha256(messageId)>.json`（一消息一文件、原子替换），**不进入 `state.json`**。

兼容性：`STORE_VERSION` 仍为 1；`subtasks` / `questions` / `history` / `approvals` / `notifications` / `recovery` / `retrospectives` 都是**追加表**，读取旧 `state.json` 时缺表即补空表，不需要迁移，旧实现也不会因多出的表报错。票 18 追加 `reconciliation`（`{ latest, runs }`，最近一次对账完整报告 + 最近 20 次运行摘要），同样缺表即补空。票 24 的 `knowledgeEffects` 同样是追加表，知识使用事实是任务/子任务上的追加字段（`task.knowledgeUsage` / `subtask.knowledgeUsage` / `task.knowledgeEffectIds`），旧数据缺失即视为「没有记录」（查询会明确返回 unknown/未验证，不猜测）。票 15 的验收/集成事实是任务上的追加字段（`acceptance` / `integrationApprovalIds` / `activeIntegrationApprovalId` / `integration`），集成批准写入既有 `approvals` 表并用 `kind:'integration-approval'` 区分，旧数据缺字段即视为未验收/未集成。票 16 的环境清理事实是任务上的追加字段 `cleanup`（旧数据缺失即视为未清理）。票 19 的跨工作区事实同样是追加字段/追加表（总任务 `kind:'cross-workspace'`、`workspaces`、`subtaskIds`、`unifiedPlan`、`plan.workspaces` / `plan.subtaskIds` 与 `subtasks` 表），旧数据缺失即视为单工作区任务。补充消息记录另带 `version` 字段（`MESSAGE_RECORD_VERSION = 1`），只有带该版本号的记录参与补充通道状态机；票 09 的旧出站消息（`status:'accepted'`）不受影响。

分析切片状态（票 09 / 票 10，新增 `question_pending`）：

```
clarification_required ──(补充明确工作区)──▶ dispatching ──▶ analysis_running ⇄ question_pending
       │                                                    │        │
       │                                     分析报告+证据   ▼        │（用户回答后回到运行）
       │                                             review_pending
       │                                                    │
       │                                             review_running
       │                                              │        │
       │                                       passed ▼        ▼ blocked
       │                                          reviewed    review_blocked
       │                                              │
       │                                    用户 accept ▼
       └─────────────── 派发失败/边界无法确认 ──▶ needs_attention   completed
```

实施准入状态（票 12），从 `reviewed` 分叉：

```
reviewed ──用户批准方案版本──▶ approved ──显式开始修改──▶ implementing
                                  │                         │
                    （不创建 worktree）        （先确认基线，再建/复用 worktree）
                                  │
                                  ├─ 脏基线未选择处理方式 ─▶ 仍 approved，返回 baseline_confirmation_required
                                  ├─ 用户取消 ─────────────▶ 仍 approved，返回 implementation_cancelled
                                  ├─ 非 Git / 批准越界 ────▶ 拒绝（状态不变）
                                  └─ worktree/会话失败 ────▶ needs_attention
```

实施结果审查状态（票 14），从 `implementing` 继续：
```
implementing ──实施会话回合结束──▶ review_pending ──▶ review_running
      ▲                                                   │
      │                                          passed   │   blocked
      │                                       reviewed ◀──┤     │
      │                                                   │     ├─ 原批准范围内且还有返工轮次
      └──────── 自动返工（原实施会话、同 worktree/批准）────┘     │   └─▶ implementing（rework_running）→ 复审
                                                                └─ 第二轮仍 blocked / scopeExpansion=true
                                                                   └─▶ needs_attention（等用户决定）
```

验收与集成状态（票 15），从 `reviewed` 继续：

```
reviewed ──用户验收──▶ accepted ──单独批准集成──▶ integrating ──合并→重新验证通过──▶ completed
   │                        │                          │
   │（纯分析任务验收即完成）│                          ├─ 冲突 ──────────────▶ integration_failed
   │                        └─ 未批准不得合并           └─ 合并/验证失败 ─────▶ integration_failed
   └──────────────────────────────────────────────▶ completed（仅纯分析任务，不经集成）

integration_failed ──新的可信用户动作再次批准──▶ integrating（保留旧失败证据；不自动重试/回滚）
```

验收与集成关键事实（票 15）：

- `task.acceptance` 是独立的验收记录：`id` / `taskId` / `executionAttemptId` / `reviewAttemptId` / `reviewId` / `reviewRound` / `planVersion` / `approvalId` / `by` / `note` / `acceptedAt`。它**不是**集成许可。
- 集成批准写入既有 `approvals` 表，`kind:'integration-approval'`，绑定 `acceptanceId` / `target {repoPath,branch,commit}` / `source {branch,baseCommit,worktreePath}` / `grantedBy`（可信用户动作）/ `limits {push:false,deploy:false,deleteRemoteBranch:false}` / `expiresWhen`；任务上保留 `integrationApprovalIds` / `activeIntegrationApprovalId`。
- `task.integration` 记录集成事实：`status`（`queued`/`merging`/`verifying`/`completed`/`failed`）、`approvalId`、`target`、`source`、`runs[]`（每次批准的合并/验证结果与错误）、`evidence`（失败证据）、`completedAt`。**运行事实与批准记录分开保存**。
- 同一集成目标 = 仓库根路径 + 目标分支；该键上的合并/验证串行排队，不同目标可并行。目标分支必须已在仓库中检出，否则真实 git 端口拒绝合并（409 `integration-target-not-checked-out`）。
- 合并只调用注入的 git 端口 `merge`：不 push、不部署、不删除远程分支；真实端口冲突时记录冲突文件后撤销**本次**合并，目标分支停在合入前提交（不撤销已完成的合并）。

跨工作区总任务状态（票 19）：

```
subtasks_dispatching ──并行派发──▶ analysis_running ──全部子任务终态──▶ plan_ready ──用户批准──▶ approved
        │                              │                                   │
        │                              └─全部失败──▶ needs_attention        └─存在失败/阻断/越界依赖──▶ plan_incomplete（待决策）
        └─全部子任务派发失败──────────────────────────────────────────────▶ needs_attention
```

- `plan_ready` 只表示统一方案已汇总、等待批准；**不会**自动进入 `implementing`。
- 单工作区任务不产生总任务/子任务，状态机与既有票 09/10/12/14 完全一致。
- 单个子任务失败/阻断不阻塞其他子任务继续；只要不是全部失败，总任务仍等待其余子任务结论，最后标为 `plan_incomplete`，**不判完成**。

跨工作区执行状态（票 20，记录在 `task.crossWorkspaceExecution.status`，任务状态复用既有 `approved` / `implementing` / `reviewed` / `accepted` / `integrating` / `integration_failed` / `needs_attention` / `completed`）：

```
approved ──startImplementation（逐子任务确认基线+worktree+实施会话）──▶ implementing
implementing ──每个子任务实施回合结束──▶ reviewing ──全部子任务审查通过──▶ verifying
verifying ──联调验证端口 passed──▶ reviewed ──用户验收──▶ accepted
accepted ──单独批准集成──▶ integrating ──逐子任务合并+验证全部通过──▶ completed
任意执行/审查/合并失败或联调证据缺失 ──▶ needs_attention / partial_failure / integration_failed（不判完成、不自动回滚）
```

- 子任务执行状态（`subtask.execution.status`）：`dispatching` / `implementing` / `rework_running` / `review_pending` / `review_running` / `reviewed` / `failed` / `needs_attention` / `stopped`。
- `baseline_pending` / `baseline_cancelled` 只出现在 `crossWorkspaceExecution.status`：脏基线未决定时不创建任何 worktree，任务仍停在 `approved`。
- 总任务 `reviewed` 的充分条件：**每个子任务都有 `passed` 的独立审查轮次**，且联调验证端口返回 `passed`；缺一不可验收。

关键事实：

- 每次派发生成新的 `attempt`；`attempt.requestedSessionId` 是预生成请求值，`attempt.sessionId` 是**宿主实际返回**并持久化的身份，后续 `prompt` 一律用后者。
- `messages` 记录出站投递。票 09 的记录 `status:'accepted'` 只表示宿主接纳，不等于已处理/完成；票 10 的补充消息使用四级状态（见下）。
- `reports` 只保存 `summary` / `findings` / `evidence`，**不保存完整转录**；解析失败的报告也不落正文。
- `subtasks` 记录跨工作区子任务：`id` / `taskId` / `workspace` / `status` / `currentAttemptId` / `attemptIds` / `reportIds` / `reportId` / `summary` / `interfaces` / `dependsOn` / `modifications` / `acceptance` / `failure`。子任务的分析尝试也在 `attempts` 表里，带 `subtaskId` 归属。票 20 起另有 `execution`：`status` / `attemptId` / `sessionId` / `worktree` / `approvalId` / `planVersion` / `review`（`rounds[]` 含自报/实际差异/审查结论/返工）/ `error`。
- `task.crossWorkspaceExecution` 记录总任务跨工作区执行事实：`status` / `approvalId` / `planVersion` / `baselines[]` / `subtasks{}`（逐子任务 worktree 落点）/ `succeeded[]` / `failed[]` / `pending[]` / `jointVerification`（`status` / `code` / `message` / `summary` / `evidence` / `verifiedAt`）。总任务验收记录还带 `subtaskEvidence[]` 与 `jointVerification` 摘要；跨工作区集成批准复用 `approvals` 表，带 `scope:'cross-workspace'` / `sources[]`（逐子任务来源分支）/ `target`；`task.integration.subtasks[]` 保存逐子任务合并/验证事实。
- 总任务 `task.workspaces` 记录覆盖集合（不是单一 `workspace`）；`task.subtaskIds` 记录子任务顺序；`task.unifiedPlan` 记录统一方案，`task.plan` 复用票 12 的批准版本口径（`plan-N`，`reportId:null`，带 `workspaces` / `subtaskIds`）。
- `reviews` 记录独立审查会话、结论、阻断项；票 14 起另带 `phase:'implementation'` / `round` / `forAttemptId` / `scopeExpansion` / `unverified`。
- `questions` 记录执行会话的提问、状态（`pending` / `answered`）与回答摘要；任务视图通过 `questions` / `pendingQuestions` 呈现。
- `history` 记录迟到/重复报告、requestId 不匹配、未知会话、无证据回执、旧尝试的迟到实施/审查结论等事实；任务视图只返回该任务相关历史的**摘要与元数据**。
- 分析报告即「方案」：每份报告登记为新的 `plan.version`（`plan-1`、`plan-2`…）。批准绑定其中某个版本；版本推进后旧批准失效（`approval-expired`）。
- `approvals` 记录 `id` / `taskId` / `planVersion` / `workspaces` / `scopeSummary` / `grantedBy` / `source` / `grantedAt`。任务上只保留 `activeApprovalId` 引用。
- `task.worktree` 记录 `path` / `branch` / `baseCommit` / `repoPath` / `repoBranch` / `created` / `reused` / `dirtyAtStart` / `baselinePolicy` / `approvalId` / `planVersion`。
- `task.cleanup` 记录环境清理事实（票 16）：`status`（`cleaned`/`partially-cleaned`/`preserved`/`failed`）、`scope`、`targetBranch`、`requestedBy`/`note`、`requestedAt`/`cleanedAt`、`units[]`（逐子任务/逐 worktree 的 outcome、是否删除 worktree/分支、保留原因与检查依据、`preservedRefs`/`artifactRefs`、错误）、`preservedReasons[]`、`evidence {preservedRefs, artifacts[]}`、`counts`。清理只依据该记录与 git 实际状态，不新增任务状态（任务仍是 `completed`）。
- `task.handoffs` 记录分析会话 → 实施会话的交接：`from` / `to`（kind、attemptId、sessionId）、`reason`、`approvalId`、`planVersion`。
- `task.implementation` 只在实施会话创建成功且请求被宿主接纳后写入；失败尝试只留在 `attempts` 里（不会伪造「已进入实施」）。
- `task.stopEpoch` 是单调递增的停止代次；`task.stop` 记录停止栅栏、三种结果状态、取消/残留/核实证据与影响报告；`attempt.stopEpoch` 是派发时的停止代次——代次推进后旧尝试的迟到报告只进历史。
- 补充消息状态机新增停止取代边 `saved / admitted / seen / failed → superseded`：停止后未处理的消息不再被当作可执行输入。
- `task.implementationReview` 记录实施审查事实：`phase` / `round` / `maxReworks` / `status` / `rounds[]` / `rework`。每个 `round` 独立保存 `selfReport`（执行自报）、`objectiveVerification`（协调层读取的实际差异）、`unverified`（未验证项）与审查结论；**这四类事实互不替代**。
- `task.retrospectiveId` 指向 `retrospectives` 表中的复盘记录；`retrospectives` 保存 `status`（`queued`/`dispatching`/`running`/`draft_ready`/`failed`/`confirmed`/`corrected`）、`factRefs`（复盘依据的不可变事实引用）、`knowledge`（政策读取状态与缺口）、`sections`（三段式草稿）、`contentHash`、`pausedExtraction`、`error` 与 `confirmations[]`（谁/何时/内容哈希/纠正内容）。**复盘状态与任务业务状态分开记录**，复盘失败不写任务 `needs_attention`。
- **知识使用事实（票 24）**：`task.knowledgeUsage` / `subtask.knowledgeUsage` 只在派发被宿主接纳后写入，含 `status`（`referenced` / `no-knowledge`）、`reason`、`recordedAt`、`taskId`/`attemptId`/`subtaskId`、`packStatus`/`degraded`、`entries[]`（`id`/`title`/`scope`/`project`/`sourcePath`/`path`/`readAt`）、`reads[]`（`step`/`path`/`readAt`/`title`）、`gaps[]` 与 `truncated`。派发失败不写使用事实；未使用知识时 `status='no-knowledge'`（不是空对象）。
- **知识效果标注（票 24）**：`knowledgeEffects` 保存 `{ id, taskId, by, source, outcome, corrected, evidence[], maintenanceIds[], note, at }`；任务只保留 `knowledgeEffectIds[]` 引用。`outcome` 为 `reduced-omission`/`not-reduced`/`unknown`；非 `unknown` 必须有证据引用。效果标注**不改任务业务状态与 `updatedAt`**，并写一条 `history`（`knowledge-effect-recorded`）便于追溯。

### 补充要求通道（票 10）

投递与消费证据按四级状态推进，**没有证据不推进**：

```
saved（已持久化）──宿主接纳──▶ admitted（已投递/入队）──宿主事件证明模型可见──▶ seen
                                                                       │
                                                    执行会话结构化回执 ──▶ processed
```

- `saved`：消息记录原子落盘后、调用宿主 `prompt` 之前；宿主拒绝时进入 `failed`（可保留同一 `messageId` 重试）。
- `admitted`：`prompt` 返回 `accepted:true`。**接口接纳不等于模型看见或业务处理**；此状态不会显示为已处理。
- `seen`：宿主 `user/message` 事件的 `source.rpcId` 命中消息的稳定 `requestId`（`<taskId>:followup:<messageId>`），证明模型可见。
- `processed`：执行会话在回合输出中给出 `{"kind":"followup-ack","handled":["<messageId>"]}` 回执。若回执到达时没有 `seen` 证据，只记入 `history`，不跳级。
- 补充只投递给**原任务当前运行中的分析尝试**；任务不存在、没有绑定尝试、尝试已结束/非运行、会话身份缺失、任务已完成/进入审查等一律返回明确 404/409，不静默丢弃。
- 去重键是 `messageId`：同一键重复提交返回 `duplicate`，不产生第二条业务命令；同一键不同内容返回 409 `message-id-conflict`。宿主明确未接纳（`failed`）时允许同一键重试投递，`deliveryAttempts` 记录次数。
- 执行会话提问：回合输出 `{"kind":"question","question":"...","options":[...]}` → 记录 `pendingQuestions`，保持执行尝试运行、任务状态 `question_pending`；用户用 `kind:'answer'` + `questionId` 经同一 `/follow-up` 通道回复，投递到原执行会话，成功后问题标记 `answered`、任务回到 `analysis_running`。
- 普通日志/长正文不进入中枢：消息只保存摘要（≤200 字符）、长度与哈希；迟到/重复报告只保存可解析的结论摘要。
- 同一会话可以同时有分析请求与补充消息在途：Host 网关按 `(sessionId, requestId)` 跟踪，并用 `turn` 关联各自的回合结束，避免补充回报覆盖分析完成。

### 投递中断恢复（票 17）

**持久化先于投递**：补充消息先在 `store.mutate` 里原子写入 `saved` 记录与 `deliveryClaim`（投递认领），再把待投递正文写入 `delivery-outbox`，之后才调用宿主 `prompt`。正文写不进 outbox 时**不调用宿主**，消息进入 `failed`（`outbox-write-failed`）。宿主给出接纳/拒绝结论后删除 outbox 正文。

**重启对账**：`recoverDeliveries()`（插件启动时自动跑一次）逐条检查所有补充消息，判定与动作如下：

| 持久事实 | 恢复判定 | 动作 |
| --- | --- | --- |
| `saved` + 投递认领，宿主日志确认**没有**该请求 | 确认未投递 | 用同一 `messageId` / `requestId` 重投一次（正文来自 outbox），`deliveryAttempts` 递增、`lastDelivery.via='recovery'`，不新建任务/会话 |
| `saved` + 认领，宿主日志**有**该请求 | 已接纳未消费 | 补记 `admitted`（有可见证据再补 `seen`），**不重投** |
| `saved` + 崩溃前已持久化 `pendingSeenEvidence` | 已可见 | 直接按证据推进 `admitted`/`seen`，**不重投** |
| `saved` + 认领，但宿主适配器不支持核查/核查失败/结果不明 | 无法判定 | 标注 `needs_attention`（`cannot-confirm-delivery`），说明缺口，不猜测、不重投 |
| `admitted` | 已接纳 | 保持并标注等待（`awaiting-consumption-evidence`）；有宿主证据才推进 `seen`/`processed` |
| `seen` | 已消费（模型可见） | 只有宿主回合记录中出现该消息的 `followup-ack` 才推进 `processed`；否则保持等待 |
| `failed` | 宿主明确未接纳 | 标注可重试（`retryable`），不自动重投 |
| 任务/尝试/会话已失效 | 目标不可用 | 标注 `needs_attention`（`attempt-ended` / `task-missing` / `session-missing` / `session-ended` 等），**消息保留不丢弃** |

**证据与幂等**：`inspectDelivery` 只读宿主会话持久化日志（`user/message.source.rpcId`、`turn/end`、最后 assistant 文本）。恢复只在确认「未投递」时重投；`admitted`/`seen` 永不重投，因此同一 `messageId` 不会产生第二条业务命令。重投次数与时间通过 `deliveryAttempts`、`lastDelivery` 与 `transitions` 证据可观察。

**恢复报告**（`state.recovery.latest`，`getRecoveryReport()` 与 `GET /api/central-agent/delivery-recovery` 可查）：

```json
{
  "version": 1, "id": "recovery-…", "startedAt": "…", "finishedAt": "…",
  "counts": { "inspected": 1, "redelivered": 1, "advanced": 0, "waiting": 0,
              "needsAttention": 0, "retryable": 0, "terminal": 0 },
  "messages": [{ "messageId": "m-1", "previousStatus": "saved", "status": "admitted",
                 "disposition": "redelivered", "code": "host-confirmed-undelivered",
                 "detail": "宿主日志确认此前未投递：用同一 messageId/requestId 重投一次",
                 "basis": { "source": "session-log" } }],
  "outbox": { "entries": 1, "unreadable": 0, "orphansRemoved": 0, "staleRemoved": 1 },
  "gaps": []
}
```

任务视图同时给出 `deliveryRecovery.lastRunId/lastRunAt/needsAttention/waiting`，每条补充消息视图给出最近一次 `recovery` 标注与 `lastDelivery`；侧栏摘要给出 `deliveryAttentionCount`。`needs_attention` 结论还会按票 11 的通知分级生成一条待处理 `failure` 通知（`kind='delivery-recovery'`，同任务同类型窗口内合并），因此换会话恢复包的 `notifications` 能直接看到「投递恢复需要人工核查」。

**明确不承诺**：
- 不承诺外部副作用「恰好执行一次」。恢复依赖宿主日志证据；证据缺失时停在 `needs_attention` 等人工决定。
- 宿主日志里出现请求 ≠ 模型已处理：`admitted`/`seen` 不会被推断成 `processed`，除非出现 `followup-ack` 回执。
- 恢复不创建任务、不新建会话、不改写其他任务状态；旧尝试的迟到证据仍只进历史。
- 票 09/12 的分析/审查出站请求未做投递前持久化，不在本恢复范围内（报告 `gaps` 会如实列出这些遗留记录）。

### 实施/集成中断对账与旧报告隔离（票 18）

**触发**：`createService` / `createHostService` 在投递恢复之后自动执行一次 `reconcileExecution({ source: 'startup' })`；也可用服务方法或 `POST /api/central-agent/execution-reconcile` 显式触发（缺省 `source:'manual'`）。同一实例并发调用合并为一次。

**范围**：`state.attempts` 里状态为 `dispatching` / `running` / `processing` / `stopping` 的执行尝试（`analysis` / `implementation` / `review`；复盘旁路不在此票范围），以及 `task.status='integrating'` 的在途集成。停止核实中的任务只读取会话收敛证据，**停止结论仍由票 13 的 `verifyStop` 拥有**（对账不替代）。

**只读核查输入**（端口缺失/宿主不支持时一律按「无法核查」处理，不猜测）：

| 核查项 | 端口 | 缺失/失败时 |
| --- | --- | --- |
| 会话是否存活、是否仍在跑回合、队列/待处理输入 | `gateway.inspectSession` | 无法判定 → `needs_attention`（`session-inspection-unavailable`） |
| 回合是否结束、最后 assistant 文本 | `gateway.inspectDelivery`（复用票 17 的只读端口） | 缺少回合证据 → 不宣称回合结束 |
| 后台任务/子会话是否收敛 | `gateway.inspectBackground` | 不宣称已收敛；仍在运行 → `waiting`（`background-running`） |
| worktree 是否存在、分支/提交是否相对基线变化 | `git.inspect` + `git.summarizeChanges` | 缺口写入报告 `gaps`，报告里如实标注 `ports.git=false` |
| 目标分支是否已合入来源分支 | `git.inspectMerge`（只读 `rev-parse` / `merge-base --is-ancestor`） | 无法确认 → `needs_attention`（`merge-state-unconfirmable`） |

**判定口径**（`disposition`）：

| 持久事实 / 核查结果 | disposition / code | 动作（写入） |
| --- | --- | --- |
| 会话仍存活且仍在运行回合，或后台任务仍在运行 | `waiting` / `session-turn-running`、`background-running`、`queued-input-pending` | 只标注尝试 `reconciliation`；不改任务状态、不取消、不重派 |
| 宿主日志确认回合已结束且有 assistant 文本，尝试是当前有效代次 | `resumed` / `turn-report-consumed` | 用既有回合处理续接一次（报告/审查/返工由原协调器决定），**不重投原提示**；失败则 `needs_attention`（`turn-report-not-consumed`） |
| 会话已不存在且没有回合结束证据 | `needs_attention` / `execution-interrupted` | 关闭尝试为 `failed`、任务进入 `needs_attention`（`attention.source='reconciliation'`），记录 worktree/提交只读证据；不自动重试/不重建会话 |
| 尝试 `dispatching` 且会话身份未落盘或请求未到达 | `needs_attention` / `session-binding-missing`、`dispatch-interrupted` | 不重建会话、不重放提示；显式对账会跳过 `dispatching`（避免与进行中的派发竞争） |
| 崩溃在回合处理中（`processing`）或空闲但无法确认回合是否结束 | `needs_attention` / `processing-interrupted`、`turn-state-unconfirmable` | 不重放，交用户核查 |
| 旧停止代次 / 已被同类更新尝试取代 / 任务已终结或已确认停止的残留尝试 | `isolated` / `stale-attempt` | 尝试标 `superseded` + 历史 `stale-attempt-isolated`；之后的迟到回合结束由既有守卫只进历史，**不改任务状态、不触发审查/复盘** |
| 停止核实中（`stopping` / `stop_failed`） | `waiting` / `stop-verification-pending` | 只记录会话收敛证据；停止结果由 `verifyStop` 推进 |
| 集成仍排队（进程内队列已丢失） | `needs_attention` / `integration-not-started` | 确认合并未发生；标记 `integration_failed`，需要用户重新批准动作；不自动重试合并 |
| 集成 `merging`，只读核查确认**未合并** | `needs_attention` / `merge-not-applied` | 标记 `integration_failed` 并保留核查证据；**不自动重试合并** |
| 集成 `merging`，只读核查确认**已合并** | `resumed` / `merge-confirmed-verification-rerun` | 补记合并事实（不重复合并）→ 用注入验证端口**续跑一次**合并后验证 → 通过则 `completed`，失败则 `integration_failed`（`integration-verification-failed`） |
| 集成 `merging`/`verifying`，合并事实已落盘 | `resumed` / `merge-confirmed-verification-rerun`、`integration-completion-finalized` | 只续跑/补记验证与终态，不重复合并；验证已通过时直接补记完成，不重复跑验证 |
| 集成合并结果无法确认 | `needs_attention` / `merge-state-unconfirmable` | 不重复合并，等待用户决定 |
| 跨工作区集成：全部子任务步骤已落盘 | `resumed` / `cross-workspace-integration-completed` | 补记完成，不重复合并 |
| 跨工作区集成：部分步骤已落盘 | `needs_attention` / `cross-workspace-integration-partial` | 标记部分失败并保留逐子任务证据，不宣称完成、不擅自回滚（契约 §11） |
| 跨工作区集成：合并途中且无法只读确认首个目标分支 | `needs_attention` / `cross-workspace-merge-unverified` | 标记部分成功/需人工，不自动继续合并 |
| 复盘等后台旁路尝试 | `skipped` / `attempt-kind-out-of-scope` | 明确不在本票范围 |
| 尝试引用的任务不存在 | `needs_attention` / `task-missing` | 只进报告 `gaps`，不改其他记录 |

**不重放保证**：对账代码没有 `merge` / `commit` / `ensureWorktree` / `createSession` / `prompt` 写路径。合并只可能因「已确认发生」补记事实并续跑验证；提交/文件副作用只通过只读 `git diff` 与 `HEAD` 比对记录，不产生新提交；会话不重建、提示不重投。

**对账报告**（`state.reconciliation.latest`；`getExecutionReconciliationReport()` / `GET /api/central-agent/execution-reconciliation`）：

```json
{
  "version": 1, "id": "reconciliation-…", "source": "startup",
  "startedAt": "…", "finishedAt": "…",
  "counts": { "inspected": 1, "verified": 0, "resumed": 0, "waiting": 0,
              "needsAttention": 1, "isolated": 0, "skipped": 0 },
  "ports": { "sessionInspection": true, "deliveryInspection": true,
             "backgroundInspection": true, "git": true, "mergeInspection": true },
  "entries": [{
    "taskId": "task-1", "attemptId": "attempt-2", "kind": "implementation",
    "previousStatus": "running", "disposition": "needs_attention",
    "code": "execution-interrupted",
    "detail": "宿主会话已不存在且没有回合结束证据：执行被中断；…",
    "evidence": { "sessionAlive": false, "delivery": { "turnCompleted": false },
                  "worktree": { "headCommit": "…", "commitChanged": true } }
  }],
  "gaps": []
}
```

任务视图给出 `executionReconciliation.lastRunId/lastRunAt/needsAttention/statements`，每条尝试带 `reconciliation` 标注（结论与代码，完整依据在报告里）；侧栏摘要给出 `executionReconciliationAttentionCount`。`needs_attention` 结论按票 11 的通知分级生成待处理 `decision` 通知（`kind='execution-reconciliation'`，同任务窗口内合并）。恢复包新增 `reconciliation` 段（最近一次对账需人工项/隔离项/端口可用性）与 `capabilities.crashReconciliation=true`，任务索引带 `reconciliation.needsAttention` 与 `reconciliation.codes`。

**明确不承诺 / 边界**：
- 不承诺外部副作用「恰好执行一次」：合并/提交是否发生只以只读宿主/git 证据判定；证据缺失一律 `needs_attention`，不猜测。
- 「回合已结束但报告未落盘」只按宿主日志里的 assistant 文本续交给既有处理；文本不可解析时进入 `needs_attention`，不从部分证据重建报告。
- 显式对账（`source:'manual'`）不处理 `dispatching` 尝试（可能与仍在进行的派发竞争）；重启对账（`source:'startup'`）才处理崩溃残留。
- 跨工作区**部分子任务实施/审查**的中断不做状态机续跑：只读核查后交用户决定（失败子任务重试仍属后续票），避免与票 20 的逐子任务状态机冲突。
- 复盘（票 22）旁路会话的崩溃不接管（`skipped`），避免改变复盘语义。

### 报告契约

执行会话最后一条消息需包含 JSON 代码块：

```json
{
  "kind": "analysis",
  "summary": "不超过 200 字的结论摘要",
  "findings": ["关键发现"],
  "evidence": [
    {"path": "相对工作区的路径", "lineStart": 1, "lineEnd": 20, "quote": "短引用"}
  ]
}
```

实施会话需输出（票 14；作为执行自报，供独立审查核对）：

```json
{
  "kind": "implementation",
  "summary": "不超过 200 字的改动摘要",
  "changes": [{"path": "相对任务工作区的路径", "note": "改动说明（可选）"}],
  "verification": [{"command": "验证命令", "result": "结果摘要", "outputRef": "输出引用（可选）"}],
  "unverified": ["没能验证的项"]
}
```

审查会话需输出：

```json
{
  "kind": "review",
  "verdict": "passed 或 blocked",
  "summary": "审查结论",
  "blocking": [{"issue": "阻断问题", "evidence": ["相关路径"]}],
  "scopeExpansion": false,
  "unverified": ["没能核实的项"]
}
```

`verdict:passed` 与 `blocking` 非空同时出现视为不一致（`review-verdict-inconsistent`），不解释为通过；审查报告声称写入视为边界违例。

证据引用只接受工作区相对路径（拒绝绝对路径与 `..` 逃逸），行号必须为正整数且区间不倒置。是否存在由独立审查会话核对（本票在测试里用 fake 审查会话验证记录与展示，不声称真实文件核对已通过）。

执行会话在处理用户补充后，需要在输出中附带回执（`processed` 的唯一证据）：

```json
{ "kind": "followup-ack", "handled": ["messageId"] }
```

执行会话需要用户确认时，输出提问（中枢呈现为待回答问题，保持尝试运行）：

```json
{ "kind": "question", "question": "需要用户回答的问题", "options": ["可选项（可选）"] }
```

回执 / 提问与正式分析报告可以出现在同一回合；只有分析报告会结束分析与派发审查，只有回执的回合保持尝试运行等待后续回合。

## 方案批准与实施准入（票 12）

### 批准记录

`approvePlan` 至少绑定：`taskId`、`planVersion`（来自当前分析报告）、`workspaces`、`scopeSummary`、真实用户动作来源 `actionId`。拒绝规则（错误码即契约）：

| 情形 | 错误码 | HTTP |
| --- | --- | --- |
| 任务不在 `reviewed` / 已批准 | `task-not-approvable` / `task-already-approved` | 409 |
| 没有可批准方案（无分析报告） | `plan-not-ready` | 409 |
| 批准的计划版本不是当前版本（过期版本） | `approval-plan-version-mismatch` | 409 |
| 来源缺失、未注册、跨任务复用或解析失败 | `approval-source-untrusted` | 403 |
| 批准工作区集合超出任务工作区 | `approval-workspace-out-of-scope` | 403 |

批准后任务进入 `approved`，**不调用 git、不创建 worktree、不创建实施会话**。

### 进入实施（`startImplementation`）

只有当任务处于 `approved` 且存在生效批准时才继续，按固定顺序执行：

1. 批准校验：来源可信 → 计划版本未过期 → 请求版本一致 → 工作区在集合内 → 范围摘要一致。任一不满足即拒绝，不触碰 git。
2. `git.inspect(workspace)`：确认仓库身份（根目录与已批准工作区一致）、当前分支、基线提交、未提交修改。非 Git（或不是仓库根）→ 422 `workspace-not-git` / `workspace-not-git-root`，任务保持 `approved`，仍可继续只读分析；**不以原目录直接修改作为回退**。
3. 脏基线：若存在未提交修改且未提供 `baselinePolicy`，只记录 `task.baseline.pending` 并返回 `baseline_confirmation_required`；**不自动 stash / commit / copy**。用户可选 `head-only`（保留原工作区未提交修改，以 HEAD 为基线继续）或 `cancel`（放弃本次开始）。
4. 通过 `git.ensureWorktree` 创建或复用任务 worktree 与分支（`central-agent/<taskId>`，分支由 `git worktree add -b` 创建）。已有同路径 worktree 则复用（`created:false, reused:true`），不重复创建。
5. 创建**新的受限实施会话**：cwd 只能是任务 worktree，`sandboxMode:'workspace-write'`；宿主未确认模式生效时 fail closed（不投递），任务进入 `needs_attention`。
6. 记录 `task.worktree`（只有 git 成功后才写）、`task.implementation`、以及分析会话 → 实施会话的 `handoff`（原因、双方 attempt/session 绑定、批准与计划版本引用）。任务身份、批准、报告与证据引用都不变。

失败诚实性：`worktree-add` 失败只写 `worktree-create-failed` 到尝试与 `needs_attention`，不写「已创建」；worktree 已真实创建但会话创建失败时，如实保留 worktree 事实，但不写 `implementation` 与 handoff。

## 停止任务并核实（票 13）

停止不是「请求一发出就完成」，而是三步固定顺序：

```
用户 stop
  │
  ├─1─ 原子写事务：stopEpoch += 1；task.status = stopping；task.stop = {status:'stopping', fence:true}
  │     活动尝试标记 stopping；此后任何分析/补充/实施/审查派发 → 409（栅栏错误码）
  │
  ├─2─ 取消与处置：cancel 活动会话（accepted 只记“取消已请求”）
  │     ├─ 宿主队列 pending 输入：能移除的 remove，移除不了的消息标 superseded
  │     ├─ 待处理宿主请求（approval/question）：如实记为待收敛问题
  │     └─ 后台任务/子会话：kill 该会话拥有的运行中 job、interrupt 运行中子会话，再复检
  │
  └─3─ 核实后落结果（每次都重复 2 并重新核查）：
        stopped      有停止证据（会话不在运行、队列空、后台/子会话无运行项）
        stopping     仍在收敛（宿主仍 running / 残留输入 / 后台未收敛 / 宿主能力不可核查）
        stop_failed  无法确认（取消被拒、状态读取失败、核实能力缺失）
```

三种结果都是**派发栅栏**；`stopping` 用 `verifyStop(taskId)` 再次核实，`stop_failed` 也允许重试核实或重新 stop（都不得继续派发同一任务）。`stopped` 幂等。任何情况下停止不会把任务显示为 `completed`。

### 派发栅栏错误码

| 任务停止状态 | 拒绝新派发时的错误码 | HTTP |
| --- | --- | --- |
| `stopping` | `task-stopping` | 409 |
| `stopped` | `task-stopped` | 409 |
| `stop_failed` | `task-stop-failed` | 409 |

错误体带 `details: { taskId, status, stopStatus, stopEpoch, action }`。`action` 区分 `analysis` / `followup` / `approve-plan` / `start-implementation` 等。栅栏同时覆盖：`submit({taskId})`、`addFollowup`、`approvePlan`、`startImplementation`、实施审查与自动返工派发（票 14）、投递恢复重投（票 17 把停止任务列入 `gaps` 不重投）；停止后落地的迟到回合报告只进 `history`（`late-report-after-stop`），不写报告、不派发审查；派发在途时落到停止后的请求会被取消并把尝试标为 `stopped`（历史 `dispatch-aborted-by-stop`）。

### 停止结果与证据

- `task.stop` 记录：`stopEpoch`、`status`、`fence`、`previousStatus`、`attemptId`、`reason`、`requestedBy`、`requestedAt`、`cancel[]`、`residual`、`verification`、`effects`、`notifiedAt`、`resume*`。
- `cancel[]` 每项：`attemptId`、`sessionId`、`kind`、`requested`、`accepted`、`code`、`message`、`at`。`accepted:true` 只表示取消已请求。
- `residual.inputs[]`：宿主队列项的处置（`removed` / `superseded` + 原因），以及 `supersededMessageIds`。
- `residual.background`：本次核查到的 `jobs` / `subagents` 终态、`killed` / `interrupted`、宿主能力 `unsupported` 标记。
- `verification.evidence.sessions[]`：每个会话的 `running`、`queueRemaining`、`pendingInput`、是否 `cold`；`verification.issues[]` 带 `code` 与 `severity`（`fatal` → `stop_failed`，`residual` → `stopping`）。
- `stop_failed` 时任务还会进入 `needs_attention`，`attention.code='stop-failed'`，附带原因摘要。

### 不自动回滚与影响报告

停止**不调用 git、不 stash/commit/revert、不删 worktree**，`task.stop.effects.rollback='not-performed'`。`effects` 只报告停止时已由中枢记录的事实：`worktree`（路径/分支/基线/是否新建）、`implementation`（attempt/session/沙箱/状态）、`baseline`（是否脏、变更数、处理策略）、`implementationReview`（票 14 已记录的执行自报改动路径、客观差异文件数与未验证项计数）、handoff 次数与消息投递计数。执行会话内部的文件改动与外部副作用不在本票核查范围（票 18），`effects.externalEffects.unverified=true` 并说明原因。

### 恢复（resume）

- 恢复只清除停止栅栏：`task.stop.status='resumed'`、`fence=false`；**`stopEpoch` 不变**，已有批准、方案、报告与证据不变。
- 仍在 `stopping`（执行未被终止）：任务/尝试恢复到停止前状态，可继续原尝试。
- 已确认 `stopped` / `stop_failed`：原执行尝试已终止，不复活；任务进入 `needs_attention`（`resume-after-stopped-attempt`），等待用户决定后续动作（同一任务重新派发能力属后续票据）。
- 恢复后旧代次的迟到报告仍不会改任务状态（尝试 `stopEpoch` 与任务代次的比较）。

### 宿主停止端口（`src/host-gateway.js`）

| 网关方法 | 宿主映射 | 语义 |
| --- | --- | --- |
| `cancelSession({sessionId})` | `sessionController.cancel` | `accepted` 只表示取消已请求；`session/not-found`=无活动 Agent；`session/agent-busy`=子 agent ownership 拒绝 |
| `inspectSession({sessionId})` | `sessionController.state` | `active/running/queue[{itemId,rpcId,placement}]/pendingInput`；`active:false` 冷会话如实返回 |
| `removePendingInput({sessionId,itemId})` | `sessionController.updateQueue(action:remove)` | 只能移除仍 pending 的项；已消费返回 `session/queue-item-not-found` |
| `waitForSessionIdle({sessionId,timeoutMs})` | `sessionController.wait` | 可选加速收敛；超时不是停止证据 |
| `inspectBackground({sessionId})` | `ctx.jobs.list(owner)` + `ctx.subagents.listDescendants(root)` | 只报告该会话拥有的运行中后台任务与运行中子会话；缺服务时 `supported=false` |
| `cancelBackground({sessionId})` | `ctx.jobs.kill` + `ctx.subagents.interrupt` | 只处置核查到的运行项，失败项如实返回 |

## 实施结果的独立审查与自动返工（票 14）

### 触发与输入

实施会话回合结束（`onSessionTurnEnd(实施 sessionId, ...)`）且原因为 `completed` 时：

1. 解析执行会话输出中的**实施报告**（`kind:'implementation'`），记录为 `selfReport`。解析失败时不伪造成功：`selfReport.status='unstructured'`，仍继续审查。
2. 协调层通过 git 端口的只读 `summarizeChanges({ repoPath, worktreePath, baseCommit })` 读取**实际差异**（已跟踪改动 + 未跟踪文件、`git diff --stat` 摘要），记录为 `objectiveVerification`。端口缺失或读取失败时记录 `status:'unavailable'` 与错误码，并列入未验证项，不静默当作已通过。
3. 生成独立的未验证项列表（`unverifiedItems`）：执行者自报的验证结果（协调层未独立复跑）、执行者声明的未验证项、读取不到的实际差异、审查者声明未能核实的项。审查未完成时视图另标 `review-pending`。
4. 创建**执行会话之外的新审查会话**：cwd 为任务 worktree，`sandboxMode:'read-only'`，提示词只带任务、批准范围、基线与上述摘要/证据引用，不带完整转录。宿主无法确认只读生效时 fail closed。

### 审查结论与决策

- 审查只能输出 `passed` 或 `blocked`，`blocking[]` 带问题与相对路径证据；可选 `scopeExpansion:true` 表示需要扩大批准范围/新增工作区；可选 `unverified[]` 表示审查者自己没能核实的项。
- `passed`：记录 `reviews`（`phase:'implementation'`、轮次、结论、证据摘要），任务进入 `reviewed`。
- `blocked` 且在原批准范围内：自动把阻断项交回**原实施会话**（同一 `sessionId`、同一 worktree、同一批准）返工一轮；不新建会话、不换工作区、不扩大批准。返工提示词要求只在原范围修复，无法在范围内修复时提问而不是自行扩权。
- 返工回合结束后再次记录自报/实际差异/未验证项，并派发**新的**独立审查会话（第二轮）。
- 第二轮仍 `blocked`、或首轮审查即要求 `scopeExpansion`：任务转 `needs_attention`，`attention.code` 为 `rework-exhausted` / `review-scope-expansion-required`，不再自动派发，等待用户决定。
- 完整转录不进入中枢：自报只保存摘要、改动路径、验证引用与声明；实际差异只保存文件清单与摘要；审查只保存结论、阻断项与证据引用。
- 并发/重复的审查结论只处理一次（原子认领）；旧尝试的迟到审查结论只入 `history`，不改变当前状态。
- 关键事件接入票 11 通知：实施审查通过 → `delivery`（`implementation-review-passed`）；返工用尽/需扩权 → `decision`（`rework-exhausted` / `review-scope-expansion-required`）；审查写入违例与派发失败 → `failure`；同任务同类型在合并窗口内合并。

### 审查不得修改实现代码

- 审查尝试固定 `read-only`；`assertAction` 对审查尝试上的 `write/edit/commit/merge/create-worktree/...` 等实施类动作抛 403 `read-only-violation`（不依赖提示词自律）。
- 审查报告若声称产生写入（`writes:true` / `changedFiles` 等 / `kind:'implementation'`），判为 `review-write-violation`：任务进入 `needs_attention`，不记录为审查通过，也不自动返工。

### 任务视图字段（实施审查，票 14）

`getTask()` 在实施阶段额外返回：

| 字段 | 含义 |
| --- | --- |
| `selfReport` | 最近一轮执行自报（状态、摘要、改动、验证引用、执行者声明的未验证项） |
| `objectiveVerification` | 协调层读取的实际差异（来源、基线、HEAD、文件清单、diff 摘要；不可用时带错误码） |
| `review` / `reviews` | 最近/全部独立审查结论（含 `phase`、`round`、`blocking`、`scopeExpansion`、`unverified`） |
| `unverifiedItems` | 未验证项；审查未完成时含 `review-pending` |
| `implementationReview` | 审查轮次总览：`round` / `maxReworks` / `status` / `rounds[]` / `rework` |
| `rework` | 自动返工轮次、原实施会话、阻断问题与派发时间 |

错误码：403 `read-only-violation`；409 `task-not-reviewable`（票 15 起代码任务验收进入 `accepted`，不直接完成，见下节）；`attention.code` 见 `rework-exhausted` / `review-scope-expansion-required` / `review-write-violation` / `review-unstructured` / `change-inspector-missing` 等。

## 只读边界（分层）

1. **意图**：`submit` 只接受 `intent: 'analysis'`；实施类意图在协调层被 422 `implementation-not-supported` 拒绝（实施只能走「分析 → 审查 → 批准 → startImplementation」，不能通过提交描述直接开工）。
2. **宿主模式**：创建执行/审查会话时都显式传 `sandboxMode: 'read-only'`；实施会话显式传 `workspace-write` 且 cwd 必须是任务 worktree。真实适配器写入 `sandbox/mode` 并核对回读值。
3. **fail closed**：宿主没有可附加 Session 或无法回读 sandbox 模式时 `readOnlyEnforced:false`，服务记录 `needs_attention` 且**不投递任何请求**（分析、审查、实施同样处理）。
4. **动作拒绝**：`assertAction` 在只读尝试与实施审查尝试上拒绝 `write/edit/commit/merge/create-worktree/...` 等实施类动作（403），不产生宿主副作用；实施/返工尝试（`workspace-write`）允许写。
5. **结果校验**：分析报告若声称 `changedFiles` / `writes:true` / `kind:implementation`，判为 `read-only-violation`，不进入正式报告、不派发审查；实施审查报告若声称写入，判为 `review-write-violation`，不记录为通过。
6. **补充通道不扩权**：补充只是文本输入，复用原执行会话与原有 sandbox；不会因补充内容创建实施会话或提升权限。
7. **批准来源**：批准只认宿主记录的用户动作（注入 `userActionResolver`）；提示词、聊天摘要与模型输出不是许可。
8. **提示词**：只说明任务、批准范围与输出格式，不作为权限边界。

## 验收与串行集成（票 15）

### 验收（`acceptResult` / `POST /api/central-agent/accept`）

- 只有 `reviewed` 状态可以验收；`task-not-reviewable`（409）用于其他状态。
- **纯分析任务**：验收即 `completed`（保持票 09 行为），同时写入 `task.acceptance`，并产生 `delivery`（`result-accepted`）通知。
- **代码任务**：只记录 `task.acceptance` 并进入 `accepted`，**不完成、不合并**。验收记录绑定：
  `executionAttemptId`（最近一轮 passed 实施审查对应的实施尝试）、`reviewAttemptId`、`reviewId`、`reviewRound`、
  `planVersion`、`approvalId`、`by` / `note` / `acceptedAt`。找不到审查通过证据时拒绝（409 `acceptance-evidence-missing`），不凭状态猜测。
- **验收来源必须是宿主记录的真实用户动作**（`userActionResolver.resolve({kind:'acceptance'})`），与批准来源同级：`actionId` 缺失、resolver 未注入、动作未注册或跨任务复用一律 403 `acceptance-source-untrusted`，且**不写验收事实**（先校验来源，再读任务/写记录）。验收人 `by` 与 `acceptance.source` 由可信动作的 actor/actionId 派生，**不再采信调用方自报的 `by`**；HTTP `POST /accept` 只接受 `actionId`，`by` 字段被忽略。
- 重复验收幂等：已有 `acceptance` 时直接返回任务视图，不改写首次记录、不重复通知（仍先要求可信来源）。

### 单独批准集成（`approveIntegration` / `POST /api/central-agent/integrate`）

校验顺序（任何一步不满足都不合并）：

1. 任务状态必须是 `accepted`（或 `integration_failed` 后的重试），否则 409 `task-not-accepted`；`integrating` 中返回 409 `integration-in-progress`。
2. 请求不得含 `push` / `deploy` / `deleteRemoteBranch` / `force` / `remote`，否则 400 `integration-action-out-of-scope`；`targetBranch` 必填（400 `integration-target-required`），且不能等于任务来源分支（400 `integration-target-invalid`）。
3. 任务必须有 worktree 与来源分支（409 `integration-source-missing`）；仓库路径取 worktree 的 `repoPath`。
4. 集成合并端口（`git.merge`）与验证端口（`integrationVerification`）都必须已注入，否则 500 `integration-ports-missing`（fail closed，不先合并再无法验证）。
5. 批准来源必须是宿主记录的用户动作（`userActionResolver.resolve({kind:'integration-approval'})`），缺失/未注册/跨任务复用一律 403 `approval-source-untrusted`。
6. 通过后写入 `approvals`（`kind:'integration-approval'`，含 `limits` 与 `expiresWhen`），任务进入 `integrating`，按目标键（仓库 + 目标分支）排队执行。

### 串行合并与合并后验证

- 同一目标键上的 `merge + verify` 用进程内串行队列执行：并发批准不会并发合并，先入队的先合并；不同目标可并行。合并与验证成对执行，不交叉。
- 合并端口入参：`{ repoPath, targetBranch, targetCommit, sourceBranch, sourceCommit, worktreePath, taskId, approvalId }`；返回 `{ status: 'merged'|'conflict'|'failed', commit, previousCommit, summary, conflicts }`。只允许本地合并/冲突检测，**不得 push / 部署 / 删除远程分支**。
- 合并成功后以 `verification.verify({ taskId, approvalId, worktree, target, source, merge })` 重新验证；只有显式 `passed:true` / `status:'passed'` 才算通过，无法判定按失败处理。
- 验证通过 → 任务 `completed`、`task.completedAt`、`integration.status='completed'`，产生 `delivery`（`integration-completed`）通知。
- 合并前会重新校验批准未过期：方案版本、验收记录、worktree 来源分支/基线任一变化都按 409 `integration-approval-expired` 处理，不合并。

### 冲突与失败

- 合并冲突 → `integration_failed`，`attention.code='integration-conflict'`；`integration.merge` 保留冲突文件清单；**不进入验证**、不宣称完成。
- 合并失败 → `integration_failed`，`attention.code` 为端口错误码或 `integration-merge-failed`。
- 验证失败 → `integration_failed`，`attention.code='integration-verification-failed'`；`integration.merge` 与 `integration.verification`（含验证证据）都保留；验证执行抛错 → `integration-verification-error`。
- 失败时任务进入 `integration_failed`，产生 `failure` 通知（`kind`=错误码），并在 `history` 记录 `integration-failed`；不自动重试、不自动回滚其他已合入任务（真实 git 端口只撤销**本次**冲突合并）。
- 用户决定后可带**新的可信用户动作**再次 `approveIntegration`：新的批准与运行记录追加到 `integration.runs`，旧失败证据保留；成功后 `attention` 清空。

### 幂等与状态

- 重复验收：只保留首次 `acceptance`。
- 重复集成批准：同一 `actionId` 重放返回当前状态（`already_integrated` / `integration_failed` / `integration_in_progress`），不重复合并；不同 `actionId` 在已完成任务上同样返回 `already_integrated`，不重复合并；不会产生第二条集成批准记录。
- 完成后再请求集成 → `already_integrated`（200，明确状态），不是 409。

### 任务视图字段（验收与集成，票 15）

| 字段 | 含义 |
| --- | --- |
| `acceptance` | 验收记录：绑定任务、执行尝试、审查尝试/结论/轮次、方案版本、批准引用、验收人/备注/时间 |
| `integrationApproval` | 生效的集成批准：目标分支/提交、来源分支/基线、`limits`（push/deploy/deleteRemoteBranch 全 false）、`grantedBy`、`expiresWhen` |
| `integration` | 集成事实：`status`、`target`、`source`、`runs[]`（每次批准的合并/验证/错误）、`evidence`（最近失败证据；成功后清空，历史失败证据仍在 `runs`）、`completedAt` |
| `completedAt` | 完成时间（纯分析验收完成或集成验证通过后） |

### 错误码（票 15）

| 情形 | 错误码 | HTTP |
| --- | --- | --- |
| 验收来源不可信（缺 `actionId` / 未注入 resolver / 动作未注册） | `acceptance-source-untrusted` | 403 |
| 非 `reviewed` 状态验收 | `task-not-reviewable` | 409 |
| 找不到实施审查通过证据 | `acceptance-evidence-missing` | 409 |
| 未验收就申请集成 | `task-not-accepted` | 409 |
| 同任务集成进行中 | `integration-in-progress` | 409 |
| 缺目标分支 / 目标等于来源分支 | `integration-target-required` / `integration-target-invalid` | 400 |
| 缺 worktree / 来源分支 | `integration-source-missing` | 409 |
| 缺合并/验证端口 | `integration-ports-missing` | 500 |
| 集成批准来源不可信 | `approval-source-untrusted` | 403 |
| 越界动作（push/deploy/deleteRemoteBranch/force/remote） | `integration-action-out-of-scope` | 400 |
| 审批后方案/验收/worktree 变化 | `integration-approval-expired` | 409 |
| 真实 git：目标分支未检出 / 目标提交移动 / 目标工作区脏 | `integration-target-not-checked-out` / `integration-target-moved` / `integration-target-dirty` | 409 |
| 集成失败 `attention.code` | `integration-conflict` / `integration-merge-failed` / `integration-verification-failed` / `integration-verification-error` | —（HTTP 请求本身 200，outcome=`integration_failed`） |

## 任务环境安全清理（票 16）

任务完成后清理**任务专属** worktree 与已合并的本地任务分支。清理不是“删目录”，而是先证明条件满足、再经注入的 git 端口删除；任一条件不满足只保留环境并如实报告。

### 触发方式

1. **显式**：`cleanEnvironment(taskId, { preservedRefs?, by?, note? })` / `POST /api/central-agent/cleanup`。幂等，可安全重复调用。
2. **自动**：集成（单任务或跨工作区）验证通过并 `completed` 后，`approveIntegration` 会尝试一次自动清理；**只有注入 `artifacts` 端口时才会尝试**（否则无法程序化证明产物已保存，避免产生无意义保留记录）。自动清理失败不改变集成结果，可再走显式接口。

### 清理条件（全部满足才删除）

| 条件 | 检查依据 | 不满足时 |
| --- | --- | --- |
| 集成验证成功且任务 `completed` | `task.status==='completed'`；单任务 `integration.status==='completed'` 且 `integration.verification.passed===true`；跨工作区逐子任务集成步骤 `completed` 且 `verification.passed===true` | `task-not-completed` / `integration-not-completed` / `integration-verification-not-passed` |
| worktree 无未提交改动 | git 端口 `inspectWorktree` 的 `dirty`/`changes` | `worktree-dirty`（附改动清单） |
| 任务分支无未合并提交 | `merge-base --is-ancestor <branch> <target>`；未合并时列出 `unmergedCommits` | `branch-not-merged` |
| 必要证据/产物已保存到 worktree 之外 | 显式 `preservedRefs` 声明，或注入 `artifacts.verify()` 返回 `{preserved:true, refs[]}`；端口抛错/返回非 preserved 按未保留处理（fail closed） | `evidence-not-preserved`（附端口状态/缺口） |

读取失败（`dirty`/`merged` 为 `null`）按未满足处理：不把“读不到”当成“干净/已合并”。

### 删除动作与部分完成

- 只经注入的 git 端口：`inspectWorktree` → `removeWorktree`（`git worktree remove`，**不加 `--force`**）→ `deleteMergedBranch`（`git branch -d`，**不是 `-D`**）。顺序固定、先检查后删除。
- worktree 删除失败：不继续删分支，单元 `outcome=failed`，`error.code` 如实记录（如 `worktree-remove-failed`）。
- worktree 已删、分支删除失败：单元 `outcome=partial`（`removedWorktree=true, deletedBranch=false`），任务状态 `failed`，**不宣称成功**；可再次显式清理重试。
- 清理结果状态：`cleaned`（全部完成）/ `partially-cleaned`（部分单元完成）/ `preserved`（无删除，条件不满足）/ `failed`（尝试删除但未完成）。

### 安全边界

- **只清理任务记录中的环境**：路径与分支只从 `task.worktree` / 子任务 `execution.worktree` / 集成来源记录读取；API **不接受**调用方传入待删路径、分支或仓库，因此不存在“传任意路径删除”的入口。
- **绝不删除原工作区/仓库根**：worktree 路径等于任务工作区、覆盖工作区或 `repoPath` 时拒绝（`worktree-path-unsafe`）。
- **绝不删除目标分支**：任务分支等于集成目标分支时拒绝（`branch-is-target`）。
- **绝不清理其他任务环境**：路径或分支同时登记在其他任务名下时拒绝（`worktree-not-owned` / `branch-not-owned`）；只接受 `central-agent/` 前缀的本地任务分支（`branch-not-task-branch`）。
- **绝不操作远程**：清理端口只执行本地 `git worktree remove` / `git branch -d`，没有 push / fetch / 删除远程分支的代码路径；也不 force、不 stash、不自动 commit。
- **幂等**：已 `cleaned` 的任务再次调用返回 `already-cleaned`，不会重复执行删除；并发调用以先落盘的第一份事实为准。

### 跨工作区

总任务逐子任务（每个 worktree/分支）分别检查与清理，逐单元记录 outcome 与保留原因：

- 全部满足 → 总任务 `cleaned`，逐个删除子任务 worktree 与已合并分支；
- 部分子任务不满足 → 只保留该子任务环境，其余可清理，总任务 `partially-cleaned`（不冒充完成）；不满足的子任务修好后可再次显式清理；
- 任务级条件（未完成/验证未通过）不满足 → 所有子任务环境都保留。

### 记录、查询与通知

- 任务事实 `task.cleanup`：`version` / `status` / `scope`（`task` / `cross-workspace`）/ `targetBranch` / `requestedAt` / `cleanedAt` / `units[]`（子任务、工作区、worktree 路径/分支/仓库、outcome、是否删除 worktree/分支、保留原因与依据、证据引用、错误）/ `preservedReasons[]` / `evidence {preservedRefs, artifacts[]}` / `counts`。
- 任务视图与侧栏摘要：`getTask().cleanup`、`listTasks()[].cleanupStatus`。
- 恢复包：`capabilities.cleanup=true`；任务索引带 `cleanup`；顶层 `cleanups[]` 汇总**含已完成任务**的清理状态、保留原因、逐单元检查结果与 `evidenceRefs`、`needsAttention`；`summary.cleanups` / `summary.cleanupAttention`。
- 关键事件通知（复用票 11）：完成 `delivery/cleanup-completed`、保留 `decision/cleanup-preserved`、部分完成 `decision/cleanup-partial`、失败 `failure/cleanup-failed`。
- `history` 追加 `environment-cleanup` 记录。

### 结果与错误码（票 16）

| 情形 | 结果/错误码 | HTTP |
| --- | --- | --- |
| 条件满足并完成删除 | `outcome='cleaned'` | 200 |
| 条件不满足（保留环境） | `outcome='preserved'`，`cleanup.preservedReasons[].code` 为 `task-not-completed` / `integration-not-completed` / `integration-verification-not-passed` / `worktree-dirty` / `branch-not-merged` / `evidence-not-preserved` / `worktree-path-unsafe` / `worktree-not-owned` / `branch-not-owned` / `branch-is-target` / `branch-not-task-branch` / `integration-target-branch-missing` / `worktree-record-missing` / `worktree-check-failed` 等 | 200 |
| 部分子任务清理完成 | `outcome='partially-cleaned'` | 200 |
| 尝试删除但未完成 | `outcome='failed'`，逐单元 `error.code` 为 `worktree-remove-failed` / `branch-delete-failed` 等 | 200 |
| 已完成清理重复调用 | `outcome='already-cleaned'` | 200 |
| 无 worktree 可清理（如纯分析任务） | `outcome='not-applicable'` | 200 |
| 缺清理 git 端口 | `cleanup-ports-missing` | 500 |
| `preservedRefs` 形状非法 | `preserved-refs-invalid` | 400 |
| 未知任务 | `task-not-found` | 404 |

### 明确未实现 / 降级（票 16）

- **自动清理默认不可用**：真实宿主未注入 `artifacts` 端口时，自动触发会跳过（`skipped: artifacts-port-missing`），必须由调用方显式调用清理并声明 `preservedRefs`。这是刻意的 fail-closed 降级，避免“没证据也自动删”。
- **不做崩溃对账**（属票 18）：进程在删除中途崩溃后不会自动补删或核对；下次显式清理会基于 git 实际状态继续（已不在的 worktree/分支按 `already-cleaned` 处理）。
- **不做失败子任务重试**：`partially-cleaned` / `preserved` 只提供再次显式清理的入口，不自动重试、不自动修改 worktree。
- **票 16 不新增清理界面**：票 26 面板只放已实现的清理路由；条件不满足时服务端返回 `preserved` 并保留环境，面板显示缺口而不是“一键清干净”的假按钮。
- **prune 与目录残留**：只删除 git 注册的 worktree；未注册的残留目录不执行目录级 `rm`（避免越界删除），也不主动 `git worktree prune`。
- **没有真实宿主 artifacts 端口**：本包未定义产物归档格式/位置；`preservedRefs` 是调用方对“已保存到清理之外”的显式声明，本包不验证引用内容是否存在。

## 跨工作区分析与统一方案（票 19）

一个需求覆盖多个工作区时，中枢不把多个工作区塞进一个会话，也不要求用户拆成多次任务：

1. **总任务 + 子任务**：`submit({ workspaces: [wsA, wsB, ...] })`（2 个及以上不同工作区）创建 `kind:'cross-workspace'` 总任务，每个工作区一个子任务；子任务记录 `subtask_id`、工作区、自己的分析尝试与会话。单工作区提交仍走既有单任务流程，不生成总任务。
2. **并行分析**：所有子任务并行派发独立只读会话（`sandboxMode:'read-only'`，cwd 各自工作区）。每个子任务按自己的工作区独立构建知识背景包（票 21）。一个子任务派发失败只记录在该子任务上，不阻塞其他子任务；全部失败时总任务 `needs_attention`。子任务尝试同时挂在总任务的尝试链（`task.attemptIds`）上：停止（票 13）会取消并核查每个子任务会话，停止后的迟到子任务报告只进历史，不恢复任务状态、不汇总方案。
3. **协调层共享而非转录复制**：子任务报告在标准分析字段之外可声明 `interfaces`（接口约定）、`dependsOn`（依赖的其他工作区/子任务）、`modifications`（预计修改的相对路径）、`acceptance`（验收条件）。这些结构化事实进入协调层；完整转录、命令日志不进入中枢。
4. **统一方案**：全部子任务到达终态（`reported` / `failed` / `blocked`）后自动汇总一次统一方案，登记为新的方案版本（`plan-1`），持久化在 `task.unifiedPlan`，并把版本/覆盖集合/子任务写入 `task.plan` 供批准绑定。汇总为纯函数（`src/plan-aggregation.js`），不推断缺失结论。
5. **范围绑定与批准**：批准从 `plan_ready` 进入；缺省绑定统一方案覆盖的整个工作区集合与已报告子任务（`subtaskIds`）；显式 `workspaces` 只能缩小到子集，**集合外工作区一律 403 `approval-workspace-out-of-scope`**，需另行批准。方案不完整（存在失败/阻断/越界依赖/成环）时 409 `plan-incomplete`。
6. **执行入口（票 20）**：本票只到 `approved`。跨工作区实施、独立审查、联调、验收与串行集成由票 20 接管：显式 `startImplementation` 按批准逐子任务创建 worktree 与实施会话，详见下一节。

### 子任务报告契约（在标准分析报告之上追加）

```json
{
  "kind": "analysis",
  "summary": "本工作区结论摘要",
  "findings": ["关键发现"],
  "evidence": [{"path": "src/index.js", "lineStart": 1, "lineEnd": 20}],
  "interfaces": [{"name": "ApiClient", "description": "对外暴露的接口约定"}],
  "dependsOn": ["另一个工作区的绝对路径或子任务标识"],
  "modifications": ["预计修改的本工作区相对路径"],
  "acceptance": ["本工作区改动的验收条件"]
}
```

额外字段做形状与边界校验：`modifications` 只接受工作区相对路径（拒绝绝对路径与 `..` 逃逸）；`dependsOn` 只能指向总任务覆盖的工作区或已有子任务；不合法的整份子任务报告判为 `subtask-report-invalid`，该子任务失败而不猜测补齐。

### 统一方案字段（`getTask().unifiedPlan`）

| 字段 | 内容 |
| --- | --- |
| `version` / `sequence` / `builtAt` | 方案版本（与 `task.plan.version` 一致）、单调序号、汇总时间 |
| `status` / `complete` | `complete` / `incomplete`（有失败/阻断子任务）/ `blocked`（越界依赖、依赖成环、只读违例等结构性问题） |
| `workspaces` | 统一方案覆盖的工作区集合（来自总任务，**不会**自动扩大） |
| `subtasks[]` | 每工作区：`subtaskId`、`workspace`、`status`、`reportId`、`summary`、`modifications`（修改范围）、`acceptance`（验收条件）、`interfaces`、`dependsOn`、`evidenceRefs` |
| `interfaces[]` | 经协调层汇总的接口约定：`subtaskId`、`workspace`、`name`、`description` |
| `dependencies[]` / `dependencyOrder[]` | 依赖边（`from` 依赖 `to`，`reason` 为原始声明）与拓扑顺序（被依赖者在前；成环时为空） |
| `evidenceRefs[]` | 子任务报告的证据引用：`subtaskId`、`reportId`、相对路径、行号；**不含**短引用/报告正文/会话转录 |
| `gaps[]` / `decisions[]` | 记录缺口（`report-missing` / `dependency-out-of-scope` / `dependency-self` / `dependency-cycle`）与待决策项（`subtask-failed` / `subtask-blocked` / `dependency-*`） |
| `summary` | 覆盖工作区数量、已汇总子任务数、依赖顺序与状态的一句话摘要 |

### 总任务视图与恢复

- `getTask(masterId)` 额外返回：`kind`、`workspaces`（覆盖集合路径）、`subtasks[]`（子任务状态/会话/摘要/失败事实）、`unifiedPlan`、`pendingDecisions`、`plan.version`。`task.reports` 为空（不保存子任务报告副本，报告在 `state.reports` 里按 `subtaskId` 归属）。
- `listTasks()` 摘要额外给出 `kind`、`workspaceCount`、`subtaskCount`、`subtaskStatusCounts`、`unifiedPlanStatus`。
- 恢复包（票 11）：总任务按 `plan_ready` / `plan_incomplete` 进入 `pendingDecisions`（`plan-approval` / `plan-incomplete`），`undeliveredResults` 给出统一方案摘要；不复制子任务转录。

### 明确未实现 / 降级（票 19）

- **子任务独立审查（分析阶段）**：本票只要求各工作区独立**分析**会话；子任务分析报告没有像单任务那样再派发独立分析审查会话（分析结论直接进入统一方案）。单任务的分析 → 审查闭环不变；执行阶段的独立审查由票 20 提供。
- **子任务之间实时共享接口**：接口约定在统一方案汇总时合并；分析进行中不向仍运行的兄弟会话推送新接口（并行派发时也没有先验接口可推送）。跨会话实时协作仍未实现（票 20 只覆盖执行阶段）。
- **失败子任务重试**：没有重试/补派入口；失败/阻断后总任务停在 `plan_incomplete` 等用户决定（票 18 只做只读对账与部分成功标记，不实现失败子任务重试；票 20 执行阶段的失败同样不自动重试）。
- **子任务提问与补充**：子任务会话若输出提问或补充回执，按「无结构化分析报告」判失败；`addFollowup` 不投递到子任务会话（补充通道仍只服务单任务分析尝试）。
- **依赖声明语义**：`dependsOn` 只做工作区/子任务标识匹配与拓扑排序，不解析接口兼容性，也不验证依赖是否真的被实现；跨区联调按票 20 的验证端口汇总，但不解析依赖语义。
- **知识背景**：每个子任务按自己的工作区构建背景包；总任务视图不重复汇总知识正文，仅子任务视图给出 `knowledgeStatus`。

## 跨工作区实施、独立审查、联调与串行集成（票 20）

统一方案获批后，跨工作区执行仍需要一个显式「开始修改」动作；一次批准覆盖统一方案里已列明的全部工作区与子任务，执行阶段不再逐个子任务找用户确认，但也**不允许越界**。

1. **进入实施（`startImplementation`）**：要求任务 `approved`、统一方案 `complete`、批准版本未过期。按批准列明的子任务逐个确认仓库身份/分支/基线提交/未提交修改（只读 `git.inspect`）；任一工作区非 Git、不是仓库根或缺基线提交则整批拒绝。脏基线且未选择 `baselinePolicy` 时只记录 `baselines[]` 并返回 `baseline_confirmation_required`（不创建 worktree）；`cancel` 返回 `implementation_cancelled`。确认后为**每个子任务**规划并创建/复用独立 worktree 与分支（`central-agent/<taskId>-<subtaskId>`），再并发创建 `workspace-write` 实施会话并投递实施提示（只带批准范围、子任务修改/验收条件与统一方案证据引用，不带完整转录）。
2. **范围约束**：`workspaces` / `subtaskIds` 只能缩小到批准列明的集合；新增工作区 403 `approval-workspace-out-of-scope`，追加未批准子任务 403 `approval-subtask-out-of-scope`，扩大范围摘要 403 `approval-scope-expanded`；未批准 409 `approval-required`，方案不完整 409 `plan-incomplete`，已进入实施 409 `already-implementing`。
3. **并行实施、子任务独立审查**：每个子任务在自己的 worktree 内实施；实施回合结束后协调层记录执行自报、读取实际差异与未验证项，派发**该子任务专属**的独立只读审查会话（cwd = 该子任务 worktree）。审查 `passed` 后子任务 `reviewed`；`blocked` 且在原批准范围内自动交回**原实施会话**返工一轮并复审；第二轮仍阻断或要求扩大范围 → 子任务 `needs_attention`。
4. **联调汇总**：全部子任务审查通过后，协调层把各子任务的工作区、worktree/分支、实施尝试、审查轮次与结论交给注入的 `verification` 端口（与票 15 集成验证共用），验证通过才把总任务推进到 `reviewed`。缺端口 → `needs_attention`（`joint-verification-unavailable`）；验证不通过 → `needs_attention`（`joint-verification-failed`）并保留验证证据。
5. **用户验收**：`acceptResult` 只记录验收事实并进入 `accepted`，额外绑定 `subtaskEvidence[]`（每个子任务的实施尝试、审查尝试/结论/轮次、worktree）与 `jointVerification`；缺联调证据 409 `task-not-reviewable`（`details.reason='joint-verification-missing'`）。验收**不构成集成许可**。
6. **单独集成批准 + 串行合并**：`approveIntegration({ targetBranch, targetCommit?, actionId })` 在验收后单独批准，绑定验收、方案版本、**逐子任务来源分支**与可信用户动作；按「仓库 + 目标分支」串行（与单任务集成共享 `integrationQueue`），每合并一个子任务后重新验证。全部成功 → `completed`；任一合并冲突/失败/验证失败 → `integration_failed`，`task.integration.subtasks[]` 与 `task.integration.evidence` 保留逐子任务的成功/失败证据，**不宣称完成、不自动回滚已成功部分**。
7. **部分失败如实呈现**：任一子任务实施/审查/会话失败时总任务立即 `needs_attention`，`attention.details` 给出 `succeeded[]` / `failed[]`（含子任务、工作区、错误码）/ `pending[]`；其他子任务继续执行，但总任务不会因此判完成，也不会自动清理或回滚已创建的 worktree。

### 错误码（票 20）

| 场景 | 错误码 | HTTP |
| --- | --- | --- |
| 未批准就开始跨工作区实施 | `approval-required` | 409 |
| 任务状态不是 `approved` / 已在实施中 | `task-not-approved` / `already-implementing` | 409 |
| 统一方案不完整或子任务不在方案覆盖范围 | `plan-incomplete` | 409 |
| 请求新增工作区 / 追加未批准子任务 / 扩大范围 | `approval-workspace-out-of-scope` / `approval-subtask-out-of-scope` / `approval-scope-expanded` | 403 |
| 批准没有绑定任何子任务 | `approval-subtasks-missing` | 409 |
| 非法基线处理方式 | `baseline-policy-invalid` | 422 |
| 子任务工作区非 Git / 不是仓库根 / 缺基线提交 | `workspace-not-git` / `workspace-not-git-root` / `git-baseline-missing` | 422 / 422 / 409 |
| 缺 git 端口或 worktree 根目录 | `git-port-missing` / `worktree-root-missing` | 500 |
| 子任务 worktree / 实施会话 / 审查会话创建失败、沙箱未确认 | 记录在 `subtask.execution.error` 与 `attention`（`worktree-create-failed` / `subtask-implementation-session-create-failed` / `implementation-sandbox-not-enforced` / `subtask-review-session-create-failed` / `read-only-not-enforced` …），任务 `needs_attention` | —（动作 200） |
| 缺少联调证据时验收 | `task-not-reviewable`（`details.reason='joint-verification-missing'`） | 409 |
| 缺联调验证端口时进入验收 | `joint-verification-unavailable`（`attention.code`），验收 409 | — |
| 子任务审查结论无法解析 / 审查写入违例 | `review-unstructured` / `review-write-violation`，子任务 `needs_attention` | — |
| 验收前申请集成 | `task-not-accepted` | 409 |
| 集成来源/批准缺失、验收或 worktree 变化 | `integration-source-missing` / `integration-approval-missing` / `integration-approval-expired` | 409 |
| 缺合并或验证端口 | `integration-ports-missing` | 500 |
| 集成部分失败（合并冲突/合并失败/验证失败） | `integration_failed`，`integration.evidence.code='cross-workspace-integration-partial-failure'` | —（动作 200，outcome=`integration_failed`） |

### 总任务执行视图（`getTask().crossWorkspaceExecution`）

| 字段 | 内容 |
| --- | --- |
| `status` | `baseline_pending` / `dispatching` / `implementing` / `reviewing` / `verifying` / `reviewed` / `partial_failure` / `needs_attention` / `accepted` / `integrating` / `integration_failed` / `completed` |
| `approvalId` / `planVersion` / `startedAt` / `updatedAt` | 批准与方案绑定、执行时间 |
| `baselines[]` | 逐工作区基线事实（`dirty` / `changes` / `policy` / `pending` / `headCommit`） |
| `succeeded[]` / `failed[]` / `pending[]` | 子任务 ID 列表（失败范围同时出现在 `attention.details.failed[]`，含错误码） |
| `jointVerification` | `{status, code, message, summary, evidence[], verifiedAt}`（联调证据唯一来源） |
| `subtasks[]` | 逐子任务：`subtaskId` / `workspace` / `status` / `phase` / `attemptId` / `sessionId` / `sandboxMode` / `worktree` / `review`（`status` / `round` / `rounds[]` 含自报摘要、实际差异状态、审查结论与阻断项 / `rework`）/ `integration`（合并/验证结论）/ `error` |

### 恢复包（票 20）

- `capabilities.crossWorkspaceExecution=true`；任务索引新增 `crossWorkspace`：`executionStatus` / `jointVerificationStatus` / `jointVerificationCode` / `failedCount` / `succeededCount` / `pendingCount` / `subtasks[]`（`subtaskId` / `workspace` / `status` / `phase` / `worktreePath` / `worktreeBranch` / `sessionId` / `reviewVerdict` / `reviewId` / `reviewRound` / `integrationStatus` / `failureCode`）。
- `pendingDecisions`：`implementing` 阶段按状态给出；`reviewed` 给出 `acceptance`；`accepted` 给出 `integration-approval`；`needs_attention` / `integration_failed` 给出对应 `attention.code`；执行部分失败另给 `execution-partial-failure`（含成功/失败/进行中范围），缺联调证据给 `joint-verification-missing`。


## 知识背景包（票 21）

分析任务派发前按真实知识入口读取相关项目约束与经验，构建**最小背景包**：只附来源引用与摘要，不含文章正文；随任务记录持久化并写入分析提示词。政策/索引不可读时任务照常派发，但背景包明确标注「无知识依据」。复盘（22）、知识维护（23）、知识复用验证（24）与客户端展示不在本票范围。

### 知识源端口（`src/knowledge-source.js`）

服务通过构造参数 `knowledge` 注入：`{ source, topic?, limits? }`。`source` 是知识源端口，缺省即无知识来源（降级）。宿主配置 `config.knowledge` 也可直接给 `root`，由 `createFileKnowledgeSource` 创建只读文件源：

```js
config.knowledge = {
  root: 'F:\\...\\vault',                // 真实 Vault 根（当前尚未验证）
  policyPaths: ['knowledge-policy.md'],  // 政策候选路径，按顺序探测
  masterIndexPath: 'wiki/_master-index.md',
  topicIndexPattern: 'wiki/{topic}/_index.md',
  articleRoot: '',                       // 文章路径相对根
  topic: 'project-constraints',          // 可选主题提示
  limits: { maxEntries: 8, maxChars: 2000 },
}
```

端口契约（全部只读、缺失不抛异常）：

| 方法 | 入参 | 返回 |
| --- | --- | --- |
| `readPolicy()` | — | `{ ok:true, path, content, readAt, tried }` 或 `{ ok:false, code:'missingPolicy', path, tried, message }` |
| `readMasterIndex()` | — | 同上；缺失码 `missingIndex` |
| `readTopicIndex({ topic, path })` | 主题名或主题索引路径 | 同上；缺失码 `missingIndex` |
| `readArticle(path)` | 相对 Vault 根的文章路径 | `{ ok:true, path, content, readAt }` 或 `{ ok:false, code:'missingArticle', path, message }` |
| `listDirectory(path)` | 相对目录 | `{ ok:true, path, entries:[{ name, path, type }] }`；只列元数据（诊断/后续维护票用） |

文件实现用 `open(path, 'r')` 只读句柄读取，所有路径解析到 Vault 根内（越界按缺失处理）；本模块没有写 API，不创建/修改/删除任何文件。

### 读取顺序与背景包字段

顺序固定：**政策 → 主索引 → 主题索引 → 文章**。政策不可读即停（不读索引）；索引缺失/解析失败只报告缺口，不跳过索引直塞正文。

任务记录的 `knowledge` 字段（同时出现在 `getTask` 视图与派发提示词中，不进入恢复包）：

| 字段 | 内容 |
| --- | --- |
| `version` / `status` / `degraded` / `note` | 包版本（1）；`grounded` / `degraded`；降级时 `note` 说明「无知识依据」 |
| `workspace` / `project` / `topic` / `builtAt` | 目标工作区、项目标识（工作区目录名）、主题提示、构建时间 |
| `policy` | 政策引用 `{ path, readAt, title, summary }`；不可读时 `null` |
| `trace[]` | 读取链路 `{ step, path, readAt, outcome, title }`；`step` 为 `policy` / `master-index` / `topic-index` / `article` |
| `entries[]` | 背景条目（只含摘要）：`{ id, scope, project, title, path, sourcePath, summary, chars, read, readAt }` |
| `groups` | `{ global:[entryId], project:[entryId] }`：全局偏好与项目约束分开标注 |
| `selectedTopics[]` / `omittedTopics[]` | 实际读取的、以及未读取的主题索引与原因（`project-mismatch` / `scope-unknown` / `topic-limit`） |
| `gaps[]` | 结构化缺口 `{ code, step, path, message }` |
| `limits` / `omitted[]` / `truncated` | 生效上限、省略条目（`entry-limit` / `char-limit` / `project-mismatch` / `scope-unknown`）、是否截断 |

上限是工程默认值（`DEFAULT_KNOWLEDGE_LIMITS`：主题 3、条目 8、摘要总字符 2000、单条摘要 240），应按模型上下文窗口配置；超出时截图并报告省略项，不整库加载。

### 范围与降级规则

- **项目隔离**：主题索引用 `## 全局` 与 `## 项目：<key>` 二级标题标注范围；项目条目只在 `<key>` 与当前工作区（目录名或路径后缀，忽略大小写）匹配时注入，其余进 `omitted`（`project-mismatch`）。范围未知的标题下条目一律隔离（`scope-unknown`）。
- **缺口码**：`missingPolicy`（政策不可读，直接降级）、`missingIndex`（主/主题索引缺失或主题不匹配）、`missingArticle`（索引列出但文章缺失；条目保留索引摘要并标 `read:false`）、`parseError`（索引格式无法解析、知识源端口异常）。
- **降级**：政策、主索引或全部主题索引不可读时 `status='degraded'`；分析任务照常派发，提示词明确「无知识依据 / 不得编造 / 不得自行修复索引」。知识缺失不会让任务进入 `needs_attention`。
- **不写回**：读取路径不创建、不修改、不删除 Vault 文件；不补写政策、不新建索引（知识维护属票 23）。

### 索引格式（临时约定，待政策确认）

真实政策、主索引与主题索引的格式尚未确认（见 `research/vault-readiness.md`），当前解析器只是让链路可测试的**临时约定**：

- 条目：`- [标题](相对路径.md) — 摘要`（摘要可省略）；
- 范围：`## 全局`、`## 项目：<key>`；其它二级标题下的条目按范围未知隔离；
- 没有范围标题时，条目按全局条目处理；
- 非法链接条目、或整篇没有任何索引项，判为 `parseError`。

政策/索引就绪后应替换为真实解析器；在此之前真实 Vault 一律走降级，不能把本约定当成真实知识政策。

## 独立复盘与用户确认（票 22）

### 触发与后台派发

- **登记（同步、非阻塞）**：实施审查 `passed` → 任务进入 `reviewed` 时登记复盘（`trigger:'implementation-review'`）；纯分析任务 `acceptResult` → `completed` 时登记（`trigger:'accepted'`）。分析阶段审查通过但未验收**不生成**复盘，避免任务后续进入实施时产生过早复盘。
- **后台运行器**：`runRetrospectives()` 单并发（同一时刻最多一个 `dispatching`/`running` 复盘）；宿主适配层在每次回合结束后（`handled.finally(runRetrospectives)`）与插件启动时异步触发，也可 `POST /retrospective-run` 手动触发。登记不创建会话，因此审查结果回传不被阻塞。
- **可关闭**：构造配置 `retrospective.enabled=false` 或运行期 `setRetrospectiveEnabled(false)` 后不再派发新复盘；关闭期间的登记请求只写 `history`（`retrospective-skipped`），不产生复盘记录；已登记未派发的在重新开启后才运行。
- **幂等**：同一任务同一报告事件最多一份默认复盘；每任务默认只保留一份复盘（分析→实施多阶段任务不会重复生成），后续事件只写历史（`retrospective-already-scheduled`）。重复/迟到的复盘回合结束只写 `history`，不覆盖已有草稿。

### 复盘草稿内容

独立于执行者与审查者的**新会话**（固定 `read-only`；宿主未确认只读生效则 fail closed，不投递请求），只接收：

- 不可变报告事件（`reports` 的摘要/findings/证据引用）；
- 审查结论（`reviews` 的 verdict/summary/blocking/unverified）；
- 实施审查轮次（执行自报、客观验证状态、未验证项）；
- 用户验收事实（`task.decision`）。

**不接收完整会话转录**（测试断言转录标记不进入提示词与 `state.json`）。草稿分三段：

| 字段 | 含义 |
| --- | --- |
| `confirmedResults[]` | 可确认结果：来自报告事件与审查结论的事实，可带 `ref`（`report:<id>` / `review:<id>` / `implementation:<attemptId>`） |
| `causalHypotheses[]` | 原因假设：明确是推测，带 `basis` |
| `reusableCandidates[]` | 可复用候选：知识提炼，政策可读时才保留；带 `scope`（`global`/`project`）与可选 `ref` |
| `gaps[]` | 缺口说明（含模型声明与协调层知识缺口） |

协调层会校验 `ref` 是否属于本次复盘输入：未知引用标 `refVerified:false` 并写入 `unverified-ref` 缺口。草稿落库时计算 `contentHash`（sha256，覆盖三段文本、知识依据状态与降级标注），用户确认记录的就是这个哈希。

### 知识政策缺失时的降级（契约 §5）

派发复盘前只读知识政策（`knowledge.source.readPolicy`；未接入/缺失/读取异常一律降级）。`knowledge.status !== 'grounded'` 时：

- 暂停知识提炼：`causalHypotheses` 与 `reusableCandidates` 被丢弃，只保留计数 `pausedExtraction`；
- 保留执行事实、审查结论与缺口说明；
- `note` 明确标注「无知识依据，不可作为知识候选」；
- 不编造约束、不自行修复/补写知识政策或索引，也不读索引/文章正文。

当前真实 Vault 未接入，默认部署必然降级为 `missingPolicy`（见「知识背景包（票 21）」）。

### 用户确认语义

- `confirmRetrospective(taskId, { by, decision, note?, correction? })`：`confirmed` 或 `corrected`（纠正必须给 `correction`，≤2000 字）。
- 只**追加** `retrospectives[].confirmations[]`：`by` / `at` / `decision` / `contentHash`（草稿哈希）/ `note` / `correction` / `correctionHash`；当前 `status` 变为 `confirmed`/`corrected`。
- **不写 Vault / Wiki / 索引 / 报告目录，不触发知识维护**：本模块没有写 API，确认路径不调用知识源、不创建文件；测试对比确认前后 Vault、工作区与数据目录快照。
- 草稿未就绪（`queued`/`dispatching`/`running`/`failed`）时确认返回 409 `retrospective-not-ready`；未知任务 404。
- `by` 仍由调用方传入；复盘确认**未**接入宿主真实用户动作校验（本次范围外）。验收与知识维护已改为 fail closed 的可信动作路径，复盘确认不在同一授权链上。

### 失败与通知

- 失败可查：`retrospective.status='failed'` + `error:{code,message}`；`GET /retrospective`、任务视图 `retrospective` 与 `listNotifications({type:'failure'})` 均可读。
- 失败码：`retrospective-session-create-failed` / `session-id-missing` / `read-only-not-enforced` / `retrospective-prompt-not-accepted` / `retrospective-session-not-completed` / `retrospective-unstructured` / `retrospective-task-missing`。
- 失败不改变任务业务状态、不进入 `needs_attention`、不自动重试同一事件。
- 通知：`delivery/retrospective-ready`（复盘就绪）、`failure/retrospective-failed`（失败），复用票 11 的持久通知与窗口去重。

## 受控知识维护（票 23）

明确维护请求之后，按真实知识政策与既有整理 Skill 只更新授权范围；普通查询、审计、总结确认与复盘确认都**不会**触发写入。本票只实现**受控写入机制**（政策前置、范围受限、并发检测、一致性校验与回滚、差异回传、通知），不生成维护内容，也不解释政策文本。

### 触发边界

- **唯一写入口**：`requestKnowledgeMaintenance(input)` / `POST /api/central-agent/knowledge-maintenance`。知识写入端口（`src/knowledge-writer.js`）只被本入口调用；`submit` / `getTask` / `listTasks` / `recoveryPackage` / `listNotifications` / `getFollowups` / `getRetrospective` / `acceptResult` / `confirmRetrospective` 都不触碰写端口（测试断言调用数为 0）。
- **来源必须可信**：`input.actionId` 必须是宿主记录的真实用户动作（`kind:'knowledge-maintenance'`）。resolver 未注入、动作缺失/未注册/跨任务复用一律 403 `knowledge-maintenance-source-untrusted`，且**在所有文件读写之前拒绝**（零写入、零维护记录）；`requester` 由可信动作 actor 派生，调用方自报值不参与授权。
- **默认不启用**：必须显式配置维护根或注入写入端口；只配置只读知识源 `config.knowledge.root` **不会**授予写权限，维护请求 fail closed（503 `knowledge-maintenance-unavailable`）。
- **材料不符合准入就不写**：政策不可读、缺请求者/范围/依据引用、目标不存在、内容为空（等价删除）、越界路径、并发编辑 → 明确错误码，不强行写入；维护记录只留痕（`knowledgeMaintenance` 表），不改任务业务状态、不改复盘草稿与确认记录。
- **不自动发布**：只写请求列明的已存在文章/索引文件；没有 Skill、角色、权限、profile、Vault 初始化或第二知识库的写入 API；端口没有删除/改名/建目录动作；不创建新文件。

### 请求契约

```js
{
  actionId: 'user-action-...',        // 必填：宿主记录的真实用户动作（kind:'knowledge-maintenance'）
  taskId: 'task-...',                 // 必填；维护记录挂到任务，通知复用票 11 的 taskId:type 去重
  // requester: 由可信动作的 actor 派生并写入记录；调用方自报值被覆盖（不再作为授权依据）
  reason: '复盘确认后整理主题 A',      // 可选
  scope: {
    topics: ['topic-a'],              // 必填：授权主题（记录在案；主题→目录映射属政策，未知不猜）
    paths: ['wiki/topic-a/a.md'],     // 可选：更严格的路径白名单（changes 必须都落在其中）
  },
  basis: [                            // 必填：依据引用（报告/审查/复盘等）
    { kind: 'report', ref: 'report-1', summary: '...' },
    { kind: 'review', ref: 'review-1' },
  ],
  changes: [                          // 必填：受影响对象清单（只允许改这些）
    {
      kind: 'article',                // article | index
      path: 'wiki/topic-a/a.md',      // 维护根内相对路径（或根内绝对路径）；目标必须已存在
      index: 'wiki/topic-a/_index.md',// article 必填：其所属索引，用于写入后一致性校验
      baseHash: '<sha256>',           // 必填：请求准备时目标的 sha256，用于并发检测
      content: '# A\n\n整理后的内容。\n',
    },
    {
      kind: 'index', path: 'wiki/topic-a/_index.md',
      baseHash: '<sha256>', content: '# 主题 A\n\n- [A](a.md) — 更新后的摘要\n',
    },
  ],
}
```

> 维护内容由调用方在政策与整理 Skill 下准备好后传入。真实政策内容、主索引/主题索引格式与整理 Skill 入口尚未确认（见 `research/vault-readiness.md`），本实现**不生成、不猜测**政策或索引内容。

### 执行顺序（政策前置）

0. **先校验来源**（服务层，在任何任务/政策/文件读取之前）：`actionId` 必须是宿主记录的真实用户动作；resolver 未注入、缺失/未注册/跨任务一律 403 `knowledge-maintenance-source-untrusted`，**零写入、零维护记录**。
1. **校验请求形状**（纯校验，不碰文件）：字段缺失/非法 → 422 `knowledge-maintenance-*`。
2. **任务必须存在**：未知任务 404 `task-not-found`。
3. **先读知识政策**（`knowledge-source.readPolicy`）：未接入/缺失/读取异常/内容为空 → 409 `knowledge-policy-unavailable`，**零文件写入**，只写维护记录与失败通知。
4. **并发预检**：逐个目标读取当前内容并计算 SHA-256；任一 `baseHash` 不一致 → 409 `concurrent-edit`，**预检全部通过前不写任何文件**。路径越界 422 `knowledge-path-outside-root`；目标不存在 422 `knowledge-target-missing`（不新建）。
5. **写入列明对象**：通过注入的写入端口逐个写（同目录 tmp + rename 原子替换）；任一失败则回滚已写文件并报告（`outcome:'failed'`）。
6. **写入后一致性校验**：默认校验器验证索引可解析、受影响文章在索引中有可解析条目、文章双链可解析；不通过则回滚全部已写文件（`outcome:'inconsistent'`，`restored:true`），**不静默成功**。
7. **落盘与通知**：维护记录、任务历史与关键事件通知在同一 `store.mutate` 中原子写入。

并发维护请求在服务内**串行化**（同一实例的 `request()` 排队），避免两个请求交错预检/写入。

### 错误码与结果

| 情况 | HTTP | `code` / `outcome` | 是否写文件 |
| --- | --- | --- | --- |
| 来源不可信（缺 `actionId` / resolver 未注入 / 动作未注册 / 跨任务复用） | 403 | `knowledge-maintenance-source-untrusted` | 否（零写入、零维护记录） |
| 请求形状非法（缺 taskId/scope/basis/changes、空内容、缺 baseHash、重复路径、article 缺 index） | 422 | `knowledge-maintenance-*` | 否 |
| 未配置维护根/写入端口 | 503 | `knowledge-maintenance-unavailable` | 否 |
| 知识政策不可读（含内容为空） | 409 | `knowledge-policy-unavailable` | 否 |
| 目标已被并发修改（`baseHash` 不一致） | 409 | `concurrent-edit`（`details.conflicts[]`） | 否 |
| 路径不在维护根内 | 422 | `knowledge-path-outside-root` | 否 |
| 目标对象不存在（不新建文件） | 422 | `knowledge-target-missing` | 否 |
| 读取目标失败 | 500 | `knowledge-read-failed` | 否 |
| 写入失败 | 200 | `outcome:'failed'`（`error.code='knowledge-write-failed'`） | 已写部分回滚 |
| 写入后一致性不通过 | 200 | `outcome:'inconsistent'`（`problems[]`，`restored:true`） | 全部回滚 |
| 校验器异常 | 200 | `outcome:'failed'`（`error.code='knowledge-check-failed'`） | 全部回滚 |
| 成功 | 200 | `outcome:'applied'` | 只写列明对象 |

并发冲突返回的 `details.conflicts[]` 含 `{ path, expectedHash, actualHash }`；按提示重新读取、更新 `baseHash` 后可再次提交。

### 一致性与回滚规则

- 校验对象是**写入后的磁盘内容**；校验端口可注入（`knowledgeMaintenanceChecker`），默认实现 `src/index-consistency.js`。
- 默认校验器沿用票 21 `parseMarkdownIndex` 的**临时约定**（真实格式未确认）：索引条目 `- [标题](路径.md) — 摘要`；路径可按维护根相对或按索引所在目录相对；双链 `[[目标]]` / `[[目标|别名]]` / `[[目标#标题]]` 按同目录相对或维护根相对解析（可省略 `.md`）。
- 默认问题码：`index-entry-missing`（受影响文章无索引条目）、`unresolved-index-link`（改动索引的条目指向不存在文件）、`unresolved-wiki-link`（文章双链不可解析）、`index-parse-error`（索引无法解析）、`index-unreadable` / `article-unreadable`（读取失败）、`index-reference-missing`（article 未声明 index）。
- 不通过 → 回滚本次已写文件到请求前内容，回传 `problems` 与 `restored`；回滚本身失败时记 `rollback-failed` 并标 `restored:false`，不宣称已恢复。

### 回传差异

成功结果 `{ outcome:'applied', maintenance }` 的 `maintenance` 记录（同时持久化在 `state.knowledgeMaintenance`）：

| 字段 | 内容 |
| --- | --- |
| `id` / `version` / `taskId` / `requester` / `reason` | 维护请求身份；`requester` 由可信用户动作 actor 派生 |
| `source` | 可信用户动作来源 `{ kind, actionId, actor }`（不含凭据） |
| `status` | `applied` / `inconsistent` / `failed` / `conflict` / `rejected` |
| `requestedAt` / `updatedAt` / `appliedAt` | 时间 |
| `policy` | 政策引用 `{ path, readAt }`（不含政策正文） |
| `scope` / `basis` | 授权的主题/路径范围与依据引用 |
| `changes[]` | 每处变更：`kind` / `path` / `index` / `baseHash` / `beforeHash` / `afterHash` / `beforeSummary` / `afterSummary` / `bytesBefore` / `bytesAfter` / `status` |
| `modifiedFiles[]` | 修改文件清单 |
| `checked` | 校验统计 `{ indexes, articles, entries, links }` |
| `problems[]` / `restored` | 一致性问题与是否已回滚 |
| `error` | 失败/拒绝的结构化错误 `{ code, message }` |

`beforeSummary` / `afterSummary` 是首段摘要（≤160 字），不保存完整文章正文到 `state.json`。

### 通知

复用票 11 通知模块（`state.notifications`，窗口内去重）：成功 `delivery/knowledge-maintenance-applied`；冲突 `decision/knowledge-maintenance-conflict`（需重新读取后提交）；一致性不通过 `decision/knowledge-maintenance-inconsistent`（已回滚，需处理）；写入/校验失败 `failure/knowledge-maintenance-failed`；政策不可读拒绝 `failure/knowledge-policy-unavailable`。

## 知识复用验证与效果记录（票 24）

一次获准维护之后，系统**只记录、只验证，不强行闭环**：用派发时实际读取的知识使用事实判断后续任务是否读到了被更新文件；用显式效果标注判断是否减少同类遗漏或被纠正。没有后续引用就不宣称复用成功；没有证据就标 `unknown`；真实 Vault 未接入就标 `knowledge-source-degraded`。本票不写知识文件、不改任务状态、不自动重试。

### 知识使用事实（派发时记录）

分析任务（含跨工作区子任务）派发**被宿主接纳后**，把背景包里实际读到的内容记成使用事实：

| 字段 | 内容 |
| --- | --- |
| `status` | `referenced`（至少引用了一个条目）或 `no-knowledge`（明确表示没有使用知识） |
| `reason` | `no-knowledge` 时为 `knowledge-source-degraded`（知识源不可用/背景包降级）或 `no-read-entries`（背景包可用但没有条目读取成功）；`referenced` 时为 `null` |
| `recordedAt` | 使用事实落盘时间（派发被接纳的时间），复用查询按它与维护 `appliedAt` 比较先后 |
| `taskId` / `attemptId` / `subtaskId` | 归属的任务、分析尝试与子任务（单任务 `subtaskId=null`） |
| `entries[]` | 被引用条目：`id`（背景包条目标识 `k1`…）、`title`、`scope`（`global`/`project`）、`project`、`sourcePath`（来源主题索引路径）、`path`（文章路径）、`readAt`（读取时间） |
| `reads[]` | 实际读取的文件链路：`step`（`policy`/`master-index`/`topic-index`/`article`）、`path`、`readAt`、`title`；用于核对索引本身是否被读到 |
| `packStatus` / `degraded` / `gaps[]` / `truncated` / `unreadEntryCount` / `omittedCount` | 背景包状态与缺口，便于解释「为什么没有用上知识」 |
| `note` | 一句话说明（引用了几条 / 为什么没有使用知识） |

语义边界：

- **只有投递成功才记录**：演示/派发失败（宿主未返回会话、只读边界未确认、prompt 未被接纳）不写使用事实，也不把背景包里的条目算作「已引用」。
- `no-knowledge` 是**明确事实**，不是空对象：`entries=[]`、`reads=[]`、并带缺口码；下游不会把「没有知识」当成「引用成功」。
- 使用事实只保存引用与摘要，**不保存文章正文**；`task.knowledge`（背景包）保持不变，使用事实是另一层记录。
- 任务视图：`task.knowledgeUsage`；子任务视图：`subtask.knowledgeUsage` / `knowledgeUsageStatus`；侧栏摘要：`knowledgeUsageStatus`。

### 复用查询（`getKnowledgeReuse` / `GET /api/central-agent/knowledge-reuse`）

输入：一个已应用维护（显式 `maintenanceId`，或按 `taskId` 取该任务最近一次**已应用**维护）。查询把维护的 `modifiedFiles[]` 与**维护 `appliedAt` 之后**写入的使用事实交叉比对：

```json
{
  "version": 1,
  "generatedAt": "…",
  "maintenance": { "id": "maintenance-…", "taskId": "task-…", "status": "applied",
                   "appliedAt": "…", "modifiedFiles": ["wiki/topic-a/a.md"], "scope": {…}, "basis": […] },
  "window": { "after": "…", "usageRecords": 2, "subsequentTasks": 1 },
  "knowledgeSource": { "connected": true, "status": "grounded", "code": null,
                       "message": null, "groundedRecords": 2, "degradedRecords": 0 },
  "references": {
    "wiki/topic-a/a.md": [{
      "taskId": "task-…", "taskTitle": "…", "taskStatus": "analysis_running",
      "subtaskId": null, "attemptId": "attempt-…", "attemptStatus": "running",
      "via": "entry", "entryId": "k1", "title": "文章 A",
      "path": "<Vault 绝对路径>", "readAt": "…", "recordedAt": "…", "sameTask": false,
      "effect": { "outcome": "reduced-omission", "by": "reviewer", "evidence": ["review:review-1"] }
    }]
  },
  "summary": { "modifiedFiles": 1, "referencedFiles": 1, "unreferencedFiles": [],
               "referenceCount": 1, "subsequentTasks": 1, "referencingTasks": 1,
               "unreferencedTaskIds": [], "unreferencedTaskCount": 0 },
  "effects": { "referencingTasks": 1, "recorded": 1, "evaluated": 1, "unknown": 0,
               "reducedOmission": 1, "notReduced": 0, "corrected": 0 },
  "benefit": { "assessed": true, "reason": null, "counts": {…} },
  "claims": { "reuseVerified": true, "level": "read-reference", "reason": "verified",
              "message": "维护后有 1 个后续任务读取并引用了 1 个被更新文件（首次读取于 …）。这是读取级证据，不等于知识已产生效果；收益另见效果记录。",
              "fullLoopVerified": false },
  "note": "…"
}
```

**匹配规则**：被维护文件是维护根内相对路径（`wiki/topic-a/a.md`），使用事实记录的是 Vault 内的读取路径；比较时统一分隔符、忽略大小写，并用「候选绝对路径以 `/<被维护文件>` 结尾」判定指向同一文件。**这是路径级匹配，不比对正文**；若维护根与只读知识源不是同一个根，可能匹配失败——查询会把它体现为「未引用」，不会猜。

**结论口径（`claims`）**——严格按证据，不强行闭环：

| 情形 | `reuseVerified` | `reason` |
| --- | --- | --- |
| 维护已应用 + 知识源可用 + 有后续任务读取并引用被更新文件 | `true`（`level:'read-reference'`） | `verified` |
| 维护已应用 + 知识源可用 + 没有后续引用（含没有任何后续任务） | `false` | `no-subsequent-reference` |
| 维护记录存在但**未成功应用**（`rejected`/`conflict`/`inconsistent`/`failed`） | `false` | `maintenance-not-applied` |
| 当前未接入知识源，或后续任务背景包全部降级 | `false` + `knowledgeSource.code='knowledge-source-degraded'` | `knowledge-source-degraded` |
| 任务还没有任何维护记录 | `false` | `no-applied-maintenance` |

- **读取级 ≠ 效果级**：`reuseVerified=true` 只证明后续任务读到了更新后的知识并随提示词引用，不证明它减少了遗漏；`claims.fullLoopVerified` 固定为 `false`，收益只能看 `benefit`（来自效果记录）。
- **维护前派发的使用事实不算后续复用**：比较基于使用事实的 `recordedAt` 与维护 `appliedAt`，维护任务自己在维护前的分析派发不会计入。
- 跨工作区总任务的子任务也参与比对，引用里带 `subtaskId`；`subsequentTasks` 按任务去重。

### 效果记录（`recordKnowledgeEffect` / `POST /api/central-agent/knowledge-effect`）

用户或审查结果可以显式标注一次复用是否产生效果，作为**任务事实**追加（不改任务状态）：

```json
{
  "taskId": "task-…",
  "by": "reviewer",                     // 谁标注（默认 user；未接宿主真实用户动作鉴权）
  "source": "review",                   // user | review
  "outcome": "reduced-omission",        // reduced-omission | not-reduced | unknown（默认）
  "corrected": false,                   // 本次结果是否被纠正（true/false/null 未知）
  "evidence": ["review:review-1"],      // 非 unknown 必填：报告/审查/历史等引用
  "note": "同类遗漏未再出现",
  "maintenanceIds": ["maintenance-…"]   // 可选：关联维护记录，便于相互追溯
}
```

- **无证据不宣称收益**：`outcome` 非 `unknown` 而 `evidence` 为空 → 422 `knowledge-effect-evidence-required`；非法枚举 422。默认 `outcome:'unknown'`，查询明确返回 `evaluated:false`、`benefit.assessed:false` 与「收益未知」说明。
- **不用文章数量代替收益**：`benefit` 只由效果记录聚合；`references.length`、`modifiedFiles`、`referencedFiles` 只是复用证据计数，不是收益。
- `maintenanceIds[]` 必须指向已存在的维护记录（否则 422 `knowledge-effect-maintenance-not-found`），形成「使用事实 → 维护记录 → 效果标注」的可追溯链。
- 效果汇总同时出现在 `getKnowledgeEffect(taskId)`、任务视图 `task.knowledgeEffect`，以及复用查询的 `effects` / `benefit` / 每条引用的 `effect`。

### 可选提醒（`checkKnowledgeReuse` / `POST /api/central-agent/knowledge-reuse-check`）

在查询基础上，若 `claims.reason='no-subsequent-reference'` 且维护后未引用任务数达到 `threshold`（默认 3），产生一条待处理 `decision` 通知（`kind='knowledge-reuse-not-observed'`，复用票 11 的 `taskId:type` 窗口去重）。通知只提醒用户核查，**不自动重试、不修改知识文件、不改任务状态**；知识源降级或维护未应用时不产生该提醒（改为在查询里报告缺口）。

### 追溯关系

```
知识维护记录（knowledgeMaintenance：modifiedFiles / appliedAt / basis）
        │ 时间与路径比对
        ▼
知识使用事实（task/subtask.knowledgeUsage：条目 + 来源索引 + 文章路径 + readAt + recordedAt）
        │ taskId 关联
        ▼
效果标注（knowledgeEffects：outcome / corrected / evidence / maintenanceIds）
```

所有关联都是**引用与时间**，不复制文章正文；任务/子任务记录、维护记录、效果记录三者可互相定位。

## 换会话恢复与通知（票 11）

### 恢复包（`recoveryPackage()` / `GET /api/central-agent/recovery`）

恢复包只从持久任务记录（`state.json`）生成，不读取也不依赖旧会话聊天摘要。返回 `{ recovery }`：

| 字段 | 内容 |
| --- | --- |
| `kind` / `version` / `generatedAt` | `hub-recovery` / `1` / 生成时间 |
| `capabilities` | `{ stop:true, crossWorkspaceExecution:true, cleanup:true, crashReconciliation:true, knowledgeContext:false }`：停止核实、跨工作区执行、环境安全清理与执行/集成中断对账已实现；`knowledgeContext:false` 指恢复包不含知识背景（背景包在派发时生成，见票 21） |
| `tasks[]` | 活跃任务索引（状态非 `completed`），按 `updatedAt` 倒序，默认最多 50 条。每项：`taskId`、`title`、`status`、`phase`（`clarification`/`analysis`/`review`/`decision`/`approved`/`implementation`/`integration`/`attention`/`stop`/`unknown`；`question_pending` 归入 `analysis`，`accepted`/`plan_ready`/`plan_incomplete` 归入 `decision`，`integration_failed` 归入 `attention`，`stopping`/`stopped` 归入 `stop`）、`kind`、`workspacePath`、`workspaceCount`、`planVersion`、`unifiedPlanStatus`、`crossWorkspace`（票 20：执行状态、联调证据状态与逐子任务阶段/worktree/审查结论/集成状态）、`reconciliation`（票 18：最近一次对账的 `lastRunId`/`lastRunAt`/`dispositions`/`codes`/`needsAttention`，无对账结论时为 `null`）、`cleanup`（票 16：清理状态摘要，未清理为 null）、`activeApprovalId`、`currentAttempt`（`attemptId`/`kind`/`status`/`sessionId` 绑定）、`worktree`、`stop`（停止状态/代次/栅栏/问题数）、`latestResult`（`reportId`/`summary`/计数/审查结论）、`attentionCode`、`integrity` |
| `pendingDecisions[]` | 待用户决策项：`kind` 为 `clarification` / `acceptance`（若存在方案，`kinds` 同时含 `plan-approval`；跨工作区总任务审查通过后只有 `acceptance`）/ `plan-approval`（跨工作区总任务统一方案就绪）/ `plan-incomplete`（方案不完整）/ `question-answer`（含 `questions[]`：问题 ID、文本、选项）/ `implementation-start` / `review-rework` / `integration-approval`（已验收、待单独批准集成）/ `integration-attention`（集成失败/冲突，待用户决定）/ `needs-attention` / `stop-verification`（`actions:['verify-stop']`）/ `stopped`（`actions:['resume-task']`）/ `stop-failed`（`actions:['retry-stop','resume-task']`）/ `execution-partial-failure`（票 20：含成功/失败/进行中范围）/ `joint-verification-missing`（票 20：缺联调证据）；含 `actions`（集成批准为 `approve-integration`，统一方案批准为 `approve-plan`，验收为 `accept-result`）、`ask`、`askedAt`、`attempt.available` |
| `approvals[]` | 批准引用：`approvalId`、`planVersion`、`workspaces`、`scopeSummary`、`grantedAt`、`grantedBy`、`status`（`active`/`expired`/`missing`） |
| `undeliveredResults[]` | 未交付结果摘要：`reportId`、`summary`（≤280 字）、`findingsCount`/`evidenceCount`、`planVersion`、`reviewVerdict`；不含 findings/evidence 正文 |
| `recentFailures[]` | 最近失败（≤5）：`attemptId`、`attemptKind`、`status`、`code`、`message`（≤240 字）、`at` |
| `recentStops[]` | 最近停止状态：`taskId`、`status`（`stopping`/`stopped`/`stop_failed`/`resumed`）、`stopEpoch`、`fence`、`attemptId`、`issueCount`、`updatedAt`；重启后仍可据此再次核实或恢复 |
| `cleanups[]` | 环境清理状态（票 16，含**已完成**任务）：`taskId`、`title`、`status`（`cleaned`/`partially-cleaned`/`preserved`/`failed`）、`scope`、`targetBranch`、`requestedAt`/`cleanedAt`、`counts`、`preservedReasons[]`（`subtaskId`/`code`/`message`）、`checks[]`（逐单元 outcome、是否删除 worktree/分支、原因码、错误码）、`evidenceRefs[]`（`preservedRefs` + artifacts 引用）、`needsAttention` |
| `notifications[]` | 待处理关键事件通知（≤20）：`id`、`dedupeKey`、`type`、`kind`、`count`、`detail`、`attemptAvailable` |
| `reconciliation` | 票 18：最近一次执行/集成对账摘要——`lastRunId`/`lastRunAt`/`source`/`counts`/`ports`（会话/投递/后台/git/合并核查端口可用性）、`needsAttention[]`（需人工的任务/尝试/结论代码/摘要）、`isolated[]`（被隔离的旧尝试）；无对账报告时各项为空 |
| `gaps[]` | 记录缺口（见下表）；不猜测补齐、不静默丢弃 |
| `summary` | 各列表计数，含 `omittedTaskCount` / `omittedNotifications` / `cleanups` / `cleanupAttention` |

**不包含**：完整对话、工具日志、报告正文（findings/evidence）、任务描述正文、知识正文。单任务详情仍通过既有查询接口按需展开（`getTask` / `GET /task?taskId=` 返回描述、报告、审查与尝试细节）。

缺口 `code`：

| code | 触发 | 行为 |
| --- | --- | --- |
| `task-status-unknown` | 任务状态不在已实现状态机内 | 保留索引，`phase=unknown`，不猜阶段 |
| `current-attempt-missing` | `currentAttemptId` 指向不存在的尝试 | `currentAttempt=null`，不伪造会话绑定 |
| `attempt-missing` | 任务引用的尝试记录缺失（含通知中的尝试） | 在 `attemptAvailable`/`gaps` 标出 |
| `report-missing` / `plan-report-missing` | 任务/方案引用的报告缺失 | 不给结果摘要，不推测 |
| `review-missing` | 任务引用的审查记录缺失 | 不推断审查结论 |
| `question-missing` | 任务引用的执行会话问题记录缺失 | 不猜测问题内容；待决策项提示记录缺失 |
| `approval-missing` / `approval-plan-version-mismatch` | 生效批准记录缺失 / 版本与当前方案不一致 | 标 `missing` / `expired`，需重新批准 |
| `workspace-missing` | 非澄清任务缺少工作区记录 | 不猜测目标路径 |
| `orphan-notification` / `orphan-approval` / `orphan-report` / `orphan-attempt` / `orphan-review` / `orphan-question` | 记录引用的任务已被删除 | 记录保留并在 `gaps` 列出，不当作可操作任务 |

`state.json` 版本不符时无法加载：恢复路由返回 500 `store/bad-version`，不返回空恢复包。

### 通知规则

- **关键事件才生成通知记录**：`type` 为 `decision`（需要用户决策：`clarification-required`、`review-blocked`、`question-asked`、环境清理保留/部分完成 `cleanup-preserved` / `cleanup-partial`）、`failure`（执行/实施准入/补充投递/集成合并或验证/环境清理失败，`kind`=错误码，如 `execution-not-completed`、`worktree-create-failed`、`followup-delivery-failed`、`integration-conflict`、`integration-verification-failed`、`cleanup-failed`）、`delivery`（`report-recorded`、`review-passed`、`result-accepted`、`integration-completed`、`cleanup-completed`）、`stop`（停止结果：`kind` 为 `stopped` / `stop_failed`，`stopping` 不产生通知；停止后迟到到达的失败事实不发通知）。
- **普通进度只落记录**：`dispatching`、`analysis_running`、`question_pending`（提问本身产生 `decision` 通知，但普通回合不产生）、`review_pending/review_running`、`implementing`、`accepted`、`integrating` 不产生通知，也不唤醒中枢。
- **去重键** `taskId:type`：同一任务同一事件类型在合并窗口（默认 **15 分钟**，`notificationMergeWindowMs` 可配置）内合并为一条，计数累加并保留最新 `kind`/`detail`/`lastAt`；超出窗口新建记录。重复/高频事件不会逐条唤醒中枢模型。
- 通知持久化在 `state.notifications`，重启后仍可 `listNotifications()` / `GET /notifications` 读取（默认 `pending`）。

### 恢复后继续操作

- 恢复包只给 `taskId` 作为续作入口：补充澄清信息（带 `taskId` 重新 `submit`）、补充要求/回答问题（`addFollowup`）、批准方案、开始实施、验收、**批准集成**、查询都作用于**原任务**。
- 分析 → 审查 → 实施尝试全部挂在原任务的 `attemptIds` 上；`startImplementation` 的 `handoff.from.attemptId` 仍是原分析尝试，**不产生影子任务**。
- 待回答的执行会话问题带 `questionId`；换会话后用 `addFollowup({ kind:'answer', questionId, content })` 回复原尝试绑定会话。`recovery.test.mjs` 验证问题记录、决策通知与恢复后回答。
- 停止中的任务用 `verifyStop(taskId)` 继续核实；已停止/无法停止的任务用 `resumeTask(taskId)` 显式解除栅栏（不推进 `stopEpoch`、不改批准与证据），再用任务查询/后续派发接口继续。`stop.test.mjs` 验证重启后再次核实与恢复。
- 进程崩溃重启后先看 `reconciliation`：`needsAttention[]` 是执行/集成侧无法确认或需重新决定的事项（对应任务视图 `executionReconciliation`）；`isolated[]` 是只进历史的旧尝试。集成被标记 `integration_failed` 且代码为 `integration-not-started` / `merge-not-applied` 时，需要用户**重新批准集成动作**（旧批准动作不重复合并）；`merge-confirmed-…` 表示对账已补记合并并续跑验证。`execution-reconciliation.test.mjs` 覆盖上述路径。

## 客户端面板（票 26）

### 入口与构建

- `package.json` 声明 `dsh.client = { platform: 'web', inject: [] }`，客户端源码入口为 `src/client.js`（ESM，React 薄层），包导出 `./client` 指向构建产物 `lib/client.js`。
- `src/client-view.js` 是**纯视图模型**：无 React、无网络、无 `import`，`node --test` 直接覆盖。`src/client-data.js` 是传输层：把请求描述符发到 Host 路由并归一化响应/错误。
- `build.mjs` 用 esbuild 把客户端源码打成 DSH 客户端模块加载器要求的 `window.__ModuleLoader__.load({ id: 'dsh-central-agent', factory })` 形态，`react` 等由宿主模块表提供、不重复打包。
- **本票未安装到任何 profile、未执行 `node build.mjs`、未把 `lib/client.js` 入库**（根 `.gitignore` 与插件 `.gitignore` 均忽略 `lib/`）。安装前必须在具备 `esbuild` 的环境构建并核对产物。

### 数据来源路由（全部为既有 Host 路由，未新增 Host 接口）

| 界面区域 | 使用路由 | 说明 |
| --- | --- | --- |
| 任务侧栏 | `GET /api/central-agent/tasks` | 工作区分组、阶段、待决策计数；刷新按钮手动拉取，不轮询、不逐条刷入对话 |
| 对话主区（选中任务） | `GET /api/central-agent/task?taskId=...` | 阶段、报告/方案摘要、审查结论、四态消息、提问、复盘状态与动作准入 |
| 提交 / 澄清重提 | `POST /api/central-agent/tasks` | `{ workspace, description }`；澄清候选带原 `taskId` 重新提交 |
| 补充 / 回答 | `POST /api/central-agent/follow-up` | `{ taskId, content, messageId?, kind?, questionId? }` |
| 证据抽屉（任务分区） | `GET /api/central-agent/task?taskId=...` | 与主区共用一次任务查询；抽屉不重复请求已缓存任务 |
| 证据抽屉（恢复包） | `GET /api/central-agent/recovery` | **默认不请求**，展开「恢复包」分区才请求；只渲染汇总/待决策/缺口 |
| 审批动作 | `POST /accept`、`/approve`、`/implement`、`/integrate`、`/stop`、`/stop-verify`、`/resume`、`/cleanup`、`/retrospective-confirm`、`/knowledge-maintenance` | 只映射已实现且服务端校验的动作；禁用动作无请求 |

补充消息的四态、结果与提问都来自任务视图里的 `followups` / `questions`，没有为客户端新增 Host 字段。

### 状态映射（`src/client-view.js`）

| 纯函数 | 映射 |
| --- | --- |
| `describeTaskStatus` | 任务状态 → 阶段/标签/是否自身需要决策/是否需关注；未知状态 → `phase:'unknown'` + `task-status-unknown` 缺口，不猜阶段 |
| `messageStateView` / `messageTimeline` | 补充消息 → `saved → admitted → seen → processed` 固定四步、各自时间戳与证据说明；`failed`/`superseded` 单独标注，不把「已保存」显示成「已处理」 |
| `questionCards` / `buildAnswerRequest` | 待回答卡片与已回答卡片；回答请求绑定原任务 `taskId` 与 `questionId`，空回答不提交 |
| `decisionCount` / `buildSidebar` | 待决策数量 = 待回答问题数 + 阶段本身需要的决策（`question_pending` 不重复叠加）；按工作区分组并按更新时间倒序；未知状态标缺口；行内只有阶段/计数等摘要字段 |
| `workspaceOptions` | 工作区下拉只来自既有任务，并允许手输绝对路径；Host 没有「已登记工作区列表」路由，这个缺口显式显示 |
| `buildSubmitRequest` / `clarificationView` | 提交请求校验；歧义时展示服务端原因与候选工作区，候选缺失时标 `clarification-candidates-missing`，不替用户猜工作区 |
| `submitOutcomeView` / `followupOutcomeView` | 已派发/待澄清/需处理/未知；补充重复提交明确提示“未产生第二条”，投递失败不冒充已处理 |
| `resultSummaryView` / `mainAreaView` | 只展示服务端摘要与计数；报告缺失 → `report-missing` 缺口；主区分空态/加载/错误/就绪，任务数据缺失 → `task-data-missing`，不用占位内容 |
| `describeApiError` | 503 → 中枢服务不可用、0/网络 → 无法连接、403/404/409/400/5xx 分类；保留服务端 `code/message`，不伪造成功数据 |
| `actionAreaView` | 只返回 `IMPLEMENTED_ACTION_IDS` 内的动作；按状态启用；缺 `actionId`/`targetBranch`/`correction`/`maintenanceRequest` 时禁用并给出原因，禁用动作 `request:null` |
| `createEvidenceDrawer` / `expandEvidence` / `evidenceSectionView` | 默认全部折叠；展开才生成 `GET /task`（任务详情/报告摘要/审查结论共用一个任务缓存）或 `GET /recovery` 请求；请求失败或数据缺失 → 明确错误 |

### 审批动作区

只呈现下列已实现、且 Host 路由会校验的动作：

- `approve-plan`（需当前 `planVersion` 与宿主记录的用户动作 `actionId`，未接入时禁用）
- `start-implementation`（需 `approved` 且方案版本存在）
- `accept-result`（`reviewed`；需宿主记录的用户动作 `actionId`，未提供时禁用）
- `approve-integration`（`accepted`，需目标分支与可信 `actionId`）
- `stop` / `verify-stop` / `resume`（按停止状态）
- `cleanup`（`completed`；条件不满足时服务端保留环境）
- `retrospective-confirm`（复盘草稿 `draft_ready`；纠正需纠正内容）
- `knowledge-maintenance`（需调用方按真实政策准备请求内容；客户端不自动生成，因此默认禁用并说明原因）

不出现推送、部署、删除远程分支、回滚、重试子任务等未实现能力。

### 状态与缺口约定

- 面板**不使用模拟数据**：服务不可用、记录缺失、状态未知、报告缺失时显示错误或缺口标记，任务行/摘要留空并说明原因。
- 不写入 Vault，不读取或复制完整执行日志；任务视图本身只含摘要与引用，证据抽屉也不请求日志正文。
- 普通进度不进入对话：主区只显示阶段与结果摘要，侧栏只显示阶段/计数，刷新需要手动触发，避免逐条刷屏。
- 通知只读展示缺口，没有通知投递/确认（ack）与面板角标（与票 11 缺口一致）。

### 明确未验证 / 已知限制

- **未安装、未构建产物入库、未在真实 DSH Web 渲染**：`lib/client.js` 不存在于本仓库；构建需要 esbuild，当前环境**没有安装**，也没有执行过 `node build.mjs`。安装前必须先构建并核对产物；在构建完成之前面板**不可用**，不能声称“装上即可用”。React 组件只有静态语法检查，没有浏览器冒烟或交互验收。
- **浏览器可达性未验收**：Host 用 `connection.fetch.register` 注册 `/api/central-agent/*`；README 旧注记说明真实浏览器普通 `fetch` 是否需要额外 webServer exact 路由属后续接入工作。客户端用同源 `fetch`，若不可达会显示「无法连接中枢服务」错误，不会退化为模拟数据。
- **工作区登记列表缺失**：Host 没有「已登记工作区」路由，下拉只能来自既有任务 + 手输路径（`workspace-registry-unavailable` 缺口）。
- **真实用户动作注册表未接入**：`approve-plan` / `approve-integration` / `accept-result` / `knowledge-maintenance` 都需要可信 `actionId`；面板提供操作者输入位，但 DSH 侧尚未接线；未提供时按钮禁用并说明原因。
- **知识维护内容不自动生成**：面板不提供维护请求编辑器，`knowledge-maintenance` 默认禁用；需调用方按真实政策准备 `changes[]` 后直接调路由。
- **跨工作区面板能力有限**：侧栏可显示跨工作区任务分组，但客户端未提供多工作区提交表单（仅单工作区 `workspace`），跨工作区提交仍走服务层/接口。
- **无轮询与推送**：任务阶段需要手动刷新；没有通知角标或后台唤醒。
- 纯分析卡片未覆盖 `review_blocked` 的返工决策 UI：该状态只显示阶段与缺口，不提供“返工”假按钮（票 14 的返工由服务端自动一轮，非用户动作）。

### 测试

```powershell
cd plugins/central-agent
node --test "tests/client-view.test.mjs" "tests/client-data.test.mjs" "tests/client-entry.test.mjs"
```

- `client-view.test.mjs`：纯视图模型，覆盖空态/加载/错误、四态消息、待回答提问、待决策计数、审批动作白名单与禁用原因、证据按需展开与数据缺口。
- `client-data.test.mjs`：fake 路由验证请求方法/URL/查询参数/JSON body、HTTP 错误与网络错误归一化。
- `client-entry.test.mjs`：`dsh.client` 声明、客户端源码入口、纯视图模型无 React/网络、构建脚本形态与 README 记录。
- 均不依赖 React 渲染、真实宿主、真实模型或真实 profile。

## 如何测试

```powershell
cd plugins/central-agent
node --test "tests/*.test.mjs"
```

- 只依赖 Node 内置测试运行器（在 Node v24.22.1 上通过），无任何第三方依赖，无需 `pnpm install`。
- 测试使用临时目录与 fake 网关/Host/git/用户动作来源/验证端口，不接触真实 profile、会话存储或工作区之外的数据。
- `worktree.test.mjs` 在**临时 git 仓库**上验证真实 `git worktree add` / 复用 / 脏文件识别 / `summarizeChanges` 实际差异读取；`integration-git.test.mjs` 在同一类临时仓库上验证真实 `merge`（成功合入、冲突检测与本次合并撤销、目标分支/提交绑定、脏目标拒绝）；`cleanup-git.test.mjs` 在同一类临时仓库上验证真实清理端口（`inspectWorktree` 干净/已合并/未合并/缺目标分支、删除已合并干净 worktree、拒绝删脏 worktree/未注册路径、只删已合并 `central-agent/` 本地分支、拒绝目标分支/非任务分支/未合并分支、重复删除幂等）；环境没有 git 时这些文件整体 skip。**不会操作本仓库或其他真实 worktree。**
- 覆盖接缝：`CentralAgentService`（提交/补充/回报/审查/验收/批准/进入实施/实施审查与返工/验收/集成/停止/核实/恢复/恢复包/通知/投递恢复/跨工作区总任务与统一方案/知识维护）、批准校验纯函数、统一方案汇总纯函数、集成串行队列、HTTP 路由映射、`HostSessionGateway` 端口映射（含取消/状态/队列移除/后台与子会话核查、`turn/end`/`user/message` 回报、`inspectDelivery` 会话日志核查）、真实 git worktree/merge 端口、知识写入端口与索引一致性纯函数、插件包形态。
- `integration.test.mjs` 覆盖票 15：验收与集成批准分离、可信用户动作、串行合并与合并后验证、冲突/验证失败证据、端口缺失 fail closed、幂等与重试、越界动作拒绝、批准过期、HTTP 路由与恢复包待决策项。
- `cleanup.test.mjs` 覆盖票 16：条件全满足才删除（先检查后删除的端口调用顺序）、任务未完成/验证未通过/脏 worktree/未合并提交/缺证据/缺端口时保留且不删除、artifacts 端口与 `preservedRefs` 两条证据路径、目标分支/原工作区/其他任务环境拒绝、删除失败如实报告部分完成、跨工作区逐子任务清理与 `partially-cleaned` 可重试、幂等 `already-cleaned`、无 worktree 的 `not-applicable`、任务视图/侧栏/恢复包/通知/HTTP 路由、集成完成后自动清理（注入 artifacts 端口）与未注入时跳过；`cleanup-git.test.mjs` 覆盖真实 git 清理端口。
- 崩溃/重启模拟：`delivery-recovery.test.mjs` 让宿主 `prompt` 悬挂制造「已 saved、正文已在 outbox、宿主未返回」的真实持久状态，然后用**同一数据目录重建服务实例**模拟重启；用可控的 `inspectDelivery` 证据表达「宿主收到/未收到/已回执/无法核查」。不伪造内部状态。
- `execution-reconciliation.test.mjs` 覆盖票 18：实施中崩溃（会话结束/回合未完成、无核查能力、会话仍运行）三种核查结论与「不重建会话/不重放提示」断言；回合已结束但报告未落盘的按证据续接（不重投原提示、只派发审查）；旧停止代次尝试隔离进历史且迟到回合结束不触发审查/复盘；停止核实中只给收敛证据、随后 `verifyStop` 语义不变；集成 `queued`/`merging`（未合并/已合并/无法确认）/验证失败与跨工作区部分集成；显式路由/报告查询/恢复包字段/`createService` 启动自动对账。
- `recovery.test.mjs` 覆盖票 11：恢复包内容与字段、重启后恢复、缺口/孤儿记录与存储版本显式报错、通知分级（含提问与补充投递失败）与窗口去重、恢复后续作（批准/开始实施/澄清补充/补充要求/回答问题）与原尝试绑定、恢复/通知路由、旧 `state.json` 兼容。
- `retrospective.test.mjs` 覆盖票 22：审查通过/验收后的复盘登记与独立只读会话派发、三段式草稿与内容哈希、幂等与迟到结果、单并发、开关关闭、失败可查且不改变业务结果、政策缺失/读取异常降级、确认只追加任务记录（Vault/工作区/数据目录快照不变）、确认边界与路由。
- `cross-workspace-plan.test.mjs` 覆盖票 19：多工作区提交 → 总任务/子任务/并行只读会话、子任务报告与统一方案字段（范围/依赖顺序/验收条件/证据引用）、单子任务失败与只读违例隔离、越界依赖与成环阻断、并发回报只登记一个方案版本、批准范围绑定与集合外拒绝、总任务视图/侧栏/恢复包查询、单工作区行为不变；跨工作区实施入口由票 20 接管（批准后显式开始修改 → 逐子任务 worktree/实施会话，未审查通过不得验收）。
- `cross-workspace-execution.test.mjs` 覆盖票 20：统一批准后逐子任务确认基线/创建独立 worktree 与分支/切换 `workspace-write` 实施会话（fake git + 真实临时 git 仓库各一组）、范围外工作区/追加子任务/扩大范围 403 与未批准/方案不完整 409、脏基线逐工作区确认与取消、每个子任务独立只读审查与一轮自动返工、全部审查通过后用 `verification` 端口汇总联调证据并进入 `reviewed`、缺联调证据不得验收、验收绑定各子任务尝试/审查轮次、部分子任务实施失败进入 `needs_attention` 并展示成功/失败范围且不回滚、集成独立批准 + 按目标串行合并 + 每个子任务合并后重新验证、集成部分失败保留证据不宣称完成、总任务视图/侧栏/恢复包查询。
- `knowledge-writer.test.mjs` / `index-consistency.test.mjs` 覆盖票 23 的端口与校验纯函数：路径限制在维护根内、无删除/建目录 API、原子写入、索引条目与双链解析（临时约定）、结构化问题码。
- `knowledge-maintenance.test.mjs` 覆盖票 23 主链路：只读操作零写入、政策前置拒绝、成功应用与差异回传、并发编辑冲突与重试、越界/缺失目标拒绝、形状校验、一致性失败回滚、写入失败回滚、通知分级。`knowledge-maintenance-config.test.mjs` 覆盖“只读源不授予写权限”的注入配置；`knowledge-maintenance-routes.test.mjs` 覆盖 HTTP 映射。
- `knowledge-usage.test.mjs` 覆盖票 24 使用事实：派发成功记录条目标识/来源路径/读取时间、未接入知识源明确 `no-knowledge`、背景包可用但无条目读取成功（`no-read-entries`）、派发失败不记录、跨工作区子任务各自记录。`knowledge-reuse.test.mjs` 覆盖复用查询（文件 → 任务/尝试/时间映射、维护前事实排除、跨子任务引用）、没有后续引用/维护未应用/知识源降级三种“不宣称复用成功”口径、效果标注（无证据 `unknown`、不改任务状态、关联维护记录）与复用提醒通知（窗口去重、不改知识/任务）。`knowledge-reuse-routes.test.mjs` 覆盖四个 HTTP 路由与错误码。
- 客户端面板（票 26）：`client-view.test.mjs` 覆盖纯视图模型的空态/加载/错误、四态消息、待回答提问、待决策计数、审批动作白名单与禁用原因、证据按需展开与缺口；`client-data.test.mjs` 用 fake 路由覆盖请求方法与 JSON 形状、HTTP/网络错误归一化；`client-entry.test.mjs` 覆盖 `dsh.client` 声明、源码入口、纯视图模型约束与构建脚本形态。**不依赖 React 渲染、真实宿主或真实 profile。**

## 票 26 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 提供客户端入口（`dsh.client`，platform web）；**只有源码与构建脚本，`lib/client.js` 未构建（esbuild 未安装），安装前必须先构建**；不安装到 profile | `package.json` 的 `dsh.client = {platform:'web'}` 与 `exports['./client']`；`src/client.js` 薄 React 层；`build.mjs` 生成 `lib/client.js`。本票未构建、未入库产物、未安装，面板在构建前不可用 | `client-entry.test.mjs`；`node --check src/client.js`（仅语法） |
| 对话主区：选择工作区提交分析；显示阶段与结果摘要；歧义时显示澄清选项 | `buildSubmitRequest` / `submitOutcomeView` / `clarificationView` / `mainAreaView` / `resultSummaryView`；候选工作区带原 `taskId` 重提 | `client-view.test.mjs` |
| 补充消息四态展示，不以“已发送”冒充“已处理”；重复提交明确提示 | `messageStateView` / `messageTimeline` / `followupOutcomeView`；四步固定顺序与独立时间戳；`duplicate` 提示未产生第二条 | `client-view.test.mjs` |
| 执行会话提问以待回答卡片呈现，回答绑定原任务，卡片变为已回答 | `questionCards` / `buildAnswerRequest`；`kind:'answer'` + `questionId` + 原 `taskId`；已回答卡片显示摘要与时间 | `client-view.test.mjs` |
| 任务侧栏：工作区分组、任务列表、当前阶段、待决策数量；普通进度不刷屏 | `buildSidebar` / `decisionCount`；行内仅阶段/计数/时间；未知状态标缺口；手动刷新不轮询 | `client-view.test.mjs` |
| 证据抽屉按需请求任务详情、报告摘要、审查结论、恢复包；默认不加载正文与完整日志 | `createEvidenceDrawer` / `expandEvidence` / `evidenceSectionView`；默认全折叠；展开才生成 `GET /task` 或 `GET /recovery`，任务缓存复用；恢复包只渲染汇总/待决策/缺口 | `client-view.test.mjs`、`client-data.test.mjs` |
| 审批动作区只呈现已实现且服务端会校验的动作；不放未实现能力的假按钮 | `IMPLEMENTED_ACTION_IDS` / `actionAreaView`：10 个已实现动作按状态启用；缺可信输入禁用且 `request:null`；不含推送/部署/回滚/重试子任务 | `client-view.test.mjs` |
| 服务不可用、数据缺失、状态未知时显示明确错误或缺口，不使用模拟数据 | `describeApiError` / `buildSidebar` / `mainAreaView` / `resultSummaryView` / `evidenceSectionView` 的错误与缺口分支；无占位任务或编造摘要 | `client-view.test.mjs`、`client-data.test.mjs` |
| 不写入 Vault，不把完整执行日志复制进对话或客户端状态 | 客户端只调用既有只读/动作路由；视图模型只使用任务视图的摘要与引用字段；证据抽屉不请求日志正文；无任何写 Vault 路径 | `client-entry.test.mjs`（无 Node/Vault 导入）、`client-view.test.mjs` |
| 测试用 fake 路由覆盖空态、加载、错误、四态消息、待回答提问、待决策数量与证据按需展开；不依赖真实模型或宿主 | 三个客户端测试文件；`client-data.test.mjs` 的 fake 路由 | `node --test "tests/client-*.test.mjs"` |
| 浏览器关键操作（T29）：对话、任务选择、证据展开、独立审批与恢复状态一致 | 视图模型与动作区映射已覆盖；**真实浏览器交互未验证**（未安装/未构建/未渲染），不声称已通过 T29 浏览器冒烟 | 仅静态/单元层；浏览器验收留待安装后另行执行 |

## 票 24 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 后续任务按索引读取更新后的知识，并记录实际引用位置与适用条件 | 派发被接纳后写 `task.knowledgeUsage` / `subtask.knowledgeUsage`：`entries[]`（条目标识、来源主题索引路径、文章路径、读取时间、`scope`/`project` 适用条件）与 `reads[]`（政策/索引/文章读取链路）；未使用知识明确 `no-knowledge` | `knowledge-usage.test.mjs`、`knowledge-reuse.test.mjs` |
| 记录是否减少同类遗漏、是否被用户纠正及其不确定性，不以新增文章数代替收益 | `recordKnowledgeEffect` 只接受显式标注（`reduced-omission`/`not-reduced`/`unknown`，`corrected`）；非 unknown 必须有 `evidence[]`；无记录时 `evaluated:false` / `benefit.assessed:false`；`benefit` 只由效果记录聚合 | `knowledge-reuse.test.mjs`、`knowledge-reuse-routes.test.mjs` |
| 材料不符合准入条件时不强行写入，也不宣称真实知识闭环通过 | 维护未应用 → `maintenance-not-applied`；无后续引用 → `no-subsequent-reference`；知识源未接入 → `knowledge-source-degraded` + `reuseVerified:false`；`claims.fullLoopVerified` 固定 false；复用验证与提醒都不写知识文件 | `knowledge-reuse.test.mjs`、`knowledge-reuse-routes.test.mjs` |
| 复用的知识来源与维护记录可相互追溯 | 维护记录（`modifiedFiles`/`appliedAt`/`basis`）↔ 使用事实（`entries[].sourcePath/path/readAt`、`recordedAt`）↔ 效果标注（`maintenanceIds[]`、`evidence[]`）；查询输出「被维护文件 → 任务/尝试/时间」映射 | `knowledge-reuse.test.mjs`、`knowledge-usage.test.mjs` |

## 票 16 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 只有集成验证成功、无未提交或未合并改动、必要证据与产物已保存到不随环境清理消失的位置，才执行清理 | `taskCleanupGate`（任务 `completed` + 集成/逐子任务验证 passed）；`evaluateInspectedUnit`（`dirty`/`merged`/`unmergedCommits`）；`#checkEvidence`（`preservedRefs` 或 artifacts 端口 `preserved:true`，端口失败/缺失按未保留）；删除顺序 `inspectWorktree → removeWorktree → deleteMergedBranch` | `cleanup.test.mjs`、`cleanup-git.test.mjs` |
| 条件不满足时保留任务环境，并明确报告缺失条件 | 任一条件不满足：不调用删除端口、`task.cleanup.status='preserved'`、`preservedReasons[]` 含稳定原因码与检查依据（改动清单/未合并提交/端口状态）、产生 `decision/cleanup-preserved` 通知 | `cleanup.test.mjs` |
| 不删除原工作区、不删除远程分支、不清理用户未授权的其他分支 | 路径只来自任务记录；拒绝 `worktree-path-unsafe`（原工作区/仓库根）、`worktree-not-owned`/`branch-not-owned`（其他任务）、`branch-is-target`（目标分支）、`branch-not-task-branch`（非 `central-agent/` 分支）；清理端口只有本地 `worktree remove` / `branch -d`，无 push/远程分支操作 | `cleanup.test.mjs`、`cleanup-git.test.mjs` |
| 清理后仍可追溯任务、证据引用与集成记录 | `task.cleanup`（时间、范围、逐单元结果、保留原因、`evidence.preservedRefs`/artifact 引用）、`history/environment-cleanup`、任务视图 `cleanup`、侧栏 `cleanupStatus`、恢复包 `capabilities.cleanup=true` + `cleanups[]`、通知记录；清理不改任务 `completed`/`integration`/`acceptance` 事实 | `cleanup.test.mjs`、`recovery.test.mjs` |
| 跨工作区逐子任务清理；部分不满足时保留该子任务环境、其余可清理但总任务 `partially-cleaned` | `collectCleanupUnits` 逐子任务 + `summarizeCleanupStatus` 聚合；单子任务脏/未合并只保留该单元，其他单元照常删除；再次显式清理可补齐 | `cleanup.test.mjs` |
| 删除失败如实报告部分完成，不宣称成功 | `removeWorktree` 失败 → 单元 `failed` 且不删分支；分支删除失败 → `partial`（`removedWorktree=true, deletedBranch=false`）；`failed`/`partially-cleaned` 通知与 `error.code` 如实记录 | `cleanup.test.mjs` |

## 票 18 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 实施或集成中断后，先核查工作区与 worktree 实际状态、提交、后台操作和当前有效会话归属，再决定续接动作 | `execution-reconciliation.js`：先 `inspectSession`/`inspectDelivery`/`inspectBackground`/`git.inspect`+`summarizeChanges`/`git.inspectMerge` 只读取证；`classifyAttemptOwnership` 判定当前/旧代次/停止中/孤儿；只有证据充分才续接 | `execution-reconciliation.test.mjs` |
| 结果不明的操作不被自动重复执行；无法确认时等待用户决定并说明风险 | 无 merge/commit/ensureWorktree/createSession/prompt 写路径；确认未合并→标失败待重新批准；确认已合并→补记并只续跑验证；无法确认→`needs_attention` + evidence + `decision` 通知 | `execution-reconciliation.test.mjs`（断言 fake git 无 `merge`、网关无 `create/prompt`） |
| 旧执行尝试的迟到报告进入历史，不覆盖当前状态，不重复触发审查或复盘 | 旧停止代次/被更新尝试取代/已确认停止的开放尝试 → 标 `superseded` + `history`；之后的 `onSessionTurnEnd` 由既有守卫只进历史；断言 `reviews`/`retrospectives` 不变 | `execution-reconciliation.test.mjs` |
| 恢复后的任务身份、批准范围与证据引用保持一致 | 对账只读写既有 task/attempt/approval 字段，不创建任务、不改批准；集成续跑前用 `assertIntegrationApprovalUsable`（目标/验收/方案版本/worktree）fail closed；任务视图/恢复包直接引用原 `approvalId` 与证据 | `execution-reconciliation.test.mjs` |

## 票 23 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 仅明确的维护请求触发写入；普通查询、审计与总结确认保持只读 | `requestKnowledgeMaintenance` 是唯一调用知识写入端口的入口；测试对比查询/审计/复盘确认/验收前后的写端口调用为 0 | `knowledge-maintenance.test.mjs` |
| 按真实知识政策与既有整理 Skill 执行，只修改授权范围内受影响的对象 | 政策前置（不可读即 409 拒绝、零写入）；`changes` 为唯一写授权 + 可选 `scope.paths` 白名单；主题→目录映射未知不猜；不解释政策文本、不生成内容 | `knowledge-maintenance.test.mjs`、`knowledge-maintenance-config.test.mjs` |
| 写入前发现用户并发编辑并协调，不覆盖未读取的新内容 | 预检全部目标 `baseHash`；不一致 409 `concurrent-edit` + `details.conflicts[]`，零写入；重新读取后重试可成功 | `knowledge-maintenance.test.mjs` |
| 维护后受影响文章的索引与双链可解析，并回传修改差异与来源 | 默认校验器检查索引条目/双链；成功回传 `modifiedFiles`、每处前后摘要/哈希/字节数、`basis` 与政策引用；不通过回滚并报告 | `knowledge-maintenance.test.mjs`、`index-consistency.test.mjs` |
| 材料不符合准入条件时不强行写入，保留复盘或说明缺失 | 政策不可读/缺依据引用/目标不存在/空内容/越界/并发冲突 → 明确错误码且不写；维护不改任务与复盘记录；`knowledgeMaintenance` 表留痕 | `knowledge-maintenance.test.mjs` |
| 不自动发布：不改 Skill/角色/权限/profile，不删除文件，不创建第二知识库 | 写端口只有 read/write、无 delete/rename/mkdir，只写已存在文件；维护根显式配置，只读源不授予写权限 | `knowledge-writer.test.mjs`、`knowledge-maintenance.test.mjs`、`knowledge-maintenance-config.test.mjs` |
| 维护成功/冲突/失败产生关键事件通知 | `delivery/knowledge-maintenance-applied`、`decision/knowledge-maintenance-conflict`、`decision/knowledge-maintenance-inconsistent`、`failure/knowledge-maintenance-failed`、`failure/knowledge-policy-unavailable`（复用票 11） | `knowledge-maintenance.test.mjs` |

## 票 22 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 每个任务使用独立于执行者与审查者的上下文生成简短复盘草稿，不阻塞已通过审查的结果回传 | 实施审查通过/纯分析验收后同步登记（不建会话）；`runRetrospectives()` 后台派发独立只读复盘会话，只接收事实引用与摘要 | `retrospective.test.mjs` || 用户确认或纠正后只追加任务记录中的确认结果，不写 Vault/Wiki/索引/报告目录 | `confirmRetrospective` 只追加 `confirmations[]`（`by`/`at`/`contentHash`/纠正内容）；确认前后 Vault、工作区、数据目录快照一致 | `retrospective.test.mjs` |
| 后台复盘单并发、可关闭；关闭后不派发新复盘，失败可见且不改变业务结果 | `runRetrospectives` 单并发与 `busy`；`setRetrospectiveEnabled(false)` 后 `disabled` 且不建会话；失败写 `retrospective.status='failed'` + failure 通知，任务业务状态不变 | `retrospective.test.mjs` |
| 知识政策不可读时暂停知识提炼，仅保留执行事实、审查结论与缺口说明 | `composeRetrospectiveRecord` 降级：丢弃原因假设/可复用候选（保留计数）、保留执行事实与 `gaps`、`note` 标注；`readPolicy` 缺失/抛错均降级 | `retrospective.test.mjs` |
| 同一任务同一报告事件最多一次默认复盘；重复/迟到结果只入历史 | `scheduleInDraft` 幂等 + 每任务一份复盘；重复审查/复盘回报只写 `history`，不覆盖草稿 | `retrospective.test.mjs` |
| 复盘就绪、复盘失败产生关键事件通知 | `delivery/retrospective-ready`、`failure/retrospective-failed`（复用票 11 通知模块） | `retrospective.test.mjs` |

## 票 15 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 用户验收与集成批准分别记录，互不替代，也不因审查通过自动视为验收 | `acceptResult` 只写 `task.acceptance` 并进入 `accepted`；`approveIntegration` 是独立动作，写 `kind:'integration-approval'` 并绑定 `acceptanceId`；未验收 409 `task-not-accepted` | `integration.test.mjs` |
| 未获集成批准不执行合并；批准集成不含推送、部署或远程分支操作 | 合并只在 `approveIntegration` 通过可信用户动作后排队执行；越界动作 400；真实/ fake git 端口只暴露 `merge`，测试断言 push/deploy/deleteRemoteBranch/rollback 端口零调用 | `integration.test.mjs`、`integration-git.test.mjs` |
| 同一集成目标串行合并，每个任务合并后重新验证，不并发覆盖 | `integration-queue.js` 按仓库+目标分支串行；每轮 `merge` 后调用 `integrationVerification.verify`，只有显式通过才 `completed`；并发测试断言 `maxActiveMerges=1` 且 merge/verify 成对 | `integration.test.mjs`、`integration-queue.test.mjs` |
| 集成验证通过后才标记完成；失败保留证据并回到用户决定 | 验证失败/冲突 → `integration_failed` + `attention.code` + `integration.evidence`/`integration.merge`/`integration.verification` 保留 + `failure` 通知 + `history`；不自动回滚其他已完成任务 | `integration.test.mjs`、`integration-git.test.mjs` |

## 票 21 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 按主索引、主题索引、具体文章次序读取，记录实际路径、来源与适用范围 | `buildKnowledgeContext` 的 `trace`（路径/读取时间/来源摘要）+ `entries[].scope/project/sourcePath`；政策不可读不读索引 | `knowledge-context.test.mjs`、`knowledge-source.test.mjs` |
| 只构建当前任务所需最小背景包，不整库加载、不注入无关项目专属经验 | `DEFAULT_KNOWLEDGE_LIMITS`（主题/条目/字符）+ `omitted`/`truncated`；`## 项目：<key>` 范围匹配与 `project-mismatch` 隔离 | `knowledge-context.test.mjs` |
| 政策/索引/文章不可读时展示缺口并降级；不编造、不自行修复 | `gaps` 四类缺口码；`status='degraded'` + `note`；不跳过索引读取；不写回 | `knowledge-context.test.mjs` |
| 不因读取而修改 Wiki、索引或原始资料 | 文件知识源只用 `open(path,'r')`；测试对比读取前后目录、mtime 与内容 | `knowledge-source.test.mjs` |
| 派发时背景包附到任务记录与提示词，无知识来源时标注降级且不阻塞 | `#dispatch` 构建 `task.knowledge` 并传入 `buildAnalysisPrompt`；读取失败仍 `dispatched` | `knowledge-dispatch.test.mjs` |

## 票 14 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 审查在执行会话之外的上下文进行，读取实际差异、验证证据与基线 | 实施回合结束创建新的 `read-only` 审查会话（cwd=worktree）；协调层 `git.summarizeChanges` 读取实际差异作为输入 | `implementation-review.test.mjs`、`worktree.test.mjs` |
| 审查不得修改实现代码；额外副作用须另行授权 | 审查尝试 `read-only` + `assertAction` 403；报告声称写入判 `review-write-violation` | `implementation-review.test.mjs` |
| 执行者自报成功但检查失败时，任务不得进入用户验收 | 审查 `blocked` → 返工/`needs_attention`，`acceptResult` 409；代码任务 `reviewed` 后验收只进入 `accepted`（票 15），不直接完成 | `implementation-review.test.mjs` |
| 原批准范围内允许返工一轮并复审；仍阻断或需扩大范围时通知用户，不无限循环 | `decideImplementationReviewOutcome` + `review-outcome.js`；返工复用原实施会话；第二轮 blocked / `scopeExpansion` → `needs_attention` | `implementation-review.test.mjs` |
| 任务视图分别展示执行自报、客观验证、独立审查结论与未验证项 | `task.selfReport` / `objectiveVerification` / `review` / `unverifiedItems` 独立字段 | `implementation-review.test.mjs` |
| 重复/迟到审查结果只处理一次，旧尝试结果只入历史 | 原子认领 + `history`；返工会话与实施会话共用 sessionId 时按当前运行尝试归属 | `implementation-review.test.mjs` |

## 票 17 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 在保存后未投递、已投递未消费、已消费未回报等时点中断并重启，恢复后消息状态与证据一致 | `delivery-outbox` + `delivery-recovery.js`：`saved` 有认领时按宿主日志判定；`admitted`/`seen` 只按证据推进 | `delivery-recovery.test.mjs` |
| 已保存未投递的输入可继续投递；已消费输入不重复派发为新业务命令 | `redeliverSaved` 用同一 `messageId`/`requestId` 重投；`admitted`/`seen` 永不重投（`restarted.calls.prompt` 断言为 0） | `delivery-recovery.test.mjs` |
| 无法确认结果时进入等待核查并向用户说明，不承诺外部副作用恰好执行一次 | `needs_attention`（`cannot-confirm-delivery` / `session-ended` / `invalid-target` 等；核查失败原因写在 `detail`/`basis`）+ 恢复报告 + 任务视图 `deliveryRecovery.needsAttention` + 票 11 待处理通知 | `delivery-recovery.test.mjs` |
| 恢复过程中不创建重复任务、不覆盖其他任务状态 | 恢复只读旧事实 + 守卫式写入（状态/认领未变才应用）；不调用 `createSession`；另一任务事实逐字段不变 | `delivery-recovery.test.mjs` |
| 任务/尝试/会话失效时如实标注、不静默丢弃 | `invalid-target` / `attempt-ended` / `task-missing` / `session-missing` / `session-ended`，消息记录保留 | `delivery-recovery.test.mjs` |
| 恢复报告可查询 | `state.recovery.latest` + `getRecoveryReport()` + `GET /api/central-agent/delivery-recovery` + `POST /api/central-agent/delivery-recover` | `delivery-recovery.test.mjs` |
| 真实宿主可提供核查证据 | `HostSessionGateway.inspectDelivery`（只读会话持久化日志，不调用模型） | `host-gateway.test.mjs` |

## 票 11 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 新会话恢复活跃任务索引、待决策项、批准引用与未交付结果，不复制聊天/日志 | `recoveryPackage()` / `buildRecoveryPackage`：索引只含摘要与引用，不含描述/报告正文 | `recovery.test.mjs` |
| 恢复以持久任务记录为准，不依赖旧聊天摘要 | 重启后恢复；缺口写 `gaps`；`state.json` 版本不符显式失败 | `recovery.test.mjs` |
| 普通进度只落记录，关键事件主动通知；证据按需展开 | `notifications.js` + 服务关键事件钩子；`listNotifications`；详情走 `getTask` | `recovery.test.mjs` |
| 恢复后的任务操作作用于原任务与原执行会话绑定，不产生影子任务 | 原任务 `attemptIds` / `handoff.from.attemptId` 绑定；`state.tasks` 数量不变 | `recovery.test.mjs` |
| 任务/尝试不可用（缺失、版本不符）如实标注 | `current-attempt-missing`、`orphan-*`、`store/bad-version` | `recovery.test.mjs` |

## 票 13 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 停止先持久阻止该任务的后续派发，再对活动执行发起取消 | `requestStop` 原子写 `stopEpoch`/`stopping` 后才调用 `cancelSession`；栅栏错误码覆盖分析/补充/批准/实施/审查 | `stop.test.mjs`（取消回调中核对落盘状态）、`stop-routes.test.mjs` |
| 处置残留待处理输入、后台操作与迟到唤醒；未取得停止证据时状态保持核实中 | 队列项 `updateQueue(remove)`/消息 `superseded`；`jobs.kill`/`subagents.interrupt`；`verifyStop` 与 `verification.issues`；迟到报告只进历史 | `stop.test.mjs`、`stop-host-gateway.test.mjs` |
| 不自动回滚已有改动，报告停止时已产生的文件与外部影响 | `effects.rollback='not-performed'`；报告 worktree/实施会话/基线/消息计数；不调用 git 端口 | `stop.test.mjs` |
| 停止结果分为已确认停止、仍在取消、无法停止，并说明原因 | `stopped` / `stopping` / `stop_failed` + `verification.issues`（fatal/residual）+ `attention.code`；`stopped`/`stop_failed` 产生 `stop` 通知 | `stop.test.mjs`、`stop-routes.test.mjs` |
| 单个任务停止不影响其他已获准任务的正常执行 | 停止只作用于该任务的尝试与栅栏；其他任务照常补充/分析/审查 | `stop.test.mjs` |
| 再次核实与停止后显式恢复 | `verifyStop`（stopping/stop_failed → stopped 幂等）；`resumeTask` 解除栅栏且代次/批准/证据不变 | `stop.test.mjs`、`stop-routes.test.mjs` |
| 停止结果进入恢复包，换中枢会话后可继续核实/恢复 | `capabilities.stop=true`、`phase='stop'`、`recentStops`、`pendingDecisions` 的 `verify-stop`/`resume-task` | `stop.test.mjs` |

## 票 12 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 批准绑定版本、工作区与范围；批准后不建 worktree | `approvals` 表 + `task.plan.version`；`approvePlan` 不调用 git/网关 `createSession` | `implementation.test.mjs`、`approval.test.mjs` |
| 真正开始改代码前确认基线并创建/复用 worktree，修改落在隔离环境 | `git.inspect` → `git.ensureWorktree`，实施会话 cwd=worktree、`workspace-write` | `implementation.test.mjs`、`worktree.test.mjs` |
| 过期/伪造/跨工作区/扩大范围批准被拒绝；模型声称获批无效 | `approval-*` 错误码；来源必须经 `userActionResolver` | `implementation.test.mjs`、`approval.test.mjs` |
| 未提交修改不自动 stash/提交/复制，先由用户决定 | 脏基线返回 `baseline_confirmation_required`；`head-only` / `cancel` | `implementation.test.mjs` |
| 非 Git 工作区不进入实施，也不以原目录修改回退 | `workspace-not-git`，状态保持 `approved`，不建会话 | `implementation.test.mjs` |
| 分析 → 实施可交接新会话，身份/批准/证据不变 | `handoffs` + `task.implementation`；报告与批准引用不变 | `implementation.test.mjs` |

## 票 10 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 补充到达原任务绑定执行会话，不建重复任务、不派发到其他工作区 | `addFollowup` 校验任务/尝试/会话绑定后复用原 `sessionId` 与稳定 `requestId` | `followup.test.mjs`、`followup-host-gateway.test.mjs` |
| 任务/尝试不存在、已结束、不可接收时明确报错 | 404 `task-not-found` / 409 `task-has-no-attempt` / `task-not-accepting-followup` / `attempt-not-accepting` / `attempt-session-missing` | `followup.test.mjs`、`followup-routes.test.mjs` |
| 区分已保存/已投递/已处理，不拿接纳或空闲当处理证据 | `saved → admitted → seen → processed` 状态机；仅 `accepted:true` 停在 `admitted`；`processed` 需执行会话 `followup-ack` 回执 | `followup.test.mjs`、`followup-host-gateway.test.mjs` |
| 同一请求重复提交不产生重复业务命令，重试幂等 | `messageId` 去重（含并发同键）；`failed` 允许同键重试并记录 `deliveryAttempts` | `followup.test.mjs`、`followup-routes.test.mjs` |
| 迟到/重复报告进历史，不覆盖当前状态、不重复审查 | `history` 表 + 原子认领；重放报告只记录摘要，不派发审查 | `followup-history.test.mjs` |
| 执行会话提问经中枢呈现，回复绑定原任务 | `question_pending` + `pendingQuestions`；`kind:'answer'` 经同一补充通道回复并标记 `answered` | `followup-questions.test.mjs`、`followup-routes.test.mjs` |
| 普通日志不进中枢，只留消息元数据与摘要 | 消息只存摘要/长度/哈希；报告与历史只存摘要；测试断言转录标记不落盘 | `followup.test.mjs`、`followup-history.test.mjs` |

## 票 09 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 接受工作区+任务描述，创建执行会话，持久化宿主实际返回的会话 ID | `submit` / `sessionId` 持久化 | `submit.test.mjs`、`host-gateway.test.mjs` |
| 目标/归属歧义先提问、不派发 | `clarification_required`（缺少工作区 / 已有任务的工作区不匹配） | `submit.test.mjs`、`query-routes.test.mjs` |
| 只读意图显式（sandbox 模式）、实现层拒绝实施类动作 | `sandboxMode:'read-only'`、`readOnlyEnforced` 校验、`assertAction`、报告违例检测 | `submit.test.mjs`、`analysis-review.test.mjs` |
| 结果附证据引用，独立审查记录 passed/blocked | `reports.evidence` + 独立 `review` 会话 | `analysis-review.test.mjs` |
| 非 Git 可分析；任务状态可查询 | `workspace.isGit=false`；`getTask/listTasks` + 路由 | `submit.test.mjs`、`query-routes.test.mjs` |
| 普通执行日志不进入中枢 | 只存摘要/证据；转录标记不落盘、不回传 | `analysis-review.test.mjs` |

## 票 19 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 中枢将一个需求拆分为多个工作区子任务，分别在对应工作区建立独立分析会话 | `subtasks.js`：总任务 `kind:'cross-workspace'` + 每工作区 `subtask`/`attempt`/`session`；`submit` 多工作区分支；并行只读派发 | `cross-workspace-plan.test.mjs`、`submit.test.mjs` |
| 子任务经协调层共享接口约定与证据引用，不复制全部会话内容到中枢 | 子任务报告 `interfaces` / `dependsOn` / `modifications` / `acceptance` 结构化字段；`unifiedPlan.interfaces` / `evidenceRefs`；转录标记不落盘断言 | `cross-workspace-plan.test.mjs` |
| 汇总的统一方案包含各工作区修改范围、依赖顺序与验收条件 | `plan-aggregation.js`：`subtasks[].modifications/acceptance`、`dependencies`、`dependencyOrder`（Kahn 拓扑） | `cross-workspace-plan.test.mjs` |
| 方案范围之外的工作区不被自动纳入，需重新批准 | 方案 `workspaces` 只来自总任务；`normalizeApprovalWorkspaces` 集合外 403；`assertApprovalUsable` 复用校验 | `cross-workspace-plan.test.mjs`、`approval.test.mjs` |
| 单个子任务失败/阻断不阻塞其他子任务；总任务不因此判完成 | 并行 `Promise.allSettled` 派发；失败只写该子任务；全部终态后 `plan_incomplete` / `needs_attention`，`acceptResult` 不完成 | `cross-workspace-plan.test.mjs` |
| 总任务视图可查询子任务状态、方案版本、覆盖工作区与待决策项 | `getTask().subtasks/unifiedPlan/pendingDecisions`；`listTasks()` 摘要；恢复包待决策与结果摘要 | `cross-workspace-plan.test.mjs` |
| 单工作区提交保持既有行为不变 | 单工作区仍走既有 `#dispatch`/审查/批准流程，不生成总任务 | `submit.test.mjs`、`analysis-review.test.mjs`、`implementation.test.mjs` |

## 票 20 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 一次批准覆盖已列明工作区与子任务，各子任务在独立 worktree 执行，不越界修改其他工作区 | `cross-workspace-execution.js#startImplementation`：按 `approval.subtaskIds` 逐子任务 `inspect` → `ensureWorktree`（独立路径/分支）→ `createSession(sandboxMode:'workspace-write')`；提示词只给本子任务 worktree、修改范围与统一方案证据引用；`workspaces`/`subtaskIds` 只能收窄 | `cross-workspace-execution.test.mjs`（fake git + 真实临时 git 仓库） |
| 总任务需汇总各子任务独立审查结论与联调证据，才可进入用户验收 | 每子任务实施回合结束派发独立只读审查；全部 `passed` 后 `jointVerification` 调用注入验证端口；缺证据时验收 409 `task-not-reviewable` | `cross-workspace-execution.test.mjs` |
| 新增工作区或范围扩展时暂停相关执行并重新申请批准 | `assertApprovalUsable` 逐工作区 403 + `approval-subtask-out-of-scope` / `approval-scope-expanded` 403；拒绝时零 git 操作、批准仍可用 | `cross-workspace-execution.test.mjs`、`approval.test.mjs` |
| 部分子任务集成成功、部分失败时如实展示各范围状态，不宣称总任务完成，也不擅自回滚已成功部分 | `#executeCrossWorkspaceIntegration` 逐子任务记录 `subtasks[]` 合并/验证结果；失败 → `integration_failed` + `integration.evidence`（succeeded/failed）；不调用回滚操作 | `cross-workspace-execution.test.mjs` |
| 子任务级独立审查与一轮返工 | `onSubtaskImplementationTurnEnd` 记录自报/实际差异/未验证项并派发审查；`onSubtaskReviewTurnEnd` 按 `decideImplementationReviewOutcome` 通过/返工/交回用户；返工复用原实施会话 | `cross-workspace-execution.test.mjs` |
| 部分子任务实施失败如实呈现、不判完成、不回滚 | `#refreshMaster` 汇总 succeeded/failed/pending 写 `attention.details`；其他子任务继续执行但不改总任务结论 | `cross-workspace-execution.test.mjs` |
| 查询与恢复可列出各子任务阶段、worktree、审查结论与联调证据状态 | `getTask().crossWorkspaceExecution` / `subtask` 执行字段 / `listTasks` 摘要 / 恢复包 `crossWorkspace` 与 `pendingDecisions` | `cross-workspace-execution.test.mjs` |

## 明确未实现 / 降级

### 本次双轴审查后仍未修复（范围外，如实记录，不声称已修好）

- **客户端面板未构建、不可用**：`lib/client.js` 需要 esbuild 构建，当前环境未安装 esbuild，也未执行构建/安装；**安装前必须先构建**，构建前不能声称面板可用。
- **审查无受限验证命令通道**：审查仍只依赖只读 sandbox 与提示词，不能独立复跑测试/受限命令；执行者自报的验证结果只能列入未验证项。
- **补充/提问只覆盖分析尝试**：`addFollowup` 只派发到原任务当前运行中的**分析**尝试；实施/审查/子任务会话没有补充通道。也没有任务内补充消息的串行队列——并发补充依赖宿主队列与 `messageId` 去重，不保证严格顺序。
- **出站请求无投递前持久化**：分析、实施、审查的 `prompt` 出站请求仍在宿主接纳后才写消息记录；崩溃窗口内的已发请求不保证可恢复对账（票 17 只覆盖补充通道）。
- **真实运行态未验收**：真实 DSH profile、真实模型、真实 Vault、真实只读/workspace-write 沙箱与浏览器 exact 路由均未做运行态验收。
- **命名**：对外包名与 API/路由前缀统一为 `central-agent`，中文文档统一称“中枢”；内部历史标识（`HubError`、`src/hub-service.js`、`hub-analysis-*` id）保留（见下方「命名取舍」），避免大范围重命名风险。
- **真实 Vault 接入（票 21）**：现有政策、主索引、主题索引与整理 Skill 入口缺失（见 `research/vault-readiness.md`），本实现只在临时目录样例与 fake 上验证链路；真实 Vault 未读取、未验证，默认部署必然降级为 `missingPolicy`（任务照常派发、标注「无知识依据」）。不补写政策、不初始化 Vault、不新建索引。
- **索引解析格式（票 21）**：`parseMarkdownIndex` 是本实现定义的临时约定（链接条目 + `## 全局` / `## 项目：<key>` 范围标题），不是真实知识政策。真实格式就绪后需替换解析器并回归；在此之前不能声称「真实知识索引读取通过」。
- **知识维护（票 23）已实现机制，但真实闭环未验证**：
  - 真实知识政策内容、主索引/主题索引格式与 `knowledge-curation` Skill 入口仍未确认（见 `research/vault-readiness.md`）；本实现只在临时目录样例与 fake 端口上验证「政策可读 → 范围受限写入 → 并发检测 → 一致性校验/回滚 → 差异回传」，**没有读取或写入真实 Vault**，也不能声称「真实知识维护闭环通过」。
  - 维护**内容**由调用方在政策与整理 Skill 下准备好后传入；本实现不生成、不猜测文章/索引内容，不解释政策文本，不自动选择主题或索引。
  - **来源优先级与 Speckit 只读边界由知识政策拥有**，其条款未知；本实现只要求政策可读、把 `basis[]`（报告/审查/复盘等引用）如实回传，不自行判断来源等级、不读取 Speckit 归档、不扩大只读边界。
  - 默认索引/双链校验器是**临时约定**（与票 21 `parseMarkdownIndex` 一致）；真实格式就绪后必须替换或注入替代校验器，否则只能校验本约定。
  - 维护请求必须挂在已存在的任务上（`taskId` 必填）以便复用通知去重；「无任务上下文的知识维护」没有入口，需新契约。
  - 维护来源已改为可信用户动作（`userActionResolver`，`kind:'knowledge-maintenance'`）：未注入/校验失败 403 且零写入；`requester` 由可信动作 actor 派生。真实 DSH 的用户动作注册表仍**未接入**，因此真实宿主默认会 fail closed（403），需要宿主先接线；HTTP 层鉴权与 Origin 校验仍由宿主连接层负责。
  - 维护请求只更新**已存在**的文章/索引文件，不新建文章、不新建索引、不删除文件；「新建/拆分/删除文章」若被政策允许，需要另立契约（涉及删除与索引重建）。
  - **没有维护的崩溃恢复**：写入使用同目录 tmp + rename 原子替换，但「多文件写入中途进程崩溃」不会自动回滚（维护记录只在本次请求结束时落盘），可能留下完成一半的多文件状态与临时文件；重启对账属后续票。并发维护请求只在**单实例内**串行化，单文件存储本身按单进程设计，没有跨进程锁。
  - 复盘 `reusableCandidates` 仍**不会自动送入维护**；本票只提供显式入口，复盘确认不触发任何写入。复用的读取级验证属票 24（见下）。
  - 政策不可读时只拒绝维护并留失败通知；不补写政策、不初始化 Vault、不新建索引。
- **知识复用验证（票 24）只到「读取级」，且真实闭环未验证**：
  - **复用证据是读取级**：`reuseVerified=true` 只表示维护后有任务按索引读到并在背景包里引用了被更新文件（`entries[]`/`reads[]` + `readAt`），**不证明模型在实际结论中引用了它，也不证明知识产生了效果**。当前分析报告契约没有「知识引用」字段，协调层无法从报告结论反查引用；若要对报告正文做引用核对，需要扩展报告契约（属后续票）。
  - **收益只能来自显式效果标注**：没有效果记录时查询明确返回 `unknown` / `benefit.assessed:false`，不会用文章数或引用数代替；也不从审查 verdict 自动推断效果（审查结论契约没有该字段）。`by` 仍由调用方传入（范围外，未接用户动作鉴权；验收/知识维护已 fail closed）。
  - **真实 Vault 未接入时无法验证真实复用**：未接入知识源或后续背景包全部降级时，查询标注 `knowledge-source-degraded` 并拒绝宣称复用；默认部署下真实复用无法验证。当前只在临时目录样例与 fake 上验证链路。
  - **路径匹配的边界**：维护记录保存的是维护根内相对路径，使用事实保存 Vault 内读取路径；两者按「绝对路径后缀」匹配（不比对正文）。若维护根与只读知识源不是同一个根、文章被移动/改名、或索引路径与实际文章路径不一致，会表现为「未引用」——查询如实报告，不猜测补偿。
  - **只覆盖派发时的使用事实**：本实现记录的是「派发成功时背景包读到了什么」，不追踪执行会话之后是否真的打开文章、是否在结论里引用；补充要求/后续回合不再重复记录使用事实。
  - **没有后台扫描与自动提醒 worker**：复用提醒只在显式调用 `checkKnowledgeReuse` / 路由时计算并写通知；没有定时器扫描「维护后 N 个任务未引用」，通知同样只有待处理记录、未实现投递/确认（与票 11 缺口一致）。
  - **不自动闭环**：提醒与查询都不自动重试维护、不修改知识、不改任务状态、不派发新的执行会话。
- **复盘的运行时边界（票 22）**：后台运行器由宿主适配层在回合结束/启动时触发（或手动路由触发），**没有定时器 worker**；进程在复盘会话运行中崩溃会留下 `running` 记录，需要人工/票 18 对账（启动时只补派 `queued`）。复盘会话超时、重试、取消未实现。
- **复盘用户确认鉴权（票 22）**：`by` 仍由调用方传入，未接宿主真实用户动作注册表（本次范围外；验收与知识维护已 fail closed，复盘确认不在同一授权链）；确认不触发报告保存或知识维护许可。
- **背景包内容边界（票 21）**：只含引用与摘要，摘要取自主索引/主题索引；文章正文不进入任务记录、提示词与 `state.json`。索引没有摘要的条目只保留引用。ADR/决策没有独立解析，按主题索引条目处理。
- **「必须依赖项目约束」判定（票 21）**：本实现没有「该任务必须依赖某项目约束」的输入或策略，因此知识缺口一律按契约降级继续（`degraded` + 提示词标注），不会自动暂停任务；若政策要求某些任务必须停等，需要新契约与输入字段。当前只保证不编造约束、不把缺口当依据。
- **知识背景包上限与展示**：默认上限是工程选择（可配置）；票 26 面板不提供知识面板或知识证据分区，只通过任务视图与提示词暴露。
- **客户端面板与批准 UI（票 26）**：面板已提供对话主区、侧栏、证据抽屉与动作区，但**未构建、未安装、未在真实 DSH Web 渲染验收**；安装前必须先构建 `lib/client.js`（需要 esbuild，当前未安装）。真实浏览器能否直接访问 `connection.fetch` 路由尚未验收（见下节）。批准/验收/知识维护动作都要求宿主注入可信用户动作校验端口（未接线时 403），面板对应按钮禁用并说明原因。路由层没有鉴权与 Origin 校验（由宿主连接层负责）。
- **通知投递与确认**：只生成持久化通知记录并支持读取，**未实现投递状态流转（ack）、按通知唤醒宿主模型或面板角标**。待处理通知会一直保留；后续票需要定义“已投递/已确认”并清理，避免把记录当已通知。
- **停止（13）已实现，但有明确降级**：
  - 取消是**尽力**语义：宿主 `cancel` 只保证取消已请求；没有后续宿主状态证据时任务停在 `stopping`，需要 `verifyStop` 反复核实，不会自动宣称已停止。
  - 宿主未挂载 `jobs` / `subagents` 服务时后台操作不可核查，停止保持 `stopping`（`background-unverifiable`），需用户再次核实或显式恢复/放弃。
  - 停止确认后恢复只解除栅栏，**不复活已终止的执行尝试**（任务进入 `needs_attention`）；同一任务重新派发属后续票据。
  - 停止本身不核查执行会话内部的文件改动与外部副作用，只报告中枢已有事实，`effects.externalEffects.unverified=true`；进程重启后的执行/集成对账（票 18）会读取 worktree/`HEAD`/目标分支做只读核查，但同样**不承诺**覆盖会话内部的全部外部副作用。
  - 后台任务/子会话的处置依赖宿主 `ctx.jobs.kill` / `ctx.subagents.interrupt` 的可用性与权限，失败项如实进 `verification.issues`，不宣称已停止。
- **执行/集成中断对账（18）已实现，但有明确缺口**：
  - 只读核查依赖宿主/git 端口：`inspectSession` / `inspectDelivery` / `inspectBackground` / `git.inspect` / `git.inspectMerge` 任一缺失或失败时，对应结论进入 `needs_attention` 并写入报告 `gaps`，不猜测已停止/已合并。
  - 「回合已结束但报告未落盘」的续接依赖宿主日志里的最后 assistant 文本；文本缺失或无法被既有报告解析器接受时停在 `needs_attention`，不从部分证据重建报告。
  - 显式对账（`source:'manual'`）跳过 `dispatching` 尝试，避免与仍在进行的派发竞争；真实重启后的首次对账（`source:'startup'`）才处理这类崩溃残留。
  - 跨工作区**逐子任务实施/审查**的中断不续跑子任务状态机，只读核查后交用户决定（失败子任务重试仍无入口）；跨工作区集成只在「全部步骤已落盘」时补记完成、部分成功标部分失败，合并途中的未知状态不做自动续跑。
  - 复盘（票 22）旁路不进对账范围；执行对账不改批准、不创建任务、不重放业务命令。
  - 对账报告最多列 500 条判定、运行摘要保留最近 20 次；`attempt.reconciliation` 只存最新一次结论（历史结论以 `state.reconciliation.runs` 摘要与任务历史为准）。
  - 对账**不负责清理（票 16）**：对账补记「集成完成」的任务不会自动触发 worktree/分支清理，需要显式调用 `cleanEnvironment()`；清理本身的崩溃恢复仍由显式重试处理（两张票职责分开）。
- **旧尝试迟到报告处理**：既有 `requestId`/`running`/停止代次/审查轮次守卫仍在；票 18 只在此基础上把「重启时仍是开放状态的旧尝试」显式标为 `superseded` 并留历史，避免它们被误当成当前尝试处理。
- **恢复包上限**：任务 50 条、通知 20 条、失败 5 条为 v0.1 默认；任务/通知省略数量在 `summary.omittedTaskCount` / `summary.omittedNotifications` 报告，最近失败只保留最近 5 条。
- **真实用户动作注册表**：`userActionResolver` 端口已定义并 fail closed，但**真实 DSH 侧尚未接入**。未注入时方案批准/集成批准（`403 approval-source-untrusted`）、用户验收（`403 acceptance-source-untrusted`）、知识维护（`403 knowledge-maintenance-source-untrusted`，零写入）一律拒绝。接入后应把宿主记录的按钮/菜单动作 ID 绑定到 `{ taskId, kind }`，`kind` 分别为 `plan-approval` / `integration-approval` / `acceptance` / `knowledge-maintenance`。
- **集成验证通道与端口**：集成合并/验证端口必须由宿主注入（`integrationVerification`，测试用 fake）。真实 DSH 侧没有可用的验证命令执行/输出捕获通道，缺省 null 时集成批准 fail closed（500 `integration-ports-missing`），**不会先合并再无法验证**。本包不声称「真实宿主上已完成合并后验证」。
- **集成队列非持久化**：同一目标串行是**进程内**保证；进程重启后 `integrating` 任务由票 18 的启动对账只读核查（排队未开始 → 标失败待重新批准；合并中 → 核查目标分支，确认已合并则补记并续跑合并后验证、确认未合并则标失败不重试、无法确认则 `needs_attention`）；不自动重试失败集成、不自动回滚已合入任务。
- **真实 git 合并前置条件**：要求目标分支已在仓库中检出、目标工作区干净、目标提交与批准绑定一致（否则 409 `integration-target-not-checked-out` / `integration-target-moved` / `integration-target-dirty`）；不自动 stash、不自动切分支、不创建集成专用 worktree。冲突时真实端口在记录冲突文件后撤销**本次**合并，保留已完成合并与来源/远程分支。
- **不自动推送/部署**：集成只做本地合并 + 合并后验证；push、部署、删除远程分支不在批准范围，也没有对应端口。
- **审查验证命令通道**：契约 §8 允许审查运行已批准验证；本实现只依赖只读 sandbox 与提示词允许只读验证，**没有受限命令执行/输出捕获通道**，因此测试结果只能来自执行者自报的引用，并明确列入未验证项；不声称「审查已独立复跑测试」。
- **返工范围校验**：自动返工只保证「同一 worktree、同一批准、同一原实施会话 + 提示词限制」；协调层不解析 diff 逐文件比对批准范围（无法可靠判定语义范围）。审查只能通过结构化 `scopeExpansion` 声明需要扩权；若审查未声明而实际改动越界，属未验证/后续票据职责。
- **审查结论解析**：只接受结构化 JSON；未输出/格式错误 → `needs_attention`，不推断结论。没有审查超时、重试或自动重派（属票 13/18 的恢复范围）。
- **环境清理（16）已实现，但有明确降级**：
  - **自动清理默认不可用**：真实宿主没有 `artifacts` 产物保存校验端口时，集成完成后的自动清理会跳过；必须显式调用清理并声明 `preservedRefs`（调用方对“证据已保存到清理之外”的声明，本包不验证引用内容）。本包不定义产物归档格式/位置。
  - **清理本身不做崩溃对账与失败重试**：删除中途崩溃不会自动补删/核对，`preserved` / `partially-cleaned` / `failed` 只提供再次显式清理的入口，不自动重试、不自动修改 worktree，也不清理未注册的残留目录（不执行目录级 `rm`、不主动 `git worktree prune`）。票 18 对账只读核查执行/集成状态，不接管清理。
  - 清理只删任务记录中的本地 worktree 与 `central-agent/` 已合并分支；不 push、不删除远程分支、不碰原工作区与其他任务环境；没有客户端清理按钮/面板。
- **跨工作区执行的降级（票 20）**：
  - **失败子任务重试/补派未实现**：任一子任务实施/审查/合并失败或联调证据缺失时总任务停在 `needs_attention` / `integration_failed`，没有「只重跑失败子任务」的入口；用户需要按后续票（18/重试契约）决定，不能在本票内声称可自动恢复。再次调用 `startImplementation` 对已进入执行的任务返回 409 `already-implementing`（不重建 worktree）。
  - **崩溃后的在途跨工作区执行只做有限对账**：进程重启后 `implementing` / `integrating` 的跨工作区任务由票 18 启动对账只读核查；逐子任务实施/审查的中断不做状态机续跑、交用户决定；跨工作区集成在全部步骤已落盘时补记完成、部分成功标部分失败、合并途中无法确认时标部分成功需人工，**不自动续跑子任务、不重复合并**。
  - **联调/验证端口必须由宿主注入**：缺 `integrationVerification` 时全部子任务审查通过后停在 `joint-verification-unavailable`，验收被拒绝；真实 DSH 侧尚无验证命令通道，故真实宿主上跨工作区联调默认不可用（与票 15 集成验证共用同一缺口）。
  - **跨仓库目标分支同名**：批量集成把各子任务分支合入**各自仓库**的同一个 `targetBranch`；不支持每个仓库不同目标分支、也不支持跨仓库原子提交。真实 git 合并仍要求目标分支已检出且工作区干净（否则逐子任务失败并保留证据）。
  - **子任务提问/补充**：实施与审查会话若输出提问或补充回执，按不可解析报告处理（子任务 `needs_attention`）；`addFollowup` 仍只服务单任务分析尝试，未接通到子任务实施/审查会话。
  - **并发审批/重复开始**：跨工作区执行没有独立的幂等键；重复 `startImplementation` 以任务状态拒绝，重复验收/集成批准沿用票 15 的幂等口径（同一用户动作不重复合并）。
- **投递恢复的边界（票 17）**：只覆盖补充要求通道（票 10 消息）；票 09/12 的分析/审查出站请求没有投递前持久化，恢复报告只把这些遗留记录记入 `gaps`，不改写尝试状态。真实宿主上的 `inspectDelivery`（读会话日志、`rpcId`/`turn` 语义）未做运行态验收，适配器不支持时恢复一律进入 `needs_attention`，不猜测重投。不承诺外部副作用「恰好执行一次」：崩溃窗口内「已发出但宿主日志尚未落盘」的请求判为无法确认、不重投，等人工核查。outbox 正文是**明文**暂存在中枢数据目录，宿主接纳/拒绝后删除；进程在「正文已写、消息记录未写」窗口崩溃会留下孤儿文件，下次恢复清理并计入报告。
- **恢复后派发栅栏**：启动时异步跑一次恢复，但 `submit`/`addFollowup` 不等待恢复完成；启动窗口内并发派发依赖 `messageId` 去重与宿主 `requestId` 关联兜底，全局闸门属后续票据。
- **`processed` 证据来源**：要求执行会话输出 `followup-ack`；真实模型是否稳定遵守该提示词未在运行环境验证。没有回执时消息停在 `seen`，不会显示为已处理。
- **真实 DSH 运行态验收**：未安装、未跑真实模型、未验证真实 `session/event`、真实只读/workspace-write 沙箱与 Windows 权限；票 01 的缺口仍在。`cwd` 指向 worktree 不等于宿主强制授权根。
- **浏览器普通 fetch 路由**：只实现注入的 `connection.fetch` 形态；webServer exact 路由未接。
- **单文件存储**：未做迁移框架、并发多进程写入、审计导出；追加表对旧 state.json 向后兼容（`STORE_VERSION` 未变），`history` 最多保留 500 条（超出丢最旧），`recovery.runs` 最多保留 20 次摘要、报告最多列出 500 条消息判定。
- **工作区仓库根校验**：进入实施要求已批准工作区就是 Git 仓库根；仓库子目录暂不支持（避免 worktree 覆盖批准范围外文件）。
- **授权来源（验收/知识维护已收紧，其余仍为调用方自报）**：`acceptResult` 与 `requestKnowledgeMaintenance` 已要求宿主记录的真实用户动作（`kind:'acceptance'` / `kind:'knowledge-maintenance'`），未注入 resolver 一律 403 且验收/维护零副作用。仍由调用方自报、**不在本次范围**的动作：复盘确认（`by`）、效果标注（`by`/`source`）、清理（`by`）、停止/恢复（`by`）——它们不产生批准、验收或知识写入许可。

## 与执行契约的差异 / 待裁决

1. **消息消费证据**：契约 §4 的 `saved → admitted → seen → processed` 在补充通道落地（`admitted` 来自宿主接纳、`seen` 来自 `user/message` 事件、`processed` 来自执行会话回执）。票 09 的旧出站消息仍只有 `accepted`；对执行/审查请求本身的投递前持久化与恢复**尚未实现**（票 17 报告会把它列入 `gaps`），需要单独立项而不是复用补充通道状态机。
2. **`processed` 的定义**：本实现把「执行会话显式回执 messageId」当作业务处理证据，而不是「回合结束/会话空闲」。这需要执行提示词契约配合；若用户/契约要求以任务产物变化为证据，需要另行定义。
3. **多回合执行尝试**：票 09 假设一次尝试一个回合结束即分析完成；补充通道在「回执回合/提问回合」不结束尝试，允许后续回合继续。宿主的 turn 语义若与此不同，需要真实运行态核对。
4. **审查验证命令**：契约 §8 允许审查运行已批准验证；本实现只依赖只读 sandbox 模式与提示词约束，没有受限命令执行通道，因此不声称「审查可运行获准验证」；执行者自报的验证结果列入未验证项。
5. **证据可定位性**：本实现校验路径形状（相对路径、行号），是否真实存在由审查会话核对；未做 Host 侧文件存在性校验（避免越过只读边界）。
6. **实施审查的「实际差异」**：来自真实 git 端口的只读 `git diff --numstat/--stat` + `git status --porcelain`，只覆盖 worktree 相对基线的已跟踪改动与未跟踪文件；子模块、权限位、二进制内容摘要不展开。端口缺失时审查仍可进行，但差异输入标记不可用并列入未验证项。
7. **返工轮次口径**：`maxReworks=1` 表示「一次自动返工 + 第二次审查」；第二轮仍 blocked 即 `needs_attention`。分析阶段的 blocked 不自动重派（票 09 行为不变）。
8. **审查相位命名**：分析审查与实施审查共用 `kind:'review'` 尝试与 `reviews` 表，用 `phase`（`analysis`/`implementation`）与 `round` 区分；契约 §10 的「reviews/retrospectives 任务级记录」未拆分表。
9. **状态命名**：契约 §2 使用 `planning/approved/implementing`；本实现分析切片自带 `analysis_running/question_pending/review_pending/...`，实施准入从 `reviewed` 分叉出 `approved/implementing`，实施审查复用 `review_pending/review_running/reviewed/needs_attention`。两套命名需在后续票统一，当前映射见上文状态图。
10. **批准/验收/知识维护来源接入**：契约 §3/§5 要求「批准/确认/维护请求只来自宿主记录的用户动作」。方案批准、集成批准、用户验收、知识维护现在都在端口层 fail closed（`plan-approval` / `integration-approval` / `acceptance` / `knowledge-maintenance` 四种 kind），未注入 resolver 即 403；但宿主真实动作注册表与 HTTP 层鉴权仍未接，这是**进入可用前必须解决**的接入项。复盘确认、效果标注、清理与停止/恢复的 `by` 仍是调用方自报（范围外），它们不产生批准/验收/知识写入许可。
11. **`readOnlyEnforced` 字段复用**：实施会话用同一网关返回字段确认 sandbox 模式生效（值为「请求模式是否已确认」），字段名沿用 `readOnlyEnforced`，语义已超出「只读」。后续可重命名为 `sandboxEnforced`。
12. **worktree 生命周期**：创建/复用与记录、满足条件后的清理（票 16）已实现；中断后的 worktree/提交变化由票 18 只读核查（`git.inspect` + `summarizeChanges`），不做清理或回滚。清理只在集成验证成功且全部安全条件满足时删除任务记录中的 worktree 与已合并本地任务分支，不做目录级 `rm`、不主动 `prune`。`worktreeRoot` 默认落在中枢数据目录，不写被分析仓库。
13. **实施会话 prompt**：只传递任务描述、批准范围、计划版本与证据引用，不含分析完整转录；票 14 起要求输出结构化实施报告，返工使用独立的返工提示词。提示词格式仍可能随客户端/审查票调整。
14. **报告格式**：当前 JSON 契约（含 `followup-ack` / `question` / `implementation` / `review.scopeExpansion`）由本实现定义，客户端适配未做，可能随 UI 票调整。
15. **事件关联**：`turn/end` 依赖 `user/message.source.rpcId` + turn 号关联；实施返工与原实施尝试**共用同一会话 ID**，因此 sessionId → attempt 的归属按「当前运行中的尝试」解析，迟到的旧请求回报只进历史。真实宿主的 `rpcId`/turn 语义与本适配器假设一致与否未在运行环境验证。
16. **通知合并窗口**：契约 §9 只要求“窗口内合并”，未给具体时长。本实现默认 **15 分钟**（`notificationMergeWindowMs` 可配置）作为 v0.1 工程选择，需要产品确认或后续票统一。
17. **通知投递状态**：契约 §10 的 `notifications` 含“已投递状态”；本实现只记录 `pending`，没有 ack/投递状态流转与唤醒机制。属后续票（与票 17 的消息消费证据相邻）。
18. **恢复包范围与上限**：契约只列恢复内容，未规定条数/排序。本实现按 `updatedAt` 倒序、任务 50 / 通知 20 / 最近失败 5，省略数量在 `summary` 报告；已完成任务不进入活跃索引，用查询接口读取详情。
19. **恢复包与对账的关系**：契约 §6 的恢复顺序包含 in-flight 核查与副作用核查；票 11 只做「记录视图 + 缺口报告」，票 18 在恢复包之外独立产出对账报告并从 `reconciliation` 段与 `capabilities.crashReconciliation=true` 如实标注。票 11 的恢复包语义未改变（不执行动作、不重放），票 17 的投递恢复语义也未改变（对账不重投消息）。
20. **存储版本**：`state.json` 顶层版本保持 1，通过追加表与记录级 `version` 兼容旧数据；`implementationReview`、`selfReport`/`objectiveVerification`、停止字段、票 15 的 `acceptance`/`integrationApprovalIds`/`activeIntegrationApprovalId`/`integration`、票 16 的 `cleanup`、票 18 的 `reconciliation` 追加表、票 19 的 `workspaces`/`subtaskIds`/`unifiedPlan` 与 `subtasks` 追加表、票 20 的跨工作区执行事实（`crossWorkspaceExecution` 等追加字段/记录）、票 23 的 `knowledgeMaintenance` 追加表、票 24 的 `knowledgeEffects` 追加表与 `knowledgeUsage`/`knowledgeEffectIds` 追加字段都是追加式设计，旧数据缺失即视为未审查/未停止/未验收/未集成/未清理/未对账/单工作区/未维护/未记录使用事实。正式的 schema 迁移策略仍未定（票 11 恢复需要载入这些事实）。
21. **批准记录的契约字段**：契约 §3 要求批准记录含 `subtask_ids` / `workspace_ids` / `plan_version` / `scope_summary` / `expires_when`。本实现复用 `approvals` 表：方案批准带 `task_id` / `plan_version` / `workspaces` / `subtask_ids` / `scope_summary` / `granted_by` / `expires_when`（票 19 起跨工作区总任务绑定统一方案覆盖的工作区集合与已报告子任务）；集成批准用 `kind:'integration-approval'` 区分，并额外带 `acceptance_id` / `target` / `source` / `limits`，`subtask_ids` 只在方案批准侧落地；票 20 的跨工作区集成批准再带 `scope:'cross-workspace'` 与逐子任务 `sources[]`（子任务 ID、工作区、仓库、来源分支、基线），以同一个 `target.branch` 串行合并。
22. **集成状态命名**：契约 §2 只画到 `accepted → integrating → completed`；本实现额外使用 `integration_failed`（保留失败证据、等待用户决定）并允许新的可信批准重试。是否把失败并入 `needs_attention` 而不新增状态，待契约裁决。
23. **冲突撤销口径**：契约 §11 要求「集成一半成功：标记部分成功，不宣称完成，不擅自回滚」。本实现不撤销任何已成功合并，但真实 git 端口会对**本次冲突合并**执行 `git merge --abort`（否则目标仓库停在未完成的合并态、后续排队任务无法合并）。这是否算「擅自回滚」需裁决；若要保留冲突现场，需要改成独立集成 worktree 方案。
24. **串行队列与验证通道**：契约 §7 只要求「同一集成目标串行合并，每次合并后重新验证」，未规定队列是否持久化、验证如何执行。本实现用进程内队列 + 注入验证端口，真实宿主验证通道缺失时 fail closed（见「明确未实现」）；重启后的在途集成由票 18 对账：排队未开始 → 标失败待重新批准；合并中 → 只读核查目标分支，确认已合并则补记并**续跑一次**合并后验证，确认未合并则标失败不重试，无法确认则 `needs_attention`。
25. **背景包上限**：契约要求上限按模型上下文窗口确定、不凭空固定。本实现给工程默认值（主题 3 / 条目 8 / 摘要总字符 2000 / 单条摘要 240）并允许配置，但具体数值仍需模型侧确认。
26. **索引格式**：`parseMarkdownIndex` 的链接条目与 `## 全局` / `## 项目：<key>` 范围约定是临时约定，不是真实政策；真实入口就绪后必须替换解析器并回归，否则只能维持降级。
27. **项目归属匹配**：当前按工作区目录名或路径后缀（忽略大小写）匹配 `项目：<key>`；多项目别名、同一仓库子目录、多工作区总任务的项目归属尚无契约，需后续确认。票 19 起跨工作区总任务按**子任务工作区**分别匹配项目归属，总任务级项目归属未定义。
28. **主题选择**：显式 `topic` 优先；未指定时取主索引中与当前项目匹配的主题（最多 `maxTopics`）。真实索引若按任务关键词/标签路由，需要新契约补充。
29. **知识条目摘要来源**：只使用索引提供的摘要，不从文章正文摘录；索引条目无摘要时只有引用。是否允许从正文生成摘要需政策确认（避免把摘录当摘要）。
30. **复盘记录表**：契约 §10 把 `reviews` / `retrospectives` 都写成任务级记录，未拆表；本实现新增 `retrospectives` 追加表（按事件键保存草稿、知识依据与确认），任务只保留 `retrospectiveId` 引用，`STORE_VERSION` 不变。
31. **复盘触发口径**：契约只说「completed 后仍可有异步复盘」。本实现把登记点放在**实施审查 passed** 与**纯分析验收 completed**，分析阶段审查通过但未验收不生成；每任务默认只保留一份复盘。若后续契约要求每轮审查/每次交付都生成独立复盘，需要调整（当前选择是为避免分析→实施任务产生过早复盘）。
32. **复盘后台触发方式**：契约 §8 要求「异步、单并发、可关闭」；单并发与开关在服务内保证，但后台运行器由宿主适配层在回合结束/启动时触发（或手动路由），**没有内建定时器**；多进程/多实例没有分布式锁（单文件存储本身按单进程设计）。
33. **复盘确认语义与鉴权**：契约 §3 要求总结确认只记录确认结果、不构成报告保存或 Wiki 维护许可。本实现确认记录 `by` / `at` / `contentHash` / 纠正内容，但 `by` 未接宿主真实用户动作鉴权；复盘确认本身**不触发**知识维护，维护需要独立的显式请求（票 23）。
34. **复盘内容哈希**：契约未规定算法与覆盖范围。本实现用 sha256 覆盖三段草稿文本、知识依据状态与降级标注；草稿文本变化或知识状态变化都会改变哈希，便于用户确认“确认的是哪一版草稿”。
35. **复盘草稿 JSON 契约**：`kind:'retrospective'` 的三段式结构由本实现定义（与 `analysis`/`implementation`/`review` 报告同属当前实现契约），客户端与真实模型适配未做，可能随 UI/复盘票调整。
36. **总任务方案批准状态**：契约 §2 用 `planning → approved`；本实现总任务从 `plan_ready`（统一方案已汇总、但**没有**独立审查闭环）进入 `approved`。若契约要求「批准前必须独立审查统一方案」，需要新增总任务级审查票；当前单任务的分析 → 独立审查闭环不变。
37. **子任务粒度**：契约 §1 的子任务为 `task_id + subtask_id` 且各自绑定工作区；本实现用 `subtasks` 表 + 带 `subtaskId` 的 `attempts` 记录，`approvals.subtaskIds` 绑定已报告子任务。契约 §10 `attempts.subtask_id` 未拆成独立列，语义等价但 schema 未定稿。
38. **依赖语义**：契约 §10 `subtasks` 含 `dependency` 字段；本实现保存子任务声明的 `dependsOn[]` 原始值，并在统一方案解析出 `dependencies`（依赖者 → 被依赖者）与 `dependencyOrder`。依赖只做工作区/子任务标识匹配与拓扑排序，**不**校验接口兼容性、不验证依赖产物。
39. **统一方案版本**：`task.plan` 复用票 12 的 `plan-N` 口径，但总任务的 `plan.reportId` 为 `null`（方案由多份子任务报告汇总）。恢复包对总任务不做 `plan-report-missing` 检查；方案证据以 `unifiedPlan.evidenceRefs[].reportId` 指向子任务报告。
40. **多工作区提交的行为变更**：票 09 的「多候选工作区 → clarification_required（multiple-workspaces）」被票 19 取代为「生成跨工作区总任务」。现在 `clarification_required` 只用于**缺少工作区**与**已有任务的工作区不匹配**。客户端需要按新语义处理（多工作区不再弹选择，而是展示总任务/子任务）。
41. **子任务知识背景**：每个子任务按自己的工作区构建最小背景包（`subtask.knowledge`），总任务视图不合并知识正文；契约 §5 的「按任务/工作区构建」在跨工作区场景下按子任务工作区落地，总任务级项目归属未定义（见第 27 条）。
42. **知识维护请求契约**：政策与 Skill 未确认，本实现把「维护请求」定义为调用方准备好的 `changes[]`（路径 + `baseHash` + 新内容 + article 的 `index` 引用），并用显式 `scope.topics` / 可选 `scope.paths` 表达授权范围。真实政策若要求由模型按 Skill 生成内容、或按主题目录自动定位索引/文章，需要新增生成与定位端口，不能把本契约当成政策。
43. **维护范围判定**：`scope.topics` 只记录授权主题，**不做主题→目录映射校验**（真实映射未知）；实际写入授权以 `changes` 路径与可选 `scope.paths` 白名单为准。若政策要求「只能改主题目录下的文件」，需在政策可读后补映射规则。
44. **维护与复盘的关系**：契约要求复盘确认不构成 Wiki 维护许可，本实现保持该边界——维护是独立显式请求（且现在需要 `kind:'knowledge-maintenance'` 的可信用户动作），可以引用复盘/报告作为 `basis`，但复盘确认本身不触发 `requestKnowledgeMaintenance`。若后续要求「确认后一键维护」，仍需把该动作显式登记为知识维护用户动作。
45. **维护通知分级**：复用票 11 的四种 `type`；本实现把成功映射为 `delivery`、冲突/一致性不通过映射为 `decision`、写入/校验失败与政策不可读映射为 `failure`。执行契约未规定知识维护事件的分级，需产品确认。
46. **维护记录上限与清理**：`state.knowledgeMaintenance` 是追加表，当前没有条数上限/归档策略（不同于 `history` 的 500 条上限）；每个记录只含摘要与哈希，不含文章正文。长期运行需要清理策略（后续票）。
51. **集成续跑验证的授权**：对账确认合并已发生后会调用宿主注入的验证端口一次。该调用在集成批准范围内（同一批准、同一目标/来源），但并非用户在崩溃后重新点击的动作；若产品要求崩溃后必须重新确认再跑验证，需要改成「仅标记待人工 → 用户重新批准」。
52. **「实际引用」的证据口径（票 24）**：票 24 要求后续任务「读到并实际引用了被更新文件」。本实现的证据是**派发时背景包读取到的条目/文件引用记录**（`knowledgeUsage.entries/reads`），因为当前分析报告契约没有知识引用字段、协调层也不读取文章正文；因此只能证明「读到并随提示词引用」，不能证明模型在结论中真正使用了它，更不能证明收益。若要升级为「结论级引用证据」，需要扩展分析报告契约（例如 `knowledgeRefs[]`）并定义核对规则——这是需要裁决的契约冲突，本票不改票 21 报告语义。
53. **维护根与复用匹配（票 24）**：票 23 的维护记录只保存维护根内相对路径（`changes[].path` / `modifiedFiles[]`），没有保存 writer 根；票 24 只能按「Vault 内读取路径以 `/<被维护文件>` 结尾」匹配。若维护根与只读知识源根不同、或相对路径有歧义，匹配会失败并被如实报告为「未引用」。若要精确匹配，需要在维护记录里补维护根字段（会改动票 23 记录形状，需契约确认）。
54. **复用结论与任务状态（票 24）**：契约未定义「复用成功/失败」是否应影响任务状态或后续决策。本实现把它设计为**只读验证 + 独立效果标注**：不改任务状态、不自动重试维护、不自动派发新任务；提醒只是 `decision` 通知。若契约要求「未观察到复用 → 任务需人工确认/阻断」，需要新增状态迁移与决策项。
55. **效果标注的鉴权与来源**：`source` 只允许 `user`/`review` 两个字符串，`by` 仍由调用方传入，未接宿主真实用户动作注册表（范围外；验收与知识维护已 fail closed，效果标注不在同一授权链）。审查结果不是自动落库，而是需要显式 `recordKnowledgeEffect` 调用；若要求「审查会话输出中直接携带复用效果」，需要扩展审查报告契约。
56. **清理证据端口契约**：执行契约 §7 要求「必要产物已保存到 worktree 之外」才清理，但未规定产物归档位置/格式。本实现要求注入 `artifacts` 端口（`verify(request) → {preserved, refs[]}`）或调用方显式 `preservedRefs` 声明；两者都只是“已保存”的证据口径，不验证引用内容真实存在，也未对接真实报告/产物存储。自动清理只在注入 `artifacts` 端口时尝试（避免无证据自动删除）。真实宿主接入时需要定义产物归档目录与校验方式，否则只能依赖显式声明。
