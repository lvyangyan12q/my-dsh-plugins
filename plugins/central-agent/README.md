# 中枢 Agent v0.1（Host 侧协调层）

`dsh-central-agent` 是中枢 Agent v0.1 的 Host 侧协调层。已实现五个垂直切片：

- **票 09（只读分析）**：用户提交「工作区 + 分析需求」→ 中枢创建独立执行会话（显式 read-only）→ 执行只读分析 → 回报结构化摘要与证据引用 → 派发**执行会话之外的独立只读审查会话** → 记录审查结论 `passed` / `blocked` → 用户接受后任务完成。
- **票 10（向原任务可靠补充要求）**：执行过程中用户可以对**原任务**补充约束、纠正方向或回答执行会话提出的问题。补充投递到原任务绑定的执行会话（不新建任务、不换工作区），消息状态按证据分级显示 `saved → admitted → seen → processed`；同一 `messageId` 重复提交不产生第二条业务命令；旧尝试/重复报告只进历史，不覆盖当前状态。
- **票 12（批准方案 → 按需进入 worktree）**：用户对具体方案版本批准后任务进入 `approved`（**此阶段不创建 worktree**）；只有显式「开始修改」动作才确认仓库身份/分支/基线提交/未提交修改处理方式，创建或复用任务 worktree 与分支，并切换到受限实施会话（`workspace-write`）；脏基线不自动 stash/提交/复制，非 Git 工作区拒绝进入实施。
- **票 11（换会话恢复）**：新中枢会话可请求**恢复包**（活跃任务索引、每任务阶段与工作区、待决策项、批准引用、未交付结果摘要、最近失败/停止状态、待处理通知、记录缺口），只来自持久任务记录，不复制聊天/日志/报告正文；关键事件（待决策 / 失败 / 停止 / 交付）生成可恢复、可去重的通知记录，普通进度只落任务记录。
- **票 13（停止任务并核实）**：用户要求停止时先**持久推进 `stopEpoch` 并把任务标记 `stopping`**（此后该任务禁止任何新派发），再尽力取消当前活动尝试、移除/取代残留输入、处置后台任务与子会话；只有拿到宿主停止证据才进入 `stopped`，否则保持 `stopping`（仍在收敛）或 `stop_failed`（无法确认）。停止不自动回滚，只报告已产生的 worktree/实施会话/基线等影响；`stopped` / `stop_failed` 产生 `stop` 类关键事件通知；用户可显式恢复（停止代次不变、批准与证据不变）。

本包是纯 ESM JavaScript，**无构建步骤**，测试只依赖 Node 内置 `node --test`，不需要 `pnpm install`。

## 当前边界（重要）

- 实现「分析闭环 + 补充要求通道 + 方案批准/进入实施 + 换会话恢复 + 停止核实/恢复」。**不实现独立审查返工（14）、验收/串行集成（15）、worktree 清理（16）、投递崩溃恢复（17）、崩溃对账与副作用核查（18）、跨工作区（19/20）**。
- 停止**先落栅栏再取消**：`stopEpoch` 与 `stopping` 在同一原子写事务里持久化，之后任何分析/补充/实施/审查派发都被 409 拒绝（错误码见下文）。宿主 `cancel` 返回 `accepted` 只记为「取消已请求」，不算已停止。
- 换会话恢复只给**索引与摘要**，不做崩溃后的对账与副作用核查（票 18）：`capabilities.crashReconciliation=false`。记录缺失/不一致只写进恢复包 `gaps`，不由模型猜测补齐；`state.json` 版本不符时恢复请求显式失败（500 `store/bad-version`），不返回空包。
- 通知只生成**持久化记录**，尚未实现通知投递/确认（ack）与真实唤醒宿主模型；待处理通知会保留到后续票据处理，不能把“有通知记录”当成“用户已收到”。
- 批准后**不会**自动创建 worktree；worktree 只在 `startImplementation` 通过全部校验后创建或复用。失败时不会把未确认的 worktree 写成「已创建」。
- **批准来源必须由宿主记录的真实用户动作校验**。本包通过注入端口 `userActionResolver` 校验；真实 DSH 的用户动作注册表**尚未接入**，默认未注入时所有批准请求 fail closed（403 `approval-source-untrusted`）。模型输出、聊天文本、调用参数中的「用户已批准」都不产生许可。
- 补充要求只投递给**原任务当前运行中的分析尝试**；任务/尝试不存在、已结束或进入不可接收状态时返回明确错误，不静默丢弃。`processed` 需要执行会话的结构化回执，宿主只返回接纳时状态停在 `admitted`。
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
4. 补充通道事件：`HostSessionGateway` 订阅宿主 `session/event`，把 `user/message`（带 `source.rpcId`）上报给服务层的 `onSessionEvent`，用作消息 `seen` 证据；测试可直接调用该方法注入事件。
5. 通知合并窗口：`notificationMergeWindowMs`（缺省 15 分钟，见 `src/notifications.js`）。
6. 数据目录：`config.dataDir` > `<profileContext.dir>/central-agent`；不写被分析工作区。
7. 缺少宿主服务时插件仍加载，路由返回 503 并说明缺哪些服务。
8. 停止端口使用宿主 `sessionController.cancel/state/updateQueue/wait` 与可选服务 `jobs`、`subagents`：未挂载后两者时后台任务/子会话核查能力如实标为不可用，停止不会凭“没看到”宣称完成。

