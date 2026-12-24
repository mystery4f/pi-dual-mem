---
type: source
title: 这台 Windows 环境没有 aihead 命令
status: insight
category: gotcha
created: 2026-12-24
updated: 2026-12-24
slug: no-aihead-on-this-windows-host
---

# 这台 Windows 环境没有 aihead 命令

这台 Windows 机器的环境中没有 aihead 可执行程序：PATH 里找不到，`C:\Users\Administrator\.pi\agent\skills\aihead\` 下只有 `.magpie-library` 而没有 `SKILL.md`。按记忆规则「派 pi 工人优先 aihead」，派实现工人前先跑 `command -v aihead`；没有就退回内置 subagent（本机 hc/herdr-core 也存在，需要后台 pi 工人时可用 `hc run`）。本次会话没先查就直接派了 subagent，被用户指出，属于没执行记忆规则。

*Category: gotcha*

---
*Captured: 2026-12-24*

## Related

_Add links to related pages._
