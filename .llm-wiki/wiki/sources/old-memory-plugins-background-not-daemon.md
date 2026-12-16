---
type: source
title: Old memory plugins background tasks are in-process, not daemons
status: insight
category: architecture
created: 2026-12-16
updated: 2026-12-16
slug: old-memory-plugins-background-not-daemon
---

# Old memory plugins background tasks are in-process, not daemons

两个旧记忆插件都没有真正的操作系统守护进程，也没有 spawn/child_process；后台整理都挂在活跃 Pi 宿主进程内，宿主关闭就停。

- `@amaster.ai/pi-memory`：`session_start` 初始化后 fire-and-forget `void runDream`（`~/.pi/agent/npm/node_modules/@amaster.ai/pi-memory/dist/extension.js:125`），先取 `proper-lockfile`（`dist/dream.js:32`），默认门槛 24 小时 / 5 轮（`dist/dream.js:10-12,43-48`），读最多 32 个会话文件（`dist/dream.js:106-108`），在进程内用 `new Agent`（`dist/consolidation.js:86`）。`session_shutdown` abort 并关 runner（`dist/extension.js:181-183`）。`turn_end` 的自动提取同理由 `createExtractionRunner` 在进程内 `new Agent`（`dist/extension.js:116,148`; `dist/background-extraction.js:21,33,97,147`），间隔默认 5 轮，需配置 `extractionModel`（`dist/extension.js:53,115`）。配置在 `settings.json` 的 `pi-memory` 键（`dist/extension.js:10`）。
- `@yandy0725/pi-memory`：`session_start` nudge 经确认后跑 dream（`~/.pi/agent/npm/node_modules/@yandy0725/pi-memory/index.ts:724,790-820`），`/dream`、`/deep-dream` 手动（`:1388,:1436`），`agent_end` 自动提取（`:1061-1082`）。所谓 headless 是在进程内 `createAgentSession`（`src/agent-runner.ts:69,116`），resource loader 关闭 extensions/skills/context（`:103-107`），默认内存 SessionManager（`:114`），结束 dispose（`:186`）。没有独立 daemon 或定时调度。

相关：[[sources/pi-better-helper-process-pattern]]、[[sources/pi-dual-mem-model-collector-config-and-process]]

*Category: architecture*

---
*Captured: 2026-12-16*

## Related

_Add links to related pages._