## 对外 API

### 服务层（`src/hub-service.js`）

```js
new CentralAgentService({
  store, gateway, clock, ids, inspector, reviewScheduler, // 票 09
  git, worktreeRoot, userActionResolver, implementationSandboxMode, implementationService, // 票 12
  notificationMergeWindowMs, // 票 11（缺省 15 分钟）
})
```

依赖全部通过参数注入：`store`（任务存储）、`gateway`（会话网关）、`clock`（时钟）、`ids`（标识生成）、`reviewScheduler`（审查调度端口，缺省时用内置的独立只读审查派发）；`git`（worktree 端口：`inspect` / `ensureWorktree`）、`worktreeRoot`（任务 worktree 父目录）、`userActionResolver`（宿主真实用户动作校验端口）、`implementationSandboxMode`（缺省 `workspace-write`）。批准与实施编排住在 `src/implementation-service.js`，校验纯函数住在 `src/approval.js`，worktree 计划与真实 git 端口住在 `src/worktree.js`；补充要求通道住在 `src/followup-service.js`（状态机 `src/message-states.js`、历史 `src/history.js`、回执/提问解析 `src/followup-parser.js`）。测试用 fake 实现这些端口。

| 方法 | 说明 |
| --- | --- |
| `submit({ workspace, workspaces?, description, title?, taskId?, intent? })` | 提交分析指令。返回 `{ outcome, task }`；`outcome` 为 `dispatched` / `clarification_required` / `attention_required`。 |
| `getTask(taskId)` | 任务视图；未知返回 `null`。 |
| `listTasks()` | 任务侧栏摘要（按 `updatedAt` 倒序，含 `pendingQuestionCount`）。 |
| `onSessionTurnEnd(sessionId, { requestId, reason, finalText })` | 接收执行/审查会话回合结束事实；只处理当前 `running` 尝试与匹配的 `requestId`，重复/迟到回报只进历史。 |
| `onSessionEvent(sessionId, { type: 'user/message', data: { source: { rpcId }, turn } })` | 接收宿主会话事件；`user/message` 的 `rpcId` 命中补充消息时记录模型可见证据（`seen`）。 |
| `addFollowup(taskId, { messageId?, content, kind?, questionId? })` | 对原任务补充要求/纠正/回答问题。返回 `{ outcome, message, task }`；`outcome` 为 `admitted` / `duplicate` / `delivery_failed`。`kind` 为 `supplement`（默认）/ `correction` / `answer`。 |
| `getFollowups(taskId)` | 任务的补充消息与问题（含消息状态与证据历史）；未知任务 404。 |
| `acceptResult(taskId, { by, note })` | 用户验收。只有 `reviewed` 状态可验收；纯分析任务验收即 `completed`。 |
| `approvePlan(taskId, { planVersion, scopeSummary, workspaces?, actionId })` | 记录方案批准：绑定任务、计划版本、工作区集合、范围摘要与可信用户动作来源；任务进入 `approved`，**不创建 worktree**。 |
| `startImplementation(taskId, { planVersion?, workspace?, scopeSummary?, baselinePolicy?, handoffReason? })` | 显式「开始修改」：校验批准 → 确认基线 → 创建/复用 worktree → 切到受限实施会话并记录交接。`baselinePolicy` 为 `head-only`（保留原工作区未提交修改、以 HEAD 为基线）或 `cancel`。`outcome` 可为 `implementation_started` / `baseline_confirmation_required` / `implementation_cancelled` / `dispatch_blocked_by_stop` / `attention_required`。 |
| `stopTask(taskId, { reason?, by?, waitTimeoutMs? })` | 停止任务：先持久推进 `stopEpoch`、标记 `stopping` 并禁止后续派发，再取消活动会话、处置残留输入/后台任务/子会话，按证据返回 `stopped` / `stopping` / `stop_failed`。已 `stopped` 时幂等（不推进代次）；已完成任务 409 `task-not-stoppable`。 |
| `verifyStop(taskId, { waitTimeoutMs? })` | 再次核实停止：把 `stopping` 推进到 `stopped` / `stop_failed`；`stop_failed` 在宿主恢复后可重试核实；`stopped` 幂等返回。不推进停止代次。 |
| `resumeTask(taskId, { by?, note? })` | 显式恢复：只解除停止栅栏，**不推进 `stopEpoch`、不改已有批准与证据**。仍在 `stopping` 时恢复停止前状态；已确认停止时任务进入 `needs_attention`（原执行尝试不复活，`attention.code=resume-after-stopped-attempt`）。 |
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
| `POST /api/central-agent/follow-up` | 补充要求/回答，body：`{ taskId, content, messageId?, kind?, questionId? }`；返回 `{ outcome, message, task }`。 |
| `GET /api/central-agent/follow-ups?taskId=...` | 补充消息与问题 `{ messages, questions, pendingQuestions }`；未知任务 404。 |
| `POST /api/central-agent/approve` | 方案批准，body：`{ taskId, planVersion, scopeSummary, actionId, workspaces? }`；`actionId` 是宿主记录的用户动作引用。返回 `{ outcome, task }`；来源不可信 403、版本不符 409。 |
| `POST /api/central-agent/implement` | 显式开始修改，body：`{ taskId, planVersion?, workspace?, scopeSummary?, baselinePolicy?, handoffReason? }`。返回 `{ outcome, task }`；缺失批准 409、越界批准 403、非 Git 422、脏基线未决时 `outcome=baseline_confirmation_required`（200）。 |
| `POST /api/central-agent/stop` | 停止任务，body：`{ taskId, reason?, by?, waitTimeoutMs? }`。返回 `{ outcome, task, stop }`；`outcome` 为 `stopped` / `stopping` / `stop_failed`。未知任务 404、已完成任务 409 `task-not-stoppable`。 |
| `POST /api/central-agent/stop-verify` | 再次核实停止，body：`{ taskId, waitTimeoutMs? }`。返回 `{ outcome, task, stop }`；无停止记录 409 `task-not-stopping`。 |
| `POST /api/central-agent/resume` | 显式恢复，body：`{ taskId, by?, note? }`。返回 `{ outcome: 'resumed', restoredStatus, task, stop }`；不在停止栅栏 409 `task-not-stopped`。 |

