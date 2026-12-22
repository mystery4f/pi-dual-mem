---
type: source
title: pi-dual-mem Windows CI remains flaky across adjacent commits
status: insight
category: bugfix
created: 2026-12-22
updated: 2026-12-22
slug: pi-dual-mem-windows-ci-flaky-c395eef
---

# pi-dual-mem Windows CI remains flaky across adjacent commits

pi-dual-mem CI on Windows is still flaky after the locking fixes: two adjacent main commits produced opposite results.

- Run `51067880083` (`c395eef`) failed Windows `verify`: `test/integration/capture-scan.test.ts > consumes scanned T0 records and keeps captures out of the next round's prompt` expected `'[pi-dual-mem] Dream is already runnin…' to contain 'Dream started'`, and `test/integration/dream-coordinator.test.ts > uses project-level domains for scheduled dreams even when the leader has a session override`.
- Run `51068403504` (`975b602`, only wiki docs added on top) passed both `verify (ubuntu-latest)` and `verify (windows-latest)`.
- Treat a single Linux-local verify or one CI run as insufficient evidence for Windows stability; check per-job status and rerun/inspect the exact failing test.
- `gh run list --commit <short-sha>` returned `[]` even though runs existed; use the full SHA (`git rev-parse HEAD`) when polling CI runs.

*Category: bugfix*

---
*Captured: 2026-12-22*

## Related

_Add links to related pages._
