# ADR-0043 — 只读 `/dual-mem search` 命令

## 背景

`dual_mem_list_memories` 已提供带 IDF 加权的词法排序、命中字段与有界片段，但用户还需要在命令面板里直接搜索记忆，且不能启动一次会写入文件、调用模型或触发迁移的流程。列表工具读取多个库时需要解析项目键、按会话激活域决定范围，并保持与已有 `dual-mem` 子命令一致的只读保证；如果搜索自己复制一套分词/排序，列表与搜索的结果会随权重或分词调整而漂移。

## 决定

- 新增 `/dual-mem search <query...>`：位置参数合并成查询串（支持多词与 CJK 二元分词）；缺少查询或只有空白时显示用法并返回，不启动搜索。命令补全与帮助列出 `search` 子命令。
- 抽出共享词法搜索缝 `src/search.ts`：查询分词、字段准备、字段权重（name 3 / description 2 / body 1）与 IDF 排序、命中字段判定和有界片段生成。`src/memory-search.ts` 在它之上组装库读取、范围判定、并列打破与报告格式化；`dual_mem_list_memories` 与 `/dual-mem search` 共用同一套排序与片段逻辑。
- 搜索范围固定为 global 库、当前会话激活的共享域（会话分支里的域覆盖叠加 `resolveActiveDomains`）以及当前项目的 self 域；未激活的共享域和其他项目的 self 域不参与。每条命中显示所属库/域名、entry name、description、命中字段和正文有界片段，报告为纯文本，适配窄终端。
- 输出有界：最多返回 `SEARCH_RESULT_LIMIT = 5` 条命中；有更多命中时附一行截断说明与继续收窄查询的提示。v3 不提供分页或配置化条数。
- 只读与 fail closed：配置通过 doctor 使用的只读加载路径（`loadDoctorConfig`）取得；构造 `EntryStore` 直接读取条目目录，不调用会迁移旧布局的 `DomainLayout.resolve`/`resolveAll`，不保存配置、不写用量或调试日志、不建锁文件、不创建缺失目录；不调用模型/provider 或语义检索。数据目录缺失或不可读时返回可操作错误而非空结果；任一库读取失败时整次搜索按错误通知报告，不静默忽略。测试用目录快照证明运行前后无任何文件/目录变化。

## 被否决的选项

- **在命令里复制一份排序/片段实现**：会形成两套权重与分词规则，列表与搜索迟早不一致；抽出 `src/search.ts` 供两处共用。
- **复用语义/向量检索或调用模型**：违反只读、无 provider 调用的要求，也引入网络与耗时；保持纯本地词法搜索。
- **提供分页或配置化结果条数**：命令输出需要可预测且有界，v3 没有用户需求；固定上限并提示收窄查询即可。
- **为了取数据调用会迁移/修复的域存储 API**：可能在搜索期间创建目录或迁移旧布局，破坏只读承诺；直接读取条目目录并报告不可读错误。

## 后果

- 新增 `src/search.ts`、`src/memory-search.ts` 与 `/dual-mem search` 命令；单元测试 `test/unit/memory-search.test.ts` 与集成测试 `test/integration/search-command.test.ts` 覆盖范围过滤、排序与片段共享、截断、用法错误、缺失/不可读数据的 fail closed，以及启用 debug、存在迁移源数据时的零写入证明。
- README（中英文）、`skills/pi-dual-mem/SKILL.md`、`docs/scope-v3.md` 与 `docs/persistence-architecture.md`（中英文）记录该命令、范围与只读边界。
- 无新增配置键、无 schema 变更；未来若调整排序字段或片段长度，应继续修改共享缝并同时覆盖列表与搜索测试。
