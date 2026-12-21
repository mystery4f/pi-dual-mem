# ADR-0033 — 多会话项目中的待确认项：共享候选与会话本地项

## 背景

一个项目可以被多个 pi 宿主会话同时打开。待确认队列 `PendingWrites` 目前是**每个会话一份内存队列**，但其中混放了两类来源不同的项：

- **共享候选**：dream 产生的 provisional candidate，持久化在 `<dataDir>/provisional/<encoded projectKey>/active/<id>.json`。每个会话启动时把 `pending` 候选载入自己的 `PendingWrites` 视图；任一候选被确认后归档，被拒绝后保留 `status: "refused"`。
- **会话本地项**：`writePolicy: confirm` 下的工具写入，以及 heuristic/model curate 在当前会话产生的待确认项；只存在内存里，不写入 provisional 池。

这带来三个问题：已载入共享候选的会话在另一会话确认/拒绝后仍显示旧项；状态栏计数按会话本地队列计算，不同会话可能不一致；面板操作时依赖锁和 stale 返回，但界面没有显式区分共享项和会话本地项。#42 已经为共享候选的 confirm/reject/归档加上了 per-candidate 文件锁与冲突检测；本 ADR 只定义多会话下的展示、对账和计数语义，不实现新行为。

## 决定

### 两类待确认项

- 共享候选的权威来源是项目 provisional 池的 `active/` 目录。`PendingWrites` 里的 dream 项只是本会话的视图缓存，不是第二份状态。
- 会话本地项只属于创建它的会话，不出现在其他会话的面板或计数里，会话关闭后丢弃；不新增本地待确认项的磁盘持久化。
- 视图项需要显式标出来源类别（共享/会话本地），不能只靠 `source === "dream"` 推断：共享项固定来自 dream，而本地项可以带 heuristic、model 或没有 source 的 confirm-policy 工具写入。展示层按类别显示 `shared` / `local` 标签，按候选原来的 source 显示来源明细。

### 对账与同步

- `session_start` 继续从 `provisionalStore.listActive(projectKey)` 载入 pending 的共享候选到视图；已存在的 id 不重复添加。
- 打开 `/dual-mem pending`、刷新状态栏和准备执行 confirm/reject 前，先做一次拉取式对账：读取权威池的 pending 候选，补入本会话缺失的共享项，移除已归档、已拒绝或已不存在的共享项；会话本地项保持不变。对账按 id 去重，不使用会话内缓存覆盖磁盘状态。
- 对账只在成功读取权威池后裁剪共享项；读取失败保留当前视图并稍后重试，不能因为一次读失败就把共享项清空。
- confirm/reject 返回 stale（候选已在其他会话处理）时，当前会话移除该共享项并刷新状态栏/面板，向用户显示 stale 提示，不把该项重新加回队列。
- 不引入跨会话 RPC、文件 watcher 或推送通知。其他会话的变更在下一个对账点（打开面板、刷新状态栏、执行动作）反映；控件计数允许在下一次刷新前短暂滞后。

### 面板与状态栏计数

> 注：本节的 pending 计数、状态栏展开片段与下一节的 `/dual-mem status` capture 行显示已由 ADR-0051 取代：所有界面统一使用 `PendingSummary`（`pending: N (shared X · local Y)`），status 不再显示 provisional pending，拒绝数标为 `legacy refused`。

- 状态栏折叠行 `pending N` 的 N 是本会话可见的唯一可操作 pending 项数：权威池中该项目的 pending 共享候选数 + 本会话本地 pending 项数，按 id 去重。`refused` 不计入 pending，继续在展开卡中单独显示。
- 状态栏展开行的 `pending` 明细与 `shared X` / `local Y` 片段使用对账后的同一份合并视图：`shared` 是项目共享的 pending 候选数（权威池），`local` 是会话本地 pending 项数；不得把已载入的共享候选再算成本地项。
- `/dual-mem pending` 面板展示合并后的待确认项：共享项带 `shared` 与原有来源/`proposal-only` 标签，本地项带 `local` 标签；顶部计数显示 `total N · shared X · local Y` 并保留按来源的计数。
- 面板每次确认/拒绝并刷新后重新对账；队列中没有可操作项时显示空状态并退出，行为与现有面板一致。
- `/dual-mem status` 的 capture 行继续显示权威池的 `provisional pending` 与 `refused` 数量；如果显示本会话可操作 pending 数，必须标明是本会话视图，不能与项目权威计数混为同一个数字。

### 并发与失败语义

- 共享候选的 confirm/reject 继续走 #42 的 per-candidate 锁、`withPendingCandidate` 事务和 stale 返回：同一候选只有一个会话成功，失败方返回 stale；不同候选可以并行操作。dream 运行开始时快照活跃候选签名，保存阶段跳过已消失的签名，保存返回 refused 时记 `refused-collision` 且不入队。
- 会话本地项不参与项目级锁，也不会被其他会话影响；两个会话可以各自拥有同名或相同描述的本地待确认项，各自执行后独立生效。
- 共享候选在面板打开期间被另一会话处理时，下一次对账或动作会移除它并展示 stale/刷新结果，不产生半写入。

## 验收与测试计划（实现阶段）

- 扩展现有多会话测试（见 `test/integration/dream-concurrency.test.ts`）：两个会话同项目，共享候选在双方可见，一方确认后另一方对账移除且计数更新；一方拒绝后另一方看到 refused 状态且不再显示为 pending；并发 confirm/reject 只有一个成功，失败方显示 stale 并清理视图。
- 扩展现有面板与控件测试（见 `test/unit/pending-panel.test.ts`、`test/unit/status-widget.test.ts`、`test/integration/command.test.ts`）：共享/本地标签、合并计数不重复、共享项被外部处理后刷新、会话关闭不保留本地项的语义。
- 现有 `npm run verify` 中的类型检查、lint、英文检查与全部测试继续通过。

## 不在本次范围

- 不实现跨会话实时通知、共享内存或 watcher；不做本地待确认项持久化；不改变 dream 扫描/捕获/模型调用设计；不改变 #42 的锁协议。
