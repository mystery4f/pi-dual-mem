---
type: source
title: 发 intercom 前先看目标会话的上下文占用
status: insight
created: 2026-12-13
updated: 2026-12-13
slug: intercom-check-target-context-first
---

# 发 intercom 前先看目标会话的上下文占用

**结论**：给另一个 pi 会话发 intercom 之前，先看它的上下文占用。占用超过八成的会话收到消息后在下一轮就会撞后端的输入上限，任务原地卡死。

**证据（2026-12-13）**：实现会话上下文已到 85%（约 89.5 万 token），交接消息发出后它一轮即停，后端返回 `HTTP 400`：`{"error":{"code":"invalid_argument","message":"input token limit is 1048576","type":"invalid_request_error"}}`。前一条请求的输入是 874478，刚好还过得去。

**做法**

- `intercom list` 看 ctx 占用，超过八成就新开会话或让对方先压缩。
- 交接消息要求对方「小范围读取」，不要整文件通读。
- 回执显示 `Receiver did not confirm receipt within 5000ms` 时不重发，消息通常已经送达，重发会重复。
- 对方回报「修好了」之后仍要自己验收：看提交在不在 origin/main 上，跑一遍 verify，用线路探针复验。今天两次交接，对方第一次的修法在它自己的后续提交里又被改掉。

相关：[[sources/obs-2026-12-13-实现会话上下文触顶导致规则注入修法交接失败]]、[[sources/obs-2026-12-13-pi-pretty-task-790fac9-线路验收通过-两种冻结提示词读法等价]]



---
*Captured: 2026-12-13*

## Related

_Add links to related pages._
