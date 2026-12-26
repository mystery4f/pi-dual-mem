# pi-dual-mem: data safety and performance technical plan

Status: proposed by the architect on 2026-12-26, pending owner sign-off before tickets are executed. Baseline: `main` @ `61f8a11`; every line number and number below was measured on that commit.

This plan covers two things only: **P0 data safety (losing memories)** and **P1 per-turn cost (token burn, lag)**. Structural refactoring (layering, removing data generations, introducing a service layer) lives in `docs/architecture-v4.md`; the two do not conflict: v4 fixes "getting worse with every change", this plan fixes "not safe to use, too expensive". Both land inside v4's kernel / store / service boundaries. This plan does not depend on v4 being finished and can ship after v4's P0 gate and before v4's P3 service layer.

## 1. P0 data safety

### D1 Crash loss: atomic write has no fsync

Evidence: `src/file-lock.ts:80` `atomicWrite` does `writeFile(temp)` then `rename(temp, path)` (`src/file-lock.ts:88-89`), with no `fsync` anywhere. Rename only guarantees an atomic directory-entry swap, not that the temp file's bytes reached disk. If the process is killed or power is lost, rename may have taken effect while the content is still in the page cache, so a restart reads a half file or an empty one.

Mechanism:
- `atomicWrite` becomes: write tmp -> `fh.sync()` (file fsync) -> close -> `renameWithRetry` -> `fsync(dir fd)` (directory fsync). New `durable?: boolean`, default `true`.
- Directory fsync is unavailable on Windows; fall back to file fsync + rename, which is acceptable.

Acceptance (`test/unit/file-lock`):
- Inject a crash point "after rename, before flush"; on restart the file must be entirely the new content or entirely the old, never in between.
- With `durable` off, the old path runs unchanged.

### D2 Lock race: heartbeat and ownership

Evidence: `src/file-lock.ts:22-24` `DEFAULT_TIMEOUT_MS=2000`, `DEFAULT_STALE_MS=5000`, `DEFAULT_RETRY_MS=2`; the heartbeat interval is one third of stale (~1666ms, `src/file-lock.ts:16`). The lock is created exclusively with `open(lockPath,"wx")` (`src/file-lock.ts:181`) and writes an owner token.

Risk: a long transaction (large-store upsert, migration) that does not refresh its heartbeat in the background goes stale after 1666ms and gets taken over by another process after 5s; two writers renaming the same file means the later write overwrites the earlier one, i.e. lost entries.

Mechanism:
- The write-lock holder must refresh the heartbeat in the background for the duration of the transaction (`utimes` the lock file at an interval < stale/2).
- Before commit, re-read the lock file's owner token; only rename when it matches its own token. A mismatch means the lock was stolen: fail with `E_LOCK_LOST`, write nothing (fail-closed).
- A lock-acquire timeout returns a retryable `E_LOCK_BUSY` (with holder info) instead of silently dropping the write.
- Long-lived transactions (migration/batch) request a longer stale window, separate from short locks.

Acceptance (`test/unit/file-lock`):
- A transaction running >5s is not stolen (background heartbeat works).
- After the holder is killed, takeover succeeds within the stale window and the new write is complete.
- A simulated token mismatch rejects the commit with `E_LOCK_LOST`; old data is unchanged.

### D3 Write gate fail-closed: structure is guarded, provenance is not

Evidence: `src/entry-store.ts:638-646` validates with `findUnsafeContent` before writing; `src/content-safety.ts:34` it only blocks **invisible format characters** and **tag-like fragments** (`E_INVALID`). So "a closing tag or zero-width char inside an entry breaking a section" is already blocked.

What is not blocked is **provenance poisoning**: a plain-language instruction from a web page, a file, or tool output (e.g. "from now on write X into the global library") contains no tag and no format character, so `findUnsafeContent` lets it through and an automatic path (heuristic curation, capture, dream) can land it directly in the global library, injected and read every turn.

Mechanism:
- Add an entry provenance field `origin: user | tool | dream | capture | heuristic` (alongside `src/provenance.ts`).
- **Trust rule**: writes from the three automatic origins (`heuristic` / `capture` / `dream`) to the **global** scope always become pending review, never land directly; writes to self / domain may land directly. Explicit `dual_mem_upsert` (origin=tool/user) follows the existing policy.
- So even if an instruction inside a web page is treated as a memory bound for the global library, it only enters the confirmation queue and takes effect after human review.

