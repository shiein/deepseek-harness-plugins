# 使用指南

> 面向使用者（在 DSH 中由 Agent 调用本插件的人）。只写当前代码真实具备、且有证据的行为；
> 未验证项在 `docs/limitations.md`，配置字段全集在 `docs/config-reference.md`，内部结构在 `docs/architecture.md`。

## 试用按页面名离线预览

在 DSH 的 `page-preview` 插件条目下设置 `config.r7: true`，默认关闭。仅在已信任且依赖已安装的工作区试用。启用后，输入 `/page-review 订单管理`，或让助手调用 `page_preview_open({"intent":"订单管理"})`。遇到同名页面时，在预览侧栏点选。也可以直接提供项目标识和具体路由，例如 `/page-review web:/orders/42`。命令在本地查找，找不到时给出提示。普通聊天仍由宿主模型决定是否调用工具。

工具只走离线策略。它会在本机运行插件管理的编译环境，项目构建配置和入口仍需按现有规则授权。Vue 3 + Vite 可以对一部分启动身份请求和列表查询提供本地示例。侧栏分别显示挂载、正文和断言，看到“部分内容”时需检查页面缺失区域。选择 Mock 下的“撤回模拟数据”可停用推断响应和自动 props，或传给 `page_preview_refresh` 的 `sample` 值 `original`。该操作也会清除当前手工 temporary，保留手写场景和内存路由。要恢复此前所有打开策略，停止试用预览、关闭开关并重新加载同版本插件。详见[已知限制](limitations.md)。

## 1. 安装与启用

- 包以 `cordis.patch.yml` 的 bundle patch 加载：

```yaml
- insert:
    - id: page-preview
      name: dsh-page-preview
      # config:
      #   dataDir: <可写绝对路径>   # 草稿/配置/日志数据目录；缺失时 open 报 config_invalid
      #   trigger: smart           # off | smart | always，默认 smart
```

- `dataDir` 用于：本地配置副本（`config/`）、fixture 草稿、调试日志（`logs/`）、账本残留归档、配置写回备份（`config-backups/<工作区哈希>/`，每工作区留最近 10 份）。
- 构建产物过期或 DSH 设置界面改写 patch 后丢失条目：重跑安装/补回 patch 行并重启 DSH。
- 默认 `smart` 在正常结束的一轮中识别到唯一高置信度、由 Agent 写入的目标，且会话有预览客户端跟随时，自动请求离线预览。已有预览优先更新，不自动抢占其他页面。结果不完整或存在歧义时保留候选。
- `always` 还允许工作区观察到的唯一高置信度改动，`off` 关闭轮次触发。执行审批仍然有效。
- 自动预览、面板、`/page-review` 和工具 `page_preview_open { offline: true }` 仅接受 static 或 isolated，保留已有约束并追加 mock-only。旧工具调用省略 offline 时沿用项目配置，可能启动项目命令或连接已有服务。

## 2. 第一次预览一个页面

支持 DSH 命令服务的版本可以直接输入 `/page-review`、`/page-review 预览应用中心界面`、`/page-review /apps`、
`/page-review /dashboard`、`/page-review web/src/views/apps/index.vue` 或 `/page-review web:app-center`。
Vue 页面标题可匹配路由表或视图顶部注释。Vue 和 React Router 的本地路由按声明匹配，支持具体参数、查询串和片段，例如 `/orders/42?view=open#detail`。
使用路由预览会应用导航上下文。隔离预览需要相应的 `setup.navigate`，缺少绑定时会提示配置。
命令留空、输入自然语言描述、静态未命中或匹配到多个页面时，会交给当前会话的 Agent 结合对话、最近改动与项目路由自行分析，再调用 `page_preview_open` 离线打开，同时保留 `--scenario`、`--verify` 与已指定的 `项目ID:` 约束。
`项目ID:文件` 使用应用内相对路径；
直接传文件使用工作区相对路径。`--scenario <场景 ID>`（或 `--scenario=<场景 ID>`）与 `--verify`
可写在命令任意位置；结果会注明当前 Mock 场景，未传时依次回落到目标 `defaultScenario`
与项目级 `defaultScenario`，仍未选择时会列出可用场景。
命令走现有执行审批与项目配置。普通打开收到挂载反馈后返回，项目断言继续运行并在侧边栏更新。
R7 遇到多个匹配时，预览侧栏最多列出 3 个候选，显示项目和文件或路由。请在 120 秒内点选。命令提示“尚未启动预览”时，页面仍在等待选择。点选后保留原命令的 `--scenario` 和 `--verify`，需要审批时会沿用 DSH 的审批流程。候选已过期或源码发生变化时，请重新执行命令。动态路由缺少参数时，请提供具体路径。
如需等待配置的断言可加 `--verify`。失败或需配置时直接给出诊断 `hint` 与 `setupDraft` 片段，命令结果还包含各阶段耗时。

