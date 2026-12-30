---
type: source
title: "Observation: subagent machine local 被拒的根因是 defaultExtensions 注入，不是 worker frontmatter"
tags:
  - pi-subagents
  - machine-local
  - defaultExtensions
  - herdr-placed-run
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-subagent-machine-local-被拒的根因是-defaultextensions-注入-不是-worker
relevance: high
observed_at: 2026-12-30T12:53:13.662Z
---

# ⭐ Observation: subagent machine local 被拒的根因是 defaultExtensions 注入，不是 worker frontmatter

pi-subagents placed child ("machine": "local") 拒绝条件（src/runs/shared/herdr-placed-run.ts:56）：launch.extensionPaths.length || requiredExtensions?.length，报错 "Pane-native remote Pi cannot transfer local extension paths"。extensionPaths 来自 agent frontmatter 的 extensions: 和 settings 的 subagents.defaultExtensions（src/agents/agents.ts:1573-1577 对没写 extensions: 行的 agent 都注入 defaultExtensions, extensionsFromDefault:true）。本机 ~/.pi/agent/settings.json subagents.defaultExtensions 有 14 个包，所以 worker.md（没有 extensions: 行）被拒；delegate.md 写了空的 `extensions:` 行（frontmatter 显式空列表，跳过默认注入）就能放置。已修正 ~/.pi/agent/context/always/engineering.md 的 Subagents 那条规则。

*Relevance: high*
*Tags: pi-subagents machine-local defaultExtensions herdr-placed-run*

---
*Observed: 2026-12-30T12:53:13.662Z*
