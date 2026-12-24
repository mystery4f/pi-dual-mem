# ADR-0076 — 待确认面板改为居中浮层与分色定栏工作台

## 背景

旧待确认面板（`PendingPanel`）有两个结构问题：

- **挂在编辑器槽位**：`showPendingPanel` 调 `ctx.ui.custom(factory)` 不传 `overlay: true`，pi 走 `pushExtensionDialog` 把面板塞进 `editorContainer` 替换输入框，位置贴底、高度受输入区槽位挤压，和聊天正文挤在一起。
- **颜色只有一种、位置漂移**：`PaintColor` 类型只有 `"accent"`。截图实测（dark 主题）：`[pending]`、聚焦标题、scope `[linux-desktop]`、action `upsert` 全部是同一个紫色 `(167,152,215)`，`category`（`gotcha`）、正文 `name`、页脚提示、边框 `│` 全部是未上色的白字 `(210,212,217)`。同时第二行把 `stateDetail` 和 `risk:` 放在 scope **前面**，导致 scope 的横向位置随说明文字长短左右漂移，视线无法顺着一列扫下去。

约束（来自用户与既有设计）：

- 面板不再占用编辑器槽位。
- scope、action、category 用颜色和固定列位置双重区分，想专门看 scope 时第一眼能定位。
- 快捷键提示必须把「光标/当前项操作」和「多选标记/批量操作」分组，不能混写（既有用户记忆）。
- **事务原子性不能因改界面被破坏**：关联提案（如成对 `delete` + `upsert`、建域 + 迁入）在底层是单个事务组（`src/bundle-transaction.ts` 的 `confirmBundle` / `rejectBundle`，带事务锁、基线校验、快照回滚和崩溃 journal 恢复，面板动作经 `src/pending-review.ts` 的 `pendingReview.confirm` / `pendingReview.reject` 调用）。界面不能让用户只确认一个 bundle 里的部分 operation，也不能承诺跨卡片的「全部成功或全部回滚」。

## 决定

### 挂载：居中浮层，不动编辑器

- `showPendingPanel` 改为 `ctx.ui.custom(factory, { overlay: true, overlayOptions: { width: "100%", margin: 1, maxHeight: "90%", anchor: "center" } })`。
- 保留现有渲染、定时刷新与主题传入方式；面板只负责 `render` / `handleInput` / `handleMouse` / `invalidate`，关闭统一走 `done()`，不手动操作 `OverlayHandle.hide()`。`showExtensionCustom` 关闭浮层时会自动移除 overlay 并 dispose 组件。

### 颜色矩阵：每种信息一个固定色相

所有颜色通过 `PendingPanel.paint`（带兜底的 `theme.fg`）调用：自定义主题缺少非必填 token 时 `Theme.fg` 会抛 `Unknown theme color`，兜底捕获异常并依次尝试备用 token，最后返回纯文本，绝不因缺 token 崩面板。`syntaxVariable` 缺省回退 `mdLink`，`syntaxString`（upsert 用）缺省回退 `warning`。

| 信息 | 颜色 token（dark 实测 RGB） | 说明 |
|---|---|---|
| scope 徽标 `[scope]` | `syntaxVariable`（回退 `mdLink`），实测青蓝 `(93,179,186)` | 全场唯一青蓝色块，与紫色、橙色分离 |
| action `upsert` | `syntaxString`（回退 `warning`）+ `bold` 橙色 `(222,141,90)` | 新增/修改动作 |
| action `delete` | `error` + `bold` 红色 `(234,127,129)` | 删除动作单独警示色 |
| category `gotcha` 等 | `muted` 灰色 `(157,165,169)` | 弱化为次要信息，不与正文混淆 |
| 条目正文 `name` / 标题 | 默认前景（不上 accent），聚焦时 `bold` | 标题不再与 scope 撞色 |
| 普通 `[pending]` 状态徽标 | `muted` | 占多数的普通 pending 不抢视线 |
| 非普通状态徽标与行内 stateDetail | `quarantine`/`stale`/`conflict`/`busy` → `warning`；`invalid`/`error` → `error`；终态 history → `muted` | 异常才用亮色 |
| 额外条数 `(+N)`、右端来源与时长 | `(+N)` 用 `accent`，来源·时长用 `dim` | 弱化元信息 |
| 边框 `╭│╰─` | `borderMuted`（失败则不显式上色） | 不再用亮白边框抢内容 |
| 结果横幅 `Result: …` | 成功 `success`、失败 `error`；`Working…` 用 `accent`；刷新/加载错误用 `error` | 成败一眼可分 |

