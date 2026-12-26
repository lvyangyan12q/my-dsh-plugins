---
name: speckit-specify
description: Establish the goal, business path, initial impact and open decisions, then create or update a source-backed feature specification.
handoffs:
  - label: Build Technical Plan
    agent: speckit-plan
    prompt: Design the confirmed goal and business path; verify the initial impact against current sources.
    send: false
  - label: Resolve Open Decisions
    agent: speckit-clarify
    prompt: Resolve only the open business decisions recorded in this spec, preserving confirmed decisions.
    send: false
scripts:
  sh: {{SPECKIT_ROOT}}/scripts/bash/create-new-feature.sh --json "{ARGS}"
  ps: {{SPECKIT_ROOT}}/scripts/powershell/create-new-feature.ps1 -Json -FeatureDescription "{ARGS}"
---

生成或修改面向人的文档、报告时，必须读取并应用 [output-design](../output-design/SKILL.md)；同次已读则复用。保留当前内容与结构要求，原始日志、机器字段和独立审查原结果不改写。

参数来自本次调用；若宿主未展开 `$ARGUMENTS`，使用用户实际提供的参数，不把占位符当作输入。

# 明确目标、路径和影响范围

用户输入：`$ARGUMENTS`。复用本次对话、明确的Feature路径和已确认决定，不要求用户重复已有描述。目标是让用户看清准备做什么、沿哪条业务路径完成、影响谁、还有什么没弄清楚。保留当前需求语义与稳定ID，按精简模板组织。

## 1. 定位工作，先判断是否需要新Spec

- 用户指定的Feature/Spec优先，再核对当前交接、已有目录和分支。已有同一需求就更新原Spec，不另建分支、目录或一套故事；多个候选无法区分时只确认真实归属，继续独立查证。
- 已明确的小缺陷或单项实施可直接implement；已有Spec和批准仍适用，不为了经过本命令补齐整套阶段。
- 新需求目标本身尚不清楚时，先用一两句复述理解并询问必要的目标问题，已明确部分继续查证和拟稿。具体业务取舍在草稿中记录，交clarify解决，不在此再执行一套访谈协议。

## 2. 找到目标与业务路径

先形成下面五项简明理解，再放入现有`spec.md`，不另写地图或理解报告：

| 要弄清什么 | 写在哪里、写到什么程度 |
|---|---|
| 现状、问题、目标 | Summary：谁遇到什么问题，做完后有什么可观察的变化；现状引用来源，目标引用用户要求或确认 |
| 业务路径 | User Scenarios：操作者和输入 → 主要判断 → 业务处理或交互 → 成功结果；失败后状态与恢复、旧数据场景就近说明 |
| 初步影响范围 | Scope & Boundaries：受影响用户、功能、仓库、已有入口、上下游与数据；说明本次变化或保持不变，标注已核实、候选或待核实 |
| 本次边界 | In Scope/Out of Scope：交付什么、明确不做什么、哪些已有行为必须保持；未知的范围内工作不等于范围外 |
| 路线上的未知 | Assumptions：分开记录已确认决定、现状事实、可逆低影响假设、待决策与待核事实；给来源及下一步 |

先广度核对主要路径及影响，再深入会改变范围/验收的疑点。普通需求在当前会话完成；复杂且确需跨会话的问题复用对应Feature的issues/work-items，只拆现在能准确提出的问题。尚不能展开的事项留在Spec的待核实内容，不预先编造实施票。

## 3. 查事实，保留用户决定

- 遵守AGENTS.md/CLAUDE.md的来源顺序。先读相关当前定义、代码/契约、项目`docs/domain/README.md`及必要条目；领域方法用项目speckit-domain-modeling。外部知识已配置时先读`wiki/_master-index.md`，再按需读取；没有必要外部证据不要求配置知识库。
- 查真实入口及必要调用方，识别可能涉及的仓库/模块、共享接口、已有数据和外部消费者。初步范围不是最终Files清单，更不是逐次编辑白名单；Plan继续核实技术影响，Tasks列完整已知文件。
- 能由仓库回答的事实由AI调查，不能让用户猜调用方、表结构或当前行为。不可取得的事实写缺什么、影响哪项行为、怎样补证；仅暂停依赖它的结论，独立路径继续。
- 用户决定未来行为；现有代码不替用户决定目标。权限、默认值、新校验、数据保留、容量或性能目标没有批准依据时保持待定，不从“合理默认”升级成要求。只可明确记录有依据、可逆的低影响呈现假设。
- 支持性的调查按具体事实缺口选一个只读角色，主会话始终是Spec唯一写入者。普通需求不固定派context/source/doubt/artifact-review团队，也不新增审批链；具体高风险设计留给Plan按风险核查。

## 4. 保存或更新原Spec

