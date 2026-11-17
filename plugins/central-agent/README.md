# 中枢 Agent v0.1（Host 侧只读分析切片）

`dsh-central-agent` 是中枢 Agent v0.1 的 Host 侧协调层。本目录实现**票 09「指定工作区，完成一次只读分析」**的垂直切片：

用户提交「工作区 + 分析需求」→ 中枢创建独立执行会话（显式 read-only）→ 执行只读分析 → 回报结构化摘要与证据引用 → 派发**执行会话之外的独立只读审查会话** → 记录审查结论 `passed` / `blocked` → 用户接受后任务完成。

本包是纯 ESM JavaScript，**无构建步骤**，测试只依赖 Node 内置 `node --test`，不需要 `pnpm install`。

## 当前边界（重要）

- 只实现分析闭环。**不创建 worktree、不修改被分析仓库、不实现停止/集成/知识读取/复盘**；这些属于后续票据。
- 真实 DSH 宿主上的只读强制边界**尚未做运行态验收**。票 01 已记录：当前 DSH 没有开箱的只读预设；`read-only` 是 sandbox 模式，需要显式写入并验证。本适配器会写入 `sandbox/mode` 并核对；核对不了就返回 `readOnlyEnforced:false`，服务层随即 fail closed（不投递请求），不会假装边界已生效。
- 客户端面板（对话/侧栏/证据抽屉）未实现；本票只提供查询函数与 Host HTTP 路由。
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
3. 数据目录：`config.dataDir` > `<profileContext.dir>/central-agent`；不写被分析工作区。
4. 缺少宿主服务时插件仍加载，路由返回 503 并说明缺哪些服务。

## 对外 API

### 服务层（`src/hub-service.js`）

```js
new CentralAgentService({ store, gateway, clock, ids, inspector, reviewScheduler })
```

依赖全部通过参数注入：`store`（任务存储）、`gateway`（会话网关）、`clock`（时钟）、`ids`（标识生成）、`reviewScheduler`（审查调度端口，缺省时用内置的独立只读审查派发）。测试用 fake 实现这些端口。

| 方法 | 说明 |
| --- | --- |
| `submit({ workspace, workspaces?, description, title?, taskId?, intent? })` | 提交分析指令。返回 `{ outcome, task }`；`outcome` 为 `dispatched` / `clarification_required` / `attention_required`。 |
| `getTask(taskId)` | 任务视图；未知返回 `null`。 |
| `listTasks()` | 任务侧栏摘要（按 `updatedAt` 倒序）。 |
| `onSessionTurnEnd(sessionId, { requestId, reason, finalText })` | 接收执行/审查会话回合结束事实；只处理当前 `running` 尝试与匹配的 `requestId`，重复/迟到回报不改状态。 |
| `acceptResult(taskId, { by, note })` | 用户验收。只有 `reviewed` 状态可验收；纯分析任务验收即 `completed`。 |
| `assertAction(attemptIdOrSessionId, action)` | 动作边界校验：只读尝试上的实施类动作抛 403 `read-only-violation`。 |

### HTTP 路由（`src/routes.js`）

宿主注册契约是 `connection.fetch.register({ path, methods, fetch })`。

| 方法与路径 | 作用 |
| --- | --- |
| `POST /api/central-agent/tasks` | 提交指令，body：`workspace` / `workspaces` / `description` / `taskId`；返回 `{ outcome, task }`。歧义时 `outcome=clarification_required`。 |
| `GET /api/central-agent/tasks` | 任务侧栏摘要 `{ tasks: [...] }`。 |
| `GET /api/central-agent/task?taskId=...` | 任务详情 `{ task }`；未知 404。 |
| `POST /api/central-agent/accept` | 验收，body：`{ taskId, by?, note? }`；未审查通过 409。 |

错误体统一为 `{ code, message, details? }`：400（输入形状）、403（只读违例）、404（未知）、409（状态冲突）、415（非 JSON）、422（路径/意图校验）、500（内部）、503（服务未就绪）。

> 说明：`connection.fetch` 是宿主 RPC 通道；真实浏览器普通 `fetch` 若需要 webServer exact 路由，属后续接入工作，本票未实现也不声称已完成。

## 任务事实与状态