错误体统一为 `{ code, message, details? }`：400（输入形状）、403（只读违例/来源不可信/越界批准）、404（未知任务/尝试/问题）、409（状态冲突：任务/尝试不接收补充、messageId 冲突、问题已回答、批准冲突等）、415（非 JSON）、422（路径/意图/内容校验）、500（内部）、503（服务未就绪）。

> 说明：`connection.fetch` 是宿主 RPC 通道；真实浏览器普通 `fetch` 若需要 webServer exact 路由，属后续接入工作，本票未实现也不声称已完成。

## 任务事实与状态

数据落盘为 `<dataDir>/state.json`（版本化单文件，tmp + rename 原子替换，写入串行化），逻辑表：`tasks` / `attempts` / `messages` / `reports` / `reviews` / `questions` / `history` / `approvals` / `notifications`。新增 `notifications` 表对旧 `state.json` 向后兼容（缺表按空表加载，`STORE_VERSION` 不变）。

兼容性：`STORE_VERSION` 仍为 1；`questions` / `history` / `approvals` 都是**追加表**，读取旧 `state.json` 时缺表即补空表，不需要迁移，旧实现也不会因多出的表报错。补充消息记录另带 `version` 字段（`MESSAGE_RECORD_VERSION = 1`），只有带该版本号的记录参与补充通道状态机；票 09 的旧出站消息（`status:'accepted'`）不受影响。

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

关键事实：

- 每次派发生成新的 `attempt`；`attempt.requestedSessionId` 是预生成请求值，`attempt.sessionId` 是**宿主实际返回**并持久化的身份，后续 `prompt` 一律用后者。
- `messages` 记录出站投递。票 09 的记录 `status:'accepted'` 只表示宿主接纳，不等于已处理/完成；票 10 的补充消息使用四级状态（见下）。
- `reports` 只保存 `summary` / `findings` / `evidence`，**不保存完整转录**；解析失败的报告也不落正文。
- `reviews` 记录独立审查会话、结论、阻断项。
- `questions` 记录执行会话的提问、状态（`pending` / `answered`）与回答摘要；任务视图通过 `questions` / `pendingQuestions` 呈现。
- `history` 记录迟到/重复报告、requestId 不匹配、未知会话、无证据回执等事实；任务视图只返回该任务相关历史的**摘要与元数据**。
- 分析报告即「方案」：每份报告登记为新的 `plan.version`（`plan-1`、`plan-2`…）。批准绑定其中某个版本；版本推进后旧批准失效（`approval-expired`）。
- `approvals` 记录 `id` / `taskId` / `planVersion` / `workspaces` / `scopeSummary` / `grantedBy` / `source` / `grantedAt`。任务上只保留 `activeApprovalId` 引用。
- `task.worktree` 记录 `path` / `branch` / `baseCommit` / `repoPath` / `repoBranch` / `created` / `reused` / `dirtyAtStart` / `baselinePolicy` / `approvalId` / `planVersion`。
- `task.handoffs` 记录分析会话 → 实施会话的交接：`from` / `to`（kind、attemptId、sessionId）、`reason`、`approvalId`、`planVersion`。
- `task.implementation` 只在实施会话创建成功且请求被宿主接纳后写入；失败尝试只留在 `attempts` 里（不会伪造「已进入实施」）。
- `task.stopEpoch` 是单调递增的停止代次；`task.stop` 记录停止栅栏、三种结果状态、取消/残留/核实证据与影响报告；`attempt.stopEpoch` 是派发时的停止代次——代次推进后旧尝试的迟到报告只进历史。
- 补充消息状态机新增停止取代边 `saved / admitted / seen / failed → superseded`：停止后未处理的消息不再被当作可执行输入。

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

