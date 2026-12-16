# pi-dual-mem 范围（v2，草稿，已按 v3 重画）

状态：草稿待签字（2026-12-14 按 v3 重画；2026-12-16 按 issue #25 统一术语为「记忆整理（memory curation）」与 `curate.*` 配置键）。对应 issue #8。v3 已签字并交付：项目记忆换成领域记忆、条目改文件、注入只发索引（`docs/scope-v3.md`，ADR-0015/0016）。本文件的概念一律用 v3 的词：自身域（`self`）、共享域、全局库、条目文件。签字之前不重置 `.pi-plugin-chain-state.md`，不切票，不写代码。v1 与 v1.1 的范围见 `docs/scope-v1.md`、`docs/scope-v1.1.md`。

## 已定前提

- 目标（issue #8）：不依赖模型显式调用 `dual_mem_upsert`，插件在对话过程中自己找出值得长期保存的内容（记忆整理，memory curation）；触发时机、用户确认、去重与容量策略在本文件定义。
- 候选只是提议：任何候选都进现有的待确认队列，由人用 `/dual-mem confirm <id> [global|self|<domain>]` 落盘；整理器不绕过写策略直接写库（ADR-0010 的状态机，写入安全性见 ADR-0009）。
- 落点沿用 v3 领域模型：全局库（`global/entries/<slug>.md`）只收绝对通用的事实，不收日志（ADR-0013）；自身域（`domains/self/<编码后的项目键>/entries/<slug>.md`）收本仓库的事实，共享域（`domains/shared/<域名>/entries/<slug>.md`）收一类工作的事实（ADR-0015）。单机、单次的事实不进任何库，整理器也不提议它们。
- 容量规则沿用 v3：条目正文上限 4,000 字符、描述上限 200、每库索引预算 `indexCharLimit` 12,000、注入总预算 `injectionCharLimit` 30,000；超限时拒绝写入或按预算截断注入索引，不自动摘要、不自动淘汰（ADR-0007/0016）。
- 注入只发索引行（`dual-mem-global` / `dual-mem-domains` / `dual-mem-guidance`），快照仍按会话冻结（ADR-0004）；确认一条候选等于对目标库的一次普通条目文件写入：写 `entries/<slug>.md`、留 `.bak`、记 `changes.jsonl` 并按索引预算检查。
- 默认配置下整场会话零额外模型调用；要花模型调用的那部分必须显式开启并点名模型。
- 对外名字带前缀（ADR-0012）：新增的只有命令子命令、一个自定义消息类型和一组设置键（`curate.*`），不加工具。

## 做（v2）

### 记录类型

| 字段 | 含义 |
|---|---|
| `id` | 队列里的序号，与今天的待确认写入同一套编号 |
| `scope` / `domain` | 提议写入的库：`global`，或 `domain` 加自身域（省略域名）或共享域名 |
| `category` | 六类之一 |
| `name` | 条目名，≤120 字符，缺省取正文首句 |
| `description` | 一行描述，≤200 字符，缺省取正文首句 |
| `content` | 条目正文，≤4,000 字符 |
| `evidence` | 触发它的用户原句 |
| `source` | `heuristic`（规则整理）或 `model`（模型整理） |
| `createdAt` / `state` | 创建时间；`pending` → `accepted` 或 `rejected` |

候选复用待确认队列（`src/pending.ts` 的 `PendingWrite`），只多来源与证据两个字段，不另起一套状态机。候选只活在当前进程，会话结束即消失。

确认候选时按普通条目写入落盘：目标库的 `entries/<slug>.md` 出现新文件（或更新同名条目），旧文件留 `.bak`，`changes.jsonl` 记录一条带 `scope` / `domain` / `storePath` 的改动，下一会话或 `/dual-mem refresh` 后新索引行进入注入。

### 整理器一：规则整理（零模型调用）

