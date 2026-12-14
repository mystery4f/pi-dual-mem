# pi-dual-mem 范围（v2，草稿待签字）

状态：草稿，前提待重画。对应 issue #8。v3 已签字并交付（`docs/scope-v3.md`，ADR-0015/0016）：项目记忆换成领域记忆、条目改文件、注入只发索引，因此本文件里所有以「项目记忆」「MEMORY.md 行」「project 作用域」为前提的段落都已过时——保留作意图记录，重画前不切票、不写代码。v1 与 v1.1 的范围见 `docs/scope-v1.md`、`docs/scope-v1.1.md`。

## 已定前提

- 目标（issue #8）：不依赖模型显式调用 `dual_mem_upsert`，插件在对话过程中自己找出值得长期保存的内容；触发时机、用户确认、去重与容量策略在本文件定义。
- 候选只是提议：任何候选都进现有的待确认队列，由人用 `/dual-mem confirm` 落盘；收集器不绕过写策略直接写库（ADR-0010 的状态机，写入安全性见 ADR-0009）。
- 全局库只收绝对通用的事实，不收日志（ADR-0013）；单机、单次的事实不进任何库，收集器也不提议它们。
- 容量规则不变：不自动摘要、不自动淘汰（ADR-0007）。
- 注入快照仍按会话冻结（ADR-0004）；确认一条候选等于一次普通写入。
- 默认配置下整场会话零额外模型调用；要花模型调用的那部分必须显式开启并点名模型。
- 对外名字带前缀（ADR-0012）：新增的只有命令子命令、一个自定义消息类型和一组设置键，不加工具。

## 做（v2）

### 记录类型

| 字段 | 含义 |
|---|---|
| `id` | 队列里的序号，与今天的待确认写入同一套编号 |
| `scope` / `category` | 提议写入的作用域与类型 |
| `content` | 将写进库的那一行正文，不超过 500 字符 |
| `evidence` | 触发它的用户原句 |
| `source` | `heuristic`（规则收集）或 `model`（模型收集） |
| `createdAt` / `state` | 创建时间；`pending` → `accepted` 或 `rejected` |

候选复用待确认队列（`src/pending.ts` 的 `PendingWrite`），只多来源与证据两个字段，不另起一套状态机。候选只活在当前进程，会话结束即消失。

### 收集器一：规则收集（零模型调用）

- 触发：每个用户回合一次，在 `before_agent_start` 只扫描用户亲口说的那一段；不看助手的回复、工具结果、引用行、代码块。
- 识别：按句切分，一句里同时有「记忆线索词」和「陈述或命令的形态」才算。线索词覆盖中英文（记住、以后都、以后别、别再、一律、统一用、我习惯、我喜欢、我讨厌、always、never、from now on、remember、I prefer、make it a rule 等）；全角半角、大小写、空白先归一。
- 作用域：默认提议为 `project`；只有句子里带跨项目标记（所有项目、任何项目、一律、every project、always、never）才提议为 `global`，并且照样要人确认。
- 去重：与目标库现有条目做归一后的子串比对，命中则不提议；与队列里已有候选内容相同则不提议；相似但不同的条目随候选一起列出，确认时可以选替换而不是追加。
- 容量预检：提议前先算写入后的长度。会超限的候选照样列出，但带上「会超出 N 字符」和可缩短的条目，由人决定。
- 隐私：原句里有密钥形态的字符串（长随机串、token、密码赋值）就不提议；候选永远不进 wiki。
- 通知：一条 `ctx.ui.notify` 提示，加一条给模型看的隐藏自定义消息（customType `pi-dual-mem:candidate`），模型可以转告用户；注入的提示词文本不变，缓存前缀稳定。
- 上限：每个用户回合最多 1 条；队列里最多 `collect.maxPending` 条。

### 收集器二：模型收集（可选，默认关）

- 开关：`pi-dual-mem` 设置里的 `collect.model = { provider, id }`；不填就是关，关着就零调用。
- 触发：只在 `session_compact` 之后跑一次。输入是压缩摘要加最近若干条用户消息（有条数与字符上限），不读别的会话的转录。
- 输出：模型按库里同一套规则给出候选 JSON；插件校验形状、长度、作用域，再做与规则收集相同的去重和容量预检。解析失败只警告，不产生候选。

### 命令与设置