错误体带 `details: { taskId, status, stopStatus, stopEpoch, action }`。`action` 区分 `analysis` / `followup` / `approve-plan` / `start-implementation` 等。栅栏同时覆盖：`submit({taskId})`、`addFollowup`、`approvePlan`、`startImplementation`；停止后落地的迟到回合报告只进 `history`（`late-report-after-stop`），不写报告、不派发审查；派发在途时落到停止后的请求会被取消并把尝试标为 `stopped`（历史 `dispatch-aborted-by-stop`）。

### 停止结果与证据

- `task.stop` 记录：`stopEpoch`、`status`、`fence`、`previousStatus`、`attemptId`、`reason`、`requestedBy`、`requestedAt`、`cancel[]`、`residual`、`verification`、`effects`、`notifiedAt`、`resume*`。
- `cancel[]` 每项：`attemptId`、`sessionId`、`kind`、`requested`、`accepted`、`code`、`message`、`at`。`accepted:true` 只表示取消已请求。
- `residual.inputs[]`：宿主队列项的处置（`removed` / `superseded` + 原因），以及 `supersededMessageIds`。
- `residual.background`：本次核查到的 `jobs` / `subagents` 终态、`killed` / `interrupted`、宿主能力 `unsupported` 标记。
- `verification.evidence.sessions[]`：每个会话的 `running`、`queueRemaining`、`pendingInput`、是否 `cold`；`verification.issues[]` 带 `code` 与 `severity`（`fatal` → `stop_failed`，`residual` → `stopping`）。
- `stop_failed` 时任务还会进入 `needs_attention`，`attention.code='stop-failed'`，附带原因摘要。

### 不自动回滚与影响报告

停止**不调用 git、不 stash/commit/revert、不删 worktree**，`task.stop.effects.rollback='not-performed'`。`effects` 只报告停止时已由中枢记录的事实：`worktree`（路径/分支/基线/是否新建）、`implementation`（attempt/session/沙箱/状态）、`baseline`（是否脏、变更数、处理策略）、handoff 次数与消息投递计数。执行会话内部的文件改动与外部副作用不在本票核查范围（票 18），`effects.externalEffects.unverified=true` 并说明原因。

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

## 只读边界（分层）

1. **意图**：`submit` 只接受 `intent: 'analysis'`；实施类意图在协调层被 422 `implementation-not-supported` 拒绝（实施只能走「分析 → 审查 → 批准 → startImplementation」，不能通过提交描述直接开工）。
2. **宿主模式**：创建执行/审查会话时都显式传 `sandboxMode: 'read-only'`；实施会话显式传 `workspace-write` 且 cwd 必须是任务 worktree。真实适配器写入 `sandbox/mode` 并核对回读值。
3. **fail closed**：宿主没有可附加 Session 或无法回读 sandbox 模式时 `readOnlyEnforced:false`，服务记录 `needs_attention` 且**不投递任何请求**（分析、审查、实施同样处理）。
4. **动作拒绝**：`assertAction` 在只读尝试上拒绝 `write/edit/commit/merge/create-worktree/...` 等实施类动作（403），不产生宿主副作用；实施尝试（`workspace-write`）允许写。
5. **结果校验**：分析报告若声称 `changedFiles` / `writes:true` / `kind:implementation`，判为 `read-only-violation`，不进入正式报告、不派发审查。
6. **补充通道不扩权**：补充只是文本输入，复用原执行会话与原有 sandbox；不会因补充内容创建实施会话或提升权限。
7. **批准来源**：批准只认宿主记录的用户动作（注入 `userActionResolver`）；提示词、聊天摘要与模型输出不是许可。
8. **提示词**：只说明任务、批准范围与输出格式，不作为权限边界。

