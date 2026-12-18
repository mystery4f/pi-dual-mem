---
type: source
title: pi-dual-mem pending 面板集成测试驱动要点
status: insight
category: testing
created: 2026-12-18
updated: 2026-12-18
slug: pi-dual-mem-pending-panel-test-driver
---

# pi-dual-mem pending 面板集成测试驱动要点

pi-dual-mem 移除 `/dual-mem confirm <id>`、`/dual-mem reject <id>` 子命令后，测试通过 `/dual-mem pending` 面板操作待确认项。新增 `test/support/pending-panel.ts` 的 `resolvePendingViaPanel(fake, ctx, "confirm" | "reject")`：

- 调 command handler 执行 `pending` 前记录 `ctx.testUi.customComponents.length`；fake UI 会把组件保留在 `customComponents` 里。
- 面板默认焦点在第一项；发 `"\r"` 确认、发 `"r"` 拒绝（批量键为 `c`/`x`）。
- 等待面板的 `resultMessage` 出现；面板只在队列清空且全部操作成功时自动 `finish()`，所以失败结果会让 `isFinished` 为 false 且 `pending` 命令的 Promise 不结束，必须发送 `"\x1b"` 关闭面板后才能 `await` 命令。
- 单待确认项场景下，用 `isFinished` 判定成功/失败，异常消息即 `resultMessage`。

`eval/curation/replay.json` 也增加了 `pending-panel` step 类型（`action` 为 `confirm`/`reject`）来替代旧命令字符串。验证：本次全量 `npm run verify` 通过（59 文件、463 passed、1 skipped）。

*Category: testing*

---
*Captured: 2026-12-18*

## Related

_Add links to related pages._
