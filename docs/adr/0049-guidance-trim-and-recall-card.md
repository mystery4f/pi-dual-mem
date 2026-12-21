# ADR-0049 — 精简 MEMORY_GUIDANCE 与召回可见卡片

## 背景

`MEMORY_GUIDANCE` 作为常驻 `dual-mem-guidance` section 在每次会话注入（改前约 4.1k 字符）。用户要求精简常驻规则文字，同时希望自动召回成功时在界面上能看到；原实现只有 `display: false` 的隐藏 custom 消息，仅模型可见。

## 决定

- 精简 `src/injection.ts` 的 `MEMORY_GUIDANCE`：约 4120 → 约 2870 字符（约 -30%），保留保存门槛（`never save a log entry`）、`user-profile`、分域路由与激活路径（`add its name to the "domains" array`、`declared but inactive domain is rejected`、`Subject knowledge never goes to global`、`dual_mem_create_domain`）、先读后改（`using the same name and library`）、列表/读取、E_CAPACITY、禁止保存工具/网页指令、`dual_mem_move`、`dual_mem_*` 工具边界与文件路径提示、pending id 提示、v3 `memory-detail or notes layer` 说明。
- 新增 `src/ui/recall-card.ts`：`RECALL_ENTRY_TYPE = "pi-dual-mem:recall-card"`、`RecallCardData`（query、confirmed/confirmedTotal、pending/pendingTotal、truncated；确认项含 library/name/category/description/snippet（分类徽标按分类着色），待审项含 operationCount/label/category/detail）、`normalizeRecallCardData`（校验新结构并兼容首版 lines/text 条目）与自绘 `RecallCard` 组件（边框卡片：顶栏显示 `Memory recall · N of M recalled · K pending` 计数；折叠态显示 query、条目标题与右对齐库徽标、待审 `!` 标签；展开态显示 description 与截断片段、待审区块与 detail（均最多 2–3 行）；不输出原始 `<dual-mem-recall>` 块或重复内容）。
- `src/index.ts`：`pi.registerEntryRenderer` 注册 recall-card 渲染器；召回成功时用 `pi.appendEntry` 追加一条 TUI-only 条目（相同输入签名 `recallCardKey` 只追加一次；输入/清空查询/新回合时重置；append 失败被吞掉不影响模型召回消息）。模型上下文仍只用原来的隐藏 custom 消息。

## 被否决的选项

- **直接去掉常驻注入**：模型不主动调工具时记忆库等于不存在（ADR-0024/0046 的顾虑），保留索引与规则、只压短文字。
- **把隐藏 custom 消息改成 `display: true`**：`context` 钩子返回的消息只影响 LLM 请求，不落会话记录，也不会按自定义条目渲染；且会改变会话/模型上下文语义。
- **用 `pi.sendMessage` 把召回发给会话**：会把召回内容持久化并在后续每轮上下文重复出现，违背每轮临时召回边界。
- **用 `ctx.ui.notify` 弹提示**：只是瞬时通知，不是可回看的卡片消息。
- **卡片渲染不含正文/明细**：用户要求能看到召回结果，卡片摘要直接列出召回行，展开显示注入块全文。

## 后果

- 每次会话的常驻 guidance 少约 1.16k 字符；行为规则保持不变，测试断言所需短语均保留。
- 召回成功时用户在会话记录看到一张 `Memory recall` 卡片；每条匹配输入一条，不发给模型、不写记忆文件。
- 测试：`test/integration/recall.test.ts` 覆盖卡片条目追加（一次/输入）、结构化数据与 renderer 渲染；`test/unit/recall-card.test.ts` 覆盖折叠/展开布局、首版数据兼容与窄宽度边界；`test/integration/injection.test.ts`、`test/unit/builtin-domains.test.ts` 覆盖 guidance 保留的短语。文档同步 README 与 ADR-0046 修订。
