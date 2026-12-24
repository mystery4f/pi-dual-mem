# ADR-0075 — 待确认审核模块（pending review）

## 背景

待确认事项有三套条目形状和三套动作：会话内存的 `PendingWrite`、提案 `PendingBundleEntry`、持久化的 `ReviewItem`。`PendingPanelOptions` 同时拿 `getItems` / `getBundles` / `getReviewItems` 和三对 `confirm` / `reject` 回调；`confirmPendingWrite` 与 `rejectPendingWrite` 是两份几乎一样的流程：对账、查 pending、处理过期、按来源取项目键、拿审核锁、执行、记决定。面板和命令层各自知道底层存储与 `origin` 分支。

## 决定

- 新增模块 `src/pending-review.ts`（领域词「待确认审核」），接口面只有一种普通数据条目和一个接口对象：
  - 条目带 `kind` 区分「待确认写入 / 提案 bundle / 审核条目」，其余字段平铺（id、标题、摘要、操作列表、创建时间、来源、状态）。
  - 动作按 id 调；拒绝透传现有 `RejectionInput`（可选拒绝码加备注）。
  - 模块管整套生命周期：列条目、汇总、元数据、对账、确认、拒绝。
  - 锁、动作前先对账、过期（已确认/拒绝）报错由模块内部统一处理。
  - `execute` / `onReject` 闭包藏在模块里，对外不暴露。
  - 返回值沿用 `PendingActionResult`（`ok`、`message`、可选 `state`）。
- 本地会话队列与共享池走同一个接口，模块内部按来源选底层存储，调用方不再写 `origin` 分支；`PendingWrites` 保留为模块内部的内存存储。
- 模块在 `src/index.ts` 像存储那样构造一次，传给命令选项和面板；`PendingPanelOptions` 的三组读回调与三对动作回调换成一个待确认审核接口，显示相关参数（主题、按键绑定、高度等）不动。
- 读列表的收集逻辑搬进模块一份、两边共用；`readRecallPending` 保留只读、不拿锁、不迁移的契约，仍供召回、注入与体检调用。
- 一次切换：`confirmPendingWrite`、`rejectPendingWrite` 和面板旧回调同一次改完删掉，不留兼容壳。
- 新边界用单元测试锁住：直接打模块接口，用假存储；现有命令层与面板测试保留。

## 被否决的选项

- **对外保留三种条目形状和三对回调**：面板与命令继续知道三种底层存储和来源分支，重复流程仍在。
- **本地队列与共享池分两个接口**：命令层继续写 `origin` 分支，面板继续拼多个来源。
- **锁与对账留给调用方**：重复的过期判断和对账调用散在各调用点。
- **先并存旧函数再迁移**：留下两条平行确认路径和兼容壳，违背单一入口。
- **把 `readRecallPending` 并入模块的拿锁路径**：召回与注入需要无锁、只读、不迁移的收集器，不能因并入而改变契约。

## 后果

- 面板、命令与汇总入口只依赖一个接口；底层存储与来源分支收在模块内部。
- 旧函数删除，调用点与测试同步切换。
- `GLOSSARY.md` 新增词条「待确认审核（pending review）」。
