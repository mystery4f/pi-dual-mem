# pi-dual-mem 产品需求与缺陷清单（v0）

作者：产品经理。日期：2026-12-26。评审对象：用户能看到、能摸到的结果，不评价实现是否优雅。
证据写成「文件:行 / 命令 / 实测数字」，每条缺陷带可核对的验收标准。改动以本文为准，本文不替代 ADR 与 scope。

## 一句话现状

功能很多、核心承诺不稳。今天最伤用户的不是缺功能，而是四件事：配置写着「要确认」其实直接写；跨机器同步可能静默丢决定；安装根本没有正式版本；dream 每个会话结束都跑、空转烧模型额度。这四件修掉之前，加再多命令都还是「玩具」。

## 产品给谁用

- 谁：一个人干全栈、多仓库多会话并行、要求开箱即用和「说人话」的工程师（本机真实使用者就是这一类）。
- 核心任务（按优先级）：
  - 跨会话、跨机器记住事实，下次自动带上，还能核对它从哪来。
  - 该记的记、该忘的忘：不重复、不投毒、不静默丢。
  - 自动整理便宜、可读、不误删。
  - 出问题能自己查（doctor / status / pending），而不是靠读源码猜。
- 不承诺（沿用 v3 不做表）：多用户协作、加密、云同步、跨机器同步域定义。

## 今天的真实状态（证据）

| 项 | 实测 | 来源 |
| --- | --- | --- |
| 打开的 issue | 3 条：#94（Windows 单测红）、#95（Syncthing 冲突副本被跳过）、#76（暂缓想法） | `gh issue list --state open` |
| 正式发布 | 无 tag、无 release，npm 上 404，`version` 仍是 0.1.0 | `gh release list`、`git tag`、`npm view pi-dual-mem version` |
| 本机数据目录 | 62 MB：captures 35 MB、dream 转录 13 MB | `du -sh ~/.pi/agent/dual-mem` |
| dream 报告 | 591 份（自 2026-12-17 起约 9 天，约 66 份/天），其中约 28 份含 failed | `ls ~/.pi/agent/dual-mem/dreams/*.md | wc -l` |
| 待确认提案 | 8 条，最老 2026-12-18（挂 8 天没人处理） | `find ~/.pi/agent/dual-mem/reviews -path '*pending*' -type f` |
| 自身域数量 | 33 个，其中 Windows 旧键 `local__C___...` 与 Linux 键 `local__home__...` 并存 | `ls ~/.pi/agent/dual-mem/domains/self` |
| 质量门 | #94：`documentation-duplicates` 与 `eval-replay` 两个单测在 Windows 上失败 | `gh issue view 94` |
| 文档 | 文档线正在重写中英文 README（工作区已改动），需复核事实 | `git status` |

## 缺陷清单

### P0 会骗人或会丢数据

**P0-1 配置写「confirm」，profile 画像其实直接落盘。**
- 现象：`writePolicy.profile` 默认值是 `confirm`，配置面板把它当可选 `auto` / `confirm` / `off`；用户本机配置也写着 `confirm`。但真正写入时被改写成 `auto`：`src/tools/upsert.ts:258`（`if (policy === "confirm") policy = "auto";`）、`src/dream-prompt.ts:329`、README「What it provides」段的 profile 条目。
- 影响：用户以为改了要先确认，实际模型已经默默改了画像，且没有任何提示。这是信任问题，不是配置问题。
- 验收（二选一，一旦定下就同步三处：schema、面板、文档）：
  - 要么 profile 真正支持 `confirm`，写入走 pending，用户在 `/dual-mem pending` 里能看到；
  - 要么 profile 去掉 `confirm` 选项，默认 `auto`，面板明确写「画像恒直接应用，只有 off 能拦」，并给现存 `confirm` 配置一条迁移/告警。
  - 必须有一条单测断言「配置值 = 实际行为」，防止再漂。

