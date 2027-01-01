# pi-dual-mem 范围（v3：领域记忆）

状态：已签字（2026-12-14）。签字后按末节「切片顺序」建票；实现在独立会话，验收按「验收线」逐条核对。v1 与 v1.1 的范围见 `docs/scope-v1.md`、`docs/scope-v1.1.md`；v2 记忆整理（旧称自动收集）顺延到 v3 交付之后，草稿中的 `project` 前提按本文件重画。同日二签修订：条目改文件、注入只发索引（ADR-0016），相关章节已按修订改写；2026-12-15 三签修订：内置域 `pi-plugin` 与自动激活（ADR-0018）。修订前文本见 git 历史。

## 已定前提

- 记忆按「领域」组织，不按仓库组织。一个项目激活多个域：一个自身域加若干共享域。
- 三种记忆库：`global`（绝对通用，保留现状）、自身域（当前项目专属，自动存在）、共享域（按名字复用，跨项目共享）。
- 自身域是普通领域之一，不是旧「项目记忆」换皮：它没有独立的作用域语义，只是默认激活、默认写入的那个域。
- 多仓库共享记忆的诉求由领域覆盖：多个仓库要么手写同一 `projectKey` 落进同一自身域，要么激活同一共享域；不再单独设计「项目分组」声明。
- 全局库规则不变（ADR-0013）：只收在任何项目、任何机器、任何时刻都成立的事实，不收日志。
- 项目激活哪些共享域，由项目 `.pi/pi-dual-mem.json` 的 `domains` 声明；项目没写这个键时用用户级 `pi-dual-mem.json` 的 `defaultDomains`，项目列表存在则整份替换。内置域由插件按仓库特征自动激活（ADR-0018），用户自定义域仍只靠显式声明。
- 模型按注入的域名与说明选择写入目标；不填域名时写入自身域。
- 注入预算封顶每轮成本：全局与激活域的索引行合计受 `pi-dual-mem.injectionCharLimit`（默认 30,000 字符）限制；每库索引另受 `indexCharLimit`（默认 12,000）。
- 注入快照仍按会话冻结（ADR-0004 的前提保留，快照内容改为多域）。
- 记忆条目是文件不是行：一条一个 `entries/<slug>.md`（frontmatter：`name`、可选 `description`、`type`、`created`、`modified`），正文上限 4,000 字符；注入只发索引行，正文按需读（ADR-0016，取代 ADR-0002 / 0014 的格式、ADR-0007 的容量语义）。

## 做（v3）

### 概念与存储

| 项 | 决定 |
|---|---|
| 全局记忆 | `global/entries/*.md`；索引预算 `indexCharLimit` 默认 12,000 |
| 自身域 | 每个项目自动一个，身份沿用项目键（ADR-0005）；存储从 `projects/<编码后的项目键>/` 迁到 `domains/self/<编码后的项目键>/`（条目在 `entries/` 子目录；自身域与共享域分子目录，手写 `projectKey` 与域名同名也不会相撞） |
| 共享域 | 名字形如 `pi-plugin`、`git`；存储 `domains/shared/<域名>/entries/`；域名规则 `^[a-z][a-z0-9-]{0,63}$`；保留名 `self`、`global` 不能作域名 |
| 域激活 | 项目级 `.pi/pi-dual-mem.json` 的 `domains`：`["pi-plugin", "git"]`，顺序即注入顺序；缺这个键时用用户级 `pi-dual-mem.json` 的 `defaultDomains`，存在则整份替换；自身域永远激活，不在列表里写 |
| 容量 | 不设每库总字符上限；写入限制按每条正文/描述上限与索引预算执行（ADR-0016） |
| 预算 | 索引每库 `indexCharLimit` 12,000、全局与激活域合计 `injectionCharLimit` 30,000；正文每条 `entryBodyCharLimit` 4,000、`descriptionCharLimit` 200；索引超限截断注入，正文 / 描述超限拒绝写入 |
| 域名显示 | 自身域的显示名取项目根目录名（如 `pi-dual-mem`）；工具里用 `self` 指代自身域 |

### 存储布局

```text
<dataDir>/
  global/
    entries/<slug>.md
  domains/
    self/<编码后的项目键>/         自身域；旧 projects/<键>/ 改名而来
      entries/<slug>.md            每条一个文件，frontmatter 含 name/type/created/modified
    shared/<域名>/                 共享域
      entries/<slug>.md
  changes.jsonl                    单份改动日志，记录带 scope / domain / storePath
  projects/                        旧目录，改名后不再使用
```

