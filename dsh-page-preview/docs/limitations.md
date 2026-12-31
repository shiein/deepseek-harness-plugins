# 已知限制与故障排查

> 对外说明用。只写有证据的结论；每条限制注明依据（方案章节、样本记录或诊断码）。
> 口径以 `docs/development-progress.md`、`tests/fixtures/README.md` 与方案 §0.3 为准。

## R7 试验范围

- [首批本地证据](evidence/2026-12-31-r7.md)只覆盖 Vue 3 + Vite 合成项目。登录依赖真实令牌、远端动态菜单、复杂 Store、SSR、任意请求封装均无通用解。识别不到时保留错误或未命中。项目配置和插件代码仍会运行，浏览器 Mock 不能隔离构建进程的网络或文件访问。
- 正文是 DOM 启发式观察，无法证明业务正确、像素一致或可交互。仅标题、Canvas、隐藏区域、嵌套框架可能没有充分证据。路由模拟限静态唯一叶子，不执行真实路由跳转与守卫链，不能代替完整父级布局与权限测试。
- 试用期开启 R7 会限制 open 的项目启动、附着及 setup 写入。需要现有高级打开路径时关闭开关。既有写场景工具仍走独立的显式请求和写入授权。

- 标题补查最多读取 256 个页面头部，按 80 ms 软预算停止发起新读取。目录遍历或读取达到上限时，局部命中也要求用户确认。侧栏歧义候选限最多 3 个、120 秒内点击；没有后台完整索引。
- 只对扫描范围内的简单请求作推断，不接管 Cookie、Storage 或第三方登录。Vue 3 `<script setup>` 只识别顶层 `onMounted` 回调中直接初始化且有只读消费证据的常见 async/await、`.then` 调用；嵌套生命周期、Store、复杂拦截器仍需显式适配。遇到 preview_needs_restart 需停止重开。源码热更新与通知间可能仍看到上一版模拟。撤回模拟数据会清除 temporary，内存路由需停止预览才释放。

## 1. 支持矩阵

