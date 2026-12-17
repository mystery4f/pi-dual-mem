# ADR-0030 — T0 只捕获对话，会话结束触发跟随 capture（#37 修订）

## 背景

ADR-0028 把工具活动作为 T0 capture 的一种记录类型：`src/index.ts` 在 `tool_execution_start` / `tool_execution_end` 中无条件写入 `kind: "tool"` 记录，记录工具名、结果和单个参数摘要（路径、命令等）。实际项目的 T0 活跃记录里工具记录约占 95%（631 条中 599 条），对话本身反而很少。

同时，#37 的会话结束触发最初把活动键定义为「当前条目库 + pending 队列」，而不是 T0 对话记录。结果是：只聊天不改记忆时永远不触发；手动 upsert 一个条目反而会触发，和用户预期的「会话结束做一次对话沉淀」不一致。

用户明确决定不记录工具路径；工具路径捕获的窄化需求另见 issue #43。

## 决定

### 停止写入工具记录

- 删除 `src/index.ts` 中的 `tool_execution_start` / `tool_execution_end` capture 钩子；`toolStarts` 暂存表一并删除。新会话不再产生 `kind: "tool"` 记录。
- 保留 `CaptureRecord` 的 `tool` 字段、`captureToolTarget` 和 dream scan/format 的读取兼容；历史工具记录仍可读，不自动删除用户数据。
- `kind: "user"` 仍始终捕获（脱敏、注入扫描后）；`kind: "assistant"` / thinking 仍由 `capture.assistant` / `capture.thinking` 独立控制，默认关闭。

### 会话结束触发改为跟随 T0 对话 capture

- `computeSessionEndActivityKey` 改为哈希当前项目 T0 历史（active + archive）中的会话 capture ID，过滤掉 `kind: "tool"`；ID 排序后哈希，归档/消费不改变活动键，只有新增对话 capture 才会改变。
- 触发节奏不变：`agent_settled` 30 秒去抖，`before_agent_start`、`session_tree`、`session_shutdown` 取消；最小间隔 10 分钟；与手动/夜间 dream 共用 dream 锁，重叠运行跳过。
- 本轮不增加「至少 3 条新记录」门槛，避免额外队列状态与配置；保留现有去抖和最小间隔作为成本控制。
- 会话结束状态文件 `dreams/session-end/<encoded-key>.json` 的 `version` 升为 `2`。旧 `version: 1` 文件按损坏/缺失处理，下一次 `session_start` / `before_agent_start` 自动重新建立基线，避免把旧的 entries+pending 键误当成 capture 键。
- 基线仍在 `session_start` / `before_agent_start` 建立，因此启用开关时已有对话历史不会触发模型调用；只有之后新增对话 capture 并再次 settle 才会运行。

## 被否决的选项

- **继续在所有工具结束时写 T0 记录**：对话记录被工具路径淹没，且用户明确不希望记录工具路径。
- **会话结束继续按 entries/pending 变化触发**：只聊天时不会触发，手动改记忆反而触发，与目标相反。
- **自动删除已有工具记录**：属于用户数据；本轮只停止新增并按兼容读取，清理另议。
- **增加最少记录数门槛**：会引入额外状态和配置，需求未明确；先保留现有去抖 + 最小间隔。

## 后果

- T0 新增记录只剩用户提示（以及可选 assistant/thinking），dream 输入不再被工具路径刷屏。
- 旧项目的 T0 历史中仍存在 `kind: "tool"` 记录，扫描和报告继续读取；`issue #43` 负责未来可选、窄化的工具路径捕获。
- 会话结束触发在只对话、不写记忆的场景下也会正常触发一次 dream；`version: 1` 状态文件会被安全忽略并重建。

## 验收链接

- `test/unit/dream-session-end.test.ts` — capture ID 活动键、状态存储。
- `test/integration/dream-session-end.test.ts` — 无对话不触发、只改记忆不触发、对话 capture 触发、shutdown 取消、并发跳过。
- `test/integration/capture-scan.test.ts` — 用户提示捕获、工具事件不再写入 T0、assistant/thinking 开关。
- `pi-dual-mem.schema.json` — `dream.sessionEnd` 配置形状（未变）。
