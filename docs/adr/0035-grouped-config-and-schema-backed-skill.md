# ADR-0035 — 配置按组收拢，技能只引用 schema

## 背景

ADR-0034 把 `capture` 收成对象后，用户配置里仍有若干散落在一层的键：四个字符上限、项目键与别名、域定义/识别器/默认与激活列表。用户要求把这些同类项继续按组收拢，并明确指出 `skills/pi-dual-mem/SKILL.md` 不应再复制一份配置表，而是直接指向随包 schema。

## 决定

用户级 `<agentDir>/pi-dual-mem.json` 只保留这些顶层键：`$schema`、`dataDir`、`writePolicy`，以及分组对象：

```json
{
  "limits": { "index": 12000, "injection": 30000, "entryBody": 4000, "description": 200 },
  "project": { "key": "manual-key", "aliases": { "derived/key": "manual-key" } },
  "domains": {
    "definitions": { "<name>": "<one-line description>" },
    "detectors": { "<name>": { "description": "...", "os": ["linux"], "hostname": ["host"] } },
    "defaults": [],
    "active": []
  },
  "curate": { "heuristics": true, "maxPending": 5 },
  "capture": { "assistant": false, "thinking": false, "window": 120, "toolCalls": { "enabled": false, "paths": false, "failures": false } },
  "dream": { "model": null, "nightly": { "enabled": false, "at": "03:00" }, "sessionEnd": { "enabled": false }, "durable": { "enabled": true }, "candidateSummaryWindow": 120 },
  "semantic": { "provider": null }
}
```

- 四个上限字段从顶层 `*CharLimit` 移入 `limits`（`index`、`injection`、`entryBody`、`description`），默认值与行为不变。
- `projectKey`/`projectAliases` 移入 `project.key`/`project.aliases`；`domainDefinitions`、`domainDetectors`、`defaultDomains` 与旧的 `domains` 数组移入 `domains.definitions`、`domains.detectors`、`domains.defaults`、`domains.active`。
- 严格嵌套，不保留旧扁平别名；非法值警告使用新的嵌套键路径，并回退默认值。
- 项目配置 `<project>/.pi/pi-dual-mem.json` 仍只接受顶层 `domains` 与 `writePolicy`；`domains` 中只能设置 `active`，其他子键警告并忽略。项目 `domains.active` 整份替换用户级 `domains.defaults`，同时保留用户级 `definitions`/`detectors`。
- `src/config-writer.ts` 的 `addDomainDefinition()` 写入 `domains.definitions` 并保留 `domains` 的其他子键；`fillConfigDefaults()` 递归补齐组内默认字段。
- `pi-dual-mem.schema.json` 同步为分组结构，仍是配置键、默认值和说明的唯一副本；`skills/pi-dual-mem/SKILL.md` 删除设置表，只说明配置文件位置、项目级限制和 schema 指针。
- 本机用户配置在实现后用备份文件改写迁移，保留原有显式值（包括 45000 注入上限、域定义与识别器、dream/capture/curate/semantic 设置）。

## 后果

- 顶层配置数量下降为少量分组；同一类设置放在一起，未来新增字段有明确归属。
- 旧配置不会被静默兼容，升级后需要用新键或 `/dual-mem config fill` + 手工迁移；项目级旧的 `domains: [...]` 数组会收到警告并失效。
- 配置说明不再散落在技能文档里，schema 更新即生效，避免技能表与解析器漂移。

## 验收链接

- 解析/默认/schema/fill/添加域定义测试：`test/unit/config.test.ts`、`test/unit/config-schema.test.ts`、`test/unit/config-fill.test.ts`、`test/unit/domain-tool.test.ts`、`test/unit/domain-detectors.test.ts`。
- 集成测试：`test/integration/command.test.ts`、`test/integration/curate.test.ts`、`test/integration/curation-replay.test.ts`、`test/integration/injection.test.ts`、`test/integration/session-domains.test.ts`、`test/integration/skill.test.ts`、`test/integration/usage.test.ts`。
- 文档：`docs/persistence-architecture.md`、`docs/persistence-architecture.zh-CN.md`、`GLOSSARY.md`、两份技能文档。