典型流程（Agent 侧）：

1. `page_preview_open { offline: true, target: ... }` 可指定文件、路由或已注册 ID。临时改界面优先指定文件，可以跳过应用入口和业务路由。
   有执行项（command/env/setup/handlers/自动生成 setup）时先弹用户审批；
   `danger-full-access` 会话按权限预设放行并附 `approved_by_permission_preset`。
2. 返回 `state: reachable` 表示服务可达，`ready` 表示配置的目标断言也已通过。
   `preview_shown_in_sidebar` 会说明文档是否已加载以及已知的挂载结果。打开预览后可以直接查看侧边栏。
3. 侧边栏（Client）展示预览列表、未命中请求明细与诊断，支持手动刷新、切换 Mock 场景、在 `cleanup_failed` 时重试清理以及断线自动重连；URL 经 DSH Browser 页签打开。
4. `page_preview_stop { previewId }` 释放自有资源；对账失败的残留用 `{ previewId, recover: true }`。

## 3. 工具一览

| 工具 | 关键参数 | 行为 |
| --- | --- | --- |
| `page_preview_open` | `target`、`projectId?`、`offline?`、`strategy?`、`scope?`、`scenario?`、`waitFor?`、`requirements?` | 打开/复用预览。`waitFor: "mount"` 尽早返回挂载反馈，缺省等待配置的断言。 |
| `page_preview_status` | `previewId?`、`detail?` | 默认列最近 3 个自有预览；`detail` 返回计划/能力表/未命中列表/fixture 草稿（执行环境值省略）。 |
| `page_preview_refresh` | `previewId`、`scenario?`、`access?`、`sample?`、`reveal?`、`temporary?` | 刷新或切场景。后四项用于离线隔离预览。 |
| `page_preview_write_scenario` | `projectId`、`scenario`、`definition`、`mode?`、`applyTo?` | 经用户审批把填好的场景写回 `page-preview.config.json`（`create`/`merge`/`upsert`），写前备份并可配合 `applyTo` 原位应用。 |
| `page_preview_capture` | `previewId`、`fullPage?` | 当前画面采集：如实 `unsupported`（D4 未验证图片到模型）。 |
| `page_preview_stop` | `previewId`/`all`/`recover` | 只停自有预览；`recover` 按账本回收残留并返回 `recovered`。 |

## 4. 场景与 Mock

`status` 的 `detail: true` 会展示未命中请求、草稿配置和调用点；可直接通过 `page_preview_write_scenario`
的 `create`、`merge`（仅追加）或 `upsert`（不存在则新建、存在则更新字段并按规范键原位替换/追加 fixture）写回配置。工具分别报告场景保存结果和
`applyTo` 应用结果，可以据此判断当前预览是否已经使用新数据。

- 场景字段：`identity`/`permissions`/`state`/`props`/`route`/`locale` + 同源 `http` fixtures +
  项目 `handlers`（需批准）；可在目标或项目级配 `defaultScenario`，运行时经 `refresh { scenario }`、open 或侧边栏选择器切换。
- HTTP Mock 支持精细度择优（静态路径段 > query 约束 > body 匹配，同分仍报歧义）、`response.delay`（0–30000 ms 延迟响应）、
  `application/x-www-form-urlencoded` 表单体解析、重复 query 参数放行（不误阻断未约束该键的 fixture），且同源 HTTP fixture 须位于 `scenario.businessPaths` 声明范围内。
- 未命中的业务请求如实 `unmatched_request`（404）；`status { previewId, detail:true }` 给出按
  (method, origin, path) 聚合的未命中列表与 `fixtureDraft` 草稿，填入真实数据后即可用。
- 项目自带 Mock 按只读边界识别并报告 `project_mock_detected`：Vite 预览中位于 `mockPath` 内且可只读求值的 `vite-plugin-mock` 会在 `temporaryRoot` 副本上服务 `businessPaths` 之外的路径，检出 `msw` 时放行其 Service Worker 注册，其余情况不主动执行项目 Mock 代码。
- 配置了 `runtime.setup` 时自动重放关闭；若 setup 可能漏掉入口样式导入，会给出非阻断的
  `setup_missing_styles` 诊断（hint：移除 setup 走自动重放，或在 setup 中补导入）。

