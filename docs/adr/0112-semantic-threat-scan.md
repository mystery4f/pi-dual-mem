# ADR-0112 — Semantic threat scan at the write and injection seams
## Background

Phase 3 requires semantic threat scanning on both the write path and the injection path: prompt injection, role impersonation, external URLs, persistent instructions and control tokens, not just angle-bracket escaping. Today `content-safety.ts` only detects invisible format characters and tag-like fragments, and quarantine scanning runs only on the capture/curation path.

## Decision

- `src/content-safety.ts` gains `scanThreats(text)` returning findings `{ rule, field, excerpt }` for these rules: `invisible-char` / `control-token` (existing format characters), `tag-fragment` (existing tag-like fragments), `prompt-injection` (ignore/disregard/forget/override instruction phrases), `role-impersonation` (line-leading `system:`, `assistant:`, `[INST]`, `### Instruction`), `persistent-instruction` (`from now on`, `always remember`, `never forget`, `every session`), and `external-url` (`https?://`).
- Write seam: `planEntryUpsert` in `src/entry-store.ts` scans `name`, `description` and `body` after normalization; a finding fails the write with error code `E_UNSAFE_CONTENT` naming the rule and field. Every write path (upsert tool, pending apply, curation, dream proposals) goes through this one function, so a rejected write is always explicit.
- Injection seam: `collectSections` filters out entries that fail the scan (same filter point as ADR-0111 retirement) and records a visible warning (`N entry(ies) withheld by safety scan: <rule>`). The profile persona document body is scanned too; on a hit it is withheld entirely with the warning instead of being injected.
- `neutralizeInjectedText` stays as the final escaping layer.
- The existing capture/quarantine path (`scanTextForQuarantine`) keeps its behaviour; it may reuse `scanThreats` internally where it fits.

## Rejected options

- Scanning only in the `dual_mem_upsert` tool: pending apply, curation and dream proposals would bypass it.
- Blocking at injection only: unsafe content would still be persisted and synced between hosts.
- Neutralising instead of rejecting on write: a hostile instruction would remain in the user's memory and could be read back by `dual_mem_read`.

## Consequences

- Memories containing external URLs are now rejected on write; the error message names the rule so the user can remove the link or rewrite the fact.
- Hand-edited entry files that contain threats are not deleted; they are filtered from injection with a warning and remain readable for cleanup.
- Tests and fixtures that write URL-bearing memory content must be adjusted.