仅当真正新Feature、目标及归属已明确且用户没有要求保留当前分支时，从仓库根调用创建脚本一次。使用脚本已有编号规则，读取实际JSON中的`BRANCH_NAME`、`SPEC_FILE`，Feature目录取`SPEC_FILE`的父目录；不维护另一套编号算法，不为填文档反复建分支。示例：

```powershell
pwsh -NoProfile -File {{SPECKIT_ROOT}}/scripts/powershell/create-new-feature.ps1 -Json -ShortName "recipient-tree" -FeatureDescription "需求摘要"
```

Bash使用`{{SPECKIT_ROOT}}/scripts/bash/create-new-feature.sh --json --short-name <name> <description>`。远端查询仅在确有命名冲突疑点时进行；不默认fetch所有远端或prune。用户明确不切分支时，在其指定目录保存Spec并记录实际分支，不假称脚本已运行。已有Feature不调用创建脚本。

读取`{{SPECKIT_ROOT}}/templates/spec-template.md`，保留已有手写内容、确认记录和US/FR/SC ID；无关类别不另起章节，不留下示例占位。Story数量按实际业务目标，不为模板示例凑三条；按可验证的业务目标拆分，失败、安全、兼容通常属于该Story验收，不机械拆成独立Story。

- 按 `{{SPECKIT_ROOT}}/skills/speckit-code-review/references/acceptance-scenarios.md` 的“写准用例”先定义关键正常、失败及兼容场景：前置状态、具体输入/动作、独立预期和不应发生的结果。放入原验收场景，使用已有US/FR引用；这些业务用例先于实现路径定案，测试代码由实施阶段逐片编写。
- 业务字段含义、既有接口名称、用户指定技术约束和有来源的调用关系可以保留，不能为了“只写WHAT”丢失真实范围。实现选型、物理模型、接口详细结构、事务机制和逐文件任务由Plan/Tasks负责。
- 规则完整定义只维护一处，Story、FR和SC用稳定引用连接；SC给可观察结果，不杜撰时延、百分比或容量指标。
- 待用户选择标`[NEEDS CLARIFICATION: 具体选择及影响]`，交clarify；待核事实单列来源缺口。保留所有实质未定项，不用问题数量上限删减，也不把模糊事项填成默认决定。
- 新Feature沿用原型输入约定：`prototype/images/`、`prototype/annotations/`、`prototype/README.md`（用现有prototype-readme模板）；已有文件不重建。无截图时留空，不自动运行UI或生成原型输出。

## 5. 核对语义与范围

主会话做一次内容核对，AI修复能查明的具体缺口；不是反复填表直到获得阶段许可。保留或更新现有`checklists/requirements.md`作为生成期自检，记录问题与处置，不要求另一次review：

- 五项理解能否从正文直接读出，初步影响是否区分事实与候选。
- 每个Story的正常、适用失败和旧数据结果是否可判断，有没有漏主要调用方或外部消费者。
- Assumptions、实体、FR、SC和澄清结论是否一致；特别检查“全部/仅/必须”、0/1与多值、空值、排除项和异常数据。区分业务约束与底层可表示的异常，不能写成两个相反规则。
- 是否把假设写成用户决定、把现状写成目标，或擅自增加校验和业务行为。
- 已确认内容、未知项、影响和后续动作是否明确；适用行为与约束是否完整，源引用是否真的读过。

纠正局部矛盾时先列出原要求的主体、条件、关系与结果，只改有确认来源支持的冲突部分，保留其余含义及ID。例如，“无组用户排除”是筛选条件，不意味着把角色路径改为按组分组；数据0/1约束也不能推出新的展示维度。目标关系仍不明就标待决定，不能当作可逆假设补齐。有明确确认来源时消除过期口径；没有依据的矛盾交clarify，不自行选一边。已有Plan/Tasks受影响时指出需核对的位置，不在Specify静默重写或重启已完成阶段。未定项只限制相关设计/实施，独立事实调查和方案准备继续；不宣称未定行为已确认，也不为未解决记录阻断全部工作。

## 6. 交付

先简短展示目标、业务路径、初步影响与不改内容，再列未定选择/待核事实和下一动作，最后给Spec路径与实际创建状态。已有明确要求或批准直接引用，用户可以纠正理解；未回复不算新增批准，无新业务选择不再增加一次确认关卡。

路线已清楚则进入plan落实设计；有真实未定选择则按需clarify，不能把“创建了Spec”当作设计已完成。阶段结束按spec-retro只合并新增经验；无新增跳过。不自动提交、clear、写共享领域知识或外部知识库。

方法借鉴[wayfinder](https://github.com/mattpocock/skills/tree/main/skills/engineering/wayfinder)的目标、边界和逐步消除未知；不引入其默认地图票据、一会话一票或研究分支推送流程。

新生成采用 speckit-spec:v2：目标、范围、场景结果、共用规则和未定问题。FR 是规则，场景是具体例子；不再用 Independent Test/Success Criteria 同义重述。已有SC引用保持有效。
