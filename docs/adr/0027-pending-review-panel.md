# ADR-0027 — 待确认候选的交互面板与状态栏计数

## 背景

当前处理待确认候选（规则整理和做梦产生）需要先运行 `/dual-mem status` 记下 `pending-N` 编号，再输入 `/dual-mem confirm pending-N` 或 `/dual-mem reject pending-N`。候选多时来回切换很笨，状态栏也看不出还有多少条待处理。

## 决定

### 交互面板

- 新增子命令 `/dual-mem pending`，通过 `ctx.ui.custom` 打开可交互面板（与域选择器同一套组件模式），不新增工具、不调用模型。
- 面板分三块：顶部标题与按来源计数（`total N · dream X · heuristic Y`），中间候选列表（每行复选框、光标、`pending-N`、来源与 `proposal-only` 标签、描述），底部当前项详情（evidence、最近一次操作结果）和按键提示。
- 列表超过可见行数（默认 10 行）时滚动窗口跟随光标，首尾用 `…` 标出还有多少条。
- 按键：
  - 上/下键移动光标；
  - `space` 勾选/取消勾选当前项；
  - `a` 全选/全不选；
  - `Enter` 或 `y` 确认当前项；
  - `r` 拒绝当前项；
  - `c` 确认全部已勾选项；
  - `x` 拒绝全部已勾选项；
  - `Esc` 或 `q` 关闭面板。
- 批量操作按列表顺序逐条执行：确认逐条 `take` 并 `execute`，失败项显示错误并继续处理其余项；拒绝逐条 `reject`。完成后清空勾选、刷新列表和底部结果行，停留在面板内；队列清空时显示“没有待确认项”并自动退出。
- 原有 `/dual-mem status`、`/dual-mem confirm <id>`、`/dual-mem reject <id>` 全部保留。

### 状态栏计数

- 状态栏折叠行在有候选时追加 `pending N`（带强调色）；没有候选时不显示。
- 展开视图追加一行候选来源明细（`pending: N (heuristic X, model Y, dream Z)`）和提示 `/dual-mem pending`。
- 候选入队、确认、拒绝、清除后都刷新状态栏；补齐现有 `confirm` / `rejectPending` 未刷新状态的问题。
- 不新增弹窗或自动打断。

### 不变量

- 候选仍然只进 pending 队列；面板里的确认与命令行 `confirm` 走同一个 `pending.execute()` 路径，不绕过 `writePolicy`、来源记录和隔离扫描。
- 确认后的来源级别仍为 `manual`，`upsert` 来源记 `curate-heuristic` 或 `curate-model`，`delete` 清理来源与用量计数。
- 面板不直接读写记忆库，只调用 `PendingWrites` 队列方法。

## 验收

- `test/unit/pending-panel.test.ts`：渲染列表、来源计数、滚动窗口与空状态；光标移动、勾选、全选、单条确认/拒绝、批量确认/拒绝、异步结果刷新与失败继续；`Esc`/`q` 关闭。
- `test/integration/command.test.ts`：`/dual-mem pending` 打开面板并完成一次单条确认、一次单条拒绝、一次批量确认；状态栏折叠/展开在有候选时显示计数与明细，处理后消失。
- `npm run verify` 通过；`npm run check:english` 通过。

## 修订

- 2026-12-18：`/dual-mem confirm <id>` 与 `/dual-mem reject <id>` 子命令已移除，待确认项统一通过 `/dual-mem pending` 面板确认或拒绝；内部 `confirmPendingWrite` / `rejectPendingWrite` 继续供面板使用。
- 2026-12-18：多会话项目中的共享候选与会话本地待确认项的设计见 ADR-0033（`docs/adr/0033-multi-session-pending.md`）。
- 2026-12-20：面板布局与复核数据模型已由 ADR-0040 重做为纵向卡片工作台（ReviewItem v2、整包卡片、可选拒绝原因）；本 ADR 的扁平列表/底部详情布局被取代，面板入口与交互安全边界保留。见 `docs/adr/0040-review-item-v2-and-workbench.md`。
