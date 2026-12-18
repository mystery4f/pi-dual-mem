# ADR-0031 — 默认使用 pi-durable 的做梦运行时适配层

状态：已实现（issue #44，2026-12-18）；2026-12-18 更新为默认开启

## 背景

当前 dream 默认在 Pi 进程内通过 `DreamProvider` 的一次性 `complete(prompt)` 调用执行；`createPiDreamProvider` 使用 `streamSimple`，未设置 `sessionId`，`cacheRetention` 为 `"none"`。进程退出、重启或断线会丢失进行中的 dream；`@earendil-works/pi-ai` 的流式选项支持 `cacheRetention`（`short` / `long` / `none`）和 `sessionId`。

已有两个可替换接缝：

- `src/dream.ts` 的 `DreamExecutor` / `DreamCheckpointStore` 接口；
- `src/dream-durable.ts` 中可选的 pi-durable 适配实现。
- `src/dream-durable.ts` 中默认的 pi-durable 适配实现。
## 决定

- 默认使用 pi-durable 适配层：当 `dream.model` 有效且 `dream.durable.enabled` 为 true 时（默认 true），`/dual-mem dream-run`、夜间触发和会话结束触发都通过 pi-durable 执行；`LocalDreamExecutor` / 本地 checkpoint 仅在显式关闭或初始化失败时作为回退。
- `dream.durable` 默认 `{ "enabled": true }`；显式 `{ "enabled": false }` 回到进程内 `LocalDreamExecutor`；缺少有效 `dream.model` 时该运行时关闭（显式开启时警告）。
- `openDurableDreamRuntime()` 动态加载 `@earendil-works/pi-durable` 及其 JSONL 存储和 `@earendil-works/chord/context`；该包现在位于 `dependencies`（不再是可选/仅测试依赖），仍惰性加载。包缺失或初始化失败时发出警告并回退到进程内路径。
- 每个项目对应一个持久 conversation；映射与 checkpoint 保存在 `<dataDir>/dream-durable/<encoded-project-key>/` 的 JSONL session doc 中。每次运行先按当前 `dream.model`（provider/id/thinking）重新配置 conversation 并 reset 对话，再提交构建好的 prompt；provider 支持时使用稳定的 `sessionId` 与 `cacheRetention: "short"`，减少重复前缀成本。
- `DurableDreamExecutor` / `DurableDreamCheckpointStore` 复用共享的提示词构建、上下文窗口检查、输出校验与 checkpoint 归一化；未打开运行时调用会 fail closed 并给出明确错误。
- T0/T1 存储、候选校验、dream 锁、人工确认边界和报告格式保持不变；durable 适配层只替换执行与 checkpoint 持久化。

## 被否决的选项

- **保持 pi-durable 仅为显式 opt-in 且只放 devDependencies**：用户要求默认使用它，在不引入常驻守护进程的前提下把持久化运行时作为默认路径；初始化失败仍有本地回退。
- **引入常驻守护进程**：插件定位是会话内扩展；先用任务/会话持久化，不引入额外守护进程。
- **改变候选确认边界**：dream 仍然只产生待确认候选，不能自动写记忆。

## 后果

- 新增 `src/dream-durable.ts` 运行时适配、默认开启的 `dream.durable` 配置与 schema；初始化失败仍由本地路径兜底。
- 测试覆盖默认配置、显式关闭、schema parity、缺少依赖/初始化失败回退、checkpoint 持久化、重开复用稳定 `sessionId`、模型/thinking 变更与输出校验错误。
- `@earendil-works/pi-durable` 作为运行时依赖随包安装；缺失或初始化失败只影响该次运行并自动回退到进程内执行器。
