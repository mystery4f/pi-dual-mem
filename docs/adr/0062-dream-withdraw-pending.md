# ADR-0062 — Dream withdrawal of pending proposals and documented-fact admission

## Background

A dream-proposed pending bundle (for example `bundle-25a6cf0c` in `kf-erp-pdb`) can become unnecessary after the host agent writes the same fact into repository docs or the LLM wiki. The user then rejects it, but user rejection records a negative-example signature that later dream rounds avoid, even though the proposal was valid when it was made; documentation simply superseded it. Dream also had no way to cancel a staged bundle before `dream_finish_dream` or withdraw a persisted pending bundle from an earlier round, and no deterministic check stopped a new memory from duplicating repository documentation.

## Decision

- Add a distinct terminal status `withdrawn` to `ReviewItem` (`ReviewStatus`) and `ReviewDecisionOutcome`, recorded with actor `by: "dream"`. Withdrawn items move to review history with `decision.outcome: "withdrawn"` (optional `note` records why). They are excluded from `recentRejections()` and the rejection-feedback fingerprints, so a documented-later proposal never pollutes the negative-example pool.
- Add `ReviewStore.withdrawPending(projectKey, id, options)` and `withdrawBundle(options, id)` in `src/bundle-transaction.ts`. Only a pending item whose `source.kind` is `"dream"` may be withdrawn; heuristic, model, legacy and user items return `E_INVALID`, and non-pending or already-decided items return `E_STALE`. `recordDecision` enforces the same actor and source checks.
- Bundle atomicity: withdrawal always applies to the whole bundle. A persisted pending bundle is marked `status: "withdrawn"` in `BundleStore` and its canonical review decision is written in one `bundles.lock` → `reviews.lock` critical section, matching confirm/reject lock ordering. Concurrent confirm/reject and withdraw therefore have exactly one winner; the loser receives a deterministic `E_STALE`. A withdrawn bundle remains as audit state, is never confirmable or re-proposable as the same signature, and cannot be half-withdrawn.
- Add `dream_withdraw_proposal` to the dream proposal tools. With `bundle=<name>` it drops that whole staged bundle from run state before finish and writes nothing. With `id=<pending bundle id>` it calls the persisted withdrawal path; optional `reason` becomes the decision note. Staged bundles exist only in the run's in-memory group map, so dropping them leaves no review record; the tool refuses after the run finished.
- Documented-fact rule: repository docs (`README*.md`, `AGENTS.md`, `docs/**/*.md`) and the LLM wiki are the canonical home for documented facts. A fact already stated in docs or the wiki must not be kept or created as memory; memory is justified only when docs and the wiki do not contain it.
- Deterministic docs duplicate gate: a new module scans project docs (same safe path scope as `dream_search_docs`: project-root `README*.md`, `AGENTS.md`, `docs/**/*.md`, symlink escapes refused) and compares token overlap of proposed upsert fields against document chunks. Dream staging, validation and finish refuse documented duplicates with actionable errors naming the doc path/line and `dream_withdraw_proposal`; direct `dual_mem_upsert` refuses them with an admission error. Existing pending bundles stay confirmable (no retroactive gate, per ADR-0059). Dream instructions tell the model to search docs before proposing, and to withdraw staged or pending bundles once a docs/wiki capture or operator statement shows the fact is documented.
- State machine for `ReviewItem`: `pending` → `applied` | `rejected` | `refused` | `withdrawn`; all four terminal states are immutable, and `withdrawn` is only reachable from a pending dream item. `ProposalBundle.status` is `pending` | `refused` | `withdrawn` plus archived confirmed bundles.

## Rejected options

- **Delete the bundle file instead of marking it**: loses the audit trail and cannot distinguish a documented-later proposal from a refused one; the review history is the place that difference matters.
- **Reuse `rejected` or `refused`**: both feed negative-example fingerprints and imply the proposal was wrong when made; the user explicitly asked to keep withdrawal separate.
- **Support only ephemeral staged withdrawal**: does not cover the real case where the host agent writes docs/wiki after an earlier round already persisted the pending bundle.
- **One tool per operation or partial bundle withdrawal**: a bundle is confirmed as a whole, so withdrawal must drop the whole bundle to avoid half-states.
- **Read the wiki from the duplicate gate**: the LLM wiki vault may live outside the project root and is not a project-doc scope; the gate stays deterministic on readable project docs, and the prompt handles wiki evidence.

## Consequences

- A dream agent can cancel staged work before finish and retract persisted pending bundles from earlier rounds after docs or wiki documentation exists, without creating rejection fingerprints.
- User rejection and policy refusal remain separate outcomes; the pending panel renders `withdrawn` history state and blocks confirm/reject on it.
- Documented duplicates in project docs fail fast on dream staging/validation/finish and direct upserts with the matching doc path and line; unrelated memories still pass.
- **Known limits**: the dream tools cannot read LLM wiki content (`dream_search_docs`/`dream_read_doc` cover repository docs only), and T0 tool-call captures expose only tool name, outcome and path, never content. Wiki documentation is therefore inferred from capture paths, operator statements or repository docs that quote it, not verified by reading the wiki vault.
- The docs duplicate gate is token-overlap based on project docs; very short or heavily paraphrased entries may pass, while a proposal that closely reuses documented wording is refused. Existing pending bundles remain confirmable or rejectable by the user, and withdrawing a bundle never undoes anything already applied (applied bundles are archived and not withdrawable).
