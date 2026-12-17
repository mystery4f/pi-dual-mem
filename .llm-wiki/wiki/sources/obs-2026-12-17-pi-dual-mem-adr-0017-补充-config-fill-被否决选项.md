---
type: source
title: "Observation: pi-dual-mem ADR-0017 补充 config fill 被否决选项"
tags:
  - pi-dual-mem
  - adr
  - config
  - config-fill
status: observation
created: 2026-12-17
updated: 2026-12-17
slug: obs-2026-12-17-pi-dual-mem-adr-0017-补充-config-fill-被否决选项
relevance: high
observed_at: 2026-12-17T14:25:10.297Z
source_context: pi-dual-mem config fill follow-up and ADR maintenance
---

# ⭐ Observation: pi-dual-mem ADR-0017 补充 config fill 被否决选项

本轮完成 `/dual-mem config fill`（提交 e179fd5：补全用户配置文件 pi-dual-mem.json 的缺失默认键，保留已有值/未知键/自定义 $schema，写前备份 .bak，损坏 JSON 拒绝写入，并加 schema 与解析键一致性测试）后，用户问这种情况是否要新开 ADR。结论：不新开，属于 ADR-0017（插件自己管 pi-dual-mem.json）的延伸；已在 docs/adr/0017-plugin-own-config-file.md 的「被否决的选项」补充两条（提交 8c935b5）：不单开 /dual-mem init（场景是给已有用户配置补全可发现项，不是初始化项目）；不在启动时自动写用户配置或项目配置（缺省值解析时已生效，项目配置只允许 domains 与 writePolicy）。`npm run verify` 退出 0（57 个测试文件，438 通过、1 跳过），已推送 origin/main。

*Relevance: high*
*Context: pi-dual-mem config fill follow-up and ADR maintenance*
*Tags: pi-dual-mem adr config config-fill*

---
*Observed: 2026-12-17T14:25:10.297Z*
