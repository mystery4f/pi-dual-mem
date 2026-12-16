# 计划：多 remote 克隆与多仓库项目的项目身份

状态：2026-12-16 设计定稿（issue #26，决定见 ADR-0021）。本文件取代码 2026-12-14 的旧结论中「不再等分组设计、多 remote 维持按名字排序」的部分；领域记忆仍按 `docs/scope-v3.md` 与 ADR-0015 执行，共享域仍是跨仓库知识的一等机制。

关联 issue #12：`origin` 优先的 remote 选择已有分支 `fix/issue-12-origin-project-key` 实现（提交 `04a7dae`，`origin` 有可用 URL 时取 `origin`，否则按名字排序取第一个可用 URL；默认分支尚未合并）。本设计以该规则为基础，不推翻它；#12 保持关联直到合并并关闭。

## 决定摘要（详见 ADR-0021）

### remote 映射

| remote | 何时决定项目键 | 落到哪个自身域 |
|---|---|---|
| `origin` | 有可用 URL（非本地路径、非 `file://`）时永远优先 | `domains/self/<encode(归一化 origin URL)>/entries/` |
| `upstream` | 仅当 `origin` 缺失或不可用时，参与按 remote 名字排序的回退 | 回退选中才生成键；否则不特殊处理 |
| `fork` | 不压过可用的 `origin`；只在回退里按名字排序 | 同上；其他任意 remote 名同理 |
| 本地路径 / `file://` | 被跳过，不参与推导 | 没有任何可用 remote 时回退 `local/<绝对路径>` |

- 归一化仍为 `host[:port]/path`，去掉凭据与末尾 `.git`，与 ADR-0005 一致。
- 解析链不变：用户级 `projectKey` 优先于 `projectAliases`；别名只跳一次，不链式；目标键同样编码成单级目录名。
- `projectKey` 与 `projectAliases` 只读用户级 `<agentDir>/pi-dual-mem.json`；项目 `.pi/pi-dual-mem.json` 只接受 `domains` 与 `writePolicy`，写别名会被忽略并警告（`PROJECT_CONFIG_KEYS`）。

### 显式别名与多仓库分组

- 不新增分组配置键或分组概念。多仓库共享记忆走两条现有路径：
  - 跨仓库的通用知识：激活同一共享域，项目 `.pi/pi-dual-mem.json` 的 `domains` 声明，内容在 `domains/shared/<域名>/entries/`。
  - 确实需要单一自身库的多仓库项目：用户级 `projectAliases` 把每个仓库的推导键映射到同一个目标键，例如把 `github.com/acme/api` 与 `github.com/acme/web` 都映射到 `github.com/acme/platform`，两个仓库都读写 `domains/self/github.com__acme__platform/entries/`。目标键也可以是组标签（如 `acme-platform`），编码后作为目录名。
- 别名是每台机器的用户配置，不提交进仓库。`projectKey` 是单值全局覆盖，会让该用户所有项目共用一个自身域，不用于分组。

## 迁移

### 旧自身域目录（#12 规则切换）

- 旧规则可能把 `fork` 键写进目录，例如 `domains/self/github.com__mystery4f__FlClash/`；新规则推导出 `github.com/concord-net/FlClash`。
- 直接改名：把 `domains/self/github.com__mystery4f__FlClash/` 改名为 `domains/self/github.com__concord-net__FlClash/`；备份目录 `<dataDir>-bak/domains/self/...` 若存在一并改名。
- 别名桥接（不改目录）：在用户级 `pi-dual-mem.json` 写
  `projectAliases: { "github.com/concord-net/FlClash": "github.com/mystery4f/FlClash" }`。
  解析顺序是「推导键 → 别名目标键 → 编码 → 目录」，因此新推导键会命中旧目录；之后可改名并删掉别名恢复干净状态。
- 旧 `projects/<旧编码键>/MEMORY.md` 同样被桥接：别名在旧布局迁移前应用，`DomainLayout` 会按别名目标键找到 `projects/<旧编码键>/`，首次解析时改名并机械转换条目文件。
- 回退：删除别名或把目录改回旧编码键。

### 多仓库合并

- 别名只改解析目标，不搬已有文件。合并多个仓库的自身库时：
  - 先把各源仓库 `domains/self/<源编码键>/entries/` 的条目文件手工移到目标 `domains/self/<目标编码键>/entries/`，同名或 slug 冲突人工处理，不自动合并（ADR-0007 / ADR-0015）。
  - 再在用户级配置写 `projectAliases` 把各源键映射到目标键。
  - 迁移前保留目录副本；迁移后可删除旧的源目录。

## 测试（实现票验收）

- `test/unit/project-key.test.ts`（#12 分支已有）：`origin` + `fork` 取 `origin`；无 `origin` 的 `upstream` + `fork` 按名字排序取 `fork`。
- `test/integration/project-isolation.test.ts` 新增：克隆 A 只有 `origin=<upstream>`，克隆 B 同时有 `origin=<upstream>` 与 `fork=<personal fork>`；两克隆得到同一项目键、同一自身域目录，B 写入的条目 A 读到。
- `test/integration/project-isolation.test.ts` 新增：克隆 C `origin=<personal fork>` + `upstream=<upstream>` 默认取 fork 键；配置 `projectAliases` 把 fork 键映射到 upstream 键后与克隆 A 共用一个自身域。
- `test/integration/project-isolation.test.ts` 新增：预先放置 `domains/self/<旧编码键>/entries/` 或旧 `projects/<旧编码键>/MEMORY.md`，别名 `{新键: 旧键}` 下解析落旧目录并完成旧布局转换；改名后去掉别名仍读同一内容。
- `test/integration/project-isolation.test.ts` 新增：两个不同 remote 键经 `projectAliases` 映射到同一目标键后读写同一 `domains/self/<目标编码键>/entries/`。
- `test/unit/config.test.ts` 确认项目配置里的 `projectAliases` / `projectKey` 被忽略并给出警告。

## 实现票拆分

- **T1 — 合并 issue #12 origin 优先**：合并分支 `fix/issue-12-origin-project-key` 到默认分支，核对 `test/unit/project-key.test.ts` 的 origin+origin/fork 与回退用例、`npm run verify` 全绿；合并后关闭 #12。改动文件：`src/project-key.ts`、`test/unit/project-key.test.ts`、`docs/adr/0005-project-key.md`、`GLOSSARY.md`、`docs/scope-v1.md`、`skills/pi-dual-mem/SKILL.md`（均已在 #12 分支）。
- **T2 — 身份集成测试**：扩展 `test/integration/project-isolation.test.ts` 与 `test/unit/domain-store.test.ts`，覆盖上面的克隆 A/B/C、别名桥接旧目录、多仓库别名分组用例；不改生产代码（现有解析器已支持别名），若测试暴露缺口另开修复票。依赖 T1 的 remote 选择规则。
- **T3 — 迁移与技能文档同步**：在 `skills/pi-dual-mem/SKILL.md` 补 remote 映射表、多仓库别名示例与旧目录迁移步骤；确认 `docs/plan-multi-repo-projects.md` 与 ADR-0021 引用一致；与 #12 分支对 GLOSSARY / SKILL 的改动合并时避免冲突。依赖 T1、T2。

## 不做

- 不自动把 `upstream` 排在 `origin` 之前（与 #12 的 origin 优先规则冲突，见 ADR-0021 被否决项）。
- 不按 URL 猜 fork/upstream 关系，不新增 `projectGroups` 键，不自动合并不同目录的条目文件。
- 不改条目格式、存储布局或现有别名「只跳一次」的语义。
