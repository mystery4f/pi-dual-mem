# ADR-0047 — 做梦 agent 整理已有记忆：合并、重写、删除

## 背景

做梦周期此前主要从 T0 捕获提出新条目候选；提示词要求每个 upsert 必须基于 T0 捕获证据，且只在持久行为变化时更新已有条目，模型几乎不会整理已有记忆。`dream_find_duplicates` 只按原始分词 Jaccard 计算（中文整句成为单个 token，默认阈值 0.6 几乎永不命中），`computeDeterministicFindings` 只列出跨库同名重复；合并也只能靠模型自己拼 upsert + delete bundle。

## 决定

- 做梦提示词（`buildDreamPrompt`）明确把「整理已有记忆」列为任务：合并重复或重叠条目、原地重写、删除过时条目。合并/重写基于被替换的已有条目，而不是 T0 捕获；必须保留所有持久事实并在 `reason` 中注明合并来源。删除只针对重复、过时或已被仓库文档覆盖的内容，不能仅因未使用或 stale 删除。
- 新条目准入规则保留：`Every new-entry upsert` 仍须基于 T0 捕获证据；`Memory admission` 限制的是新条目。
- 抽取共享确定性查重模块 `src/dream-duplicates.ts`：复用 `searchTerms` 的 ASCII 词与 CJK 二元组分词；名称归一相等记 1，其余取 Jaccard 与包含度的较大值（共享 token 少于 2 个记 0），默认阈值 0.5。`dream_find_duplicates` 与 `computeDeterministicFindings` 共用该模块；确定性结论新增 `nearDuplicates`（跳过全部同名的簇，避免与同名重复重复报告），提示词中以 `similar` 列出。
- 新增提案工具 `dream_propose_merge`（`DREAM_PROPOSAL_TOOL_NAMES.proposeMerge`）：参数为合并后条目的 `scope` / `domain` / `category` / `name` / `description` / `content` 与 `remove: string[]`（同一库中要删除的条目名）；一次筹备 upsert 与每个删除操作在同一 bundle 中。拒绝空 `remove`、`remove` 含目标名、未知分类；仍走 `stageProposal` 预检与 bundle 签名冲突检查。
- `dream_propose_upsert` 与 `dream_propose_delete` 的工具说明补充「重写已有条目」「重复或过时条目」。
- 所有提案仍只进入待确认 bundle，用户确认仍是唯一应用路径，不做自动合并。

## 被否决的选项

- 只在常驻 `MEMORY_GUIDANCE` 加提示词：用户要求不再向常驻提示词加字；整理属于做梦周期的一次性提示词与工具能力。
- 自动合并重复条目：内容合并需要语义判断，误合并会丢失事实；维持人工确认边界。
- 把合并留给模型手动拼 upsert + delete：容易漏删或 bundle 分组不一致；提供单工具原子筹备并复用预检。
- 改成向量或模型查重：增加模型调用成本与配置；CJK 二元组分词在确定性、零模型调用下已足够提供候选，由模型与用户最终判断。
- 只按 Jaccard 阈值：中文改写条目因长度差异 Jaccard 偏低；加入包含度并过滤单个共享 token。

## 后果

- 做梦提示词变长（仅 dream 运行时发送，非常驻），并多注册一个 `dream_propose_merge` 工具（共 19 个 dream 工具）。
- `DreamDeterministicFindings` 新增必填字段 `nearDuplicates`；确定性 findings 计算对所有条目做两两比较（活动库条目量级为百条）。
- `dream_find_duplicates` 默认阈值由 0.6 降为 0.5，并改为 CJK 二元组词 + Jaccard/包含度；已有同名命中语义不变。
- 测试：`test/unit/dream.test.ts` 覆盖近似重复 findings 与整理提示词；`test/unit/dream-tools.test.ts` 覆盖 CJK 近似重复与 `dream_propose_merge` 的合并 bundle 及拒绝情形。