### 改完一个界面直接看

给 Agent 的示例指令

> 改好订单弹窗后，直接离线预览 src/views/OrderDialog.vue。不要启动业务前端、后端或数据库，不登录。用模拟数据，检查编辑和只读两种权限。如果缺 GET 数据，就根据组件用到的字段补临时样例。

有唯一明确的改动时，默认 `smart` 会在会话有客户端跟随时尝试打开。也可以在面板选择文件，或使用 `/page-review src/views/OrderDialog.vue`。隔离预览需要已安装的项目依赖，插件会启动自有本地编译器和预览服务。遇到审批、缺依赖或无法隔离时，按诊断处理。不会切到项目启动命令或已有服务。

1. **权限。** 无项目 setup 和 roles 时，从目标文件的 Vue 权限指令、明确的身份或权限 props 和可识别的用户 GET 推断模拟入口。全部权限只包含识别到的键，只读保留 read、list、view、query、detail 等后缀，无权限仍表示已登录模拟用户。独立角色只提供该角色名。项目 Store、路由守卫和实际角色授权关系需按下节适配。
2. **数据。** 对目标里能识别的同源字面量 GET，优先使用已配置的响应。没有项目 Mock 插件和 handler 时，尝试唯一匹配的 `mock/api/orders.get.json` 等本地文件或 OpenAPI 显式示例。常见 `/api/me` 等接口可提供模拟身份。仅在选择「结构样例」时使用 OpenAPI Schema 取样。其余未匹配请求仍报告错误。
3. **切状态。** 可选空列表、100 条、长文本、延迟 8 秒、503。效果限于适用的 GET 和数据形状，身份接口保持原值。可增删改仅支持无自定义 handler 或 envelope、含唯一 id 的本地 JSON 数组（最多 500 行），通过集合 POST 和单条 GET、PATCH、PUT、DELETE 操作。面板刷新或切换会重建数据。「重置数据」同时清除临时补充。
4. **弹窗和尺寸。** 文件名含 Dialog、Drawer、Modal 或 Popup，且声明 open、visible 或 modelValue 时，尝试直接展开。显式场景 props 优先。打开「尺寸与对比」，选择 390、768 或 1440 像素。修改前点击「固定当前画面」，左侧保留布局文字，右侧加载真实页面。不能回溯已发生的改动。
5. **补数据。** 离线预览未指定场景且出现未命中接口时，`/page-review` 与诊断提示会引导 Agent 调用 `page_preview_status` 的 `detail: true` 查看未命中路径、响应包装建议（`envelopeHint`）与源码/模板字段线索（`contexts`），再用 `page_preview_refresh` 的 `temporary` 参数临时补入内存模拟值，随后核对重载后的页面内容。不要填真实凭据或占位标记。

```json
{
  "previewId": "<当前预览 ID>",
  "access": "viewer",
  "sample": "normal",
  "reveal": true,
  "temporary": "{\"props\":{\"orderId\":42},\"envelope\":{\"template\":{\"code\":200,\"msg\":\"ok\",\"data\":\"__DSH_PREVIEW_DATA__\"}},\"http\":[{\"method\":\"GET\",\"path\":\"/api/orders\",\"body\":[{\"id\":42,\"name\":\"样例订单\"}]},{\"method\":\"POST\",\"path\":\"/api/orders/query\",\"body\":[{\"id\":42}]}]}"
}
```

`access` 只接受 `preview.offline.choices` 中的绑定，弹窗开关仅用于 `overlay: true`。`sample` 支持 `normal/empty/many/long/loading/error/interactive/schema`。`temporary` 是最长 65536 字符的 JSON 字符串，支持 `props`、可选 `envelope` 和最多 32 个本地 HTTP 条目（`method` 支持 `GET`/`POST`/`PUT`/`PATCH`/`DELETE`，默认 `GET`；支持可选 `query`、`status`、`:param` 路径与单条 `envelope: false`），每次整体替换，不能覆盖场景中已有的同方法路径。传 `"{}"` 清除。未指定时会在插件刷新和样例切换间保留，切换角色或场景、停止预览即丢弃。不会写入项目。要长期保存仍需走原有配置写入审批。

### 离线目录与权限 Tab

展开「页面目录」，搜索页面标题、文件或路由。选中候选，可按组件或路由打开。静态识别到 Vue 父布局时可勾选对应范围。将 `/orders/:id` 填成 `/orders/42` 后再打开。星标和最近记录只保留在当前面板。目录最多列出每个应用的 2000 个候选，含未注册的组件。动态拼装的路由可能需要手工指定文件。

