# 中枢 Agent v0.1（Host 侧协调层）

`dsh-central-agent` 是中枢 Agent v0.1 的 Host 侧协调层。已实现两个垂直切片：

- **票 09（只读分析）**：用户提交「工作区 + 分析需求」→ 中枢创建独立执行会话（显式 read-only）→ 执行只读分析 → 回报结构化摘要与证据引用 → 派发**执行会话之外的独立只读审查会话** → 记录审查结论 `passed` / `blocked` → 用户接受后任务完成。
- **票 12（批准方案 → 按需进入 worktree）**：用户对具体方案版本批准后任务进入 `approved`（**此阶段不创建 worktree**）；只有显式「开始修改」动作才确认仓库身份/分支/基线提交/未提交修改处理方式，创建或复用任务 worktree 与分支，并切换到受限实施会话（`workspace-write`）；脏基线不自动 stash/提交/复制，非 Git 工作区拒绝进入实施。

本包是纯 ESM JavaScript，**无构建步骤**，测试只依赖 Node 内置 `node --test`，不需要 `pnpm install`。

## 当前边界（重要）

- 只实现「分析闭环 + 方案批准/进入实施」。**不实现停止（13）、独立审查返工（14）、验收/串行集成（15）、worktree 清理（16）、实施恢复（18）、跨工作区（19/20）**。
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
4. 数据目录：`config.dataDir` > `<profileContext.dir>/central-agent`；不写被分析工作区。
5. 缺少宿主服务时插件仍加载，路由返回 503 并说明缺哪些服务。

## 对外 API

### 服务层（`src/hub-service.js`）

```js
new CentralAgentService({
  store, gateway, clock, ids, inspector, reviewScheduler, // 票 09
  git, worktreeRoot, userActionResolver, implementationSandboxMode, // 票 12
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

### HTTP 路由（`src/routes.js`）

宿主注册契约是 `connection.fetch.register({ path, methods, fetch })`。

| 方法与路径 | 作用 |
| --- | --- |
| `POST /api/central-agent/tasks` | 提交指令，body：`workspace` / `workspaces` / `description` / `taskId`；返回 `{ outcome, task }`。歧义时 `outcome=clarification_required`。 |
| `GET /api/central-agent/tasks` | 任务侧栏摘要 `{ tasks: [...] }`。 |
| `GET /api/central-agent/task?taskId=...` | 任务详情 `{ task }`；未知 404。 |
| `POST /api/central-agent/accept` | 验收，body：`{ taskId, by?, note? }`；未审查通过 409。 |
| `POST /api/central-agent/approve` | 方案批准，body：`{ taskId, planVersion, scopeSummary, actionId, workspaces? }`；`actionId` 是宿主记录的用户动作引用。返回 `{ outcome, task }`；来源不可信 403、版本不符 409。 |
| `POST /api/central-agent/implement` | 显式开始修改，body：`{ taskId, planVersion?, workspace?, scopeSummary?, baselinePolicy?, handoffReason? }`。返回 `{ outcome, task }`；缺失批准 409、越界批准 403、非 Git 422、脏基线未决时 `outcome=baseline_confirmation_required`（200）。 |

错误体统一为 `{ code, message, details? }`：400（输入形状）、403（只读违例）、404（未知）、409（状态冲突）、415（非 JSON）、422（路径/意图校验）、500（内部）、503（服务未就绪）。

> 说明：`connection.fetch` 是宿主 RPC 通道；真实浏览器普通 `fetch` 若需要 webServer exact 路由，属后续接入工作，本票未实现也不声称已完成。

## 任务事实与状态

数据落盘为 `<dataDir>/state.json`（版本化单文件，tmp + rename 原子替换，写入串行化），逻辑表：`tasks` / `attempts` / `messages` / `reports` / `reviews` / `approvals`。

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

## 如何测试

```powershell
cd plugins/central-agent
node --test "tests/*.test.mjs"
```

- 只依赖 Node 内置测试运行器（在 Node v24.22.1 上通过），无任何第三方依赖，无需 `pnpm install`。
- 测试使用临时目录与 fake 网关/Host/git/用户动作来源，不接触真实 profile、会话存储或工作区之外的数据。
- `worktree.test.mjs` 在**临时 git 仓库**上验证真实 `git worktree add` / 复用 / 脏文件识别；环境没有 git 时该文件整体 skip。**不会操作本仓库或其他真实 worktree。**
- 覆盖接缝：`CentralAgentService`（提交/回报/审查/验收/批准/进入实施）、批准校验纯函数、HTTP 路由映射、`HostSessionGateway` 端口映射与 `turn/end` 回报、真实 git worktree 端口、插件包形态。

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

- **客户端面板与批准 UI**：无对话主区、侧栏、证据抽屉、批准按钮；批准/开始实施只有服务函数与 HTTP 路由。路由层没有鉴权与 Origin 校验（由宿主连接层负责）。
- **真实用户动作注册表**：`userActionResolver` 端口已定义并 fail closed，但**真实 DSH 侧尚未接入**。未注入时批准一律 403；接入后应把宿主记录的按钮/菜单动作 ID 绑定到 `{ taskId, kind: 'plan-approval' }`。
- **实施会话后续闭环**：实施尝试的回合结束事实目前不会被处理（`onSessionTurnEnd` 对 `implementation` 返回 `ignored`）；独立审查返工属票 14，验收/集成属票 15。
- **停止（13）、清理（16）、恢复（18）、跨工作区（19/20）**：均未实现。worktree 失败后的 git 残留需要票 18 的核查与人工决定；本票只保证不写假状态。
- **要求补充（follow-up）与一轮返工**：属票 10 / 14；向已派发任务再次 `submit` 会返回 409 `task-not-clarifying`。
- **真实 DSH 运行态验收**：未安装、未跑真实模型、未验证真实 `session/event`、真实只读/workspace-write 沙箱与 Windows 权限；票 01 的缺口仍在。`cwd` 指向 worktree 不等于宿主强制授权根。
- **浏览器普通 fetch 路由**：只实现注入的 `connection.fetch` 形态；webServer exact 路由未接。
- **单文件存储**：未做 schema 迁移、并发多进程写入、审计导出；新增 `approvals` 表对旧 state.json 向后兼容（缺表按空表加载，`STORE_VERSION` 未变）。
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
