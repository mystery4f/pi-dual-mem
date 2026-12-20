# ADR-0042 — 只读 `/dual-mem doctor` 健康检查

## 背景

用户需要一条命令集中发现插件数据目录里的完整性问题与可操作下一步：配置/schema/model 警告、条目与旁车解析损坏、变更日志坏行、待审复核/事务日志/bundle 积压、dream 协调器/计划/检查点异常，以及 capture 记录不可读或积压。现有 `/dual-mem status` 负责计数与路径概览，`/dual-mem audit` 只扫描条目内容是否该进文档；两者都不覆盖上述完整性问题，也不能给出下一步命令。健康检查必须在诊断阶段绝对安全：不能顺手迁移或修复文件，不能调用模型/provider，也不能写用量计数。

## 决定

- 新增 `/dual-mem doctor` 命令与 `src/doctor.ts`（`runDoctor`、`formatDoctorReport`），只读输出 `OK` / `WARN` / `FAIL` 发现；每条非 OK 发现带受影响路径与具体下一步命令（如 `/dual-mem config-fill`、`/dual-mem audit`、`/dual-mem status reset`、`/dual-mem log`、`/dual-mem pending`、`/dual-mem dream-retry`、`/dual-mem dream-view`、`/dual-mem dream-run`）。发现按检查分组并限制每项数量与总数，避免倾倒整份文件或条目。
- 覆盖范围：配置加载/解析警告与未配置的 dream 模型；条目库（直接构造 `EntryStore` 读取，不调用 `domainStores.resolveAll`，避免触发旧布局迁移）；provenance/usage/quarantine 旁车；变更日志坏行；待审复核、暂存候选、事务日志与 bundle；dream 协调器租约、夜间/会话结束计划、手动请求、项目状态与 durable 检查点；capture 可读性与积压。
- 只读保证：复核、暂存、隔离与用量文件直接按路径读取并解析，不调用会加锁或迁移的存储 API（如 `ReviewStore.listDetailed`、`DomainLayout.resolve`）；不写任何文件、锁或用量计数；不调用模型/provider；不新增配置键或 schema 字段。
- `src/changes.ts` 导出既有校验函数 `isChangeRecord`，供 doctor 校验变更日志行；命令层通过既有 `registerMemoryCommand` 选项注入只读存储实例，测试沿用现有扩展命令缝。

## 被否决的选项

- **复用 `domainStores.resolveAll` 与 `ReviewStore.listDetailed` 读取**：这些 API 会触发旧目录迁移、加锁或修复写入，违背只读诊断要求；改为直接扫描目录与只读解析。
- **在 doctor 中自动修复损坏文件或清理积压**：诊断与修复耦合会让排查结果不可复现，也放大误删风险；保持只读，由下一步命令显式执行。
- **新增 doctor 配置开关或阈值键**：阈值属于内部默认值，没有用户需求；不新增配置键，避免 schema 与文档同步负担。
- **让 doctor 复用 `/dual-mem status` 的计数输出**：status 侧重库用量与快照计数，doctor 聚焦完整性与可操作问题，重复输出会稀释信号。

## 后果

- 新增只读命令与 `src/doctor.ts`；单元测试 `test/unit/doctor.test.ts` 与集成测试 `test/integration/doctor.test.ts` 覆盖健康、WARN、FAIL、输出有界以及运行前后数据目录不变的证明。
- README（中英文）、`skills/pi-dual-mem/SKILL.md`、`docs/scope-v3.md` 与 `docs/persistence-architecture.md`（中英文）记录该命令与只读边界。
- 无新增配置键、无 schema 变更；后续若新增存储，需要在 doctor 中补对应只读检查并保持不触发迁移。