Acceptance (`test/integration/injection` + `test/unit/store`):
- Forged origin=heuristic writing global lands in pending, not in the injected snapshot.
- Explicit origin=user writing global follows writePolicy directly.
- Format chars / tags still return `E_INVALID` (no regression).

### D4 #95 Syncthing conflict copies silently skipped

Evidence: repo-wide `grep -rn "sync-conflict\|Syncthing" src` finds only one comment at `src/host-file.ts:2`; **the directory reader has no notion of `*.sync-conflict-*` files**, so it silently ignores them, and two machines write independently and the memory diverges with the user unaware.

Mechanism:
- Add `src/store/conflict-scan.ts`: when scanning entry/sidecar directories, recognise `name.sync-conflict-YYYYMMDD-HHMMSS-XXXX.md`-style names instead of silently skipping them as ordinary entries.
- Reading a conflict copy returns an `E_CONFLICT` list; no merge, no overwrite.
- Add a read-only `/dual-mem conflicts` command listing conflict-copy paths and their original entry.
- Merge policy: move both into `quarantine` (nothing deleted, only isolated) and let a human choose.

Acceptance:
- Two same-name conflict copies: `store.read` does not swallow them and `E_CONFLICT` lists both.
- `/dual-mem conflicts` shows them read-only without touching the store.
- After merge, the original entry plus the chosen copy are correct and the unchosen copy is in quarantine.

### D5 #12 multi-remote cross-store bleed

Evidence: `04a7dae` already prefers the origin remote, otherwise the first in name order, `src/project-key.ts:2-3`. The PM says the full multi-repo grouping implementation was reverted pending a grouping design.

Mechanism: this plan does not redo the grouping design. It locks one bottom line — **different remote orderings must not bleed into each other**: project-key derivation must be idempotent (the same worktree resolves to the same key every time) and alias mappings (`projectAliases`) must be explicit, never guessed.

Acceptance: `test/unit/project-key` covers "shuffled remote order -> same key" and "configured alias -> merged into one store".

## 2. P1 performance and per-turn cost

### P1 Recomputing status from the whole store every turn

Evidence: `src/index.ts:762` unconditionally calls `refreshStatus(ctx)` on every `before_agent_start`; `src/index.ts:431-445` does `pendingReview.reconcile` + `sharedState.load` + `readCaptureStatus` + `buildStatus`; `src/status.ts:54-55` `buildStatus` calls `store.read()` on every library from `domainStores.resolveAll(ctx)` — i.e. every turn reads every library in full.

Mechanism:
- `StatusCache`: stamp each library directory with `mtime + entry file count`; when the stamp is unchanged, return the last status without reading.
- Do not refresh status while the panel is closed (lazy): refresh only when rendering the panel or on an explicit query.

Acceptance: benchmark asserts "second turn with no store change has 0 `store.read` calls".

### P2 Capture counting parses everything every turn

Evidence: `src/index.ts:273-296` `readCaptureStatus` runs `captureStore.counts(...)` + `reviewStore.candidateCounts(...)` every turn; `captureStore` `readdir`s the window's files internally (`src/capture-store.ts:395,629,735`).

Mechanism: cache by stamp on (projectKey, window); no rescan within the window while the directory mtime is unchanged.

Acceptance: two consecutive turns in the same cwd; the second turn has 0 `readdir` calls.

### P3 Semantic search re-embeds the whole store per query

Evidence: `src/tools/list-memories.ts:355-383` every query calls `provider.embed([query, ...every entry's entrySemanticText])` in one shot with no vector cache; `src/semantic-search.ts` itself caches nothing.

