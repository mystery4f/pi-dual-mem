# ADR-0031 — pi-durable 作为唯一做梦运行时

状态：已实现（issue #44，2026-12-18）；2026-12-20 更新为仅保留 pi-durable 且失败关闭（issue #59）；2026-12-20 补充每轮 reset 带 journal handoff（issue #65，见 ADR-0039）

## 背景

早期 dream 在 Pi 进程内通过 `DreamProvider` 的一次性 `complete(prompt)` 调用执行；`createPiDreamProvider` 使用 `streamSimple`，未设置 `sessionId`，`cacheRetention` 为 `"none"`。进程退出、重启或断线会丢失进行中的 dream；`@earendil-works/pi-ai` 的流式选项支持 `cacheRetention`（`short` / `long` / `none`）和 `sessionId`。

issue #44 引入 `@earendil-works/pi-durable` 适配层作为默认路径，同时保留 `dream.durable.enabled` 开关和本地进程内执行器/checkpoint 作为回退。两套运行时让执行差异、恢复规则和测试面重复；issue #59 删除本地实现与回退，只保留 pi-durable。

## 决定

- `@earendil-works/pi-durable` 是唯一的 dream 运行时：`/dual-mem dream-run`、夜间触发和会话结束触发在 `dream.model` 有效时都通过它执行；不再有 `dream.durable.enabled` 开关、`LocalDreamExecutor`、`createPiDreamProvider`、本地 checkpoint 存储或进程内回退。旧配置里的 `dream.durable` 键被忽略且不会导致崩溃。
- `openDurableDreamRuntime()` 动态加载 `@earendil-works/pi-durable` 及其 JSONL 存储和 `@earendil-works/chord/context`；该包位于 `dependencies`，仍惰性加载。包缺失或运行时无法打开时失败关闭，返回可操作错误（指出安装/修复 `@earendil-works/pi-durable`，并说明本地 dream 回退已移除），不调用模型、不写报告或候选、不消费 capture。
- 每个项目对应一个持久 conversation；映射与 checkpoint 保存在 `<dataDir>/dream-durable/<encoded-project-key>/` 的 JSONL session doc 中，已有数据保持可读且无需迁移。每次运行先按当前 `dream.model`（provider/id/thinking）重新配置 conversation，并按 ADR-0039 的确定性有界 journal handoff reset 对话，再提交构建好的 prompt；provider 支持时使用稳定的 `sessionId` 与 `cacheRetention: "short"`，减少重复前缀成本。
- `DurableDreamExecutor` / `DurableDreamCheckpointStore` 复用共享的提示词构建、上下文窗口检查、输出校验与 checkpoint 归一化；未打开运行时调用会 fail closed 并给出明确错误。
- 待处理/隔离/去重、候选校验、dream 锁与协调、恢复、进度与只读 transcript 查看、人工确认边界和报告格式保持不变；durable 适配层只替换执行与 checkpoint 持久化。旧本地路径遗留在 `<dataDir>/dreams/projects/` 下的文件保持原样但不再读取。

## 被否决的选项

- **在依赖缺失或初始化失败时回退到进程内执行器**：本地回退已删除；失败关闭让缺失依赖立即暴露，避免同一产品出现两种恢复与持久化语义。
- **保留 `dream.durable.enabled` 作为关闭开关**：唯一运行时不需要第二套本地路径；保留开关只会暗示回退仍然存在。
- **引入常驻守护进程**：插件定位是会话内扩展；先用任务/会话持久化，不引入额外守护进程。
- **改变候选确认边界**：dream 仍然只产生待确认候选，不能自动写记忆。

## 后果

- 删除 `src/dream-durable.ts` 之外的本地运行时适配、进程内 provider、本地 checkpoint 存储、`dream.durable` 配置/schema 和配置面板项；面板与文档只描述 pi-durable 路径。
- 测试覆盖依赖缺失/初始化失败的 fail-closed 错误与零副作用、默认走 pi-durable、checkpoint 持久化、重开复用稳定 `sessionId`、模型/thinking 变更、输出校验错误、旧开关被忽略，以及既有的 pending/quarantine/dedup、进度查看、锁与恢复行为。
- `@earendil-works/pi-durable` 作为运行时依赖随包安装；缺失或初始化失败会使该次 dream 失败并提示安装或修复，不再静默切换运行时。
