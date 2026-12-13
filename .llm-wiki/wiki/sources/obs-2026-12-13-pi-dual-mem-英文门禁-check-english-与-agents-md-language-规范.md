---
type: source
title: "Observation: pi-dual-mem 英文门禁 check-english 与 AGENTS.md Language 规范"
tags:
  - pi-dual-mem
  - english
  - convention
  - testing
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-英文门禁-check-english-与-agents-md-language-规范
relevance: medium
observed_at: 2026-12-13T10:44:50.672Z
source_context: "处理待办 #5 与 #9：工具卡片英文化与英文门禁"
---

# 🔍 Observation: pi-dual-mem 英文门禁 check-english 与 AGENTS.md Language 规范

2026-12-13，提交 4910a66（门禁）与 b36bea6（卡片英文化）。scripts/check-english.mjs 扫给定目录（默认 src、skills、scripts）里的每个文件，一行里出现 [\u3000-\u303f\u4e00-\u9fff\uff00-\uffef] 就打印 `path:line: text` 并以 1 退出；目录不存在以 2 退出；跳过 node_modules、.git 和常见二进制扩展名。正则里的字符必须写成 \uXXXX 转义，否则脚本会把自己标成违规。test/unit/english-gate.test.ts 用 spawnSync 跑脚本：含中文的文件和只含全角括号冒号的文件都要被点名、干净文件不被点名；干净临时目录退出 0；仓库的 src、skills、scripts 退出 0 且输出里没有 `:行号:` 形式的违规行。test/ 不在默认根里，因为「以后都用 pnpm」这类用户数据夹具按规范保留。package.json 新增 check:english，并接进 verify。AGENTS.md 的 ## Language 三条：读者可见字符串一律英文；中文只作为测试数据进入代码；交付前跑 npm run check:english。盘点正则必须包含全角标点区间，只查汉字会漏掉全角括号和冒号。docs/ 与 GLOSSARY.md 仍是中文，用户决定暂不改动。实测：对 AGENTS.md 加 docs 运行报 453 行、退出码 1；npm run verify 退出码 0，14 个测试文件 100 用例。

*Relevance: medium*
*Context: 处理待办 #5 与 #9：工具卡片英文化与英文门禁*
*Tags: pi-dual-mem english convention testing*

---
*Observed: 2026-12-13T10:44:50.672Z*
