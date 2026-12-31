# 契约变更与 DSH 版本核对

修改下表左列时，必须在同一次变更中同步右列。新增诊断码还须更新方案 §4.2。

| 变更对象 | 需要同步 |
| --- | --- |
| `shared/contracts.ts` 的字段或枚举 | 方案 §4.2、§6.2、§9.2 中的对应描述 |
| `shared/config/schema.ts` | `schema/page-preview.config.schema.json` 与方案 §8 |
| 工具参数（`host/tools/*.ts`） | 方案 §4.2 的工具表 |
| UI 组件库 profile 的支持层级 | 方案 §6.9 的表格与 `tests/fixtures/README.md` |
| DSH 版本或 API 用法 | 方案 §4.1 的核对表（注明是文档、类型定义还是实测得出的结论） |

## 10. DSH 事实速查（`0.4.0-rc.1` 核对结果见方案 §4.1，以下为 `0.2.1-rc.5` 历史记录）

- 插件导出 `name`、`inject = ['tools']`、`apply(ctx)`；用 `ctx.tools.register(defineTool({...}))` 注册工具；`ctx.effect(() => dispose)` 用于清理。
- `defineTool` 的参数 DSL 为 `{ type, required: true, description, enum, items, properties, additionalProperties }`；`execute(args, exec)` 中的 `exec.signal` 是取消信号；可声明协作式超时 `timeoutMs`。
- `output.render` 返回 `ContentBlock[]`。`image` 块类型存在，但 dsh-llm 注释写明当前生产适配器只有 user content 携带图片。截图能否交给模型，要以 Phase 0 实测为准。
- 事件：`ctx.on('session/event', (session, event) => …)`，`event` 的结构为 `{ type, seq, time, data }`，其中包括 `turn/start { turn }` 与 `turn/end { turn, reason }`；`ctx.on('tools/result', (exec, result) => …)`，`exec.arguments` 是 `unknown`。
- 打包：`package.json` 中的 `dsh.bundle.patch`、`engines.dsh`；`cordis.patch.yml` 中的行通过包名引用插件。独立探针已验证 `dsh.client` 的 `platform`、`inject`、`./client` export 和 ModuleLoader factory；产品 Client 尚未接入。
