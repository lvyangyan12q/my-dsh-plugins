# DSH 插件开发与 Git 加载说明

本仓库维护多个适配 DeepSeek Harness（DSH）`0.3.0-rc.4` 与 `0.4.0-alpha.1`（`0.3` / `0.4` 双线）的插件，并支持通过 `dsh plugin --profile <name> add` 直接从 Git 仓库子目录加载。

## 1. 当前仓库结构

```text
my-dsh-plugins/
├── plugins/
│   ├── bug-solver/bridge/       # bug-solver-dispatch（Host 插件，无构建）
│   ├── central-agent/           # dsh-central-agent（Host + Client）
│   ├── kaogong/                 # @deepseek-ai/dsh-tool-kaogong（Host + Client）
│   ├── learning-classroom/      # @deepseek-ai/dsh-learning-classroom（Host + Client）
│   ├── paper-reader/            # dsh-paper-reader（Host + Client）
│   ├── speckit/                 # dsh-speckit（Cordis 根插件 + speckit / speckit-reviewer 预设 + 技能）
│   └── worktable/01_content/    # dsh-worktable（Host + Client）
├── docs/
│   └── plugin-development.md    # 本文档
└── scripts/
```

每个可挂载插件目录本身即为一个完整的 npm 包，至少包含：

- `package.json`
- `cordis.patch.yml`
- `lib/index.js`（以及有前端界面时的 `lib/client.js`）

## 2. 必须满足的 DSH 插件契约

1. **版本声明**：
   - `engines.dsh` 需覆盖当前宿主版本，例如 `^0.2.1-rc.3 || ^0.2.2-rc.1 || ^0.3.0-alpha.1 || ^0.4.0-alpha.1`，双线兼容期可用 `>=0.2.2-rc.1 <0.5.0-0`（DSH 以 `includePrerelease: true` 匹配，预发布版本也落在范围内）。
   - `peerDependencies` 中的 `@deepseek-ai/cordis`、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-*` 需使用范围声明，不要写死旧版精确版本号。
2. **Bundle 与入口**：
   - `dsh.bundle.patch` 必须指向 `./cordis.patch.yml`。
   - `exports` 应暴露 `.`、`./package.json`、有前端时暴露 `./client`。
   - `files` 需包含 `lib/`（或具体构建文件）与 `cordis.patch.yml`。
3. **预构建 `lib/` 入库（Git 加载关键）**：
   - DSH `dsh plugin add` 底层调用 `pnpm`。若插件没有提交预构建 `lib/`，pnpm 会尝试执行 `prepare` 脚本，且默认会被安全策略拦截（需写入 `<profile>/pnpm-workspace.yaml` 的 `allowBuilds`）。
   - 当前仓库在根 `.gitignore` 中显式放行 6 个插件的 `lib/`（排除 `*.map`），确保直接从 Git 子目录安装时**零 `prepare`、零 `allowBuilds`**。

## 3. 从 Git 仓库挂载插件

在已安装 DSH CLI 的环境中，使用 pnpm 的 `#<ref>&path:` 子目录语法挂载：

```powershell
# 注意：在 Windows 上不要通过 dsh.cmd 传含 "&" 的 URL（cmd.exe 会按 "&" 截断参数）。
# 请直接通过 node 调用 CLI 入口：
node "D:\programming\workspace\deepseek-harness\apps\cli\lib\bin.js" plugin --profile web add `
  "git+https://github.com/lvyangyan12q/my-dsh-plugins.git#main&path:/plugins/learning-classroom" `
  "git+https://github.com/lvyangyan12q/my-dsh-plugins.git#main&path:/plugins/kaogong" `
  "git+https://github.com/lvyangyan12q/my-dsh-plugins.git#main&path:/plugins/worktable/01_content" `
  "git+https://github.com/lvyangyan12q/my-dsh-plugins.git#main&path:/plugins/paper-reader" `
  "git+https://github.com/lvyangyan12q/my-dsh-plugins.git#main&path:/plugins/bug-solver/bridge"