## 换会话恢复与通知（票 11）

### 恢复包（`recoveryPackage()` / `GET /api/central-agent/recovery`）

恢复包只从持久任务记录（`state.json`）生成，不读取也不依赖旧会话聊天摘要。返回 `{ recovery }`：

| 字段 | 内容 |
| --- | --- |
| `kind` / `version` / `generatedAt` | `hub-recovery` / `1` / 生成时间 |
| `capabilities` | `{ stop:true, crashReconciliation:false, knowledgeContext:false }`：停止核实已实现；崩溃对账与知识上下文仍未实现，如实标注 |
| `tasks[]` | 活跃任务索引（状态非 `completed`），按 `updatedAt` 倒序，默认最多 50 条。每项：`taskId`、`title`、`status`、`phase`（`clarification`/`analysis`/`review`/`decision`/`approved`/`implementation`/`attention`/`stop`/`unknown`；`question_pending` 归入 `analysis`，`stopping`/`stopped` 归入 `stop`）、`workspacePath`、`planVersion`、`activeApprovalId`、`currentAttempt`（`attemptId`/`kind`/`status`/`sessionId` 绑定）、`worktree`、`stop`（停止状态/代次/栅栏/问题数）、`latestResult`（`reportId`/`summary`/计数/审查结论）、`attentionCode`、`integrity` |
| `pendingDecisions[]` | 待用户决策项：`kind` 为 `clarification` / `acceptance`（若存在方案，`kinds` 同时含 `plan-approval`）/ `question-answer`（含 `questions[]`：问题 ID、文本、选项）/ `implementation-start` / `review-rework` / `needs-attention` / `stop-verification`（`actions:['verify-stop']`）/ `stopped`（`actions:['resume-task']`）/ `stop-failed`（`actions:['retry-stop','resume-task']`）；含 `actions`、`ask`、`askedAt`、`attempt.available` |
| `approvals[]` | 批准引用：`approvalId`、`planVersion`、`workspaces`、`scopeSummary`、`grantedAt`、`grantedBy`、`status`（`active`/`expired`/`missing`） |
| `undeliveredResults[]` | 未交付结果摘要：`reportId`、`summary`（≤280 字）、`findingsCount`/`evidenceCount`、`planVersion`、`reviewVerdict`；不含 findings/evidence 正文 |
| `recentFailures[]` | 最近失败（≤5）：`attemptId`、`attemptKind`、`status`、`code`、`message`（≤240 字）、`at` |
| `recentStops[]` | 最近停止状态：`taskId`、`status`（`stopping`/`stopped`/`stop_failed`/`resumed`）、`stopEpoch`、`fence`、`attemptId`、`issueCount`、`updatedAt`；重启后仍可据此再次核实或恢复 |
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
| `question-missing` | 任务引用的执行会话问题记录缺失 | 不猜测问题内容；待决策项提示记录缺失 |
| `approval-missing` / `approval-plan-version-mismatch` | 生效批准记录缺失 / 版本与当前方案不一致 | 标 `missing` / `expired`，需重新批准 |
| `workspace-missing` | 非澄清任务缺少工作区记录 | 不猜测目标路径 |
| `orphan-notification` / `orphan-approval` / `orphan-report` / `orphan-attempt` / `orphan-review` / `orphan-question` | 记录引用的任务已被删除 | 记录保留并在 `gaps` 列出，不当作可操作任务 |

`state.json` 版本不符时无法加载：恢复路由返回 500 `store/bad-version`，不返回空恢复包。

### 通知规则

- **关键事件才生成通知记录**：`type` 为 `decision`（需要用户决策：`clarification-required`、`review-blocked`、`question-asked`）、`failure`（执行/实施准入/补充投递失败，`kind`=错误码，如 `execution-not-completed`、`worktree-create-failed`、`followup-delivery-failed`）、`delivery`（`report-recorded`、`review-passed`、`result-accepted`）、`stop`（停止结果：`kind` 为 `stopped` / `stop_failed`，`stopping` 不产生通知；停止后迟到到达的失败事实不发通知）。
- **普通进度只落记录**：`dispatching`、`analysis_running`、`question_pending`（提问本身产生 `decision` 通知，但普通回合不产生）、`review_pending/review_running`、`implementing` 不产生通知，也不唤醒中枢。
- **去重键** `taskId:type`：同一任务同一事件类型在合并窗口（默认 **15 分钟**，`notificationMergeWindowMs` 可配置）内合并为一条，计数累加并保留最新 `kind`/`detail`/`lastAt`；超出窗口新建记录。重复/高频事件不会逐条唤醒中枢模型。
- 通知持久化在 `state.notifications`，重启后仍可 `listNotifications()` / `GET /notifications` 读取（默认 `pending`）。

