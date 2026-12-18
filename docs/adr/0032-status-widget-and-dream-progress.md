# ADR-0032 — status widget 改为折叠单行 + 多行卡片，并新增 dream 运行进度 widget

状态：已实现（issue #48，2026-12-18）

## 背景

旧 status widget 折叠态只显示各库条目数与域数量，不显示用量百分比、pending 写入和 dream 运行状态；展开态把用量、域徽标、capture 与 pending 拼成一条超长行，终端变窄时靠优先级整段丢弃。dream 运行期间也没有任何可见进度，用户不知道当前在扫描、请求模型还是保存产物。

## 决定

- `src/ui/status-widget.ts` 拆成 `FoldedStatus` 与 `ExpandedStatus` 两套模型：
  - 折叠态固定单行，显示 `mem G/S/D` 用量百分比、pending 总数（非零时）、`dream running`（dream 运行期间）和 `domains <数量>`；超宽先丢 domains 段，仍超宽再省略号截断。
  - 展开态为多行语义卡片：用量行；操作片段行（`pending: N (...)` 摘要、`shared N`、`local N`、`refused N`，按 ` · ` 换行）；域徽标行（放不下先 `+k`，再退成 `domains N`）；capture 统计行（只保留 `active` / `outside`，不再显示 provisional pending，`refused` 移到操作片段）。
  - 保留 ANSI 配色、左键切换、按 widget key 保存的展开状态和任意宽度不越界；最终超宽才用省略号截断。
- `src/dream.ts` 增加 `DreamProgress` 与 `onProgress` 回调，覆盖 `scanning` / `asking-model` / `validating` / `queuing` / `saving` 阶段和记录数、pending 数、候选计数；`LocalDreamExecutor` 与 durable executor 通过 `DreamExecutor.run` 的 `onStage` 上报 validation 阶段。
- 新增 `src/ui/dream-progress-widget.ts`（`pi-dual-mem-dream-progress`）：显示 `dream running/completed/skipped/failed`、当前阶段、已扫描/总记录数、pending 与候选计数、错误文本；手动、夜间和会话结束 dream 开始后显示，结束时（含失败）清除，最终通知与报告仍由原通知机制发出。
- `/dual-mem status` 文本命令保持不变，仍输出 provisional pending / refused 计数；变化仅限编辑器上方 widget。

## 被否决的选项

- **保留单行展开并在窄宽度丢段**：用量和 pending 可以保留，但无法稳定展示共享/本地 pending 与 refused 明细，也放不下多行语义。
- **让进度 widget 常驻显示上次完成状态**：会占用编辑器上方空间并残留旧报告；改为完成后清除，用最终通知和报告文件兜底。
- **把捕获的 provisional pending 留在 capture 行**：capture 行只表达捕获窗口状态，候选审核状态应在操作片段中与 shared/local 一起呈现。

## 后果

- 折叠态信息密度提高（百分比、pending、dream running 与 domains 同屏），但超宽时 domains 仍可省略。
- expanded 卡片不再是一行，测试需要验证多行宽度约束与各语义行。
- dream 运行过程可观察；状态由 transient widget 承担，不需要额外持久化。

## 验收链接

- `test/unit/status-widget.test.ts` — 折叠/展开模型、宽度、配色与 `+k`/省略号回退。
- `test/unit/dream-progress-widget.test.ts` — 五种状态、阶段标签、计数、错误文本与宽度约束。
- `test/integration/command.test.ts` — status widget 折叠/展开、多宽度与重建后展开状态。
- `test/integration/capture-scan.test.ts` — capture 统计不含 provisional pending，refused 进入操作片段。
- `test/integration/dream.test.ts` — dream 运行时进度 widget 与折叠 `dream running` 指示，完成后清除并保留通知/报告，pending shared/local 明细。
