# ADR-0071 — The injected profile section carries the full persona document

## Background

ADR-0070 made the profile library one persona document and injected a compact rendering of it into `<dual-mem-profile>`: one `summary:` line per section plus a `full text: dual_mem_read name="user-persona" scope=profile` read hint. The user asked for the injected section to hold the document body itself: five summary lines lose the wording, the evidence and the collaboration guide the document exists for, and the agent has to spend a `dual_mem_read` round trip to see what the user actually wrote about themselves. The persona document is capped at the 4,000-character entry body limit, so injecting it whole is bounded. ADR-0072 lowers the profile cap to 2,000 characters.

## Decision

- `renderProfileSection` in `src/injection-budget.ts` injects each profile entry's trimmed `body` verbatim, keeping its line structure; multiple entries are separated by one blank line. An entry with an empty or whitespace-only body falls back to `- ${indexDetail(entry, descriptionLimit)}` as before. An empty profile list still renders `""`.
- The whole rendered block passes through `neutralizeInjectedText`, unchanged.
- The per-section summary rendering is removed: `extractProfileSectionSummaries`, `ProfileSectionSummary`, `truncateSummary`, `firstSentence`, `SECTION_HEADING` and `SUMMARY_LINE` in `src/injection-budget.ts` are deleted, along with the `full text: dual_mem_read` hint line.
- `PROFILE_SUMMARY_LINE_LIMIT` (`src/library-descriptions.ts`, 120) stays: the document style still asks for a short `summary:` line under each heading. `PROFILE_DOCUMENT_STYLE_RULE` and the dream prompt's Profile document rule now say the full document is injected into the system prompt every turn, so every line spends tokens and the document stays tight within the 4,000-character budget.
- The profile section still never drops in the injection budget (only shared-domain entries drop); its size is the rendered full-document block.
- `skills/pi-dual-mem/SKILL.md` describes the profile section as injected in full into the system prompt every turn.

## Rejected options

- **Keep the five summary lines and the read hint.** That is exactly the shape the user rejected; it still hides the evidence and detail behind a read.
- **Inject full text and keep the `summary:` lines as the only content.** The document body already opens each section with its `summary:` line; stripping the rest keeps nothing the user asked to see.
- **Truncate the injected body to a character cap.** A silent cut loses later sections and contradicts the 4,000-character body budget the writer already enforces.
- **Let the profile section drop like shared domains under budget pressure.** The whole point is the persona is always visible; the document is bounded, so dropping other sections first remains the behavior.
- **Remove `PROFILE_SUMMARY_LINE_LIMIT`.** The document style rule still defines the `summary:` line budget; only its injection use disappears.

## Consequences

- `<dual-mem-profile>` grows to the document body (up to 4,000 characters) every turn; injection budget accounting counts the rendered body.
- Tests assert the full body (headings, `summary:` lines, bullets) appears in the inline block, the `full text: dual_mem_read` hint is absent, empty-body entries fall back to the index line, and `neutralizeInjectedText` still neutralizes forged tags.

## Acceptance

- `test/unit/profile-document.test.ts`: `<dual-mem-profile>` contains every line of the persona document body (including `summary:` lines and section headings) and no `full text: dual_mem_read` hint; a direct profile upsert with another name is refused with `E_PROFILE_DOCUMENT_NAME` naming the fixed name; a document upsert applies directly under `writePolicy.profile: "confirm"` (no pending id) and is refused under `"off"`; a 4,001-character body is refused by the existing 4,000-character limit; a dream bundle for the document name is applied directly (`Applied directly (profile document)`, `Pending proposal bundles (0)`) and never enters the review store.
- `test/unit/dream.test.ts`: the built dream instructions contain the Profile document rule block (fixed name, five sections under short headings, evidence rule, writing-style rule `PROFILE_DOCUMENT_STYLE_RULE`, `kind: user` history mining, fold-and-delete for other profile entries, direct apply), and both the dream instructions and the host guidance carry `PROFILE_DOCUMENT_STYLE_RULE`.
- `test/integration/injection.test.ts`: injected `dual-mem-guidance` states the profile document name and direct-apply exception; `<dual-mem-profile>` carries the full document body end to end and no read hint.
- `test/unit/memory.test.ts`: the rendered profile section keeps the body text and is omitted for legacy snapshots.
- `npm run check:english` passes: source constants and rules are English.
- `npm run verify` is green.
