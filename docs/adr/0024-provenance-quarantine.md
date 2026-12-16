# ADR-0024 — 捕获记忆的来源标签与隔离区（#29 设计）

## 背景

自动收集（#8）引入两条新的写入路径：规则整理（`curate.heuristics`）和模型整理（`curate.model`）。两条路径都只把提案放进会话内 pending 队列，但排队项与实际确认后的条目在存储和展示上没有区别：没有来源标签，也没有信任分级。外部记忆系统的做法是保留未验证材料并隔离注入形状的文本，避免捕获内容变成系统提示里的指令。

现有契约必须保持：条目文件是手可编辑 Markdown（ADR-0016），frontmatter 由 `parseEntryFile` 严格校验已知键；pending 队列不写库；确认命令是唯一写入入口（`/dual-mem confirm` / `reject`）。

## 决定

### 信任级别

- `manual`：用户直接调用 `dual_mem_upsert`，或对 pending 项执行 `/dual-mem confirm` 后落库的条目。最高信任，可进入注入与索引。
- `model`：`curate.model` 产生的候选，只有在 `confirm` 之后才成为条目；未确认前只存在于 pending 队列。
- `capture`：`curate.heuristics` 或外部捕获入口产生的候选；同样只能经过 pending 队列，不能绕过 `confirm`。
- 旧条目（设计前已存在）迁移时标为 `manual`；迁移只写来源侧车，不改条目文件。
- 任何未知或缺失来源在运行时按 `capture` 处理，不写入注入。

### 展示与注入

- `/dual-mem read`、`/dual-mem audit` 与 `/dual-mem status` 显示每条条目的来源标签；pending 列表显示 `model` / `capture` 与候选项 id。
- 只有 `manual` 且已确认的条目进入会话快照与系统提示注入；`model` / `capture` 候选永不直接注入，只通过工具返回提示。
- 注入索引行不增加来源标签前缀，避免挤占每轮字符预算；未确认候选在工具输出里带明确“proposal only”标注。

### 隔离区

- 规则整理与模型整理在生成候选前先过内容安全扫描；命中以下任一类时不产生普通候选，而是写入隔离区：
  - 注入形状文本：伪造的 `<dual-mem-*>` / section 闭合标签、角色标记（system/developer/assistant）、系统提示覆盖句式。
  - 秘密形状文本：已知 token 前缀、`api_key = ...` / `password: ...` 赋值、Bearer token、私钥 PEM。
- 隔离区位置：`<dataDir>/quarantine/`，与 `entries/` 分离，不被条目扫描、注入、索引或备份树读取。每个隔离项保存 id、来源（`model` / `capture`）、命中规则、脱敏后的预览、原文本哈希、创建时间；原秘密不落盘。
- 管理命令：`/dual-mem quarantine` 列出项，`/dual-mem quarantine show <id>` 查看脱敏预览，`/dual-mem quarantine delete <id>` 删除。隔离项不能直接 confirm；需要用户重新手动输入或修正后走 `dual_mem_upsert`。
- 隔离区不调用模型、不联网，不进入会话快照。

### 存储

- 新增侧车 `<dataDir>/provenance.json`（版本 1，按“条目目录相对 dataDir 路径 + name”作键），记录 `level`、`source`（`upsert` / `confirm` / `curate-heuristic` / `curate-model` / `legacy`）、`createdAt`；不写在条目 frontmatter，不写 `changes.jsonl`，不改 `.bak` 语义。
- 写入遵循原子替换与锁（`withLock`）；`upsert`、`confirm`、`delete`、`move`、`undo` 维护归属：删除时移除，move 搬迁，undo 跟条目一起回滚或按条目恢复默认 `manual`。
- 侧车损坏时 fail closed：所有条目标为 `capture` 且不进入注入，`/dual-mem status` 报错路径，允许 `provenance reset` 重建为 legacy/manual。
- 写入失败不阻塞记忆正文保存，但该条按 `capture` 处理直到来源可确认。

## 被否决的选项

- **写进 frontmatter**：`parseEntryFile` 拒绝未知键，手改旧文件会失效；每次确认都改条目并刷新 modified，破坏备份与 undo 语义。
- **把隔离项写进 `entries/` 或 pending 队列**：条目扫描、注入和 confirm 都可能碰到它们，等于把不可信文本放进信任边界。
- **只在展示层加标签、不改注入门禁**：模型和捕获候选一旦被 confirm 就失去来源，无法判断条目是否来自不可信提取。
- **自动确认低风险候选**：绕过用户确认，违背 #8 的 proposal-only 约束。
- **隔离区保留原秘密便于复核**：把秘密写进侧车扩大泄露面；只留脱敏预览与哈希。

## 后果

- 条目文件格式、手编辑流程与工具调用签名不变；新增一个可丢弃的 provenance 侧车和一个隔离目录。
- `/dual-mem status`/`read`/`audit` 多一行来源信息；注入格式不变。
- 需要新增单测覆盖：来源传播（manual/model/capture）、候选不可注入、隔离规则与脱敏、损坏侧车 fail closed、move/delete/undo 归属维护，以及 `/dual-mem quarantine` 命令输出。

## 实施切片

- 来源侧车模块：读写、锁、原子替换、重置、move/delete/undo 钩子与损坏处理。
- 整理入口接入：heuristic/model 候选写入 pending 前做 quarantine 扫描；pending 记录来源。
- 命令与展示：read/audit/status 来源行；`/dual-mem quarantine` 子命令；技能文档同步。
- 测试与文档：上述单测、隔离泄漏回归、ADR 链接验收。

## 验收链接

- `test/unit/provenance.test.ts` — 来源侧车读写、锁与原子替换、重置、move/delete 归属。
- `test/unit/quarantine.test.ts` — 隔离记录存储、读取校验与内容扫描规则。
- `test/integration/provenance.test.ts` — upsert/confirm/move/delete/undo 归属传播、损坏侧车 fail closed 与 `/dual-mem status` 输出。
- `test/integration/provenance-acceptance.test.ts` — 来源标签展示、pending proposal-only、注入门禁、`/dual-mem quarantine` 命令与秘密脱敏回归。
- `test/integration/curate-quarantine.test.ts` — heuristic/model 候选来源、注入形状与秘密形状候选隔离、无泄漏回归。
- `test/integration/injection.test.ts` — 注入快照与预算回归（手动来源条目）。
