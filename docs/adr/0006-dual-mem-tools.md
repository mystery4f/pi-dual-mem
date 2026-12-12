# ADR-0006 — 三个 `dual_mem_` 前缀工具

## 背景

用户给出的工具契约把写入与删除分成两个入口：`upsert_memory` 用 `replaces` 同时覆盖新增与修正，`delete_memory` 负责遗忘；两条契约都带 `scope` 与 `category`。模型侧描述要求英文，工具名要求 `dual_mem_` 前缀。原契约没有读取入口，而会话内的系统提示是冻结快照，用户问“你记得什么”时需要一条能返回实时条目的路径。

## 决定

- 只注册三个工具：`dual_mem_upsert`、`dual_mem_delete`、`dual_mem_read`。
- `dual_mem_upsert` 参数：`scope`、`category`、`content`、可选 `replaces`；有 `replaces` 时原位替换，没有时追加。
- `dual_mem_delete` 参数：`scope`、`query`；按唯一子串删除。
- `dual_mem_read` 参数：可选 `scope`；省略时返回两个作用域，结果按分类分组并带用量。
- 工具 `description`、参数 `description`、`promptSnippet`、`promptGuidelines` 全部英文；仓库文档保持中文。
- 三个工具都是 `dual_mem_` 前缀，避免与现有记忆插件的 `memory` / `memory_*` 撞名。

## 被否决的选项

- **只保留用户给的两个工具**：没有读取入口，模型只能依赖冻结快照，无法在替换前确认当前措辞，也无法回答“你现在记得什么”。
- **单一 `memory` 工具 + `action` 枚举**：多一层动作路由，且与用户给出的外部契约不一致。
- **四个 `memory_*` 工具（add/replace/remove/read）**：工具清单变长，scope 参数重复四遍，模型还要先选工具再选作用域。
- **只提供 `save_memory`**：无法读回、无法纠正、无法删除，用户只能手改文件。
- **保留 `upsert_memory` / `delete_memory` 原名**：与用户要求的 `dual_mem_` 前缀不一致，也容易与其他记忆插件撞名。

## 后果

- 工具名与现有 `@yandy0725/pi-memory` 的 `memory` 不冲突；两者仍不能同时启用，因为语义与存储都不同。
- `replaces` 与 `query` 都按唯一子串匹配；命中零条或多条时返回候选列表，文件不变。
- `category` 进入条目格式与注入分组（ADR-0002）；新增分类意味着改工具 enum、存储解析和注入顺序三处。
- `dual_mem_read` 与系统提示快照形成两个视图：快照是模型默认看到的，`read` 是实时查询；工具结果里要明确标注来源。
- 工具描述英文意味着中文仓库文档与模型侧文案分开维护，Phase 3 要检查两处不漂移。
