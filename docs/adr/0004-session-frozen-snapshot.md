# ADR-0004 — 会话内冻结记忆快照，压缩后刷新

## 背景

系统提示是模型请求的稳定前缀。如果每轮都从磁盘重读记忆并重建提示，会话中任何一次写入都会让后续请求的前缀缓存失效；resume 和 fork 还会把当时不存在的记忆带进旧分支。

## 决定

- 会话第一次加载时抓取两个存储的注入文本，形成记忆快照。
- 快照通过 `pi.appendEntry('pi-dual-mem:snapshot', { sessionId, global, project })` 持久化到当前会话。
- 同一会话的普通轮次、resume、fork 都复用它；`session_tree` 选择当前分支上属于本会话的快照。
- `session_compact` 后重新读取两个存储并生成新快照。
- `dual_mem_*` 工具的写入只改变磁盘与工具返回值，不改变当前会话的系统提示；工具返回与卡片必须提示“下个新会话或压缩后生效”。
- `/dual-mem refresh` 通过追加一条新快照实现，后续 resume/fork 按 `session_tree` 取最新一条；`/dual-mem status` 显示快照落后磁盘的条数。

## 被否决的选项

- **每轮从磁盘重读并重建提示**：磁盘 I/O 可接受，但系统提示每轮变化会让前缀缓存反复失效，且会话中写入会立刻污染当前对话。
- **只在内存中冻结、不持久化**：resume 后插件重启，找不到原快照，只能用当前磁盘内容，旧分支会漂移。
- **每轮都 appendEntry 新快照**：会话记录膨胀，且快照本应只随新会话或压缩变化。
- **fork 时复制父分支快照但忽略 sessionId**：不同会话可能同名，必须校验 sessionId。

## 后果

- 用户在同一会话里刚保存的记忆，要等新会话或压缩后才进入系统提示；工具 `read` 能立即读回，状态栏显示磁盘实时用量。
- 快照注入文本受 `pi-dual-mem.injectionCharLimit`（默认 30,000 字符）约束；超出时按 modified 最旧丢弃共享域条目并带隐藏标记，全局与自身域永不丢；仍超限时注入内给出超限告警，快照同时记录 `budget` 状态（limit、used、hidden、overLimitBy、unreadable），避免把会话记录撑爆。不可读的库保留告警文本并记入 `unreadable`，不再静默当空库。
- `session_compact` 之后旧的 appendEntry 仍在历史里；读取时必须取最新一条。
