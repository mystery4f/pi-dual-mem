# ADR-0010 — v1.1 改动日志、写入策略、跨库搬移与项目键覆盖

## 背景

v1 只有单份 `.bak`，误改后没有历史可查，也无法撤销；`auto` 写入对每条记忆都直接落盘，没有“先确认”的入口；跨库搬移只能让模型先 upsert 再 delete，两步之间失败会留下重复或缺失；项目键只能由 git remote 推导，多仓库共享或 monorepo 拆分没有出口；条目没有日期，用户无法判断记忆新旧。

## 决定

- 增加追加式 `changes.jsonl`，放在 `dataDir` 根目录；每条记录包含 `id`、`timestamp`、`scope`、`operation`、`oldContent`、`newContent`、`storePath`（写到哪个 `MEMORY.md`），并根据操作补充 `oldCategory`、`newCategory`、`targetScope`、`targetStorePath`、`undoneId`。日志只追加，不重写、不截断。
- `dual_mem_upsert`、`dual_mem_delete`、`dual_mem_move` 成功后各追加一条记录；记录失败不回滚已经落盘的记忆写入。
- `/dual-mem log [n]` 读取最近 `n` 条（默认 10）并按新到旧显示；`/dual-mem undo` 反向执行最近一条未被撤销、且 `storePath` 等于当前工作区库路径的写入（没有 `storePath` 的旧记录照旧参与），成功后追加一条 `operation: "undo"` 记录，而不是删除旧记录。已经出现在 `undoneId` 中的记录不再参与撤销。
- 写入策略按作用域配置为 `auto`、`confirm`、`off`，默认 `auto`。`off` 直接拒绝写入；`confirm` 不落盘，返回待确认 id，用户执行 `/dual-mem confirm <id>` 才真正写入。
- 待确认写入只保存在当前进程内，重启或换会话即失效；不把待确认内容写进磁盘，避免出现“看不见的草稿”。
- 新增独立动词 `dual_mem_move`，参数为 `from`、`to`、`query`；源库必须唯一命中，目标库已有完全相同条目时拒绝；先写目标库，目标成功后再删源条目，源删除失败时回滚目标写入。
- 配置增加 `projectKey` 与 `projectAliases`：手动键优先于别名，别名把推导键映射到同一项目库；只做一次映射，避免链式解析。
- 条目日期存放在同目录 `MEMORY.md.dates.json`，键为分类加内容；日期不计入 `globalCharLimit` / `projectCharLimit`，`/dual-mem show` 有日期时显示“记录 / 更新”，没有日期显示“未知”。

## 被否决的选项

- **把改动日志写进 `MEMORY.md`**：会占用容量、干扰条目解析，也会让注入读到历史记录。
- **undo 时删除旧日志**：日志不可变才能审计；删除会让“撤销的撤销”无法判断。
- **把待确认写入持久化**：重启后的待确认队列需要恢复策略与过期规则，v1.1 不增加这套状态。
- **`confirm` 先写临时文件再改名**：临时文件仍可能被误读；不落盘更符合“确认前没有写入”。
- **跨库搬移先删源再写目标**：源删除成功而目标写入失败会丢记忆；先写目标、失败回滚目标更安全。
- **日期写进条目行**：会改变条目格式、消耗 500 字符上限并影响注入；旁车文件不改变记忆正文。

## 后果

- 每次写成功多一次日志追加；日志增长由用户自行清理，插件不自动截断。
- `confirm` 的待确认 id 只在本进程有效，重启后需要重新发起写入。
- 条目文件不再保留自动 `.bak`；需要更早版本时查 `changes.jsonl`（用户配置文件的 `<configPath>.bak` 保留）。
- 旁车日期文件与 `MEMORY.md` 分开维护，用户手改 `MEMORY.md` 后旧日期可能变成“未知”。

## 修订

- 2026-12-13：改动记录补 `storePath` 与 move 的 `targetStorePath`。多个工作区的项目写入共用一个 `changes.jsonl`，旧记录只有 `scope`，`/dual-mem undo` 会把别的仓库的写入当成自己的：要么报“没有这条内容”卡住本工作区的撤销，要么在内容恰好相同时改错库。撤销现在跳过 `storePath` 与当前库路径不符的记录；没有该字段的旧记录保持可撤销。
- 2026-12-14：move 记录还按 `targetStorePath` 判归属，全局→项目的搬移只在存放该条目的那个仓库里算可撤销；撤销按记录从新到旧逐条尝试，遇到 `E_NO_MATCH`（条目已被搬走或手删）继续看更早的记录，全部落空才回“No change is available to undo in this workspace”，其他错误照旧直接报出。
