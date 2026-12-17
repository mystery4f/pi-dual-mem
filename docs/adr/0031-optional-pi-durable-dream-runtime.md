# ADR-0031 — 可选的 pi-durable 做梦运行时适配层（阶段 2 设计）

## 背景

当前 dream 默认在 Pi 进程内通过 `DreamProvider` 的一次性 `complete(prompt)` 调用执行；`createPiDreamProvider` 使用 `streamSimple`，未设置 `sessionId`，`cacheRetention` 为 `"none"`。进程退出、重启或断线会丢失进行中的 dream；`@earendil-works/pi-ai` 的流式选项支持 `cacheRetention`（`short` / `long` / `none`）和 `sessionId`，`@earendil-works/pi-durable` 也已在环境中存在，但 pi-dual-mem 目前没有接入它。

已有两个可替换接缝：

- `src/dream.ts` 的 `DreamExecutor` / `DreamCheckpointStore` 接口；
- `src/dream-durable.ts` 中 fail-closed 的 `DurableDreamExecutor` / `DurableDreamCheckpointStore` 占位实现。

## 决定（待实现，由 issue #44 跟踪）

- 默认仍保持进程内一次性 provider，不改变现有 `/dual-mem dream-run`、夜间触发和会话结束触发的行为。
- 未来提供一个显式 opt-in 的 pi-durable 适配层，实现 `DreamExecutor` 与 `DreamCheckpointStore`；未配置时仍走 `LocalDreamExecutor` / 本地 checkpoint。
- `@earendil-works/pi-durable` 作为可选动态依赖，不加入硬依赖；缺失或初始化失败时给出明确错误并允许回退到进程内路径。
- 每个项目对应一个持久 conversation/task；在 provider 支持时传入稳定 `sessionId` 与合理的 `cacheRetention`，减少重复前缀成本。
- T0/T1 存储、候选校验、dream 锁、人工确认边界和报告格式保持不变；durable 适配层只替换执行与 checkpoint 持久化。

## 被否决的选项

- **把 pi-durable 变成默认运行时/硬依赖**：改变现有安装体积和失败模式，且目前只是可选的可靠性增强。
- **引入常驻守护进程**：插件定位是会话内扩展；先用任务/会话持久化，不引入额外守护进程。
- **改变候选确认边界**：dream 仍然只产生待确认候选，不能自动写记忆。

## 后果

- 本轮无运行时变更；现有实现与测试保持不变。
- 后续实现时必须新增显式配置和测试，覆盖无依赖、初始化失败、恢复/重试、锁冲突和回退路径。
