# 进度与阶段任务

- 进度与当前轮计划以 `docs/development-progress.md` 为准（每项一行状态加证据）；逐项完成说明和历史快照在 `docs/progress-log.md`。本节不记录进度，避免与进度文档分叉。
- Aesc 的决策见方案 §0.3（v1.4），优先于方案正文。另有一条未写入方案的决定：不调用图片模型（overview/web 只做只读识别）。
- 能力边界与已知限制以 `docs/limitations.md` 为准：`verified` 只覆盖实测组合，其余按 `unverified_toolchain` 如实执行。Windows 已跑过 SDK 静态预览，桌面界面待验收。

## 4. 工作顺序与 TODO 约定

- 按方案 §16 的工作项顺序推进。手动预览链路已跑通；R3 起按 `docs/r3-plan.md` 的顺序推进影响分析、触发与面板。
- TODO 标签的含义：
  - `TODO(phase0)`：必须先在真实 DSH 或浏览器中实测的事项，结论回写到方案 §4.1 或能力表。
  - `TODO(phase1)` 至 `TODO(phase3)`：对应方案的开发阶段。
  - `TODO(r3-N)`：R3 第 N 个工作项的开发锚点（`docs/r3-plan.md` §4）；`TODO(test:r3-N)`：该项留给 T 阶段的测试债。
  - `TODO(r4-N)` / `TODO(test:r4-N)`：同上，对应 `docs/r4-plan.md` §3。
  - `TODO(r5-N)`（含 `TODO(r5-0a)` 等复核修复项）：R5 开发锚点，对应 `docs/r5-plan.md` §3；R5 起测试随工作项完成，不再留测试债。
  - `TODO(r6-N)`：R6 开发锚点，对应 `docs/r6-plan.md` §3；测试随工作项完成。
  - `TODO(sample)`：必须用 `tests/fixtures/` 中登记的样本验证之后才能改的数据，例如 `verified: true` 和支持的版本范围。
- 完成一个 TODO 时：删掉对应的 `notImplemented` 调用，补上单测，跑 `typecheck` 和 `test`，再删除该 TODO 注释。R3 期间单测改为留 `TODO(test:r3-N)` 后在 T 阶段集中补（Aesc 2026-11-03），typecheck 与现有全量测试仍须保持通过。查看剩余工作：`grep -rn "TODO(phase1)" src`。
