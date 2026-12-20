# ADR-0040 — ReviewItem v2、ReviewStore 与纵向卡片复核面板

## 背景

待确认内容此前分散在三套模型里：`PendingWrite`（进程内临时写入）、`ProvisionalCandidate`（`provisional/active|archive`）和 `ProposalBundle`（`provisional/bundles/active|archive`）。`/dual-mem pending` 面板是单边框扁平文本流，bundle 只是标题行加缩进操作行；拒绝只改状态，没有原因和决定审计，做梦 agent 在下一次运行中也不知道哪些提案被用户或策略拒绝过。需要统一复核模型、保留已有多轮测试证明的事务安全边界，并让拒绝反馈进入下一次做梦上下文。

## 决定

### ReviewItem v2 与 ReviewStore

- 新增 canonical `ReviewItem`（`schema: 2`）和 `ReviewStore`（`src/review-store.ts`）。条目包含 `id`、`projectKey`、`revision`、`signature`、`kind`（`bundle`/`single`）、`title`/`summary`、`source`（`dream`/`heuristic`/`model`/`legacy`）、`createdAt`/`updatedAt`、`operations`（动作、目标库、领域、分类、diff 摘要、基线、完整内容）、可选 `evidence: { recordIds, note? }`、`reason`、`risks`、`quarantine` 与 `decision`。
- 状态为 `pending`、`applied`、`rejected`、`refused`；`decision` 记录 `outcome`（`confirmed`/`rejected`/`refused`）、`by`（`user`/`policy`）、可选 `code` 与 `note`、时间。决定写入后不可被后续决定覆盖，冲突时返回 `E_STALE`。
- 存储布局为 `<dataDir>/reviews/<encoded-key>/{pending,history}/<id>.json`，迁移标记 `<dataDir>/reviews/<encoded-key>/migrated-v2.json`，项目锁 `<dataDir>/reviews/<encoded-key>/reviews.lock`。写入使用临时文件加原子重命名，路径和 id 做校验。
- 旧 `provisional` 单条候选与 bundle 在首次读取时一次性迁移到 v2，保留原 id、状态、签名和操作；同一确定性旧 id 同时出现在 `active/` 与 `archive/` 是合法历史，迁移让 active 记录保留原 id，把 archived 副本写入确定性的 `<id>-archive`（必要时追加数字后缀）以保留两条决定，重试和同步按同一规则匹配而不重复写入。迁移在写入前校验全部旧输入以及与现有 canonical 条目的冲突；写入失败回滚本次新建文件；已有部分 canonical 文件但缺少迁移标记时按 id/签名/状态识别已迁移项并继续补齐。损坏 JSON 等错误仍失败关闭并抛出带路径列表的 `ReviewMigrationError`，不改动旧文件。迁移后旧数据仍留在原位置，事务引擎继续按旧目录读写，并通过 `recordDecision` 同步 canonical 历史。
- 拒绝原因代码固定为 `duplicate`、`not-worth`、`wrong-scope`、`wrong-domain`、`wrong-category`、`bad-wording`、`unsafe`、`other`；说明为可选短文本。拒绝原因随决定持久化。
- canonical 存储不提供跨状态冲突查询（原 `findSignatureConflict` 已移除）；被拒绝和策略拒绝的签名通过 `recentRejections()` 反馈进入做梦去重，pending 候选继续由 provisional 池去重。用户拒绝（`rejected`/`user`）与策略拒绝（`refused`/`policy`）分开记录。
- `buildDreamPrompt` 和 `dream_list_candidates` 注入有限窗口（`recentRejections()` 默认 10 条，调用方 `limit` 上限 50，无配置键）的最近拒绝反馈：仅包含签名、动作/目标/领域、操作摘要、原因码、脱敏后的短说明和时间；字段折叠为单行、移除控制字符、超过内容安全扫描规则的字段替换为 `[redacted]` 并截断，不包含被拒全文。提示词明确要求不要重复违规提案并区分用户拒绝与策略拒绝。

### 纵向卡片工作台面板

- `/dual-mem pending` 保留原命令入口和交互组件模式，重写为纵向卡片工作台：一个 bundle 一张卡片，旧单条候选项渲染为单操作卡片。
- 首屏层级：状态徽章、标题/摘要、领域徽章、操作数与风险标记；操作块显示编号、动作、目标库、领域、内容 diff 摘要；摘要行显示操作/证据/来源/模型/整包或单条标记及理由。展开后显示完整 description/content/reason、baseline、证据 recordIds/说明、风险/隔离详情和决定记录。
- 确认/拒绝始终作用于整个 bundle，不能只确认 bundle 中的一条操作；旧单条卡片仍按单操作确认或拒绝。
- 键盘与鼠标：↑↓ 移动、Enter 展开/收起、`y` 确认、`r` 拒绝（可选原因选择器，可跳过，Esc 取消）、PgUp/PgDn 与鼠标滚轮滚动、点击选中/双击展开、Esc/q 关闭；保留约一秒一次的实时刷新、busy/error/result 行和宽度降级（60/80/120 列）。只使用 pi 主题语义色（accent/border/warning/error/success/muted），状态、动作、风险同时有文字和颜色双编码。
- 事务锁、快照回滚、崩溃恢复、隔离扫描、基线过期与整包预检继续由 `src/bundle-transaction.ts` 负责；面板和数据层只适配调用边界，不重写事务核心。

## 被否决的选项

- **重写事务锁、快照回滚和崩溃恢复核心**：现有事务实现已被多轮测试覆盖（整包确认、基线过期、回滚、崩溃恢复、损坏日志、跨项目并发）；重写只增加回归风险。改为保留核心，在数据模型和面板层适配边界。
- **继续维护两套并行的候选/bundle 存储与面板行格式**：两套模型各自做冲突检查、拒绝记录和展示会持续漂移；统一到 ReviewItem v2 与单一卡片渲染。
- **把被拒条目的完整正文送给下一次做梦提示词**：全文可能包含密钥或敏感信息，也会放大提示词；只发送脱敏的签名、目标、原因码和短说明。
- **允许在一个 bundle 中只确认某条操作**：部分确认破坏依赖操作的原子性，留下半完成状态；整包确认和拒绝是事务不变量。
- **强制要求填写拒绝原因**：增加拒绝摩擦；原因码和说明保持可选、可跳过。

## 后果

- 新增 `reviews/` canonical 存储和一次性迁移标记；旧 `provisional/` 文件保持原样可追踪，迁移失败不会丢数据。
- 面板测试覆盖 60/80/120 列渲染、语义色与双编码、旧单条卡片、两条操作同一卡片且整包确认、可选拒绝原因持久化、跳过/取消拒绝和实时刷新结果；数据层测试覆盖迁移、不可覆盖决定、拒绝签名进入做梦去重、脱敏反馈和 `E_STALE`。
- 本次不新增配置键或 schema 字段：拒绝反馈窗口是内部默认值，用户配置形状不变。
- ADR-0027 的扁平列表布局和 ADR-0038 中“pending 面板展示改造不在本次范围内”的说明由本 ADR 取代；ADR-0038 的整包事务语义继续有效。
