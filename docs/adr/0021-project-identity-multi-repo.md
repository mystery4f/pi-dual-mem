# ADR-0021 — 多 remote 克隆与多仓库项目的项目身份

## 背景

- ADR-0005 的项目键由 git remote 推导；v3 起自身域存到 `domains/self/<编码后的项目键>/entries/`（ADR-0015）。
- 同一仓库的克隆常同时有 `origin`、`fork`、`upstream` 等 remote。旧规则按 remote 名字排序取第一个可用 URL，`fork` 排序在 `origin` 前时会把分叉仓库的键当成项目键，与只有 `origin` 的克隆落到不同自身域。
- issue #12 的修复分支 `fix/issue-12-origin-project-key` 已实现：`origin` 有可用 URL 时优先取 `origin`，否则按 remote 名字排序取第一个可用 URL，无可用 remote 时取 `local/<绝对路径>`。该分支尚未合并，主分支仍是旧排序规则。
- 多仓库共享记忆在 v3 由共享域与手写 `projectKey` 覆盖（ADR-0015、`docs/scope-v3.md`），但「显式把多个仓库的自身域并成一个库」的机制没有成文。自动收集按项目归属候选之前（issue #8 / #26），项目身份必须先定下来。

## 决定

### remote 映射

- 推导项目键采用 #12 的规则：remote `origin` 有可用 URL（非本地路径、非 `file://`）时取归一化后的 `origin`；否则按 remote 名字排序取第一个可用 URL；没有可用 remote 时取 `local/<绝对路径>`。归一化仍为 `host[:port]/path`，去掉凭据与末尾 `.git`（ADR-0005）。
- remote 名与自身域目录的对应：

| remote | 什么时候决定项目键 | 说明 |
|---|---|---|
| `origin` | 有可用 URL 时永远优先 | 克隆的主身份；`origin` 加 `fork` / `upstream` 的克隆与只有 `origin` 的克隆得到同一个键 |
| `upstream` | 只在 `origin` 缺失或不可用时参与按名字排序的回退 | 不自动压过 `origin`；`origin` 指向个人 fork、`upstream` 指向共享上游时，用 `projectAliases` 把 fork 键映射到 upstream 键（或把 `origin` 指向 upstream） |
| `fork` | 只在回退中按名字排序，不压过可用的 `origin` | 其他任意 remote 名（`github`、`gitlab` 等）同此规则，不做特殊识别 |
| 本地路径 / `file://` | 跳过，不参与推导 | 没有任何可用 remote 时回退 `local/<绝对路径>` |

- 解析链保持现状：用户级 `projectKey` 优先于 `projectAliases`，别名只跳一次、不链式，之后统一编码成单级目录名。
- `projectKey` 与 `projectAliases` 只在用户级 `<agentDir>/pi-dual-mem.json` 生效；项目 `.pi/pi-dual-mem.json` 只允许 `domains` 与 `writePolicy`，写别名会被忽略并警告（ADR-0017）。

### 多仓库的显式分组

- 不新增「项目分组」配置键或概念。多仓库共享记忆走两条现有路径：
  - 跨仓库通用知识：项目在 `.pi/pi-dual-mem.json` 里激活同一共享域，所有仓库读同一份 `domains/shared/<域名>/entries/`。
  - 需要单一自身库的多仓库项目：在用户级配置用 `projectAliases` 把每个仓库的推导键映射到同一个目标键，例如 `{"github.com/acme/api": "github.com/acme/platform", "github.com/acme/web": "github.com/acme/platform"}`；两个仓库都落进 `domains/self/github.com__acme__platform/entries/`。目标键可用组标签（如 `acme-platform`），编码后作为目录名。
- 别名是每台机器的用户配置，不提交进仓库。`projectKey` 是单值全局覆盖，会让该用户所有项目共用一个自身域，不作为分组机制。
- 跨仓库知识仍优先放共享域；自身域合并只用于确实需要单一自身库的多仓库项目。

### 迁移

- 旧规则下由 `fork` 排在 `origin` 前生成的旧自身域目录（例：`domains/self/github.com__mystery4f__FlClash/`），切换到 #12 规则后有两种迁移方式：
  - 改名：把目录改成新推导键的编码名（如 `domains/self/github.com__concord-net__FlClash/`），备份目录 `<dataDir>-bak/domains/self/...` 若存在一并改。
  - 别名桥接：用户级配置写 `projectAliases: { "github.com/concord-net/FlClash": "github.com/mystery4f/FlClash" }`。解析顺序是推导键、别名目标键、编码、目录，新推导键命中旧目录；之后可改名并删别名。旧 `projects/<旧编码键>/MEMORY.md` 同样被桥接，因为别名在旧布局迁移前应用，首次解析会把旧目录改名并机械转换成条目文件。
- 多仓库合并：别名只改解析目标，不搬文件。先把各源仓库 `domains/self/<源编码键>/entries/` 的条目文件手工移到目标目录，同名或 slug 冲突人工处理（不自动合并，ADR-0007 / ADR-0015），再配置别名；迁移前保留副本。
- 回退：删除别名或把目录改回旧编码键即可恢复原样。

### 测试

- `test/unit/project-key.test.ts`（#12 分支）：`origin` + `fork` 取 `origin`；无 `origin` 的 `upstream` + `fork` 按名字排序取 `fork`。
- `test/integration/project-isolation.test.ts`：只有 `origin` 的克隆与同时有 `origin` + `fork` 的克隆解析到同一项目键与同一自身域目录；`origin` 为 fork、`upstream` 为上游的克隆配置 `projectAliases` 后与上游克隆共用一个自身域；别名桥接旧目录（含旧 `projects/` 布局）后读到原条目；两个 remote 键经别名映射到同一目标键后读写同一自身域。
- `test/unit/config.test.ts`：项目配置中的 `projectAliases` / `projectKey` 被忽略并警告。

## 被否决的选项

- **让 `upstream` 自动优先于 `origin`**：更像 git 惯例，但与 #12 已实现的「`origin` 有可用 URL 时优先」规则冲突；`origin` 是多数克隆唯一明确的远端，分叉克隆加一条别名即可，规则保持简单可预测。
- **按 URL 关系自动识别 fork 与 upstream**：需要网络或猜 owner/path 对应关系，离线不可靠，还会把同名不同组织的仓库串在一起。
- **新增 `projectGroups` 或分组配置文件**：`projectAliases` 与共享域已覆盖两种需求，v3 已定不再单独设计分组声明（`docs/scope-v3.md`）。
- **自动合并多个仓库的自身域目录**：条目同名与 slug 冲突无法无提示解决，违反 ADR-0007 不自动合并与摘要；迁移由人手工搬文件。
- **把 `projectAliases` 放进项目 `.pi/pi-dual-mem.json`**：项目文件随仓库分发，未信任的 checkout 可能重定向自身域；ADR-0017 只允许项目设置 `domains` 与 `writePolicy`。

## 后果

- 多 remote 克隆中由 `origin` 决定身份；分叉克隆要与上游共享自身域，需配置一次 `projectAliases` 或改 `origin`。
- 旧键目录不自动改名，按迁移一节改名或用别名桥接。
- 多仓库项目继续优先用共享域；需要单一自身库时用别名合并并手工搬条目。
- issue #12 的 origin 优先改动先合并，本 ADR 的实现票补齐集成测试与文档同步，保持 #12 关联直到关闭。
- 不新增配置键、工具或数据格式；`projectAliases` 只跳一次的语义不变。
