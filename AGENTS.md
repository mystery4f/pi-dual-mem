# pi-dual-mem

A pi extension for dual-layer long-term memory: a global store shared across projects and a project-scoped store isolated to the current workspace.

## Language

- Write every string a reader can see in English: code, comments, tool names and descriptions, tool results, tool card labels and status text, command output, notifications, error messages, skill files, scripts, issues, PRs and release notes. A reader is not assumed to know Chinese.
- Chinese reaches the code only as test data: a fixture that proves non-ASCII content round-trips. Quote user data as written and never translate it.
- Before handing over a change, run `grep -rnP '[\x{3000}-\x{303f}\x{4e00}-\x{9fff}\x{ff00}-\x{ffef}]' src skills scripts` and expect no output.

## Agent skills

### Issue tracker

Issues live as GitHub issues in `mystery4f/pi-dual-mem`, driven through the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles use their default label strings (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` plus `docs/adr/` at the repo root. See `docs/agents/domain.md`.
