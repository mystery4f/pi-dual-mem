# ADR-0003 — 注入走 systemPromptOptions.sections 的固定 section

## 背景

pi 的 `before_agent_start` 事件暴露可变的 `systemPromptOptions.sections`；除 `preamble` 外的键会渲染成 `<name>…</name>` 标签，并按 section 做差异比较。现有全局记忆插件把文本拼进完整 `systemPrompt`，每次变化都是整段提示替换。

## 决定

- 使用三个固定 section：`dual-mem-global`、`dual-mem-project`、`dual-mem-guidance`。
- 2026-12-13 起三个 section 名带插件名前缀（原名 `global_memory` / `project_memory` / `memory_guidance`，见 ADR-0012）；段名正则由 `CONTENT_SECTIONS` 生成。
- 每轮无条件设置这三个键，空库也写空字符串；省略键等于要求宿主删除该 section。
- 不整体替换 `event.systemPrompt`，也不使用 `appendSystemPrompt` 拼一段。

- 条目内容不能直接拼进 section：注入前只中和形似 `</dual-mem-global>` / `</dual-mem-project>` 的片段（转成 `&lt;/...&gt;`），其他尖括号保留，避免代码类记忆被全量转义。
## 被否决的选项

- **拼接到 `event.systemPrompt`**：绕过 section 级 diff，任何变化都让整段提示缓存失效，并可能覆盖其他插件的修改。
- **只用一个 `memory` section**：全局与项目无法分别刷新，也看不出边界。
- **`appendSystemPrompt` 追加指导文本**：指导和数据生命周期不同，应该能独立更新。
- **检测 `sections` 缺失后降级为改 `systemPrompt`**：宿主类型把 `sections` 定为必填，静默降级会掩盖宿主违约。

## 后果

- section 名成为提示契约的一部分；重命名会让旧快照失配，需要新会话。
- 每个 section 必须保留 `dual-mem-global` / `dual-mem-project` 的原始条目边界，不把两者混在一个标签里。
- 插件依赖 `@earendil-works/pi-coding-agent` 提供 `sections`（peer 下限在脚手架阶段确定）。
