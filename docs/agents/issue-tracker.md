# Local Task Tracking

学习课堂「从目标排课到连续学习」见[本地入口](../../.scratch/learning-journey/spec.md)、[唯一规格正文](../../plugins/learning-classroom/docs/learning-journey-spec.md)与[交互样例](../../plugins/learning-classroom/docs/learning-journey.html)。状态 open，标签 ready-for-agent，实施与真实宿主验收待开展。

[14 张连续学习工单](../../.scratch/learning-journey/issues/README.md)已按依赖发布。01 可立即开始，14 汇总真实安装与完整学习体验验收。

## Configuration（setup-matt-pocock-skills · 2026-11-07）

- **Tracker**: local markdown. No remote issue IDs; no `gh` / `glab` dependency.
- **Layout**: spec at `.scratch/<feature-slug>/spec.md`; tickets at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order, one ticket per file, never a combined tickets file.
- **Ticket fields**: `**Blocked by:**` names the upstream tickets; `**Status:**` records the triage role; comments append under `## Comments`.
- **Triage vocabulary**: `ready-for-agent` only. The `triage` skill is not installed in this profile, so the other four canonical roles (`needs-triage`, `needs-info`, `ready-for-human`, `wontfix`) are not defined here.
- **Caveat**: `.scratch/` is in `.gitignore`, so new tickets are local-only. Use `git add -f` for a ticket that must travel with the repo, or place durable specs under `docs/` as earlier efforts did.
- **Authoritative index**: everything below this section is the running project index. It is not template boilerplate — read it, do not overwrite it.

The user chose local numbered tasks for this project, not remote issue IDs. Review a ticket against [the shared spec](../personal-workbench-spec.md) and its evidence below; do not infer completion from a commit or draft PR.

| Local task | Scope | Evidence |
| --- | --- | --- |
| 01-05 | Reusable Kaogong view, native classroom proof, application workspace, integration, optional sidebar | [API](../workbench-api.md), [Kaogong](../ticket04-kaogong-evidence.md) |
| 06-07 | Native classrooms and per-key role ownership | [06](../ticket06-classroom-evidence.md), [07](../ticket07-roles-evidence.md) |
| 08 | Durable scored practice and counselor handoff | [08](../ticket08-practice-evidence.md) |
| 09 | Agent/Skill catalog and native assignments | [09](../ticket09-management-evidence.md) |
| 10 | Durable lessons, tasks and continuation | [10](../ticket10-homework-evidence.md) |
| 11 | Release packaging, public types, preservation and final gates | [11](../ticket11-release-evidence.md) |

Task11 acceptance requires both installed sidebar modes, desktop/narrow visual checks and actual native interaction gates. Its current status is partial draft. The working task checklist lives in the user's local harness workspace under `.scratch/personal-workbench/issues/11-release-verification.md`; its absence in another checkout is not a remote tracking reference.

## Application platform specification

Local task identity: `12-application-platform`. Title: 工作台应用平台：应用配方、模块联动与角色会话.

- Canonical implementation issue and full specification: [工作台应用平台规格](../wayfinder/application-platform/platform-spec.md).
- Triage label: `ready-for-agent`; status: open; unassigned. Ready means planning and testing boundaries are confirmed, not that implementation is complete.
- Decision provenance: [应用组合与角色绑定：原型先行的决策地图](../wayfinder/application-platform/issues/map.md).
- Prototype source: `codex/prototype-application-platform` branch, isolated from production implementation.

The implementation issue uses Markdown frontmatter as the local tracker metadata. Its body follows the to-spec template and is the sole source of the specification; do not copy it into another task file. Existing tasks 01–11 retain their own scope and acceptance status.
## Application platform implementation graph

The approved seven vertical slices are tracked locally at `.scratch/application-platform/issues/README.md` (one file per ticket, blockers listed by title). The implementation branch is `codex/application-platform`. Work only on the frontier, preserve each task's acceptance evidence, and do not infer completion from a commit. The user supplied origin https://github.com/lvyangyan12q/my-dsh-plugins. The single implementation PR is https://github.com/lvyangyan12q/my-dsh-plugins/pull/2; local tickets remain the task source. The user confirmed c44d9af as the final review baseline.

## Worktable canvas implementation graph

The eight approved follow-up slices are tracked at [.scratch/worktable-canvas/issues/README.md](../../.scratch/worktable-canvas/issues/README.md), one Markdown file per ticket. They replace the concentrated creation form with layout-first module configuration while retaining DSH native menus, the independent upstream Worktable, existing app-private capabilities and the user's Agent management edits.

