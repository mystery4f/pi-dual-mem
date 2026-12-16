---
type: source
title: pi-dual-mem model collector config and process constraints
status: insight
category: design
created: 2026-12-16
updated: 2026-12-16
slug: pi-dual-mem-model-collector-config-and-process
---

# pi-dual-mem model collector config and process constraints

对照 `docs/scope-v2.md` 的「收集器二：模型收集」（默认关、`collect.model = { provider, id }`、`session_compact` 后跑一次、输入压缩摘要加最近用户消息、输出候选 JSON、解析失败只警告）后确认的约束：

- 配置落点不同：pi-better 从宿主 `settings.json` 的 `"better"` 读取 pin 模型/思考级别（`pi-better/index.ts:267, 311`, `pi-better/better.ts:28-43`）；pi-dual-mem 按 ADR-0017 只读 `<agentDir>/pi-dual-mem.json` 与项目 `.pi/pi-dual-mem.json`，不再读取 `settings.json` 的 `pi-dual-mem` 键（`pi-dual-mem/src/config.ts:403-415, 434-449`, `pi-dual-mem/docs/adr/0017-plugin-own-config-file.md:9-11`）。因此不能照搬 `settings.json` 的 `better` 键。
- 形态：scope-v2 的一次性 `session_compact` 收集应会话内直接调模型（只发摘要加限定条最近消息，隐私面更小，不复制整会话）；若改为用户提到的「守护的方式启动一个进程维护记忆」，pi-better 的独立子进程/清理/工具拦截机制才有直接借鉴价值，但 pi-better 本身不是常驻守护：每命令一次性子进程，20 分钟超时、结束/取消/退出即杀（`pi-better/index.ts:19-53, 54-61, 84-99, 283-289`）。守护形态与触发方式用户暂未想好，待定。

相关：[[sources/obs-2026-12-14-pi-dual-mem-v3-实现票-issue-13-建立-验收对齐-scope-v3]]；机制细节见 [[sources/pi-better-helper-process-pattern]]

*Category: design*

---
*Captured: 2026-12-16*

## Related

_Add links to related pages._
