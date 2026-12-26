---
user-invocable: false
name: using-speckit
description: Route the next Speckit stage from current artifacts and workflow state. Use when you're unsure which Speckit stage to enter next, when the user says "continue", when artifacts exist but the path is unclear, or when you're about to guess which command to run.
---

生成或修改面向人的文档、报告时，必须读取并应用 [output-design](../output-design/SKILL.md)；同次已读则复用。保留当前内容与结构要求，原始日志、机器字段和独立审查原结果不改写。


# Speckit 路由

用户只问功能、命令或用法时，读取`{{SPECKIT_ROOT}}/skills/ask-speckit/SKILL.md`回答，不进入开发阶段。用户明确要求执行或继续时，按下面方法路由。

按当前用户请求和实际feature定义选命令，不能因为旧包/receipt缺失要求重启阶段。
先弄清目标、业务路径和初步影响用specify；从想法开始问清需求、方案或已有任务用clarify（不要求先有Feature或Spec，用户回答推动下一轮）；路线明确需要具体设计用plan；需要拆分用tasks；单项已明确工作用implement（不依赖Tasks）；已有Tasks需依赖调度/集成用execute；tests生成测试契约；build/validate执行请求范围；用户显式调用review时核对最终集成。
已明确的小缺陷直接诊断、TDD修复和验证，Story内发现留在原Story。共享/跨模块先查调用方和实际影响并补回归；只有新业务决定或具体权限、事务、迁移、兼容风险才补对应设计，不按文件数自动启动完整规格流程。
implement 只处理完整明确请求：实施、验证、自检，不自动发现流程制品或组织审查、提交、clear。execute 从真实 Tasks 提取完整请求并调度 implement 与 code-review，拥有 Story 审查、修复确认及批次收口；全局 review 只由用户显式调用。普通 Plan/Tasks 不独立审批，具体风险设计提前查。
保留旧协议身份/记录，不自动迁移。恢复读取明确Story交接及原真实发现，独立工作不等历史发布。默认串行，实际并行需要文件/资源隔离。
不额外跑TDD/readiness/quality门禁；所选命令拥有实际任务和验证。用户只请求某项能力时不启动完整Execute。
项目内经验归纳用spec-retro；明确外部知识维护用speckit-retro；修流程、Skill、工具或规则用spec-optimize。三者按请求选择，不串成强制收口链。
