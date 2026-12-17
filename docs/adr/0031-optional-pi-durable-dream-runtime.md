# ADR-0031 — 可选的 pi-durable 做梦运行时适配层

状态：已实现（issue #44，2026-12-18）

## 背景

当前 dream 默认在 Pi 进程内通过 `DreamProvider` 的一次性 `complete(prompt)` 调用执行；`createPiDreamProvider` 使用 `streamSimple`，未设置 `sessionId`，`cacheRetention` 为 `"none"`。进程退出、重启或断线会丢失进行中的 dream；`@earendil-works/pi-ai` 的流式选项支持 `cacheRetention`（`short` / `long` / `none`）和 `sessionId`。

已有两个可替换接缝：

- `src/dream.ts` 的 `DreamExecutor` / `DreamCheckpointStore` 接口；
- `src/dream-durable.ts` 中可选的 pi-durable 适配实现。

## 决定

- 默认仍保持进程内一次性 provider，不改变未配置时的 `/dual-mem dream-run`、夜间触发和会话结束触发行为。
- 提供显式 opt-in 配置 `dream.durable: { "enabled": false }`；仅当 `enabled: true` 且 `dream.model` 有效时尝试使用 pi-durable，未配置时仍走 `LocalDreamExecutor` / 本地 checkpoint。
- `openDurableDreamRuntime()` 动态加载 `@earendil-works/pi-durable` 及其 JSONL 存储和 `@earendil-works/chord/context`；该包仅是 `devDependencies` 中的可选测试/类型依赖，不进入 `peerDependencies` 或运行时硬依赖。缺失或初始化失败时发出警告并回退到进程内路径。
- 每个项目对应一个持久 conversation；映射与 checkpoint 保存在 `<dataDir>/dream-durable/<encoded-project-key>/` 的 JSONL session doc 中。每次运行先按当前 `dream.model`（provider/id/thinking）重新配置 conversation 并 reset 对话，再提交构建好的 prompt；provider 支持时使用稳定的 `sessionId` 与 `cacheRetention: "short"`，减少重复前缀成本。
- `DurableDreamExecutor` / `DurableDreamCheckpointStore` 复用共享的提示词构建、上下文窗口检查、输出校验与 checkpoint 归一化；未打开运行时调用会 fail closed 并给出明确错误。
- T0/T1 存储、候选校验、dream 锁、人工确认边界和报告格式保持不变；durable 适配层只替换执行与 checkpoint 持久化。

## 被否决的选项

- **把 pi-durable 变成默认运行时/硬依赖**：改变现有安装体积和失败模式，且目前只是可选的可靠性增强。
- **引入常驻守护进程**：插件定位是会话内扩展；先用任务/会话持久化，不引入额外守护进程。
- **改变候选确认边界**：dream 仍然只产生待确认候选，不能自动写记忆。

## 后果

- 新增 `src/dream-durable.ts` 运行时适配、`dream.durable` 配置与 schema，并通过显式开关隔离失败面。
- 测试覆盖配置默认值与 resolver、schema parity、缺少可选包、初始化失败回退、checkpoint 持久化、重开复用稳定 `sessionId`、模型/thinking 变更与输出校验错误。
- 运行时依赖仍是可选的；未安装 `@earendil-works/pi-durable` 或初始化失败只影响开启 `dream.durable` 的调用，并自动回退。
