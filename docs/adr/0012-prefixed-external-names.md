# ADR-0012 — 对外名字统一带插件名前缀

## 背景

- 插件登记到宿主的名字都落在共享命名空间里：工具名、系统提示词 section、斜杠命令、设置键、状态键、会话记录类型。一个会话装着上百个扩展，裸的通用名撞上时不会报错，先加载的赢。
- v1 只给工具名加了前缀（ADR-0006）。三个 section 名 `global_memory` / `project_memory` / `memory_guidance` 和命令 `/memory` 一直是裸名；旧的 `@yandy0725/pi-memory` 同样注册 `memory` 命令，两者同时启用时必然相撞。
- 用户要求（2026-12-13）：写代码前先盘点所有对外名字，按规范补前缀；工具保持下划线写法，其余用连字符。

## 决定

- 一个插件一个命名空间，所有对外登记的名字都带插件名，不留裸的通用名。
- 工具名用 `dual_mem_` + 动词 + 对象，下划线写法沿用 ADR-0006。
- 其余对外名字统一用连字符写法 `dual-mem-`：
  - system prompt section：`dual-mem-global`、`dual-mem-project`、`dual-mem-guidance`；
  - 斜杠命令：`/dual-mem`，子命令 `status` / `show` / `refresh` / `log` / `undo` / `confirm` 不变。
- 宿主自带前缀的三处保持不变：设置键与状态键 `pi-dual-mem`，会话记录类型 `pi-dual-mem:snapshot`。
- 数据目录里的文件名（`MEMORY.md`、`changes.jsonl`、`MEMORY.md.dates.json`、`.bak`、`.lock`）不改：它们在插件自己的 `dual-mem/` 目录下，不进入任何共享命名空间；旧插件的 `MEMORY.md` 还是导入脚本的识别目标。
- section 名的正则（`CLOSING_TAG_PATTERN`）由内容 section 常量生成，不再手写一份，避免两处漂移。
- `/memory` 不保留别名：别名等于继续占用那个会撞的通用名。

## 被否决的选项

- **只改三个 section 名，命令不动**：`/memory` 正是已经证实会撞的那个名字。
- **section 名也用下划线（`dual_mem_global`）**：可行，但 section 名和命令是给人看、给人敲的，和包名、命令名用同一种连字符写法更一致；下划线只留给受提供方函数名规则约束的工具。
- **给 `/memory` 留别名并提示改名**：旧插件同时启用时 `/memory` 仍会被它抢走，别名只是把撞名藏起来。
- **文件名也加前缀**：文件在插件私有目录里，不与人共享名字，改名只会让导入脚本和多处路径多一层。

## 后果

- 改名随代码生效：运行中的会话 `/reload` 或新开会话后使用新名字。会话快照里只存内容、不存 section 名，旧会话的快照可以继续用。
- 所有提到 `/memory …` 的工具提示、规则文本、技能和文档一并改名；模型在旧对话里记住的 `/memory` 需要用户提醒一次。
- 线路验证（2026-12-13，真实安装顺序，两个冻结提示词的扩展在前）：连续两轮请求的系统消息标签为 `tools,rules,docs,model,cwd,ponytail,pretty-task,dual-mem-global,dual-mem-guidance`，各出现一次，没有加载错误和扩展报错。
