# ADR-0074 — Profile admission scope, injected path and direct file edits

## Background

The eager profile admission rule admitted any preference, habit or instruction, including operational rules naming tools, commands, paths and workflows that belong to shared domains, global memory or repository docs. The profile persona document was injected without telling the agent where it lives, and the guidance routed every memory edit through `dual_mem_*` tools.

## Decision

- Profile holds only who the user is and how to talk and work with the user: identity and background, language and reading constraints, personality, thinking style, communication style, strengths and weak spots, general collaboration preferences. Operational instructions naming tools, commands, file paths, step sequences or workflows belong to a shared domain, global or repository docs and never enter profile; project facts belong to self or a shared domain; session events never enter profile.
- The persona document is written from the assistant's first-person perspective describing the user (for example "my user is ...", "he ...", "she ...", "they ..."), never in the user's own voice ("I am ...", "I prefer ..."). The rule lives in `PROFILE_DOCUMENT_STYLE_RULE` and in the skill, README and this ADR.
- `<dual-mem-profile>` starts with `path: <path relative to the data directory>`, computed dynamically from the resolved profile store directory and the configured data directory (normally `profile/entries/user-persona.md`), followed by the document body.
- Guidance allows ordinary file tools to read and edit that profile document directly by that path; every other memory entry still requires `dual_mem_*` tools and the data-directory hand-edit prohibition keeps its profile exception.
- Snapshot timing: `before_agent_start` compares the profile document file's mtime and size with the previous turn; when changed, the snapshot refreshes without double-counting usage so the next turn injects the edited document. A file that does not exist yet is tracked by an absent stamp and refreshes when created.
- `dual_mem_upsert scope=profile` keeps its API behavior for dream bundles and programmatic writes; guidance only steers agents to direct file edits.

## Consequences

- `PROFILE_LIBRARY_DESCRIPTION`, `PROFILE_ADMISSION_RULE`, `MEMORY_GUIDANCE`, the dream prompt, `skills/pi-dual-mem/SKILL.md` and `README.md` carry the narrowed profile scope and assistant-perspective rule.
- The injected profile block costs one extra `path:` line per turn and never hard-codes an absolute path.
- Tests cover the injected path line, mtime/size refresh on the next turn, assistant-perspective wording in prompt guidance and profile admission copy.