目录使用自有前端预览服务，保留项目约束并要求 `mock-only`。无需业务后端、数据库或真实登录。已有项目若强制启动登录或从后端加载导航，需要给预览提供独立的 setup 和对应 Mock。项目代码仍走原有执行审批。

在 `page-preview.config.json` 的项目对象中合并以下字段，保留原有 runtime 配置。

```json
{
  "runtime": { "setup": "preview/setup.js" },
  "roles": {
    "viewer": { "identity": { "id": "sample-v" }, "permissions": [] },
    "editor": { "identity": { "id": "sample-e" }, "permissions": ["order.edit"] }
  },
  "defaultScenario": "@role:viewer:normal",
  "scenarios": {
    "normal": {
      "businessPaths": ["/api/**"],
      "http": [{ "method": "GET", "path": "/api/orders", "response": { "status": 200, "body": [{ "id": 42 }] } }]
    },
    "empty": {
      "businessPaths": ["/api/**"],
      "http": [{ "method": "GET", "path": "/api/orders", "response": { "status": 200, "body": [] } }]
    }
  }
}
```

以下示例假设页面从预览专用 sessionStorage 键读取权限。实际项目需在 applyScenario 中接入自身的 Store 或 Provider。setup 模块顶层不要导入会立即读取登录状态的业务入口。需要路由导航时再实现 setup.navigate，返回实际到达的路径。

```js
export default {
  resetRole() {
    sessionStorage.removeItem('preview.orders.identity')
  },
  applyScenario({ scenario }) {
    const { identity, permissions = [] } = scenario
    sessionStorage.setItem('preview.orders.identity', JSON.stringify({ identity, permissions }))
  }
}
```

选「editor」保留数据，选「empty」保留角色。切换会重载页面，未保存的交互状态会丢失。只允许重置预览专有数据，禁止清空用户存储。缺钩子或重置失败会阻止目标导入。前端权限模拟不能证明后端授权有效。

工具传 `scenario: "@role:editor:empty"` 可直接打开上述组合。将草稿写回时传 `scenario: "empty"`，`applyTo` 会保留当前角色。恢复旧配置时移除 roles 和组合默认值，恢复先前的 setup 和数据配置，停止并重开预览。

## 5. 真实项目接入

以只读识别过的 overview/web 样本（Vue 3.4.27 + Vite 5.2.12 + Ant Design Vue/Element Plus；
记录见 `docs/phase0-desktop-and-overview.md`）为例说明接入边界。该样本仅完成识别，
不构成适配器通过证据。

- **前置条件：**项目依赖已由项目自身安装（插件不代为安装）；入口文件可被静态解析；
  目标组件在应用根内。识别/计划/影响分析阶段只读文件——不执行项目代码、不在 Host 中
  加载 `vite.config.*` 的运行值、不读 `.env*`。
- **打开流程：**`page_preview_open { target }` → 计划与执行指纹 → 有执行项时弹用户
  审批 → Runner 子进程启动项目构建器 → 三层就绪（service/document/target）。业务登录
  和 API 初始化不会自动执行；页面所需数据走 §4 的 fixtures/handlers。
- **网络边界：**默认 `mock-only`——未命中请求 `unmatched_request`（404），不转发真实
  后端；项目 devServer proxy/mock 不执行（Vue CLI 会逐项剥离并给出
  `devserver_taken_over` 诊断）。配置注明直连真实后端的项目，预览行为同样不直连。
- **入口重放：**未配置 `runtime.setup` 时自动生成 setup 草稿并计入执行指纹；插件层、
  Provider 层按原入口顺序重放，业务叶组件替换为预览目标。顶层函数包裹、条件渲染等
  复杂入口会产出草稿供人工改为 reviewed setup，不会静默猜测。
- **环境边界：**构建工具链版本与已验证组合（`docs/limitations.md` §1）不一致时照常
  执行，能力标 `unknown` 并附 `unverified_toolchain`；SSR/Next/Nuxt、Svelte、Angular、
  跨应用导航、完整角色 reset 不在首版范围。

## 6. 限制与排查

- 已验证组合与平台边界：`docs/limitations.md` §1–2；未验证组合照常执行、能力 `unknown`。
- 常见诊断码与下一步：`docs/limitations.md` §5。
- 意外失败排查：诊断 hint 给出调试日志路径（`<dataDir>/logs/host.jsonl`、
  `runner-<工作区哈希>.jsonl`）；写失败时 hint 如实说明。
- 实机验收步骤与证据归档：`docs/dsh-e2e-acceptance.md`、`docs/evidence/`。
