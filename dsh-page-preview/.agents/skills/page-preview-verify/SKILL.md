---
name: page-preview-verify
description: 验证 dsh-page-preview 的类型、测试、浏览器脚本和真实样本，整理交付证据。
---

# 验证 dsh-page-preview

在插件根目录运行。仅在需要还原锁定依赖时执行 `npm ci`，不要在被预览项目里安装依赖。

- 在 Docker 内执行 `npm ci` 会覆盖宿主 `node_modules` 中的平台可选依赖；跨平台跑批后要在本机重新 `npm ci`。

## 常用命令

- 在插件目录执行 `npm run typecheck` 和 `npm test`。测试直接运行 `.ts`，Node 22 至少用 22.18，Node 23 至少用 23.6。
- 需要构建产物时执行 `npm run build`，检查 `lib/`、复制的 `browser/` 和 Client。
- 需在 DSH 中试运行时，复制 `dev/cordis.dev.example.yml` 为 `dev/cordis.dev.yml`，填写绝对路径。在 DSH 仓库中执行 `pnpm dsh web --patch /abs/path/dev/cordis.dev.yml`，检查 `http://127.0.0.1:3080`。

## 补充检查

- `npm test` 的 pretest 检查行长并准备锁定的测试工具链。记录退出码、通过、跳过和失败数。单项重跑通过仍需报告整套失败。
- 改 `src/browser/` 后对 bootstrap 执行 `node --check` 加文件路径。对 ESM 在支持输入重定向的 shell 用 `node --input-type=module --check < file`，PowerShell 可用 `Get-Content -Raw -LiteralPath $file | node --input-type=module --check`。
- 试运行前确认授权。产品安装、重启、发布或上传需新授权。发布前重新审计依赖，zod 已升至 4.6.6，历史记录见 [R5 阻碍](../../../docs/r5-blockers.md) §2。

## 交付判据

- 声称“完成”或“可用”之前，`npm run typecheck` 和 `npm test` 必须通过，并附上实际输出。涉及运行时行为（进程、端口、iframe、CSP、HMR）的改动，需要在真实样本或 DSH 中跑过，并写明平台和版本。
- 测试覆盖失败路径，不只验证 happy path，参见方案 §15.2 和 §15.3。新增判定用例时补到 §15.3 的表格。
- 每次交付说明：现象或目标、根因或设计、改动点、已验证项、未验证项、剩余风险；改变既有接口时，说明兼容性和迁移方式。
- 区分已验证的事实、合理推断和未知。DSH 的行为以锁定版本的类型定义和实测为准，不要凭记忆假设。
