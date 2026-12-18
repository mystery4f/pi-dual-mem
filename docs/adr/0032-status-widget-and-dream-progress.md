# ADR-0032 — status widget 改为折叠单行 + 多行卡片，并新增 dream 运行进度 widget

状态：已实现（issue #48，2026-12-18；2026-12-19 补充 open dream progress）

## 背景

旧 status widget 折叠态只显示各库条目数与域数量，不显示用量百分比、pending 写入和 dream 运行状态；展开态把用量、域徽标、capture 与 pending 拼成一条超长行，终端变窄时靠优先级整段丢弃。dream 运行期间也没有任何可见进度，用户不知道当前在扫描、请求模型还是保存产物。

## 决定

- `src/ui/status-widget.ts` 拆成 `FoldedStatus` 与 `ExpandedStatus` 两套模型：
  - 折叠态固定单行，显示 `mem G/S/D` 用量百分比、pending 总数（非零时）、`dream running`（dream 运行期间）和 `domains <数量>`；超宽先丢 domains 段，仍超宽再省略号截断。
  - 展开态为多行语义卡片：用量行；操作片段行（`pending: N (...)` 摘要、`shared N`、`local N`、`refused N`，按 ` · ` 换行）；域徽标行（放不下先 `+k`，再退成 `domains N`）；capture 统计行（只保留 `active` / `outside`，不再显示 provisional pending，`refused` 移到操作片段）。
  - 保留 ANSI 配色、左键切换、按 widget key 保存的展开状态和任意宽度不越界；最终超宽才用省略号截断。
- `src/dream.ts` 增加 `DreamProgress` 与 `onProgress` 回调，覆盖 `scanning` / `asking-model` / `validating` / `queuing` / `saving` 阶段和记录数、pending 数、候选计数；`LocalDreamExecutor` 与 durable executor 通过 `DreamExecutor.run` 的 `onStage` 上报 validation 阶段。
- 新增 `src/ui/dream-progress-widget.ts`（`pi-dual-mem-dream-progress`）：负责 transient 的 `dream running/completed/skipped/failed` 卡片，始终显示 outcome 与运行阶段；`DreamProgress` 扩展为同时携带 `model`、`project`、`unreadable` 与 `reportPath`，未知字段省略，错误文本按行显示并截断。手动、夜间和会话结束 dream 开始后显示，结束时（含失败/取消）清除，最终通知与报告仍由原通知机制发出。
- dream progress 默认折叠态保留现有信息密度：阶段行下增加 `model ...` / `project ...` 上下文行（有则显示），并继续显示 records / outside / unreadable / consumed / remaining / pending / candidates 与错误；若存在 `reportPath` 同时显示 report 行。
- dream progress 支持左键点击展开/收起（`handleMouse` 只处理 left click，返回 `{ handled: true }` 并通过 `tui.requestRender()` 重绘）：展开态分行展示 model、project、完整记录计数（包括 0 值）、pending、`candidates queued ... · duplicates ... · quarantined ... · skipped ... · refusedCollision ...`、report 与 error；同一轮进度更新保留展开状态，新的 dream 从折叠态开始。
- `runDream` 的所有 `onProgress` 事件自动带上 `modelLabel` / `projectKey`，扫描完成后补充 `unreadable`，成功完成事件补充 `reportPath`；`index.ts` 的初始 scanning 与异常兜底事件也带 model / project。
- 完成后仍按原决定**不保留** widget：`clearDreamProgress` 在 finally 清除，空闲/完成后无残留；最终报告与错误通过通知及报告文件呈现。不修改 `pi-dual-mem-status` 的折叠/展开语义与左键切换。
- `/dual-mem status` 文本命令保持不变，仍输出 provisional pending / refused 计数；变化仅限编辑器上方 widget。

## 被否决的选项

- **保留单行展开并在窄宽度丢段**：用量和 pending 可以保留，但无法稳定展示共享/本地 pending 与 refused 明细，也放不下多行语义。
- **让进度 widget 常驻显示上次完成状态**：会占用编辑器上方空间并残留旧报告；改为完成后清除，用最终通知和报告文件兜底。
- **把捕获的 provisional pending 留在 capture 行**：capture 行只表达捕获窗口状态，候选审核状态应在操作片段中与 shared/local 一起呈现。

## 后果

- 折叠态信息密度提高（百分比、pending、dream running 与 domains 同屏），但超宽时 domains 仍可省略。
- expanded 卡片不再是一行，测试需要验证多行宽度约束与各语义行。
- dream 运行过程可观察；状态由 transient widget 承担，不需要额外持久化。
- open 后的 dream progress 在折叠态多出 model/project 上下文行，展开态按宽度换行/截断；`pi-dual-mem-status` 的折叠/展开语义保持不变，只有 dream progress 开放更多运行字段与点击展开。

## 验收链接

- `test/unit/status-widget.test.ts` — 折叠/展开模型、宽度、配色与 `+k`/省略号回退。
- `test/unit/dream-progress-widget.test.ts` — 五种状态、阶段标签、model/project/report/error、左键展开收起、零值明细与宽度约束。
- `test/integration/command.test.ts` — status widget 折叠/展开、多宽度与重建后展开状态。
- `test/integration/capture-scan.test.ts` — capture 统计不含 provisional pending，refused 进入操作片段。
- `test/integration/dream.test.ts` — dream 运行时进度 widget 的 model/project、点击展开/收起、120/80/40 列宽度安全与完成后清理，保留通知/报告及 pending shared/local 明细。
