# 中枢 Agent v0.1（Host 侧协调层）

`dsh-central-agent` 是中枢 Agent v0.1 的 Host 侧协调层。已实现三个垂直切片：

- **票 09（只读分析）**：用户提交「工作区 + 分析需求」→ 中枢创建独立执行会话（显式 read-only）→ 执行只读分析 → 回报结构化摘要与证据引用 → 派发**执行会话之外的独立只读审查会话** → 记录审查结论 `passed` / `blocked` → 用户接受后任务完成。
- **票 12（批准方案 → 按需进入 worktree）**：用户对具体方案版本批准后任务进入 `approved`（**此阶段不创建 worktree**）；只有显式「开始修改」动作才确认仓库身份/分支/基线提交/未提交修改处理方式，创建或复用任务 worktree 与分支，并切换到受限实施会话（`workspace-write`）；脏基线不自动 stash/提交/复制，非 Git 工作区拒绝进入实施。
- **票 11（换会话恢复）**：新中枢会话可请求**恢复包**（活跃任务索引、每任务阶段与工作区、待决策项、批准引用、未交付结果摘要、最近失败/停止状态、待处理通知、记录缺口），只来自持久任务记录，不复制聊天/日志/报告正文；关键事件（待决策 / 失败 / 停止 / 交付）生成可恢复、可去重的通知记录，普通进度只落任务记录。

本包是纯 ESM JavaScript，**无构建步骤**，测试只依赖 Node 内置 `node --test`，不需要 `pnpm install`。

## 当前边界（重要）

- 只实现「分析闭环 + 方案批准/进入实施 + 换会话恢复」。**不实现停止（13）、独立审查返工（14）、验收/串行集成（15）、worktree 清理（16）、崩溃对账与副作用核查（18）、跨工作区（19/20）**。
- 换会话恢复只给**索引与摘要**，不做崩溃后的对账与副作用核查（票 18）：`capabilities.crashReconciliation=false`。记录缺失/不一致只写进恢复包 `gaps`，不由模型猜测补齐；`state.json` 版本不符时恢复请求显式失败（500 `store/bad-version`），不返回空包。
- 通知只生成**持久化记录**，尚未实现通知投递/确认（ack）与真实唤醒宿主模型；待处理通知会保留到后续票据处理，不能把“有通知记录”当成“用户已收到”。
- 批准后**不会**自动创建 worktree；worktree 只在 `startImplementation` 通过全部校验后创建或复用。失败时不会把未确认的 worktree 写成「已创建」。
- **批准来源必须由宿主记录的真实用户动作校验**。本包通过注入端口 `userActionResolver` 校验；真实 DSH 的用户动作注册表**尚未接入**，默认未注入时所有批准请求 fail closed（403 `approval-source-untrusted`）。模型输出、聊天文本、调用参数中的「用户已批准」都不产生许可。
- 真实 DSH 宿主上的只读强制边界**尚未做运行态验收**。票 01 已记录：当前 DSH 没有开箱的只读预设；`read-only` 是 sandbox 模式，需要显式写入并验证。本适配器会写入 `sandbox/mode` 并核对；核对不了就返回 `readOnlyEnforced:false`，服务层随即 fail closed（不投递请求），不会假装边界已生效。
- worktree 实施会话使用 `workspace-write` sandbox 模式，并核对宿主回读；无法确认时同样 fail closed（不投递实施请求）。但「cwd 指向 worktree」**不是授权根**：宿主 sandbox 的写入边界与进程可见性仍需运行态验证（票 01 缺口）。
- 客户端面板（对话/侧栏/证据抽屉/批准按钮）未实现；本票只提供查询函数、Host HTTP 路由与批准/实施准入。
- 未安装到任何 DSH profile、未 push、未修改 DSH 核心。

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
3. 实施相关依赖：`git`（缺省 `createGitWorktreePort()`，真实 `git worktree add`）、`worktreeRoot`（缺省 `<dataDir>/worktrees`）、`userActionResolver`（**无默认值；未注入则批准一律 403**）、`implementationSandboxMode`（缺省 `workspace-write`）。
4. 通知合并窗口：`notificationMergeWindowMs`（缺省 15 分钟，见 `src/notifications.js`）。
5. 数据目录：`config.dataDir` > `<profileContext.dir>/central-agent`；不写被分析工作区。
6. 缺少宿主服务时插件仍加载，路由返回 503 并说明缺哪些服务。

