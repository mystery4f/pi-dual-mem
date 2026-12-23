# ADR-0070 — The profile library is one user-persona document

## Background

ADR-0063 gave the person profile its own library with the typed entry format, and ADR-0068 made admission eager. Both kept one shape: the profile library is a list of atomic entries, each a short single-fact Markdown file. Read back into a fresh session, that list answers "what rules did the user state" but not "what kind of person is this": the entries arrive as scattered bullets with no synthesis of how the user thinks, where they get stuck, or what an agent should keep in mind when working with them.

The user asked for the profile memory to describe "我是一个什么样的人" (what kind of person I am), not a list of atomic facts. They also decided the persona document needs no human review (`这个完全 agent 自由写，我不审核`) and that the dream agent may write it too (`做梦agent 也可以写`).

## Decision

- The profile library holds ONE entry, a persona document, addressed by the fixed name `PROFILE_DOCUMENT_NAME = "user-persona"` (`src/library-descriptions.ts`). Storage stays the ordinary entry store (`src/entry-store.ts`, `src/entry-file.ts`): category `preference`, description as a one-line summary, body as the five-section Markdown document. `DEFAULT_ENTRY_BODY_LIMIT` (4,000 characters) remains the hard ceiling; the writer refuses overflow and the dream agent must compress.
- The document has five fixed sections, listed in `PROFILE_DOCUMENT_SECTIONS` and rendered by the agent in the language the user reads (Chinese for this user): 核心定位与关注领域; 思维与工作方式; 沟通与表达风格; 优势、盲区与潜在摩擦点; 给 Agent 的协作指南.
- The document is evidence-based. Only traits, preferences and behaviour patterns with explicit evidence are written; missing evidence is marked `证据不足 / 待补充` with the inference basis or example, never invented. Each section separates stated preferences (`明确表达过的偏好`) from inferred habits (`从行为中推断出的习惯`). When the material is thin or contradictory the document ends with at most five `素材/问题` lines worth补充.
- The dream prompt (`src/dream.ts`, `buildDreamInstructions`) carries a "Profile document" rule block: the fixed name, the five sections, the evidence and stated-vs-inferred rules, that every run finding new person evidence rewrites the document via `dream_propose_upsert` scope `profile` with the exact same name (update by name, never a second entry), and to mine evidence through `dream_search_captures scope=history` filtered to `kind: user` records. What happened in a session stays excluded; only what it reveals about the person belongs.
- When the profile library holds entries other than the document, the dream rule folds their facts into the document rewrite in the same bundle and stages `dream_propose_delete` for them, so the bundle transaction (`src/bundle-transaction.ts`) keeps the library at one entry atomically. There is no one-off migration script.
- Direct writes (`src/tools/upsert.ts`): `dual_mem_upsert scope=profile` must use the fixed name; any other name is refused with the teaching error `E_PROFILE_DOCUMENT_NAME` naming `user-persona`. Delete and move out of profile stay allowed so the user can clear or relocate the document.
- Review bypass for the one document entry: the user does not review the persona document, so a document write applies directly. In `src/tools/upsert.ts`, `scope=profile` with the document name treats `writePolicy.profile: "confirm"` as `auto`; `"off"` still refuses (fail closed). In dream finalization (`src/dream-tools.ts`), a bundle whose operations are all scope `profile` with this single document upsert is applied immediately through `src/bundle-transaction.ts` `applyBundleImmediately` after the normal content-safety scan and documented-duplicate validation, never staged in the review store. The write policy config keys and defaults in `src/config.ts` are unchanged.
- The injected `<dual-mem-profile>` section renders a compact document summary instead of a 200-character index line: one line per section (`summary:` line under the heading, or the first sentence, capped by `PROFILE_SUMMARY_LINE_LIMIT`) followed by `full text: dual_mem_read name="<doc name>" scope=profile`. The profile branch lives in `src/injection-budget.ts` (`renderProfileSection`, `extractProfileSectionSummaries`) and `src/injection.ts` consumes it; budget accounting counts the rendered string. The section is still omitted when the library is empty.
- The host guidance (`MEMORY_GUIDANCE` in `src/injection.ts`) says the profile library holds the single document, a direct upsert with the fixed name updates it and applies directly (unless `writePolicy.profile` is `off`), any other profile name is refused, and delete/move stay allowed. The host prompt and dream prompt share the same profile description and `PROFILE_ADMISSION_RULE`.
- This narrows ADR-0063's "profile entries keep the existing typed entry format" to ONE entry; ADR-0063's other decisions and ADR-0068's eager admission stay in force. ADR-0063 carries a pointer here.

