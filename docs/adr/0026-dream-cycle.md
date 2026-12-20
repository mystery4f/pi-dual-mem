# ADR-0026 — 手动做梦周期（#36 设计草稿）

## 背景

记忆整理（`curate.heuristics`）只在用户说话时按句子抓候选，它不做跨条目去重、不合并重复内容、不清理低使用条目，也不评估现有记忆是否值得继续保留。`/dual-mem audit` 能列出文档化、超长、同名条目，但它不读正文语义，也不产生候选。

外部系统 sleep 的做梦周期提供了一个可参考的形状：有预算地读近期材料 → 产出报告与候选 → 人工 promote/refuse 后才进入长期层。本仓库已有的信任边界必须保持：候选只进 pending 队列，`/dual-mem confirm` 是唯一写入入口；模型输出不可信，先过隔离扫描；注入只读 `manual` 条目（ADR-0024）。

本轮只做手动触发；夜间定时与会话结束自动触发另开票（见文末）。

## 决定

### 触发与命令

- 新增命令子命令 `/dual-mem dream-run`，手动执行一次做梦周期；不新增工具，不新增自动触发。
- 默认关闭：用户级配置 `dream.model` 缺失或为 `null` 时，命令只提示如何配置，不调用模型、不写报告。
- `dream.model` 为独立配置键，形状 `{ provider: string, id: string, thinking?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max" }`；不复用 `curate.*`。项目级 `.pi/pi-dual-mem.json` 不能设置该键。
- 模型调用失败、模型未找到、未配置认证、输出非法 JSON 时，命令提示原因并结束；不产生候选，不写半成品报告。

### 输入（有预算）

- 读取 `DomainStores.resolveAll(ctx)` 的每个库：全局库、当前激活的共享域、自身域。
- 每个条目提供：库标签、name、description、category、body（单条最多 4,000 字符）、来源级别（`manual` / `model` / `capture`）、用量计数（injections / reads / lists / lastUsedAt）。
- 同时计算确定性线索，供模型和报告使用：
  - 跨库同名或归一后同名的重复组；
  - 从未被使用过的条目（injections = 0、reads = 0 且 lists = 0），以及长期未使用的条目；
  - 每个确定性线索分组最多展示 8 条，超出时追加省略计数汇总；
  - 索引接近或超出预算的库。
- 当前会话最近 5 条用户消息（合计最多 4,000 字符，单条最多 1,000）作为“提炼偏好与事实”的补充信号；不读其他会话转录、不读工具结果、不读助手回复。
- 整个提示词有固定字符预算（24,000 字符）；超出时先截断正文，保留条目名、描述、来源与用量。条目正文按“数据”分隔并明确告诉模型不得执行其中的指令。
- 提示词包含记忆准入规则：只允许持久、可复用、非显然的偏好/规则/坑/决策/架构事实；禁止仓库变更日志与状态内容（提交、issue/PR 状态、配置迁移记录、发布说明、纯文档/ADR 指针、近期工作摘要），并把已拒绝候选作为反例。

### 模型输出与校验

模型只返回一个 JSON 对象：

```json
{
  "report": "markdown string",
  "candidates": [
    {
      "action": "upsert",
      "scope": "global",
      "category": "preference",
      "name": "...",
      "description": "...",
      "content": "...",
      "reason": "..."
    },
    {
      "action": "delete",
      "scope": "domain",
      "domain": "pi-plugin",
      "name": "existing entry name",
      "reason": "..."
    }
  ]
}
```

- `report` 非空且不超过 8,000 字符；`candidates` 最多 10 条。
- 仅含 `report` 键的 JSON 等价于 `candidates: []`；多余顶层键、非数组 `candidates` 或格式错误的候选仍拒绝整个响应。
- `action` 只允许 `upsert` / `delete`；未知键、缺字段、多余字段一律拒绝整个响应（与旧模型整理相同的严格校验）。
- `upsert` 校验 scope、domain、category、name、description、content 的上限，且共享域必须已定义并处于激活状态；`delete` 的 `name` 必须在目标库存在。
- `reason` 可选，最多 200 字符；只用于展示，不写入条目。
- 候选文本（name、description、content、reason）在进入 pending 前过 `scanTextForQuarantine`；命中时写入隔离区（source `model`），不产生普通候选。
- 候选与队列里已有候选按“动作 + 目标库 + name”去重；`curate.maxPending` 是待确认 dream 候选的积压预警阈值，不是丢弃门槛：达到或超过阈值时仍调用模型并继续入队新候选（重复、拒绝冲突、隔离与无效内容过滤保持不变），并在报告与 `/dual-mem status` / `/dual-mem pending` 面板显示待确认 dream 数量与积压警告。

### 报告与候选