- 设置不进数据目录，也不进 pi 的 `settings.json`：用户配置在 `<agentDir>/pi-dual-mem.json`（扁平键），项目激活在项目 `.pi/pi-dual-mem.json`（只允许 `domains`、`writePolicy`）；两份都带 `$schema` 指向仓库根的同名 JSON Schema。
- 会话快照不进数据目录：存在会话记录（`pi-dual-mem:snapshot`）里。
- 每个库一个 `entries/` 目录；每库一把 `.lock`；改写单条直接在 `entries/<slug>.md` 写盘，不自动生成 `.bak`；日期进 frontmatter，`MEMORY.md.dates.json` 废除；`changes.jsonl` 与 `undo` 的语义见迁移一节。

### 域定义与激活

- 域定义只在用户级设置里写，避免同一域名在不同仓库定义成不同含义；项目里只声明「用哪些」。
- 激活列表里的域名没有定义、定义非法或说明为空时：启动时 `ctx.ui.notify` 警告，该域跳过，其余照常注入。
- 激活列表重复项去重；顺序保留第一次出现的位置。
- 删除一个域定义不会删除磁盘上的 `MEMORY.md`，只是不再注入；文件保留供恢复。
- 域的定义与激活都不进仓库记忆库的文件系统之外：定义在设置、内容在数据目录。
- 内置域：定义随插件发布（四条，各带一句英文说明，显示在 Active domains 索引里），无需写进 `domainDefinitions`；用户写了同名定义则覆盖内置说明（ADR-0053）：
  - `pi-plugin` — Pi extension and plugin development and runtime behavior: extension API, tool/command/prompt-section registration, card and panel rendering, settings and env keys, package layout, and startup or load failures (extension load/parse errors, conflict markers in a locally installed plugin checkout). Never facts about one specific plugin's product behavior or project-specific paths
  - `git` — Git workflows and repository conventions: branching, merging and conflict resolution, commit and PR hygiene, release practices, and dirty-worktree handling
  - `java` — Java code conventions, build tools, testing and runtime pitfalls in Java projects
  - `typescript` — TypeScript code conventions, type-system patterns, and build and test tooling pitfalls in TypeScript projects
- 自动激活条件（ADR-0018；仓库根 = 从 cwd 向上第一个含 `.git` 的目录，没有 `.git` 时取 cwd）：
  - `pi-plugin`：仓库根 `package.json` 中 `pi` 清单声明了 `extensions` / `skills` / `prompts` / `themes` 任一字符串数组字段；或 cwd 位于 pi home（`<home>/.pi`，即 `agentDir` 的上一级且该级目录名为 `.pi`）。
  - `git`：cwd 向上找到含 `.git` 的目录（位于 git 仓库内）。
  - `java`：仓库根有 `pom.xml`、`build.gradle`、`build.gradle.kts`、`settings.gradle`、`settings.gradle.kts` 之一。
  - `typescript`：仓库根有 `tsconfig.json`，或仓库根 `package.json` 的 `dependencies` / `devDependencies` / `peerDependencies` 含 `typescript`。
- 自动激活的域去重后追加在显式列表末尾，不改变显式项顺序；不设关闭开关；`/dual-mem status` 在对应域行标 `(auto: <原因>)`。
- 自定义域识别（ADR-0019）：用户级 `domainDetectors` 提供零代码默认实现，键为域名，规则写 `description` 与 `os` / `hostname`；字段间 AND、数组内 OR，至少一个条件，项目配置不能设置该键。
- `*.domain.ts` 检测器放在 `<agentDir>/dual-mem/domain-detectors/`，默认导出 `{ name, description, detect(): boolean }`；插件扫描顶层文件，用 Node 原生类型擦除加载，首次使用生成 `tsconfig.json`（paths 指向 `pi-dual-mem/domain-detector`），已有文件不覆盖。
- 自定义检测的激活顺序在显式列表与内置域之后：`domainDetectors` → `*.domain.ts`，按域名去重；`/dual-mem status` 标 `(auto: os …)` / `(auto: hostname …)` / `(auto: detector <文件名>)`。加载失败、导出错误、抛错或返回非布尔值只警告并跳过，不影响其他域。

### 建域与录入