**P0-2 跨机器同步会静默丢掉落败副本里的决定。**
- 现象：Syncthing 冲突副本被 `isSyncConflictName` 直接跳过：`src/host-file.ts:34`，用于 `src/review-store.ts:680,1204`、`src/bundle-store.ts:404`、`src/entry-store.ts:346`、`src/dream-activity.ts`。issue #95 有完整规格与实测数据（同一 bundle 分叉成 refused / rejected 两种决定）。
- 影响：用户的数据目录就是多机 Syncthing 同步；两台机器同时写入时，一个决定会被悄悄丢掉，且面板看不出来。
- 验收：按 #95「Acceptance」三条——每个 store 一个合并单测、分叉结局进 `conflict` 状态而非静默挑一个、合并阶段不再出现 `Unreadable review item file(s)`。

**P0-3 dream 默认在每次会话结束跑，空转烧模型额度。**
- 现象：用户配置 `dream.sessionEnd.enabled: true`；591 份报告里大量是 `- (none)` 空转（例：2026-12-25T18-21 那份只有 deterministic findings 为空、model report 是「nothing new」），仍要一次模型调用；28 份 failed 还会重试。用户对 token / 额度敏感（profile：宁可多花也要可核对，但不接受无意义开销）。
- 影响：额度被无信息量的整理轮次吃掉；报告越积越多，没人看。
- 验收：
  - 没有新 capture、没有候选的轮次不调用模型（便宜的前置判断先跑）。
  - `dream.sessionEnd` 默认改关，保留手动 `dream-nightly` 与 nightly；如要开，按项目设每天调用上限。
  - 新增 `/dual-mem dream-stats`（或 doctor 一行）：最近 7 天调用次数、失败次数、产出候选数、消耗的模型。
  - 真实数据副本上跑一天：空转轮次为 0 次模型调用。

### P1 天天被骂的直接来源

**P1-1 同一个目录在 Windows 和 Linux 被算成两个自身域，记忆被劈成两半。**
- 现象：`~/.pi/agent/dual-mem/domains/self` 里同时有 `local__C___Users__Administrator__.pi`（8 条）和 `local__home__shui4__.pi`（8 条）；`github.com__mystery4f__pi-script-tool`（8 条）与 `local__C___...__agent__git__...__pi-script-tool`（6 条）并存；pending 里还挂着 `local/D:/...` 的 Windows 旧键。
- 影响：同一份工作换个系统/换台机器，「记住的事」就看不到另一半。用户以为记住了，实际丢了。
- 验收：非 git 目录的自身域键不再随机器、盘符变化（或按 host 维度合并）；提供一次性合并/提示脚本（默认 dry run，逐项确认）；`/dual-mem status` 能点名疑似重复的自身域。

**P1-2 pending 提案只进不出，8 条挂 8 天。**
- 现象：8 条 pending（含 2026-12-18 的 5 条），状态栏只显示数字，没有「最老几天」的紧迫感；dream 还会对同一批内容重复提案（见 P1-4）。
- 影响：待确认队列变成垃圾场，用户永远不处理，等于自动整理白做。
- 验收：pending 面板与状态栏显示最老 pending 天数；`/dual-mem pending` 支持把过期提案整包 `withdraw`（不产生拒绝指纹）；同一签名不重复提案。

**P1-3 没有正式安装/升级链路。**
- 现象：无 tag、无 release、npm 404、版本 0.1.0；`pi install git:github.com/mystery4f/pi-dual-mem` 直接拉 main，别人装到的是开发中版本；HEAD 的 README 声称「没有运行时依赖」，实际 `package.json:57` 依赖 `@earendil-works/pi-durable@1.10.0`（文档线正在修）。
- 影响：「关心别人装了是否开箱即用」直接落空；升级没有迁移说明，旧配置键会被忽略（已有 `严格配置迁移` 的坑）。
- 验收：第一个正式 tag + release notes（含兼容/迁移说明）；README 事实与代码一致并纳入 `check:docs`；`npm run verify` 在 Linux 与 Windows 两个 job 都绿。

**P1-4 dream 同一窗口重复跑、失败重试重复消费。**
- 现象：用户 feedback 账本记录：同一 2 条记录的扫描窗口在一个周期里来了两个 run header（m00001 / m00018）；一次 502 失败后重试又跑同一小窗口、没有新 capture。来源 `~/.pi/agent/dual-mem/feedback/work-mode.jsonl`。
- 影响：花钱跑重复的、无信息量的轮次，报告里还互相打架。
- 验收：同一 capture 窗口一个周期只消费一次；失败重试不重复消费已处理窗口；有单测覆盖。

