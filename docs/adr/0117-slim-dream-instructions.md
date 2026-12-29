# ADR-0117 — Slim dream instructions with on-demand guides

## Background

The always-on dream instructions in `src/dream-prompt.ts` had grown to 21,453 characters. Every dream round paid that system prompt even though most rules only matter for particular proposals: the profile persona document block is relevant only when the profile is touched, work-mode feedback is optional, and many field, scope, length and withdrawal constraints are already enforced by tool schemas or runtime validation and reported by `dream_project_context`. Duplicated wording amplified the size.

## Decision

- `buildDreamInstructions()` takes no arguments, keeps a module-level cache, and stays at or below 12,000 characters (currently 11,950), including the eager profile admission rule.
- Rules that exist only to describe tool schemas, validation or limits are removed from the always-on prompt. The prompt keeps one short pointer: field and scope constraints are validated and `dream_project_context` reports the current limits. `DurableDreamRuntimeOptions` drops `descriptionLimit` and `bodyLimit`.
- The profile persona document format rules (not the eager admission rule, which stays always-on verbatim per ADR-0068 and ADR-0074) and the work-mode feedback guidance move out of the always-on prompt into `src/dream/guides.ts`, exposed as `buildDreamGuide(topic, limits)` for `profile-document` and `work-mode-feedback`.
- A read-only `dream_read_guide` tool (`dream/tool-catalog.ts`, handler in `dream/investigation.ts`) lists both topics when called without an argument, returns the requested guide, and rejects unknown topics with the available topic list. Its `topic` parameter is `Type.Optional(Type.String())` so the runtime schema accepts any string and the handler returns the available-topics error. The profile guide applies the configured body limit clamped to the 2,000-character profile document budget.
- The always-on prompt keeps the role and data boundary, the round-request rule, tool-only finish contract, admission and placement rules, curation and withdrawal rules, and a single pointer telling the agent to call `dream_read_guide` on demand.
- Repeated rules are stated once; the removal of duplicate list and framing lines is part of the size budget.
- Supersedes the always-on prompt-carriage parts of ADR-0068, ADR-0070 and ADR-0074: the profile document format/style rules those ADRs placed in the dream system prompt now live in the on-demand `profile-document` guide, while `PROFILE_ADMISSION_RULE` stays verbatim in the always-on prompt as ADR-0068 and ADR-0074 require; every other decision in those ADRs remains in force.

## Rejected options

- **Keep the profile persona rules always-on and trim only prose elsewhere**: the conditional profile and work-mode blocks are thousands of chars, so every round would still pay for rules most rounds never use.
- **Move every constraint to tool descriptions only**: tool descriptions are not guaranteed to be read before composing arguments, and a short prompt pointer plus runtime validation gives a clearer error path.
- **Keep passing limits into `buildDreamInstructions(limits)`**: limits are already reported by `dream_project_context`, and the parameter forced duplicates of schema text into the prompt; removing the parameter also removes the runtime option plumbing.

## Consequences

- Dream prompt is 44.3% smaller (21,453 → 11,950 characters) and no longer duplicates validation/schema text.
- Profile-heavy or work-mode-feedback runs spend one extra read-only tool call to load the guide.
- `dream_read_guide` is registered as the 22nd dream tool; tool count and prompt tests are updated in `test/unit/dream.test.ts` and `test/unit/dream-tools.test.ts`.
- `buildDreamGuide` owns the profile-document and work-mode-feedback text; future edits to those rules go there rather than `src/dream-prompt.ts`.