- 建域两个入口：工具 `dual_mem_create_domain`（`name` + `description`，写用户级设置；已存在、非法名、保留名报错）与斜杠命令 `/dual-mem domain new <name> <说明>`，共用同一段写设置代码，写前留 `.bak`。
- 查看域：`dual_mem_list_domains` 返回已定义域、是否被当前项目激活、条目数；命令行只看 `/dual-mem status` 的激活域。
- 录入记忆只走模型：`dual_mem_upsert` 带 `name`（必填，≤120 字符）、可选 `description`（≤200）、`content`（正文，≤4,000）与 `scope` / `domain`；不做人用录入命令。人工兜底是直接增删 `entries/*.md`，绕过校验、去重与改动日志。
- 激活不做工具与命令：只改项目 `.pi/pi-dual-mem.json`，一个项目只做一次。
- 明细并入条目正文：没有独立 `notes/` 文件；正文上限 4,000 字符，写不下的事实该进仓库文档（ADR / scope），不该进记忆（ADR-0016）。
- 存量提升：迁移完成后提供一次性脚本，扫描各自身域条目、按域名关键词列出候选（默认只打印，`--approve <编号>` 才搬），逐条由用户批准，不做自动判断。

### 注入与快照

- 固定 section 从三段改为三段：`dual-mem-global`、`dual-mem-domains`、`dual-mem-guidance`；不再设置 `dual-mem-project`。
- `dual-mem-domains` 的内容按「`Active domains` 索引 → `## domains/shared`（共享域按激活顺序，每域 `### <域名>`，空域不出块）→ `## domains/self`」拼接，每块是索引行（不是全文）：

```text
Active domains:
- this project — the current repository's own memory
- pi-plugin — Pi extension and plugin development and runtime behavior: extension API, tool/command/prompt-section registration, card and panel rendering, settings and env keys, package layout, and startup or load failures (extension load/parse errors, conflict markers in a locally installed plugin checkout). Never facts about one specific plugin's product behavior or project-specific paths

## domains/shared
### pi-plugin

convention:
- 对外名字一律带插件名前缀 — 工具下划线、命令连字符

## domains/self
> <dataDir>/domains/self/<编码后的项目键>/entries

architecture:
- 快照按会话冻结 — 压缩后重建，写入不改当前快照
```

索引行格式：分类标题行 `category:`（不加粗），每条 `- name — description`（description 缺省取正文首句）；`^…^` 是指向条目文件的 wikilink 式记号，仅作展示。
- 自身域标题下紧跟一行 `> <实际 entries 目录>`，直接把编码后的项目键与绝对路径交给模型，省去从 remote / 项目键反推；共享域路径由域名固定推导，不加这行。

- `dual-mem-domains` 开头先列一个 `Active domains` 索引：自身域一行，每个共享域一行（域名 + 说明；没有说明时只写域名，例如内置域）；空共享域只出现在索引里，不产生条目块，自身域为空时不产生 `## domains/self` 块，这样即使域是空的，模型也知道可以往哪里写。
- 没有任何共享域时省略索引；自身域也为空时整个 section 为空、照旧不渲染空 section。
- 共享域的说明优先取用户 `domainDefinitions`；没有时取检测器的 `description`；内置域没有自带说明，同名用户定义可补上。
- 条目顺序仍按分类固定顺序（ADR-0002），标签中和的规则扩展到 `dual-mem-domains`。
- 快照内容从 `{ global, project }` 改为 `{ global, domains }`，`domains` 是渲染好的整段文本；旧快照的 `project` 字段按自身域文本读取，resume 不报错。
- `sectionsMissingFrom` 的段名列表同步改为新三段；升级后旧会话里冻结的 `dual-mem-project` 段不再补写，但新快照会带 `dual-mem-domains`。
- `MEMORY_GUIDANCE` 的路由段改为域规则：global 只收绝对通用；自身域收本项目；共享域收对应领域；冲突时自身域 > 共享域 > 全局；notes 段落里「Project memory」的措辞同步改为域名。

### 工具与命令

