# DeepSeek Harness Plugins

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）桌面版编写的一组本地插件，每个都是独立的 profile bundle。Host 端 HTTP 接口只接受本机回环地址请求。ACP 适配器通过模型菜单连接外部 Agent，页面预览工具位于会话右侧栏，Agent 中心与业务流程分析从左侧栏进入。

| 插件 | 包名 | 作用 |
|---|---|---|
| [ACP 适配器](./dsh-acp-adapter) | `@zaimokuza/dsh-acp-adapter` | 通过 ACP 连接 Devin、Codex、Claude Agent、OpenCode、Antigravity、CodeBuddy 和 Grok Build，支持审批、会话恢复和跨 Agent 交接 |
| [Agent 中心](./dsh-agent-center) | `@local/dsh-agent-center` | 从一个左侧栏入口管理技能、MCP 和 Agent 提示词，查看 Token 用量和历史对话。沿用旧版数据，安装前先构建 |
| [业务流程分析](./dsh-business-flow) | `@local/dsh-business-flow` | 用默认模型分析本地项目中某项业务的数据流程并绘成拓扑图，可切换全貌 / 调用链 / 数据 / 权限 / 外部视图；选中节点可把粗略需求改写成精准的实现 prompt，并在项目中新建会话 |
| [页面预览](./dsh-page-preview) | `dsh-page-preview` | 在隔离子进程中用项目自己的构建器（static / 已有服务 / 项目命令 / Vue 3 + Vite / Vue CLI / React + Vite）预览真实页面，可注入身份、权限、路由和接口 Mock，改代码后刷新验证。仍在迭代，需先构建 |

历史对话和 Token 用量在 `worker_threads` 中执行扫描，大型数据源（如 Devin CLI 数据库）增量读取。各插件的功能、接口、数据位置和限制见其目录下的 README。

## 环境

各插件的 DSH 版本要求不同，升级宿主前请逐个核对。

- Agent 中心的历史对话和 Token 用量同时适配 macOS 和 Windows 路径，具体兼容情况见[功能文档](./dsh-agent-center)。
- `dsh-business-flow` 需要 profile 中配置可用的默认模型。
- `dsh-acp-adapter` 对应 DSH `0.4.0-rc.2`。使用 Node.js `24.22.3` 和 pnpm `10.34.9`，进入插件目录依次运行 `pnpm install --frozen-lockfile` 和 `pnpm build`。使用本仓库修改版时，请从本地目录安装。上游 npm 包不包含本仓库的改动。
- `dsh-page-preview` 单独跟进 DSH `0.4.0-rc.1`。在插件目录运行 `npm ci`、`npm run build` 后按[安装说明](./dsh-page-preview#安装)配置 `dataDir`。Windows 下已用新版 SDK 验证静态预览，桌面界面待验收。

## 安装

1. 克隆仓库：

   ```bash
   git clone https://github.com/shiein/deepseek-harness-plugins.git
   ```

2. 先按上面的环境要求构建需要安装的插件。在 DSH Web GUI 插件管理中选择「从本地目录安装 bundle」，指向插件目录（如 `deepseek-harness-plugins/dsh-agent-center`）；或让 DSH 中的 Agent 调用 `plugin_manager install_bundle`，target 传该目录的绝对路径。
3. 安装后在对应入口启用插件。更新 TypeScript 插件时先重新构建。其他更新方式如下。
   - 改了 Host 端（`index.js`、`host/`）：在插件管理中停用再启用，或重启 DSH；
   - 只改了 `client.js`：刷新页面即可。

插件管理器以 `link:` 依赖把目录写入 profile 的 `package.json`，并把包名加入 `dsh.profile.bundles`，因此 DSH 直接运行仓库中的代码。

> 业务流程分析插件原名 `bizflow`（包名 `@local/bizflow`），已改为 `dsh-business-flow`（`@local/dsh-business-flow`），接口前缀改为 `/api/dsh-business-flow/`。已安装旧版的，请在插件管理中卸载 `@local/bizflow`，再从 `dsh-business-flow` 目录重新安装。原来的 `~/.dsh/bizflow/history.json` 会在首次打开历史时自动移到 `~/.dsh/business-flow/history.json`。

### ACP 设置为空时

进入 **插件 → 已安装 → ACP 适配器 → 设置**，未配置过 Agent 时也应看到 **添加 Agent**。从仓库根目录运行以下只读检查，核对宿主版本、构建文件、配置登记和本地链接。

```sh
node scripts/check-acp-install.mjs
```

默认检查 macOS 的 DeepSeek Harness.app 和 `~/.dsh/profiles/desktop`。其他环境可传入实际版本和 profile 路径，例如 `node scripts/check-acp-install.mjs 0.4.0-rc.2 /path/to/profile`。检查通过后仍需在界面验证。RC.1 无法加载此版本，请先备份 profile 并确认其他插件兼容。仅有旧链接时，在匹配的宿主中从本地目录重新安装并启用本仓库构建的插件。

## 目录结构

纯 JavaScript 插件的通用结构如下：

```
<plugin>/
  package.json        # bundle 清单：dsh.bundle.patch（Host 行）+ dsh.client（Client 模块）
  cordis.patch.yml    # 向 profile 插入 Host 插件行
  index.js            # Host 端：本地 HTTP API（/api/<plugin>/*）
  host/               # Host 端模块（部分插件有）
  client.js           # Client 端：左侧栏入口与主栏页面
  locale/             # 中英文标题与描述
  icon.svg
  README.md
  test/ docs/         # 测试脚本与设计、调研文档（部分插件有）
```

`dsh-page-preview` 的结构（`src/` → `lib/`）见其 README。

`dsh-agent-center` 的三个功能模块位于 `features/`。安装前从仓库根目录运行 `npm run build --prefix dsh-agent-center`，将三个页面构建为一个 `generated/client.js`。

几个插件共用的 Host 代码只维护一份，放在 `shared/host/`，再由脚本复制到各插件的 `host/`（复制件带 `GENERATED` 标记），这样每个插件目录仍能独立安装。界面共用的部分（头部高度、动效时长、减弱动效、浮层退出动画）放在 `shared/client/ui-kit.js`，由同一脚本内联到各插件 `client.js` 的 `<shared-client:ui-kit>` 标记之间。修改时改 `shared/` 下的源文件，然后运行 `node scripts/sync-shared.mjs`；各插件的 `npm test` 会检查复制件是否同步。

## 说明

- ACP 适配器基于 [上游项目](https://github.com/zaimokuza-yoshiteru/dsh-acp-adapter) 的本地修改版，保留原包名及 [MIT 许可证](./dsh-acp-adapter/LICENSE)。源码直接由本仓库管理，未导入上游 Git 历史。
- `dsh-page-preview` 是从其独立本地仓库导出的快照，不含提交历史。
- 部分测试脚本和文档包含作者本机路径，在其他机器上运行测试前需先修改。
