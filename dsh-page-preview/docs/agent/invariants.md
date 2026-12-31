# 预览产品硬约束

方案指 [开发方案](../../dsh-page-preview-development-plan.md)。

1. **不伪造结果。**不用生成的 HTML 冒充项目页面；不把业务组件替换成空壳来制造成功；超时后不自动标为 `ready`；没有证据时就写 `unverified` 或 `unknown`。
2. **不静默降级。**不得隐式改变 `scope`、`strategy`、`requirements`。`auto` 不能放宽约束。隔离失败可以给出 `project` 方案作为备选，但不能自动切换过去。
3. **项目代码只在 Runner 子进程中执行。**`probe`、`plan`、`detect`、入口注册重放都只读文件，不执行项目代码；Host 进程内不得调用 `createServer()`、加载 `vue.config.js` 等（方案 §6.5）。
4. **不改目标项目。**不修改业务源码、`package.json`、锁文件、构建配置；不自动安装依赖。临时文件放在插件临时目录并登记资源账本。
5. **网络。**未命中的业务请求必须明确失败（`unmatched_request`），不转发真实后端，不静默返回空对象。不能用“放行所有同源请求”来实现隔离。Mock 覆盖面按通道如实报告（`NetworkCoverage`）。
6. **所有权。**`stop` 只释放调用者拥有的资源（例外：`open` 可按账本完整清理并接管同工作区另一 DSH 会话的预览，带 `preview_taken_over` 诊断，方案 §0.3 第 9 条）；`attach` 只脱离，不停止用户服务，也不清理用户的 Cookie、Storage 或缓存。终止进程时按账本里的 PID 加启动时间核对，不按进程名或命令行模糊匹配。有残留时状态为 `cleanup_failed`，不是 `stopped`。已记录失败的会话清理完成（含迟到重试和显式 stop）后终态仍为 `failed`，不改写为 `stopped`——清理成功只证明资源已释放。
7. **能力声明与允许执行分开（v1.4）。**适配器的声明只是候选能力。`supported` 必须同时有实现和样本证据；UI 组件库 profile 的 `verified: true` 必须对应 `tests/fixtures/README.md` 中状态为“通过”的样本。**但"未验证"不等于"不能运行"：**未验证的版本、平台或组合照常执行，能力保持 `unknown`，并附带 `unverified_toolchain` 诊断。执行代码中禁止写死版本字面量来做门禁。只有 `unsupported`、明确不满足的硬性 `requirements`、未批准的执行项或无效配置，才阻断执行（方案 §0.3 第 1 条）。
8. **UI 组件库中立。**`core/`、`adapters/types.ts`、`adapters/vue/{vite,cli}/` 中不得出现针对某个组件库的代码分支，例如 `if (pkg === 'element-ui')`。组件库差异只写在 `adapters/vue/ui-kits/*.ts` 的 profile 数据中，并通过通用机制（按需引入原样保留、入口注册重放、setup）生效。
9. **执行授权。**配置中的 `command`、`env`、`setup`、`handlers` 以及应用根下的构建配置（`vite.config.*`、`vue.config.*`，会作为 Node 代码加载）指纹变化后，返回 `config_changed_needs_approval`；批准只能来自用户，Agent 不能自己写入批准记录。官方 `allowed-once` 按会话级授权使用（方案 §0.3 第 8 条，2026-11-03）：只在同一 DSH 会话、同一执行指纹内有效，只存 Host 内存、不落盘、不跨会话；执行项变化、换会话或重启必须重新询问；审批策略为 `never` 且沙箱不是完全访问时如实提示，不得绕过；会话沙箱为 `danger-full-access`（Full access / Auto）时按用户的权限选择放行并带 `approved_by_permission_preset` 诊断（§0.3 第 9 条）。
10. **凭据与诊断（v1.4）。**不复制浏览器登录状态；不把 `.env` 内容或凭据放进诊断、日志或工具输出。回传通道的 nonce 不得明文出现在日志和模型可见的输出中。**同时，Agent 修复代码需要的信息必须转发**：编译错误（message、文件、行列、code frame）、运行时错误（message、源码映射后的堆栈）、被拦截请求（method、origin、path）。不得用"raw project values are excluded"之类的理由整体丢弃。具体规则以方案 §13 第 8 条为准，每一类"必须去除"的内容都要有单测。
11. **资源回收（v1.4）。**账本对账必须回收能核对归属的资源（自己登记的临时路径；PID 加启动时间一致的进程组），并提供用户恢复入口。只有确实无法核对时才保留残留。任何情况下都不能让工作区因为历史残留而永久不可用（方案 §9.2 补充条款）。
12. **hint 必须可执行。**诊断里的 hint 必须是 Agent 能直接执行的下一步（调用某个工具、修改某项配置、修改某个文件），不能写成 "Inspect the local browser" 这类 Agent 做不到的动作。
