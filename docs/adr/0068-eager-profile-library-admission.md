# ADR-0068 — Eager profile library admission

## Background

The profile library is nearly empty. Measured on 2026-12-23: 42 distinct preference-like user statements in one week of captures, 1 entry in the profile library. The dream agent proposes almost nothing for profile, and the live session rarely writes there either.

The cause is the wording, not the write policy. `PROFILE_LIBRARY_DESCRIPTION` (`src/library-descriptions.ts`) said "durable facts about the person chatting with the model: preferences, habits and stable patterns, never logs of single events". It is shared by the host guidance (`src/injection.ts`) and the dream prompt (`src/dream.ts`), and the host guidance added "a distillation, not a log: merge repeated observations of the person's preferences and habits into profile entries", while the dream prompt's placement line carried a second copy of the same description. Read together, "never logs of single events", "merge repeated observations" and "distillation" told the model to wait for repetition, so a statement that appeared once never qualified. Proposals that are never made never reach the pending panel, so `writePolicy.profile: "confirm"` is not part of the cause.

## Decision

- The profile description becomes "who the user is and how the user wants things done", with the kinds spelled out: preferences, habits, working style, likes and dislikes, instructions about how work should be done, language and reading constraints, how the user wants to be talked to. "Durable facts" and "stable patterns" are dropped because both words imply waiting.
- A new shared constant `PROFILE_ADMISSION_RULE` (`src/library-descriptions.ts`) is injected verbatim into both the host guidance (`src/injection.ts`, `MEMORY_GUIDANCE`) and the dream instructions (`src/dream.ts`, admission rules). It states: admission is eager, a statement of any of those kinds is a profile candidate the first time it appears, however small or casual it looks; do not wait for it to repeat, because a fresh session that reads the preference already acts on it, so it passes the new-session test at first sight; a later repetition only sharpens the existing entry by name; what never enters profile is what happened in a session (a bug fixed, a commit, a measurement, a task status); state the rule about the person, never a narration of what the user said; write profile entries in the language the user reads (Chinese for this user).
- The line between profile and non-memory is drawn by the kind of fact (how the user wants things done and who the user is, versus what happened in a session), never by a count of occurrences, so the text cannot be read as "wait for the third time".
- The dream placement line uses the shared constant instead of a duplicated description, and says profile is proposed "under the eager profile admission rule". The existing "in the language the next session reads" line stays as it is; the profile-specific language rule lives in the shared constant.
- The write policy stays `confirm`: every profile proposal still lands in the pending panel, which is what keeps eager admission honest.
- The `<dual-mem-profile>` section is unchanged: `src/injection.ts` omits the section when the library holds nothing and renders no verdict text, so nothing in the injection reads as "empty".

## Rejected options

- Keep "wait for repeated observations" (the ADR-0020 wording, carried into ADR-0063). It lost because a single statement already changes what a fresh session should do ("reply in Chinese", "ask before killing my apps"), repetition inside one week of captures is rare (42 statements, few of them repeat), and the pending panel already reviews every entry. The waiting rule bought review time nobody needed and cost the facts. The log risk it guarded against is now excluded directly by the session-events sentence instead of by a repetition count.
- Set `writePolicy.profile` to `auto` so more entries land. Out of scope and the wrong lever: the user keeps the confirm gate, and eager admission without review would be the actual risk.
- Change only the dream prompt and leave the host guidance alone. The host guidance is what the live session reads before `dual_mem_upsert`, it carried the "distillation, not a log" sentence that was half the problem, and two independently worded texts drift apart again.
- Keep a Chinese and an English variant of the rule. `npm run check:english` rejects CJK under `src`, so the rule stays English and names the user's language as a runtime instruction.

## Consequences

- More profile proposals per dream run and more profile writes from the live session, each one a pending item: the user reviews more in the pending panel. Accepted as the price of eager admission; the gate itself is unchanged.
- The dream prompt grows by one admission bullet and the host guidance by the same text once, in exchange for a single shared rule instead of two paraphrases.
- A repeated preference must update the existing entry by name (the host guidance says so) rather than open a duplicate, so growth comes from breadth, not from copies.
- "Chinese for this user" is the one user-specific phrase in a shared constant. It is accepted for now; serving another user would need a setting key, which is a new key and therefore outside this ADR.
- ADR-0020 and ADR-0063 keep their historical wording; ADR-0063 carries a pointer to this ADR.

## Acceptance

- `test/unit/dream.test.ts`: the built dream instructions contain `PROFILE_ADMISSION_RULE`, the "the profile library holds …" placement sentence, "is a profile candidate the first time it appears", "Do not wait for it to repeat", "What never enters profile is what happened in a session" and "in the language the user reads", and no longer contain "never logs of single events", "distillation" or "durable facts about the person"; `MEMORY_GUIDANCE` from `src/injection.ts` passes the same checks, so host guidance and dream prompt agree.
- `test/integration/injection.test.ts`: the injected `dual-mem-guidance` section contains `PROFILE_ADMISSION_RULE` and not "never logs of single events".
- `npm run check:english` passes: the admission rule is English in source.
- A repository grep for "never logs of single events", "distillation, not a log" and "durable facts about the person" returns hits only in superseded ADR bodies.
- `npm run verify` is green.
