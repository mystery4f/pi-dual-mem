# ADR-0034 — T0 工具调用捕获：路径与失败摘要，并把 capture 收成一组

## 背景

ADR-0030 因旧工具记录占活跃 T0 约 95% 而停止了所有工具调用捕获；`#43` 留作未来可选、窄化记录工具路径的提案。设计讨论确认了两个新的需求：成功且带显式路径的调用需要留下路径观察，失败的工具调用需要留下原因摘要，以便 dream 以后能总结“哪些工具容易失败、如何避免”；同时不能恢复旧版那样把命令、参数和文件正文写进 T0 的做法。

Sleep（`aydinnyunus/sleep` v0.8.29）的 Pi 扩展把 `tool_execution_start` 参数中的 `file_path`、`path`、`notebook_path`、`filePath` 暂存为路径，在成功结束时合成 PostToolUse 观察；它把路径放进 `text`/`evidence` 文本观察（`kind=fact`、`source=agent`），且 Pi 扩展跳过失败和无路径调用。本仓库保留自己的结构化 `CaptureRecord`，不复制 Sleep 的文本记录形状。

另外，现有 `capture.assistant`、`capture.thinking`、`capture.window` 是扁平点号键，与新工具开关放在一起显得像多套独立配置；本次一并收进用户级 `capture` 对象，并严格去掉旧扁平键。

## 决定

### 用户级 `capture` 对象

用户级配置改为一个严格嵌套对象，不保留旧扁平键别名：

```json
"capture": {
  "assistant": false,
  "thinking": false,
  "window": 120,
  "toolCalls": {
    "enabled": false,
    "paths": false,
    "failures": false
  }
}
```

- `capture.assistant` / `capture.thinking` / `capture.window` 的默认值与现有行为不变（`false`、`false`、`120`），但键的位置改成 `capture` 对象的字段。
- `capture.toolCalls.enabled` 为工具调用捕获总开关；它关闭时两个子开关一律不生效。
- 总开关开启、两个子开关都关闭时不写任何工具记录；总开关不是“无路径成功调用”开关，避免重现旧版工具记录刷屏。
- `paths=true` 时捕获成功且带路径的工具调用；`failures=true` 时捕获失败的工具调用（有路径或无路径都可）；`path` 字段只有 `paths=true` 时才写。
- 配置解析继续对非法值告警并回退默认值；`capture` 仍只允许用户级配置，项目级键集合不变。
- 配置加载器、默认配置生成、schema、fill 写入器、技能表、架构文档与测试同步更新；本机用户配置在实现后用备份加改写迁移，保留用户已有显式值。

### 工具调用捕获范围与记录形状

- 监听工具调用开始/结束事件；开始事件只按 `toolCallId` 暂存 `{ toolName, pathKey, path }`（最多 2048 条，避免保存完整参数与文件正文），结束事件再按开关和结果写入 T0。
- 跳过 `dual_mem_*`；成功调用必须有显式路径才记录；失败调用在 `failures=true` 时记录，无论参数里有没有路径；带 `parentToolCallId` 的嵌套工具调用按同一规则捕获。
- 路径按固定顺序从 `file_path`、`path`、`notebook_path`、`filePath` 取第一个非空字符串并 trim；`value` 之外的参数键（命令、pattern、query、URL、name、target 等）一律忽略。
- 成功记录不复用通用 `target`：`kind: "tool"`，`tool: { name, outcome: "ok", path }`。路径复用现有单行化、密钥脱敏与 240 字符上限。
- 失败记录：`kind: "tool"`，`tool: { name, outcome: "failed", path?, error? }`；`path` 仅在 `paths=true` 且调用确实带路径时写入；`error` 从失败工具结果中尽力提取一段单行、脱敏、最多 400 字符的短摘要，不保存完整结果或其他参数。
- 重复记录沿用现有 capture 去重窗口，去重键包含新字段（路径、错误摘要）。
- 旧 `kind: "tool"` 记录的 `target` 继续兼容读取与展示，不迁移、不删除、不回填；dream prompt 对新字段显示 `path=`/`error=`，对旧记录显示 `target=`。
- 工具记录（无论成功/失败）继续不进入 `computeSessionEndActivityKey`，不会仅因工具活动触发会话结束 dream。
- 决定与验收细节见新实施票（取代 `#43`）。

## 后果

- 用户开启 `capture.toolCalls.enabled` 后还必须显式开启 `paths` 或 `failures` 才会产生记录；默认三者全关，升级后行为安全。
- 失败摘要使后续 dream 能识别重复失败模式，但只保留受控的短摘要，不保留完整工具输出。
- 旧扁平 `capture.*` 配置将被严格配置契约拒绝；当前用户配置在实现完成后需要备份并迁移到嵌套对象。
- 历史工具记录仍可按旧 `target` 格式扫描；新记录统一使用结构化 `path`/`error`。

## 验收链接

- 实施规格：`#49`（取代 `#43`）。
- 测试：配置解析/schema/fill、capture store、工具事件集成、dream prompt、会话结束触发集成。
- 文档/技能：`docs/` 捕获配置说明与 `skills/pi-dual-mem/SKILL.md` 配置表更新。
