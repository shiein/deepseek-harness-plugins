# dsh-page-preview 开发约束

本文件约束所有接手本项目的 AI 和开发者。优先级：用户当前的明确要求 > 本文件 > 个人习惯。与方案文档冲突时，先停下来指出冲突，不要自行选择其中一边。

## 工作入口

- [开发方案](dsh-page-preview-development-plan.md) 是产品与架构依据，Aesc 在 §0.3 的决策优先。接手产品开发时至少读 §0.1.1、§1、§4、§6.2、§6.8、§6.9、§9.2、§14 至 §16。改模块前读对应文件头。
- 按方案 §16 和 [当前进度](docs/development-progress.md) 推进。处理阶段任务或 TODO 时读 [阶段约定](docs/agent/phases.md)。能力与限制见 [实测范围](docs/limitations.md)。
- 涉及产品行为时先查 [完整产品约束](docs/agent/invariants.md) 对应条款，尤其是所有权、审批和诊断。以下底线始终有效。

## 产品底线

- 不伪造页面、组件、状态或样本证据，不调用图片模型。不得静默降级或放宽 `scope`、`strategy`、`requirements`。未匹配业务请求报 `unmatched_request`，禁止真实转发，并如实报告 Mock 覆盖。
- 目标项目只读，不自动装依赖。项目代码只在 Runner 子进程执行。Host 仅做只读探测、发现、规划和影响分析。模块导入无副作用。临时资源入账。
- `stop` 只释放自己拥有的资源，`attach` 只脱离。仅 `open` 可按账本完整清理并接管同工作区预览，报告 `preview_taken_over`。按 PID 与启动时间核对，残留报 `cleanup_failed`，已失败会话清理后仍为 `failed`。提供恢复入口。
- `supported` 需实现和样本，组件库差异只写 profile。未验证组合照常执行，保留 `unknown` 和 `unverified_toolchain`，不得硬编码版本门禁。仅明确不支持、硬要求不满足、缺审批或配置无效时阻断。
- 执行指纹变化报 `config_changed_needs_approval`，Agent 不代批。`allowed-once` 仅同会话同指纹、仅 Host 内存。按方案 §0.3 处理权限预设并记录诊断，禁止绕过审批。
- 不复制登录态，不泄露凭据、`.env` 或 nonce。按 §13 第 8 条保留定位错误与请求所需信息，脱敏项须有测试。hint 必须能实际执行。

## 开发和交付

- 改代码前读 [代码规范](docs/agent/code.md) 的相关部分。TS 仅可擦除语法，相对导入用 `.ts`，改动行最多 120 字符。`src/browser/` 仅 ES2018 JS，单独检查语法。
- 改契约、配置、工具、诊断、组件支持或 DSH 版本时按 [同步表](docs/agent/contracts.md) 同步方案、schema 和样本。DSH 以锁定版本类型和实测为准。
- 验证和交付按 [page-preview-verify](.agents/skills/page-preview-verify/SKILL.md) 执行。声称完成或可用前须通过 `npm run typecheck` 和 `npm test` 并附实际输出，运行时行为还需真实样本或 DSH 实测。

旧计划引用的章节对应如下。§1 见工作入口，§2、§4 见阶段约定，§3、§8 见验证 Skill，§5 见完整产品约束，§6 见代码规范，§7、§10 见同步表，§9 见授权。

## 授权

以下事项须先取得用户明确授权。

- 推送、发布 npm 包、对外上传任何内容（本地 commit 已授权，无需询问）。
- 新增运行时依赖（需要说明理由；优先使用 Node 内置能力），或升级 DSH 依赖版本。已批准、无需再问的：`docs/toolchains/` 下三份测试工具链清单，安装到 `tests/toolchains/<组合>/`（2026-11-01）。清单以外的新工具链（例如自包含的 Vue 3、非精确版本的 Vue 3 + Vite 样本）仍需申请。
- 改变方案中的产品边界，例如放宽硬约束、修改首版范围或支持矩阵。
- Phase 0 某个判定项不通过时采用哪种降级方式。
- 产品安装或重启需新授权。
