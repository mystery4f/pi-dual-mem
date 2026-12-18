---
type: source
title: "Observation: pi-dual-mem 默认启用 pi-durable 做梦运行时"
tags:
  - pi-dual-mem
  - pi-durable
  - dream
  - config
status: observation
created: 2026-12-18
updated: 2026-12-18
slug: obs-2026-12-18-pi-dual-mem-默认启用-pi-durable-做梦运行时
relevance: high
observed_at: 2026-12-18T15:45:34.417Z
source_context: pi-dual-mem default pi-durable dream runtime
---

# ⭐ Observation: pi-dual-mem 默认启用 pi-durable 做梦运行时

pi-dual-mem：按用户 2026-12-18 要求，将 pi-durable 做梦运行时改为默认开启。`resolveDreamDurable` 缺省返回 `{enabled:true}`、`enabled` 缺省 true、`defaultUserConfig` 为 true、schema default 改为 true；`dream.model` 缺失时默认静默关闭，显式配置 dream.durable 才警告。`@earendil-works/pi-durable@1.10.0` 从 devDependencies 移到 dependencies，仍惰性加载并在缺失/初始化失败时回退 LocalDreamExecutor 并警告。测试在本地 provider 场景显式关闭 durable，默认 durable 集成测试走真实包+fake registry。验证 `npm run verify` 510 passed/1 skipped，skill-check 6 OK；提交 2b37bf5 已推送 origin/main。

*Relevance: high*
*Context: pi-dual-mem default pi-durable dream runtime*
*Tags: pi-dual-mem pi-durable dream config*

---
*Observed: 2026-12-18T15:45:34.417Z*