**P1-5 dream 报告结尾文案与事务 bundle 设计矛盾。**
- 现象：`src/dream-run-recorder.ts:120` 写死「Merges are not atomic across entries: a merged upsert and its delete candidates confirm separately.」，并被 `test/unit/dream-run-recorder.test.ts:194` 钉住；但 ADR-0083 已改为关联操作按事务组整体确认。
- 影响：用户读到会以为合并会半途生效，实际是原子的。文案骗人。
- 验收：改写/删除这句并同步测试；加一条断言「报告文案与当前确认模型一致」。

**P1-6 Windows 质量门没绿（#94）。**
- 现象：两个单测在 Windows 上因路径大小写 / realpath 断言失败；说明跨平台只在本机「碰巧绿」。
- 影响：有 Windows 机器的用户/贡献者拉到的是红门禁。
- 验收：#94 关闭；CI 矩阵含 `windows-latest`，按 job 看状态；工作区里那份 realpath 修法走正常 PR 流程。

### P2 体验与维护

- **P2-1 注入体积与常驻指南预算未复测。** 用户 `limits.injection` 已调到 45000；常驻 `dual-mem-guidance` 历史约 3.9k 字符（issue backlog 旧数），需重新量化并设 90% 告警，别让每轮成本偷偷涨。
- **P2-2 没有「为什么这条在这 / 为什么没注入」的诊断。** idea-backlog 的 `/dual-mem why <entry>`、timeline 仍是想法；用户要核对来源时只能翻文件。
- **P2-3 没有回收站/软删除。** `/dual-mem memory` 面板 `d` 后 `y` 直接删条目文件（虽有 changes 日志可 undo）；误删风险高。建议软删除 + 保留期。
- **P2-4 未用/重复条目只有只读 audit。** 两个自身域已到 40 / 44 条，靠 `/dual-mem audit` 只打印不动作；缺清理流程。
- **P2-5 性能项需逐条核对现状。** idea-backlog 的 C 组（capture 计数全量 parse、before_agent_start 重读全部条目、semantic 全库重嵌、idle 轮询）部分已做部分没做，需一张现状表再决定做哪些。

## 需求清单（要补的能力）

- **R1 正式发布与升级**：tag / release / CHANGELOG / 配置 schema 变更自动迁移 + 旧键告警。
- **R2 同步安全**：合并 Syncthing 冲突（#95）+ 跨机自身域统一（P1-1）。
- **R3 成本可见与默认保守**：dream 调用统计命令；`sessionEnd` 默认关；空转前置判断；每项目每日上限。
- **R4 记忆可信**：写入前近重复提示、跨库同名冲突可见、`why` 诊断、软删除。
- **R5 人工维护面板**：pending 批量处理、未用/重复条目清理向导、重复自身域合并向导。

## 验收标准（通用，适用于上表每一条）

- 每条缺陷都有自动化测试（unit / integration），或一条可复现命令 + 期望输出写进本文。
- `npm run verify` 在 Linux 与 Windows 都绿；CI 按 job 显示状态。
- 真实数据副本跑一天：0 静默丢数据、0 新 pending 无限堆积、dream 有调用次数与产出统计。
- 文案类修复（P0-1、P1-5、文档）必须同时断言「用户读到的字」与「代码真实行为」一致。

## 第一轮建议路线

先修四件小改动、立刻能让「被骂」变少：

- P0-1 把配置说谎消掉（改 schema/面板或改行为，二选一）。
- P0-3 dream 空转止血（无新数据不调模型 + `sessionEnd` 默认关 + 统计命令）。
- P0-2 按 #95 规格做同步冲突合并。
- P1-6 修 #94，Windows 门禁转绿。

其后：P1-1 跨机自身域统一先出设计票（要拍板），P1-2 pending 收口，P1-3 正式发布与 README（文档线已在做）。

## 待老板拍板

- `writePolicy.profile` 的 `confirm`：真做成确认，还是删掉这个选项？倾向真确认，名实相符。
- `dream.sessionEnd` 默认是否改关？倾向关，只留手动与 nightly，省额度。
- 旧的跨机自身域是否允许一次性合并脚本（按 host 维度，默认 dry run）？
- 以上 P0/P1 是否开成 GitHub issue（仓库是公开的，开票等于对外发布，需要你点头）？