配色边界：`theme.bold` 放在内层（`paint(color, bold(text))`），保证 `fg` 包裹外层、`bold` 在内层。

### 列表两行定栏布局

每个条目两行，卡片内部 `contentWidth = width - 4`：

- 第 1 行（标题行）：`[gutter] [状态徽标] 标题`。
  - `gutter` 宽 2 列：聚焦位是 `❯`（`accent`），标记位有标记时是 `✓`（`success`），其余为空格，两个符号可同时显示。
- 第 2 行（scope 行，固定从左起）：
  `[scope] <scopePad> <action><actionPad> <name>(+N) · <category>`，右侧剩余空间在 `contentWidth >= 90` 且放得下的情况下右对齐 `sourceLabel · 年龄`（`dim`）。
  - **scope 永远在第 2 行最左端**（固定列 = 边框 2 列 + gutter 2 列 = 第 5 列起），不再有任何 `detail`、`risk:` 文字排在它前面。
  - `stateDetail` 和 `risk: ...` 移到第 2 行最末尾（category 之后），只在 `contentWidth >= 80` 且剩余空间足够时显示（超出截断），完整内容始终在详情页可见。
  - `scopePad` / `actionPad`：当 `contentWidth >= 56` 时，按当前**过滤后可见条目**的最大 `[scope]` 宽度（夹在 8–28）与最大 `action` 宽度（夹在 4–12）补齐空格（空格本身不上色）；窄于 56 不补齐，保持紧凑。这样所有可见条目的 `[scope]` 同列对齐、`action` 也同列对齐。
  - `name` 是弹性部分：先保证 `scope + action + category` 放得下，`name` 只分到剩余预算并用 `truncateToWidth(..., "…")` 截断，绝不把 scope/action/category 挤出屏幕。
- 详情页：保留现有段落结构（`Summary`、`Reason`、`Evidence`、`Operations (N)`、`Risks & quarantine`、`Decision`）与字段标签宽度，section 分隔线整行上 `borderMuted`；Operations 列表里每条 operation 的 `[scope]` 上 `syntaxVariable`、`upsert` 上 `syntaxString` + bold、`delete` 上 `error` + bold、category 上 `muted`，与列表同一套色彩语言。

### 键盘与鼠标：光标操作和批量操作严格分开

列表视图统一语义，不再按光标下是单条还是 bundle 切换 `c`/`x` 含义：

- 移动与详情：`↑↓`/`j`/`k` 移动光标，`PgUp`/`PgDn`/`u` 翻页，`Enter` 打开详情。
- **光标当前项操作**：`y` 只确认光标当前这一项（即使别处有标记也不触发批量）；`r` 只拒绝光标当前这一项（照旧打开可选拒绝理由面板：`1-8` 选码、`0`/`Enter` 跳过理由直接拒、备注步 `Esc`/`Enter` 提交，第一步 `Esc` 取消整个拒绝流程）。
- **多选标记与批量操作**：
  - `Space` 标记/取消标记光标当前项（**单条和 bundle 都可以标记**，标记 bundle 代表整个事务组）。
  - `a` 切换标记当前**过滤后可见**的全部卡片。
  - `c` 确认已标记且当前可见的卡片；`x` 拒绝已标记且当前可见的卡片（不弹理由选择器，逐条不带理由拒绝，和旧 `runMarked` 一致）。没有可见的已标记项时设置失败提示 `No items marked; press space to mark items first.`，不执行任何动作。
- 详情视图：`Esc`/`b`/`h`/`←` 返回列表，`q` 关闭浮层，`y`/`r` 对详情对应整张卡片（bundle 整组）执行确认/拒绝；详情不提供部分 operation 确认入口。
- 页脚提示分组，组内用 ` · `，组间用 `  │  ` 分隔，按键名用 `accent`、说明文字用 `muted`：
  - 光标组：`↑↓/jk move · Enter detail · y/r current`
  - 批量组：`Space mark · a all · c/x marked`
  - 视图/退出组：`/ filter · Esc close`
  - 窄屏（`< 96` 列）缩短文字但保留分组分隔符与 `current` / `marked` 字样，例如 `↑↓ move · y/r current │ Space mark · c/x marked │ / filter · Esc close`（极窄 `< 64` 继续压缩到放得下并换行）。
  - 详情页脚：`↑↓/jk scroll · PgUp/PgDn page │ y/r current │ Esc back · q close`（只读卡片用 `Esc back · q close (read-only)` 提示只读）。
