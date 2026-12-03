# DeepSeek Harness Plugins

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）桌面版编写的一组本地插件，每个都是独立的 profile bundle。Host 端 HTTP 接口只接受本机回环地址请求。`dsh-page-preview` 为 Agent 提供页面预览工具，`dsh-data-masking` 对模型请求做脱敏，两者的界面都在会话右侧栏；其余插件在 Web GUI 左侧栏增加入口。

| 插件 | 包名 | 作用 |
|---|---|---|
| [Agent 中心](./dsh-agent-center) | `@local/dsh-agent-center` | 从一个左侧栏入口管理技能、MCP 和 Agent 提示词，查看 Token 用量和历史对话。沿用旧版数据，安装前先构建 |
| [业务流程分析](./dsh-business-flow) | `@local/dsh-business-flow` | 用默认模型分析本地项目中某项业务的数据流程并绘成拓扑图，可切换全貌 / 调用链 / 数据 / 权限 / 外部视图；选中节点可把粗略需求改写成精准的实现 prompt，并在项目中新建会话 |
| [网盘备份维护](./dsh-maintenance-backup) | `@local/dsh-maintenance-backup` | 把 DSH 配置、技能和本地插件工程备份到夸克网盘：立即 / 定时 / 变更触发备份、云端快照预览，以及两阶段可回滚还原 |
| [数据脱敏](./dsh-data-masking) | `@local/dsh-data-masking` | 发给模型前把区域、部门、术语、人员、地址、ID 段等敏感信息替换为占位符，回复时自动还原；可配置词库与正则规则、在线预览、查看拦截记录，同时阻止受保护会话上传原始 Session Log、拦截携带敏感数据的出网工具调用。不覆盖 ACP Agent |
| [页面预览](./dsh-page-preview) | `dsh-page-preview` | 在隔离子进程中用项目自己的构建器（static / 已有服务 / 项目命令 / Vue 3 + Vite / Vue CLI / React + Vite）预览真实页面，可注入身份、权限、路由和接口 Mock，改代码后刷新验证。仍在迭代，需先构建 |

历史对话和 Token 用量在 `worker_threads` 中执行扫描，大型数据源（如 Devin CLI 数据库）增量读取。各插件的功能、接口、数据位置和限制见其目录下的 README。

## 环境

- 基于 DSH 桌面版 `0.2.2-rc.1`（macOS arm64）开发。插件依赖 DSH 内部服务和 Client 槽位，DSH 升级后可能需要适配。
- Agent 中心的历史对话和 Token 用量同时适配 macOS 和 Windows 路径，具体兼容情况见[功能文档](./dsh-agent-center)。
- `dsh-maintenance-backup` 同时适配 macOS 和 Windows 路径，Windows 上的验证程度见其 README。
- `dsh-business-flow` 需要 profile 中配置可用的默认模型。
- `dsh-data-masking` 依赖 DSH `0.2.2-rc.1` 的 `llm/stream` waterfall 和非公开的 `LlmRuntime.adapterStream()`；DSH 升级后若该接口变化，插件会在脱敏开启时阻止模型请求，而不是放行原文。
- `dsh-maintenance-backup` 需要安装并授权夸克网盘技能（`~/.dsh/skills/quarkclouddrive`）。
- `dsh-page-preview` 为 TypeScript 工程，依赖锁定 DSH `0.2.2-rc.1` 的 npm 包；安装前先在其目录运行 `npm install && npm run build`（构建产物 `lib/`、`browser/` 不入库）。macOS arm64 实测，Linux 仅在 Docker 中验证，Windows 已实现但未实机验收。

## 安装

1. 克隆仓库：

   ```bash
   git clone https://github.com/shiein/deepseek-harness-plugins.git
   ```

2. 在 DSH Web GUI 插件管理中选择「从本地目录安装 bundle」，指向插件目录（如 `deepseek-harness-plugins/dsh-agent-center`）；或让 DSH 中的 Agent 调用 `plugin_manager install_bundle`，target 传该目录的绝对路径。
3. 安装后左侧栏出现对应入口。更新代码后：
   - 改了 Host 端（`index.js`、`host/`）：在插件管理中停用再启用，或重启 DSH；
   - 只改了 `client.js`：刷新页面即可。

插件管理器以 `link:` 依赖把目录写入 profile 的 `package.json`，并把包名加入 `dsh.profile.bundles`，因此 DSH 直接运行仓库中的代码。

> 业务流程分析插件原名 `bizflow`（包名 `@local/bizflow`），已改为 `dsh-business-flow`（`@local/dsh-business-flow`），接口前缀改为 `/api/dsh-business-flow/`。已安装旧版的，请在插件管理中卸载 `@local/bizflow`，再从 `dsh-business-flow` 目录重新安装。原来的 `~/.dsh/bizflow/history.json` 会在首次打开历史时自动移到 `~/.dsh/business-flow/history.json`。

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

- 均为个人插件，未发布到 npm；除 `dsh-page-preview` 外使用 `@local/` 作用域。
- `dsh-page-preview` 是从其独立本地仓库导出的快照，不含提交历史。
- 部分测试脚本和文档包含作者本机路径，在其他机器上运行测试前需先修改。
