---
type: source
title: "Observation: aihead core work pi route dies on the mise shim; herdr-core run with the node-bin pi path works"
tags:
  - aihead
  - herdr-core
  - hc-run
  - pi
  - worker
  - dispatch
  - mise-shim
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-aihead-core-work-pi-route-dies-on-the-mise-shim-herdr-core-r
relevance: medium
observed_at: 2026-12-23T12:09:46.419Z
source_context: re-dispatching the pi-dual-mem phase-2 delivery worker with a different model
---

# 🔍 观察：aihead core work 的 pi 路线死在 mise 壳上；herdr-core run 写明 node 下 pi 真实路径可用

在这台机器上从 Herdr Core 派 pi 工人。(1) `aihead core work "OBJ" --harness pi --name NAME --cwd REPO` 起的子终端 argv 是 `/usr/bin/mise --provider magpie --model MODEL --thinking LEVEL -- "PROMPT"`：aihead 把 `pi` 解析成了 mise 的壳，mise 不认 `--provider`，工人起来就退出码 2（2026-12-23 实测，终端 t162，第一轮还没跑 `hc get` 就已是 finished）。它什么都没改，杀掉重派是安全的。(2) 可用的退路：`herdr-core run --name NAME --bg --json --cwd REPO -- /home/shui4/.local/share/mise/installs/node/26.14.0/bin/pi --provider magpie --model MODEL --thinking LEVEL -- "$(cat BRIEF)"` → JSON `{address,name,parent,state:"live"}`；10 秒内 `hc get ADDR` 必须是 state live，`hc read ADDR` 必须看得到 pi 状态栏。(3) `pi -p "PROMPT"` 也能起一个能干活的会话，但面板空白，intercom 发不进去（报「receiver is a busy non-interactive session」）——无人值守跑可以，主会话可能要中途指挥的工人不行。(4) aihead 的简报模板会自动在任务前加 `hc send PARENT "REPORT: ..."`；裸 herdr-core run 的简报要自己写这句（父地址 = 派活那个会话的 `$HC_TERMINAL_ID`，例如 t14n）。

*相关度：中*

*背景：换模型重派 pi-dual-mem 阶段 2 交付工人*
*Tags: aihead herdr-core hc-run pi worker dispatch mise-shim*

---
*Observed: 2026-12-23T12:09:46.419Z*