- 鼠标保持原有能力：滚轮滚动列表/详情，单击选中卡片，双击打开详情。

### 过滤搜索 `/`

- `/` 进入过滤输入态：在顶边框下方显示 `Filter: <query>`（`Filter: ` 与光标竖线 `▏` 用 `accent`），保存进入前的 `queryBackup`。输入期间**实时过滤**列表，光标重置到第一个匹配项并夹紧滚动窗口。
- 输入态按键：`Backspace`（含 `\x7f`/`\b` 或 `matchesKey`）删除一个码点，`Ctrl+U` 清空 query；普通可打印字符（不含控制字符，含中文）追加到 query（上限 100 码点）；`Enter` 保留当前 query 退出输入态；`Esc` 恢复 `queryBackup` 并退出输入态（取消这次输入）。输入态里 `q`、`y`、`r`、`Space` 都是普通字符，不触发动作也不关面板。
- 过滤规则：不区分大小写的子串匹配。匹配字段集合：`title`、`summary`、`state`、`sourceLabel`、`domains`、`operations` 每项的 `scope`/`action`/`name`/`category`。不做多 token 布尔语法，一个严格规则写进测试。
- 过滤生效但未在输入时：顶边框下显示一行 `Filter: <query> (M/N)`（`M` 可见数、`N` 总卡片数）。此时在列表按 `Esc` **先清除过滤**（恢复全部，面板不关），再按一次 `Esc` 才关闭浮层；无过滤时 `Esc` 直接关闭浮层。`q` 在列表始终直接关闭浮层（有过滤也关）。
- 过滤为空但原列表非空时显示 `No items match filter "<query>".`（不与无数据的 `No pending writes.` 混淆）。无过滤且空列表仍显示 `No pending writes.` 并支持 `Esc`/`Enter`/`q` 关闭。
- **批量动作只作用于可见的已标记卡片**（WYSIWYG）：隐藏在其他过滤条件下的已标记卡片不会被顺手确认/拒绝；标记本身保留，`selectedIds` 仍返回全部标记 id。header 里标记计数展示可见已标记数（`M marked`）。

### 动作执行与事务边界（红线）

- 面板只调用 `this.options.pendingReview.confirm(card.id)` / `reject(card.id, rejection)`，绝不直接改 `bundleStore` 或按 operation 拆包提交。
- 单个 bundle 无论有多少 operation（含跨 scope 的 `delete`+`upsert`），在列表里就是一行一张卡，`Space`/`a` 对它的标记、`y` 的确认、`r`/`x` 的拒绝都作用于整张卡，底层一次原子完成或整组回滚。详情页的 `1. ...` `2. ...` 只读展示，不带勾选框。
- **批量（`c`/`x`）不是跨卡片大事务**：`runCards` 逐张串行 `await` 执行，每张独立走 `pendingReview` 自己的事务/锁。若第 1 张成功、第 2 张因基线过期/预检失败失败，第 1 张保持已应用，第 2 张保留在列表并记录本地失败覆盖态（`revision` 不变前不清除），页脚结果横幅汇总每张成败并用 `error` 色显示，面板不关闭。同一时刻 `busy` 互斥，运行期间忽略输入并禁止刷新并发进入。
- 每张动作前先查 `blockedAction`（`pendingReviewBlockedReason`）：invalid/refused/终态不可确认；quarantine 不可确认但可拒绝。模块层 `runAction` 自带 `reconcile` 与 review/bundle 事务锁、安全扫描与拒绝决定记录（拒绝码和备注继续喂给 review 历史，供 dream 复盘学习）。
- 自动关闭判断必须用**全部未过滤卡片**是否已没有未解决项（非 `applied`）来判断，不能因为「当前过滤视图空了」就把还挂着其他待确认项的面板关掉。`syncSources` 后光标落在 `visibleCards` 内合法位置，越界时取相邻最近项。

