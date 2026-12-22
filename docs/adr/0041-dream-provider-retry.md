# ADR-0041 — Dream provider 自动重试与手动重试命令

状态说明：重试前“重置会话”的行为已被 ADR-0060 取代；重试复用同一个连续会话，只重置本次 dream 工具状态，其余决定仍有效。

## 背景

durable dream 运行在模型调用阶段遇到网络、超时或 provider 临时错误时，一次失败就会结束整个周期：夜间和会话结束触发要等下一个时间窗口，手动运行需要用户重新执行。需要一个默认开启、无需配置的恢复机制，同时保持现有锁、协调器、日志、报告、工具状态清理和人工确认边界不变；自动重试耗尽后，用户应能明确重试最近一次失败的运行。

## 决定

### 自动重试

- 只在 durable dream 执行器的 provider 阶段失败或模型输出校验失败（如旧格式 JSON 无效、响应格式错误）时重试，最多共 3 次尝试（首次 + 2 次重试）。上下文窗口错误、取消、锁和所有权错误不重试；既有测试注入 executor 的行为保持不变；校验错误重试耗尽后保留 validation 阶段并注明已尝试次数。
- 两次重试之间的固定退避为 1 秒和 3 秒，等待监听 `AbortSignal`；取消时立即结束且不继续重试。测试可通过内部 `retryDelaysMs` 注入更短延迟，不新增用户配置键。
- 每次重试前重新配置并重置会话、重新建立本次 dream 工具运行状态，避免半截对话或上一次尝试的 staged 工具状态残留。
- 中间尝试失败不写失败日志、报告或失败进度；只有最终失败才记录 `Dream failed`、写失败报告和失败进度。进度和状态可携带 `attempt`/`attempts`（运行中显示尝试次数），最终错误保留原始模型错误，并在自动重试耗尽时注明已尝试 3 次。

### 手动重试

- 新增 `/dual-mem dream-retry`，复用 `/dual-mem dream-run` 的启动、手动请求队列和项目协调器路径，不新建队列或调度器。
- 仅当当前项目 journal 的最近一次运行 `lastRun.outcome === "failed"` 时启动，并把上次失败错误作为 `previousError` 传入；否则不启动，提示没有可重试的失败 dream，并引导使用 `/dual-mem dream-run`。
- 命令 usage、补全列表和技能文档补充 `dream-retry`。

## 被否决的选项

- **新增 `dream.retry.enabled` / `dream.retry.maxAttempts` 配置**：需求未要求可调，默认行为足够，不扩大配置 schema。
- **手动重试单独建队列或调度器**：复用现有 manual request 队列与协调器更简单，也不引入重复状态。
- **对所有 executor 统一原地重试**：会绕过 durable 的会话重置和工具状态清理，且容易在中间尝试写入失败进度；重试放在 durable 执行器内部更安全。

## 后果

- 临时 provider 故障不再直接导致一次完整 dream 周期失败；失败日志和报告只反映最终结果。
- `/dual-mem dream-retry` 与 `/dual-mem dream-run` 共享协调、排队和通知语义，只增加失败判断与 `previousError` 传递。
- 本次不新增配置键；协议、存储布局和 pending review 交易引擎（ADR-0040）不变。

## 修订

- 2026-12-21：模型输出异常（旧格式 JSON 带说明文字、响应格式非法等 validation 阶段失败）与 provider 阶段失败一样自动重试（1 秒、3 秒退避，最多 3 次），不再一次失败就记为 skipped；重试耗尽后保留 validation 阶段并注明已尝试次数。
- 2026-12-21（修复）：重试耗尽后的 journal 结果统一记为 `failed`（此前 validation 阶段仍记为 `skipped`、通知前缀为 `Dream skipped:`，导致 `/dual-mem dream-retry` 认为没有可重试的失败）；`/dual-mem dream-retry` 同时接受旧版本留下的 `skipped` 记录。
