# 做梦上下文连续性分析（#63）

日期：2026-12-20
状态：已按方案 2 实现（issue #65，2026-12-20）；后被 ADR-0060 取代（方案 1 的连续会话 + 自动 compaction + 手动 `/dual-mem dream-reset` 成为默认行为）。本文保留为历史分析，方案 2 的 per-round reset 行为不再生效。
关联 issue：<https://github.com/mystery4f/pi-dual-mem/issues/63>

## 结论

推荐**方案 2**：继续每个项目保留一个 durable conversation、继续关闭自动 compaction，但每轮 reset 时传入由确定性有界 journal 生成的 handoff 文本。不推荐取消 reset 改自动 compaction（方案 1），也不推荐每轮新建 conversation（方案 3）。

## 现状证据

- `src/dream-durable.ts` 的 `prepareConversation` 每轮先 `configure(agentConfig)`，再调用 `conversation.reset(undefined)`；`harness` settings 与 `agentConfig` 都设置 `compaction: { enabled: false }`，`maxTurns: 1`、`tools: []`。
- durable doc 目前保存 `projects`（项目到 conversationId）、`checkpoints`、`progress`。pi-durable 的 reset 会写 `pi.reset`，handoff 保存为 `model: [UserMessage]`，旧 entries 保留在存储中；JSONL 存储会把整段历史读入内存。
- 实测 `~/.pi/agent/dual-mem/dream-durable`：
  - 主项目 `main.jsonl` 约 11 MB、27 轮。
  - user prompt 平均 305,568 字符（max 约 326k）；assistant 平均 47k 字符。
  - doc `pi.usage` 累计 input 2,971,422 + cacheRead 131,328、output 319,252、cost $0.638（约 11.5 万 input tokens/轮，约 0.376 token/字符）。
  - 另一个项目 prompt 约 5 万字符/轮。
  - 根因：`buildDreamPrompt` 每轮都带完整 T0 history + 全部 library 快照，本身就是巨型 prompt。

## 方案对比

| 方案 | 做法 | 成本 / 风险 | 结论 |
| --- | --- | --- | --- |
| 1 | 取消 reset，依赖 pi-durable 自动 compaction | 第 2 轮上下文约 24 万 tokens，立即触发阈值/溢出；默认 `reserveTokens=16384`、`keepRecentTokens=20000`、`backgroundTokens=32768`；摘要还要把旧前缀整段重发（输出上限约 `0.8 * reserve` ≈ 13k tokens），双重成本且丢细节；旧 prompt 里的旧 library/capture 快照会与当前 `<memory-data>` 冲突；`overflow` 仅在 compaction enabled 时压缩重试，否则 model_error | 不推荐 |
| 2 | 保留每项目一个 durable conversation + 继续 `compaction: false`；每轮 reset 时带确定性有界 journal handoff | 需要新增 journal 持久化与 handoff 预算控制，但每次仍只有 1 次模型调用/轮，可利用上轮结果，且不依赖自动摘要 | **推荐** |
| 3 | 每轮新建 conversation | 与当前 `reset(undefined)` 的模型可见效果相同，但丢掉 `sessionId` 连续性与单会话审计 | 无收益，不推荐 |

补充现状：

- restart：每轮重新 open + resume；当前先 `waitForIdle` 再 `reset`，所以崩溃恢复出的旧生成可能先跑完再被丢弃（浪费）；journal 只在终态提交可避免半截状态。
- model switch：`configure` 改 provider/model/thinking，pi.provider 的 sessionId 跨 reset/模型切换保留；usage 按 provider/model 累加；小窗口模型需按当前 `contextWindow` 重算 handoff 预算。

## 具体设计（已按此实现）

- `DreamRuntimeDoc` 增加 `journal: Record<projectKey, string>`（序列化后的 `DreamJournalEntry`），与 `checkpoints` 分开保存，避免混入归档游标；本地非 durable 执行器不需要 journal（且已在 #59 移除）。
- seam：新增 `DreamJournalStore` 的 `load/save`（与 `checkpointStore`、`progressRecord` 并列）；只在 durable 实现。
- journal 字段：
  - `version: 1`、`projectKey`、`updatedAt`；
  - `lastRun { at, outcome: completed|failed|skipped, model?, error<=200, scanned?, outsideWindow?, queued?, duplicates?, refusedCollision?, quarantined?, skipped?, pending?, pendingShared?, pendingLocal? }`；
  - `lastSuccess { at, rounds, reportExcerpt<=1000, scanned, queued }`。
  - 不存 pending 候选列表（当前 prompt 已带 provisional pool，重复会陈旧），不存旧 library/capture 快照，不做额外模型调用。