## 被否决的选项

- **继续放编辑器槽位、只改颜色**：满足不了用户「不放在编辑器上」的明确要求，贴底高度和聊天区互相挤压依旧。
- **强行彩色背景块（`selectedBg` / `bg`）铺满整行**：测试 `fakeTheme` 与部分主题背景对比度不可控，且彩色前景叠蓝底容易降低可读性；改用前景色相 + 固定列位置 + `❯`/`✓` gutter 更稳（已被文末「修订」推翻：撑满后整行铺 `toolPendingBg` 底色）。
- **只做单列单行卡片、把 title 和 scope 挤一行**：中文长标题和 scope 抢宽度，scope 还是容易被挤到省略号后；保留两行标题行 + 定栏 scope 行更稳。
- **给 bundle 内每个 operation 加勾选框允许部分确认**：直接违背关联事务组原子语义，预检/回滚要重做一套不存在的能力，明确否决。
- **把批量确认做成跨 bundle 的全局事务**：涉及多张卡片多个来源（共享池、本地会话队列），底层没有跨来源大事务，硬做会半提交后状态不一致；保持逐卡原子并明确展示部分成功结果。
- **复用旧的 `c`/`x` 随光标类型切换含义**：光标在 bundle 上 `c` 确认当前卡、在单条上 `c` 确认批量，规则隐晦且和提示不一致；改成 `y`/`r` 永远当前项、`c`/`x` 永远已标记项。

## 后果

- 新面板作为居中浮层覆盖在对话之上，撑满终端宽度（`width: "100%"`、`margin: 1`）、最高 `90%`，整行铺 `toolPendingBg` 底色，卡片之间画分隔线；输入框不再被替换。
- 默认亮色只有 `❯`（accent）和 scope 青蓝块与 action 橙色块，扫一列即可比较所有 scope；配 `syntaxVariable` 被省略的自定义主题自动回退 `mdLink`。
- 统一后的键位对老用户有一点肌肉记忆变化（`c` 在 bundle 上不再表示确认当前 bundle，改为 `y`），但消除了同一按键两种语义的歧义，SKILL.md 同步更新说明。
- 测试接缝：`test/unit/pending-panel-workbench.test.ts`（颜色矩阵与兜底、scope 定栏对齐、统一键位与标记、过滤与 Esc 层级、批量部分成功与并发互斥、事务整组调用）+ 更新后的 `test/unit/pending-panel.test.ts`、`test/unit/pending-panel-cards.test.ts`、`test/integration/pending-bundle-panel.test.ts`（真实事务后端验证 `c` 批量确认 bundle 整组落库、`x` 批量拒绝整组 refused、浮层挂载参数）。

## 修订：撑满终端宽度并整行铺底色

- 初版实现后用户反馈两点：浮层两侧露出聊天文字，看不清；卡片之间没有间隔，数不清有几条。
- 挂载参数改为 `overlayOptions: { width: "100%", margin: 1, maxHeight: "90%", anchor: "center" }`。pi-tui 的 `compositeTuiLine` 只刷浮层矩形，矩形外保留底层文字，所以宽度不到 100% 时两侧必然露字。
- 每一行（含上下边框）都包 `theme.bg("toolPendingBg", …)` 铺实底，行内先写 `\x1b[39m` 重置前景：`Theme.bg` 只以 `\x1b[49m` 重置背景，上一行末尾的前景色会漏进本行边框。
- 卡片之间加一条 `borderMuted` 分隔线（`cardDivider`），最后一张之后不画。
- 初版否决「`selectedBg` 铺满整行」的理由是假主题没有 `bg`、彩字叠蓝底难读；用户看过实际效果后要求撑满，否决被推翻。底色用 `toolPendingBg`，不用 `selectedBg`：前者是 pi 自己给待定工具框用的底色，后者是选中行高亮；暗色实测对比度不低于蓝底（scope 4.86 对 4.83，正文 7.99 对 7.93），亮色下两者几乎同色。两个 token 在 pi 的 `THEME_TOKENS` 里都没有 fallback，自定义主题可以缺它，`Theme.bg` 到调用时才抛 `Unknown theme color`，所以 `solidRow` 把 try/catch 包在真正的调用外面，缺 token 时退回普通行。
