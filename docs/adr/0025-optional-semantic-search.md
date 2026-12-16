# ADR-0025 — 可选语义检索路径（#21 设计）

## 背景

`dual_mem_list_memories` 目前只有确定性词法检索：拉丁词与 CJK 二元组、IDF 加权字段、子串匹配（`src/search.ts`、`src/tools/list-memories.ts`）。词法路径没有共享词的查询召不回目标条目：旧 15 条 holdout 中查询「限制 / 总体 / 共享领域」与目标 `容量上限` 的「预算键 / 容量策略 / 激活域」没有重合词。语义检索要作为可选路径补齐这类召回，同时保持词法路径为默认、可离线、可回归。

## 决定

### 默认与开关

- 默认关闭：未配置 provider 时，`dual_mem_list_memories` 的查询、排序、匹配字段与输出和现在完全相同，零网络、零模型调用。
- 用户级配置扁平键 `semantic.provider`：`null`（默认）或对象 `{ command: string, args?: string[] }`。项目级 `.pi/pi-dual-mem.json` 不能设置该键（`PROJECT_CONFIG_KEYS` 不含它）；非法值启动 warning 并回退 null，不换用其他 provider。
- provider 是用户显式配置的外部命令；插件自身不内置远程 API、不下载模型、不自动发现服务。命令是否需要网络或本地模型由用户配置决定，文档说明命令会收到查询词与条目文本。

### Provider 接口与协议

- 内部接口固定在 `src/semantic-search.ts`：`interface SemanticSearchProvider { embed(texts: readonly string[]): Promise<readonly number[][]> }`；测试注入 fake provider，不经过子进程。
- 默认命令 provider：用 `execFile` 直接执行，不经过 shell；JSON stdin `{ "texts": ["..."] }`，stdout 必须是等长数组的等维数字数组；非零退出、超时（固定 30 秒）、非 JSON、维度/长度不匹配都视为 provider 失败。
- 每次查询只把当前 query 与筛选后候选条目（按现有 `scope` / `domain` / `category` 过滤后）的 `name + description + body` 发一次给 provider；正文沿用条目 4,000 字符上限；不发送文件路径、会话记录或其他库。
- 不持久化向量、不写 `dataDir`、不新增缓存文件；一次调用内的向量只存在内存。后续若要缓存需单独 ADR，并说明隐私与失效策略。

### 检索行为

- 仅当 `query` 非空且 provider 配置成功时启用语义召回；无 query 的列表、排序与 `includeBody` 路径不调用 provider。
- 同时保留词法路径：先用词法得到匹配与分数，再用余弦相似度对候选条目补召回；相似度阈值固定为 0.35（不新增配置键，常量写进代码与文档）。语义命中在 `match` 中标记为 semantic，匹配字段沿用现有字段类型并另加来源标记。
- 排序：`relevance` 下把词法 IDF 分与语义相似度归一后合并（词法命中的条目优先，同分按语义相似度、再按原有顺序）；显式 `sort` 为 `created` / `updated` / `name` / `default` 时不改变排序，只影响是否算命中。
- provider 失败、超时或输出非法：工具结果不报错退出，追加 warning 文本并完全回退词法结果（结果与未配置时一致）；不产生空列表，不改变词法行为。
- 响应中保留现有 `matchedEntries`、分页、筛选、库用量与输出卡片；新增的只是命中来源与 warning 行。

## 被否决的选项

- **内置远程 embedding API**：默认会触网，违背「无显式配置零外部调用」；隐私与密钥管理都超出插件范围。
- **自动下载本地模型**：安装与首次查询时下载数百 MB 至 GB，测试与离线环境不可控；交给用户命令或外部工具。
- **持久化向量缓存**：需要版本、模型维度与失效策略，且把正文派生数据写进 `dataDir`；第一版先不引入。
- **默认启用语义并替代词法**：破坏可离线、可确定、可回归的默认路径，也让无 provider 用户行为改变。
- **新增 `semantic.threshold` 配置键**：一时不需要可调旋钮；固定 0.35 先经假 provider 与 fresh holdout 验证，不够再开票。

## 评估与验收

- 新建 fresh holdout（至少 15 条，不与旧 15 条 tuning 集重合），覆盖中文、英文、无共享词、混合词四类；记录查询、预期条目标识与作用域。
- 对比组：关闭 provider 的词法（A）、假 provider 语义 + 词法合并（B）；指标：recall@5、precision@5、无共享词查询召回、零 provider 调用断言、失败回退一致性。
- 验收：默认零调用；provider 关闭或失败时词法与现有测试完全一致；fake provider 测试覆盖召回、排序、阈值、非法输出回退与隐私边界（不传路径）；文档写明命令协议、隐私与容量影响；fresh holdout 结果入库。
- 本轮只记录设计，不改 `dual_mem_list_memories` 行为；实现票待设计签字后按上述切片拆开（配置与模块、工具接入、fake 测试与文档、fresh holdout）。

## 后果

- 配置与工具接口新增一个可选 provider 键和 warning 字段，不新增工具、不改变现有词法排序契约。
- 外部命令失败不会破坏列表；用户可在警告里看到原因。
- 隐私边界清晰：只有用户配置的命令能看到查询与条目文本；插件自身不联网、不下载。
