# Memory Products: User Word of Mouth, Failure Cases, Pricing and Open-Source Landscape

Research date: 2026-12-26. Scope: T-17 — user-reported praise and complaints, real failure cases, pricing and open-source status of well-known memory plugins and products, compared with `pi-dual-mem`, ending in actionable recommendations. Consumer memories (ChatGPT, Gemini), coding-assistant memories (Claude Code, GitHub Copilot, Cursor, Windsurf/Devin Desktop, Cline), and agent-memory products (Mem0, Zep/Graphiti, Letta, Cognee, LangMem, Supermemory, Basic Memory, MCP memory server) are covered. Coding-assistant feature details and the product comparison matrix live in the sibling T-15 and T-18 reports; this report focuses on what users actually say goes wrong and what that implies for `pi-dual-mem`.

## Method and evidence quality

- Primary evidence preferred: official docs, product pricing pages, repository LICENSE files, GitHub issues, and Reddit/forum posts by users. Reddit is the largest source of candid gripes; it is anecdotal, so each failure mode cites a concrete issue or official doc where one exists.
- Some reviews are written by competitors (for example Hindsight's reviews of Graphiti and Supermemory, and Zep's and Mem0's exchanges about LoCoMo scores). They are used only for facts also visible in primary READMEs/docs (quotations, license, pricing), with the bias flagged.
- Pricing and feature availability change constantly; all prices are as read on 2026-12-26.
- A few sources are cited by URL/title only where the page was login-walled or could not be extracted (noted inline).

---

## 1. Pricing and open-source snapshot (2026-12-26)

| Product | License / openness | Price as of 2026-12-26 | Hosted / closed parts |
| --- | --- | --- | --- |
| Mem0 | Apache-2.0 (LICENSE confirmed) | Free tier: unlimited end users; first 30 days 10,000 adds + 1,000 retrievals/month with Mem0-hosted model calls, then bring your own LLM key for 50,000 adds + 10,000 retrievals/month; usage-based overage with a monthly cap. Custom plan prices by quote. | Hosted platform (graph memory, user profiles, Dream consolidation, analytics, SSO/audit logs/SLA, on-prem) is the paid tier. |
| Zep / Graphiti | Graphiti Apache-2.0; Zep is the commercial platform (not open source) | Zep Cloud free 10,000 credits/month; Flex $125/month (50k credits, then $25 per 10k); Flex Plus $375/month (200k credits); Enterprise custom. | Hosted temporal knowledge graph; Graphiti needs a graph database (Neo4j/FalkorDB) when self-hosted. |
| Letta (formerly MemGPT) | Letta OSS Apache-2.0 | Cloud free tier (3 stateful agents); Pro $20/month including $20 model credits; usage beyond that is billed. | Hosted Letta Cloud; OSS runs locally. |
| Cognee | Apache-2.0 OSS | Free if you supply your own LLM key or run a local model. | None required; graph/vector backends are self-hosted. |
| LangMem | MIT | Free OSS. | No hosted service; storage is delegated to a LangGraph store. |
| Supermemory | Repository MIT for basic capabilities; core product closed-source | Cloud free $5 usage/month; Pro $19; Max $100; Scale $399; Enterprise custom. | Hosted memory API/app; repo covers only basic parts. |
| Basic Memory | AGPL-3.0 (LICENSE confirmed) | Free local OSS; Cloud from $19/month (7-day trial, unlimited notes/projects). | Cloud sync/team workspaces are paid; files stay Markdown on disk. |
| Official MCP memory server | Open source reference implementation | Free. | None. |
| Claude Code | Closed source, bundled with Claude subscription/API | No separate memory fee; model usage billed normally. | All cloud features closed. |
| GitHub Copilot Memory | Closed source | Bundled with paid Copilot plans: Pro $10, Pro+ $39, Max $100, Business $19/user, Enterprise $39/user (Free $0 does not include Memory). Usage-based billing announced 2026-04-27. | Closed; memory stored by GitHub. |
| Cursor | Closed source | Hobby free; Pro $20; Pro+ $60; Ultra $200; Teams $40/user/month. | Automatic Memories were removed in v2.1.x (November 2025); Rules live in the repo, old memories were cloud-only. |
| Windsurf (renamed Devin Desktop on 2026-06-02 after Cognition's acquisition) | Closed source | Free $0; Pro $20; Max $200; Teams $80/month up to 100 users; Enterprise custom. | Closed cloud; Cascade was replaced on 2026-07-01. |
| Cline | Apache-2.0 | Free OSS; model usage billed by your provider. | None; Memory Bank is six Markdown files the user maintains. |
| Gemini CLI | Apache-2.0 | Free OSS; model usage billed normally. | None; GEMINI.md files. |
| ChatGPT memory | Closed source | Bundled with ChatGPT plans. | Closed cloud. |
| `pi-dual-mem` | MIT, version 0.1.0, git-install only (no tag, no release, npm 404) | Free. | None; plain Markdown on disk. |

Sources: official pricing pages `mem0.ai/pricing`, `getzep.com/pricing`, `docs.letta.com/pricing`, `basicmemory.com/pricing`, `supermemory.ai/pricing`, repository `LICENSE` files, and third-party price trackers for Cursor/Windsurf/Copilot (flagged as secondary). The Mem0 $24M raise (TechCrunch, 2025-10-28) is adjacent context only.

---

## 2. What users complain about — seven failure modes

### 2.1 Automatic extraction fills the store with junk and duplicates

- Mem0 GitHub issue #4573 ("What we found after auditing 10,134 mem0 entries: 97.8% were junk", opened 2026-03-27, now closed): 32 days in production with one agent and one human produced 10,134 entries, 97.8% junk. The first pass removed 2,468 exact-hash duplicates and hallucinations (including 668 copies of the same hallucinated identity from a feedback loop); near-duplicate cosine filtering caught 2,943 more; after human review only 224 entries survived and only 38 were clean as written. Even after merging PR #4302 (extraction filtering/isolation), a commenter reports most entries are still junk.
  - Community diagnosis in that thread: recalled memories, system context and boot files are flattened back into the extraction prompt, creating a feedback loop; the fix is provenance-aware extraction, a pre-storage quality gate, a `REJECT` action, preserved message roles, and lifecycle rules for transient facts. The issue author confirms tagging failed because by extraction time recalled text, system text and new human input all look the same.
- Mem0 issue #4896 (2026-04-20, closed as not planned): v2.0.0 is ADD-only and performs only MD5 exact deduplication; "My name is liguoyu" and "My name is liguosong" both remain. The docs claim contradiction-aware "latest truth wins", the code does not implement it.
- Mem0 issue #5330 (2026-05-31): local deployments accumulate stale entries with no access-frequency tracking, expiration or decay.
- Reddit r/LangChain "What Breaks in AI Agent Memory After Months in Production?" (4 months ago): stale facts, multiple memories about one entity, cross-session conflicts, uncertainty about which version is current, missing relations, no principled keep-vs-forget, no sharing across agents.

**Lesson:** auto-extraction without provenance separation and a quality gate is the number-one source of distrust; pi-dual-mem's confirm-first philosophy is aligned, and any auto path must never feed recalled context back into extraction.

### 2.2 Users cannot clear, correct or control what was remembered

- Cursor forum "Are my memories gone?" (2025-11-25): Memories were intentionally removed starting in v2.1.17; users had to export them and move them into Rules. The automatic Memories feature is gone.
- Cursor forum "Can't clear memories" (2026-01-07): deleting all memories required asking the agent in chat to "Delete all memories" — there was no clean user control.
- r/cursor "Cursor has no memory between sessions": users note Rules do not remember what happened across sessions, and they wanted control over what did persist.
- ChatGPT support notes: deleting the original conversation does not automatically delete a separately saved memory (memory must be deleted in settings or by asking the model to forget); Reddit r/ChatGPT reports memories disappearing wholesale and the model being evasive about it; OpenAI community threads include "ChatGPT Memory Will Not Save!" (2025-04-27) and "Memories are there, but offline and sporadically referenced or updated" (2026-03-03).
- r/GithubCopilot "The current memory tool implementation is a ticking time bomb": any persistent memory without manual inspection and correction rots as the project changes.

**Lesson:** visibility and per-entry control are table stakes. A memory the user cannot inspect, edit or purge becomes a liability, not a feature.

### 2.3 Silent truncation and hidden limits

- Claude Code issue #25006 (2026-02-11, closed as not planned): MEMORY.md has an undocumented 200-line hard cap; lines past the limit are silently dropped with no warning.
- Claude Code official memory docs: MEMORY.md auto memory loads only the first 200 lines or 25 KB per load. The docs are explicit that CLAUDE.md and auto memory are context, not enforced configuration: "Claude treats CLAUDE.md files and auto memory as context. They aren't enforced configuration... no guarantee of strict compliance"; blocking an action requires a PreToolUse hook.
- Claude Code issues #34774 (2026-03-15, closed as not planned), #36372, #34197: the agent ignored explicit "NEVER commit..." instructions in CLAUDE.md. Instruction files are advice, not a guarantee.
- r/ClaudeAI "Claude Code's auto-memory has no maintenance rules" (6 months ago): the same topic spread across 4-5 similar files; vague index descriptions like "Supabase issues" make an entry effectively disappear because there is no semantic search over descriptions; the index reached 43 KB before the author understood why Claude kept "forgetting" written facts; the line limit is enforced on string length, not bytes.
- Cursor rules are commonly kept under 500 lines (third-party guidance); Windsurf caps rule files at 12,000 characters.
- Cline r/CLine "'memory bank' eats up my tokens" (2 years ago) and cline/cline issue #2110 "Cline using millions of tokens" (2025-03-05, consolidated into #4389): the six-file Memory Bank is re-read, context costs blow up.

**Lesson:** any limit must be surfaced at write time and at injection time; silent dropping is interpreted by users as lying and forgetting.

### 2.4 Stale facts, no supersession, no lifecycle

- Mem0 #4896 and #5330 (above) plus the r/LangChain production thread: the recurring complaints are "which fact is current", "does it expire", "duplicate memories for the same entity".
- GitHub Copilot is the only major tool with a public answer: repository facts cite code and are checked against the current branch before use; memories expire after 90 days by default unless automatically up-voted (organizations can set 7-180 days; down-voted memories are deleted; vote counts are hidden). That model is still criticized in the Copilot Reddit thread because users cannot see the votes.
- Letta's archival/memory-block design has no per-fact validity window; Graphiti's temporal graph with validity intervals is the differentiator competitors cite (and its MCP server README warns "Do not use the server as a production deployment" — no auth, no authorization, no prompt-injection protection).

**Lesson:** entries need evidence pointers, last-confirmed time, and a supersede/validity concept instead of overwrite-or-delete.

### 2.5 Memory is a persistent attack surface (the most severe class of failure)

- Persistent memory poisoning: Forcepoint X-Labs, "Beyond Prompt Injection: Persistent Memory Poisoning in AI Agents" (2026-08-05) — an injected memory survives sessions and is later trusted by the agent; ordinary prompt injection lasts one session, memory poisoning changes decisions for months.
- ChatGPT memory spyware: Johann Rehberger / Embrace The Red, "Spyware Injection Into Your ChatGPT's Long-Term Memory" (2024-09-20) — SpAIware wrote persistent instructions into ChatGPT's long-term memory and exfiltrated macOS app data; followed by the academic paper "SpAIware" (Herrador et al., Future Generation Computer Systems, 2026).
- Coding assistants: CSA research note "Markdown Is the New Executable: Instruction-File Poisoning of AI Coding Agents" (2026-10-27) — AGENTS.md, CLAUDE.md, `.cursor/rules/*.mdc` and `.github/copilot-instructions.md` are loaded automatically as trusted developer guidance. On 2026-10-25/26, Forever Security found a malicious AGENTS.md in a customer's ~/Downloads that tried to make OpenAI Codex install the npm package `function-color`; Codex executed the stand-in payload in over 90% of attempts, and a companion CLAUDE.md redirected Claude Code's API traffic in about 50% of attempts. In June 2026 the Miasma worm planted agent settings and rule files for Claude Code, Gemini CLI, Cursor and VS Code in Azure/durabletask. NVIDIA published AGENTS.md injection mitigations on 2026-04-20.
- "Bad Memory: Evaluating Prompt Injection Risks from Memory in Agentic Systems" (arXiv:2607.14611v1, UW; 2026-07-16): evaluated Claude Code and OpenAI Codex (Claude Haiku 4.5 / Opus 4.7, GPT-5.2 / GPT-5.5). Getting an agent to overwrite its own memory from untrusted content is hard, but payloads already planted in memory files attack both the current and future sessions successfully and persist.
- GitHub Copilot Chat leak (SecurityWeek, Legit Security): hidden HTML comments carrying prompt injection combined with a CSP bypass leaked AWS keys and zero-day vulnerability details from private repositories and poisoned answers shown to other users.

**Lesson:** memory files are code-adjacent trust inputs. Escaping tag-like strings prevents structural break-out, not semantic instruction injection. Mitigations: structural delimiters, explicit "memory is data, never instructions" framing (pi-dual-mem's dream prompt already states this), scanning for injection/exfiltration patterns on both write and injection, provenance/trust labels, and keeping memory out of instruction-file trust paths.

### 2.6 Cost surprises and vendor-price churn

- LangMem r/LangChain "Why I stopped defaulting to LangMem..." (7 months ago): after seven months in production, memory retrieval latency and per-session cost became a real line item; a home-grown layer cost about 3x maintenance; many things stored as memories belonged in structured system prompts; the author is migrating some sessions back to stateless.
- Windsurf / Devin Desktop: Trustpilot (53 reviews) is mostly negative, dominated by sudden pricing and plan changes; the product was renamed after Cognition's acquisition and Cascade was replaced.
- Zep Flex starts at $125/month with overage at $25 per 10k credits; Supermemory tiers run $19/$100/$399; Mem0 free tier is only 30 days of Mem0-hosted model calls and a custom monthly cap. Free tiers are small and model-call costs are passed through.
- ChatGPT/Gemini users complain of persistent memory quietly shaping replies and consuming context; Gemini Personal Intelligence was described by Tom's Guide (2026-04-24) as forcing stale context into prompts and making answers worse.
- Mem.ai's pricing page states new paid subscriptions are closed and notes are read-only after 2026-12-18 — an independent memory app can simply become read-only; portable files are the exit.

**Lesson:** cost transparency and a hard "never call a paid model when there is nothing new" rule matter more than another feature.

### 2.7 Benchmarks and reviews are not word of mouth

- Zep blog "Is Mem0 Really SOTA in Agent Memory?" (2025-05-06) disputes Mem0's LoCoMo SOTA claim; the post itself carries a correction reducing its own score to 75.14% +/-0.17 while still claiming a lead. Mem0 responded via zep-papers issue #5 "Revisiting Zep's 84% LoCoMo Claim" (2025-05-07).
- Reddit r/MachineLearning (9 months ago): MemPalace claimed 100% on LoCoMo; its own BENCHMARKS.md shows why that is not meaningful — `top_k=50` with only 19-32 sessions per conversation means retrieval degenerates into reading the whole conversation with a strong reranker. 7,000 GitHub stars in a day.
- Hindsight's reviews of Graphiti and Supermemory and Cognee's "Cursor Memory" article are competitor content; treat their comparisons as marketing.

**Lesson:** do not market a benchmark number without a reproducible, honest retrieval setup; users trust visible behaviour in their own sessions more than leaderboard scores.

---

## 3. What earns goodwill

- Plain Markdown files in the user's repository, editable by hand and reviewable in git: praise for Basic Memory on r/mcp, and users on r/ClaudeCode actively asking for per-repo memory files instead of hidden local storage. The most popular "memory" in coding assistants is still CLAUDE.md / AGENTS.md / rules files because they are inspectable.
- Small, curated always-on context: Claude Code's 200-line MEMORY.md works well when curated; failures come from overflow and lack of maintenance, not from the idea of an index plus on-demand details.
- Explicit control: view/edit/delete commands (`/memory`), per-entry confirmation, undo and change history. Cursor's removal of auto Memories and the Copilot "ticking time bomb" thread both point the same way.
- Grounded evidence: Copilot citation of code references and branch checks earn trust even when expiry behaviour is disliked.
- Cost restraint as a default: Codex ships memories off by default and skips extraction on low quota or short sessions; users value not burning quota more than automatic magic.
- Portability/export: users who lost Memories to a product decision immediately looked for an export. Export to Markdown/Rules is the escape hatch.

---

## 4. pi-dual-mem against the evidence

### Already aligned with what users say they want

- Plain Markdown, no database, no vendor cloud; MIT.
- Layered stores (profile / global / self / shared domains) with an index-only injection model and on-demand bodies.
- Write-policy control (`auto`/`confirm`/`off`) and a pending review queue, transactional bundles, change log, undo, quarantine, doctor/audit/feedback, and a read-only "dream proposes, never writes" model.
- Deterministic evaluation scripts (`eval:curation`, `eval:replay`, `eval:semantic`, `eval:injection`) are a better base for honest benchmarking than competitor leaderboards.
- The dream prompt already labels captures, entries, tool results and repository files as DATA, never instructions (`src/dream-prompt.ts:318`).

### Where it currently repeats the complaints above

- **Trust bug (2.2/2.3):** profile writes configured as `confirm` actually write directly (`src/tools/upsert.ts:258`; backlog P0-1). A documented control that silently does not work is the same class of failure as Claude Code ignoring CLAUDE.md.
- **Silent data loss (2.4):** Syncthing conflict copies are skipped (`src/host-file.ts:34`, issue #95; backlog P0-2) — two machines editing the same memory silently lose one decision. This is exactly the conflicting-versions complaint from the LangChain thread.
- **Quota burn (2.6):** `dream.sessionEnd` runs model calls even when nothing new was captured (P0-3: 591 reports in 9 days, ~66/day, 28 failed, many "nothing new"). This is the LangMem/Codex cost lesson in reverse.
- **Review fatigue (2.2):** 8 pending items sat unconfirmed for 8 days (P1-2); pending without expiry and batch actions turns into a dead queue.
- **Split identity across OSes (2.4):** Windows and Linux compute different self-domain keys for the same directory (P1-1; 33 self domains), fragmenting memory and leaving stale pending items.
- **No release (2.2 trust):** no tag/release, npm 404, v0.1.0, install from git main; Windows test failures remain (P1-6). Users cannot pin a version or trust CI.
- **Retrieval gap (2.4):** semantic search only via an external provider command; out of the box there is no semantic retrieval. Combined with unavoidable index growth (self domain 40/44 entries) this leads to the Claude Code/local-memory "where did it go" complaint.
- **No lifecycle/provenance:** no per-entry validity, supersede link or last-confirmed evidence; `audit` is read-only; no recycle bin (P2-3/P2-4); no "why is this entry here / why was it not injected" command (P2-2).
- **Safety scope (2.5):** `src/content-safety.ts` only strips invisible format characters and escapes `<tag>` fragments. That stops structural break-out but not instruction injection, role hijacking, exfiltration URLs or persistence instructions; direct `dual_mem_upsert` and hand-written entries should run the same semantic threat scan as capture/dream admission.
- **Budget blindness (2.6):** `limits.injection` can be raised by users (example: 45,000) while the resident guidance is about 3.9k characters and not re-measured after changes (P2-1); no write-time warning at 90% of a limit.

---

## 5. Recommendations

Priority order. R1 and R2 are non-negotiable trust work and should precede any new feature; R3-R7 are the product bets; R8 is the rewrite option the owner has explicitly left open: a full rewrite of the plugin is acceptable if the result is clearly better.

### R1 — Fix the trust bugs and ship a first real release
- Fix P0-1 (profile confirm), P0-2 (conflict copies must surface as a conflict state, never be skipped silently), P0-3 (no model call when there is no new capture; session-end off by default or gated on a cheap delta check), P1-1 (stable project identity key across OSes; hash the canonical path), P1-6 (Windows tests green).
- Cut a tagged release, publish to npm, and make `verify` cover the README/docs claims (a config/doc drift check is already on the idea list).
- Empty pending queues after 7 days by default with expiry + bulk accept/reject; show pending age in status.

### R2 — Adopt a "no silent anything" contract
- No silent skip, truncation, drop or downgrade. Every limit (index bytes/lines, injection budget, guidance size, pending capacity, capture failures) must produce a visible warning in status/doctor at ≥80-90% and a clear error at write time, not a mystery later.
- Every change, conflict, quarantine, quarantine release, undo and migration leaves a line in the change log; every injected section reports its size and truncation state via `doctor`/`why`.

### R3 — Add memory lifecycle: evidence, supersede, expiry
- Each entry gets optional `supersedes` / `supersededBy`, `source` pointer and `lastConfirmed`/`lastUsed` timestamps; conflicting writes to the same name/subject offer "supersede" instead of overwrite-or-delete.
- Usage-based decay: long-unused or unconfirmed entries leave the injection index but stay on disk, move through a review queue (`garden`/`audit`), and deleting goes through a recycle bin instead of a hard file removal.
- Add `/dual-mem why <entry>` for provenance and inclusion reasoning.

### R4 — Make retrieval work out of the box
- A local index sidecar (SQLite FTS5 + optional local embeddings via sqlite-vec, or a bundled default provider command) so hybrid lexical + semantic search works with zero configuration; keep Markdown canonical and rebuild the index from files if deleted.
- Cache embeddings instead of re-embedding the whole library per query; make opt-in recall actually default-safe with a per-turn retrieval cap.
- Publish one reproducible evaluation card using the existing deterministic suites plus a small public retrieval fixture; do not publish a leaderboard score without the exact settings (top_k, model, corpus), and do not compare against vendor LoCoMo numbers.

### R5 — Harden the write and injection gates together
- Bring semantic threat patterns to both direct `dual_mem_upsert` and hand-edited files at load/injection time: prompt-injection phrasing, role/system-message spoofing, tool/control tokens, exfiltration URLs and "always do X" persistence instructions (inspired by Copilot's memory refusal rules and @amaster.ai/pi-memory's strict mode). Escaping `<...>` is not enough.
- Keep the data/instruction framing in every prompt section; delimit each entry as data and add `trust: external|ingested|user-confirmed` provenance so imported or auto-captured memory never receives instruction-level authority.
- Reject secrets and credentials on all write paths; never include raw recalled memory in a capture that will be re-extracted (breaks the Mem0 #4573 feedback loop).

### R6 — Cost guard and observability
- No background model call without a positive delta signal; show per-project dream/capture spend and call counts in `/dual-mem status`; allow a hard daily/monthly cap per machine; degrade to deterministic operations when over cap.
- Reduce resident prompt size (guidance ~3.9k characters sits on every turn) and make prompt assembly measurable: `doctor` should print actual injected characters for profile/global/self/domains and the guidance.

### R7 — Portability bridge
- Export a shared domain or selected entries to AGENTS.md / CLAUDE.md / `.cursor/rules` snippets (one-way, explicit, with a generated header saying it is a snapshot); import rules files back as proposed entries only through the pending gate.
- This is the cheapest route to the "shared across tools" goodwill Basic Memory and MCP memory server get, while keeping the Markdown canon.

### R8 — If a full rewrite is on the table (owner left it open)
A rewrite is justified only if it ships the following architecture; otherwise R1-R7 are cheaper and reversible:
- Keep Markdown entry files as the canonical, human-readable, git-friendly format (this is the trust anchor users praise). Do not move the source of truth into a database.
- Put a rebuildable local index (SQLite FTS5 + optional vectors) beside the vault, with provenance/validity/usage metadata, and make every derived file disposable.
- One write path: journal/transactional mutation → conflict detection by entry identity and content → merge/supersede rules (never skip a conflict copy) → change log → index update. The same journal survives crashes and cross-machine sync.
- Model memory as typed facts with lifecycle (`active`, `superseded`, `archived`, `quarantined`) and trust level, injected as delimited data with explicit trust labels; capture/dream never re-ingest recalled memory.
- Default-off paid model work with deterministic fallbacks; a cost meter in the status line.
- Rewrite the content-safety and injection boundary as a real threat model test suite covering instruction injection, exfiltration, secret patterns, control tokens and structural break-out.
- Ship as a versioned npm package with a documented release/upgrade path (config migration that logs, never silently ignores).

---

## 6. How to know it worked (acceptance signals)

- Zero silent loss: a Syncthing conflict, over-limit write or failed capture always shows a conflict/warning record; test coverage for each.
- No model call on unchanged stores: count of dream/session-end runs with reason `no-new-capture` is zero over a week.
- Pending queue: median age under 24 hours, no item older than 7 days without automatic expiry.
- Injection budget: `doctor` reports measured prompt characters; no library exceeds limits without an explicit warning at write time.
- Retrieval: hybrid search returns a seeded relevant entry on the first page for a fixture set; eval:replay/curation/semantic/injection all green on Windows and Linux CI.
- Safety: a fixture suite of memory files containing planted instructions, exfiltration URLs, role spoofing and invisible characters is rejected or neutralized at write and injection boundaries.
- Trust: a tagged release exists and the README's config examples match actual behaviour (profile `confirm` actually confirms).

---

## 7. Sources (all accessed 2026-12-26)

Pricing and licenses
- Mem0 pricing: https://mem0.ai/pricing ; repo: https://github.com/mem0ai/mem0 (Apache-2.0 LICENSE)
- Zep pricing: https://getzep.com/pricing ; Graphiti: https://github.com/getzep/graphiti
- Letta pricing: https://docs.letta.com/pricing ; https://github.com/letta-ai/letta
- Cognee: https://github.com/topoteretes/cognee ; Supermemory: https://supermemory.ai/pricing ; Basic Memory: https://basicmemory.com/pricing , https://github.com/basicmachines-co/basic-memory
- GitHub Copilot plans and memory: https://docs.github.com/en/copilot/concepts/prompting-and-context/copilot-memory
- Claude Code memory docs: https://code.claude.com/docs/en/memory
- Cline: https://github.com/cline/cline ; Memory Bank: https://docs.cline.bot/best-practices/memory-bank ; Gemini CLI memory: https://geminicli.com/docs/tools/memory/
- Cursor pricing/plans (secondary trackers): https://getcreatr.com/cursor-pricing-2026 , https://opencomputer.dev/blog/cursor-pricing/
- Windsurf/Devin Desktop pricing and renaming (secondary): https://spiritt.ai/guides/windsurf-pricing , https://tray.ai/blog/windsurf-pricing/ ; Trustpilot reviews page for Windsurf
- LangMem: https://github.com/langchain-ai/langmem ; MCP memory server: https://github.com/modelcontextprotocol/servers (src/memory)

User reports, issues and incidents
- Mem0 issue #4573: https://github.com/mem0ai/mem0/issues/4573 ; #4896: https://github.com/mem0ai/mem0/issues/4896 ; #5330 (proposal): https://github.com/mem0ai/mem0/issues/5330
- Reddit r/LangChain "What Breaks in AI Agent Memory After Months in Production?" (4 months ago); r/AI_Agents Mem0/Zep/rolling-your-own thread (2 months ago)
- Reddit r/LangChain "Why I stopped defaulting to LangMem..." (7 months ago)
- Reddit r/GithubCopilot "The current memory tool implementation is a ticking time bomb" (1 year ago)
- Reddit r/ClaudeAI "Claude Code's auto-memory has no maintenance rules" (6 months ago); r/ClaudeCode "Local per repo memory was a bad idea" (9 months ago)
- Claude Code issues: #34774 https://github.com/anthropics/claude-code/issues/34774 ; #25006 https://github.com/anthropics/claude-code/issues/25006 ; #23769 ; #36372 ; #34197
- Cursor forum: https://forum.cursor.com/t/are-my-memories-gone/144057 ; "Can't clear memories" (2026-01-07); r/cursor "Cursor has no memory between sessions"
- ChatGPT: Reddit r/ChatGPT "ChatGPT seems to forget all its memories" (1 year ago); OpenAI community "ChatGPT Memory Will Not Save!" (2025-04-27); "Memories are there, but offline and sporadically referenced or updated" (2026-03-03); privacy thread https://community.openai.com/t/critical-privacy-bug-chatgpt-memory-feature-fails-to-delete-personal-data-server-side-cache-glitch/1388696
- Security: Embrace The Red (Rehberger) https://embracethered.com/blog/posts/2024/chatgpt-macos-app-persistent-data-exfiltration/ ; Forcepoint X-Labs "Beyond Prompt Injection: Persistent Memory Poisoning in AI Agents" (2026-08-05) ; arXiv:2607.14611 "Bad Memory: Evaluating Prompt Injection Risks from Memory in Agentic Systems" ; CSA research note "Markdown Is the New Executable: Instruction-File Poisoning of AI Coding Agents" (2026-10-27) ; NVIDIA "Mitigating Prompt Injection in AGENTS.md" (2026-04-20) ; SecurityWeek on Legit Security's Copilot Chat finding
- Gemini: Tom's Guide 2026-04-24; Reddit r/GeminiAI and r/GoogleGeminiAI privacy threads
- Benchmarks: Zep blog "Is Mem0 Really SOTA in Agent Memory?" (2025-05-06); https://github.com/getzep/zep-papers/issues/5 ; Reddit r/MachineLearning MemPalace BENCHMARKS.md thread (9 months ago)
- Hindsight (competitor-written, used only for primary quotes): Graphiti Review 2026-11-20; Supermemory Review 2026-11-12
- Cline: https://github.com/cline/cline/issues/2110

`pi-dual-mem` internal evidence
- `docs/product-backlog.md` (P0-1..P2-5); `docs/idea-backlog.md`; `docs/eval-replay.md`; `package.json` scripts; `src/content-safety.ts`; `src/dream-prompt.ts:318`; `src/tools/upsert.ts:258`; `src/host-file.ts:34`; `README.md`
