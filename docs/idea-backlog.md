# Idea backlog (triaged 2026-12-20)

Status: triage note, not an implementation commitment. Three read-only idea reports were reviewed and consolidated; most early items were already implemented or superseded by later work. This file keeps the material out of `.tmp` for future reference.

Related completed work: `/dual-mem doctor` (#19), `/dual-mem search` (#20), `/dual-mem captures` (#21), opt-in recall (#78), pending-panel redesign (#77). Permanent-notes archive is a separate deferred idea: #76.

## Priority groups

### A. Data safety and concurrency (highest priority)
- Crash-consistent entry writes with ownership-aware locks (entry-store.ts, store.ts, provenance.ts, changes.ts, undo.ts; atomic replacement + token lock + library journal).
- Syncthing conflict copies and duplicate-name convergence (entry-store.ts, entry-file.ts, quarantine.ts, pending; group by name, isolate conflicts, reject writes with `E_CONFLICT` until resolved).
- Prompt-injection/secret protection at both write and injection gates (upsert/confirm/move pass quarantine rules; injection fails closed before injection).
- Project identity key collision and origin-redirect isolation (project-key.ts, domain-store.ts, snapshot/collectSections, config.ts; hash key + manifest validation; never silently inject old memory).
- Repository config may only tighten permissions; shared-domain activation requires authorization (config.ts, policy.ts, domain-stores/session-domains, ui/status).
- Observable incomplete writes and resource bounds for pathological libraries (entry-store.ts, injection-budget.ts, changes.ts, undo.ts, provenance.ts; entry/byte caps, incremental manifest, read-only degradation).

### B. Existing UX gaps (some already delivered)
- `/dual-mem doctor` read-only health check (#19, done).
- `/dual-mem search <query>` read-only search (#20, done).
- `/dual-mem captures` view and confirmed cleanup (#21, done).
- `/dual-mem timeline`: memory autobiography timeline using changes.jsonl/provenance/usage; read-only.
- `/dual-mem why <entry>`: explain source, trust level, snapshot inclusion and last use; read-only metadata.
- `dual_mem_upsert` near-duplicate hint: return candidates and ask to read/update same name; do not auto-merge or block writes.
- `/dual-mem relay`: cross-session relay card with since-last-time additions/updates, pending count and latest dream result; no model call, no raw capture injection.
- `/dual-mem audit` extension: never-used/long-unused entries.
- Entry change history and selective restore (coordinate with timeline; this one owns write/conflict guard).
- `/dual-mem config-restore`: preview, validate and roll back config.

### C. Performance/maintenance optimizations
- Cache capture counts instead of parsing up to 10k files every round; throttle write-time readdir checks.
- Stop `before_agent_start` `buildStatus` from re-reading all entries every round.
- Cache semantic-search embeddings instead of re-embedding the whole library per query.
- Back off idle-session shared dream-state polling from 1s to event/backoff.
- Cap dream prompt's complete T0/thinking input to avoid context overflow.
- Shorten the ~3.9k-character resident `MEMORY_GUIDANCE` and move it before dynamic content.
- Add config/doc drift gate and trim duplicated test fixtures.

### D. Mid-term/exploration
- Memory sandbox `/dual-mem sandbox`: temporary-directory rehearsal of bundle/delete impact, index capacity and truncation; real store untouched.
- Memory garden/weekly review `/dual-mem garden`: read-only terminal panel showing domain/category health, unread entries, capacity; writes still go through confirmation.
- Memory orbit `/dual-mem orbit`: deterministic lexical relation view of up to 5 related entries; command/tool output only, never injected.
- Multi-agent memory blackboard/narrative room: read-only event-stream probe first; preserve single-writer and lock semantics.
- Untrusted timestamps and eviction fairness (brainstorm only).
- Static privacy boundary for sensitive memory: `0600/0700`, default-inactive sensitive domains; encryption as a separate design.
- Sleep-style relevance recall evaluation (old todo #22): manual recall or opt-in frozen-base + query excerpt; see ADR-0023.

## Source report summaries

### Extreme report (read-only; no file changes)
- Worth doing: crash-consistent writes with ownership-aware locks.
- Worth doing: sync conflict copies and duplicate-name convergence.
- Worth doing: project identity key collision and origin-redirect isolation.
- Worth doing: repository config may only tighten permissions; shared-domain activation needs authorization.
- Worth doing: write/injection double gate for prompt injection and secrets.
- Worth doing: observable incomplete writes + resource bounds for pathological libraries.
- Brainstorm only: untrusted timestamps and eviction fairness.
- Brainstorm only: static privacy boundary for sensitive memory.

### Optimize report (read-only performance/UX)
1. Capture counts full parse per round (10k-file cap) and write-time readdir throttling.
2. `before_agent_start` rebuilds status by re-reading every entry file each round.
3. Semantic search re-embeds the whole library per query; no vector cache.
4. Idle sessions poll shared dream state every second.
5. Dream prompt includes complete T0 history/thinking and can exceed the context window.
6. File lock 2ms/50ms spin plus mtime-expiry unlocking allows long transactions to write concurrently.
7. `MEMORY_GUIDANCE` is ~3.9k characters resident and placed after dynamic content.
8. `verify`/tests have 928 redundant fixture cases and config/doc drift lacks an automatic gate.

### Wild report (read-only product ideas)
1. `/dual-mem timeline`: read-only memory autobiography from changes/provenance/usage diffs.
2. `/dual-mem relay`: cross-session relay card; no model call, no raw capture injection.
3. `/dual-mem why`: explain source/trust/snapshot inclusion/last use from read-only metadata.
4. `dual_mem_upsert` near-duplicate hint: return candidates; no auto-merge; do not block.
5. `/dual-mem sandbox`: temporary preview of bundle/delete impact and capacity.
6. `/dual-mem garden`: read-only weekly review panel by domain/category.
7. `/dual-mem orbit`: deterministic lexical related-entry view; command/tool only.
8. Multi-agent memory blackboard/narrative room: read-only event-stream probe first.