| 工具 | 契约 |
|---|---|
| `dual_mem_upsert` | `scope: "global" \| "domain"`；`domain?: string` 仅当 `scope: "domain"`，省略或传 `"self"` 表示自身域；`name` 必填（≤120 字符，唯一定位键）、`description?`（≤200）、`content`（正文 ≤4,000）；不再按正文子串定位 |
| `dual_mem_delete` | `scope`、可选 `domain`、`name`（或唯一子串）；命中零条或多条拒绝并列候选，文件不变 |
| `dual_mem_read` | `scope?`、`domain?` 都省略时返回索引（与注入同文本）加各库路径与条数；带 `name` 时返回该条完整正文，精确命中优先、唯一子串次之，0 条或多条列候选拒绝 |
| `dual_mem_move` | `from` / `to` 取 `"global"`、`"self"` 或共享域名；跨库两阶段写入语义不变（ADR-0010） |
| `dual_mem_create_domain` | `name`、`description`；写用户级 `pi-dual-mem.domainDefinitions`，返回定义与库路径 |
| `dual_mem_list_domains` | 无必填参数；返回已定义域、是否被当前项目激活、条目数与索引用量 |
| `dual_mem_list_memories` | 可选 `scope`（`global` / `domain`，省略列全部激活库）、`domain?`（仅 `scope: "domain"` 可用，省略或 `"self"` 为自身域）、`category?`（七分类过滤）、`query?`（拉丁词与中文二元组匹配名称/描述/正文，按 IDF 加权字段分排序：名称 3 / 描述 2 / 正文 1，带命中字段与正文片段）、`sort?`（`default` / `relevance` / `created` / `updated` / `name`，带 query 时默认 `relevance`）、`limit?`（每库默认 50）、`offset?`（默认 0）、`includeBody?`（默认 false，返回完整正文）；输出按 `global → shared → self` 分组，整体包在 `<dual-mem-memory dir="~/...">` 里，每条一行 `- [type] name — description · created ... [· updated ...] · file ...`，无效文件列 `! invalid ...`；有筛选时计数写 `matched of total`，过滤零命中标 `(no matches)`，空库标 `(empty)`，分页标 `showing a-b of N` 并提示剩余条目的 `offset`，每库头部带 `index X / L characters (P%)`；非法参数给教学式错误 |

- `dual_mem_read`、`dual_mem_upsert`、`dual_mem_list_domains`、`dual_mem_list_memories` 的输出都带库用量 `X / L characters (P%)`：90% 起追加 near-full 提示，100% 追加 full 提示与 `/dual-mem audit` 候选；模型据此判断容量，不把动态百分比写进系统提示快照。
- 工具描述与参数说明全英文（项目规则）；`domain` 参数说明必须写清「省略即当前项目自身域」，并指向注入里的域说明。
- 工具卡片首行从 scope 徽标改为「作用域 / 域」徽标：`global`、`domain:self`、`domain:pi-plugin`；其余卡片规则不变（ADR-0008）。
- `/dual-mem status`：全局库一行；每个激活域一行（路径、条目数、索引用量与百分比）；未知域与坏定义在此点名。
- `/dual-mem audit`：只读报告，扫激活的库，列出疑似该进文档或该删的条目（正文含 `docs/adr` / `docs/scope` 路径、正文超 2,000 字符、`modified` 超六个月、name 雷同），只打印编号与理由，不删不改。
- `/dual-mem doctor`：只读健康检查，按 OK / WARN / FAIL 输出有界发现，附受影响路径与下一步命令，覆盖配置/schema/model 警告、条目与旁车完整性、变更日志、待审复核/事务日志/bundle、dream 协调器/计划/检查点、capture 可读性与积压；不修改任何文件、不调用模型/provider、不写用量计数、不新增配置键。
- `/dual-mem search <查询...>`：只读词法搜索，范围为 global 库 + 当前会话激活的共享域 + 当前项目 self 域；复用 `dual_mem_list_memories` 的分词、IDF 排序与有界片段，固定最多 5 条命中并提示截断；每条显示库/域名、name、description、命中字段与正文片段；不写任何文件（含配置、调试日志、用量、迁移、锁），不调用模型或语义 provider，数据目录缺失或不可读时 fail closed 并返回可操作错误。
- `/dual-mem captures`：只读展示当前项目 capture 摘要，含 active/archive 条数、当前窗口、窗口外积压与最近最多 20 条 active 记录（由旧到新，带窗口范围标记与经 `redactSecrets` 脱敏摘要）；启用 debug 也不写文件、不调用模型或语义 provider，数据缺失、损坏、符号链接或不可读时 fail closed 并输出带路径的错误。
- `/dual-mem captures clear [archive]`：先交互确认，再清理当前项目经过严格路径与记录校验的 active capture JSON；只有显式传入 `archive` 才同时清理归档。非交互、取消、锁忙或路径非法不删除；持有项目 dream 锁，跳过并列出非 JSON、无效记录、其他项目记录、符号链接与不可读文件，保留其他文件与其他项目/global/共享域/自身域记忆库。
- `/dual-mem show [global|self|<域名>]`：默认显示全部，按 `## global` → `## domains/shared`（每域 `### <域名>`，空域标 `(empty)`）→ `## domains/self` 分组，整体包在 `<dual-mem-memory dir="~/...">` 里；`## domains/self` 下补一行相对路径 `> domains/self/<键>/entries`，不再重复绝对路径；参数非法时列出已知域。
- `/dual-mem refresh` 不变。
- `/dual-mem memory`：交互式记忆面板，每个已加载库（global → 激活共享域（按激活顺序）→ self）占一个 tab 页，tab 栏显示全部库及其条目数（失败或含无效文件的库带 `!` 标记，当前 tab 用方括号标出，宽度不足换行），只列出当前 tab 的条目；Tab/Shift+Tab、←/→ 或点击 tab 切换库，↑/↓ 或 j/k 在当前 tab 内移动，Enter 查看元数据与正文（↑/↓、PgUp/PgDn、滚轮滚动，Esc 返回列表），d 后面板内 `y` 确认直接删除（其他键取消；与 `/dual-mem undo` 同类，不走 `writePolicy`，删除条目文件、清理 provenance、写变更日志、清用量并刷新快照），r 重新加载并保持当前 tab，q/Esc 关闭；点击选中、双击打开。
- 编辑器上方状态面板（`pi-dual-mem-status`，单一标题边框同时包住 status 与可选的 dream 进度行）默认折叠单行，显示 `mem G <全局百分比> · S <自身域百分比>[ · D <激活域合计百分比>]`，pending 非空时显示 `pending <总数>`，以及 `domains <域数量>`（域数量取自 `domainStores.resolveAll(ctx)` 除 `global` 外的库数，即 1 个 self + 当前会话激活的共享域数，与展开态徽标个数一致）；折叠态过宽时先丢 `domains` 段，仍过宽再用省略号截断。点击 status 内容区或边框展开为多行语义卡片：第 1 行是 `mem G <百分比> · S <百分比>[ · D <百分比>]`，随后是操作片段（`pending: N (...)` 摘要、`shared N`、`local N`、`refused N`，按 ` · ` 换行），最后是域徽标行（`domains  ● self  ● <共享域>`，放不下先缩成 `+k` 再退成 `domains <数量>`）与 capture 统计行（只显示非零的 `capture N unread · N outside`，其中 unread 是 id 不在 light 模式 dream checkpoint 的 `lastAttemptCaptureIds` 中的 active 记录数，无 checkpoint 时等于 active 数；不再显示 provisional pending/refused，refused 移入操作片段）；再点收起；展开状态按 widget key 保存，刷新重建 widget 不丢；所有行保持 ANSI 配色（标签与分隔符灰色、域徽标彩色、展开态用量百分比低于 70% 绿、70–89% 琥珀、90% 及以上红、pending 数字琥珀）；任意宽度每行不越界，最终超宽用省略号截断；footer 状态栏不再写本插件状态；dream 运行期间在同一个带边框的 `pi-dual-mem-status` 面板内显示临时进度行（不再单独注册 `pi-dual-mem-dream-progress`），显示 `dream running/completed/skipped/failed`、当前阶段（scanning captures / asking model / validating response / queuing candidates / saving report）、已扫描/总记录数、pending 数与候选计数，结束时（含失败）清除进度行、保留边框并保留最终通知与报告；激活域合计 = 各域用量之和 ÷ 各域上限之和。