- 触发：每个用户回合一次，在 `before_agent_start` 只扫描用户亲口说的那一段；不看助手的回复、工具结果、引用行、代码块。
- 识别：按句切分，一句里同时有「记忆线索词」和「陈述或命令的形态」才算。线索词覆盖中英文（记住、以后都、以后别、别再、一律、统一用、我习惯、我喜欢、我讨厌、always、never、from now on、remember、I prefer、make it a rule 等）；全角半角、大小写、空白先归一。
- 作用域：默认提议为自身域（`scope: "domain"` 且不带域名）；句子带跨项目标记（所有项目、任何项目、一律、every project、always、never）时提议为 `global`；句子点名一个已激活的共享域（例如「记进 pi-plugin」）时才提议到该域，未激活或不存在的域名不提议。三种都照样要人确认。
- 去重：与目标库现有条目文件的 `name`、`description`、正文做归一后的子串比对，命中则用 `dual_mem_upsert` 的同名更新语义列出「可替换哪条」，默认不提议；与队列里已有候选相同则不提议。
- 容量预检：提议前先算写入后的索引长度、描述长度与正文长度。会超限的候选照样列出，但带上「会超出 N 字符」和可缩短的条目，由人决定。
- 隐私：原句里有密钥形态的字符串（长随机串、token、密码赋值）就不提议；候选永远不进 wiki。
- 通知：一条 `ctx.ui.notify` 提示，加一条给模型看的隐藏自定义消息（customType `pi-dual-mem:candidate`），模型可以转告用户；注入的提示词文本与索引快照不变，缓存前缀稳定。
- 上限：每个用户回合最多 1 条；队列里最多 `curate.maxPending` 条。

### 整理器二：模型整理（可选，默认关）

- 开关：用户级 `<agentDir>/pi-dual-mem.json` 的扁平键 `curate.model = { provider, id }`；不填或 null 就是关，关着就零调用。项目级 `.pi/pi-dual-mem.json` 不能设置该键。设置值不合法时启动 warning 并回退为 null；不自动换用别的模型。
- 触发：只在 `session_compact` 之后跑一次；每次压缩恰好一次模型调用，失败只 warning，不阻塞会话。
- 输入与隐私：只读当前会话的状态——压缩摘要最多 6,000 字符，加上最多 5 条最近用户消息、合计最多 4,000 字符（每条最多 1,000 字符），只取 user 消息的文本块，忽略助手回复、工具结果、自定义消息、图片和其他会话文件。输入会发给所配置的 provider/model（可能是远程服务），因此开启前确认该隐私边界；候选只存在会话内的待确认队列，确认前不写库，也不发送给其他模型或 wiki。
- 输出：模型必须返回单个 JSON 对象 `{"candidates":[{"scope":"global"|"domain","domain":"...","category":"...","name":"...","description":"...","content":"..."}]}`；插件严格校验 JSON 形状、scope/domain（共享域必须是已定义且已激活）、category（七类之一）、name≤120、description≤200、content≤4,000，并拒绝多余字段。任一条不合法则整次输出作废、0 条候选并 warning。合法候选再走与规则整理相同的去重和容量预检，进入待确认队列并标 `source: "model"`。

### 命令与设置

- `/dual-mem reject <id>`（新增）；`/dual-mem confirm <id> [global|self|<domain>]`（确认时可以改落点）；`/dual-mem status` 多一行待确认数量并标出来源。
- 设置都在用户级 `<agentDir>/pi-dual-mem.json`（扁平键，`$schema` 指向仓库根的 schema）：`curate.heuristics`（布尔，规则整理开关）、`curate.model`（`{ provider, id }` 对象或 null）、`curate.maxPending`（正整数，队列上限）。项目级 `.pi/pi-dual-mem.json` 只允许 `domains` / `writePolicy`，不能设置 `curate.*`。非法值给 warning 并回退默认，沿用 `src/config.ts` 今天的做法。

### 文档与技能

- v2 不新增工具，因此不新增 `docs/tools-v2.md`；插件自带的 `skills/pi-dual-mem/SKILL.md` 补 `curate.heuristics` / `curate.model` / `curate.maxPending` 三个键与排查顺序；`GLOSSARY.md` 的记忆整理词条指向本文件并列出这些键。

## 不做（v2）

