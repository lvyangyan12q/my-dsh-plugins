# dsh-speckit

把 [co-dev](E:/work/project/co-dev) 维护的 Speckit 规格驱动开发流程，做成 DSH 里可选的一个 Agent 预设（模式）。

选「代码开发（Speckit）」后，会话自带 Speckit 的技能、流程规则与确定性脚本；不选，DSH 行为不变。

## 当前状态：M0

M0 只证明最薄的一条链路：**选得到模式 → 技能可见 → 能产出合规的 `spec.md`**。

| 已包含 | 未包含（M1–M4） |
|---|---|
| 两个预设声明（主模式 / 只读审查） | 其余 32 个技能 |
| 4 个技能：`using-speckit`、`speckit-specify`、`ask-speckit`、`output-design` | execute 的 Story 编排与 worktree 隔离 |
| `create-new-feature.ps1` + 模板 | TDD/构建/Karate/PostgreSQL 验证链 |
| 从 co-dev 生成的同步脚本与结构测试 | 斜杠命令（已决定不做，靠自然语言路由） |

## 结构

```
speckit/
  package.json            dsh.bundle.patch → presets/*.patch.yml
  src/index.js            暴露 SPECKIT_ROOT（环境变量 + 系统提示段）
  presets/
    speckit.patch.yml          主模式：可写，全工具 + 技能 + 子代理
    speckit-reviewer.patch.yml 审查模式：只读业务代码，由主模式派发
  skills/                 由 co-dev 生成，勿手改
  scripts/                由 co-dev 生成，勿手改
  templates/              由 co-dev 生成，勿手改
  docs/                   由 co-dev 生成，勿手改
  sync-manifest.json      co-dev 版本 + 逐文件 sha256
  build/sync-from-cordev.mjs
  tests/structure.test.mjs
```

`skills/`、`scripts/`、`templates/`、`docs/` 是生成物。改内容要改 co-dev，然后重新 `npm run sync`。

## 从 co-dev 同步

```powershell
node build/sync-from-cordev.mjs                      # 默认读 E:\work\project\co-dev
node build/sync-from-cordev.mjs --source <co-dev 根目录>
```

同步只做三件事：复制、把 `speckit.specify` 这类点号名改成 `speckit-specify`（DSH 技能名只接受 kebab-case）、把仓库相对路径换成 `{{SPECKIT_ROOT}}` 令牌。

脚本不 spawn 子进程（受限环境里 pipe 型子进程会 `EPERM`），来源版本直接读 `.git/HEAD`。

## 测试

```powershell
node tests/structure.test.mjs    # 受限环境用这个：进程内跑，不 spawn
node --test tests/*.test.mjs     # 普通环境
```

校验：patch 文件存在、YAML 可解析且只含 `insert`、预设声明了必需行、技能名是 kebab-case、没有残留点号名或仓库相对路径、`{{SPECKIT_ROOT}}` 引用除 M0 待补项外都能落到包内、manifest 哈希与磁盘一致。

## 安装

正常路径（pnpm 可用时）：

```powershell
dsh plugin --profile web add link:F:/ai-project/my-dsh-plugins/plugins/speckit
```

然后在 `profiles/web/package.json` 的 `dsh.profile.bundles` 里追加 `"dsh-speckit"`。

受限环境（pnpm 起不来）可以先用目录联接，等价于 `link:`：

```powershell
New-Item -ItemType Junction -Path "$env:DSH_PROFILE_DIR\node_modules\dsh-speckit" `
  -Target "F:\ai-project\my-dsh-plugins\plugins\speckit"
```

两种方式都要在 profile 的 `package.json` 里有对应依赖记录，否则下次 `pnpm install` 会把它清掉。

## 验证（M0 验收）

1. 重启 DSH web profile，新建会话 → 预设列表出现「代码开发（Speckit）」。
2. 选中后确认工具变化：有 `create_worktree`、`skill`、`pwsh`；没有 office / present / web。
3. 问「当前有哪些 Speckit 阶段」→ 应加载 `using-speckit` 并按其内容回答，说明技能目录挂对了。
4. 在 playground 空仓库里说「按 Speckit 流程开个新需求：……」。预期：
   - 调用 `create-new-feature.ps1` 建分支与 `specs/00N-*/`；
   - 从包内 `templates/spec-template.md` 复制出 `spec.md`；
   - 按模板结构填写，而不是自造章节。
5. 新建一个会话选默认 `standard` 预设 → 技能列表里**不应**出现 `speckit-*`，证明预设隔离生效。

## 回滚

```powershell
Remove-Item -Recurse -Force "$env:DSH_PROFILE_DIR\node_modules\dsh-speckit"
Remove-Item -Recurse -Force "F:\ai-project\my-dsh-plugins\plugins\speckit"
```

再从 `profiles/web/package.json` 删掉 `dsh-speckit` 依赖与 `bundles` 条目，重启即可。不改动 `standard` 等其他预设，也不产生 `specs/` 之外的项目改动。

## 已知限制

- **审查预设是提示词级只读**：DSH 的工具按插件整包提供（`tool-fs` 同时给读写），无法只砍写工具。真正的强制只读要靠 M2 的一个小守卫（拒绝 `write`/`edit` 写 `specs/**` 与 `reports/**` 之外的路径），M0 靠 persona 约束 + 主模式用 worktree 隔离。
- **模式不能在会话中途切换**：会话跑过第一轮后预设锁定，只能新开会话。
- **仅 Windows**：流程依赖 PowerShell 7 与 `tool-pwsh`，非 win32 平台该模式没有 shell 能力。
- **M0 有 7 处引用指向 M1 才会收录的技能**（`speckit-execute`、`speckit-implement` 等）。这些引用只在相应阶段被读到时才会缺失，`tests/structure.test.mjs` 已把它们列入 `PENDING_M1` 白名单。
- **尚未验证**：真实 Claude Code 侧安装与 DSH 侧共存、完整 execute 编排、Karate/PostgreSQL 链路。M0 只声明这四个技能能被正确发现与读取。
