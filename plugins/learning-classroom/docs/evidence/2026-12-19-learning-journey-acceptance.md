# 学习课堂 · 连续学习（learning-journey）构建与自动化验收记录

- **日期**：2026-12-19
- **集成分支**：`codex/learning-journey`（代码提交至 `0c2f252`）
- **插件**：`@deepseek-ai/dsh-learning-classroom` (`0.1.0`)
- **兼容性**：`engines.dsh`: `^0.2.1-rc.3 || ^0.2.2-rc.1 || 0.3.0-alpha.1`

## 已合入切片（01–13 + 兼容 + 审查修复）

| 工单 | 主题 | 分支 / 提交 |
| --- | --- | --- |
| 01 | 重构学习首页 | `codex/journey-01` / `2837d95` |
| compat | DSH 0.3.0-alpha.1 兼容与绑定 agent 工具查询限制 | `codex/journey-compat` / `92616ce` |
| 02 | AI 设计完整课程 | `codex/journey-02` / `ef927ad` |
| 03 | 调整课程与整理旧资料 | `codex/journey-03` / `3e48a60` |
| 04 | 一键开始第一课 | `codex/journey-04` / `2e301be` |
| 12 | 自动生成知识地图 | `codex/journey-12` / `7337452` |
| 05 | 重构主课堂交互 | `codex/journey-05` / `f24851e` |
| 06 | 交互实验与概念演示 | `codex/journey-06` / `0e6512d` |
| 07 | 随堂练习与理解反馈 | `codex/journey-07` / `6acb7a3` |
| 10 | 上下文感知的随堂答疑 | `codex/journey-10` / `c8e3b9c` |
| 08 | 自动逐课推进与结课 | `codex/journey-08` / `7895a0d` |
| 11 | 独立课外课堂 | `codex/journey-11` / `3dfc5a7` |
| 09 | 教学生成与异常恢复 | `codex/journey-09` / `3469377` |
| 13 | 学习记录与断点恢复 | `codex/journey-13` / `2ae9dc7` |
| review-fix | 代码审查修复（冷启动缓存、按需哈希、Markdown 改版提示、主断点恢复、预览防误写、错题回看接线、暂停断点、会话获取复用、裸数字规范化） | `0c2f252` |

## 自动化验证结果

- `npm run check` (`tsc --noEmit`)：通过（exit 0）
- `npm run build` (`node build.mjs`)：通过（exit 0）
- `npm test`（Windows 沙盒内）：**485 pass / 7 fail / 8 skipped**（共 500 项）
  - 全部 7 项失败均为沙盒环境 `EPERM`（`fs.symlink` / `fs.link`）：
    - `tests/course-plan.test.mjs`：1 项（硬链接原子发布 `generation-publish-unsupported`）
    - `tests/host-continuity.test.mjs`：1 项（符号链接越界校验）
    - `tests/teacher-tools.test.mjs`：5 项（硬链接原子发布与符号链接越界校验）
  - 8 项 skipped 为需要 `DSH_SOURCE` 等外部环境变量的用例。

## 仍需真实 DSH 宿主完成的验收项（未通过 / 待验）

以下项目无法仅靠 jsdom / 本地临时目录断言代替，在真实 DSH 安装包验收完成前保持待验：

1. **真实安装包与宿主身份**：在目标 DSH 版本中安装打包后的 `.tgz`，记录宿主版本、插件版本与包身份。
2. **真实模型排课、首课与连续三节生成**：从独立菜单用一句目标排课、开课，连续完成三节，核对真实模型调用、硬链接发布与零手动刷新/重复发送。
3. **真实原生会话交互与权限**：随堂答疑与两个并行课外课堂中的停止、工具提问、审批拒绝与通用工具权限。
4. **真实断网重连与冷启动重启**：核对 `inspectTeacherSession` 对应的真实宿主在途任务快照字段、外部改名与冷启动恢复（零模型请求）。
5. **真实浏览器 720px / 宽屏与键盘可达性**：横向溢出测量、焦点返回、KaTeX 渲染、`prefers-reduced-motion` 及拖动实验零网络请求（DevTools 核对）。
6. **硬链接 / 符号链接宿主机测试**：在允许 symlink/hardlink 的环境中补跑上述 7 项 `EPERM` 用例。
7. **后续优化项（非阻塞）**：在 `lecture-zone.tsx` 的 `<ExperimentPanel>` 调用点从声明式 spec 传入 `scopes` / `constraints` / `predictionOptions`，以及逐步以课程驱动题目替代 `PracticePanel` 的默认示例题。
