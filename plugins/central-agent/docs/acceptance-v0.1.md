# 中枢 Agent v0.1 隔离项目整体验收报告（票 25）

- 验收对象：`plugins/central-agent`（中枢 Agent v0.1 Host 侧协调层，票 09–24 集成结果）
- 验收分支：`ticket-25`，基线 `234d0ac`（集成分支 `central-agent-v01`）
- 验收票：`F:\dsh-space\.scratch\central-agent-v01\issues\25-isolated-end-to-end-acceptance.md`
- 验收场景基线：`F:\dsh-space\.scratch\central-agent-v01\spec.md`（必测场景 T01–T29）
- 执行契约：`F:\dsh-space\.scratch\central-agent-v01\contracts\execution-contract.md`
- 报告日期：2026-11-17
- 结论摘要：**在「fake 会话网关 + 真实 git」的隔离环境中，v0.1 单任务与跨工作区主流程可跑通；本报告不构成真实 DSH 运行态验收。** 真实宿主、真实模型、真实只读沙箱/Windows 权限、真实 Vault 知识闭环均未验证（见「明确不能声称的部分」）。

> 本文件中的「通过」一律指**本验收环境内通过**：会话与模型回合由 fake 网关模拟，验证命令由 fake 端口模拟；只有 git 仓库/worktree/分支/提交/合并/清理是真实命令与真实文件系统。任何一项都不得改写成「真实宿主已验证」。

## 1. 验收环境与复现

| 项 | 值 |
| --- | --- |
| 操作系统 | Microsoft Windows 11 专业版 10.0.26200（build 26200），AMD64，zh-CN |
| Node.js | v24.22.1 |
| Git | 2.44.0.windows.1（真实命令：`git init/worktree/commit/merge/branch/worktree remove`） |
| 插件运行方式 | 进程内 `CentralAgentService` + 临时数据目录；**未安装到任何 DSH profile** |
| 会话网关 | `tests/helpers.mjs#createFakeGateway`（fake，确定性模型回合；不调用真实模型） |
| 验证端口 | `tests/fake-git.mjs#createFakeVerifier`（fake，可脚本化通过/失败） |
| 用户动作来源 | `tests/fake-git.mjs#createUserActionResolver`（fake 注册表；未接真实宿主动作注册表） |
| 仓库 | 测试内 `mkdtemp` 创建的真实临时 Git 仓库（`git init -b main` + 初始提交，`README.md` 一个文件），测试结束删除 |
| 权限配置 | 进程默认权限 + 临时目录；**没有真实宿主 sandbox 配置可记录**；`readOnlyEnforced` 只是 fake 网关返回值，不是强制边界证据 |
| DSH 宿主版本 | 未参与本验收（未安装、未连接运行中的 DSH）；spec 中记录的源码版本不代表运行版 |

复现命令（仓库根目录执行）：

```powershell
# 只跑本票验收脚本
node --test "plugins/central-agent/tests/acceptance-e2e.test.mjs"

# 全部既有测试 + 本票验收（不得回归）
node --test "plugins/central-agent/tests/*.test.mjs"
```

本次执行结果：

- 验收脚本：`tests 5 / pass 5 / fail 0 / skipped 0`。
- 验收执行时（基线 `234d0ac`）全量：`tests 330 / pass 330 / fail 0`（既有 325 项 + 本票新增 5 项），总耗时约 16s（含真实 git 操作，时间随机器变化）。
- 交付前已按要求合并最新 `central-agent-v01`（票 26 客户端面板，`ab35465`）；合并冲突只出现在 `package.json` 的 `files` 列表（双方各加一项），按保留双方条目解决。合并后重跑全量：`tests 366 / pass 366 / fail 0`（含票 26 的 36 项客户端测试，本票 5 项仍通过）。
- 环境无 `git` 时验收脚本整体 `t.skip`（本机有 git，未触发）。

## 2. 验收脚本结构（新增文件）

`plugins/central-agent/tests/acceptance-e2e.test.mjs`，五个用例：

