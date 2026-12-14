# ADR-0015 — 记忆按领域组织，取代按项目（领域记忆）

## 背景

- v1 只有两个作用域：`global` 与 `project`，项目库按仓库隔离。2026-12-14 用户提出：项目记忆是错误的设计，记忆应按可复用领域组织；新建 pi 插件项目时不该从零开始，而 pi 插件这类领域知识放进全局库显然不合适。
- 一个项目天然横跨多个领域：pi-dual-mem 本身既是 pi 插件开发，又是这个仓库，又用到 git。
- issue #12 的「多个仓库同属一个项目」诉求，共享域可以覆盖其中一部分。

## 决定

- 三种库：`global` 不变（ADR-0013 的规则保留）；自身域（身份沿用项目键，自动存在，只有当前项目读到）；共享域（按名字定义，被多个项目显式激活，所有激活者读到同一份内容）。
- 存储：自身域 `domains/self/<编码后的项目键>/`，共享域 `domains/shared/<域名>/`；两个子目录从结构上排除手写 `projectKey` 与域名同名（编码后仍是 `foo`）的相撞。域名规则 `^[a-z][a-z0-9-]{0,63}$`，保留名 `self`、`global`。旧 `projects/` 目录首次打开时整体改名到 `domains/self/`，不自动合并。
- 域定义在用户级设置 `pi-dual-mem.domainDefinitions`（`{ "<域名>": "一句话说明" }`，说明必填、不超过 200 字符）；激活在项目级 `pi-dual-mem.domains`，缺键时用用户级 `pi-dual-mem.defaultDomains`，项目列表存在则整份替换。不做自动匹配。
- 注入三个固定 section：`dual-mem-global`、`dual-mem-domains`、`dual-mem-guidance`；`dual-mem-domains` 开头是 Active domains 索引（域名 + 说明），空域只进索引。快照格式 `{ global, domains }`，旧 `{ global, project }` 按自身域读。
- 工具：`dual_mem_upsert` / `dual_mem_delete` / `dual_mem_read` 的 `scope` 取 `"global" | "domain"`，加可选 `domain`（省略或 `"self"` 即自身域）；`dual_mem_move` 的 `from` / `to` 取 `"global"`、`"self"` 或域名。新增 `dual_mem_create_domain` 与 `dual_mem_list_domains`，另加 `/dual-mem domain new <name> <说明>`，两者共用同一段写设置代码。
- 写入冲突的优先级：自身域 > 共享域 > 全局；共享域只收无争议的领域知识。
- 容量按域独立计算：`domainCharLimit` 默认 12,000（原 `projectCharLimit` 改名），全局 8,000；不做跨域合计上限。
- 共享域的明细文件按 `notes/<项目键>/<slug>.md` 分目录，避免两个项目同名 slug 互相覆盖；全局库不提供 notes（沿用 v1）。
- 存量提升：提供一次性脚本，扫描各自身域条目、按域名关键词列出候选，默认只打印，`--write` 才搬，逐条由用户批准。

## 被否决的选项

- 保留「项目记忆」层，领域只作标签：用户明确否认这个概念，换皮不能解决「新项目从零开始」。
- 按文件特征自动匹配域：规则引擎与误判成本不成比例，用户选定显式声明。
- 域定义放项目设置：同一域名在不同仓库可能定义成不同含义。
- 平铺 `domains/<名字>/`、靠启动时检测同名冲突：手写 `projectKey: "foo"` 编码后仍是 `foo`，会与共享域 `foo` 争同一目录；两个子目录从结构上排除。
- 工具或命令删除域定义：库非空或仍被激活时删起来危险，留给人手改设置。
- 工具或命令写项目设置来激活域：项目设置是用户文件，未信任时也读不到，激活一个项目只做一次。
- 单工具 `dual_mem_domain` 加 `action` 枚举：违反 ADR-0012 的动词 + 对象命名。
- 人用录入命令：录入与「该不该记」是同一判断，多一个入口多一套校验与日志路径。
- 跨域合计注入上限：暂缓，激活域合计超过 30,000 字符且实际干扰对话再解锁。

## 后果

- 会话快照、注入段、工具契约与配置键都随 v3 升级；旧快照与旧 `changes.jsonl` 的 `scope: "project"` 按自身域解释。
- 本机 30 个既有项目库改名后内容原样；跨项目知识要等提升脚本迁进共享域才被新项目读到。
- issue #12 的正式分组设计仍未定：共享域与同一 `projectKey` 覆盖了多数场景，分组声明形式等真实需求再定。
- `skills/pi-dual-mem/SKILL.md`、`docs/tools-v1.md` 的同步归入「文档与技能」切片。
