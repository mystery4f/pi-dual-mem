---
type: source
title: "Observation: 多仓库同项目的计划已落 docs/plan-multi-repo-projects.md"
tags:
  - pi-dual-mem
  - plan
  - project-group
  - issue-12
  - docs
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-多仓库同项目的计划已落-docs-plan-multi-repo-projects-md
relevance: medium
observed_at: 2026-12-13T15:38:11.658Z
source_context: pi-dual-mem：记录多仓库同项目分组的计划
---

# 🔍 Observation: 多仓库同项目的计划已落 docs/plan-multi-repo-projects.md

用户 2026-12-13 说「记录我这次的计划，这个多个工程同个项目」。已落 `docs/plan-multi-repo-projects.md`（提交 e102c10）：缘起（用户要支持多仓库同属一个项目，共享项目记忆；因此 #12 origin 优先撤回）、为什么挡住 #12（项目键现在假设一个仓库=一个项目）、撤回后现状（按 remote 名排序；gh 克隆的 fork 里 fork 排在 origin 前；手写 projectKey 是唯一能把两个仓库指到同一库的手段）、五个未决问题（分组怎么声明、组键与项目键关系、旧分库迁移、与 projectAliases 关系、验收线）、建议顺序（先写 ADR）。三处同步：docs/scope-v1.md 暂缓表加「多个仓库共享同一个项目库（项目分组）」行、GLOSSARY 加「项目分组（project group）」词条、chain-state Backlog 指向计划文件；issue #12 留英文评论指向计划。npm run verify exit 0、106 用例。教训：写计划文档同样要按三处同步的仓库约定补齐外围文件，否则后续会话会当成矛盾。

*Relevance: medium*
*Context: pi-dual-mem：记录多仓库同项目分组的计划*
*Tags: pi-dual-mem plan project-group issue-12 docs*

---
*Observed: 2026-12-13T15:38:11.658Z*
