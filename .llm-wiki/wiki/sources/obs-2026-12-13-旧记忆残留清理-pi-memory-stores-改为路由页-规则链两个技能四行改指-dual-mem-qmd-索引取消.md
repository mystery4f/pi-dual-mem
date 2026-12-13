---
type: source
title: "Observation: 旧记忆残留清理：pi-memory-stores 改为路由页，规则链两个技能四行改指 dual-mem，qmd 索引取消跟踪"
tags:
  - memory-stores
  - skills
  - pi-dual-mem
  - llm-wiki
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-旧记忆残留清理-pi-memory-stores-改为路由页-规则链两个技能四行改指-dual-mem-qmd-索引取消
relevance: medium
observed_at: 2026-12-13T12:20:51.258Z
source_context: "处理 todo #14 与 #16（旧记忆插件残留、wiki 搜索索引被跟踪）"
---

# 🔍 Observation: 旧记忆残留清理：pi-memory-stores 改为路由页，规则链两个技能四行改指 dual-mem，qmd 索引取消跟踪

todo #16 的处理：旧记忆插件的三处残留里改了两处，留了一处。改：`~/.agents/skills/pi-memory-stores/SKILL.md` 升 2.0，从「三个插件的细节」改成路由页——哪一层存什么、pi-dual-mem 的工具与命令、数据目录 `~/.pi/agent/dual-mem/`、已退役的两个库还在哪里（`~/.pi/agent/memories/` 与 `~/.local/share/simple-memory/`）、导入脚本的三个限制；插件自己的设置键和文件规则只写在插件自带的 `skills/pi-dual-mem/SKILL.md`，路由页指过去，不复制（一个事实一个家）。`rule-rewrite/SKILL.md` 的常驻层/项目层两行、`rule-audit/SKILL.md` 的插件开关/记忆有货没货两行，从旧工具名改指 dual_mem_* 与新路径，两个技能的 updated 升到 2026-12-13T20:45。三个技能 skill-check 均 6 OK / 0 WARN / 0 FAIL，英文技能里中文字符 0 行。留：`~/.pi/agent/context/always/documenting.md:10,14`（用户明确说不动）与 `~/.pi/AGENTS.md:74`（描述 `~/.pi/agent/memory.json` 这个文件的形状，文件还在，例子仍然成立）。 consequence：documenting.md 的记忆表现在指向已停用的工具名 `memory_add` 等，与路由页不一致，等用户决定。同批：`.llm-wiki/meta/qmd/` 之前被跟踪（含本机绝对路径，每次 docs 提交带一个 512000 字节的 sqlite），`.gitignore` 里早有忽略规则，用 `git rm -r --cached` 取消跟踪并提交 3aed3df，没有改 .gitignore；历史里的绝对路径要重写历史才能去掉，没做。

*Relevance: medium*
*Context: 处理 todo #14 与 #16（旧记忆插件残留、wiki 搜索索引被跟踪）*
*Tags: memory-stores skills pi-dual-mem llm-wiki*

---
*Observed: 2026-12-13T12:20:51.258Z*
