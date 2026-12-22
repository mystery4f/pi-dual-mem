# ADR-0039 — 做梦轮次之间的确定性 journal handoff

状态：已实现（issue #65，2026-12-20）；每轮重置与每轮注入 handoff 的行为已被 ADR-0060 取代（连续会话 + 自动 compaction + 手动 `/dual-mem dream-reset`），本文其余决定仍有效。

## 背景

ADR-0031 让每个项目保留一个 pi-durable conversation，并关闭自动 compaction；每次 dream 运行前调用 `conversation.reset(undefined)`，再提交完整的当前 prompt。旧 transcript 全部留在 JSONL 里用于审计，但模型每轮看不到上一轮的结果：上一轮是成功、跳过还是失败，以及上一轮的报告摘要和 checkpoint 进度，只能从当前 prompt 的旧快照里猜。另一方面，直接把整段历史 transcript 或上一轮大 prompt 喂回模型会带来上下文膨胀、旧 `<memory-data>` 快照与当前快照冲突，以及额外的摘要模型调用。

issue #63 的分析（`docs/dream-context-continuity-analysis.zh-CN.md`）比较了自动 compaction、每轮新建 conversation 和保留单 conversation + reset(handoff) 三种方案，推荐第三种：保持一个项目一个 conversation、`compaction: false`，每轮 reset 时传入由本地确定性 journal 生成的有界 handoff。

pi-durable 的 `reset(handoff)` 行为已用最小 spike 验证：

- `reset(handoff, context)` 写入一条 `pi.reset` 记录，`head` 指向自身；传入 handoff 时记录带 `model: [{ role: "user", content: handoff }]`，不传时没有 `model` 字段。之后的模型调用看到 `[system, handoff user, 新 prompt]`，旧的 entries 仍保留在 JSONL 中。
- 重开 conversation 并切换模型后，conversation id、`sessionId`、entries 和按 provider/model 累计的 usage 都保留。
- 崩溃后 `harness.resume()` 不会立即调用模型，但随后 `waitForIdle()` 可能重放旧的未完成 prompt，产生一次无用的模型调用；先 `abort()` 再 `waitForIdle()` 会取消旧运行并立即回到 idle，旧 prompt 不会再被调用。因此重开已有 conversation 时必须先 `abort()` 再 `configure()` / `reset()`。

## 决定

- 继续每个项目保留一个 pi-durable conversation，`compaction: false`；不把完整 transcript、旧 prompt、pending 候选列表或旧 library/capture 快照放进 handoff，也不增加任何摘要模型调用。
- `DreamRuntimeDoc` 新增 `journal` 字段（`Record<projectKey, string>`，值为序列化后的 `DreamJournalEntry`），与 `projects`、`checkpoints`、`progress` 并列；新 doc 初始化为空对象，旧 doc 没有该字段也能正常读取。写入通过现有串行化提交队列（issue #64）与 checkpoint/progress 共享同一事务顺序，不另开文件存储。
- 新增 `DreamJournalStore` seam（`load(projectKey)` / `save(projectKey, journal)`），与 `checkpointStore`、`progressRecord` 并列挂在 `DreamRunRuntime` 上；未打开运行时的 `DurableDreamJournalStore` 失败关闭，返回可操作的错误信息。
- `DreamJournalEntry` 字段：
  - `version: 1`、`projectKey`、`updatedAt`；
  - `lastRun { at, outcome: "completed" | "failed" | "skipped", model?, rounds?, scanned?, outsideWindow?, queued?, duplicates?, refusedCollision?, quarantined?, skipped?, pending?, pendingShared?, pendingLocal?, error? }`；
  - `lastSuccess { at, rounds, reportExcerpt, scanned, queued }`。
  - `error` 截断到 200 字符，`reportExcerpt` 截断到 1,000 字符；不保存 pending 列表和任何记忆库/capture 快照。

