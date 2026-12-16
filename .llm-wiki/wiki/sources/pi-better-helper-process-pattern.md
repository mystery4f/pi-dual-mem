---
type: source
title: pi-better /better helper subprocess pattern
status: insight
category: architecture
created: 2026-12-16
updated: 2026-12-16
slug: pi-better-helper-process-pattern
---

# pi-better /better helper subprocess pattern

pi-better 0.2.0 的 `/better` 用独立子进程跑只读改写 helper，关键实现：

- `askHelper` 拼 `pi --mode json -p`，`spawn` 时注入 `PI_BETTER_HELPER=1`；20 分钟超时（`pi-better/index.ts:19-53`）。
- 有会话文件时 `mkdtempSync(tmpdir()/pi-better-)` 并传 `--fork <session> --session-dir <dir>`，无会话文件用 `--no-session`；启动失败、取消、退出、关闭时删临时目录（`pi-better/index.ts:20-25, 40-42, 54-61, 84-90`）。`session_shutdown` 会 abort 助手，不留给下一轮（`pi-better/index.ts:283-289`）。
- helper 通过 `tool_call` 钩子按 `PI_BETTER_HELPER` 拒绝非只读工具；保留 `read/grep/find/ls/bash/powershell`，文档承认 shell 仍可能写文件（`pi-better/index.ts:248`, `pi-better/better.ts:14-26`, `pi-better/docs/how-it-works.md:105`）。
- 模型/思考级别默认取当前会话，可由 `settings.json` 的 `"better": { model, thinking }` 覆盖（`pi-better/index.ts:267, 310-311`, `pi-better/better.ts:28-43`）；刻意不传 `--tools`/`--no-skills` 以保持请求开头一致、复用 prompt cache（`pi-better/index.ts:26`, `pi-better/docs/how-it-works.md:69`）。
- `parseMarkedPrompt` 取最后一个 `</improved-prompt>` 前、且以独立行 `\n<improved-prompt>\n` 开头的块；结果用 `pi.appendEntry("better", ...)` 存成模型看不见的会话条目，解析失败把整段回复写到 `tmpdir()/pi-better-reply-<ts>.md` 并报错（`pi-better/better.ts:65-73`, `pi-better/index.ts:356-370`）。
- 取消由 `/better-cancel` 或 TUI 下临时替换 editor 的 `onEscape` 完成，一次 Esc 只 abort helper，随后恢复让下一次 Esc 归 Pi（`pi-better/index.ts:318-354, 386-394`）。
- 本机 `npm test`：`better.test.ts` 5 个纯函数用例通过；`progress.test.ts`、`subagent-brief.test.ts` 因写死 `/opt/homebrew/...` 路径在 Windows 上加载失败（`pi-better/progress.test.ts:10`, `pi-better/subagent-brief.test.ts:9`），涉及后台返回/Esc/复制清理的用例本机未执行。

对 pi-dual-mem 自动收集的参考价值：用户认为守护式启动进程维护记忆有借鉴必要，但形态暂未定；配置与进程约束见 [[sources/pi-dual-mem-model-collector-config-and-process]]。[[sources/obs-2026-12-12-pi-dual-mem-注入位置-index-ts-before-agent-start-挂三段-section]]

*Category: architecture*

---
*Captured: 2026-12-16*

## Related

_Add links to related pages._