- handoff 文本由 `buildDreamHandoff(journal)` 生成：标明是历史参考、当前 `<memory-data>` 为准；包含上轮 outcome/error、lastSuccess rounds/游标/计数、reportExcerpt。硬上限 `DREAM_HANDOFF_MAX_CHARS=2000`；超限时先用剩余预算截 report excerpt（放不下就省略），主体仍超限再依次丢可选字段（extras → checkpoint → lastSuccess → error → lastRun 最小行 → 省略 lastRun）；无 journal 时仍 `reset(undefined)`。
- 上下文适配：contextWindow 已知时按 `prompt.length + handoff.length + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS <= contextWindow` 计算预算；不足则缩短或省略 handoff（prompt 单独超窗仍走现有 context 错误）。
- 更新时机：completed 在排候选/归档/report 写完后 save；恢复归档后无新 capture 可扫描的 completed 分支只写 lastRun（scanned=0）并保留 lastSuccess；failed/skipped 保存 lastRun + lastError 且保留 lastSuccess；cancelled/abort 与崩溃不更新；save 失败只告警，不影响已完成的 dream。
- 保持 compaction disabled，不新增自动压缩；保留 raw transcript 审计（dream-view/entries 仍可读旧条目，报告文件仍在 `<dataDir>/dreams/<ts>.md`）。

## 验收测试

1. 有 journal 时 fake model 收到 `[system, handoff user, 新 prompt]`，无旧 prompt/library 快照，handoff 长度 <= 2000；无 journal 时没有 handoff user。
2. 长 report/error 截断与稳定排序。
3. completed 更新 lastRun/lastSuccess；failed/skipped 保留上次成功；abort 不更新。
4. 小 contextWindow 自动缩短或省略 handoff，不报 context 错误；prompt 本身超窗仍报。
5. 跨多轮始终 1 次模型调用/轮、无 `pi.compaction`、`compaction=false`。
6. 重开 + 模型切换 m→m2 保留 sessionId、handoff 生效、usage 分模型累加。
7. 模拟崩溃/重开确认 journal 未被半截运行污染，并校验/处理 resume 的旧完成。
8. 多轮 reset 后 `entries()` 仍含历史，且新 `pi.reset` 带 handoff。

## 实现前的 spike / 测量项

1. 用现有 durable transcript 统计真实 prompt/token 分布与 dream model contextWindow，模拟方案 1 N 轮成本与 compaction 次数（已有样本证明会爆，但需确认小项目阈值）。
2. 验证 pi-durable `reset(handoff)` 落盘形态、reopen/resume 行为、`compaction=false` 下 overflow 直接失败。
3. 验证 crash 后 resume + abort/waitForIdle 顺序，决定是否先 abort 未完成旧 submission。
4. 测 JSONL reopen 11MB 的耗时/内存，评估是否另开 storage 票。
5. 确认 journal 更新在 `runDream` 排候选后、runtime.close 前的最佳接入点。

## 与 #57 的衔接

未来 dream 工具循环与“reset + journal”兼容：历史查询工具可基于 durable `entries()` / report 文件，不必把完整 transcript 塞回 prompt；多轮工具调用需要另行评估 `maxTurns` 与 run 内 compaction。
## 实现记录（#65）
- 已新增 `DreamJournalStore`、`DreamRuntimeDoc.journal`、`buildDreamHandoff`、`dreamHandoffBudget` 与 `DurableDreamJournalStore`；终态写入、预算裁剪、旧存储无 journal 回退和重开 `abort` 顺序按本文设计落地，详见 ADR-0039。
- pi-durable spike 已验证 `reset(handoff)` 落盘为 `pi.reset` 附 `model: [user handoff]`、旧 entries 保留、重开/模型切换保留 `sessionId` 与按模型 usage；崩溃重开时 `waitForIdle()` 可能重放旧 prompt，先 `abort()` 可取消且不发生旧模型调用。
- 尚未测量大 JSONL（约 11 MB）重开耗时/内存；本轮只验证功能与崩溃恢复路径，存储性能评估留作后续事项。
