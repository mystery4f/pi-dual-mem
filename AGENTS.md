# pi-dual-mem

A pi extension for dual-layer long-term memory: a global store shared across projects and a project-scoped store isolated to the current workspace.

- Internal document index, development commands and repository layout: [`docs/agent-entry.md`](docs/agent-entry.md).

## Language

- Write every string a reader can see in English: code, comments, tool names and descriptions, tool results, tool card labels and status text, command output, notifications, error messages, skill files, scripts, issues, PRs and release notes. A reader is not assumed to know Chinese.
- Chinese reaches the code only as test data: a fixture that proves non-ASCII content round-trips. Quote user data as written and never translate it.
- Before handing over a change, run `npm run check:english`: it fails on any CJK text or full-width punctuation under `src`, `skills` and `scripts`, and `npm test` runs it too.

## Naming

- Every name the plugin registers with the host carries the plugin name: one namespace per plugin, and no bare generic name.
- Tools are `dual_mem_` + verb + object, written with underscores (`dual_mem_upsert`).
- Everything else is written with hyphens: prompt sections `dual-mem-global`, `dual-mem-project`, `dual-mem-guidance`; the slash command `/dual-mem` with the subcommands `status`, `show`, `refresh`, `log`, `undo` and `confirm`.
- Before adding a name, list what the plugin already registers: tools, prompt sections, commands, settings keys, status keys and session entry types.

## Prompt injection text

- Injected prompt sections and `MEMORY_GUIDANCE` in `src/injection.ts` are product contract for every user: tool names, scopes, write rules and admission rules only; a rule about another plugin, another store or a personal working convention stays in the user's own context files.
- Rules and memories are both prompt injection, so the guidance must state that a rule already written in AGENTS.md, the system prompt, skills or agent md stays in its file — a memory copy only doubles the prompt and drifts.
- `MEMORY_GUIDANCE` sits under a hard budget (`test/integration/injection.test.ts` asserts the injected guidance is at most 2000 characters): adding a sentence means trimming another one in the same array, and the budget test must run with the change.

## Agent skills

### Issue tracker

Issues live as GitHub issues in `mystery4f/pi-dual-mem`, driven through the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles use their default label strings (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` plus `docs/adr/` at the repo root. See `docs/agents/domain.md`.


- Write an ADR for any change that makes a decision a future reader would otherwise have to reconstruct: a new module, file format or protocol, a change to write order, recovery behaviour or admission policy, or a choice between competing options.
- Put the ADR in `docs/adr/` with the next free four-digit number (`NNNN-short-title.md`) and the four sections: Background, Decision, Rejected options, Consequences. Do not rewrite earlier ADRs; supersede them by naming them in the new one.
- A bug fix that merely restores the behaviour an existing ADR already describes does not need a new ADR; cite that ADR in the issue or handoff instead.
- Record the ADR path in the issue or handoff so the reviewer can check the decision against the acceptance criteria.
### Review gate

A non-trivial change needs an independent review before it is pushed or its issue is closed. The implementer cannot self-approve.

- Give the reviewer a fresh context, the issue or ADR acceptance criteria, the diff written to a file (`.tmp/review-<id>.diff` from `git diff <base>..HEAD`; the reviewer has no shell), and the verification command.
- Use the `code-review` skill when it is available; otherwise use a read-only reviewer with no edit access.
- Require findings grouped as blocking or non-blocking, each with a file and line reference.
- Fix every blocking finding, add a regression test when the finding is behavioural, and re-run `npm run verify`.
- Record the reviewer, commit range, findings and resolution in the issue or handoff.
- A docs-only or typo-only change may skip the gate; state the reason in the commit or handoff.

## Development

- A `npm run check` failure naming files outside the change means `node_modules` is incomplete (a partial install leaves about 50 packages instead of 170+): run `git checkout -- package-lock.json && npm ci` and re-run; never chase those errors.
- The pre-commit hook runs `npm run verify` against the staged tree — about 5 seconds on Linux, 75–180 seconds on this Windows machine — so on Windows a `git commit` call needs a timeout of 300 seconds, and new files must be staged with `git add` — `git add -N` only makes them visible to `git diff`.
- Run a gate as `npm run verify > .tmp/verify.txt 2>&1; echo $?` and read the number — a `| tail`/`| head` pipeline reports the filter's exit code, not the gate's.