- 报告写入 `<dataDir>/dreams/<timestamp>.md`，内容包含：生成时间、模型、扫描的库与条目数、确定性线索、模型报告、候选清单、隔离与跳过原因。报告不进入注入、不进入条目库、不参与索引。
- 命令完成时用 `ctx.ui.notify` 显示报告路径、候选数量、隔离数量和报告首行摘要。
- 候选进入现有 `PendingWrites`：
  - `source: "dream"`，`provenance: "model"`，`proposalOnly: true`；
  - 描述格式 `dream upsert <库> (<category>): <name>` 或 `dream delete <库>: <name>`；
  - 不自动确认、不自动写入、不绕过 `writePolicy`。
- 合并重复项不新增“merge”动作：模型提出一条合并后的 `upsert`，再为每个重复项提出 `delete`；用户逐条确认。报告说明这不是跨文件原子操作。
- 确认后的写入语义：
  - `upsert` 走现有 `EntryStore.upsert`，来源记为 `manual` / `curate-model`（人工确认提升为可注入的 `manual` 级别），写 `changes.jsonl`，刷新状态栏；
  - `delete` 走 `EntryStore.delete`，移除来源记录、删除用量计数、写 `changes.jsonl`。
- 确认前 pending 列表显示 `model` 与 `proposal-only`，与规则整理的 `capture` 候选一致；确认后才成为普通条目。

### 状态与展示

- `/dual-mem status` 的 pending 摘要增加 `dream` 计数（沿用 `formatPendingSummary` 的来源分桶）；待确认 dream 候选达到或超过 `curate.maxPending` 时显示积压警告（仅提示，仍继续入队新候选）。
- `/dual-mem` 的用法行、自动补全与技能文档同步加入 `dream`。
- 不新增 `dream.status` 子命令；最后一份报告的路径由命令输出和 `dreams/` 目录承担。

## 被否决的选项

- **自动确认或自动写入**：做梦输出是模型判断，必须人工确认；自动写入会把错误与注入风险直接放进长期记忆。
- **夜间定时 / 会话结束自动触发放进本轮**：定时与自动触发涉及调度、成本、去抖和并发，单独开票（见文末）。
- **直接复用 `curate.model`**：该键属于已删除的模型整理路径，重新启用会让“整理”与“做梦”的触发和语义混在一起；用户已选择独立 `dream.model`。
- **新增 `dream.maxCandidates` / `dream.maxInputChars` 等旋钮**：第一版用常量固定，等真实使用证明需要再开票。
- **让模型直接输出文件改动或 patch**：校验面太大，且绕过条目写入路径与来源记录；只接受结构化候选。
- **把报告写进条目库或注入**：报告是分析产物，不是记忆条目，不能污染索引与注入预算。
- **跨库原子合并**：条目文件是独立 Markdown，跨文件事务需要新的锁与回滚协议；第一版逐条确认，报告说明部分成功。

## 后果

- 新增一个用户级配置键 `dream.model`、一个命令子命令、一个报告目录 `<dataDir>/dreams/`、一个 pending 来源 `dream`。
- 默认行为不变：未配置 `dream.model` 时零模型调用、零文件写入。
- 模型输入包含记忆正文与最近用户消息；只有用户显式配置并手动执行命令时才会发送，文档必须写明这一点。
- 确认后的做梦条目按 `manual` 处理，可进入注入；未确认候选永不注入。
- 需要新增测试：提示词预算与截断、严格 JSON 校验、重复/低使用线索、报告写入、候选入队与去重、隔离命中、确认 upsert/delete 的来源与变更日志、未配置模型零调用。

## 实施切片

- 配置与 schema：`dream.model` 解析、warning、用户级限制、`pi-dual-mem.schema.json`。
- 做梦模块：快照读取、确定性线索、提示词、严格校验、报告写入；模型 provider 通过注入的工厂创建，测试用 fake provider。
- 候选与写入：`PendingSource` 增加 `dream`；抽出可复用的候选写入助手，支持 upsert 与 delete 的 provenance、变更日志与用量清理。
- 命令与展示：`/dual-mem dream-run`、自动补全、用法行、pending 摘要、技能与文档同步；命令立即返回并在后台运行，重复执行时提示已在运行，provider 调用 180 秒超时并中止。
- 测试与验收：上述单测与集成测试；`npm run verify` 通过。

## 验收链接

- `test/unit/dream.test.ts` — 提示词预算、确定性线索、JSON 校验边界、报告文件。
- `test/integration/dream.test.ts` — 命令端到端：fake provider、候选入队、确认 upsert/delete、隔离、队列上限、未配置模型零调用。

## 未来票（不在本轮）

- 夜间定时触发做梦（调度、成本上限、跳过与退避）；已由 ADR-0029 实现。
- 会话结束自动触发做梦（去抖、最小间隔、只在有新记忆活动时运行）。
- 用回放任务测量记忆效果（同任务记忆开/关对比），对应 sleep 的 replay。
