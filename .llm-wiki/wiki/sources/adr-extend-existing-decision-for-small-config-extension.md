---
type: source
title: 小延伸只补原 ADR，不单开 ADR
status: insight
category: architecture
created: 2026-12-17
updated: 2026-12-17
slug: adr-extend-existing-decision-for-small-config-extension
---

# 小延伸只补原 ADR，不单开 ADR

当新功能只是现有架构决定的延伸时，不新开 ADR，而是更新原 ADR 的「决定」「后果」和「被否决的选项」。例如 pi-dual-mem 的 `/dual-mem config fill` 只是 ADR-0017（插件自己管 `pi-dual-mem.json`）的落实：在 `docs/adr/0017-plugin-own-config-file.md` 补决定句、后果句，并补两条被否决选项（不叫 `/dual-mem init`；不在启动时自动写用户或项目配置）。只有当改动推翻长期接口、跨子系统，或以后很可能被重新讨论时才值得单独新开 ADR。相关提交：e179fd5、8c935b5。

*Category: architecture*

---
*Captured: 2026-12-17*

## Related

_Add links to related pages._