```

> **提示**：pnpm 解析 GitHub 子目录时会从 `codeload.github.com` 下载整个仓库归档；若仓库体积较大或网络不稳定导致超时（`error (23) TimeoutError`），可改用本机 `link:`（开发模式）或单独的轻量 `.tgz` Release 包安装。

更新插件到 `main` 最新提交时，可重新执行上述 `dsh plugin --profile web add ...`（或 `update`）。若安装失败或缺少 `dsh.bundle.patch`，DSH 会自动回滚该 profile 的 `package.json` 与 `pnpm-lock.yaml`。

## 4. DSH `0.3.x` 常见适配点

- **连接准入鉴权**：使用 `connection.authentication` / `connection.admit(req)`，并在插件中通过 `ctx.inject(['connection', 'connection.authentication', ...])` 声明依赖。
- **动态工具可见性**：DSH `0.3` 移除了 `ctx.tools.register(tool, { when })` 的第二参数，改为同步的 `ctx.tools.include({ get, getAll })`（调用方 Agent 作为查找作用域）。
  - 可见性判断必须是**同步**的（例如基于内存绑定表的 `hasLiveSession`），不能传入返回 `Promise` 的异步函数。
  - 工具真正的 `execute` 入口仍须再次执行完整的异步身份与权限校验。
- **嵌入式原生会话槽位**：`renderFactorySlot('conversation.content', ...)` 在 `0.3.0-rc.4` 中要求传入 `onWorkspaceSelected: async () => {}`。
- **React 类型版本**：DSH `0.3.0-rc.4` 使用 `@types/react@19.x`；若插件 `devDependencies` 仍固定 `@types/react@18.x`，直接对 DSH 源码跑客户端类型检查时可能出现 `bigint` 与 `ReactNode` 不兼容提示，不影响运行时构建产物。

## 4.1 DSH `0.4.0-alpha.1` 常见适配点

- **关联服务键名（`.`, `:`）**：0.4 起规范键名改为 `:`（`connection:authentication`、`remote:<ns>`、`uiSession:<name>`），但运行时仍接受旧 `.` 键名并静默归一化；`0.3.x` 只认 `.`。**双线兼容期插件继续写 `.` 形式**（如 `connection.authentication`、`remote.directoryPicker`），等 `0.3` 退出 `engines.dsh` 范围后再一次性迁移到 `:`。
- **Workspace 不再带 `path`**：`workspace` 存储域升至 v3，`Workspace.path` / `Workspace.status()` 移除；工作区主目录改读 `ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`。需要兼容旧宿主时同时保留 `row.path` 回退（见 `worktable/01_content/src/framework/role-native.mjs` 的 `dirOf`）。客户端 `WorkspaceView.path` 名字不变（表示默认环境主目录）。
- **ToolsService 必须有根注册表**：0.4 起 `ctx.tools.getAll()` 读取的是作用域选定的根注册表（原生 `@deepseek-ai/dsh-tool-registry-native` 或 PTC `-ptc`，由 base bundle / 预设挂载）；组合里没有根时抛 `ToolRegistryUnavailableError`。
- **SystemPrompt 构造**：`new SystemPrompt(ctx, config)` 的 `config` 需要是 `SystemPrompt.Config({...})` 解析后的配置（含 volatile 访问器），不能再传 `{}`。
- **存储迁移不可逆**：首次用 `0.4.0-alpha.1` 启动真实 profile 前，先备份 `<DSH_HOME>/storages/workspace.json` 与 `schedule.json`（会升到 v3，旧版本会拒绝改写后的文件）。
- **speckit 预设必填项**：`@deepseek-ai/dsh-tool-todo` 的 `allowParallelInProgress`、`@deepseek-ai/dsh-tool-fs-search` 的 `sampleOverCapGlobResults` 自 `0.1.0-rc.7` 起为必填（缺省会导致预设校验失败），预设里须显式写值。

## 5. 标准开发与发布流程

1. 修改插件源码后，在插件目录运行构建与测试：
   - 依赖宿主源码校验的插件先设置 `$env:DSH_SOURCE = "D:\programming\workspace\deepseek-harness"`。
   - 运行 `npm run build`、`npm run check`（如有）及对应 `npm test`。
2. 确认更新后的 `lib/` 产物已随源码一并 `git add`（排除 `*.map`、临时文件与个人本地配置）。
3. 提交并推送到 `origin/main`。
4. 在 DSH profile 中通过 `dsh plugin --profile web add` 安装/更新并重启验证。