- 不经确认直接写库：自动写入与「绝对通用」的判断冲突，误写没人兜底。
- 不自动摘要、不自动淘汰、不合并条目：ADR-0007。
- 不读其他会话的转录来找记忆：旧插件的 dream 走过这条路（一次读最多 32 个会话文件、每个 256 KB，隔 24 小时或 5 个回合才跑），代价和隐私都不划算，本机也因此关着。
- 不从工具结果、助手回复、文件内容里收集：那些不是用户说过的话。
- 不做向量去重：条目量级用子串比对够用。
- 不做自动接受。
- 不自动创建共享域：域定义与激活仍由人写（ADR-0015）。

## 已知限制

- 由别的扩展或别的会话转进来的文本（通信消息、wiki 知识块）和用户亲口说的无法完全区分，靠第一人称线索词过滤，漏网的由确认兜底。
- 规则整理靠线索词，跨项目与共享域的判断是启发式；判错落点由确认时的 `[global|self|<domain>]` 纠正。

## 暂缓（解锁条件）

| 暂缓项 | 解锁条件 |
|---|---|
| 自动接受某一类候选（例如带跨项目标记的偏好句） | 有一份不少于 200 句的真实标注集，且规则整理的准确率不低于 95% |
| 候选跨会话保存 | 证明会话内丢失的提议多到值得存 |
| 向量化去重 | 条目数到几百条，且子串比对出现明显漏判 |
| TUI 候选卡片 | `registerMessageRenderer` 的用法在验证脚本里跑通 |

## 验收线

| 行为 | 证明 |
|---|---|
| 用户说「以后都别用 pnpm」，队列里出现 1 条自身域候选，证据是这句话，任何库都没有被写 | `test/integration/curate.test.ts` |
| 同一句话再说一遍不产生第二条；库里已有同名条目时列出可替换项而不是新增 | `test/integration/curate.test.ts` |
| 只有用户亲口说的那段会被扫描：助手回复、工具结果、引用行、代码块都不产生候选 | `test/integration/curate.test.ts` |
| 带跨项目标记的句子提议为 `global`，点名称已激活共享域的句子提议到该域，其余为自身域 | `test/unit/curate.test.ts` |
| 含密钥形态字符串的句子不提议 | `test/unit/curate.test.ts` |
| 会超限的候选在确认前就被标出；确认后库不被写坏，返回与普通写入相同的「未保存」 | `test/integration/command.test.ts` |
| `/dual-mem confirm <id>` 走普通写入：容量检查、条目 `.bak`、`changes.jsonl` 与卡片都和工具写入一致 | `test/integration/command.test.ts`、`test/integration/render.test.ts` |
| `/dual-mem reject <id>` 之后队列里没有它，库没有变化 | `test/integration/command.test.ts` |
| `curate.model` 不填时，整场会话模型调用数为 0 | `test/integration/curate-model.test.ts` |
| 填了模型时每次压缩恰好 1 次调用，输入有上限；模型输出不合法时 0 条候选且有警告 | `test/integration/curate-model.test.ts` |
| 规则整理在标注样本集上达到文档记录的精确率/召回率阈值 | `test/unit/curation-eval.test.ts`、`eval/curation/holdout.jsonl`、`docs/eval-curation.md` |
| 确定性回放夹具验证候选队列与确认/拒绝落盘决策，且不调用模型 | `test/integration/curation-replay.test.ts`、`eval/curation/replay.json` |
| holdout 刷新流程与基线记录可查 | `docs/eval-curation.md`、`scripts/eval-curation.mjs` |
| 没有候选的会话，注入文本与 v3 交付版逐字节相同 | `test/integration/injection.test.ts` |
| `npm run verify` 全绿，英文门禁通过 | `scripts/check-english.mjs` |

## 切片顺序（草稿，签字后建票）

- 拒绝与来源：`/dual-mem reject`、队列带来源、`status` 显示数量。
- 规则整理：识别、去重、容量预检、通知。
- 模型整理：开关、触发、校验。
- 文档与技能。

## 待签字的问题

- 规则整理默认开还是关？建议开：零模型调用，只提议不写库。
- 模型整理放 v2 还是 v2.1？建议 v2.1：v2 只交零调用的规则整理。
- 候选只在会话内有效，还是跨会话保存？建议会话内。
- 通知形式：`notify` 一行字，还是 TUI 卡片？建议先 `notify`。
