# 中枢 Agent v0.1（Host 侧：只读分析 + 补充要求）

`dsh-central-agent` 是中枢 Agent v0.1 的 Host 侧协调层。本目录实现**票 09「指定工作区，完成一次只读分析」**与**票 10「向原任务可靠补充要求」**的垂直切片：

用户提交「工作区 + 分析需求」→ 中枢创建独立执行会话（显式 read-only）→ 执行只读分析 → 回报结构化摘要与证据引用 → 派发**执行会话之外的独立只读审查会话** → 记录审查结论 `passed` / `blocked` → 用户接受后任务完成。

执行过程中，用户可以对**原任务**补充约束、纠正方向或回答执行会话提出的问题：补充持久化后投递到原任务绑定的执行会话（不新建任务、不换工作区），消息状态按证据分级显示 `saved → admitted → seen → processed`；同一 `messageId` 重复提交不会产生第二条业务命令；旧尝试/重复报告只进历史，不覆盖当前状态。

本包是纯 ESM JavaScript，**无构建步骤**，测试只依赖 Node 内置 `node --test`，不需要 `pnpm install`。

## 当前边界（重要）

- 实现分析闭环与补充要求通道。**不创建 worktree、不修改被分析仓库、不实现停止/集成/知识读取/复盘/投递崩溃恢复**；这些属于后续票据。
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
| `listTasks()` | 任务侧栏摘要（按 `updatedAt` 倒序，含 `pendingQuestionCount`）。 |
| `onSessionTurnEnd(sessionId, { requestId, reason, finalText })` | 接收执行/审查会话回合结束事实；只处理当前 `running` 尝试与匹配的 `requestId`，重复/迟到回报只进历史。 |
| `onSessionEvent(sessionId, { type: 'user/message', data: { source: { rpcId }, turn } })` | 接收宿主会话事件；`user/message` 的 `rpcId` 命中补充消息时记录模型可见证据（`seen`）。真实适配器在 `session/event` 上自动调用。 |
| `addFollowup(taskId, { messageId?, content, kind?, questionId? })` | 对原任务补充要求/纠正/回答问题。返回 `{ outcome, message, task }`；`outcome` 为 `admitted` / `duplicate` / `delivery_failed`。`kind` 为 `supplement`（默认）/ `correction` / `answer`。 |
| `getFollowups(taskId)` | 任务的补充消息与问题（含消息状态与证据历史）；未知任务 404。 |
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
| `POST /api/central-agent/follow-up` | 补充要求/回答，body：`{ taskId, content, messageId?, kind?, questionId? }`；返回 `{ outcome, message, task }`。 |
| `GET /api/central-agent/follow-ups?taskId=...` | 补充消息与问题 `{ messages, questions, pendingQuestions }`；未知任务 404。 |

错误体统一为 `{ code, message, details? }`：400（输入形状）、403（只读违例）、404（未知任务/尝试/问题）、409（状态冲突：任务/尝试不接收补充、messageId 冲突、问题已回答等）、415（非 JSON）、422（路径/意图/内容校验）、500（内部）、503（服务未就绪）。

> 说明：`connection.fetch` 是宿主 RPC 通道；真实浏览器普通 `fetch` 若需要 webServer exact 路由，属后续接入工作，本票未实现也不声称已完成。

## 任务事实与状态

数据落盘为 `<dataDir>/state.json`（版本化单文件，tmp + rename 原子替换，写入串行化），逻辑表：`tasks` / `attempts` / `messages` / `reports` / `reviews` / `questions` / `history`。

兼容性：`STORE_VERSION` 仍为 1；`questions` / `history` 是**追加表**，读取旧 `state.json` 时缺表即补空表，不需要迁移，旧实现也不会因多出的表报错。补充消息记录另带 `version` 字段（`MESSAGE_RECORD_VERSION = 1`），只有带该版本号的记录参与补充通道状态机；票 09 的旧出站消息（`status:'accepted'`）不受影响。

任务状态（在票 09 基础上新增 `question_pending`）：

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

关键事实：

- 每次派发生成新的 `attempt`；`attempt.requestedSessionId` 是预生成请求值，`attempt.sessionId` 是**宿主实际返回**并持久化的身份，后续 `prompt` 一律用后者。
- `messages` 记录出站投递。票 09 的记录 `status:'accepted'` 只表示宿主接纳，不等于已处理/完成。
- `reports` 只保存 `summary` / `findings` / `evidence`，**不保存完整转录**；解析失败的报告也不落正文。
- `reviews` 记录独立审查会话、结论、阻断项。
- `questions` 记录执行会话的提问、状态（`pending` / `answered`）与回答摘要；任务视图通过 `questions` / `pendingQuestions` 呈现。
- `history` 记录迟到/重复报告、requestId 不匹配、未知会话、无证据回执等事实；任务视图只返回该任务相关历史的**摘要与元数据**。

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

执行会话在处理用户补充后，需要在输出中附带回执（`processed` 的唯一证据）：

```json
{ "kind": "followup-ack", "handled": ["messageId"] }
```

执行会话需要用户确认时，输出提问（中枢呈现为待回答问题，保持尝试运行）：

```json
{ "kind": "question", "question": "需要用户回答的问题", "options": ["可选项（可选）"] }
```