### 迁移与兼容

- 当前项目的旧目录 `projects/<编码后的项目键>/` 在首次解析时整体改名为 `domains/self/<编码后的项目键>/`；`notes/`、旧的 `.bak`、日期旁车文件留在自身域目录内，不转换。
- 行式库机械转换成条目文件（自动、幂等、可重复）：每行建一个 `entries/<slug>.md`，`type` 取原类别，`name` 取原行首句（超 120 截断），整行余文进正文；原 `MEMORY.md` 留 `.bak`；转换后按条目格式重新计算用量。
- 新旧目录同时存在时使用 `domains/self/`，旧目录保留不动并给一条警告，不自动合并。
- `changes.jsonl` 旧记录里的 `scope: "project"` 在撤销时按自身域解释；新记录写 `scope: "domain"` 并带 `domain` 字段（自身域为 `"self"`）。
- 旧快照 `{ global, project }` 继续可读；新快照只写 `{ global, domains }`。
- 旧数据导入脚本的目标目录改为 `domains/self/<编码后的项目键>/`；`--projects-only` 语义不变。
- 配置键改名并直接替换：`globalCharLimit` / `projectCharLimit`（`domainCharLimit`）废除，新增 `indexCharLimit` / `injectionCharLimit` / `entryBodyCharLimit` / `descriptionCharLimit`；本机设置中未出现旧键，不做兼容分支。`projectKey`、`projectAliases` 保留，用于自身域身份。

## 不做（v3）

