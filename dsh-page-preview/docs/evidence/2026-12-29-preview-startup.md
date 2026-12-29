# Page Preview 启动与资源回收复验

2026-12-29，macOS 15.8.3 arm64，Node 24.13.1，DSH SDK 0.4.0-rc.1，Chrome 159.0.8154.113。对照组为 `dc15e21`，两组使用同一份锁定依赖，分别构建到独立目录。每组各跑 7 次，每次启动独立 Node 进程，轮换两组先后顺序，取中位数。未清系统文件缓存。

| 测量范围 | 对照 | 本次 | 耗时下降 |
| --- | ---: | ---: | ---: |
| 导入 Host 入口 | 212.28 ms | 43.94 ms | 79.3% |
| 导入 Runner 入口 | 197.36 ms | 46.07 ms | 76.7% |
| 500 个 TS 文件首次构建模块图 | 198.77 ms | 30.32 ms | 84.7% |
| 静态页首次 open 至 HTTP 取回 HTML | 288.21 ms | 151.50 ms | 47.4% |
| Vue 3 + Vite 首次 open 至收到挂载回报 | 848.29 ms | 820.53 ms | 3.3% |

## 计时与结论边界

- 入口分别对 `import('./lib/index.js')` 和 `import('./lib/runner/main.js')` 前后取 `performance.now()`，不含 Node 进程创建和 IPC 握手。Host、Runner 和静态运行时的初始导入不再加载 TypeScript。静态脚本仍需真实语法检查。
- 模块图为独立合成样本。在空目录生成 500 个相邻编号的 TS 模块，首个导出数字常量，后续各导入前一模块的常量并加上自己的编号。导入 Vue 的模块图实现后开始计时，首次 `buildModuleGraph` 返回后核对 500 个文件、499 条边、无断链且 `partial=false`。
- 静态页复用 [DSH Host 样本](../../tests/unit/dsh-host.test.mjs)，换用各自的编译产物。从首次调用工具开始，到经 HTTP 取回并核对原始 HTML 为止，包含 Runner 启动。未测浏览器绘制。
- Vue 复用 [延迟 setup 样本](../../tests/unit/open-pagetext-timing.test.mjs)，将 Host 相关导入切到各组的 lib。样本准备和 Chrome 启动均在计时前。样本准备已预热 Host 进程的解析器。跟随者收到 reachable 后用 Chrome 导航，计时到 open 返回并确认 mountSignal 为 observed。另核对真实 DOM 与停止结果。该小样本仍需启动构建器、编译并挂载，收益有限。
- 各行独立计时，不能相加。未测新版 DSH 原生桌面 UI、Windows 或 Linux 整机加载，未测业务仓库首屏。

## 复核发现

- 执行复核与进程启动并行会让被拒的预览先启动带项目环境变量的 Worker。恢复启动前复核，保留 boot 后、执行 handler 前和发布地址前的复核。见 [Worker 回归](../../tests/unit/vue-vite-runtime.test.ts)。
- 对账按预览关联进程、端口和临时目录。活跃进程的资源不可归档。进程归属不明时保留资源，显式恢复可归档记录。macOS 沿用旧账本的本地时区启动时间格式。实测直接改用 UTC 会让同一个 PID 的新旧记录相差 8 小时。见[账本回归](../../tests/unit/ledger.test.ts)。
- 未启用角色时场景名限制为 1–256 个字符，迁移方式见[配置参考](../config-reference.md#6-projectsscenariosname)。
- 在本机解包 npm tarball，复用锁定依赖，导入 181 个 lib JS 模块，验证 Client 工厂与 5 个 Remote 描述符。用解包结果重跑静态和 Vue 样本。未安装到产品，未发布。

## 验证输出

- `npm run typecheck` 执行 `tsc -p tsconfig.json --noEmit`，退出码 0。
- `npm test` 两批分别为 `tests 599 / pass 599 / fail 0 / skipped 0` 和 `tests 110 / pass 110 / fail 0 / skipped 0`。样本包括 Vue 3.4.27 和 React 18.3.1 搭配 Vite 5.2.12、Vue 2.6.14 搭配 CLI 4.5.19、Vue 2.7.16 搭配 CLI 5.0.9。
- `npm run build`、浏览器脚本语法检查、配置 Schema 一致性和 `node scripts/pack-check.mjs` 通过，打包清单为 `378 files, 1670.2 KiB`。