## Rejected options

- **Keep atomic profile entries and add a summary entry.** Two shapes in one library means the summary drifts from the entries it summarizes, needs its own reconciliation rules, and still leaves the injected index as a list of fragments; the user asked for the document to be the profile.
- **Raise the body limit instead of compressing.** The 4,000-character ceiling is what keeps the doc inscribed in one prompt-readable unit and forces prioritization; raising it would let the document grow unbounded and make every profile read more expensive without fixing structure.
- **A separate document store outside the entry store.** A second store duplicates file format, provenance, change log, undo, capacity accounting, read/list tools, injection budget and dream tools for one document; the ordinary entry store already provides every one of those.
- **Stage the document in the pending panel like other profile writes.** The user explicitly declined to review it (`这个完全 agent 自由写，我不审核`), and a persona document that waits for confirmation would not reflect what the user said in the session until someone clicks. The write policy keys stay untouched; the bypass is a named exception for the one document entry, documented here, with `off` still fail-closed.
- **Keep the 200-character index line for the profile.** One line collapses the five-section structure the document exists for; per-section summary lines plus a read hint show the document's shape in the host prompt.
- **Put Chinese headings and name literals directly in source.** `npm run check:english` rejects CJK under `src`; the source keeps English constants and the dream prompt instructs the agent to render the headings in the user's language.

## Consequences

- The profile library stays at one entry; a second profile entry can only appear if someone writes the file outside the plugin. Wrong-name direct upserts are refused before touching disk.
- A profile document rewrite from a dream run or the live session applies without user confirmation, while every other profile operation keeps the policy. The user can inspect the result with `dual_mem_read`/`/dual-mem show profile` and undo or delete it.
- The pending panel never shows the persona document; its detail view still renders ordinary multi-thousand-character entries if the user opens one from elsewhere.
- The document is rewritten as a whole, so the dream agent compresses older evidence into the 4,000-character budget rather than appending.
- Existing atomic profile entries are folded into the document and deleted in the same bundle on the next dream rewrite.
- The `<dual-mem-profile>` section shows up to five summary lines (each capped at 120 characters) plus the read hint, slightly longer than the old one-line index but far more informative; injection budget accounting grows accordingly.
- The host guidance and dream prompt grow by one document rule block each; `PROFILE_ADMISSION_RULE` is unchanged.

## Acceptance

- `test/unit/profile-document.test.ts`: `<dual-mem-profile>` renders one summary line per five sections plus `full text: dual_mem_read name="user-persona" scope=profile`; a direct profile upsert with another name is refused with `E_PROFILE_DOCUMENT_NAME` naming the fixed name; a document upsert applies directly under `writePolicy.profile: "confirm"` (no pending id) and is refused under `"off"`; a 4,001-character body is refused by the existing 4,000-character limit; a dream bundle for the document name is applied directly (`Applied directly (profile document)`, `Pending proposal bundles (0)`) and never enters the review store.
- `test/unit/dream.test.ts`: the built dream instructions contain the Profile document rule block (fixed name, five sections, evidence / stated-vs-inferred rules, `kind: user` history mining, fold-and-delete for other profile entries, direct apply).
- `test/integration/injection.test.ts`: injected `dual-mem-guidance` states the profile document name and direct-apply exception; `<dual-mem-profile>` summary rendering is exercised end to end.
- `test/unit/tool.test.ts`: a profile document upsert with the default confirm policy writes directly; `writePolicy.profile: "off"` still refuses.
- `npm run check:english` passes: source constants and rules are English.
- `npm run verify` is green.