### 恢复后继续操作

- 恢复包只给 `taskId` 作为续作入口：补充澄清信息（带 `taskId` 重新 `submit`）、补充要求/回答问题（`addFollowup`）、批准方案、开始实施、验收、查询都作用于**原任务**。
- 分析 → 审查 → 实施尝试全部挂在原任务的 `attemptIds` 上；`startImplementation` 的 `handoff.from.attemptId` 仍是原分析尝试，**不产生影子任务**。
- 待回答的执行会话问题带 `questionId`；换会话后用 `addFollowup({ kind:'answer', questionId, content })` 回复原尝试绑定会话。`recovery.test.mjs` 验证问题记录、决策通知与恢复后回答。
- 停止中的任务用 `verifyStop(taskId)` 继续核实；已停止/无法停止的任务用 `resumeTask(taskId)` 显式解除栅栏（不推进 `stopEpoch`、不改批准与证据），再用任务查询/后续派发接口继续。`stop.test.mjs` 验证重启后再次核实与恢复。

## 如何测试

```powershell
cd plugins/central-agent
node --test "tests/*.test.mjs"
```

- 只依赖 Node 内置测试运行器（在 Node v24.22.1 上通过），无任何第三方依赖，无需 `pnpm install`。
- 测试使用临时目录与 fake 网关/Host/git/用户动作来源，不接触真实 profile、会话存储或工作区之外的数据。
- `worktree.test.mjs` 在**临时 git 仓库**上验证真实 `git worktree add` / 复用 / 脏文件识别；环境没有 git 时该文件整体 skip。**不会操作本仓库或其他真实 worktree。**
- 覆盖接缝：`CentralAgentService`（提交/补充/回报/审查/验收/批准/进入实施/停止/核实/恢复/恢复包/通知）、批准校验纯函数、HTTP 路由映射、`HostSessionGateway` 端口映射（含取消/状态/队列移除/后台与子会话核查）、真实 git worktree 端口、插件包形态。
- `recovery.test.mjs` 覆盖票 11：恢复包内容与字段、重启后恢复、缺口/孤儿记录与存储版本显式报错、通知分级（含提问与补充投递失败）与窗口去重、恢复后续作（批准/开始实施/澄清补充/补充要求/回答问题）与原尝试绑定、恢复/通知路由、旧 `state.json` 兼容。
- `stop.test.mjs` / `stop-host-gateway.test.mjs` / `stop-routes.test.mjs` 覆盖票 13：停止先持久推进代次与栅栏（在取消端口回调里核对落盘顺序）、三种结果、`accepted` 不等于已停止、再次核实、`stop_failed` 重试、残留输入移除/superseded、后台任务与子会话处置、迟到报告只进历史、不自动回滚的影响报告、单任务隔离、显式恢复与重启后恢复、真实 Host 网关端口映射与停止路由。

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
| 目标/归属歧义先提问、不派发 | `clarification_required`（多候选工作区 / 任务工作区不匹配） | `submit.test.mjs`、`query-routes.test.mjs` |
| 只读意图显式（sandbox 模式）、实现层拒绝实施类动作 | `sandboxMode:'read-only'`、`readOnlyEnforced` 校验、`assertAction`、报告违例检测 | `submit.test.mjs`、`analysis-review.test.mjs` |
| 结果附证据引用，独立审查记录 passed/blocked | `reports.evidence` + 独立 `review` 会话 | `analysis-review.test.mjs` |
| 非 Git 可分析；任务状态可查询 | `workspace.isGit=false`；`getTask/listTasks` + 路由 | `submit.test.mjs`、`query-routes.test.mjs` |
| 普通执行日志不进入中枢 | 只存摘要/证据；转录标记不落盘、不回传 | `analysis-review.test.mjs` |

## 明确未实现 / 降级

- **客户端面板与批准 UI**：无对话主区、侧栏、证据抽屉、批准按钮；批准/开始实施/补充/恢复只有服务函数与 HTTP 路由。路由层没有鉴权与 Origin 校验（由宿主连接层负责）。
- **通知投递与确认**：只生成持久化通知记录并支持读取，**未实现投递状态流转（ack）、按通知唤醒宿主模型或面板角标**。待处理通知会一直保留；后续票需要定义“已投递/已确认”并清理，避免把记录当已通知。
- **停止（13）已实现，但有明确降级**：
  - 取消是**尽力**语义：宿主 `cancel` 只保证取消已请求；没有后续宿主状态证据时任务停在 `stopping`，需要 `verifyStop` 反复核实，不会自动宣称已停止。
  - 宿主未挂载 `jobs` / `subagents` 服务时后台操作不可核查，停止保持 `stopping`（`background-unverifiable`），需用户再次核实或显式恢复/放弃。
  - 停止确认后恢复只解除栅栏，**不复活已终止的执行尝试**（任务进入 `needs_attention`）；同一任务重新派发属后续票据。
  - 停止不核查执行会话内部的文件改动与外部副作用（票 18），只报告中枢已有事实，`effects.externalEffects.unverified=true`。
  - 后台任务/子会话的处置依赖宿主 `ctx.jobs.kill` / `ctx.subagents.interrupt` 的可用性与权限，失败项如实进 `verification.issues`，不宣称已停止。
