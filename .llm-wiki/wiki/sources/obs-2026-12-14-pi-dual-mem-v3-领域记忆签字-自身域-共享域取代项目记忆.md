---
type: source
title: "Observation: pi-dual-mem v3 领域记忆签字：自身域+共享域取代项目记忆"
tags:
  - pi-dual-mem
  - domain-memory
  - adr
  - glossary
  - design
status: observation
created: 2026-12-14
updated: 2026-12-14
slug: obs-2026-12-14-pi-dual-mem-v3-领域记忆签字-自身域-共享域取代项目记忆
relevance: high
observed_at: 2026-12-14T03:40:57.550Z
source_context: pi-dual-mem 设计 v3 领域记忆，grill-with-docs 盘问与定稿
---

# ⭐ Observation: pi-dual-mem v3 领域记忆签字：自身域+共享域取代项目记忆

2026-12-14 用户以「领域记忆」概念推翻「项目记忆」：新建 pi 插件项目不该从零开始，pi 插件知识也不该进全局库。经 grill-with-docs 四轮盘问后签字，commit 0255356，设计 ADR-0015（docs/adr/0015-domain-memory-replaces-project-memory.md），范围 docs/scope-v3.md。核心决定：三库 global/自身域/共享域；存储 domains/<编码后项目键> 与 domains/<域名>，旧 projects/ 首次打开改名；域定义用户级 pi-dual-mem.domainDefinitions（说明必填、≤200 字符），激活项目 pi-dual-mem.domains，缺键回退用户级 pi-dual-mem.defaultDomains（项目列表整份替换默认）；注入段 dual-mem-global / dual-mem-domains / dual-mem-guidance，开头 Active domains 索引，空域只进索引；快照 {global, domains}；工具 scope global|domain + 可选 domain（省略或 self = 自身域），新增 dual_mem_create_domain、dual_mem_list_domains 与 /dual-mem domain new（共用写设置代码，留 .bak）；不做删除域、不做激活命令、不做人用录入命令；冲突优先级自身域>共享域>全局；容量每域独立 domainCharLimit 12000；共享域 notes 按 notes/<项目键>/<slug>.md 防撞名；存量提升用一次性脚本列候选、逐条批准。坑：全局 git config 是公司身份，本仓库需 repo-local 设 mystery4f，否则首次提交带错作者。

*Relevance: high*
*Context: pi-dual-mem 设计 v3 领域记忆，grill-with-docs 盘问与定稿*
*Tags: pi-dual-mem domain-memory adr glossary design*

---
*Observed: 2026-12-14T03:40:57.550Z*
