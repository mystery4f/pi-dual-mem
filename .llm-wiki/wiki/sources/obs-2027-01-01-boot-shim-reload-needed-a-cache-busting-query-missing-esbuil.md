---
type: source
title: "Observation: Boot shim /reload needed a cache-busting query; missing esbuild needed npm install"
tags:
  - pi-dual-mem
  - boot.mjs
  - reload
  - esbuild
status: observation
created: 2027-01-01
updated: 2027-01-01
slug: obs-2027-01-01-boot-shim-reload-needed-a-cache-busting-query-missing-esbuil
relevance: medium
observed_at: 2027-01-01T06:42:14.902Z
source_context: pi-dual-mem boot.mjs reload fix
---

# 🔍 Observation: Boot shim /reload needed a cache-busting query; missing esbuild needed npm install

boot.mjs（ADR-0133）在 src 变更后重建 dist/pi-bundle.js，但 /reload 重新调用缓存的工厂函数时 import(pathToFileURL(bundle).href) 命中 Node ESM 的 URL 缓存，拿回旧模块；/reload 因此永远看不到新代码。已改为给导入 URL 追加 ?v=<bundle mtimeMs>（commit 547e4a1，ADR-0135 补充 ADR-0133）；重建后 URL 变化才会导入新模块。注意旧进程缓存的 boot.mjs 工厂函数本身不含 query，需重启 pi 进程一次；此后的 src 改动 /reload 即可生效。另：rebase 到远端带 boot shim 的 main 后本地 node_modules 缺 esbuild，启动报 Cannot find module 'esbuild'，npm install 即补上。

*Relevance: medium*
*Context: pi-dual-mem boot.mjs reload fix*
*Tags: pi-dual-mem boot.mjs reload esbuild*

---
*Observed: 2027-01-01T06:42:14.902Z*