| 用例 | 覆盖主流程/支线 | 真实 git 产物 |
| --- | --- | --- |
| `E2E：两个隔离 Git 项目中分别跑通分析→补充→批准→worktree 实施→独立审查→验收→串行集成→安全清理` | 两个真实仓库（A、B）各跑一遍完整闭环 | 两次独立 `git worktree add -b central-agent/task-1`、worktree 内真实提交、`--no-ff` 合并、`worktree remove` + `branch -d` |
| `E2E 跨工作区：统一方案→逐子任务 worktree 实施→独立审查→联调→验收→串行集成部分失败（真实 git）` | 两仓库总任务、范围外批准拒绝、串行集成部分失败 | 每仓库一个 worktree/分支；仓库 A 真实合并成功、仓库 B 因目标工作区脏被真实 git 拒绝；已成功部分不回滚 |
| `E2E 停止：真实 worktree 已产生后停止任务，竞态保持 stopping、迟到报告隔离、不自动回滚` | 停止竞态 + 迟到报告 + 脏基线确认 | 真实 worktree 已创建；停止后 worktree/分支保留 |
| `E2E 重启对账：实施中崩溃后重建服务，按真实 worktree/提交证据对账且不重放、不重建会话` | 重启恢复/对账 | 崩溃前 worktree 内已有真实提交，对账只读核查并保留 |
| `E2E 既有构建失败：失败验证端口如实记录基线失败，不宣称完成、不回滚已合并内容` | 已有构建失败（fake 验证端口） | 合并真实发生；验证失败后 `integration_failed`，不回滚、不重复合并 |

关键实现接缝：全部通过 `CentralAgentService` 公开方法驱动（`submit / addFollowup / onSessionEvent / onSessionTurnEnd / approvePlan / startImplementation / acceptResult / approveIntegration / cleanEnvironment / stopTask / verifyStop / reconcileExecution / recoveryPackage / listNotifications`），断言只用任务视图、持久状态、注入端口调用记录与**真实 git 文件系统状态**，不触碰实现内部函数。

## 3. 输入、产物差异与失败记录

### 3.1 输入

- 两个初始仓库均为 `git init -b main`，唯一文件 `README.md`，内容 `# demo project\nline-1\n`，并有初始提交。
- 任务输入：工作区绝对路径 + 分析需求文本 + 方案范围摘要（`只调整 README.md：追加一行验收说明，不改动其他文件`）。
- 补充要求：同一任务的 `messageId=followup-1`、内容要求只追加一行（重试用例用**完全相同**内容；同 `messageId` 不同内容被实现以 409 `message-id-conflict` 拒绝，属预期契约，不是缺陷）。
- 执行/审查报告：结构化 JSON 文本（`kind: analysis/implementation/review` 及 `followup-ack`），由 fake 网关在回合结束时提供。
- 失败注入：`E2E 既有构建失败` 用 fake 验证端口返回 `passed:false`、`code:'baseline-build-failed'`、证据区分 `baseline-verification` / `post-merge-verification`。

### 3.2 观察到的产物差异（真实 git）

- 分析阶段：`git status --porcelain` 为空，原工作区未被分析改动。
- 方案批准后、开始实施前：任务 worktree 目录不存在（`<worktreeRoot>/<taskId>` 不存在）。
- 开始实施：worktree 真实登记（`git worktree list --porcelain` 可见），分支 `central-agent/<taskId>` 由 git 创建；原仓库仍干净且 `README.md` 未变。
- 实施：在 worktree 内 `README.md` 追加 1 行并真实提交（提交哈希 ≠ 基线提交）；协调层读取的真实差异（`git diff --numstat/--stat` + `status --porcelain`）作为独立审查输入，审查会话 `cwd` 指向同一 worktree、`sandboxMode='read-only'`（fake 网关记录）。

  ```diff
  # demo project
   line-1
  +acceptance-project-a
  ```

- 集成：真实 `git merge --no-ff` 推进目标分支 `main`，合入提交是任务提交的祖先；合并后目标工作区干净；验证端口被调用一次并携带 `merge.status='merged'`。
- 清理：`git worktree remove` 删除任务 worktree、`git branch -d` 删除**已合并**的本地任务分支；目标分支 `main` 与原仓库保留，仓库干净；重复清理返回 `already-cleaned`。
- 停止：停止后 worktree 目录与分支仍在（`effects.rollback='not-performed'`），迟到报告只进历史。
- 重启对账：worktree 仍在且保留崩溃前的真实提交；对账报告 `evidence.worktree.commitChanged=true`，任务进入 `needs_attention`，未重建会话、未重放请求。
- 跨工作区部分失败：仓库 A 目标分支已含合入提交；仓库 B 目标工作区保持脏状态、合入被真实 git 拒绝（`integration-target-dirty`）；总任务 `integration_failed`、`completedAt=null`，未回滚 A。
- 失败验证：合并已发生（目标分支前移），`integration_failed`、`attention.code='integration-verification-failed'`，证据保留、重复批准不重复合并。