数据落盘为 `<dataDir>/state.json`（版本化单文件，tmp + rename 原子替换，写入串行化），逻辑表：`tasks` / `attempts` / `messages` / `reports` / `reviews`。

任务状态：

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

关键事实：

- 每次派发生成新的 `attempt`；`attempt.requestedSessionId` 是预生成请求值，`attempt.sessionId` 是**宿主实际返回**并持久化的身份，后续 `prompt` 一律用后者。
- `messages` 记录出站投递（`status:'accepted'` 只表示宿主接纳，不等于已处理/完成）。
- `reports` 只保存 `summary` / `findings` / `evidence`，**不保存完整转录**；解析失败的报告也不落正文。
- `reviews` 记录独立审查会话、结论、阻断项。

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

## 只读边界（分层）

1. **意图**：`submit` 只接受 `intent: 'analysis'`；实施类意图在协调层被 422 `implementation-not-supported` 拒绝，不创建会话。
2. **宿主模式**：创建执行/审查会话时都显式传 `sandboxMode: 'read-only'`；真实适配器写入 `sandbox/mode` 并核对回读值。
3. **fail closed**：宿主没有可附加 Session 或无法回读 sandbox 模式时 `readOnlyEnforced:false`，服务记录 `needs_attention` 且**不投递任何请求**。
4. **动作拒绝**：`assertAction` 在只读尝试上拒绝 `write/edit/commit/merge/...` 等实施类动作（403），不产生宿主副作用。
5. **结果校验**：报告若声称 `changedFiles` / `writes:true` / `kind:implementation`，判为 `read-only-violation`，不进入正式报告、不派发审查。
6. **提示词**：只说明任务与输出格式，不作为权限边界。

## 如何测试

```powershell
cd plugins/central-agent
node --test "tests/*.test.mjs"
```

- 只依赖 Node 内置测试运行器（在 Node v24.22.1 上通过），无任何第三方依赖，无需 `pnpm install`。
- 测试使用临时目录与 fake 网关/Host，不接触真实 profile、会话存储或工作区之外的数据。
- 覆盖接缝：`CentralAgentService`（提交/回报/审查/验收）、HTTP 路由映射、`HostSessionGateway` 端口映射与 `turn/end` 回报、插件包形态。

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

- **客户端面板**：无对话主区、侧栏、证据抽屉；只有服务函数与 HTTP 路由。
- **要求补充（follow-up）与一轮返工**：属票 10 / 14；向已派发任务再次 `submit` 会返回 409 `task-not-clarifying`。
- **worktree、停止、集成、清理、投递恢复、中枢恢复、知识读取/复盘**：后续票据，均未实现。
- **真实 DSH 运行态验收**：未安装、未跑真实模型、未验证真实 `session/event`、真实只读沙箱与 Windows 权限；票 01 的缺口仍在。
- **浏览器普通 fetch 路由**：只实现注入的 `connection.fetch` 形态；webServer exact 路由未接。
- **单文件存储**：未做 schema 迁移、并发多进程写入、审计导出。
- **授权来源**：`accept` 的 `by` 由调用方传入，不代表宿主真实用户事件鉴权；契约 §3「批准只来自宿主记录的用户动作」需在接入层落实，本票未验证。

## 与执行契约的差异 / 待裁决

1. **消息消费证据**：契约 §4 区分 `admitted → seen → processed`；本票只记录出站 `accepted`（投递接纳），没有消费/完成证据，不能据此判断执行完成。属票 17。
2. **审查验证命令**：契约 §8 允许审查运行已批准验证；本票只依赖只读 sandbox 模式，没有受限命令执行通道，因此不声称「审查可运行获准验证」。
3. **证据可定位性**：本票校验路径形状（相对路径、行号），是否真实存在由审查会话核对；未做 Host 侧文件存在性校验（避免越过只读边界）。
4. **状态命名**：契约示例状态机面向全流程；本票使用分析切片状态（`analysis_running/review_pending/review_running/reviewed/review_blocked/completed/needs_attention`），后续票接入实施/集成时需对齐。
5. **报告格式**：当前 JSON 契约由本实现定义，客户端与执行提示词适配未做，可能随 UI 票调整。
6. **事件关联**：`turn/end` 依赖 `user/message.source.rpcId` + turn 号关联；真实宿主的 `rpcId`/turn 语义与本适配器假设一致与否未在运行环境验证。
