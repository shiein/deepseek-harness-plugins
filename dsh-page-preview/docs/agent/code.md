# 插件代码规范

## 6.1 TypeScript（`src/**/*.ts`）

- 只使用可擦除语法（`erasableSyntaxOnly`），不用 `enum`、`namespace`、参数属性。枚举一律写成 `as const` 对象加类型，参考 `shared/errors.ts`。
- 相对导入写 `.ts` 后缀，构建时由 `rewriteRelativeImportExtensions` 改写为 `.js`。纯类型导入用 `import type`。
- 风格：2 空格缩进、单引号、不加分号、尾随逗号。跟随周围代码，不引入格式化差异。
- **可读性（v1.4）：**新增或修改的代码单行不超过 120 字符；三元表达式不嵌套超过一层，多分支映射用 `switch` 或查找表；一个函数只承担一件事。修改既有的超长行时，顺手拆开。
- `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes` 均已开启。不要用 `any` 或 `as unknown as` 绕过类型；确实需要时写注释说明原因。
- 每个文件开头写一段注释，说明职责和对应的方案章节；函数注释只写约束和意图，不复述代码。

## 6.2 浏览器侧代码（`src/browser/**`）

- **必须是普通 JavaScript（ES2018），不能写 TypeScript。**原因：这些文件会被目标项目的构建器编译（Vue 2 + Vue CLI 的 JS 项目可能没有 TS loader），或者直接内联注入页面。
- `bootstrap.js` 是经典脚本加 IIFE，不能使用 `import`；`vue/*.js` 是 ESM，`vue` 从目标项目解析，不打包插件自带的 Vue。
- 预览入口中的业务模块（setup、目标组件）一律动态 `import()`，保证 bootstrap 和 Mock 先就绪（方案 §6.3）。
- tsconfig 不检查这个目录；修改后至少用 `node --check` 检查 bootstrap，用 支持输入重定向的 shell 执行 `node --input-type=module --check < file` 检查 ESM 文件的语法。

## 6.3 模块依赖方向

```text
shared            ← 所有模块；自身不 import 其他模块
core              → shared；对 adapters/types、runner 只用 `import type`
runner 基础设施   → shared（ledger、process-tree、port-ownership、response-layer）；不得 import adapters
adapters          → shared、core（类型）、scenario、runner 基础设施
runner 编排       → adapters、runner 基础设施（main.ts、session.ts）
host              → shared、core、adapters/registry（仅用于 probe/discover/plan/impact）；通过 shared/ipc.ts 与 Runner 通信
browser/          → 不 import src 中的任何 TS
```

规则的出发点是行为，而不只是 import 关系：**Host 进程只能调用适配器的 `probe`、`discover`、`plan`、`impact`（只读），不得调用 `start`**；所有模块在被 import 时都不能有副作用（不能启动进程、监听端口或读写文件）。

## 6.4 错误与诊断

- 诊断码登记在 `shared/errors.ts` 的 `DiagnosticCode` 中，不要在调用处临时拼字符串。新增诊断码时，同时更新方案 §4.2 的错误码列表。
- 工具结果用 `ResultStatus`，会话状态用 `SessionState`，两者不得混用（方案 §4.2）。
- 不吞异常：fallback 只有在属于方案声明的降级路径时才允许，并且必须产生可见的诊断。
