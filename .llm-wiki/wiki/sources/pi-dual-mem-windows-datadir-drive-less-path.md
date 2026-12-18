---
type: source
title: pi-dual-mem Windows dataDir 无盘符路径落盘坑
status: insight
category: bugfix
created: 2026-12-18
updated: 2026-12-18
slug: pi-dual-mem-windows-datadir-drive-less-path
---

# pi-dual-mem Windows dataDir 无盘符路径落盘坑

pi-dual-mem 的 `src/config.ts` 对 `dataDir` 用 `resolve(expandHome(value.trim()))` 展开 `~`。在 Windows 上，不带盘符的 POSIX 路径会挂到当前进程所在盘：同为 `~/.pi/agent/dual-mem`，在 C: 会话解析成 `C:\Users\Administrator\.pi\agent\dual-mem`，在 D: 会话解析成 `D:\home\shui4\.pi\agent\dual-mem`，导致记忆被写进两个目录。

2026-12-18 的修复：默认用户配置改为写出可移植的 `~/` 形式（`displayMemoryPath()`），`defaultUserConfig` / `config fill` 均支持 `home` 参数并有 POSIX/Windows 测试；随后把手写配置 `dataDir` 改为 `~/.pi/agent/dual-mem`，并把错放的 `C:\home\shui4\...` 与 `D:\home\shui4\...` 两个 store 合并回真实目录（commit `63ee5bd`，issue #45 已关闭）。验证基线：`npm test` 中全部单元/集成测试通过，只有已知 Windows dream durable 测试例外。

教训：跨平台配置写 `~/` 而不是解析后的绝对路径；Windows 上看到 `/home/...` 这种无盘符路径要确认它落在哪个盘。

*Category: bugfix*

---
*Captured: 2026-12-18*

## Related

_Add links to related pages._
