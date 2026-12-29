# ADR-0119 — Light session-end dream mode and mode pipeline

## Background

Dream runs have been full-library curation passes: they inspect recent captures and every active library, then produce findings, merges, moves, deletes, domain-definition changes, history scans and pending cleanup. Session-end triggers used the same heavy pipeline, which spends model calls on curation work after a normal conversation. Issue #106 splits dreaming into a light session-end mode for incremental intake and a heavy nightly mode that keeps the existing full behaviour, while `/dual-mem dream-run` remains available until issue #108.

## Decision

### Modes and routing

- `DreamRunMode` is `"full" | "light"`, validated strictly by `parseDreamRunMode`. Legacy records without `mode` are treated as `"full"`.
- Session-end triggers enqueue rerun requests with `mode: "light"`; nightly triggers enqueue with `mode: "full"`. A coalesced rerun request becomes full whenever nightly joins it; otherwise dispatch uses explicit manual mode, then the stored rerun request's mode, then `"full"` (legacy records without mode).
- Manual requests, trigger dispatch plans, run options, durable runtime open options, run records, checkpoints, journals and markdown reports carry the mode. `/dual-mem dream-run` runs full; `/dual-mem dream-session-end [focus]` runs light; `/dual-mem dream-retry` scans both mode journals and retries the newest retryable failed run with its recorded mode (legacy journals without a mode retry as full).
- The prompt run header includes `Mode: <mode>`. The journal handoff note includes `Mode: <mode>.` when the run mode is known (from options or the journal); legacy journals without a mode omit it, and the degradation ladder drops the mode note first under a tight handoff budget.

### Light mode scope and budgets

- Light mode is incremental intake only: read new captures in the scan window, search memories and docs for duplicates, propose new entries, directly rewrite entries contradicted by the new captures, and propose profile deltas from user messages.
- Light mode must not run whole-library curation: no duplicate, never-used, stale or over-budget sweep; no merges, moves, deletes, domain definition changes, history scans or pending cleanup.
- The light tool catalog omits `dream_find_duplicates`, `dream_memory_stats`, `dream_propose_delete`, `dream_propose_merge`, `dream_propose_move`, `dream_propose_create_domain`, `dream_propose_update_domain` and `dream_withdraw_proposal`. In light mode, `dream_search_captures` exposes only `scope: "window"` in its schema and its handler rejects `scope: "history"`; `dream_read_capture` rejects ids outside the frozen scan window; staged-only `dream_drop_proposal_operation` remains available. Both full and light catalogs stay within the 8,000-character description-plus-schema budget.
- `buildLightDreamInstructions()` keeps the data-boundary rule, incremental scope, placement rules, profile guide on demand, no-curation list and the hard finish reminder within the 12,000-character instruction budget.
- The light durable tool loop caps at 8 tool turns (`DREAM_LIGHT_MAX_TOOL_TURNS`), inside the requested 6–10 range; full keeps 32.

### Separate budgets, checkpoints and conversations

- Storage keys are `projectKey` for full and `projectKey::light` for light (`dreamModeStorageKey`). Durable dream conversations, journals and checkpoints are namespaced by that key, so light and full runs never share a conversation or checkpoint fingerprint.
- `countDailyModelCalls(records, projectKey, now, mode)` counts only records of that mode, treating legacy records as full. Each mode therefore has its own daily model-call budget.
- Journal reading without an explicit mode checks both per-mode journals and picks the most recently updated one; reading with a mode targets that mode.
- `/dual-mem dream-reset` resets both mode conversations, continues with the other mode if one reset fails, and reports success when either runtime supports reset.

## Rejected options

- **Share one checkpoint, conversation and daily budget between modes**: a light run would consume the nightly fingerprint and budget, suppressing a later nightly pass or mixing incremental state with curation state.
- **Keep every full curation tool in light mode and rely on prompt instructions alone**: the model would still see tools for merges, moves, deletes and domain changes it must not perform, and light instructions would need to spend characters explaining why each is off-limits.
- **Give light mode a history scan or pending cleanup**: those are whole-library curation concerns; keeping light incremental is what makes it cheap enough for session-end.
- **Remove `/dual-mem dream-run` or filter deterministic findings for light in this change**: explicitly deferred to issues #108 and #107.

## Consequences

- Session-end dreaming performs incremental intake with a trimmed tool set and turn cap, while nightly runs retain full curation behaviour.
- Mode is observable in trigger records, prompts, handoffs, journals, checkpoints, reports and run records, and retry preserves it.
- Legacy callers, stored records and journals without a mode continue to behave as full mode; full storage keys remain unchanged.
- Any future mode needs its own storage key, budget filter and conversation namespace; sharing a key would merge checkpoint and conversation state.