Dependencies: 01 → 02 → 03; 03 → 04 and 06; 02 → 05; 04/05/06 → 07; 02–07 → 08. The four packaged workbench Skills are module generation, page adjustment, data display and application building. Final acceptance includes real native conversation/trajectory interactions, 3080 plugin provenance and preservation checks, and remote delivery to the existing repository and PR.

As of 2026-10-09, layout/module generation, persistent annotation, native session views and shared composer ownership have implementation and individual acceptance evidence in docs/worktable-canvas-evidence.md. Installed standalone Kaogong browser practice/recovery also passed. Full completion remains unproven: real native questions/approvals/Stop, the complete three sidebar-environment teaching matrix, broader visual/focus gates require their own evidence. Current legacy archive upgrade, cold restart and uninstall/reinstall preservation passed separately; see docs/evidence/2026-10-09/legacy-upgrade-release.json. Ticket status and unchecked acceptance criteria are authoritative. The isolated 3086 prototype is not the deployable plugin. Do not infer completion from prototype behavior, build success or a commit.


## Current original-scope audit

See [full-scope audit](../full-scope-audit.md) and its 123-entry canonical requirement inventory. Exact remote implementation b7ba8f7 passes three clean builds, 293 tests and exact installed-archive checks independently of four retained user management modifications. The old-to-current data upgrade proof remains separately scoped to b42d3f7. Clean-source counts exclude the four retained local user management modifications. The fixed-true dependency defect is repaired; actual isolated installed-browser managed Agent/Skill dependency recovery now passes at its catalog/view scope; native model/Session recovery remains separate; the additive public sidebar.sections seam and real short viewport menu preservation now pass (see the latest scoped receipts). Latest clean source and same-capability browser acceptance are recorded in live-capability-browser-recovery.json. Native question rechecks still fail with upstream payment authorization. No original task is closed by this index.

## Current delivery boundary (2026-10-10)