## 对外 API

### 服务层（`src/hub-service.js`）

```js
new CentralAgentService({
  store, gateway, clock, ids, inspector, reviewScheduler, // 票 09
  git, worktreeRoot, userActionResolver, implementationSandboxMode, // 票 12
  notificationMergeWindowMs, // 票 11（缺省 15 分钟）
})
```

依赖全部通过参数注入：`store`（任务存储）、`gateway`（会话网关）、`clock`（时钟）、`ids`（标识生成）、`reviewScheduler`（审查调度端口，缺省时用内置的独立只读审查派发）；`git`（worktree 端口：`inspect` / `ensureWorktree`）、`worktreeRoot`（任务 worktree 父目录）、`userActionResolver`（宿主真实用户动作校验端口）、`implementationSandboxMode`（缺省 `workspace-write`）。批准与实施编排住在 `src/implementation-service.js`，校验纯函数住在 `src/approval.js`，worktree 计划与真实 git 端口住在 `src/worktree.js`。测试用 fake 实现这些端口。

| 方法 | 说明 |
| --- | --- |
| `submit({ workspace, workspaces?, description, title?, taskId?, intent? })` | 提交分析指令。返回 `{ outcome, task }`；`outcome` 为 `dispatched` / `clarification_required` / `attention_required`。 |
| `getTask(taskId)` | 任务视图；未知返回 `null`。 |
| `listTasks()` | 任务侧栏摘要（按 `updatedAt` 倒序）。 |
| `onSessionTurnEnd(sessionId, { requestId, reason, finalText })` | 接收执行/审查会话回合结束事实；只处理当前 `running` 尝试与匹配的 `requestId`，重复/迟到回报不改状态。 |
| `acceptResult(taskId, { by, note })` | 用户验收。只有 `reviewed` 状态可验收；纯分析任务验收即 `completed`。 |
| `approvePlan(taskId, { planVersion, scopeSummary, workspaces?, actionId })` | 记录方案批准：绑定任务、计划版本、工作区集合、范围摘要与可信用户动作来源；任务进入 `approved`，**不创建 worktree**。 |
| `startImplementation(taskId, { planVersion?, workspace?, scopeSummary?, baselinePolicy?, handoffReason? })` | 显式「开始修改」：校验批准 → 确认基线 → 创建/复用 worktree → 切到受限实施会话并记录交接。`baselinePolicy` 为 `head-only`（保留原工作区未提交修改、以 HEAD 为基线）或 `cancel`。返回 `{ outcome, task }`；`outcome` 可为 `implementation_started` / `baseline_confirmation_required` / `implementation_cancelled` / `attention_required`。 |
| `assertAction(attemptIdOrSessionId, action)` | 动作边界校验：只读尝试上的实施类动作抛 403 `read-only-violation`；实施尝试（`workspace-write`）允许写入。 |
| `recoveryPackage()` | 换会话恢复包：只从持久记录生成活跃任务索引、阶段/工作区、待决策项、批准引用、未交付结果摘要、最近失败/停止状态、待处理通知与缺口；不复制聊天/日志/报告正文。见下文「换会话恢复与通知」。 |
| `listNotifications({ taskId?, type?, status? })` | 读取通知记录；默认 `status:'pending'`，`type` 为 `decision`/`failure`/`delivery`/`stop`，`status` 支持 `pending`/`acknowledged`/`all`。 |

### HTTP 路由（`src/routes.js`）

宿主注册契约是 `connection.fetch.register({ path, methods, fetch })`。