- **崩溃对账与副作用核查（18）**：未实现；恢复包只给记录视图，不判定 in-flight 尝试存活、不核查提交/合并等副作用，`capabilities.crashReconciliation=false`。旧尝试迟到结果处理仍依赖既有 `requestId`/`running` 校验与历史表。
- **恢复包上限**：任务 50 条、通知 20 条、失败 5 条为 v0.1 默认；任务/通知省略数量在 `summary.omittedTaskCount` / `summary.omittedNotifications` 报告，最近失败只保留最近 5 条。
- **真实用户动作注册表**：`userActionResolver` 端口已定义并 fail closed，但**真实 DSH 侧尚未接入**。未注入时批准一律 403；接入后应把宿主记录的按钮/菜单动作 ID 绑定到 `{ taskId, kind: 'plan-approval' }`。
- **实施会话后续闭环**：实施尝试的回合结束事实目前不会被处理（`onSessionTurnEnd` 对 `implementation` 返回 `ignored`）；独立审查返工属票 14，验收/集成属票 15。
- **清理（16）、投递崩溃恢复（17）、跨工作区（19/20）**：均未实现。worktree 失败后的 git 残留需要票 18 的核查与人工决定；本实现只保证不写假状态。
- **补充的跨尝试恢复**：不实现「消息已入队但未消费时崩溃」的恢复（票 17）。当前进程重启后，`saved`/`failed` 消息可用同一 `messageId` 重试投递；已 `admitted` 但宿主实际未消费的消息不会自动重投，也不会被标成已处理。
- **排队补充与回合结束的竞态**：若补充已 `admitted`、但执行会话在分析报告回合结束前没有消费它，尝试仍会完成（补充保持 `admitted`/`seen`，可查但不推进）。按顺序消费与跨回合保证属票 17 的投递恢复范围。
- **`processed` 证据来源**：要求执行会话输出 `followup-ack`；真实模型是否稳定遵守该提示词未在运行环境验证。没有回执时消息停在 `seen`，不会显示为已处理。
- **一轮自动返工**：属票 14；独立审查阻断目前只进入 `needs_attention`/`review_rework` 待决策项，不自动返工。
- **真实 DSH 运行态验收**：未安装、未跑真实模型、未验证真实 `session/event`、真实只读/workspace-write 沙箱与 Windows 权限；票 01 的缺口仍在。`cwd` 指向 worktree 不等于宿主强制授权根。
- **浏览器普通 fetch 路由**：只实现注入的 `connection.fetch` 形态；webServer exact 路由未接。
- **单文件存储**：未做迁移框架、并发多进程写入、审计导出；追加表对旧 state.json 向后兼容（`STORE_VERSION` 未变），`history` 最多保留 500 条（超出丢最旧）。
- **工作区仓库根校验**：进入实施要求已批准工作区就是 Git 仓库根；仓库子目录暂不支持（避免 worktree 覆盖批准范围外文件）。
- **授权来源（验收）**：`accept` 的 `by` 由调用方传入，不代表宿主真实用户事件鉴权；契约 §3「批准只来自宿主记录的用户动作」在批准端口层已 fail closed，但验收动作尚未接入真实用户事件。

## 与执行契约的差异 / 待裁决

