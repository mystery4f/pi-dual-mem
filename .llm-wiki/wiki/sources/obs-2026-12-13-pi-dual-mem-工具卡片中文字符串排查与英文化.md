---
type: source
title: "Observation: pi-dual-mem 工具卡片中文字符串排查与英文化"
tags:
  - pi-dual-mem
  - i18n
  - english
  - tool-cards
  - agents-md
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-工具卡片中文字符串排查与英文化
relevance: medium
observed_at: 2026-12-13T07:03:52.745Z
source_context: pi-dual-mem 工具卡片与命令输出改英文
---

# 🔍 Observation: pi-dual-mem 工具卡片中文字符串排查与英文化

2026-12-13 用户指出调用 dual_mem_* 工具时卡片显示“已读取”等中文。排查：给模型看的工具结果文本本来就是英文（如 "Saved in global memory (preference). 86 / 8000 characters."），中文只在工具调用卡片（ADR-0008，renderCall/renderResult）和 /memory show 的展开行里。涉及 src/tools/read.ts、upsert.ts、delete.ts、move.ts、src/commands/memory.ts、src/ui/memory-card.ts 共 41 处字符串，另有全角括号和冒号（只查汉字的正则查不到，要用 [\x{3000}-\x{303f}\x{4e00}-\x{9fff}\x{ff00}-\x{ffef}]）。skills、scripts、package.json、工具描述、通知原本就是英文。已全部改成英文（Read / Read failed / Saved / Updated / No change / Awaiting confirmation / Not saved / Not deleted / Deleted / Move / Moved / Not moved / Keyword match；展开行标签 Content:、Reason:、Usage:、Replaces:、Query:、Source store:、Target store:），测试断言同步，npm run verify exit 0（13 文件 94 用例）。条目数沿用仓库惯例不做了单复数（“2 entries”“0 entries”）。AGENTS.md 新增 ## Language：读者可见字符串一律英文；中文只作为证明非 ASCII 往返的测试数据；交付前跑 grep 自检。hashline 教训：同一行做第二次 replace_match 要用第一次返回的新 anchor，旧 anchor 报 E_STALE_ANCHOR；同一行有两处改动时改成一次整行 replace 更稳。

*Relevance: medium*
*Context: pi-dual-mem 工具卡片与命令输出改英文*
*Tags: pi-dual-mem i18n english tool-cards agents-md*

---
*Observed: 2026-12-13T07:03:52.745Z*