| 能力 | 理由 |
|---|---|
| 用户自定义域的自动匹配 | 规则引擎与误判不值得；自动激活只限随插件发布的内置域（ADR-0018），自定义域仍显式声明 |
| 写入时计算库总字符 | 索引注入预算封顶每轮成本，正文进的是按需读取；库总大小不再是注入成本 |
| 每域独立写入策略与独立容量 | 统一策略够用，配置面越小越好 |
| 删除域定义（工具与命令） | 库非空或仍被激活时删起来危险；删除保留给人手改设置，文件不动 |
| 工具或命令写项目设置来激活域 | 项目设置是用户自己的文件，未信任时也读不到；激活一个项目只做一次，手改足够 |
| 域的嵌套、继承、别名 | 当前只有自身域与平铺共享域，需求出现前不加 |
| 域内容的自动合并或整理 | 沿用 ADR-0007，不自动摘要、不自动淘汰 |
| 跨机器同步域定义 | 沿用 v1 的「同步不是插件职责」 |

## 暂缓（解锁条件）

| 暂缓项 | 解锁条件 |
|---|---|
| 更多内置域（除 `pi-plugin`、`git`、`java`、`typescript` 外） | 出现跨仓库通用的域且能用稳定的仓库特征区分，不误伤普通仓库 |
| 注入预算的轮换淘汰（按 modified 丢最旧索引行以外的策略） | 12,000 / 库与 30,000 合计在真实使用中同时被打满 |
| 每域独立容量与写入策略 | 某个域经常被另一个域的容量策略误伤 |
| 域定义的跨机器同步 | 用户提出明确需求且愿意处理冲突 |

## 验收线

