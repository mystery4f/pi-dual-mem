---
type: source
title: 提示词注入类改动只认线路证据
status: insight
created: 2026-12-13
updated: 2026-12-13
slug: prompt-injection-verify-on-the-wire
---

# 提示词注入类改动只认线路证据

**结论**：pi 扩展往系统提示词里写文字，有三种「写了但模型没看到」，各自要用不同的证据才能发现。单元测试跑在假 pi 上，三种全看不见。

**三种失败**

- 加载即失败：factory 阶段调了动作方法（如 `pi.getSettings()`）。真实加载器在 factory 阶段给的是会抛错的占位函数，整个扩展被丢弃，测试却是绿的。
- 被冻结：package 顺序靠前的扩展在 `before_agent_start` 返回 `{ systemPrompt }`，本轮提示词被钉死，之后只写 `sections` 的扩展全部不生效。新会话同样如此。本机至少 12 个扩展会冻结。
- 守卫误判：用裸标签判断「我的段在不在」，别人的正文里提到这个标签就让守卫恒真。

**验证口径**

- 用 pi 真实加载器加载一次，看有没有 `Failed to load extension`。
- 用真实会话加本地桩模型抓请求，数系统消息里的顶层标签；不调真模型，不花钱。
- 会话记录里有这一段不算证据：冻结文本不记进会话记录， transcript 里看到的段可能是处理函数当时的状态。

**工具**：pi-dual-mem 仓库 `scripts/probe-load.mjs`、`scripts/probe-wire.mjs`、`scripts/scan-system.mjs`（提交 `2a10b93`），`npm run probe:load` / `probe:wire` / `probe:scan`。

相关：[[syntheses/pi-冻结提示词总图谁冻结谁丢段怎么修怎么测]]、[[sources/obs-2026-12-13-pi-dual-mem-规则被冻结提示词丢掉-根因是-pi-skill-gate-和-persona]]、[[sources/obs-2026-12-12-pi-dual-mem-规则未注入根因-factory-阶段调-getsettings-导致扩展加载失败]]



---
*Captured: 2026-12-13*

## Related

_Add links to related pages._