1. **消息消费证据**：契约 §4 的 `saved → admitted → seen → processed` 在补充通道落地（`admitted` 来自宿主接纳、`seen` 来自 `user/message` 事件、`processed` 来自执行会话回执）。票 09 的旧出站消息仍只有 `accepted`；对执行/审查请求本身的消费证据仍属票 17。
2. **`processed` 的定义**：本实现把「执行会话显式回执 messageId」当作业务处理证据，而不是「回合结束/会话空闲」。这需要执行提示词契约配合；若用户/契约要求以任务产物变化为证据，需要另行定义。
3. **多回合执行尝试**：票 09 假设一次尝试一个回合结束即分析完成；补充通道在「回执回合/提问回合」不结束尝试，允许后续回合继续。宿主的 turn 语义若与此不同，需要真实运行态核对。
4. **审查验证命令**：契约 §8 允许审查运行已批准验证；本实现只依赖只读 sandbox 模式，没有受限命令执行通道，因此不声称「审查可运行获准验证」。
5. **证据可定位性**：本实现校验路径形状（相对路径、行号），是否真实存在由审查会话核对；未做 Host 侧文件存在性校验（避免越过只读边界）。
6. **状态命名**：契约 §2 使用 `planning/approved/implementing`；本实现分析切片自带 `analysis_running/question_pending/review_pending/...`，实施准入从 `reviewed` 分叉出 `approved/implementing`。两套命名需在后续票统一，当前映射见上文状态图。
7. **批准来源接入**：契约 §3 要求「批准只来自宿主记录的用户动作」。本实现在端口层 fail closed，但宿主真实动作注册表与 HTTP 层鉴权未接；这是**进入可用前必须解决**的接入项。
8. **`readOnlyEnforced` 字段复用**：实施会话用同一网关返回字段确认 sandbox 模式生效（值为「请求模式是否已确认」），字段名沿用 `readOnlyEnforced`，语义已超出「只读」。后续可重命名为 `sandboxEnforced`。
9. **worktree 生命周期**：只做创建/复用与记录，不含清理（票 16）、基线产物保留、失败残留核查（票 18）。`worktreeRoot` 默认落在中枢数据目录，不写被分析仓库。
10. **实施会话 prompt**：只传递任务描述、批准范围、计划版本与证据引用，不含分析完整转录；执行提示词格式仍可能随客户端/审查票调整。
11. **报告格式**：当前 JSON 契约（含 `followup-ack` / `question`）由本实现定义，客户端适配未做，可能随 UI 票调整。
12. **事件关联**：`turn/end` 依赖 `user/message.source.rpcId` + turn 号关联；真实宿主的 `rpcId`/turn 语义与本适配器假设一致与否未在运行环境验证。
13. **存储版本**：`state.json` 顶层版本保持 1，通过追加表与记录级 `version` 兼容旧数据；正式的 schema 迁移策略仍未定（票 11 恢复需要载入这些事实）。
14. **通知合并窗口**：契约 §9 只要求“窗口内合并”，未给具体时长。本实现默认 **15 分钟**（`notificationMergeWindowMs` 可配置）作为 v0.1 工程选择，需要产品确认或后续票统一。
15. **通知投递状态**：契约 §10 的 `notifications` 含“已投递状态”；本实现只记录 `pending`，没有 ack/投递状态流转与唤醒机制。属后续票（与票 17 的消息消费证据相邻）。
16. **恢复包范围与上限**：契约只列恢复内容，未规定条数/排序。本实现按 `updatedAt` 倒序、任务 50 / 通知 20 / 最近失败 5，省略数量在 `summary` 报告；已完成任务不进入活跃索引，用查询接口读取详情。
17. **恢复包不等价于对账**：契约 §6 的恢复顺序包含 in-flight 核查与副作用核查；本票只做“记录视图 + 缺口报告”，票 18 才做对账。`capabilities` 明确标注，避免把“能恢复任务索引”当成“已确认执行结果”。
18. **停止状态命名**：契约 §5 规定结果状态为 `stopped`/`stopping`/`stop_failed`，未规定任务状态机字段。本实现把三者直接用作任务状态（停止栅栏即状态集合），`resumeTask` 后回到停止前状态或 `needs_attention`；若后续客户端需要独立 `status` 与 `stop.status` 两套命名，需要一次统一。
19. **停止核实证据粒度**：契约要求核查“待处理队列、活动回合、后台操作、文件产物”。本实现用 `sessionController.cancel/state/updateQueue` + `ctx.jobs` + `ctx.subagents` 覆盖前三项；**文件产物只报告中枢已有记录，不做执行会话内文件核查**（属票 18）。
20. **停止后恢复不复活尝试**：契约 §6 只规定恢复顺序与“先核查再派发”。本实现对已确认 `stopped`/`stop_failed` 的恢复选择解除栅栏 + 进入 `needs_attention`，不自动重派发、不重建会话；同任务重新派发需要后续票定义入口。
21. **消息状态机新增停止边**：契约 §4 的 `saved` 只列 `admitted`/`failed`；停止语义需要把未投递/未处理消息一次标为 `superseded`，因此扩展了 `saved → superseded`（`admitted`/`seen`/`failed → superseded` 原本已允许）。
22. **停止通知去重**：同一停止代次只发一条结果通知；重复请求停止会推进代次并允许再通知（仍受 15 分钟合并窗口约束）。契约 §9 未规定停止通知的去重键。
23. **`verifyStop` 允许 `stop_failed` 重试**：契约 §5.6 只要求“重试停止或放弃”；本实现允许直接在 `stop_failed` 上重试核实（复用同一 `stopEpoch`），也允许重新 `stopTask`（推进代次），两种都不解除派发栅栏。