| 行为 | 证明 |
|---|---|
| 项目声明 `domains: ["pi-plugin", "git"]` 后，注入包含自身域、`pi-plugin`、`git` 三块；未声明项目只有自身域 | `test/integration/injection.test.ts` |
| 自身域显示项目根目录名；共享域标题带定义里的说明 | `test/integration/injection.test.ts` |
| 旧 `projects/<项目键>/MEMORY.md` 首次打开后出现 `domains/self/<项目键>/entries/*.md`，条数不变、每条正文含原行全文、原文件留 `.bak` | `test/unit/domain-store.test.ts` |
| 新旧目录同时存在时用 `domains/self/`、给警告、旧目录不动 | `test/unit/domain-store.test.ts` |
| `dual_mem_upsert` 省略 `domain` 写自身域；写 `domain: "pi-plugin"` 落共享域；未知域名拒绝并列出可选域，文件不变 | `test/unit/tool.test.ts` |
| `dual_mem_read` 省略 scope 返回全局与全部激活域，每块带路径、条数与索引用量 | `test/unit/tool.test.ts` |
| `dual_mem_move` 支持 global / self / 共享域两两搬移；目标写失败源不动，删源失败回滚目标 | `test/unit/tool.test.ts` |
| 索引超 `indexCharLimit` 时写入被拒（收缩放行）；注入总额超 `injectionCharLimit` 时按 modified 最旧截断并带标记，全局与自身域永不丢；正文超 4,000 / 描述超 200 拒绝写入，文件不变 | `test/unit/entry-store.test.ts`、`test/unit/injection-budget.test.ts` |
| 卡片首行显示 `global` / `domain:self` / `domain:<name>`，80/120 列不越界 | `test/integration/render.test.ts` |
| `/dual-mem status` 列出全局与每个激活域的路径、条目、用量；未知域点名 | `test/integration/command.test.ts` |
| `/dual-mem audit` 只打印编号与理由，不改任何文件 | `test/integration/command.test.ts` |
| `/dual-mem doctor` 输出 OK/WARN/FAIL 与路径/下一步，覆盖健康、警告、失败场景，运行前后数据目录完全不变 | `test/unit/doctor.test.ts`、`test/integration/doctor.test.ts` |
| `/dual-mem search` 只读搜索，排序与片段与列表共用，范围/截断/缺数据 fail closed，运行前后零写入且不调用 provider | `test/unit/memory-search.test.ts`、`test/integration/search-command.test.ts` |
| `/dual-mem captures` 只读有界视图与 `/dual-mem captures clear [archive]` 二次确认清理，路径/锁失败关闭，跳过并保留其他文件与库，运行前零写入且不调用 provider | `test/unit/capture-clean.test.ts`、`test/integration/captures-command.test.ts` |
| `dual_mem_create_domain` 写入定义，已存在 / 非法名 / 保留名拒绝且设置不变 | `test/unit/domain-tool.test.ts` |
| `/dual-mem domain new` 与工具写出同一形状，写前有 `.bak` | `test/integration/command.test.ts` |
| 项目未写 `domains` 键时用 `defaultDomains`；写了则整份替换 | `test/unit/config.test.ts` |
| 注入行由条目文件现场派生：改 frontmatter 的 `description` 后下一会话索引行变化；手改正文不进索引 | `test/integration/injection.test.ts` |
| 旧快照 `{ global, project }` resume 后正常注入为自身域；新快照为 `{ global, domains }` | `test/integration/snapshot.test.ts` |
| 旧 `changes.jsonl` 的 `scope: "project"` 可撤销；新记录带 `domain` | `test/integration/undo-scope.test.ts` |
| 注入文本中和三段 section 的伪造开/闭标签、其他 section 标签与不可见 Unicode 格式字符，`List<T>` 与 `2>&1` 保留且重复应用结果不变；写入路径拒绝同类内容并给出原因，合法尖括号条目可读写 | `test/integration/injection.test.ts`、`test/unit/entry-store.test.ts` |
| 仓库根 `package.json` 的 `pi` 资源清单或 cwd 在 `~/.pi` 内时 `pi-plugin` 自动激活；非插件仓库不激活；显式列表顺序保留、自动域追加末尾；用户定义覆盖内置说明 | `test/unit/builtin-domains.test.ts`、`test/unit/config.test.ts` |
| 仓库内（向上找到 `.git`）自动激活 `git`；仓库根有 Maven/Gradle 构建文件自动激活 `java`；仓库根有 `tsconfig.json` 或 `typescript` 依赖自动激活 `typescript`；嵌套子目录里的构建文件或 tsconfig 不算 | `test/unit/builtin-domains.test.ts` |
| 激活但为空的域只出现在 `Active domains` 索引、不产生条目标题块；库目录缺失读为空库、首次写入才建目录 | `test/integration/injection.test.ts`、`test/unit/entry-store.test.ts` |
| `/dual-mem status` 对自动激活的域标注原因 `(auto: package.json pi manifest)` | `test/integration/command.test.ts` |
| 用户级 `domainDetectors` 的 `os` / `hostname` 规则命中时自动激活，字段间 AND、数组内 OR，非法规则只警告；项目配置写该键被忽略 | `test/unit/domain-detectors.test.ts` |
| `<agentDir>/dual-mem/domain-detectors/*.domain.ts` 默认导出的 `{ name, description, detect(): boolean }` 命中时激活；首次生成 tsconfig 的 paths 指向 `pi-dual-mem/domain-detector`；加载失败、抛错、非布尔结果只警告跳过 | `test/unit/domain-detectors.test.ts` |
| `dual_mem_list_memories` 支持 scope/domain/category/按相关性排序的 query 筛选（拉丁词与中文二元组，IDF 加权字段分）、sort、limit/offset 分页与 includeBody，输出紧凑 `- ...` 行并统一模型文本与卡片折叠态（展开态补库路径）；有筛选时显示 `matched of total`，过滤零命中与空库分别标 `(no matches)` / `(empty)`；每库头部带 index 用量；无效条目文件与非法参数给教学式错误 | `test/unit/list-memories.test.ts` |
| 编辑器上方状态面板（`pi-dual-mem-status`，单一标题边框同时包住 status 与可选的 dream 进度行）默认折叠单行，显示用量百分比、pending 数（>0）和 `domains <数量>`；折叠态过宽先丢 domains 段，再省略号截断。点击 status 内容区或边框展开为多行语义卡片：用量行、操作片段（`pending: N (...)`、`shared N`、`local N`、`refused N`）、域徽标行（`+k` 或 `domains <数量>`）和 capture 行（只显示 unread/outside，不显示 provisional pending/refused）；展开状态刷新重建不丢；每行含 ANSI 配色，120/80/40/20 列不越界；dream 运行期间在同一个边框内显示临时进度行（阶段、已扫描/总记录数、pending 数、候选计数），结束或失败后只清除进度行并保留最终通知/报告；footer 状态栏无本插件状态 | `test/unit/status-widget.test.ts`、`test/unit/dream-progress-widget.test.ts`、`test/unit/panel-widget.test.ts`、`test/integration/command.test.ts`、`test/integration/capture-scan.test.ts`、`test/integration/dream.test.ts` |
| `npm run verify` 全绿，英文门禁通过 | `scripts/check-english.mjs` |

## 切片顺序（签字后建票）

