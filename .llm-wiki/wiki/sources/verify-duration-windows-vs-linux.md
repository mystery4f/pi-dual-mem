---
type: source
title: verify 耗时随平台差一个数量级：Linux 5s，Windows 最高 180s
status: insight
category: devops
created: 2026-12-31
updated: 2026-12-31
slug: verify-duration-windows-vs-linux
---

# verify 耗时随平台差一个数量级：Linux 5s，Windows 最高 180s

- pi-dual-mem 的 `npm run verify` 耗时随平台差一个数量级：Linux 约 5 秒，这台 Windows 机器实测 78–90 秒、最高 180 秒。
- `.githooks/pre-commit` 对暂存树跑全套 `verify`，所以 Windows 上 `git commit` 的 bash 调用要给 `timeout: 300` 以上；默认 60 秒必被杀（`Command timed out after 60 seconds`）。
- 别把钩子注释里的「about five seconds」当成谎话——那是 Linux 的数字；要改的是跨平台写法：写明平台差异，而不是改掉 5 秒这个值。
- 相关：[[sources/pi-dual-mem-pre-commit-hook-runs-verify]]（已同步更正时间与超时值）。

*Category: devops*

---
*Captured: 2026-12-31*

## Related

_Add links to related pages._