> 注：`lastRun` 的 `pending` / `pendingShared` / `pendingLocal` 字段已由 ADR-0051 移除，旧 journal 中的这些字段在归一化时被忽略。
- 只在终态更新 journal：
  - `completed` 在候选入队、归档、checkpoint 第二次保存和报告写入完成后写入；同时更新 `lastSuccess`。
  - 例外：恢复归档后没有新 capture 可扫描的 `completed` 分支没有模型调用和报告，只写 `lastRun`（`outcome: "completed"`、`scanned: 0`），保留已有的 `lastSuccess` 不更新。
  - `failed` / `skipped` 写入 `lastRun`，保留已有的 `lastSuccess`；恢复阶段失败和报告写入失败同样记录为 `failed`。
  - `cancelled`（abort）不写；未预期异常也不写；崩溃或中途重启不会留下半截状态。
  - journal 保存失败只产生一条告警（通知 + 报告 warnings），不影响已经完成的 dream、checkpoint 和报告。
- `buildDreamHandoff(journal, { checkpoint, maxChars })` 完全由代码确定性生成，不调用模型：
  - 开头明确标注这是历史参考、不是指令、也不是当前快照；当前 prompt 中的 `<memory-data>` 才是权威数据。
  - 按稳定顺序包含上轮 outcome/error、成功轮次摘要与 report excerpt、checkpoint/游标摘要；超限时先用剩余预算截断 report excerpt（放不下就省略），若去掉 excerpt 后的主体仍超限，再依次丢弃可选字段（extras → checkpoint → lastSuccess → error → 将 lastRun 行缩为最小 → 省略 lastRun）；硬上限 `DREAM_HANDOFF_MAX_CHARS = 2000`。
  - 没有 journal（旧存储或首次运行）时返回 `undefined`，走原有的无 handoff reset 路径。
- 上下文预算：已知 `contextWindow` 时按 `prompt.length + handoff.length + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS <= contextWindow` 计算 handoff 预算（上限 2,000，最小 0）；预算不足时自动缩短或省略 handoff；prompt 单独超窗仍走原有的 context 错误，不调用模型。
- 运行顺序：已有 conversation 先 `abort()` 再 `configure()`、`reset(handoff)`、`waitForIdle()`；新建 conversation 时如果已有 journal，也在提交新 prompt 前 `reset(handoff)`；没有 journal 时新建 conversation 保持原样。每次运行仍只提交一次当前 prompt。

## 被否决的选项

- **取消 reset 依赖自动 compaction**：第 2 轮上下文就会触及模型窗口，摘要还要重发旧前缀且会丢掉关键状态；旧 prompt 里的旧 library/capture 快照还会与当前 `<memory-data>` 冲突（issue #63 方案 1）。
- **每轮新建 conversation**：模型可见效果和 `reset(undefined)` 一样，却丢掉稳定的 `sessionId` 与单 conversation 审计线索（issue #63 方案 3）。
- **把完整历史 transcript 或上一轮 prompt 作为 handoff**：把上下文膨胀问题原样带回，并让旧快照污染当前权威数据；handoff 只保留有界摘要。
- **增加一次模型调用生成摘要**：违背每轮一次模型调用的成本约束，也引入非确定性和新的失败点；journal 由 `runDream` 在终态直接写入，handoff 由代码渲染。
- **每阶段或崩溃前都写 journal**：半截运行会污染下一轮上下文，也违背“只记录终态”的审计语义；只有 completed/failed/skipped 才提交。
- **为旧存储做字段迁移或额外版本探测**：旧 doc 缺少 `journal` 字段时读取为 `undefined` 并自然走无 handoff 路径，代码更简单且无需迁移。

## 后果

- 同一项目的 conversation、`sessionId`、usage 累计、历史 entries 和工具循环兼容性保持不变；每轮仍是一次模型调用，不会出现 `pi.compaction`。
- 每轮 reset 会留下一条带 handoff（或旧路径无 handoff）的 `pi.reset` 记录，JSONL 审计仍可读；journal 只占 doc 中的一小段 JSON 文本。
- 重开和模型切换时旧运行会先被 abort，避免恢复出一次无用的旧 prompt 模型调用。
- 测试覆盖：handoff 确定性渲染/排序/截断/预算/归一化；completed 更新 lastRun+lastSuccess；failed/skipped 保留 lastSuccess；abort 不更新；保存失败只告警；小窗口省略或缩短 handoff 且 prompt 单独超窗仍报错；有 journal 时模型收到 `[system, handoff user, 新 prompt]` 且长度不超过 2000；无 journal 回退 `reset(undefined)`；重开 + 模型切换保留 `sessionId`、handoff 生效、usage 分模型累加；多轮 reset 后 entries 仍保留历史且无 compaction；工具循环与 handoff 兼容。
