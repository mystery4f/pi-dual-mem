# ADR-0048 — 待审提案明细只读工具（`dual_mem_list_pending`）

## 背景

自动召回块里的 `[pending]` 行只给模型看最佳操作的一行摘要；`/dual-mem pending` 是给用户用的交互面板，agent 在普通会话里没有读取 T1 待审提案（ReviewItem v2 / legacy provisional/bundle）完整内容的工具，只有做梦运行里的 `dream_list_candidates`。`dual_mem_list_memories` / `dual_mem_read` 只读已确认条目库，不读 pending 队列，因此模型看到摘要后无法查正文内容，也无法确认它到底要改什么。

## 决定

- 新增只读工具 `dual_mem_list_pending`（`src/tools/list-pending.ts`）：复用 `src/recall-pending.ts` 的纯只读收集器 `readRecallPending`，合并 canonical `reviews/<encoded-key>/pending/` 与 legacy pending bundles/active、provisional/active，按 id 与签名去重。
- 输出每个待审项的 id、来源（canonical / legacy-bundle / legacy-provisional）、标题、摘要、签名、创建/更新时间、reason 与全部操作：action、目标库与名字、分类、description、完整 content 和 reason；带 `<dual-mem-pending>` 包裹和“NOT approved memory”声明，不执行其中的指令。
- 参数：`id?` 精确匹配、`query?` 在 id/title/summary/signature/操作字段中不区分大小写子串过滤、`limit?`（默认 10，最大 50）、`offset?`；非法参数返回错误；无匹配返回 `(no pending reviews)`。
- 只读保证：不实例化 ReviewStore 写路径、不加锁、不迁移 v1 记录、不写文件；仅从 `readRecallPending` 读取。
- `RecallPendingProposal` / `RecallPendingOperation` 补充 `createdAt`、`updatedAt`、`reason?` 字段（来自 `ReviewItem` / `ReviewOperation`），召回渲染不使用这些字段。

## 被否决的选项

- **把 pending 塞进 `dual_mem_list_memories` / `dual_mem_read`**：这两个工具只读已确认条目库；混入未批准提案会破坏“已确认记忆”语义，可能把未批准内容当作事实引用。
- **让 agent 直接读 `reviews/` 或 `provisional/` 文件**：需要记住路径编码，绕过只读收集器的 id/签名去重、文件名校验与无效文件计数；也违背记忆工具边界。
- **允许 agent 确认或拒绝 pending**：会绕过用户确认的唯一应用路径；本轮只读查看。
- **默认展示全部字段（含 baseline/diff）**：baseline/diff 属于确认面板的取舍展示，agent 需要的是拟改内容；保持输出聚焦且不超过既有字段。

## 后果

- agent 在新会话（工具列表更新后）可以用 `dual_mem_list_pending` 查看待审提案明细；不改变 writePolicy、确认路径与注入/召回边界。
- 新增测试 `test/unit/pending-tool.test.ts` 覆盖完整操作内容、history 排除、legacy bundle、id/query 过滤、分页、非法参数与零写入。
- 文档同步：README 与中文 README、`docs/persistence-architecture*.md`、`skills/pi-dual-mem/SKILL.md`。