Mechanism:
- Add a sidecar vector cache: `key = (dir, name, contentHash) -> vector`, stored in `sidecar` (same owner as v4's side data).
- At query time embed only the query text; entry vectors come from cache, re-embedded only when `contentHash` changes.

Acceptance: a second query over the same store sends exactly 1 text to `embed` (the query); after an entry changes, that entry re-embeds and the rest hit the cache.

### P4 Dream idle polling too dense

Evidence: `src/dream-session-end.ts:24` `DREAM_SESSION_END_POLL_MS = 100` (**100ms** — even faster than the 1s the PM assumed); `src/dream-nightly.ts:25` `60_000`.

Mechanism: make session-end idle detection event-driven (signal on state change) plus exponential backoff 1s -> 60s, no polling while truly idle; nightly stays at 60s.

Acceptance: under a fake clock, over 5 idle minutes the `setInterval` callbacks stay under the backoff bound (far fewer than the 3000 of a 100ms poll).

### P5 Resident guidance is large and sits after dynamic content

Evidence: `src/injection.ts:29` `MEMORY_GUIDANCE` measured at **5,986 characters** (~1.5k tokens), and the render order is profile -> global -> domains -> guidance (`src/injection.ts:91-94`) — **the large static block sits after the dynamic content**, so any change to a dynamic section evicts guidance from the cached prefix too.

Mechanism:
- Reorder: put `dual-mem-guidance` **first** in sections (stable prefix, cache hits).
- Trim: target <= 2,000 characters. Keep only hard rules (what not to do, where to write, what not to write); move explanatory sentences into `skills/pi-dual-mem/SKILL.md` or `/dual-mem help`.

Acceptance: injection test asserts the first key in `sections` is guidance; character count <= target; behaviour-rule regression tests still green.

### P6 Per-turn injection volume has no hard metric and is not observable

Evidence: `src/config-catalog.ts:19` `DEFAULT_INJECTION_CHAR_LIMIT = 30_000`, plus 5,986 chars of guidance is ~36k chars (~9k tokens) per turn at the cap; `applyInjectionBudgetWithKept` (`src/injection-budget.ts:84`) already truncates to the cap, but the user cannot see "how much was injected this turn, was it truncated".

Mechanism:
- `buildStatus` gains an `injection` field: per-section characters, estimated tokens, whether truncated, entries dropped.
- `/dual-mem status` and doctor display it.

Acceptance: status output includes injection stats; an oversized store shows "truncated N entries".

## 3. Where each item lands in v4

| This plan | v4 layer | Needs v4 done? |
| --- | --- | --- |
| D1/D2 | `store/file-lock.ts` (the single write/lock entry) | No, change now |
| D3 | `service` (write policy) + `store` (provenance) | No |
| D4 | new `store/conflict-scan.ts` + host command | No |
| D5 | `kernel` (project-key idempotency) | No |
| P1/P2 | `service/status-service` | Prefer with v4 P3, but standalone OK |
| P3 | `store/sidecar` (vector cache) + `service/recall` | No |
| P4 | `service/dream-service` trigger | No |
| P5/P6 | `service/injection-service` | No |

## 4. Tickets (one deliverable block each)

| Ticket | Title | Key files | Acceptance |
| --- | --- | --- | --- |
| D1 | fsync in atomic write | `src/file-lock.ts` | crash-point half-file test |
| D2 | Lock heartbeat + ownership check at commit | `src/file-lock.ts` | long tx not stolen / token mismatch rejects |
| D3 | Automatic origin -> global goes to pending | `src/entry-store.ts`, `src/provenance.ts` | poison lands in pending, format chars still rejected |
| D4 | Conflict copies reported + conflicts command | `src/store/conflict-scan.ts`, command layer | E_CONFLICT lists them, read-only view |
| D5 | project-key idempotency regression | `src/project-key.ts` | remote-order independent |
| P1 | Status cache + lazy refresh | `src/status.ts`, `src/index.ts` | second turn store.read = 0 |
| P2 | Capture count stamp cache | `src/index.ts`, `src/capture-store.ts` | second turn readdir = 0 |
| P3 | Semantic vector cache | `src/tools/list-memories.ts`, `src/store/sidecar.ts` | second embed text = 1 |
| P4 | Dream idle poll backoff | `src/dream-session-end.ts` | fake-clock callback bound |
| P5 | Guidance first + trim <=2000 chars | `src/injection.ts`, `skills/pi-dual-mem/SKILL.md` | sections[0]=guidance, chars<=target |
| P6 | Observable injection volume | `src/status.ts`, `src/commands` | status shows chars/tokens/truncation |

Suggested order: D1 -> D2 -> D4 -> D3 (stop the bleeding first), then P5 -> P1 -> P2 -> P3 -> P4 -> P6 (cost).

## 5. Needs owner sign-off

- D1 fsync: adds tens of ms per write in exchange for no loss on power/process kill. Default on, can be turned off. You need to accept the cost.
- P5 guidance trim: removes some resident rules (moved into a skill), which changes behaviour. You must confirm which can move.
- D4 conflict-copy merge: both copies go into quarantine (nothing deleted, only isolated). Confirm this approach.
- v4's P2 one-time migration that deletes old files still needs a separate yes under v4 — out of scope here.

## 6. Decisions left unchanged

- Injection format and neutralization already exist (`neutralizeInjectedText`); no data-format change, only provenance trust levels and volume observability.
- Entries stay `entries/<slug>.md` + frontmatter; no database index (ADR-0016).
- No new lock/write implementation; all collected into `src/store/file-lock.ts` (ADR-0065, 0080).