- `/dual-mem reject <id>`（新增）；`/dual-mem confirm <id> [global|project]`（确认时可以改作用域）；`/dual-mem status` 多一行待确认数量并标出来源。
- 设置都在 `pi-dual-mem` 下：`collect.heuristics`（布尔）、`collect.model`（对象或 null）、`collect.maxPending`（正整数）。非法值给 warning 并回退默认，沿用 `src/config.ts` 今天的做法。

### 文档与技能

- 新增 `docs/tools-v2.md`；插件自带的 `skills/pi-dual-mem/SKILL.md` 补 `collect` 三个键与排查顺序；`GLOSSARY.md` 的自动收集词条改为指向本文件。

## 不做（v2）

- 不经确认直接写库：自动写入与「绝对通用」的判断冲突，误写没人兜底。
- 不自动摘要、不自动淘汰、不合并条目：ADR-0007。
- 不读其他会话的转录来找记忆：旧插件的 dream 走过这条路（一次读最多 32 个会话文件、每个 256 KB，隔 24 小时或 5 个回合才跑），代价和隐私都不划算，本机也因此关着。
- 不从工具结果、助手回复、文件内容里收集：那些不是用户说过的话。
- 不做向量去重：条目量级用子串比对够用。
- 不做自动接受。

## 已知限制

- 由别的扩展或别的会话转进来的文本（通信消息、wiki 知识块）和用户亲口说的无法完全区分，靠第一人称线索词过滤，漏网的由确认兜底。

## 暂缓（解锁条件）

| 暂缓项 | 解锁条件 |
|---|---|
| 自动接受某一类候选（例如带跨项目标记的偏好句） | 有一份不少于 200 句的真实标注集，且规则收集的准确率不低于 95% |
| 候选跨会话保存 | 证明会话内丢失的提议多到值得存 |
| 向量化去重 | 条目数到几百条，且子串比对出现明显漏判 |
| TUI 候选卡片 | `registerMessageRenderer` 的用法在验证脚本里跑通 |

## 验收线

| 行为 | 证明 |
|---|---|
| 用户说「以后都别用 pnpm」，队列里出现 1 条 `project` 候选，证据是这句话，两个库都没有被写 | `test/integration/collector.test.ts` |
| 同一句话再说一遍不产生第二条；库里已有这句话时不提议 | `test/integration/collector.test.ts` |
| 只有用户亲口说的那段会被扫描：助手回复、工具结果、引用行、代码块都不产生候选 | `test/integration/collector.test.ts` |
| 带跨项目标记的句子提议为 `global`，其余为 `project` | `test/unit/collector.test.ts` |
| 含密钥形态字符串的句子不提议 | `test/unit/collector.test.ts` |
| 会超限的候选在确认前就被标出；确认后库不被写坏，返回与普通写入相同的「未保存」 | `test/integration/command.test.ts` |
| `/dual-mem confirm <id>` 走普通写入：容量检查、`.bak`、`changes.jsonl` 与卡片都和工具写入一致 | `test/integration/command.test.ts`、`test/integration/render.test.ts` |
| `/dual-mem reject <id>` 之后队列里没有它，库没有变化 | `test/integration/command.test.ts` |
| `collect.model` 不填时，整场会话模型调用数为 0 | `test/integration/collector-model.test.ts` |
| 填了模型时每次压缩恰好 1 次调用，输入有上限；模型输出不合法时 0 条候选且有警告 | `test/integration/collector-model.test.ts` |
| 没有候选的会话，注入文本与 v1.1 逐字节相同 | `test/integration/injection.test.ts` |
| `npm run verify` 全绿，英文门禁通过 | `scripts/check-english.mjs` |

## 切片顺序（草稿，签字后建票）

- 拒绝与来源：`/dual-mem reject`、队列带来源、`status` 显示数量。
- 规则收集：识别、去重、容量预检、通知。
- 模型收集：开关、触发、校验。
- 文档与技能。

## 待签字的问题

- 规则收集默认开还是关？建议开：零模型调用，只提议不写库。
- 模型收集放 v2 还是 v2.1？建议 v2.1：v2 只交零调用的规则收集。
- 候选只在会话内有效，还是跨会话保存？建议会话内。
- 通知形式：`notify` 一行字，还是 TUI 卡片？建议先 `notify`。
