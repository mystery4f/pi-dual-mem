# ADR-0059 — New-session memory admission for dream proposals

## Background

Dream pending proposals were arriving as session logs and work notes: across stored bundle histories, 20 of 32 upserts carried calendar dates in their fields, several began with note-taking labels such as "Record..." or "记录...", and some pasted "Evidence:" sections into content. Two global proposals carried project- and product-specific subject knowledge that belongs in self or a shared domain. The prompt already forbade changelogs and docs pointers, but its admission rule was abstract, required grounding in T0 capture evidence, and left the weak configured dream model to invent log-shaped entries. Memory is meant to hold durable knowledge a fresh session can use; session logs, notes and timelines belong in llm-wiki or another note store.

## Decision

- Restate the dream admission rule as a new-session test: propose a new entry only when reading it in a fresh session would make that session act correctly or avoid a known pitfall; session logs, work notes, timelines, changelogs and evidence narratives go to llm-wiki or another note store.
- Require timeless entry fields: no calendar dates, capture record ids, commit or issue numbers, session narration or provenance in name, description or content; provenance and capture evidence live only in the `reason` argument. Ban note-taking name labels ("Record...", "Note:", "Log:", "记录", "新增条目").
- Require a destination sweep every round over global, each active shared domain and self. Global accepts only universal durable preferences and conventions, never project-, product-, vendor- or business-line-specific subject knowledge; the model must state why a destination has no qualifying entry rather than fabricate a proposal.
- Enforce a deterministic admission gate on every memory write: `simulateBundle` for `mode: "propose"` on proposed upserts (only a pure move-target upsert — whose name, category, description and content match the existing entry deleted from another location — is exempt) and direct `dual_mem_upsert` writes. An upsert whose target location already holds an entry with the same normalized name skips admission checks on the name field only, so legacy note-labeled or dated names can be rewritten in place while the new description and content still pass every rule. Reject calendar dates in name/description/content, note-taking name labels and session-log phrasing (a line-leading evidence heading such as "证据：" or "Evidence:", plus "user confirmed", "in this session", "today") with `E_INVALID`, teachable remediation naming the `reason` argument and llm-wiki, and no staged bundle or write. Preflight/confirm of already staged pending bundles is not gated, so pending bundles remain confirmable.

## Rejected options

- **Prompt-only change**: the current weak dream model already ignored a stricter-looking admission rule and produced dated evidence narratives; without a deterministic check nothing stops the same output next round.
- **Semantic model judge inside the gate**: adds a model call per proposal, nondeterministic verdicts and new latency/credentials requirements on a path that must stay local and synchronous.
- **Gate preflight and confirm too**: would retroactively invalidate pending bundles staged before the change and break confirmations the user already sees.
- **Deterministic scope classification**: deciding whether a fact is universal, project-specific or cross-project needs semantic judgement; the gate keeps to high-precision surface rules while placement stays prompt guidance plus user review.

## Consequences

- New upserts shaped as dated notes, log-labeled names or session narratives fail fast with an explanation instead of reaching the pending panel or entry store, from both dream proposals and direct writes; timeless writes still succeed, and dated provenance remains allowed in `reason`.
- Existing pending bundles keep their confirm path, and a pure move operation (all target fields unchanged) can relocate a legacy entry whose stored content already carries a date, while a move that rewrites content, description or category passes the same admission gate as any other proposed upsert.
- Existing entries can be rewritten in place under a legacy name because the name field is exempt when the target entry exists; new entries with note-taking labels or dates remain refused, and an in-place rewrite whose description or content carries a date or session narrative is still refused.
- The gate cannot measure whether a timeless entry is genuinely useful; that quality still depends on the dream model and the user's pending review.
- Dream instructions, the `dream_propose_upsert` tool description and README document the new-session admission rule and the llm-wiki boundary.
