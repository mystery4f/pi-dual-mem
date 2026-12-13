---
type: source
title: "Observation: pi-dual-mem ADR-0011：冻结提示词只补缺失段，按完整段匹配"
tags:
  - pi-dual-mem
  - prompt-injection
  - adr
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-adr-0011-冻结提示词只补缺失段-按完整段匹配
relevance: medium
observed_at: 2026-12-13T10:44:50.669Z
source_context: "处理待办 #11：冻结提示词追加的幂等加固"
---

# 🔍 Observation: pi-dual-mem ADR-0011：冻结提示词只补缺失段，按完整段匹配

2026-12-13，提交 58392f1。pi-dual-mem 在 before_agent_start 里读到 forceSystemPrompt 是字符串时，仍然把自己的三段追加到冻结文本后面再冻结，但只追加冻结文本里缺失的段。缺失的判据是完整渲染块（`<name>\n内容\n</name>` 整体）不出现在冻结文本里；提示词正文只提到裸标签不算已有。实现：src/injection.ts 新增纯函数 sectionsMissingFrom(prompt, sections) 和私有的 renderSection(name, content)，renderSectionsForPrompt 与它共用同一个渲染函数，保证比较文本和写出文本逐字一致；src/index.ts 的 handler 改为 renderSectionsForPrompt(sectionsMissingFrom(frozen, sections))，结果为空就不返回。起因是 pi-pretty-task 的 24bb93d：它用裸标签 prompt.includes("<pretty-task>") 做守卫，被自己提示词正文里的标签字样命中，守卫恒真、段永远不追加。测试在 test/integration/loader.test.ts 的 frozen system prompt 组里，三种情形：完整段已在则不追加也不重新冻结；冻结文本只含部分段则只补缺的；冻结文本只在正文里提到标签则仍追加完整段。test/support/fake-pi.ts 的 createBeforeAgentStartEvent 补上 forceSystemPrompt 字段以对齐 pi。验证：npm run verify 退出码 0，14 个测试文件 100 用例。线路探针连续两轮系统消息长度相同（13713 字符），说明追加过的冻结文本不跨轮累积。

*Relevance: medium*
*Context: 处理待办 #11：冻结提示词追加的幂等加固*
*Tags: pi-dual-mem prompt-injection adr*

---
*Observed: 2026-12-13T10:44:50.669Z*