- 域模型与存储：`MemoryDomain`、`DomainStore`、目录解析与迁移、配置解析。
- 注入与快照：多域 section、快照新格式、旧快照兼容。
- 工具与卡片：四个工具的域参数、域名徽标、读写路由。
- 命令与状态：`status`、`show`、状态栏。
- 建域维护：`dual_mem_create_domain`、`dual_mem_list_domains`、`/dual-mem domain new`、设置写入安全（`.bak`、合并）。
- 存量提升脚本：候选清单（默认 dry run）、`--approve <编号>` 搬运、逐条批准。
- 误用报告：`/dual-mem audit` 四条判据与只读输出。
- 导入与兼容：旧数据导入、`changes.jsonl` 旧记录。
- 文档与技能：ADR、GLOSSARY、`skills/pi-dual-mem/SKILL.md`、v2 草稿改写。

## 已签字（2026-12-14 第一轮）

- 域定义在用户级设置 `pi-dual-mem.domainDefinitions`，项目只写激活列表：接受；另加用户级 `pi-dual-mem.defaultDomains`，项目列表存在则整份替换。
- 自身域存储迁到 `domains/self/<编码后的项目键>/`，共享域在 `domains/shared/<域名>/`，旧 `projects/` 首次打开时改名：接受；另加一次性提升脚本，候选逐条批准。
- 工具契约 `scope: "global" | "domain"` 加可选 `domain`；`dual_mem_move` 的 `from` / `to` 取 `global`、`self`、域名：接受。
- 注入段名用 `dual-mem-domains` 取代 `dual-mem-project`：接受。
- 维护面：`dual_mem_create_domain` + `dual_mem_list_domains` 与 `/dual-mem domain new`；不做删除、不做激活、不做人用录入命令。
- 多仓库共享记忆由领域覆盖：同一 `projectKey` 或同一共享域，不再单独设计项目分组。

## 已签字（2026-12-14 第二轮，ADR-0016）

- 条目改文件（frontmatter `name` / 可选 `description` / `type` / 日期，正文 ≤4,000），`MEMORY.md` 从数据目录消失，索引加载时派生；看全库走 `/dual-mem show`：接受。
- `name` 必填 ≤120 且是唯一定位键；`description` 可选，缺省取正文首句：接受。
- 存量 456 条机械转换（首句截 120 作 name、余文进正文、原行留 `.bak`），不做双形状共存，不逐条人批：接受。
- `dual_mem_read` 不带定位参数返回索引、带 `name` 返回正文；2026-12-15 追加 `dual_mem_list_memories` 只读列出各库条目元数据（含 created / updated；支持 scope/domain/category/query 筛选，卡片默认直接列条目），`dual_mem_read` 契约不变：接受。
- 四个预算键：`indexCharLimit` 12,000 / `injectionCharLimit` 30,000 / `entryBodyCharLimit` 4,000 / `descriptionCharLimit` 200；旧 `globalCharLimit` / `domainCharLimit` 删除；索引超限按 modified 最旧丢、带截断标记，全局与自身域永不丢，共享域从激活顺序末尾往前丢：接受。
- 就地改写本文件并标注二签，不开 v4 文档：接受。
- `/dual-mem audit` 只读报告四判据：接受。
- `notes/` 词条与实现废除：明细并入条目正文；全局库自然同样只有条目文件。

- 2026-12-15 追加：`dual_mem_list_memories` 改为紧凑行式输出（`- ...`）并统一模型文本/卡片渲染；新增 sort、limit/offset、includeBody、多词 query/命中片段、参数校验与无效文件诊断；库顺序统一 `global → shared → self`；编辑器上方 widget 显示 `mem G/S/D` 百分比与当前会话域徽标：接受。

- 2026-12-18 追加：编辑器上方 widget 展开态按宽度优先级省略段并压缩 capture/pending 文案，替代整行中途截断：接受。
- 2026-12-18 追加（#48）：status widget 改为折叠单行 + 多行语义卡片（折叠态显示用量百分比、pending、dream running、domains；展开态分用量、操作、域/capture 行；pending 区分 shared/local，refused 从 capture 行移到操作行，capture 不再显示 provisional pending）；新增 dream 运行进度 widget（状态、阶段、记录数、pending、候选计数，结束清除并保留通知/报告）：接受。
- 2026-12-19 追加：status 与 dream 进度合并为同一个带标题边框的 `pi-dual-mem-status` 面板，不再单独注册 `pi-dual-mem-dream-progress`；点击 status 区域/边框切换 status 展开，点击进度区域切换进度展开，进度结束只清除进度行：接受。