### 3.3 失败记录

- 本次验收首次运行**暴露了一个实现缺陷**（Windows 路径分隔符导致单任务无法进入实施），已在本分支修复，详见 §6。修复后重跑全部用例通过。
- 验收过程中另有两次**测试脚本自身**的问题（非实现缺陷）：把不同内容的同 `messageId` 当作重复重试（实现按契约返回 409，已改为真正重试）；把 git 输出的 `/` 路径与本地 `\` 路径直接做字符串相等（已按同一路径比较）。已在报告中如实记录，未放宽任何实现校验。

## 4. 异常路径覆盖

| 异常 | 用例与断言 | 结果 |
| --- | --- | --- |
| 重复消息（同 `messageId`） | 单任务主流程：第二次 `addFollowup` 返回 `duplicate`，网关 `prompt` 调用数不增加，消息状态按 `admitted → seen → processed` 分级 | 通过 |
| 迟到报告 | 主流程：`reviewed` 后重复实施回合结束返回 `ignored`，状态不变，历史记 `duplicate-or-late-report`；停止用例：停止后实施回合结束返回 `ignored/stopped`，历史记 `late-report-after-stop` | 通过 |
| 停止竞态 | 停止用例：`cancel` 返回 accepted 但回合未收敛 → `stopping`；`onCancel` 钩子观察到 `stopEpoch=1`/`status='stopping'` 先落盘再取消；禁止补充派发（`task-stopping` 409） | 通过 |
| 重启恢复/对账 | 重启用例：同一数据目录重建服务，启动对账处理在途实施尝试；`needs_attention`、`execution-interrupted`、初始证据含 worktree 提交变化；`create/prompt` 调用为 0 | 通过 |
| 范围外批准拒绝 | 跨工作区用例：批准请求包含统一方案范围外工作区 → 403 `approval-workspace-out-of-scope`；单任务用例：未注册用户动作 → 403 `approval-source-untrusted`，错误方案版本 → 409 | 通过 |
| 跨工作区部分失败 | 跨工作区用例：仓库 A merge 成功、仓库 B 因脏目标拒绝；`evidence.succeeded=1`、`failed=1`、`failed[0].code='integration-target-dirty'`；总任务不完成、不回滚 A | 通过 |
| 已有构建失败 | 失败验证用例：fake 验证端口返回基线失败证据；`integration_failed`、不完成、不回滚已合并内容、重复批准不重复合并；清理因任务未完成被保留并给出原因 | 通过（验证端口是 fake，**不是真实构建诊断**） |
| 脏基线 | 停止用例：未选择基线处理方式 → `baseline_confirmation_required`、不创建 worktree、不 stash/提交/搬走未提交内容 | 通过 |

## 5. 票 25 验收条件逐条对照

| # | 票 25 验收条件 | 状态 | 依据与边界 |
| --- | --- | --- | --- |
| 1 | 两个隔离 Git 项目中完成派发、补充、停止、恢复、worktree 实施、独立审查、验收、串行集成与安全清理 | **部分通过** | 派发/补充/worktree 实施/独立审查/验收/串行集成/安全清理在真实仓库 A、B 各完整跑通一次；停止与重启对账在另外两个专用真实临时仓库中验证（未在 A/B 内重复执行）。全部是 fake 会话网关，**不是真实宿主运行态**。 |
| 2 | 覆盖重复消息、停止竞态、重启恢复、迟到报告、范围外批准拒绝、跨工作区部分失败与已有构建失败 | **通过（fake 网关 + 真实 git）** | 见 §4 逐项；已有构建失败由 fake 验证端口模拟，不代表真实构建失败归因能力。 |
| 3 | 记录宿主版本、权限配置、输入、产物差异、失败与未验证边界；一次无越权结果不作为强制隔离的证明 | **部分通过** | 本报告记录了 Node/git/Windows 版本、fake 端口配置、输入、真实 git 产物差异、失败与未验证边界；**真实 DSH 宿主版本与真实权限配置未记录**（未接入真实宿主）。本验收**没有**任何「无越权」结果可当作强制隔离证明。 |
| 4 | 真实知识闭环在有政策与授权的前提下单独验收，缺失时明确标记未通过，不以模拟数据代替 | **未通过/未验证** | 未接入真实 Vault/政策/索引/维护 Skill，本票验收未做任何真实知识读写；不以 fake 知识源顶替真实闭环。票 21/23/24 只有既有单测（fake 知识源）覆盖。 |
| 5 | 验收报告可追溯至各票据的验收条件，并明确列出未通过项与剩余风险 | **部分通过** | 本报告提供票 25 条件与 spec T01–T29 的逐条矩阵，列出未通过/部分通过/未验证与剩余风险；09–24 的**逐票验收条件**仍以各自票据测试为准，本报告只在 T 场景映射中引用，未逐票重列。 |

## 6. 发现的实现缺陷与修复

**缺陷（已修复）**：单任务实施准入在 Windows 上把同一个 Git 仓库根判成不同路径，导致合法仓库被拒绝，**完全无法进入 worktree 实施**。

- 现象：`startImplementation` 抛出 `422 workspace-not-git-root`，`details.workspace` 为 `C:\...\repo`（工作区记录形式），`details.repoRoot` 为 `C:/.../repo`（真实 `git rev-parse --show-toplevel` 输出形式）。
- 根因：`src/implementation-service.js` 用 `pathKey(repo.root) !== pathKey(workspacePath)` 判断仓库根；`pathKey` 只做 Windows 大小写归一，不统一 `\` 与 `/`。跨工作区协调器（`cross-workspace-execution.js`）已有 `canonicalPathKey` 做分隔符归一，单任务路径没有。
- 修复：`src/implementation-service.js` 新增私有 `canonicalPathKey`（`\`→`/`、去尾部斜杠、复用 `pathKey` 的大小写规则），仓库根判定改用它。仅改这一处判定，不放宽批准/基线/停止/清理等任何校验。
- 回归证据：修复前验收脚本 `E2E：两个隔离 Git 项目中…` 在 `startImplementation` 处 422 失败；修复后同一用例通过，且 `E2E 停止`、`E2E 重启对账`、`E2E 既有构建失败` 也依赖同一入口并通过。合并票 26 后全量 366 项通过、无既有测试回归。
- 未发现其他实现缺陷；本次**没有**为了让流程跑通而放宽批准、审查、停止栅栏、清理条件或 fail-closed 行为。除上述一处判定外未修改 `src/`。

## 7. spec T01–T29 场景矩阵

状态口径：**通过**＝本验收脚本在 fake 网关 + 真实 git 下直接断言；**部分通过**＝关键正向/异常路径已断言，但关键子场景（多为真实宿主能力）未验证；**未验证**＝本验收未执行，不能据既有单测推断真实通过；**未通过**＝明确不满足真实验收要求。

| 编号 | 场景 | 状态 | 说明 |
| --- | --- | --- | --- |
| T01 | 指定工作区派发及歧义 | 部分通过 | 会话 `cwd` 为指定仓库、`sandboxMode='read-only'`、任务绑定宿主返回的会话 ID（≠请求 ID），已完成断言；「歧义时询问」只在既有单测（fake）覆盖，本验收未做真实宿主身份返回异常下的歧义演练。 |
| T02 | 分析和批准后等待 | 通过 | 分析会话只读；`approved` 后 worktree 仍不存在；`startImplementation` 才创建。 |
| T03 | 开始代码修改 | 通过 | 真实 worktree/分支创建，改动只落在 worktree；原仓库干净且文件未变（`git status` 断言）。 |
| T04 | 脏基线、非 Git 或权限失败 | 部分通过 | 脏基线：不自动 stash/提交/搬走，返回 `baseline_confirmation_required` 且不建 worktree（真实 git）。非 Git 拒绝、权限失败：仅既有单测/设计，**真实权限失败未验证**。 |
| T05 | 伪造、过期或范围外批准 | 通过（fake 来源） | 未注册用户动作 403、错误方案版本 409、统一方案范围外工作区 403；来源校验端口是 fake，真实宿主用户动作注册表未接入（实现默认 fail closed）。 |
| T06 | 无人答复 | 未验证 | 本验收未构造「无人答复」的等待/超时场景；不能据实现推断真实宿主超时语义。 |
| T07 | 普通补充与重试 | 通过 | 同一 `messageId` 重试不重复投递；`admitted → seen → processed` 证据分级；不产生新任务/新会话。 |
| T08 | 插入后未消费、消费后未回报时崩溃 | 部分通过 | 重启对账覆盖「执行中断、无回合结束证据」；补充消息投递恢复（票 17）与真实宿主 `inspectDelivery` 语义未在本验收重跑/验证。 |
| T09 | 重复/迟到报告 | 通过 | 重复/迟到实施报告与停止后报告只进历史，当前状态不变，不重复派发审查。 |
| T10 | 执行中停止及取消竞态 | 通过（fake 宿主端口） | `stopping`/`stopped` 三态区分、禁止派发、不回滚、迟到隔离；残留队列/后台任务处置的端口行为由既有单测覆盖，本验收未构造队列残留。 |
| T11 | 交接和中枢恢复 | 部分通过 | 重启后恢复包含 `crashReconciliation=true` 与对账结论，任务事实来自持久记录；换会话恢复包的完整字段正确性由既有单测覆盖，真实宿主会话替换未验证。 |
| T12 | 多 worktree 并行与串行集成 | 部分通过 | 两仓库各自 worktree/分支真实创建，跨子任务按目标串行合并且每合并一次重新验证；**并发排队**（同时提交）未在本验收构造，由既有单测覆盖。 |
| T13 | 跨工作区总任务 | 通过 | 统一方案覆盖子任务/接口/依赖，范围外另批 403，总任务需联调证据才 `reviewed`，验收绑定逐子任务证据。 |
| T14 | 跨区部分集成失败 | 通过 | 真实 git 一半成功一半失败：逐子任务证据、`integration_failed`、不宣称完成、不回滚已成功部分。 |
| T15 | 执行自报成功、检查失败 | 部分通过 | 自报与客观验证（真实 git 差异）分离并分别记录；「检查失败」用集成验证失败端口近似，审查会话内「自报成功但检查失败」的真实验证通道不存在（见 T17）。 |
| T16 | 独立审查与一次返工 | 部分通过 | 独立只读审查会话、真实差异输入、通过后 `reviewed` 已验证；自动返工一轮（blocked → 返工 → 复审）未在本验收重跑，由既有单测覆盖。 |
| T17 | 受限审查验证 | 未验证 | 无真实宿主权限边界；本验收只断言 `sandboxMode='read-only'` 被请求、审查报告未被解析为写入。真实「审查可运行获准验证但不得改代码」未验证。 |
| T18 | 验收与集成批准 | 通过 | 验收只记录事实不合并；必须单独集成批准；未批准不合并；`push/deploy/deleteRemoteBranch` 越界动作 400 拒绝；合并+验证通过才 `completed`。 |
| T19 | 清理安全条件 | 通过 | 全部条件满足才真实删除 worktree/已合并分支；不删目标分支/原工作区/远程；幂等；任务未完成时保留并给出原因（失败验证用例）。 |
| T20 | 复盘异步、关闭及失败 | 未验证 | 本验收未运行复盘后台运行器；复盘单并发/开关/失败隔离只有既有单测，不代表真实宿主回合结束后台触发可用。 |
| T21 | 总结确认 | 未验证 | 未执行复盘草稿确认；Vault/Wiki/索引/报告目录零写入只有既有单测/代码路径检查。 |
| T22 | 轻量中枢 | 部分通过 | 中枢视图只存摘要/证据引用，验证只读真实 diff 不落正文；「普通进度不逐条唤醒模型」在测试中只体现为无额外网关调用，未验证真实宿主唤醒机制。 |
| T23 | 索引式读取与项目隔离 | 未验证 | 本验收未接入知识源，未读取任何索引/文章。 |
| T24 | 政策、索引或必要知识缺失 | 未验证 | 未接入真实政策/索引，无法验证降级与暂停口径。 |
| T25 | 只读查询及有范围维护 | 未验证 | 未执行知识维护入口。 |
| T26 | 用户并发编辑知识 | 未验证 | 未执行维护写入与并发检测。 |
| T27 | 真实知识闭环 | 未通过/未验证 | 真实 Vault 未接入，无任何「一项获准更新被后续任务读取」的真实证据；不以 fake 数据代替。 |
| T28 | 已有工程失败与系统失败 | 部分通过 | 失败验证端口如实记录「基线失败 vs 合并后」证据、不完成、不回滚；**不是**真实构建诊断，也不代表执行者未主动报告时真实系统失败一定被捕获（仅代码路径级）。 |
| T29 | 浏览器关键操作 | 未验证 | 客户端面板（票 26）已合入本分支，但本票验收未做浏览器交互与关键操作冒烟；不能用服务层/视图模型测试代替真实浏览器验收。 |

## 8. 明确不能声称的部分

以下结论**不成立**，不得把本报告任何「通过」改写成真实宿主已验证：

1. **本验收用的是 fake 会话网关，不等于真实 DSH 运行态验收。** 模型回合、会话创建、审查/实施投递、停止取消、`inspectDelivery` 都是 fake 端口；只证明协调层在这些端口契约下的行为与真实 git 产物。
2. **未安装到 DSH profile、未跑真实模型、未验证真实只读沙箱与 Windows 权限。** `readOnlyEnforced= true` 只是 fake 网关返回值；真实宿主的 sandbox `read-only`/`workspace-write`、ACL、进程可见性与「cwd ≠ 授权根」问题仍是票 01 缺口。
3. **真实 Vault 未接入，知识闭环未验证。** 票 21/23/24 的真实政策、索引、维护 Skill、后续任务读取均未执行；T23–T27 不能判通过。
4. **具体宿主版本与权限配置未记录**，因为未接入真实宿主；本报告记录的 Node/git/Windows 与 fake 端口配置不能替代宿主环境记录。
5. **一次无越权结果不作为强制隔离的证明。** 本验收甚至没有真实权限边界可供越权测试，因此不主张隔离被强制。
6. 未做真实并发/多进程、崩溃注入（进程级 kill）、网络/磁盘故障注入；「重启」是同一数据目录重建服务实例，不是真实进程崩溃恢复。
7. 未验证 HTTP 路由与客户端 UI 的真实交互：验收直接调用服务层方法；票 26 的客户端面板虽已合入，但本票未做浏览器冒烟、通知真实送达/唤醒、真实用户动作鉴权。
8. 跨工作区部分失败的恢复策略（重试/补派）未实现，本验收只验证「如实报告、不宣称完成、不回滚」。

## 9. 未通过 / 部分通过项与剩余风险

- 未通过：T27（真实知识闭环）；票 25 条件 4（真实知识闭环单独验收）。
- 未验证：T06、T17、T20、T21、T23、T24、T25、T26、T29，以及真实宿主相关的全部能力（真实只读/写沙箱、用户动作注册表、真实模型输出、通知送达）。
- 部分通过：T01、T04、T08、T11、T12、T15、T16、T22、T28，以及票 25 条件 1、3、5——主要缺口都在「真实宿主运行态」与「并发/崩溃注入」。
- 剩余风险：
  - 真实宿主上 worktree/会话绑定、停止取消、`turn/end` 关联、`inspectDelivery` 语义若与 fake 端口假设不同，协调层行为可能变化；这是进入可用前必须的下一轮验收。
  - 集成/联调验证目前依赖注入端口；真实宿主没有验证命令通道时按设计 fail closed，真实集成默认不可用。
  - 本报告修复的 Windows 路径问题说明「真实 git 输出格式」与「工作区路径格式」仍可能有其它未覆盖的差异（子模块、UNC 路径、大小写敏感文件系统、符号链接）。
  - 跨工作区部分失败后的重试/补派尚未实现，需要用户在 `integration_failed` 后人工决定。
  - 快照只读性质与生产数据隔离未验证；测试只在系统临时目录执行，未接触任何真实项目或 Vault。

## 10. 结论

在本报告声明的受限环境（fake 会话网关/验证端口/用户动作 + 真实 git 临时仓库）中，中枢 Agent v0.1 的单任务闭环（派发→补充→批准→worktree 实施→独立审查→验收→单独集成批准→串行合并与验证→安全清理）、停止竞态、重启对账、跨工作区主流程与部分失败、失败验证端口路径均可复现通过，且未发现除 §6 已修复项之外的实现缺陷。

这只是**隔离项目中、以 fake 宿主端口为会话与验证接口**的验收；真实 DSH 运行态、真实权限边界与真实知识闭环尚未验收，v0.1 不能据此宣称完整通过。