回执 / 提问与正式分析报告可以出现在同一回合；只有分析报告会结束分析与派发审查，只有回执的回合保持尝试运行等待后续回合。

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
- 覆盖接缝：`CentralAgentService`（提交/补充/回报/审查/验收）、HTTP 路由映射、`HostSessionGateway` 端口映射与 `turn/end`/`user/message` 回报、插件包形态。

## 票 09 验收项对应

| 验收项 | 落点 | 测试 |
| --- | --- | --- |
| 接受工作区+任务描述，创建执行会话，持久化宿主实际返回的会话 ID | `submit` / `sessionId` 持久化 | `submit.test.mjs`、`host-gateway.test.mjs` |
| 目标/归属歧义先提问、不派发 | `clarification_required`（多候选工作区 / 任务工作区不匹配） | `submit.test.mjs`、`query-routes.test.mjs` |
| 只读意图显式（sandbox 模式）、实现层拒绝实施类动作 | `sandboxMode:'read-only'`、`readOnlyEnforced` 校验、`assertAction`、报告违例检测 | `submit.test.mjs`、`analysis-review.test.mjs` |
| 结果附证据引用，独立审查记录 passed/blocked | `reports.evidence` + 独立 `review` 会话 | `analysis-review.test.mjs` |
| 非 Git 可分析；任务状态可查询 | `workspace.isGit=false`；`getTask/listTasks` + 路由 | `submit.test.mjs`、`query-routes.test.mjs` |
| 普通执行日志不进入中枢 | 只存摘要/证据；转录标记不落盘、不回传 | `analysis-review.test.mjs` |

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

## 明确未实现 / 降级

- **客户端面板**：无对话主区、侧栏、证据抽屉；只有服务函数与 HTTP 路由。
- **停止、worktree、集成、清理、投递崩溃恢复、中枢恢复、知识读取/复盘、独立审查返工**：后续票据，均未实现（票 11–14、17 等）。
- **补充的跨尝试恢复**：本票不实现“消息已入队但未消费时崩溃”的恢复（票 17）。当前进程重启后，`saved`/`failed` 消息可用同一 `messageId` 重试投递；已 `admitted` 但宿主实际未消费的消息不会自动重投，也不会被标成已处理。
- **排队补充与回合结束的竞态**：若补充已 `admitted`、但执行会话在分析报告回合结束前没有消费它，尝试仍会完成（补充保持 `admitted`/`seen`，可查但不推进）。按顺序消费与跨回合保证属票 17 的投递恢复范围。
- **`processed` 证据来源**：本票要求执行会话输出 `followup-ack`；真实模型是否稳定遵守该提示词未在运行环境验证。没有回执时消息停在 `seen`，不会显示为已处理。
- **真实 DSH 运行态验收**：未安装、未跑真实模型、未验证真实 `session/event`、真实只读沙箱与 Windows 权限；票 01 的缺口仍在。
- **浏览器普通 fetch 路由**：只实现注入的 `connection.fetch` 形态；webServer exact 路由未接。
- **单文件存储**：未做迁移框架、并发多进程写入、审计导出；`history` 最多保留 500 条（超出丢最旧）。
- **授权来源**：`accept` 的 `by` 由调用方传入，不代表宿主真实用户事件鉴权；契约 §3「批准只来自宿主记录的用户动作」需在接入层落实，本票未验证。

## 与执行契约的差异 / 待裁决

1. **消息消费证据**：契约 §4 的 `saved → admitted → seen → processed` 在本票的补充通道落地（`admitted` 来自宿主接纳、`seen` 来自 `user/message` 事件、`processed` 来自执行会话回执）。票 09 的旧出站消息仍只有 `accepted`；对执行/审查请求本身的消费证据仍属票 17。
2. **`processed` 的定义**：本票把“执行会话显式回执 messageId”当作业务处理证据，而不是“回合结束/会话空闲”。这需要执行提示词契约配合；若用户/契约要求以任务产物变化为证据，需要另行定义。
3. **多回合执行尝试**：票 09 假设一次尝试一个回合结束即分析完成；本票在“回执回合/提问回合”不结束尝试，允许后续回合继续。宿主的 turn 语义若与此不同，需要真实运行态核对。
4. **审查验证命令**：契约 §8 允许审查运行已批准验证；本票只依赖只读 sandbox 模式，没有受限命令执行通道，因此不声称「审查可运行获准验证」。
5. **证据可定位性**：本票校验路径形状（相对路径、行号），是否真实存在由审查会话核对；未做 Host 侧文件存在性校验（避免越过只读边界）。
6. **状态命名**：契约示例状态机面向全流程；本票使用分析切片状态（`analysis_running/question_pending/review_pending/review_running/reviewed/review_blocked/completed/needs_attention`），后续票接入实施/集成时需对齐。
7. **报告格式**：当前 JSON 契约（含 `followup-ack` / `question`）由本实现定义，客户端适配未做，可能随 UI 票调整。
8. **事件关联**：`turn/end` 依赖 `user/message.source.rpcId` + turn 号关联；真实宿主的 `rpcId`/turn 语义与本适配器假设一致与否未在运行环境验证。
9. **存储版本**：`state.json` 顶层版本保持 1，通过追加表与记录级 `version` 兼容旧数据；正式的 schema 迁移策略仍未定（票 11 恢复需要载入这些事实）。