| 方法与路径 | 作用 |
| --- | --- |
| `POST /api/central-agent/tasks` | 提交指令，body：`workspace` / `workspaces` / `description` / `taskId`；返回 `{ outcome, task }`。歧义时 `outcome=clarification_required`。 |
| `GET /api/central-agent/tasks` | 任务侧栏摘要 `{ tasks: [...] }`。 |
| `GET /api/central-agent/task?taskId=...` | 任务详情 `{ task }`；未知 404。 |
| `GET /api/central-agent/recovery` | 换会话恢复包 `{ recovery }`（见下文）；存储版本不符时 500 `store/bad-version`。 |
| `GET /api/central-agent/notifications?taskId=&type=&status=` | 通知记录 `{ notifications }`；默认 `status=pending`；`type` 非法 400 `notification-type-invalid`。 |
| `POST /api/central-agent/accept` | 验收，body：`{ taskId, by?, note? }`；未审查通过 409。 |
| `POST /api/central-agent/approve` | 方案批准，body：`{ taskId, planVersion, scopeSummary, actionId, workspaces? }`；`actionId` 是宿主记录的用户动作引用。返回 `{ outcome, task }`；来源不可信 403、版本不符 409。 |
| `POST /api/central-agent/implement` | 显式开始修改，body：`{ taskId, planVersion?, workspace?, scopeSummary?, baselinePolicy?, handoffReason? }`。返回 `{ outcome, task }`；缺失批准 409、越界批准 403、非 Git 422、脏基线未决时 `outcome=baseline_confirmation_required`（200）。 |

错误体统一为 `{ code, message, details? }`：400（输入形状）、403（只读违例）、404（未知）、409（状态冲突）、415（非 JSON）、422（路径/意图校验）、500（内部）、503（服务未就绪）。

> 说明：`connection.fetch` 是宿主 RPC 通道；真实浏览器普通 `fetch` 若需要 webServer exact 路由，属后续接入工作，本票未实现也不声称已完成。

## 任务事实与状态

数据落盘为 `<dataDir>/state.json`（版本化单文件，tmp + rename 原子替换，写入串行化），逻辑表：`tasks` / `attempts` / `messages` / `reports` / `reviews` / `approvals` / `notifications`。新增 `notifications` 表对旧 `state.json` 向后兼容（缺表按空表加载，`STORE_VERSION` 不变）。

分析切片状态（票 09）：

