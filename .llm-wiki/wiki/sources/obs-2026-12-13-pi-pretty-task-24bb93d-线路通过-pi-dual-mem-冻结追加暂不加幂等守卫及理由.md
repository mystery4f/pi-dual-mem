---
type: source
title: "Observation: pi-pretty-task 24bb93d 线路通过，pi-dual-mem 冻结追加暂不加幂等守卫及理由"
tags:
  - system-prompt
  - injection
  - frozen-prompt
  - idempotency
  - probe
  - pi-pretty-task
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-pretty-task-24bb93d-线路通过-pi-dual-mem-冻结追加暂不加幂等守卫及理由
relevance: medium
observed_at: 2026-12-13T09:37:40.533Z
source_context: 处理 pi-pretty-task 会话 01a26e07 的 intercom 来信：24bb93d 修了裸标签守卫，并质疑 pi-dual-mem 的冻结追加不幂等
---

# 🔍 Observation: pi-pretty-task 24bb93d 线路通过，pi-dual-mem 冻结追加暂不加幂等守卫及理由

pi-pretty-task 会话来信：最终提交 24bb93d `fix(prompt): match the whole usage section, not a bare tag mention`（前置 790fac9、c0c13af），并指出 pi-dual-mem 的冻结追加（src/index.ts:100-110，无条件 `frozen + "\n\n" + renderSectionsForPrompt(sections)`）不幂等。

线路复验（2026-12-13 17:35，pretty-task 工作区 HEAD af5e332 = 24bb93d 的代码，干净且与 origin/main 同步）：`.tmp/probe-wire.mjs` 变体 E 同一命令，两轮标签均为 tools,rules,docs,model,cwd,ponytail,pretty-task,global_memory,memory_guidance，三段各 1 次，系统消息 13713 字符，无报错；日志 .tmp/wire-24bb93d.log。

对「不幂等」的判断：暂不改代码。
- 同一轮 before_agent_start 里三段由 pi-dual-mem 自己的 handler 写入 event.systemPromptOptions.sections（runner.js:1136-1178 顺序执行），更早的 handler 看不到它们；「进入 handler 时冻结文本已含三段」只在同一个包被加载两次时成立。
- 「更晚的 handler 把同一段再折进冻结文本」发生在 pi-dual-mem 跑完之后，pi-dual-mem 内的「已存在就跳过」守卫拦不住；能拦的只有折叠后把自己的段从 sections 里拿掉，让通用的「渲染全部 sections」的 handler 看不到。本机今天没有这种 handler，记为待办。

对方的两条教训，对本仓库同样成立：
- 追加守卫的判据必须是完整段的字符串，不能是裸标签。pretty-task 第一版守卫 `prompt.includes("<pretty-task>")` 被它自己项目 AGENTS.md 正文里的裸标签命中，守卫恒真、段永不追加。
- 线路探针的 cwd 决定能否抓到这类坑：在 pi-dual-mem 目录下跑的探针里，prompt 不含 pi-pretty-task 的 AGENTS.md，所以 790fac9 的守卫在探针里不误判、在对方的真实会话里误判。给某个包做守卫类修复，要在该包仓库的 cwd 下复验，或把含裸标签的文本加进探针环境。

取证口径：pi-trace-extension 把 system content 截断到 8000 字符（TRUNCATE_STR），对 trace 文件 grep 标签会假阴性；interaction_start.systemPromptLength 只是 handler 当时的 forceSystemPrompt 长度。.tmp/probe-wire.mjs 统计的是假模型收到的完整请求体，不受此影响。

*Relevance: medium*
*Context: 处理 pi-pretty-task 会话 01a26e07 的 intercom 来信：24bb93d 修了裸标签守卫，并质疑 pi-dual-mem 的冻结追加不幂等*
*Tags: system-prompt injection frozen-prompt idempotency probe pi-pretty-task*

---
*Observed: 2026-12-13T09:37:40.533Z*
