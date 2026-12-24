---
type: source
title: "Observation: pending 面板改为居中浮层并按字段分色"
tags:
  - pi-dual-mem
  - pending-panel
  - overlay
  - tui
  - theme
status: observation
created: 2026-12-24
updated: 2026-12-24
slug: obs-2026-12-24-pending-面板改为居中浮层并按字段分色
relevance: medium
observed_at: 2026-12-24T12:06:10.388Z
source_context: 重做 pi-dual-mem 的 pending 面板：颜色分层、列对齐、改为居中浮层
---

# 🔍 Observation: pending 面板改为居中浮层并按字段分色

pi-dual-mem pending 面板重做（ADR-0076，提交 06c52ac）：三个字段分三种主题 token——scope 徽章 syntaxVariable 青、upsert syntaxString 黄加粗、delete error 红加粗、category muted；scope 徽章固定在第 6 列，和第一行状态徽章对齐；列宽用未过滤的全量列表算，输入过滤词时列不跳。面板改为中心 overlay（ctx.ui.custom 传 { overlay: true, overlayOptions: { width: "92%", minWidth: 60, maxHeight: "85%", anchor: "center" } }），不再替换编辑器。提示行拆成「当前项」和「已标记批量」两组。踩坑：1. pi 的 overlay 每行包一层 OSC 8 空超链接（\x1b]8;;\x07），手工渲染预览要剥掉；2. biome 对正则里的 \u001b 报 noControlCharactersInRegex，改用 toContain 加模板字符串；3. 这台机器上 pi-tui 对 ANSI 色码发 38;2;RGB 真彩色，预览脚本要支持。

*Relevance: medium*
*Context: 重做 pi-dual-mem 的 pending 面板：颜色分层、列对齐、改为居中浮层*
*Tags: pi-dual-mem pending-panel overlay tui theme*

---
*Observed: 2026-12-24T12:06:10.388Z*
