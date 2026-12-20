# ADR-0044 — 只读 `/dual-mem captures` 视图与二次确认清理

## 背景

T0 capture 记录存放在 `<dataDir>/captures/<编码后的项目 key>/records/` 和 `archive/`，dream 运行会读取并归档这些记录，但用户一直没有命令面板入口查看当前项目的 capture 积压或清理旧记录。查看需求必须保持只读，不能因为启用 debug、调用语义搜索或解析项目而写日志、建目录或触发模型调用。清理需求则涉及用户数据删除：默认不能连归档一起删，必须由用户在看到范围和路径后确认，并且不能删除非 capture JSON、其他项目的记录或任何记忆库条目。

`/dual-mem doctor` 和 `/dual-mem search` 已经确立了只读配置加载、有界输出和 fail closed 的做法；capture 存储本身也有路径解析和项目 dream 锁。清理需要复用这些安全边界，避免直接递归删除目录而越过项目边界、符号链接或正在运行的 dream。

## 决定

- 新增 `/dual-mem captures`：只读展示当前项目的 capture 摘要，包括 active/archive 条数、当前 `capture.window`、窗口外积压数，以及最多 `CAPTURES_VIEW_LIMIT = 20` 条最近 active 记录（由旧到新排序）。每条显示 `within window` 或 `backlog outside N-record window` 范围标记、创建时间、ID 和经过 `redactSecrets` 的摘要；文本、路径和错误都截断。列表不写任何文件、不创建目录、不写 debug 日志、不调用模型或语义 provider；配置走 `loadDoctorConfig` 只读路径；启用 debug 时也不产生写入。数据目录缺失、记录损坏、符号链接或不可读时 fail closed，错误带路径并说明 `Nothing was changed.`。
- 新增 `/dual-mem captures clear [archive]`：默认只清理当前项目的 active capture 记录，只有显式传入 `archive` 才同时清理 archive。必须先通过 `ctx.ui.confirm` 显示项目、目录范围和保留项；取消返回 `Capture clear cancelled; nothing was deleted.`，非交互环境返回警告且不删除、不创建确认步骤。
- 清理必须走严格路径验证和项目 dream 锁：校验项目 key 编码为单一安全目录名，`dataDir`、`captures`、项目目录、`records`、`archive` 逐段检查不跟随符号链接且真实路径留在允许根内；对每个 `.json` 文件验证是普通文件、可解析、字段合法的当前项目 capture 记录后才删除。非 JSON、无效记录、其他项目记录、符号链接、非普通文件和不可读文件一律跳过并在结果中列出原因。其他目录、其他项目记录和 global/共享域/自身域记忆条目不变。
- 清理期间通过 `acquireDreamLock` 持有项目 dream 锁，锁忙或丢失时 fail closed；丢失锁发生在部分删除后时，结果必须报告已删除数量并保留剩余记录，不误报 `Nothing was deleted.`。删除操作只用 `rm` 针对已通过验证的具体文件；失败文件记录为跳过。空目标目录不创建，锁释放始终在 `finally` 中执行。
- 列表与清理报告都输出纯文本有界结果；清理成功只说明目标目录内经过验证的记录被移除，其他文件和存储未触碰。无新增配置键或 schema 变更。

## 被否决的选项

- **用 `rm -rf <captures>/<project key>` 或按目录整体删除**：无法保证只删 capture 记录，可能删除其他项目、非 JSON 文件或绕过符号链接边界；改为逐文件验证后删除并报告跳过项。
- **默认同时清理 `archive/`**：归档也是用户历史，未明确要求时不应删除；改为显式 `archive` 开关，默认保留并显示 `Archive records: kept (not requested)`。
- **清理前不要求交互确认，或只在非交互模式自动确认**：用户数据删除不可逆，非交互环境也不能替用户做决定；改为必须 `ctx.ui.confirm` 显式确认，非交互直接警告不删除。
- **列表为了省事调用 doctor 的写路径、语义 provider 或普通配置加载**：会破坏零写入和零模型调用保证；列表坚持只读配置加载并只读文件扫描，启用 debug 也不写日志。
- **忽略损坏记录或沿用旧版宽松解析**：会静默漏报甚至误删；改为 fail closed 的只读错误和清理跳过原因，保证用户知道哪些文件没有被触碰。

## 后果

- 新增 `src/capture-report.ts`、`/dual-mem captures` 与 `/dual-mem captures clear [archive]` 命令；`src/capture-store.ts` 增加严格只读检查、路径解析和持有 dream 锁的逐文件清理；`src/commands/memory.ts` 增加子命令与补全。
- 新增单元测试 `test/unit/capture-clean.test.ts` 与集成测试 `test/integration/captures-command.test.ts`，覆盖有界视图、脱敏、debug 零写入、零 provider 调用、确认/取消/非交互、默认保留 archive、显式清理 archive、跳过其他文件和项目、锁忙碌失败与锁丢失部分删除报告、缺失/损坏数据 fail closed、参数用法和补全。
- `README.md`、`README.zh-CN.md`、`skills/pi-dual-mem/SKILL.md`、`docs/scope-v3.md` 和 `docs/persistence-architecture.md`（中英文）记录这两个命令的只读/清理边界、路径与锁保护。
- 无新增配置键、无 schema 变更；未来若调整 capture 视图上限或清理范围，应同时更新本 ADR、命令文档与两类测试。
