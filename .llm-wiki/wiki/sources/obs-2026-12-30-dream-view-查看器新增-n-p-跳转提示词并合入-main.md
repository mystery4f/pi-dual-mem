---
type: source
title: "Observation: dream-view 查看器新增 n/p 跳转提示词并合入 main"
tags:
  - dream-view
  - ui
  - keybinding
  - dual-mem
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-dream-view-查看器新增-n-p-跳转提示词并合入-main
relevance: medium
observed_at: 2026-12-30T15:29:29.635Z
source_context: Adding prompt jump keys to the dual-mem dream-view viewer
---

# 🔍 Observation: dream-view 查看器新增 n/p 跳转提示词并合入 main

Dream-view transcript viewer now binds n (jumpToNextPrompt) and p (jumpToPreviousPrompt) in detail mode: scans units for kind "user" strictly after/before cursorUnit, no wrap, returns false with cursor unchanged at the ends, sets cursorLine 0 and clamps; header unit never targeted. Footer hints include n/p prompt (one-row variants and two-line narrow fallback). Merged to main at 58fee14 after a read-only review returned no blocking findings (3 non-blocking fixed in 65c7411: narrow fallback hint shortened to fit, SKILL.md key list, symmetry return). npm run verify exit 0 (1677 passed, 1 skipped). Note a resumed subagent session can fail with "This conversation belongs to another Freepi account"; a fresh delegate worker was used instead.

*Relevance: medium*
*Context: Adding prompt jump keys to the dual-mem dream-view viewer*
*Tags: dream-view ui keybinding dual-mem*

---
*Observed: 2026-12-30T15:29:29.635Z*