```
clarification_required ──(补充明确工作区)──▶ dispatching ──▶ analysis_running
       │                                                    │
       │                                     分析报告+证据   ▼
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

关键事实：

- 每次派发生成新的 `attempt`；`attempt.requestedSessionId` 是预生成请求值，`attempt.sessionId` 是**宿主实际返回**并持久化的身份，后续 `prompt` 一律用后者。
- `messages` 记录出站投递（`status:'accepted'` 只表示宿主接纳，不等于已处理/完成）。
- `reports` 只保存 `summary` / `findings` / `evidence`，**不保存完整转录**；解析失败的报告也不落正文。
- `reviews` 记录独立审查会话、结论、阻断项。
- 分析报告即「方案」：每份报告登记为新的 `plan.version`（`plan-1`、`plan-2`…）。批准绑定其中某个版本；版本推进后旧批准失效（`approval-expired`）。
- `approvals` 记录 `id` / `taskId` / `planVersion` / `workspaces` / `scopeSummary` / `grantedBy` / `source` / `grantedAt`。任务上只保留 `activeApprovalId` 引用。
- `task.worktree` 记录 `path` / `branch` / `baseCommit` / `repoPath` / `repoBranch` / `created` / `reused` / `dirtyAtStart` / `baselinePolicy` / `approvalId` / `planVersion`。
- `task.handoffs` 记录分析会话 → 实施会话的交接：`from` / `to`（kind、attemptId、sessionId）、`reason`、`approvalId`、`planVersion`。
- `task.implementation` 只在实施会话创建成功且请求被宿主接纳后写入；失败尝试只留在 `attempts` 里（不会伪造「已进入实施」）。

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

审查会话需输出：

```json
{
  "kind": "review",
  "verdict": "passed",
  "summary": "审查结论",
  "blocking": [{"issue": "阻断问题", "evidence": ["相关路径"]}]
}
```

证据引用只接受工作区相对路径（拒绝绝对路径与 `..` 逃逸），行号必须为正整数且区间不倒置。是否存在由独立审查会话核对（本票在测试里用 fake 审查会话验证记录与展示，不声称真实文件核对已通过）。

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

## 只读边界（分层）

1. **意图**：`submit` 只接受 `intent: 'analysis'`；实施类意图在协调层被 422 `implementation-not-supported` 拒绝（实施只能走「分析 → 审查 → 批准 → startImplementation」，不能通过提交描述直接开工）。
2. **宿主模式**：创建执行/审查会话时都显式传 `sandboxMode: 'read-only'`；实施会话显式传 `workspace-write` 且 cwd 必须是任务 worktree。真实适配器写入 `sandbox/mode` 并核对回读值。
3. **fail closed**：宿主没有可附加 Session 或无法回读 sandbox 模式时 `readOnlyEnforced:false`，服务记录 `needs_attention` 且**不投递任何请求**（分析、审查、实施同样处理）。
4. **动作拒绝**：`assertAction` 在只读尝试上拒绝 `write/edit/commit/merge/create-worktree/...` 等实施类动作（403），不产生宿主副作用；实施尝试（`workspace-write`）允许写。
5. **结果校验**：分析报告若声称 `changedFiles` / `writes:true` / `kind:implementation`，判为 `read-only-violation`，不进入正式报告、不派发审查。
6. **批准来源**：批准只认宿主记录的用户动作（注入 `userActionResolver`）；提示词、聊天摘要与模型输出不是许可。
7. **提示词**：只说明任务、批准范围与输出格式，不作为权限边界。

## 换会话恢复与通知（票 11）

### 恢复包（`recoveryPackage()` / `GET /api/central-agent/recovery`）

恢复包只从持久任务记录（`state.json`）生成，不读取也不依赖旧会话聊天摘要。返回 `{ recovery }`：

| 字段 | 内容 |
| --- | --- |
| `kind` / `version` / `generatedAt` | `hub-recovery` / `1` / 生成时间 |
| `capabilities` | `{ stop:false, crashReconciliation:false, knowledgeContext:false }`：未实现能力如实标注 |
| `tasks[]` | 活跃任务索引（状态非 `completed`），按 `updatedAt` 倒序，默认最多 50 条。每项：`taskId`、`title`、`status`、`phase`（`clarification`/`analysis`/`review`/`decision`/`approved`/`implementation`/`attention`/`unknown`）、`workspacePath`、`planVersion`、`activeApprovalId`、`currentAttempt`（`attemptId`/`kind`/`status`/`sessionId` 绑定）、`worktree`、`latestResult`（`reportId`/`summary`/计数/审查结论）、`attentionCode`、`integrity` |
| `pendingDecisions[]` | 待用户决策项：`kind` 为 `clarification` / `acceptance`（若存在方案，`kinds` 同时含 `plan-approval`）/ `implementation-start` / `review-rework` / `needs-attention`；含 `actions`、`ask`、`askedAt`、`attempt.available` |
| `approvals[]` | 批准引用：`approvalId`、`planVersion`、`workspaces`、`scopeSummary`、`grantedAt`、`grantedBy`、`status`（`active`/`expired`/`missing`） |
| `undeliveredResults[]` | 未交付结果摘要：`reportId`、`summary`（≤280 字）、`findingsCount`/`evidenceCount`、`planVersion`、`reviewVerdict`；不含 findings/evidence 正文 |
| `recentFailures[]` | 最近失败（≤5）：`attemptId`、`attemptKind`、`status`、`code`、`message`（≤240 字）、`at` |
| `recentStops[]` | 最近停止状态：读取 `task.stop`（停止属票 13，未实现，**当前恒为空**） |
| `notifications[]` | 待处理关键事件通知（≤20）：`id`、`dedupeKey`、`type`、`kind`、`count`、`detail`、`attemptAvailable` |
| `gaps[]` | 记录缺口（见下表）；不猜测补齐、不静默丢弃 |
| `summary` | 各列表计数，含 `omittedTaskCount` / `omittedNotifications` |

**不包含**：完整对话、工具日志、报告正文（findings/evidence）、任务描述正文、知识正文。单任务详情仍通过既有查询接口按需展开（`getTask` / `GET /task?taskId=` 返回描述、报告、审查与尝试细节）。

缺口 `code`：

| code | 触发 | 行为 |
| --- | --- | --- |
| `task-status-unknown` | 任务状态不在已实现状态机内 | 保留索引，`phase=unknown`，不猜阶段 |
| `current-attempt-missing` | `currentAttemptId` 指向不存在的尝试 | `currentAttempt=null`，不伪造会话绑定 |
| `attempt-missing` | 任务引用的尝试记录缺失（含通知中的尝试） | 在 `attemptAvailable`/`gaps` 标出 |
| `report-missing` / `plan-report-missing` | 任务/方案引用的报告缺失 | 不给结果摘要，不推测 |
| `review-missing` | 任务引用的审查记录缺失 | 不推断审查结论 |
| `approval-missing` / `approval-plan-version-mismatch` | 生效批准记录缺失 / 版本与当前方案不一致 | 标 `missing` / `expired`，需重新批准 |
| `workspace-missing` | 非澄清任务缺少工作区记录 | 不猜测目标路径 |
| `orphan-notification` / `orphan-approval` / `orphan-report` / `orphan-attempt` / `orphan-review` | 记录引用的任务已被删除 | 记录保留并在 `gaps` 列出，不当作可操作任务 |

`state.json` 版本不符时无法加载：恢复路由返回 500 `store/bad-version`，不返回空恢复包。

### 通知规则

- **关键事件才生成通知记录**：`type` 为 `decision`（需要用户决策：`clarification-required`、`review-blocked`）、`failure`（执行/实施准入失败，`kind`=错误码）、`delivery`（`report-recorded`、`review-passed`、`result-accepted`）、`stop`（停止结果，票 13 未实现，当前无生产者）。
- **普通进度只落记录**：`dispatching`、`analysis_running`、`review_pending/review_running`、`implementing` 不产生通知，也不唤醒中枢。
- **去重键** `taskId:type`：同一任务同一事件类型在合并窗口（默认 **15 分钟**，`notificationMergeWindowMs` 可配置）内合并为一条，计数累加并保留最新 `kind`/`detail`/`lastAt`；超出窗口新建记录。重复/高频事件不会逐条唤醒中枢模型。
- 通知持久化在 `state.notifications`，重启后仍可 `listNotifications()` / `GET /notifications` 读取（默认 `pending`）。

### 恢复后继续操作

- 恢复包只给 `taskId` 作为续作入口：补充澄清信息（带 `taskId` 重新 `submit`）、批准方案、开始实施、验收、查询都作用于**原任务**。
- 分析 → 审查 → 实施尝试全部挂在原任务的 `attemptIds` 上；`startImplementation` 的 `handoff.from.attemptId` 仍是原分析尝试，**不产生影子任务**。
- 向已派发任务“补充要求”的独立接口属票 10（另一分支）；本票保证恢复包与上述续作不改变任务身份与尝试绑定。

## 如何测试

```powershell
cd plugins/central-agent
node --test "tests/*.test.mjs"
```

- 只依赖 Node 内置测试运行器（在 Node v24.22.1 上通过），无任何第三方依赖，无需 `pnpm install`。
- 测试使用临时目录与 fake 网关/Host/git/用户动作来源，不接触真实 profile、会话存储或工作区之外的数据。
- `worktree.test.mjs` 在**临时 git 仓库**上验证真实 `git worktree add` / 复用 / 脏文件识别；环境没有 git 时该文件整体 skip。**不会操作本仓库或其他真实 worktree。**
- 覆盖接缝：`CentralAgentService`（提交/回报/审查/验收/批准/进入实施/恢复包/通知）、批准校验纯函数、HTTP 路由映射、`HostSessionGateway` 端口映射与 `turn/end` 回报、真实 git worktree 端口、插件包形态。
- `recovery.test.mjs` 覆盖票 11：恢复包内容与字段、重启后恢复、缺口/孤儿记录与存储版本显式报错、通知分级与窗口去重、恢复后续作（批准/开始实施/澄清补充）与原尝试绑定、恢复/通知路由、旧 `state.json` 兼容。

## 票 11 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 新会话恢复活跃任务索引、待决策项、批准引用与未交付结果，不复制聊天/日志 | `recoveryPackage()` / `buildRecoveryPackage`：索引只含摘要与引用，不含描述/报告正文 | `recovery.test.mjs` |
| 恢复以持久任务记录为准，不依赖旧聊天摘要 | 重启后恢复；缺口写 `gaps`；`state.json` 版本不符显式失败 | `recovery.test.mjs` |
| 普通进度只落记录，关键事件主动通知；证据按需展开 | `notifications.js` + 服务关键事件钩子；`listNotifications`；详情走 `getTask` | `recovery.test.mjs` |
| 恢复后的任务操作作用于原任务与原执行会话绑定，不产生影子任务 | 原任务 `attemptIds` / `handoff.from.attemptId` 绑定；`state.tasks` 数量不变 | `recovery.test.mjs` |
| 任务/尝试不可用（缺失、版本不符）如实标注 | `current-attempt-missing`、`orphan-*`、`store/bad-version` | `recovery.test.mjs` |

## 票 12 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 批准绑定版本、工作区与范围；批准后不建 worktree | `approvals` 表 + `task.plan.version`；`approvePlan` 不调用 git/网关 `createSession` | `implementation.test.mjs`、`approval.test.mjs` |
| 真正开始改代码前确认基线并创建/复用 worktree，修改落在隔离环境 | `git.inspect` → `git.ensureWorktree`，实施会话 cwd=worktree、`workspace-write` | `implementation.test.mjs`、`worktree.test.mjs` |
| 过期/伪造/跨工作区/扩大范围批准被拒绝；模型声称获批无效 | `approval-*` 错误码；来源必须经 `userActionResolver` | `implementation.test.mjs`、`approval.test.mjs` |
| 未提交修改不自动 stash/提交/复制，先由用户决定 | 脏基线返回 `baseline_confirmation_required`；`head-only` / `cancel` | `implementation.test.mjs` |
| 非 Git 工作区不进入实施，也不以原目录修改回退 | `workspace-not-git`，状态保持 `approved`，不建会话 | `implementation.test.mjs` |
| 分析 → 实施可交接新会话，身份/批准/证据不变 | `handoffs` + `task.implementation`；报告与批准引用不变 | `implementation.test.mjs` |

## 票 09 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 接受工作区+任务描述，创建执行会话，持久化宿主实际返回的会话 ID | `submit` / `sessionId` 持久化 | `submit.test.mjs`、`host-gateway.test.mjs` |
| 目标/归属歧义先提问、不派发 | `clarification_required`（多候选工作区 / 任务工作区不匹配） | `submit.test.mjs`、`query-routes.test.mjs` |
| 只读意图显式（sandbox 模式）、实现层拒绝实施类动作 | `sandboxMode:'read-only'`、`readOnlyEnforced` 校验、`assertAction`、报告违例检测 | `submit.test.mjs`、`analysis-review.test.mjs` |
| 结果附证据引用，独立审查记录 passed/blocked | `reports.evidence` + 独立 `review` 会话 | `analysis-review.test.mjs` |
| 非 Git 可分析；任务状态可查询 | `workspace.isGit=false`；`getTask/listTasks` + 路由 | `submit.test.mjs`、`query-routes.test.mjs` |
| 普通执行日志不进入中枢 | 只存摘要/证据；转录标记不落盘、不回传 | `analysis-review.test.mjs` |

## 明确未实现 / 降级

- **客户端面板与批准 UI**：无对话主区、侧栏、证据抽屉、批准按钮；批准/开始实施/恢复只有服务函数与 HTTP 路由。路由层没有鉴权与 Origin 校验（由宿主连接层负责）。
- **通知投递与确认**：只生成持久化通知记录并支持读取，**未实现投递状态流转（ack）、按通知唤醒宿主模型或面板角标**。待处理通知会一直保留；后续票需要定义“已投递/已确认”并清理，避免把记录当已通知。
- **停止（13）**：未实现；`recentStops` 当前恒为空、`capabilities.stop=false`，`notifications` 尚无 `stop` 生产者。
- **崩溃对账与副作用核查（18）**：未实现；恢复包只给记录视图，不判定 in-flight 尝试存活、不核查提交/合并等副作用，`capabilities.crashReconciliation=false`。旧尝试迟到结果处理仍依赖既有 `requestId`/`running` 校验。
- **恢复包上限**：任务 50 条、通知 20 条、失败 5 条为 v0.1 默认；任务/通知省略数量在 `summary.omittedTaskCount` / `summary.omittedNotifications` 报告，最近失败只保留最近 5 条。
- **真实用户动作注册表**：`userActionResolver` 端口已定义并 fail closed，但**真实 DSH 侧尚未接入**。未注入时批准一律 403；接入后应把宿主记录的按钮/菜单动作 ID 绑定到 `{ taskId, kind: 'plan-approval' }`。
- **实施会话后续闭环**：实施尝试的回合结束事实目前不会被处理（`onSessionTurnEnd` 对 `implementation` 返回 `ignored`）；独立审查返工属票 14，验收/集成属票 15。
- **清理（16）、跨工作区（19/20）**：均未实现。worktree 失败后的 git 残留需要票 18 的核查与人工决定；本票只保证不写假状态。
- **要求补充（follow-up）与一轮返工**：属票 10 / 14；向已派发任务再次 `submit` 会返回 409 `task-not-clarifying`（澄清补充除外，见恢复续作）。
- **真实 DSH 运行态验收**：未安装、未跑真实模型、未验证真实 `session/event`、真实只读/workspace-write 沙箱与 Windows 权限；票 01 的缺口仍在。`cwd` 指向 worktree 不等于宿主强制授权根。
- **浏览器普通 fetch 路由**：只实现注入的 `connection.fetch` 形态；webServer exact 路由未接。
- **单文件存储**：未做 schema 迁移、并发多进程写入、审计导出；新增 `approvals` / `notifications` 表对旧 state.json 向后兼容（缺表按空表加载，`STORE_VERSION` 未变）。
- **工作区仓库根校验**：进入实施要求已批准工作区就是 Git 仓库根；仓库子目录暂不支持（避免 worktree 覆盖批准范围外文件）。

## 与执行契约的差异 / 待裁决

1. **消息消费证据**：契约 §4 区分 `admitted → seen → processed`；本实现只记录出站 `accepted`（投递接纳），没有消费/完成证据。属票 17。
2. **审查验证命令**：契约 §8 允许审查运行已批准验证；本实现只依赖只读 sandbox 模式，没有受限命令执行通道，因此不声称「审查可运行获准验证」。
3. **证据可定位性**：本实现校验路径形状（相对路径、行号），是否真实存在由审查会话核对；未做 Host 侧文件存在性校验（避免越过只读边界）。
4. **状态命名**：契约 §2 使用 `planning/approved/implementing`；本实现分析切片自带 `analysis_running/review_pending/...`，实施准入从 `reviewed` 分叉出 `approved/implementing`。两套命名需在后续票统一，当前映射见上文状态图。
5. **批准来源接入**：契约 §3 要求「批准只来自宿主记录的用户动作」。本实现在端口层 fail closed，但宿主真实动作注册表与 HTTP 层鉴权未接；这是**进入可用前必须解决**的接入项。
6. **`readOnlyEnforced` 字段复用**：实施会话用同一网关返回字段确认 sandbox 模式生效（值为「请求模式是否已确认」），字段名沿用 `readOnlyEnforced`，语义已超出「只读」。后续可重命名为 `sandboxEnforced`。
7. **worktree 生命周期**：本票只做创建/复用与记录，不含清理（票 16）、基线产物保留、失败残留核查（票 18）。`worktreeRoot` 默认落在中枢数据目录，不写被分析仓库。
8. **实施会话 prompt**：只传递任务描述、批准范围、计划版本与证据引用，不含分析完整转录；执行提示词格式仍可能随客户端/审查票调整。
9. **通知合并窗口**：契约 §9 只要求“窗口内合并”，未给具体时长。本实现默认 **15 分钟**（`notificationMergeWindowMs` 可配置）作为 v0.1 工程选择，需要产品确认或后续票统一。
10. **通知投递状态**：契约 §10 的 `notifications` 含“已投递状态”；本实现只记录 `pending`，没有 ack/投递状态流转与唤醒机制。属后续票（与票 17 的消息消费证据相邻）。
11. **恢复包范围与上限**：契约只列恢复内容，未规定条数/排序。本实现按 `updatedAt` 倒序、任务 50 / 通知 20 / 最近失败 5，省略数量在 `summary` 报告；已完成任务不进入活跃索引，用查询接口读取详情。
12. **恢复包不等价于对账**：契约 §6 的恢复顺序包含 in-flight 核查与副作用核查；本票只做“记录视图 + 缺口报告”，票 18 才做对账。`capabilities` 明确标注，避免把“能恢复任务索引”当成“已确认执行结果”。
