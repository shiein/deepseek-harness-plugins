# Agent 中心

在 DeepSeek Harness 左侧栏打开「Agent 中心」，可通过页签切换 **资产**、**Token 用量**和**历史对话**。资产页提供技能、MCP 服务和 Agent 提示词管理，用量页提供统计和 CSV 导出，历史页提供项目时间轴、会话搜索和继续对话。当前页签挂载对应页面，扫描时机沿用各功能原有行为。

在历史对话中继续外部 CLI 会话时，可以选择「系统终端」或「内置终端」。内置终端按项目命名，首个标签位于最右侧，后续标签向左排列。切换标签时终端继续运行。进程退出后可查看输出，关闭标签会释放终端。

## 安装和升级

1. 在仓库根目录运行 `npm ci --prefix dsh-agent-center`，然后运行 `npm run build --prefix dsh-agent-center`。xterm.js 随客户端产物打包，DSH 在运行时使用自带的伪终端服务。
2. 从旧版升级时，在同一 DSH profile 的插件管理中移除 `@local/dsh-agent-assets`、`@local/dsh-agent-usage` 和 `@local/dsh-agent-history`。
3. 从本地目录安装 bundle，选择 `dsh-agent-center`。也可让 DSH 调用 `plugin_manager install_bundle`，将该目录的绝对路径传给 `target`。
4. 重启 DSH，从左侧栏打开「Agent 中心」。

如果 Host 报 `route … is already registered`，检查该 profile 的 `package.json` 中的 `dsh.profile.bundles`、Cordis 配置和补丁是否仍引用旧版 Host 行。清除引用后重启 DSH。

## 数据和配置

- 继续读取已有的工作区技能、提示词和 MCP 配置，以及 `<DSH_HOME>/agent-assets`、`<DSH_HOME>/agent-usage`、`<DSH_HOME>/agent-history` 中的资料。`DSH_HOME` 默认为 `~/.dsh`。
- 继续使用 `/api/dsh-agent-assets/*`、`/api/dsh-agent-usage/*` 和 `/api/dsh-agent-history/*`。接口保留本机回环限制。三个 `/health` 接口的 `plugin` 统一为 `@local/dsh-agent-center`，由 `feature` 标识具体功能。
- 如果曾为独立版的 Cordis 行设置自定义 `dataDir`、`prices` 等配置，将配置分别放入 Agent 中心 Host 行 `agent-center` 的 `config.usage` 或 `config.history`。已有的 `DSH_AGENT_USAGE_DATA_DIR` 和 `DSH_AGENT_HISTORY_DATA_DIR` 环境变量仍有效。

各功能的数据来源和能力边界见 [Agent 资产](./features/assets)、[Agent Token 用量](./features/usage)和 [Agent 历史对话](./features/history)。

## 开发

`features/` 维护三个功能的 Host 和 Client 源码，`client-shell.js` 维护顶部页签。修改客户端源代码后重新构建 `generated/client.js`，修改 Host 后重载 bundle。运行 `npm test --prefix dsh-agent-center` 可执行三个功能和合并入口的自动测试。
