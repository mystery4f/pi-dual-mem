---
name: pi-dual-mem
description: 查看和手动维护 pi-dual-mem 的两层长期记忆文件。触发词：pi-dual-mem、记忆文件在哪、MEMORY.md、记忆存哪里、手动改记忆、记忆排障。
---

# pi-dual-mem 维护

pi-dual-mem 把长期记忆分成两个普通 Markdown 文件：全局记忆跨项目共享，项目记忆按仓库隔离。模型通过 `dual_mem_upsert` / `dual_mem_delete` / `dual_mem_read` 读写，用户也可以直接编辑文件。

## 文件位置

默认根目录是 `~/.pi/agent/dual-mem`（由 `pi-dual-mem.dataDir` 改变）：

| 库 | 默认文件 |
| --- | --- |
| 全局记忆 | `~/.pi/agent/dual-mem/global/MEMORY.md` |
| 项目记忆 | `~/.pi/agent/dual-mem/projects/<项目键>/MEMORY.md` |

每个文件一行一条：`- [category] content`。`category` 只能是 `preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow`；单条正文最多 500 字符，不能换行。注入时按上述分类顺序分组，非法行不会进入系统提示，但会保留在文件里。

## 配置键

配置写在 pi 的 `settings.json` 的 `pi-dual-mem` 对象下：

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `globalCharLimit` | `8000` | 全局 `MEMORY.md` 的总字符上限，超限写入被拒绝 |
| `projectCharLimit` | `12000` | 单个项目 `MEMORY.md` 的总字符上限，超限写入被拒绝 |
| `dataDir` | `<agentDir>/dual-mem` | 两个库的根目录；`~` 按用户 home 展开，`~/x` 是 home 下的 `x` |

非法值不会让插件崩溃：启动时会提示哪个键无效并回退默认值。

## 项目键怎么命名

项目键来自当前仓库的 git remote，按 remote 名字排序后取第一个可用地址：

- URL 归一化为 `host[:port]/path`，去掉凭据和末尾 `.git`，例如 `github.com/owner/repo`。
- 没有可用 remote 时使用 `local/<当前目录的绝对路径>`；本地文件路径的 remote 不参与命名。
- 归一化后的键编码成单级安全目录名：路径分隔符变成 `__`，Windows 非法字符和保留设备名会清理，超过 200 字节时截断并追加一段短哈希。

同一个 remote 的不同 clone 会落在同一个项目库；同名但 remote 不同的仓库不会混在一起。

## 排障顺序

- 先运行 `/memory status`：它显示两库路径、条目数、字符用量与百分比、备份路径、非法行，以及当前会话快照落后磁盘的条数。
- 要机器可读的全量清单，在插件仓库运行 `node scripts/list-memories.mjs`：不需要构建，会打印每个库的路径、条目数和每条描述。
- 文件找不到：先确认 `dataDir` 和上面两个默认路径；项目文件还要确认当前目录的 git remote 是否和写入时一致。
- 写入后模型没看见：当前会话使用冻结快照，正常，开新会话或压缩后才进入系统提示；需要立刻刷新时用 `/memory refresh`，但 `dual_mem_read` 本来就能读回磁盘上的新条目。
- 写入被容量拒绝：`/memory status` 查看当前用量和上限；插件不会自动删除或摘要，由用户决定删哪条，删前备份在 `MEMORY.md.bak`。
- 加载失败：错误信息会带 `E_MEMORY_UNAVAILABLE` 和文件路径；检查目录写权限、文件是否为 UTF-8 无 BOM，UTF-16 文件需要先转换。`.bak` 保留着上一次成功写入前的内容。

## 手动修正一条记忆

- 用编辑器打开对应 `MEMORY.md`，找到要改的 `- [category] content` 行。
- 把整行替换成新的 `- [category] content`，保持分类名合法、正文在一行内且不超过 500 字符。
- 保存后运行 `/memory show` 或 `node scripts/list-memories.mjs` 确认；新内容会在下一次会话、压缩或 `/memory refresh` 后进入系统提示，`dual_mem_read` 可立即读到。
- 不要删除 `MEMORY.md.bak`；它是下一次写入失败时的恢复点。
