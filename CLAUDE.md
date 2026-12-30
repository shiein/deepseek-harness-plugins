# deepseek-harness-plugins

DeepSeek Harness（DSH）桌面版的 4 个本地插件。每个 `dsh-*` 目录是独立安装的 profile bundle，不能 import 自身目录以外的代码。插件概览、安装和重载方式见 `README.md`。`dsh-page-preview` 和 `dsh-acp-adapter` 有各自的 AGENTS.md，在这两个目录里工作时以它们为准。

## 共享代码

- `shared/host/*.js` 是 Host 端共享代码的唯一来源，由 `node scripts/sync-shared.mjs` 复制到各插件的 `host/`（复制件首行带 `// GENERATED from shared/host/...` 标记）。`shared/client/ui-kit.js` 由同一脚本内联到各插件 `client.js` 的 `<shared-client:ui-kit>` 标记之间。
- 修改共享逻辑时，改 `shared/` 下的源文件，再运行同步脚本。不要直接改复制件：下次同步会覆盖它，各插件 `npm test` 开头的 `sync-shared.mjs --check` 也会失败。

## 测试

- `dsh-agent-center` 和 `dsh-business-flow` 在各自目录运行 `npm test`，先检查共享复制件再跑单测。
- `dsh-page-preview` 遵循该目录的 AGENTS.md。
- `dsh-acp-adapter` 按 .nvmrc 选择 Node，使用锁定的 pnpm 版本。依次运行 `pnpm typecheck`、`pnpm build`、`pnpm exec vitest run`，宿主回归期间保持 lib 稳定。

## 边界

- 各插件 Host 端 HTTP 接口只接受本机回环地址请求，不要放宽。
- 推送、发布 npm 包、对外上传任何内容之前先问 Aesc。