[PR2](https://github.com/lvyangyan12q/my-dsh-plugins/pull/2) now states the current implementation and evidence boundaries, verified by API readback. Local platform07 is in-progress: early completed platform milestones remain historical, while current native model/permission/Stop, full teaching environments, physical IME, screenshot upload and remaining visual gates remain open. Canvas08 marks only actual submission/push/PR recording as delivered; other unchecked acceptance items remain. Evidence: [PR reconciliation](../evidence/2026-10-10/pr-delivery-reconciliation.json). The canonical123 requirements are unchanged; neither a pushed commit nor PR metadata constitutes full acceptance.

## Workbench completion planning (2026-10-10)

The user confirmed the full destination and installed-DSH user-flow testing seams. [工作台完整闭环与交付规格](../wayfinder/workbench-completion/spec.md) is a supplemental ready-for-agent implementation spec; it preserves the original 123 requirements. [工作台完整闭环与交付决策地图](../wayfinder/workbench-completion/map.md) tracks unresolved route decisions separately. Its child frontmatter uses parent, labels, status, assignee and blocked_by; query open unclaimed children whose blockers are closed. Local tracked docs are used as in the earlier application-platform effort, avoiding an ignored-only planning artifact. Wayfinder tickets carry only wayfinder labels, never ready-for-agent. Map completion is planning completion, not implementation acceptance. Historical maps and user edits remain intact.

## Worktable 基线定位与实现路径

用户确认以 Worktable 为代码基线后，新的[基于 Worktable 的 AI 应用工作台定位与实现路径](../wayfinder/worktable-platform/map.md)采用同一本地 frontmatter 跟踪约定。仅已确认的基线决策关闭；产品定位仍待讨论，后续工单通过 blocked_by 排列。旧规格、123项要求及历史验收保持，不据此宣布实施完成。

## Worktable AI 框架规格

本地规格身份为worktable-ai-framework-spec，标题为[基于 Worktable 的 AI 工作台框架与应用接入规格](../wayfinder/worktable-platform/framework-spec.md)。遵循现有frontmatter跟踪；用户已确认真实安装用户流程为主验收入口；当前status=open、唯一triage标签ready-for-agent。规格已发布到本地跟踪器，不把规划资产或提交记录当实施完成。

Worktable框架规格已按grill-with-docs首轮确认区分首阶段与后续阶段。原14张实施工单仅为未批准草案，须据新边界重排后再发布；本轮只记录决策与ADR，不发布实施工单。

## Worktable首阶段实施图

用户在implement-spec轮明确确认按[首阶段11张实施工单](../wayfinder/worktable-platform/implementation/README.md)发布。集成分支codex/worktable-framework；保留原型评审门槛及真实安装验收，完整搭建器、高级网页桥接和自动追改保留后续。原14张草案未作为实施工单发布；旧规格与旧工单不关闭。

## Wayfinding operations：Harness 升级与考公接入

新的本地地图是[工作台与考公面向新 Harness 的兼容及迁移路线](../wayfinder/harness-upgrade/map.md)，不替代旧 framework spec 或历史验收。子票存放在同目录 issues/，以 frontmatter 的 id 为身份，parent 指向 harness-upgrade-map；只能使用 wayfinder 标签。各票 blocked_by 引用实际子票 ID，本地跟踪器无独立依赖 API，因此以该字段表达阻塞。

查询运行 `docs/wayfinder/harness-upgrade/frontier.ps1`；加 `-All` 同时显示认领和阻塞。前沿为 open、assignee 为空且所有 blockers 均 closed 的子票。先设置 assignee 再工作；研究可并行，其他类型每轮最多解决一个。结论写票内 Resolution（本地的 resolution comment），随后设 closed、清除 assignee，再给地图追加标题链接与摘要。研究报告留在票内 context_branch 指定的独立 research 分支，推送但不合并或建 PR，Resolution 链接精确提交。

## 旧规格与工单的 rc.3 增量记录

[框架规格 HU01—HU08](../wayfinder/worktable-platform/framework-spec.md#host-upgrade-requirements)持有升级详细要求；[实施索引](../wayfinder/worktable-platform/implementation/README.md#host-upgrade-followups)映射原票。旧票的 status、blocked_by 与历史勾选继续表示原阶段，新增 followup_target/status/blocked_by 仅记录升级待办；pending-decisions 不属于可直接领取的实施前沿。当前需先解决 harness-upgrade 地图中的开放决策，随后另行发布可执行升级子票，不把闭合历史票当作新宿主已完成。


## rc.3 独立适配实施（2026-10-24）

用户已调用 implement-spec 继续实现。[本轮实施图](../wayfinder/harness-upgrade/implementation/README.md)先启动不依赖数据归属决定的原生会话、混合输入及路由生命周期切片；完整升级策略、考公历史接管与课堂合同仍按开放决策票推进。新票区分 implementation_status 与 acceptance_status，只有真实安装验收后才关闭；不改旧票的历史状态。


## rc.3 已确认后续图（2026-10-24）

用户已明确确认正式版本等待验收、未知版本仅独立显式试用；历史学习私有实例与原始资料库显式只读共享方案；最终审查基线a81ac77。决策03/04关闭，课堂原型和具体切换门槛保留。现按[rc.3执行图](../wayfinder/harness-upgrade/implementation/README.md)推进05—11，05/06与原型并行。原阶段pending-decisions记录为历史上下文，不能覆盖本轮已明确决定；具体正式迁移仍按影响预览确认。

## 个人学习课堂全新重建（2026-11-08）

用户明确放弃旧个人学习插件作为基线，允许删除，不要求兼容、迁移或运行回退。新版规划以[基于本地知识文件的 DSH 学习课堂重建路线](../wayfinder/personal-learning-rebuild/map.md)为准；旧个人学习实现、专属规格与实验台工单已按授权删除，不再作为新版任务来源。

本地地图及子票沿用 parent、labels、status、assignee、blocked_by 的 frontmatter 约定，仅使用 wayfinder 标签；结论写各票 Resolution，地图只作索引。首版方向为 DSH 四区课堂、Obsidian 兼容本地知识文件和真实内嵌会话。本轮规格入口为[学习课堂：B 阅读优先](../wayfinder/personal-learning-rebuild/spec.md)，身份 `learning-classroom-spec`，唯一 triage 标签 `ready-for-agent`。2026-11-10 用户选定 B 原型；第二版记录文件、会话与上下文边界及 G01—G14 交付验收。集成分支已有部分实现但未完成真实验收；本轮只修订文档，不继续开发或安装。现有实施图须对照新版补覆盖，不能以旧工单勾选宣称新版完成。



2026-11-09 规格已发布：[学习课堂](../wayfinder/personal-learning-rebuild/spec.md)，身份 `learning-classroom-spec`，status=open，唯一 triage 标签 ready-for-agent。地图四个决策票全部关闭；测试 seam 为「真实宿主 HTTP 集成 + jsdom 客户端渲染」，待用户确认后实施。实现工作由该规格派生，规划地图不再展开新票。
[学习课堂实施图](../wayfinder/personal-learning-rebuild/implementation/README.md)已按 `to-tickets` 发布 9 个垂直切片，一票一文件，`Blocked by` 表达阻塞：01 骨架与知识库 →（02 目录讲义、03 笔记、05 内嵌会话）→ 04 双链批注、06 生成、07 脉络、08 布局 → 09 冷启动与真实验收。实施前先读规格与各票验收项；完成以票内条件与真实证据为准，不以提交或构建成功代替。
2026-11-10 用户已批准[第二版十张增量工单](../../.scratch/learning-classroom-b-v2/issues/README.md)，按本地一票一文件及 Blocked by 表达依赖；当前执行前沿为「真实宿主最小课堂」。最终验收覆盖 G01—G14，包含双链批注，不包含 AI 自动生成 Canvas。用户指定 OpenCode Go DeepSeek Flash 子代理开发、6.1sol 监工审查，并用 DevTools 确认页面；模型路由须获本 Session 授权，不使用未批准替代。

旧包已从当前 web profile 卸载；旧源码、构建产物、发行包及专属规划目录已在正确工作目录内删除，原先的删除保护阻碍已解除。未清除 DSH Session 或共享存储。实际范围与验证见已关闭的[旧个人学习插件安全退场](../wayfinder/personal-learning-rebuild/issues/05-legacy-retirement.md)。

## 考公任务驱动课堂（2026-11-08）

本地规格身份 `kaogong-task-centered-learning`，入口为[本地规格](../../.scratch/kaogong-task-centered-learning/spec.md)，唯一正文为[考公任务驱动课堂规格](../../plugins/kaogong/docs/task-centered-learning-spec.md)，配套[PR 正文草稿](../../plugins/kaogong/docs/task-centered-learning-pr-draft.md)。status=open，唯一 triage 标签 ready-for-agent；尚未实施或发布实施子票。

用户已确认今日任务直接进入课堂、固定班主任/老师职责、资料库与自由练习同层展示、在插件内学习与答疑。准确安装包在现有 3080 的完整用户流程为拟定最高测试 seam，待用户核对；公开原生会话内嵌和任务级会话隔离须先验证。此增量替代旧课堂的强制原生页导航和手动角色配置交互，不关闭旧票、不影响个人学习插件重建范围。

八张实施票在[任务驱动课堂实施图](../../.scratch/kaogong-task-centered-learning/issues/)，一票一文件，集成分支 `feat/kaogong-task-classroom`。依赖：01 与 02 与 07 无阻塞（前沿）；03 依赖 01/02；04 与 05 依赖 02/03；06 依赖 02；08 依赖 01–07。01 若判定公开接口不足，以「能力缺口报告 + 公开接口变更申请」收尾，不以模拟聊天或强制跳转代替；03 之后的答疑切片因此顺延。票号顺序即依赖顺序，不代表实施完成。

## 中枢（central-agent）规格与票据（2026-11-17）

- **规格、票 09–26 与 contracts 位于外部工作区** `F:\dsh-space\.scratch\central-agent-v01`：包含 `spec.md`、`issues/09-…` 到 `26-…` 的逐票文件与 `contracts/`。该目录是规划工作区，不在本仓库内。
- **对话优先调整（票 27，进行中、未验收）**：[调整方案](<F:/dsh-space/.scratch/central-agent-v01/conversation-first-adjustment.md>) 与 [27-conversation-first-host-contract.md](<F:/dsh-space/.scratch/central-agent-v01/issues/27-conversation-first-host-contract.md>)。修复真实宿主注册契约，补专用中枢对话操作与可信用户确认；不以旧单测或面板可见替代真实闭环证据。
- **真实对话验收（待执行）**：[入口证据与最小验收清单](<F:/dsh-space/.scratch/central-agent-v01/real-conversation-verification.md>)；现有浏览器连接超时，通用 headless 会话和带桩测试不替代真实中枢 preset 验收。
- **开始实施的对话授权设计（未实施）**：[独立开始确认与原子重验](<F:/dsh-space/.scratch/central-agent-v01/start-implementation-confirmation.md>)；批准仅登记，单工作区 clean 基线为首期范围，接纳后失败必须如实保留副作用，不把方案稿当成可用功能。
- **本仓库只保留实现与验收报告**：`plugins/central-agent/` 是实现；`plugins/central-agent/docs/acceptance-v0.1.md` 是 v0.1 隔离项目整体验收报告（逐条对照票 25 验收条件与 spec T01–T29）。
- **为什么放在仓库外**：`.scratch/` 是本地忽略目录（见仓库 `.gitignore`），规划与实现分离，避免把工单、决策记录随插件仓库分发；同时规划工作区与用户的 Obsidian 知识库分离，不把知识库内容混入票据/实现仓库。票据位置**不是**“不存在”或“已完成”的证据：实现状态以仓库代码与验收报告为准，票据完成需逐条对照其验收证据，不能从提交或票据文件存在推断完成。
- **变更流程**：实现与修复在本仓库分支上进行并跑 `node --test`；票据状态、决策与 Resolution 仍写外部工作区，不把 `.scratch` 内容复制进仓库。README 顶部与 `plugins/central-agent/README.md` 均注明该索引位置。
