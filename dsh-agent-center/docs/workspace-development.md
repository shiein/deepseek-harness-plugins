# Agent 工作台开发文档

> 目标读者：接手实现的 AI（Gemini）和 Aesc。
> 状态：方案已定，**代码尚未开始**。本文写于 2026-12-23，基于提交 `9711cbf` 和本机 DSH `0.3.0-rc.3`。
> 优先级：Aesc 当前的明确要求 > 本文 > 个人习惯。发现本文与代码或实测冲突时，先指出冲突，不要自行选一边。

文中的结论分三类，请保持这种区分：

- **已验证**：读过源码、跑过命令或测试。
- **推断**：由代码推出，没有在运行环境里复现。
- **待实测**：必须先做实验再依赖它。

## 目录

1. [目标与已定决策](#1-目标与已定决策)
2. [先修的 bug：切换后终端消失](#2-先修的-bug切换后终端消失)
3. [架构](#3-架构)
4. [接口约定](#4-接口约定)
5. [状态模型](#5-状态模型)
6. [页面布局与交互](#6-页面布局与交互)
7. [设计风格](#7-设计风格)
8. [终端渲染器](#8-终端渲染器)
9. [移除系统终端](#9-移除系统终端)
10. [开发规范](#10-开发规范)
11. [开发阶段与验收](#11-开发阶段与验收)
12. [DSH 事实速查](#12-dsh-事实速查)
13. [风险与未决事项](#13-风险与未决事项)

---

## 1. 目标与已定决策

把 Agent 中心的「系统终端 / 内置终端」统一为内置终端，并提供一个类似 herdr 的工作台：左侧是 Spaces 和 Agents 状态面板，右侧是自绘终端。

| # | 决策 | 来源 |
|---|---|---|
| D1 | 取消系统终端，只保留内置终端 | Aesc |
| D2 | 终端画面由自定义渲染器绘制 | Aesc |
| D3 | 从历史对话点「继续」直接进入工作台，不再弹选择框 | Aesc |
| D4 | 进入工作台时收起 DSH 左侧栏，离开时恢复 | Aesc |
| D5 | 支持在工作台直接新建 Agent 会话 | Aesc |
| D6 | 终端配色跟随 DSH 明暗，另提供「固定深色」选项 | Aesc 确认跟随，固定深色为附加选项 |
| D7 | **终端里的任务一直运行，直到用户手动关闭该终端、进程自己退出，或 DSH 退出** | Aesc |
| D8 | 状态优先读 OSC 7501，不根据屏幕文字猜测 | 方案 |

**首版不做**：分屏、远程机器、DSH 退出后仍存活的后台守护进程、任意命令或普通 shell 终端。

## 2. 先修的 bug：切换后终端消失

现象（Aesc 报告）：终端正在跑任务，来回切换界面后内容没了。

结论：**是 bug，而且不只是画面丢失，进程也被结束了。** 它由提交 `4557c9e` 引入，违反 D7。

### 2.1 原因

| 触发方式 | 结果 | 依据 |
|---|---|---|
| 从 Agent 中心切到对话页或其他插件面板 | 进程被结束 | 已验证代码链路，未在 DSH 中录制复现。DSH 主栏只渲染当前面板，`AgentCenterPage` 被卸载，终端组件的清理函数发送 `close`（`features/history/terminal-client.js:127`），Host 随即 `terminate()` |
| 刷新页面 | 终端列表丢失，进程残留，约 5 分钟后被回收 | 推断。列表只存在 React state 中（`client-shell.js` 的 `terminals`），Host 没有列出终端的接口 |
| 电脑睡眠超过 5 分钟后唤醒 | 可能被误回收 | 推断。租约按 `Date.now()` 计算（`features/history/host/embedded-terminal.js:8,148`），唤醒后回收可能先于前端轮询 |

在 Agent 中心内部切换页签（资产 / 用量 / 历史 / 终端）时，终端组件只是隐藏，不会卸载。如果这种情况也丢内容，说明还有另一个问题，需要单独复现。

### 2.2 根因

终端的生命周期绑定在浏览器组件上。正确的归属是 Host：**界面只是连接到终端，断开连接不等于关闭终端。**

### 2.3 止血修复（阶段 1a，先单独提交）

不依赖新界面，也不依赖 SSE：

1. 组件卸载时只停止轮询、释放 xterm，不再发送 `close`。只有用户点「关闭终端」才发送。
2. 删除租约回收（`LEASE_MS`、`#reap`、`#timer`）。
3. Host 保存每个终端的 `sessionId`、标题和项目路径，并提供 `list`。
4. `AgentCenterPage` 挂载时先调用 `list` 恢复页签，再从 `offset: 0` 读取保留的输出重建画面。
5. 同一 `sessionId` 已在运行时，由 Host 返回已有终端，不再启动第二个进程。并发的两次请求也只能启动一个。

已知局限：只保留最近 512 KB 原始输出（`MAX_OUTPUT`），全屏程序重放后画面可能错位。阶段 1b 的屏幕快照解决这个问题。

必须有的回归测试：

- 卸载组件后没有发送 `close`，进程仍在运行，重新挂载后能看到之前的输出。
- 模拟时间前进 1 小时且没有任何请求，终端仍在运行。
- 点击关闭会调用一次 `terminate()`；插件停用时全部释放。

## 3. 架构

```
浏览器                                        Host（DSH 进程内）
┌──────────────────────────┐                 ┌──────────────────────────────────┐
│ AgentCenterPage          │                 │ features/workspace/index.js 路由 │
│  ├ 管理页：资产/用量/历史 │                 │            │                     │
│  └ 工作台                │   SSE（下行）   │   TerminalRegistry               │
│     ├ WorkspaceSidebar   │ ◄────────────── │    ├ TerminalSession × N         │
│     ├ TerminalTabs       │   POST（上行）  │    │   ├ PTY（ctx.subprocess）    │
│     └ TerminalView       │ ──────────────► │    │   ├ 无界面 xterm（屏幕）     │
│        ├ xterm.js（输入）│                 │    │   └ StatusTracker           │
│        └ Canvas（绘制）  │                 │    └ 订阅者（每个窗口一个）       │
└──────────────────────────┘                 └──────────────────────────────────┘
```

### 3.1 职责

| 模块 | 负责 | 不负责 |
|---|---|---|
| `TerminalRegistry` | 创建、查找、关闭、去重、数量上限、广播 | 解析输出 |
| `TerminalSession` | 一个 PTY、它的屏幕、输出序号、尺寸 | HTTP |
| `StatusTracker` | 把 OSC 7501、退出码和已读标记变成一个状态 | 界面文案 |
| 工作台客户端 | 布局、显示、输入 | **决定终端何时结束** |
| 渲染器 | 把 xterm 缓冲区画到 Canvas | 解析转义序列、编码按键 |

### 3.2 目录

```
dsh-agent-center/
├── client-shell.js                     # 管理页与工作台的切换，删除顶部终端页签
├── build.mjs                           # 增加工作台客户端和 Host 端 xterm 的打包
├── features/
│   ├── history/                        # 只保留历史浏览；launch.js 只剩启动计划
│   └── workspace/                      # 新增
│       ├── index.js                    # 路由与生命周期
│       ├── client.js                   # 工作台页面
│       ├── terminal-view.js            # xterm 接入、输入、连接
│       ├── terminal-renderer.js        # Canvas 绘制
│       ├── terminal-theme.js           # 明暗配色与状态颜色
│       ├── host/
│       │   ├── registry.js
│       │   ├── session.js
│       │   ├── status.js
│       │   ├── launch-command.js       # 从 embedded-terminal.js 迁入 terminalCommand、terminalSize
│       │   └── loopback.js             # 由 sync-shared.mjs 生成，不手改
│       └── test/
└── generated/                          # 构建产物，不入库
```

历史功能和工作台功能需要共用扫描快照（查 `sessionId`、Agent 列表和项目列表）。在 `index.js` 里由 `applyHistory` 返回一个只读的查询对象，再传给 `applyWorkspace`。不要重复扫描，也不要让工作台自己去读 `last-scan.json`。

### 3.3 传输选型

采用 **SSE 下行 + POST 上行**，不用 WebSocket：

- 能沿用 `shared/host/loopback.js` 的本机校验。
- 不需要新增 `ws` 依赖。
- 桌面版把页面请求经 Electron 转发到 Host，响应体以流的形式传回（已验证 `forwardWebRequest` 源码：`signal: request.signal` 透传至 `fetch`，`response.body` 直接流式返回）。DSH 的 gzip 会跳过 `text/event-stream`（已验证）。
- 端到端实测（DSH `0.3.0-rc.3` `web` profile，阶段 0 S1）：150 ms 间隔的 SSE 事件逐块送达（实测间隔 `152 / 152 / 150 ms`），`EventSource.close()` 后 Host 立即触发 `req.on('close')`（`disconnects = 1`）。Electron 桌面壳窗口内实测留待真机手测。

每个窗口只建一条 SSE，同时承载所有终端的状态和当前终端的输出。浏览器对同一来源的 HTTP/1.1 连接数有限，不要按终端各开一条。

### 3.4 屏幕保存与恢复

- Host 用 `@xterm/headless@6.0.0` 解析输出，用 `@xterm/addon-serialize@0.14.0` 生成快照。这是 DSH 0.3.0 自带的版本组合，与前端 `@xterm/xterm@6.0.0` 一致。
- 两个包加入 `devDependencies`，由 `build.mjs` 打包成 `generated/host-vt.js`，并加入 `package.json` 的 `files`。不能依赖 DSH 内部的 `node_modules`。
- 回滚行数先沿用现值 2000。
- xterm 的 `write` 是异步的。**快照必须在此前的输出全部解析完之后生成**，序号也以解析完成为准，否则会丢字或重复。
- 前端只为当前显示的终端保留一个 xterm 实例。切换终端时重置，再写入新快照。

### 3.5 终端查询由谁应答

程序会向终端提问（设备属性、光标位置、背景色等）。前端和 Host 各有一个 xterm，如果都应答，程序会收到两份回复，表现为输入框里出现乱码。

规则：**只有 Host 应答。** 这样用户切到别的页面时，程序也不会因为等不到回复而卡住。

- Host 把无界面 xterm 的 `onData` 写回 PTY。
- 前端通过 `parser.registerCsiHandler`、`registerDcsHandler`、`registerOscHandler` 拦截查询类序列并返回 `true`，不产生回复。至少覆盖 DA1、DA2、DSR、DECRQM、XTVERSION、DECRQSS，以及 OSC 4/10/11/12 的 `?` 查询。
- 无界面 xterm 不知道主题颜色。前端在连接和主题变化时上报背景色、前景色和光标色，Host 自己应答 OSC 10/11/12 查询。Agent 会据此选择深色或浅色方案，不能省略。
- OSC 7501 的 `?` 查询由 `StatusTracker` 应答。

用「双份回复」测试证明这一点：发送 `ESC[c`，PTY 只收到一份回复；没有任何前端连接时也能收到。

## 4. 接口约定

所有路由挂在 `/api/dsh-agent-workspace/` 下，统一要求：

- 使用 `isLoopbackRequest(request, { checkReferer: true })`；POST 必须是 `application/json`。
- 失败返回 `{ ok: false, error, code? }`，成功返回 `{ ok: true, ... }`。
- `/health` 加入 `index.js` 的 `FEATURE_HEALTH_ROUTES`，返回字段与现有三个功能一致。

### 4.1 路由

| 方法与路径 | 请求 | 返回 |
|---|---|---|
| `GET /health` | – | `plugin`、`feature: 'workspace'`、`version`、终端数量 |
| `GET /events?client=<uuid>` | – | SSE，见 4.2 |
| `POST /attach` | `{ client, id \| null, cols, rows, colors }` | `{}`，随后 SSE 推送 `snapshot` |
| `POST /resume` | `{ sessionId, cols, rows }` | `{ id, reused }` |
| `POST /create` | `{ agentId, projectPath, cols, rows }` | `{ id }` |
| `POST /input` | `{ id, data }`，`data` ≤ 64 KiB | `{}` |
| `POST /resize` | `{ client, id, cols, rows }` | `{}` |
| `POST /colors` | `{ client, background, foreground, cursor }` | `{}` |
| `POST /seen` | `{ id, revision }` | `{}` |
| `POST /rename` | `{ id, title }`，1 至 80 字符 | `{}` |
| `POST /close` | `{ id }` | `{}`，重复关闭也成功 |

### 4.2 SSE 事件

```
event: roster      # 连接后立即发送，之后每次变化都发送完整列表
data: { "terminals": [TerminalInfo], "limit": 8 }

event: snapshot    # attach 成功，或订阅者落后需要重建时
data: { "id", "seq", "cols", "rows", "screen" }

event: output
data: { "id", "seq", "data" }
```

- `seq` 单调递增。前端发现断号就重新 `attach`，不要尝试拼补。
- 状态变化合并后再发送，最多约每 100 ms 一次，防止程序刷状态造成风暴。`output` 每 8 至 16 ms 合并一批。
- 每 15 秒发送一行注释作为心跳。
- 单个订阅者积压超过 2 MiB 时，丢弃它的待发输出，等可写后重发快照。**慢窗口不能拖慢 PTY，也不能影响其他窗口。**
- SSE 断开只移除订阅者，不影响终端。

### 4.3 TerminalInfo

```js
{
  id, sessionId,            // 新建会话在识别出原生会话前，sessionId 为 null
  agentId, agentName,
  projectPath, projectName,
  title,                    // 用户改名 > 历史会话标题 > Agent 名称
  process: 'starting' | 'running' | 'exited',
  exitCode, startedAt, exitedAt,
  status: { state, kind, message, progress, since, revision, source },
  notified,                 // 收到 BEL、OSC 9 或 OSC 777，且用户还没看
}
```

### 4.4 启动限制

延续现有原则：**请求里不能传入命令。**

- `/resume` 只执行 `buildLaunchPlan` 根据已扫描会话生成的计划。
- `/create` 的 `agentId` 必须来自当前快照，且 `resume.kind === 'cli'`。只运行该 Agent 的可执行文件，不带参数。
- `/create` 的 `projectPath` 必须在已打开项目或扫描到的项目中，用 `comparablePath` 比较，并确认目录存在。
- 项目目录不存在时返回 `code: 'cwdMissing'`，不得换到其他目录执行。
- 运行中的终端上限为 8（沿用 `MAX_TERMINALS`）。已退出的不计入上限，最多保留最近 20 个。
- 沿用 `terminalCommand` 的参数隔离：POSIX 使用位置参数，Windows 使用环境变量。不要改成拼接字符串。

命令找不到时，登录 shell 以 127 退出。界面显示「找不到命令 `codex`，请先安装或检查 PATH」。不要仅凭 `resolveExecutable` 返回空就拒绝启动，因为用户的 `~/.zshrc` 可能提供了路径。

## 5. 状态模型

### 5.1 显示状态

| 状态 | 文案 | 图形 | 条件 | 排序 |
|---|---|---|---|---|
| `blocked` | 待操作 | 半圆 | OSC 7501 `blocked` | 1 |
| `error` | 出错 | 叉 | OSC 7501 `error`，或异常退出 | 2 |
| `done` | 已完成 | 勾 | OSC 7501 `done`，且用户还没看 | 3 |
| `working` | 进行中 | 实心圆 | OSC 7501 `working` | 4 |
| `starting` | 启动中 | 虚线圆 | 进程尚未就绪 | 5 |
| `unknown` | 未上报 | 短横线 | 进程在运行，但没有任何状态报告 | 6 |
| `idle` | 空闲 | 空心圆 | OSC 7501 `idle`，或 `done` 已看过 | 7 |
| `exited` | 已退出 | 空心方块 | 退出码 0，或用户中断（130） | 8 |

`blocked` 的 `kind` 决定副文案：`permission` 等待授权、`question` 等待回答、`auth` 等待登录。

**没有证据就显示「未上报」。** 不要用「有输出就算进行中」「安静几秒就算完成」之类的规则。收到 BEL、OSC 9 或 OSC 777 时只加一个通知点，不改变状态。

### 5.2 OSC 7501 规则

规范：<https://www.superlogical.com/rex/docs/build/program-status>。实现要点：

- 用 `parser.registerOscHandler(7501, …)` 接收，不要用正则扫描原始输出，因为序列可能被拆到两个数据块里。
- 应答查询：`ESC ] 7501 ; ?:states=idle,working,done,blocked,error:kinds=permission,question,auth ESC \`。
- 每次上报**完整替换**同 `id` 的记录。未知键忽略；没有 `state` 或 `state` 无法识别时忽略整条。
- `clear` 删除该 `id` 及其下级；没有 `id` 时清空全部。
- 进程退出时删除 `working` 和 `blocked`，保留 `done` 和 `error`。
- 终端完全重置（`ESC c`）时清空所有记录。
- 多条记录并存时，按 `blocked > error > working > done > idle` 取一个作为终端状态。
- 限制：整条 4096 字节，`msg` 解码后 2048 字节，`title` 192 字节，`app` 和 `id` 每段 32 字符，记录最多 256 条。超限整条丢弃。
- `msg` 和 `title` 是不可信输入。含控制字符就整条丢弃，显示时按纯文本处理，并去掉文字方向控制符。

### 5.3 已读与清除

- `done` 在用户看到它之后变为 `idle`。「看到」指：该终端正在显示，且窗口处于前台并持有焦点。
- `/seen` 必须携带 `revision`。只有与当前版本一致才生效，避免清掉刚到的新状态。
- `error` 不因查看而消失，直到 Agent 上报新状态，或用户在该终端按下回车。

### 5.4 各 CLI 的情况

2026-12-23 检查结果（Grok 与 Devin 已在真实 PTY 中实测；其余保持静态检查）：

| Agent | 证据 | 结论 |
|---|---|---|
| Pi | `program-status-reporter.js` 完整实现 `working/blocked/done/error/idle` | 预期可用（未实测） |
| Devin 3000.18.2 | **已实测（S4）**：查询 `DA1`/`CPR`/`OSC 10`/`OSC 11`，直接上报 `state=idle:app=devin` → `working`（`Thinking`/`Typing`）→ `done`（`Devin finished`），`msg` 为标准 Base64 | **已验证可用** |
| Grok 1.0.112 | **已实测（S4）**：先发送 `OSC 7501 ; ?` 探测，收到应答后上报 `blocked`（`kind=permission`，`Trust this folder?`）→ `idle` → `working`（`Waiting for response…`/`Thinking`/`Responding`）→ `done`（`Turn complete in 5.9s.`），`msg` 为标准 Base64 | **已验证可用** |
| Claude Code 2.1.325 | 有 `OSC 7501 ; ?` 探测代码 | 未实测 |
| OpenCode 2.0.32 | 没有找到相关上下文 | 先显示「未上报」 |
| Codex | 在 PATH 和常用目录中没有找到 CLI | 无法检查 |

如果 Claude Code 或 OpenCode 不上报，先把实测结果告诉 Aesc。**不要自行修改用户的 `~/.claude/settings.json` 或其他 Agent 配置来安装 hook。**

### 5.5 Space 汇总

- 一个 Space 对应一个规范化后的项目路径，用 `comparablePath` 判断是否相同。
- Space 状态取其终端中排序最靠前的一个，数量显示未退出的终端数。
- 有终端的项目排在前面，按最近活动排序；其余已打开项目折叠在「其他项目」中。
- 同名目录要显示上级目录加以区分。

## 6. 页面布局与交互

### 6.1 布局

```
┌──────────────────────┬──────────────────────────────────────────────┐
│ ← Agent 中心      ⟨  │ order-api   [● 修复登录] [◐ 补测试] [+]   ⋯  │  44px
├──────────────────────┼──────────────────────────────────────────────┤
│ Spaces            +  │                                              │
│ ▌order-api      ◐ 2  │                                              │
│  web-admin      ● 1  │                                              │
│  data-sync      ✕ 1  │                 终端画面                     │
├──────────────────────┤                                              │
│ Agents     全部/当前 │                                              │
│ ◐ 补测试     待操作  │                                              │
│   Claude · 等待授权  │                                              │
│ ✕ 同步脚本   出错    │                                              │
│   Pi · 退出码 1      │                                              │
│ ● 修复登录   进行中  │                                              │
│   Devin · 3 分钟     ├──────────────────────────────────────────────┤
│ ✓ 重构表单   已完成  │ ◐ 等待授权：运行 npm test      ~/work/order  │  28px
└──────────────────────┴──────────────────────────────────────────────┘
        260px
```

| 区域 | 规格 |
|---|---|
| 侧栏 | 默认 260px，拖动范围 220 至 360px，宽度存 `localStorage` |
| 侧栏窄条 | 48px，只显示状态图形，悬停显示标题和状态 |
| Spaces / Agents | 各自滚动。Spaces 最高占侧栏的 40% |
| Space 行 | 高 32px，单行 |
| Agent 行 | 高 48px，两行：标题和状态；Agent 名称和说明 |
| 顶栏 | 44px，左侧为 Space 名称，中间为该 Space 的终端页签 |
| 状态栏 | 28px，显示状态说明、项目路径 |
| 终端内边距 | 上下 12px，左右 16px |

断点按**面板宽度**判断，不按窗口宽度（与现有插件一致，见提交 `33e4324`）：

- ≥ 960px：完整布局。
- 720 至 959px：侧栏默认收成窄条。
- < 720px：侧栏变为抽屉，由顶栏按钮打开，选择 Agent 后自动关闭。

### 6.2 进入和离开

| 操作 | 结果 |
|---|---|
| 历史对话中点「继续」 | 启动或复用终端，进入工作台并选中它 |
| 管理页顶栏的「2 进行中 · 1 待操作」 | 进入工作台，选中最需要处理的终端 |
| 点「← Agent 中心」 | 回到之前的管理页签，**终端继续运行** |
| 切到 DSH 对话后再回来 | 回到离开时的页面和终端 |
| 刷新页面 | 从 `roster` 恢复列表，选中上次的终端 |

「上次的页面和终端」存在模块级变量和 `sessionStorage` 中，不能只放在组件 state 里，因为组件会被 DSH 卸载。

### 6.3 收起 DSH 左侧栏

DSH 只提供 `ctx.layout.toggleSidebar()`，没有「设为收起」，也没有读取接口。按下面的方式实现：

1. 进入工作台时，查找带 `data-sidebar-collapsed` 属性的外层框架，判断是否已收起。
2. 未收起才调用 `toggleSidebar()`，并记录「由我们收起」。
3. 离开工作台或组件卸载时，仅当有这个记录，且侧栏仍为收起状态，才恢复。
4. 用户在工作台中手动展开侧栏后，清除记录，不再干预。
5. 找不到框架或 `ctx.layout` 时不操作，保留正常布局，并输出一次 `console.warn`。

需要在客户端 `inject` 中加入 `layout`。副作用：重新展开后宽度回到 280px，这是 DSH 的行为。

macOS 收起侧栏后，左上角会有红绿灯按钮和 DSH 的浮动按钮。工作台顶栏必须使用 `--dsh-frame-leading-clearance` 让出左侧空间，用 `--dsh-frame-top-clearance` 核对顶部区域。

### 6.4 新建会话

点 `+` 打开弹窗，依次选择项目和 Agent：

- 项目默认为当前 Space，可从已打开项目中选择，或打开新目录（复用 `actions.pickDirectory` 和 `/projects/open`）。
- Agent 只列出支持命令行的。未检测到可执行文件的标注「未检测到」，仍可尝试。
- 主按钮文案为「启动 Claude Code」，随选择变化。

### 6.5 关闭

- 状态为进行中、待操作、启动中或未上报时，关闭前确认：「关闭后，正在运行的任务会停止。」主按钮为「停止并关闭」，默认焦点在「取消」。
- 空闲、已完成、已退出的终端直接关闭。空闲的 Agent 会话可从历史中继续。
- 关闭失败时保留该条目，显示原因和「重试」。

### 6.6 键盘与无障碍

| 按键 | 作用 |
|---|---|
| `⌘C` | 有选区时复制；没有选区时不拦截 |
| `⌘V` | 粘贴，遵守括号粘贴模式 |
| `⌘⇧[` / `⌘⇧]` | 上一个 / 下一个终端 |
| `⌘⇧U` | 跳到下一个待操作或出错的 Agent |
| `Ctrl+C`、`Esc`、`Tab` | **始终交给终端** |

- 实现前先检查与 DSH 快捷键是否冲突。Windows 使用 `Ctrl+Shift` 组合。
- 终端会占用 Tab 键，因此需要一个离开终端的方式：`⌘⇧E` 把焦点移到侧栏。
- 侧栏列表支持上下键、Home、End 和 Enter。页签沿用现有 `role="tablist"` 的键盘行为。
- 状态图形必须有文字或 `aria-label`。状态变化用 `aria-live="polite"` 播报，只播报「待操作」和「出错」。

### 6.7 空状态与错误

| 场景 | 文案 | 操作 |
|---|---|---|
| 没有终端 | 还没有运行中的 Agent | 新建会话、从历史继续 |
| 连接中断 | 连接已中断，任务仍在运行。正在重连… | 自动重连，超过 10 秒显示「立即重连」 |
| 终端已退出 | 已退出，退出码 1 | 继续会话、关闭 |
| 达到上限 | 最多同时运行 8 个终端，请先关闭一个 | 列出可关闭的终端 |
| 项目目录不存在 | 项目目录不存在：`<路径>` | 关闭 |

Host 已重启时，不能显示「任务仍在运行」。用 `roster` 判断：重连后找不到原终端，就显示「DSH 已重启，此终端已结束」，并提供「继续会话」。

## 7. 设计风格

### 7.1 方向

这是开发者长时间盯着看的工具。画面应安静、紧凑，**唯一醒目的内容是需要用户处理的 Agent**。

- 用间距和对齐建立层次，少用边框和卡片。
- 状态色只用在状态图形上，不给整行铺底色。
- 终端与面板使用同一底色，像页面的一部分，而不是嵌进去的黑盒子。

**不要出现**：渐变、发光、毛玻璃、脉冲动画、彩色圆角标签、emoji、全大写加宽字距的标题、左侧彩色粗边卡片、macOS 三色圆点装饰、大面积阴影。

### 7.2 颜色

界面颜色只用 DSH 变量。以下字面颜色集中写在 `terminal-theme.js`，是仅有的例外。

| 用途 | 变量 |
|---|---|
| 工作台与终端背景 | `--dsw-alias-bg-base` |
| 侧栏背景 | `--dsw-alias-bg-layer-1` |
| 分隔线 | `--dsw-alias-border-l1` |
| 主文字 / 次文字 | `--dsw-alias-label-primary` / `--dsw-alias-label-secondary` |
| 悬停 / 选中 | `--dsw-alias-interactive-bg-hover` / `--dsw-alias-interactive-bg-active` |
| 焦点 | `--dsw-alias-state-business-primary` |

浅色模式下，DSH 的 `--dsw-alias-state-warn-primary`（`#f59e0b`）和 `--dsw-alias-state-success-primary`（`#22c55e`）对白底的对比度不足 3:1，小图形看不清。状态图形改用下面的颜色：

| 状态 | 浅色 | 深色 |
|---|---|---|
| 待操作 | `#8a6100` | `#e3b965` |
| 出错 | `#c4322b` | `#f2777a` |
| 已完成 | `#1a7f4b` | `#7ccf97` |
| 进行中 | `#2f62d9` | `#7fa7f7` |
| 其他 | `--dsw-alias-label-tertiary` | 同左 |

### 7.3 终端配色

括号内是对背景的对比度，按 WCAG 公式计算。浅色背景 `#ffffff`，深色背景 `#151517`。

| ANSI | 浅色 | 深色 |
|---|---|---|
| 0 black | `#24292f` (14.65) | `#5c6370` (3.02) |
| 1 red | `#c4322b` (5.47) | `#f2777a` (6.68) |
| 2 green | `#1a7f4b` (5.02) | `#7ccf97` (9.75) |
| 3 yellow | `#8a6100` (5.54) | `#e3b965` (9.89) |
| 4 blue | `#2f62d9` (5.43) | `#7fa7f7` (7.62) |
| 5 magenta | `#8b46c4` (5.57) | `#c79bf2` (8.16) |
| 6 cyan | `#0f7685` (5.32) | `#6cc7d3` (9.33) |
| 7 white | `#6a7280` (4.85) | `#c9ced8` (11.55) |
| 8 bright black | `#59616e` (6.25) | `#8b93a1` (5.89) |
| 9 bright red | `#a8231d` (7.18) | `#ff9a9c` (8.99) |
| 10 bright green | `#136a3d` (6.65) | `#9be3b2` (12.18) |
| 11 bright yellow | `#734f00` (7.38) | `#f2cf87` (12.20) |
| 12 bright blue | `#1f4fbd` (7.21) | `#a3c1ff` (10.10) |
| 13 bright magenta | `#7434ab` (7.44) | `#dab8fa` (10.61) |
| 14 bright cyan | `#0a6170` (7.10) | `#93dde6` (11.92) |
| 15 bright white | `#3d4450` (9.81) | `#f1f3f7` (16.42) |

- 前景、背景和光标取 DSH 当前变量的计算值，不写死。用户可能装有主题插件，因此主题变化时要重新读取。
- 「固定深色」只影响终端区域，背景为 `#151517`，前景为 `#f1f3f7`。
- 程序通过 OSC 4/10/11/12 修改的颜色优先于主题，收到重置序列后恢复主题。

### 7.4 字体与尺寸

- 界面使用 `--dsw-font-family`。标题 13px / 600，正文 13px / 400，次要信息 12px，不使用更小的字号。
- 终端字号取 `--dsh-terminal-font-size`，缺省 13px。字体把 DSH 的终端字体设置放在最前，后接 `ui-monospace, "SF Mono", Menlo, Consolas, "PingFang SC", "Microsoft YaHei", monospace`。
- 终端行高 1.35，字距 0。时长和数量使用 `font-variant-numeric: tabular-nums`。
- 间距只用 4、8、12、16、24px。圆角：行和按钮 6px，弹窗 10px。

### 7.5 图形与动效

- 图标用内联 SVG，`viewBox="0 0 16 16"`，线宽 1.5，`currentColor`。沿用 `statusPaths` 的写法。
- 八种状态靠**形状**就能区分，颜色只是辅助。
- 「进行中」不做循环动画。多个 Agent 同时工作时，一片闪动会干扰终端阅读。
- 动效只用于抽屉、弹窗和侧栏收起，使用 `shared/client/ui-kit.js` 的时长和缓动。切换终端没有过渡。
- 遵守 `prefers-reduced-motion`。

### 7.6 文案

- 简体中文，中英文两套字典键值一致。
- 按钮写动作：「继续会话」「停止并关闭」，不写「确定」。
- 错误说明发生了什么和下一步，不写「出错了，请重试」。
- 产品名称保持原文：Claude Code、OpenCode。

## 8. 终端渲染器

### 8.1 做法

保留 xterm.js 负责协议解析、缓冲区、键盘编码、鼠标上报和中文输入法。隐藏它的文字层，由自己的 Canvas 绘制画面。**只使用公开 API。**

不要从零写终端内核，也不要访问 `terminal._core`。

| 需要的数据 | 公开 API |
|---|---|
| 单元格内容、颜色、样式、宽度 | `buffer.active.getLine().getCell()` |
| 重绘范围 | `onRender({ start, end })` |
| 滚动 | `onScroll`、`buffer.active.viewportY` |
| 选区 | `onSelectionChange`、`getSelectionPosition()` |
| 光标 | `onCursorMove`、`buffer.active.cursorX/cursorY` |
| 链接 | `registerLinkProvider` |

可行性要点（**已实测，阶段 0 S2 全部成立**）：

- 隐藏 `.xterm-rows` 和 `.xterm-selection`（`opacity: 0`）后，`onRender` 正常触发，真实鼠标拖选产生准确列坐标（10 列拖选宽度 `78.…px ≈ 10 × 7.832px`）。
- 单元格尺寸由 `.xterm-screen` 的实际尺寸除以列数和行数得到（实测 `744/95 = 7.832px`、`420/21 = 20px`），与 Canvas 字形对齐。
- xterm 内置的隐藏渲染开销可接受：10 万行突发输出耗时 `82 ms`（`buffer.active.length = 2021`）。

任何一项不成立就停下来告诉 Aesc。备选是 xterm 自带渲染加 7.3 的完整主题，**不要自行切换到备选方案**。

### 8.2 接口

```js
createTerminalRenderer({ terminal, host, theme }) → {
  setTheme(theme), setFocused(focused), refresh(), dispose()
}
```

渲染器只依赖这个接口，不接触网络、状态和 React。

### 8.3 绘制要求

绘制顺序：背景 → 选区 → 文字 → 下划线和删除线 → 光标。

- 按 `devicePixelRatio` 缩放。窗口移到另一块屏幕后要重新计算。
- 每帧最多绘制一次，只重绘变化的行，滚动和尺寸变化时全部重绘。
- 支持粗体、暗淡、斜体、反色、隐藏、删除线，以及单线、双线、波浪、点状和虚线下划线（公开 API 无法取得的样式按单线绘制，并记录在限制中）。
- 支持 16 色、256 色和真彩色。
- 普通文字与其单元格背景的对比度低于 4.5:1 时调整前景色，结果要缓存。边框和色块字符不调整。
- 中文、全角和 emoji 占两格，按两格宽度裁剪，不得挤压后面的字符。组合字符要与基字一起绘制。
- 边框字符（U+2500–257F）和色块字符（U+2580–259F）用几何图形绘制，行与行之间不能有缝。
- 光标支持方块、竖线、下划线。失去焦点时显示空心框。
- 输入法候选窗口跟随光标，组字过程可见。
- 滚动条宽 6px，仅在悬停或滚动时显示，可拖动。用户向上翻看时，新输出不能把画面拉回底部，并显示「回到底部」按钮。
- 链接在按住 `⌘` 悬停时显示下划线，点击后打开。只允许 `http` 和 `https`。
- 远端内容写入剪贴板（OSC 52）默认忽略。

### 8.4 性能目标

以下是验收目标，不是现状：

- 输入回显：Host 收到输出到画面更新，p95 ≤ 50 ms。
- 输出 10 万行时，页面仍可操作，内存不持续增长。
- 切换到有 2000 行历史的终端，200 ms 内可见画面。
- 工作台隐藏时停止绘制。

## 9. 移除系统终端

在阶段 1b 完成。提交说明中写明这是行为变更。

| 位置 | 处理 |
|---|---|
| `features/history/client.js`：`TerminalChoice`（1378 行起）、`chooseTerminal`（2591 行起）、`terminalChoice` 状态 | 删除，`continueSession` 直接调用工作台 |
| 同文件：`launch.choose`、`launch.system`、`launch.embedded`、`launch.launched` 中英文文案，以及 `.ah-terminal-choice` 样式 | 删除 |
| `features/history/host/launch.js`：`launchInTerminal`、`posixResumeScript`、`windowsLaunchLine`、`windowsResumeScript`、`windowsTerminalArgs`、`findWindowsTerminal`、`launcherResult`、`pruneOldScripts` 及只被它们使用的工具函数 | 删除 |
| 同文件：`buildLaunchPlan`、`resolveExecutable`、`cmdQuote`、`resumeDirectory`、`copyableCommand` | **保留** |
| `features/history/host/embedded-terminal.js`、`terminal-client.js` | 迁移到 `features/workspace/` 后删除 |
| `/api/dsh-agent-history/launch` | 只保留 `dryRun`（复制命令）和 DSH 会话。`terminal: 'system'` 或省略 `terminal` 的启动请求返回 400，说明系统终端已移除 |
| `/api/dsh-agent-history/terminal` | 删除 |
| `terminalApp` 配置 | 删除。配置中仍存在时输出一次警告，不报错 |
| `launch.test.mjs`、`host-security.test.mjs` | 删除系统终端的用例。**目录不存在、参数转义和注入防护的用例要迁移到新路径，不能直接删** |
| 两份 README | 更新说明和配置示例 |

- 「复制命令」保留，用户仍可粘贴到自己的终端中使用。
- DSH 自己的会话仍在 DSH 对话页打开，不进入工作台。
- `~/.dsh/agent-history/launch/` 中的旧脚本不自动删除，在 README 中说明可手动清理。

## 10. 开发规范

### 10.1 工作区现状

- 当前有 Aesc 未提交的改动：`README.md`、`dsh-business-flow/`，以及 `dsh-data-masking/`、`dsh-maintenance-backup/` 的删除。**不要还原、暂存或提交这些改动。** 只用明确路径执行 `git add`，不用 `git add -A` 或 `git add .`。
- `npm test` 目前会失败：`scripts/sync-shared.mjs` 仍要读取已删除的 `dsh-data-masking/client.js`。先问 Aesc 删除是否有意；如果是，再从 `TARGETS` 和 `CLIENT_TARGETS` 中移除它。
- 跳过同步检查直接运行测试，基线为 122 项全部通过：

  ```bash
  cd dsh-agent-center
  node --test test/*.test.mjs features/*/test/*.test.mjs
  ```

- 插件以 `link:` 方式安装，DSH 直接运行仓库中的代码。`npm run build` 后刷新页面，就会影响 Aesc 正在使用的 DSH。
- **停用、重载插件或重启 DSH 会结束所有终端里的任务。操作前必须先问 Aesc。**

### 10.2 代码

- 纯 JavaScript ESM，2 空格缩进，单引号，使用分号。跟随周围代码的写法。
- 客户端没有 JSX，使用 `const h = React.createElement`。只能 `require('react')`，不能导入 DSH 的客户端包。
- `build.mjs` 用 `factory.toString()` 嵌入客户端代码，所以**每个客户端工厂函数必须自包含**：不能引用模块顶层的变量、常量或 import。依赖通过参数传入。
- 新的客户端文件要加入 `build.mjs`。`bundle.test.mjs` 把插件复制到隔离目录中测试，新增的 Host 文件和 `generated/host-vt.js` 也要能在那里加载。
- 每个插件目录独立安装，不能引用目录以外的代码。共享代码改 `shared/` 下的源文件，再运行 `node scripts/sync-shared.mjs`，不要改带 `GENERATED` 标记的副本。`features/workspace` 要加入 `loopback.js` 和 `ui-kit.js` 的同步目标。
- CSS 类名使用 `dacw-` 前缀，选择器限定在工作台根节点内。不写 `document.body`。
- 所有路由、监听器、定时器和子进程都通过 `ctx.effect` 或组件 effect 注册，并能完整释放。
- 除本文列出的两个 xterm 包，新增依赖前先问 Aesc。版本写精确值。

### 10.3 错误与安全

- 不吞异常，不静默降级。被动降级必须能在界面或日志中看到。
- 终端输出、标题、路径和状态消息都是不可信输入，只作为文本渲染，禁止 `innerHTML`。
- 日志不记录终端输入、输出、环境变量和完整命令参数。
- 不放宽本机回环校验，不监听新端口。
- 不读取或修改各 Agent 的凭据和配置。

### 10.4 测试

- 修 bug 先写能失败的测试，再修复。
- Host 用假的 `subprocess.spawnTerminal` 测试，写法参考 `features/history/test/embedded-terminal.test.mjs`。
- 协议测试必须包含：序列被拆成两块、UTF-8 字符被拆开、超限、非法 base64、未知键。
- 测试不得启动真实 Agent，不得读取真实的 `~/.dsh`。使用临时目录。
- 渲染器的颜色计算、边框几何和单元格布局写成纯函数单独测试。画面效果需要截图人工核对。

### 10.5 提交与交付

- 提交信息用英文，说明原因，参考现有 `git log`。一个阶段至少一个提交，不混入无关改动。
- **不推送、不发布、不重启 DSH，除非 Aesc 明确同意。**
- 每个阶段交付时按以下格式汇报：

  ```
  结论：完成了什么，能否使用
  改动：文件与行为变化
  已验证：命令与实际结果；在 DSH 中操作过什么
  未验证：没有测到的平台、Agent 或场景
  风险与回滚：需要回退哪些提交
  ```

- 没有实际运行过，就不能写「完成」或「可用」。模拟测试通过，不等于 DSH 中可用。

## 11. 开发阶段与验收

按顺序执行。每个阶段验收后停下来汇报，再进入下一阶段。

### 阶段 1a：止血（最先做）

内容见 2.3。验收（提交 `bf85f1b`）：

- [x] 新增的回归测试在修复前失败、修复后通过。
- [x] 在 DSH `0.3.0-rc.3` 中启动持续输出任务（`PID 38684`），切到对话页停留超过 6 分钟（`07:06`）再返回，任务仍在运行，输出从 `TICK_1` 连续至 `TICK_498`。
- [x] 刷新页面后，终端页签自动恢复并选中，保留输出连续恢复。

### 阶段 0：技术验证

用一次性代码验证，结论写回本文对应章节，实验代码不提交。

- [x] S1：DSH `0.3.0-rc.3` `web` profile 中 SSE 逐块到达（150 ms 实测间隔 150–152 ms），断开后 Host 收到 `close`；Electron `forwardWebRequest` 已核对源码透传 `signal` 与流式 `response.body`。
- [x] S2：Canvas 叠加可行（8.1 的三个条件全部实测通过，10 万行耗时 82 ms）。
- [x] S3：Host `@xterm/headless@6.0.0` 单独应答 DA1/DA2/DSR/CPR/DECRQM/DECRQSS/OSC 10/11/12/OSC 7501，前端拦截后 `onData` 为 0 份。
- [x] S4：已获 Aesc 授权实测 Grok 1.0.112 与 Devin 3000.18.2，均正常上报 OSC 7501（含 `blocked`/`working`/`done`/`idle` 与标准 Base64 `msg`）。
- [x] S5：DSH `0.3.0-rc.3` 中 `ctx.layout.toggleSidebar()` 正常切换 `[data-sidebar-collapsed]`；源码核对 macOS 下 `--dsh-frame-leading-clearance` 为 `160px`（全屏 `84px`），非 macOS 为空，回退 `0px` 兼容。快捷键核对无冲突（DSH 占用 `⌘B`/`⌘⌥B`/`⌘P`/`⌃\``/`⌘T`）。

### 阶段 1b：终端底座

内容：第 3、4、5、9 节的 Host 部分，暂时沿用现有页签界面（提交 `a84808b`）。

- [x] 全屏程序（`vim`）切走再回来，画面与离开时一致。
- [x] 两个窗口同时打开同一终端，内容一致；关闭其中一个不影响另一个。
- [x] 同一会话连续点两次「继续」，只有一个进程。
- [x] 系统终端相关代码和入口全部移除，「复制命令」正常。
- [x] 正常退出 DSH 后，没有残留的 Agent / `vim` 进程。

### 阶段 2：工作台

内容：第 6、7 节，以及 `/create`（提交 `761a802`）。

- [x] 同时运行 4 个 Agent，侧栏状态与终端实际情况一致（含同名目录消歧）。
- [x] 从历史继续、新建、改名、关闭（运行中需确认且默认焦点在取消）、返回均符合第 6 节。
- [x] DSH 左侧栏只在由我们收起时恢复（验证手动展开后离开不再干预）。
- [x] 1440、1024、800、600px 宽度下没有横向滚动和遮挡，明暗主题与固定深色均有截图核验。
- [x] 只用键盘可以完成切换 Agent、进入终端、离开终端（`⌘⇧E`、`ArrowDown`、`Enter`、`⌘⇧U`）。

### 阶段 3：渲染器

内容：第 8 节（提交 `422709b`）。

- [x] 中英文混排、emoji、全角标点、复制选区正常（中文真实系统输入法候选窗留待真机手测）。
- [x] `vim`、边框/色块/ANSI/Truecolor 渲染卡显示正常；`less` 与真实 Devin/Grok 端到端走查见阶段 4。
- [x] 边框连续无缝，2x Retina 屏幕清晰（含双线折角修正）。
- [x] 达到 8.4 的性能目标：30 样本输入回显 p50 `11.9 ms` / p95 `13.8 ms`（≤ 50 ms）；2200 行快照切换 `42.7 ms`（≤ 200 ms）；10 万行突发输出 `172.1 ms`（JS 堆 `19 → 27 MB`）；隐藏时停止绘制。

### 阶段 4：收尾

- [x] `npm test` 完整通过（含 `sync-shared.mjs --check` 与全部 131 项测试）。
- [x] README 更新：功能说明、配置变化、DSH 版本更新为 `0.3.0-rc.3`。
- [x] 在 DSH `0.3.0-rc.3` 完整走查一遍（含空状态、`/create` 新建真实 Grok Build `1.0.116` 与真实 Devin `v3000.18.2`、实时 OSC 7501 `待操作`/`空闲` 与 OSC 11 浅色主题自动识别、自定义 Canvas 渲染、空闲直接关闭与重试恢复、待操作关闭确认默认取消焦点、优雅退出零残留）。未验证项：Electron 桌面壳真机红绿灯与 `forwardWebRequest`、Windows 真机、真实系统中文输入法候选窗、Pi/Claude Code/htop/less 实机交互。

## 12. DSH 事实速查

来自本机 DSH `0.3.0-rc.3` 的 `app.asar` 源码。DSH 升级后需重新核对。

| 主题 | 事实 |
|---|---|
| 主栏 | `main` 是按 key 选择的插槽，只渲染当前面板；切换面板会卸载组件 |
| 面板切换 | `ctx.layout.selectPanel(id)`，`null` 为对话页；`ctx.layout.panelInfo` 可订阅 |
| 侧栏 | 宽 264 至 420px，默认 280px。macOS 收起后宽度为 0；其他平台一般保留 56px 图标栏 |
| 窄窗口 | 小于 1024px 自动收起，小于 768px 变为抽屉 |
| 侧栏徽标 | `sidebar.panellist.trailing` 插槽可放尾部内容，收到 `wide` 和 `active`。可用于显示待操作数量，注册方式以源码为准 |
| macOS 留白 | `--dsh-frame-leading-clearance`：收起侧栏时 160px，全屏时 84px。`--dsh-frame-top-clearance`：48px |
| 主题 | `ctx.theme.getTheme()` 与 `theme/change` 事件，包含 `fontSizes.terminal` 和 `fontFamilies.terminal` |
| PTY | `ctx.subprocess.spawnTerminal({ argv, cwd, env, cols, rows, terminalType, graceMs, signal })`，返回 `output`、`done`、`write`、`resize`、`inspectForeground`、`terminate` |
| 环境变量 | 子进程不会继承名称包含 `KEY`、`PASSWORD`、`SECRET`、`TOKEN` 的变量，也不会继承 `DSH_*` |
| 路由 | `ctx.webServer.register({ kind: 'exact', path, handler })`，重复路径会抛错 |
| 官方终端 | DSH 0.3.0 自带侧栏终端，但绑定 DSH Session。可参考其快照与恢复设计，不要直接依赖 |

关于环境变量的影响：如果某个 Agent 依赖 `ANTHROPIC_API_KEY` 一类变量，只有写在 `~/.zshrc` 等登录配置中才能拿到。遇到登录失败时先查这里，不要把密钥写进代码或配置。

## 13. 风险与未决事项

| 项目 | 说明 | 处理 |
|---|---|---|
| DSH 退出或更新 | 终端全部结束。DSH 退出前检查自己的 Agent 和后台任务，推断不包含我们的终端，因此可能没有提示 | 首版在 README 中说明。能否接入退出提示，另行调研 |
| 插件重载 | 与 DSH 退出相同，任务会结束 | 开发时先征得同意 |
| Codex | 1322 条历史会话，但本机没有找到 `codex` CLI | 显示明确提示，由 Aesc 决定是否安装 |
| OpenCode | 可能不上报状态 | 显示「未上报」，不猜测 |
| Windows | 没有实机 | 保留单元测试，交付时写明未验证 |
| `sync-shared.mjs` | 因 `dsh-data-masking` 被删除而报错 | 开工前向 Aesc 确认 |
| DSH 接口变化 | 侧栏判断依赖 DOM 属性，不是正式接口 | 集中在一个函数中，失败时保持正常布局 |
