# Agent 中心

在 DeepSeek Harness（实测版本 `0.3.0-rc.3`）左侧栏打开「Agent 中心」，提供 **管理页**（资产、Token 用量、历史对话）与 **Agent 工作台**（左侧 Spaces / Agents 状态面板，右侧自绘 Canvas 内置终端）。

## 核心能力

- **资产**：管理技能、MCP 服务与 Agent 提示词。
- **Token 用量**：查看跨 Agent 的用量统计并导出 CSV。
- **历史对话**：按项目浏览多 Agent 时间轴、全文检索、复制启动命令，以及一键继续对话。
- **Agent 工作台**：
  - 在历史对话中点击「继续对话」直接进入工作台内置终端（不再弹出系统终端选择框；DSH 原生会话仍在对话页打开；「复制命令」保留）。
  - 支持在工作台直接新建 CLI Agent 会话（选择已打开或已扫描的项目目录与支持命令行的 Agent）。
  - 终端生命周期由 Host 持有：切换至对话页、其他面板、多窗口同步或整页刷新均不中断任务，直到用户手动关闭终端、进程自行退出或 DSH 退出。
  - 状态追踪基于 OSC 7501（`待操作` / `出错` / `已完成` / `进行中` / `启动中` / `未上报` / `空闲` / `已退出`），不根据屏幕文字猜测。
  - 终端画面由基于 xterm.js 公开 API 的自定义 Canvas 渲染器绘制，支持 1x/2x 屏幕缩放、边框与色块几何绘制、普通文字对比度自动调整（目标 ≥ 4.5:1）、明暗配色跟随 DSH 及「终端固定深色」选项。
  - 进入工作台时自动收起 DSH 左侧栏，离开时恢复（仅当由工作台收起且用户未手动展开）。
  - 键盘快捷键：`⌘C`（有选区时复制）、`⌘V`（粘贴，遵守括号粘贴模式）、`⌘⇧[` / `⌘⇧]`（切换上下终端）、`⌘⇧U`（跳至下一个待操作或出错 Agent）、`⌘⇧E`（焦点从终端移至侧栏）；Windows/Linux 使用 `Ctrl+Shift`。`Ctrl+C`、`Esc`、`Tab` 始终交给终端。

## 安装和升级

1. 在仓库根目录运行 `npm ci --prefix dsh-agent-center`，然后运行 `npm run build --prefix dsh-agent-center`。构建产物 `generated/client.js`（前端与 xterm.js）与 `generated/host-vt.js`（Host 端 `@xterm/headless` 与 `@xterm/addon-serialize`）均随包打包，两端都包含 `@xterm/addon-unicode11@0.9.0`，不依赖 DSH 内部 `node_modules`。
2. 从旧版升级时，在同一 DSH profile 的插件管理中移除 `@local/dsh-agent-assets`、`@local/dsh-agent-usage` 和 `@local/dsh-agent-history`。
3. 从本地目录安装 bundle，选择 `dsh-agent-center`。也可让 DSH 调用 `plugin_manager install_bundle`，将该目录的绝对路径传给 `target`。
4. 重启 DSH，从左侧栏打开「Agent 中心」。

如果 Host 报 `route … is already registered`，检查该 profile 的 `package.json` 中的 `dsh.profile.bundles`、Cordis 配置和补丁是否仍引用旧版 Host 行。清除引用后重启 DSH。

## 数据、配置与限制

- 继续读取已有的工作区技能、提示词和 MCP 配置，以及 `<DSH_HOME>/agent-assets`、`<DSH_HOME>/agent-usage`、`<DSH_HOME>/agent-history` 中的资料。`DSH_HOME` 默认为 `~/.dsh`。
- 接口路由均限制为本机回环访问：`/api/dsh-agent-assets/*`、`/api/dsh-agent-usage/*`、`/api/dsh-agent-history/*` 与 `/api/dsh-agent-workspace/*`。四个 `/health` 接口的 `plugin` 统一为 `@local/dsh-agent-center`，由 `feature` 区分。
- **配置变更**：原系统终端启动与 `config.history.terminalApp` 配置项已移除；若配置中仍保留 `terminalApp`，Host 仅输出一次告警并忽略，不报错。旧版遗留在 `~/.dsh/agent-history/launch/` 目录下的历史启动脚本不会自动删除，可按需手动清理。
- **生命周期说明**：关闭 DSH、更新 DSH 或重载本插件会终止工作台中所有运行中的终端进程（DSH 自身的退出确认可能不包含插件终端，关闭前请留意正在运行的任务）。
- **字符宽度**：Host 和浏览器统一按 Unicode 11 计算列宽。中文和常见 emoji（如 😀）占两列。较新的 emoji、肤色修饰符和 ZWJ 组合的宽度可能与系统字体或命令行程序不同。
- **渲染器公开 API 限制**：渲染器仅使用 xterm.js 6.0 公开 API（不访问 `terminal._core`）。因 `IBufferCell` 公开接口仅暴露布尔 `isUnderline()` 而未暴露下划线子样式，终端单元格下划线统一按单线绘制。
- **平台说明**：基于 macOS arm64 + DSH `0.3.0-rc.3` 开发并验证；Windows 路径与命令转义保留单元测试覆盖，未做真机实测。

各功能的数据来源和能力边界见 [Agent 资产](./features/assets)、[Agent Token 用量](./features/usage)和 [Agent 历史对话](./features/history)。

## 开发

`features/` 维护四个功能（`assets`、`usage`、`history`、`workspace`）的 Host 和 Client 源码，`client-shell.js` 维护管理页与工作台的切换。修改客户端或 Host 终端打包依赖后运行 `npm run build --prefix dsh-agent-center`，修改 Host 后重载 bundle。运行 `npm test --prefix dsh-agent-center` 可执行共享同步校验与全部自动测试。
