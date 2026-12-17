# ADR-0017 — 配置搬进插件自己的 `pi-dual-mem.json`

## 背景

v3 的配置一直挂在 pi 的 `settings.json` 下（`pi-dual-mem` 对象）。用户 2026-12-14 要求把这个对象整体搬走：「我们自己弄一个 `pi-dual-mem.json`」，并补一句「注意这个 json 提供 json schema」。原因是插件自己的键混在宿主的设置文件里：迁移、备份、手改都碰同一份文档，宿主升级或人工清理容易连带改坏；编辑器也没有针对这些键的校验。

## 决定

- 用户配置：`<agentDir>/pi-dual-mem.json`，扁平键（`dataDir`、`domainDefinitions`、`defaultDomains`、四个预算键、`writePolicy`、`projectKey`、`projectAliases`），首个键 `$schema` 指向仓库根的 `pi-dual-mem.schema.json`（raw.githubusercontent URL）。缺失或空文件等于全部默认值。
- 项目配置：`<project>/.pi/pi-dual-mem.json`，深合并、项目优先，但只允许 `domains` 与 `writePolicy`（外加 `$schema`）；其它键发一条启动警告并忽略，因为它们属于整机范围。
- 旧键处理：`settings.json` 里的 `pi-dual-mem` 对象**不再读取**；启动时若发现仍在，给一条一次性提示，指向新文件名。不做自动迁移，避免替用户改宿主的设置文档。
- 写入路径：`dual_mem_create_domain` 与 `/dual-mem domain new` 写用户配置文件，保留已有自定义 `$schema`、补默认 schema、先 `<file>.bak` 备份再原子替换（`.tmp` + rename）。拒绝时文件字节不变。
- `/dual-mem config fill` 把缺失的默认值补进用户配置文件，让所有配置项可见；只补缺失键，保留已有值与未知键，`$schema` 保持在首位，文件变化前先写 `<file>.bak`，JSON 损坏时拒绝写入且文件字节不变。
- 伴随脚本（`list-memories.mjs`、`import-legacy.mjs`、`promote-domains.mjs`）同样只读 `pi-dual-mem.json`。
- `writePolicy` 的 v1.1 键 `self` / `project` 继续生效，落到域库的 `domain` 键。

## 被否决的选项

- **继续放 `settings.json`**：宿主文档与插件配置互相牵连，备份和手改都在同一份文件上；且没有按插件分文件的 schema 入口。
- **启动时自动迁移旧键**：会静默改写用户正在使用的宿主设置文件；一次性提示足够，决定权留给用户。
- **项目文件允许所有键**：`dataDir` 之类整机级配置若按项目变化，两个项目会指向不同库，快照与路径判断都失去意义。
- **为补全默认值单开 `/dual-mem init`**：场景是往已有用户配置文件里补全可发现项，不是初始化新项目；叫 `init` 会误导成创建或重置，`config fill` 明确只补缺失键。
- **启动时自动把默认值写进用户配置，或自动改写项目配置**：不在用户没有执行命令时改动其文件；缺省值在解析时已经生效，只有用户需要可见清单时才显式落盘。项目配置只允许 `domains` 与 `writePolicy`，把整机级默认写进去会破坏作用域边界。

## 后果

- 用户手改前先看随仓库发布的 schema，编辑器即时校验键名与取值。
- `pi-dual-mem.schema.json` 的顶层键与解析器键、`writePolicy` 的 `global`/`domain`/`self`/`project` 由自动化测试比对，漂移会让 `npm run verify` 失败。
- 迁移是手工的：删除 `settings.json` 里的 `pi-dual-mem` 键，把内容搬进 `pi-dual-mem.json`；提示会在启动时报出旧键。
- 测试全部用临时 `agentDir` 与 `cwd`，扩展工厂新增 `{ agentDir, cwd }` 选项，测试不再读取真实 `~/.pi/agent`。
