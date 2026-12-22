---
type: source
title: context-mode folds bash and codemode output over ~4KB
status: insight
category: tooling
created: 2026-12-22
updated: 2026-12-22
slug: context-mode-folds-codemode-large-output
---

# context-mode folds bash and codemode output over ~4KB

Verified in this session: any bash or codemode output over roughly 4 KB is folded by context-mode into a pointer like `Cut, 5139 B. Call ctx_search(...)`, even when the content is a single small file slice. Reading `src/ui/status-widget.ts` (8.4 KB) and test slices hit this repeatedly and cost extra round trips.

Workarounds that worked:
- In codemode, call `tools.read({ path, anchors: true })` and return only the filtered lines needed (`lines` entries use the `line` field, not `n`).
- For a file over the 16 KB one-read limit (`src/index.ts` at 86 KB, `test/integration/capture-scan.test.ts` at 20 KB), use `tools.read` with `offset`/`limit`, or `ctx_execute` printing only the needed line range.
- Keep printed slices under ~4 KB per call.

*Category: tooling*

---
*Captured: 2026-12-22*

## Related

_Add links to related pages._
