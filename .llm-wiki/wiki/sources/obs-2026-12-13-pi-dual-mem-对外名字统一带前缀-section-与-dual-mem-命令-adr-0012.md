---
type: source
title: "Observation: pi-dual-mem 对外名字统一带前缀：section 与 /dual-mem 命令（ADR-0012）"
tags:
  - pi-dual-mem
  - naming
  - adr
  - sections
  - command
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-对外名字统一带前缀-section-与-dual-mem-命令-adr-0012
relevance: high
observed_at: 2026-12-13T11:06:35.668Z
source_context: pi-dual-mem 对外名字加前缀（ADR-0012）
---

# ⭐ Observation: pi-dual-mem 对外名字统一带前缀：section 与 /dual-mem 命令（ADR-0012）

用户要求「global_memory、memory_guidance 等按规范加前缀，写代码前先盘点还有哪些没加」。盘点（pi-dual-mem，2026-12-13）：工具 dual_mem_{upsert,delete,read,move} 已合规；三个 section 名和命令 /memory 是裸名；设置键、状态键 pi-dual-mem 与记录类型 pi-dual-mem:snapshot 已带宿主前缀；数据文件在插件私有目录不算对外名字。撞名证据：@yandy0725/pi-memory 也 registerCommand("memory")。决定（ADR-0012）：工具保留下划线，其余连字符——section 改为 dual-mem-global / dual-mem-project / dual-mem-guidance，命令改 /dual-mem 且不留别名（用户明确不留旧名）。做法：测试先改先红（26 failed），再改 src；section 正则 CLOSING_TAG_PATTERN 改为由 CONTENT_SECTIONS 生成；/memory → /dual-mem 用 codemode 循环「grep → 每行一次 replace_match → 重新 grep」做机械替换（同一行多处改动不能连用旧 anchor，会 E_STALE_ANCHOR 或找不到子串），src+技能 20 处、文档 68 处。漏网形式：测试里 fake.commands.has("memory")——盘点命令名字符串时要连 .has("…")、.get("…") 一起搜。验证：npm run verify 退出码 0（14 文件 100 用例，英文门禁通过）；线路探针（真实 packages 顺序）两轮标签 tools,rules,docs,model,cwd,ponytail,pretty-task,dual-mem-global,dual-mem-guidance 各一次、无加载错误。快照（src/snapshot.ts）只存内容不存段名，旧会话 reload 后可继续用。收尾：ADR-0012、ADR-0003 加一行、AGENTS.md 新增 ## Naming、chain-state、项目记忆里 8 条提到旧名字的条目用 dual_mem_upsert 的 replaces 更新并新增一条命名约定、pi-plugin-tools 技能参考文档示例改名。

*Relevance: high*
*Context: pi-dual-mem 对外名字加前缀（ADR-0012）*
*Tags: pi-dual-mem naming adr sections command*

---
*Observed: 2026-12-13T11:06:35.668Z*
