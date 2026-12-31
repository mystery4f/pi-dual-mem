---
type: source
title: 残缺 node_modules 让 npm run check 报假 TS 错误
status: insight
category: bugfix
created: 2026-12-31
updated: 2026-12-31
slug: partial-node-modules-fake-ts-errors
---

# 残缺 node_modules 让 npm run check 报假 TS 错误

在 pi-dual-mem 主仓里 `node_modules` 只有 50 个包（缺 vitest / typescript 等 devDependencies，`node_modules/.bin` 只有 anthropic-ai-sdk），`npm run check` 会报与改动无关的错，例如 `src/commands/memory-config.ts(41,41): error TS2322: Type 'DomainSelector' is not assignable to type 'Promise<Component & { dispose?(): void; }> | (Component & { dispose?(): void; })'`。

判别：`ls node_modules | wc -l` 看包数（正常 170+），或 `ls node_modules/.bin` 看有没有 `tsc` / `vitest`。修复：`git checkout -- package-lock.json && npm ci`（约 13 秒，172 个包），之后 `npm run check` exit 0。残缺安装还会把 `package-lock.json` 改脏（几百行可选依赖被删），别提交它。

别去追那些 TS 错误——它们不是代码问题。相关：[[sources/obs-2026-12-26-pi-dual-mem-阶段-0-2-技术方案已入-main]]

*Category: bugfix*

---
*Captured: 2026-12-31*

## Related

_Add links to related pages._