离线快捷预览的边界见[使用指南](guide.md#改完一个界面直接看)与方案 §6.2、§7.2、§10。

- 本地无头 Chrome 实测了 Vue 3 指令、React 18 权限 props 和尺寸对比。项目已有 setup 或 roles 时沿用项目身份逻辑。静态页面不提供隔离组件的临时状态控件。无法自动识别所有动态 URL、组合式 Store、权限函数和嵌套组件，修改绑定声明后请重新打开。
- 自动权限属于 UI 模拟，无法证明真实后端鉴权。不会读取或清除用户登录存储。已配置的数据、项目指令和现有请求拦截器可能使某些模拟选项无效。延迟模拟可能触发项目自己的超时逻辑。
- 尺寸切换调整 iframe 视口，不模拟移动设备硬件。对比保留手动固定时的布局与文字，最多 3000 节点和 10 万字符，忽略图片、表单值和交互，不能用作像素级验收。刷新对比外框即丢失。
- 该模式不启动业务前端命令、后端或数据库。插件会运行本地构建工具，项目可执行代码仍须按现有机制审批。浏览器请求边界不覆盖 Node 进程。

角色切换实测限 macOS arm64、Node 24.13.1、Vue 3.4.27 + Vite 5.2.12 与无头 Chrome 159 的合成项目（见 `tests/unit/toolchain-scenario.test.mjs`）。React、Vue CLI 同角色链路及原生 DSH Browser 尚待专项验收。权限模拟依赖项目 resetRole/applyScenario，不隔离共享 Cookie、任意 IndexedDB、Service Worker 或已执行的业务副作用。仅关闭受控 Mock 流并拒绝带旧序号的请求和报告，`scenarioReset` 仍为 unknown。

「通过」仅指 `tests/fixtures/README.md` 登记为通过的精确组合；未列出的组合照常执行、能力标 `unknown`、附 `unverified_toolchain` 诊断，不代表支持声明。

- Vue 3.4.27 + Vite 5.2.12 + plugin-vue 5.1.4（macOS arm64 + IAB Chrome 156）：SFC、TS、目标断言、初始场景、导航、受控网络、Node handlers、devServer 接管、自动刷新均为逐项样本验收（README 第 19–29 行）；不代表完整 UI 库矩阵、角色重置或全部网络通道通过。
- Vue 2.6.14 + cli-service 4.5.19/5.0.9 + Element UI（macOS + headless Chrome）：编译、入口重放、Vuex/vue-router、wds v3/v4、devServer 接管、`.env*` 拦截逐项验收（README 16–18 行）；profile `verified` 仍 false。
- Vue 2 CLI 场景链路（open/refresh 带 `scenario`、fixtures、Node handlers、原子换绑、编译失败 stale）：vue26-cli/vue27-cli/vue26-cli4 三套工具链 HTTP/进程级实测通过（README 23 行，`docs/evidence/2026-11-03-cli-toolchain-scenario.md`）；浏览器侧画面未验，能力保持 `unknown`。
- Vue 2.7 + TS + ant-design-vue 1.x：babel-plugin-import 按需重写、less 主题变量、devServer 接管逐项验收（README 17 行）；`verified` 仍 false。
- static（无构建 HTML/JS）：原文件 HTTP 生命周期、初始场景、目标断言、多页样本通过（README 9、33–34 行）。
- existing-server / project-command：attach 与已批准 project-command 的路由、观察/脱离、托管停止通过（README 11 行）。
- React 18.3.1 + react-dom 18.3.1 + Vite 5.2.12 + plugin-react 4.7.0（macOS arm64 + headless Chrome）：`createRoot().render` 入口静态重放（Provider 链保序、Router→MemoryRouter、叶组件替换）、声明路由 initialEntries、Fast Refresh、antd ConfigProvider/MUI ThemeProvider 主题逐项验收（README 27 行）；不代表真实业务 React 项目、webpack/CRA、React 19 或 Tier 2 组件库矩阵。

## 2. 平台

- macOS arm64：全部实测基准。
- Linux：Docker `node:24-slim` + Chromium 156 的 E2E 面通过（见 progress/AGENTS §2）；非 Docker 的 Linux 未验。
- Windows 上已通过 DSH 0.4.0-rc.1 SDK 的静态预览与面板服务测试，完整桌面交互待验收。
  进程表与启动时间走 CIM `Win32_Process`，监听归属走系统 `netstat.exe -ano`。
  组归属按「组长后代 + 创建时间一致」判定（无进程组）。带 IPC 的
  worker 先断开 IPC 优雅退出，宽限期后逐个 `TerminateProcess`；无 IPC 的项目命令只能强制终止；`.cmd/.bat`
  经 `cmd.exe /d /s /c` 启动，参数含 `%`、`"` 或换行时如实拒绝；子进程环境补 `SystemRoot`/`TEMP` 等 OS 位置。
  解析与判定有合成单测（`tests/unit/winproc.test.ts`）。CIM 查询可能耗时数秒。
  中间进程已退出的孙进程无法再归属（与 POSIX 的 setsid 逃逸同类），计为无法覆盖。能力按 `unverified_toolchain`
  如实保持 `unknown`。
  路径：Vite 资源准入把 `/@fs/` 请求、模块图键与计划文件统一成 Vite 的文件键形式（Windows 为 `C:/a/b`），React 生成
  setup 按平台判断绝对路径（2026-11-11 修复；`tests/unit/vite-paths.test.ts` 以 `path.win32` 语义模拟，未实机）。
  Windows 上 Runner 只从 PATH 找真实的 `node.exe`（Node ≥ 22.18），不使用 DSH 自带的 `node.cmd`。

## 3. 首版明确不做的事

- React 之外的框架（Svelte/Angular）、webpack/CRA 的 React 项目、SSR/RSC、跨应用导航、完整角色 reset、Tier 2/3 组件库 verified 声明（Tier 2 仅冒烟通过，按方案 R5-8 不标 verified）。
- 截图/无障碍树交给模型：锁定版 `dsh-client-ui-sidebar-browser` 无截图/捕获 API（R5-5 实测类型核对），`captureCurrentView` 保持 `unsupported`；不以 `ImageBlock` 伪造。
- `smart` 和 `always` 自动预览已在合成会话与真实 Runner 验证，原生 DSH 的轮次事件、审批弹窗与侧栏联动仍需实机确认。
- 面板一键打开建议页：已实现（R5-6，D2-b）——建议行携带 `open` 载荷（projectId + JSON 选择器），经 `pagePreview/open` 远程方法进入与工具 `open` 同一路径；执行项指纹审批仍走官方弹窗，拒绝/不可用如实 `needs_configuration`，不跳过。
- Node 进程出网控制（`network coverage` 仍 `none`，默认 mock-only）。

## 4. 数据与网络

- 默认 `mock-only`：未命中的业务请求明确 `unmatched_request`（404），不转发真实后端、不返回空对象（方案 §0.3 第 5 条）。
- `page_preview_status { previewId, detail: true }` 返回按 (method, origin, path) 聚合的未命中列表与 `fixtureDraft` 草稿（R3-1）；草稿带 `placeholder` 标记，需 Agent/用户填真实数据，占位标记未清除的场景会被 `config_invalid` 拒绝。
- 项目已有 Mock 设施经只读识别并报告 `project_mock_detected`：Vite 预览中，自包含于 `mockPath` 内的 `vite-plugin-mock`（R5-1e）会在 `temporaryRoot` 副本上加载并仅处理 `businessPaths` 之外的请求，检出 `msw` 时放行 Service Worker 注册；其余情形（如越出 `mockPath` 触发 `project_mock_unavailable`、mockjs 或 Vue CLI 路径）不执行项目 Mock 代码。同源 HTTP fixture 须落入 `scenario.businessPaths` 声明范围内，否则预检报 `config_invalid`。
- `.env*` 一律不读不写；vue-cli 项目经 `service.loadEnv` 拦截不进入预览进程（README 17 行验收）。
- `turn/end` 影响分析只读：不执行项目代码、不进 `.env*`；`impact_incomplete` 表示分析降级。

## 5. 常见诊断码与下一步

| 码 | 含义 | 下一步 |
| --- | --- | --- |
| `unmatched_request` | 业务请求无 fixture/handler | `status detail` 取 `fixtureDraft`，填入场景 `fixtures` |
| `config_changed_needs_approval` | command/env/setup/handlers 指纹变化或运行中收到执行输入变更 | 用同一配置重新 `page_preview_open` 走用户审批 |
| `preview_needs_restart` | 构建配置变更无法就地生效 | 停止后重新 open |
| `unverified_toolchain` | 版本组合无样本证据 | 照常执行；结果如实看浏览器 |
| `unsupported_capability` | 明确不支持的能力/操作 | 换方案或显式目标；不支持 auto-open 时手动 `page_preview_open` |
| `project_mock_detected` | 检出项目自有 Mock | 参考现有数据边界写 fixture，不依赖其执行 |
| `setup_missing_styles` | 已配置 setup 可能漏掉入口样式导入（只读静态核对，"may be missing"） | 移除 `runtime.setup` 走自动重放，或在 setup 中补导入这些样式 |
| `impact_incomplete` | 影响分析部分降级 | `suggestions` 仍可用但可能不全；显式 `target` 打开不受影响 |
| `config_invalid` | 配置违反 schema/占位标记未清 | 按 hint 修配置 |
| `page_text_pending` | open 返回时尚无挂载后的页面文本观测（早于挂载信号的首帧文本不作页面文本） | `page_preview_status` 稍后读取最新观测；不是渲染失败的证据 |
| `cleanup_failed` | 资源回收对账失败 | `page_preview_stop { previewId, recover: true }` 按账本清理 |
| `preview_busy` | 会话 updating 中 | 等待落定后重试或刷新 |

## 6. 故障排查

- 预览 `busy`：`updating` 中并发请求被拒；inputs-changed 通知排队到更新落定，等 refresh/scenario 更新完成再操作。
- `cleanup_failed`：`page_preview_stop { previewId, recover: true }` 按账本重试回收；`residual` 列出无法核对归属的残留。
- 审批策略 `never` 且非完全访问会话：插件如实提示无法批准，Agent 不得绕过（§0.3 第 9 条）。
- 插件 `dataDir` 缺失/不可写：open 报 `config_invalid`；在 `cordis.patch.yml` 配 `dataDir` 为可写绝对路径。
- DSH 设置界面改写 `cordis.patch.yml` 会丢 page-preview 条目：重跑插件安装或手工补回 patch 行。
- 构建产物 `lib/` 过期（改了 src 未重build）：`npm run build` 后重启 DSH；`node scripts/pack-check.mjs` 可核产物齐备。
- 面板无建议/建议为空：`turn/end` 分析未运行或会话已释放（`suggestions` 字段缺失属正常）；改动不在任何配置应用根内时不产生候选。
- 意外失败排查：runtime_error 诊断的 hint 给出调试日志路径。Host 写 `<dataDir>/logs/host.jsonl`，Runner 写 `<dataDir>/logs/runner-<工作区 sha256 前 16 位>.jsonl`（单行 JSON，2MB 滚动单份 `.1`）。日志与诊断同一脱敏策略；写失败时 hint 如实说明日志不可用。
