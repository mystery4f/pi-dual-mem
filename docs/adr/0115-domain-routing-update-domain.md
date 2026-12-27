# ADR-0115 — Domain routing guidance and dual_mem_update_domain

## Background

Memory writes were being placed by the repository they were learned in rather than by the subject they describe: cross-project lessons landed in a project's `self` domain or in project docs, where other repositories could never see them. The built-in domain descriptions (ADR-0053) existed but were treated as a filter in the wrong direction, and there was no way to fix a wrong or vague shared-domain description after creation: `dual_mem_create_domain` refuses an existing name.

## Decision

- The routing rule is the ownership question first: a fact that would still be true in another repository belongs to a shared domain, never `self` or a project doc (`AGENTS.md`, README, comments); a fact about the person belongs to the profile; a repo-only fact belongs to `self`; a universal non-person working standard belongs to `global`.
- A shared domain's description is a hint only: placement is judged by the domain name, its description and the existing entries, and a vague, empty or wrong description never rules a domain out. The built-in domain descriptions were tightened to state their boundaries, and the guidance now names `pi-plugin` startup-failure facts as a shared-domain example.
- Add `dual_mem_update_domain(name, description)`: it changes a user-defined or built-in domain's description in `<agentDir>/pi-dual-mem.json`; a user definition with the same name replaces the built-in one; unknown names are refused (create first). `/dual-mem domain update <name> "<description>"` shares the same `updateDomainDefinition` path as `/dual-mem domain new`.
- Ship the `pi-dual-mem-domain-routing` skill with the ownership question, destination table and shared-domain lifecycle (`list → create/update → activate`), and point the main skill at it.

## Rejected options

- **Force cross-project facts into `self` and mirror them into project docs**: the project doc is not loaded by other repositories, so the fact stays invisible where it is needed.
- **Require a new domain instead of updating an existing bad description**: the name and subject are right; only the sentence is wrong, and forcing a rename loses existing entries.
- **Treat the description as the only lookup key**: descriptions drift; the name and existing entries carry equal weight and the guidance says so.

## Consequences

- Cross-project lessons are routed to active shared domains by subject; the profile, `self` and `global` stay distinct.
- Built-in domain descriptions are overridable by a user definition without code changes.
- Domain definitions and descriptions are read at session start; a new or changed domain applies after `/dual-mem refresh` or a restart.
- Tests: `test/unit/domain-tool.test.ts`, `test/unit/builtin-domains.test.ts`, `test/unit/config.test.ts`, `test/integration/command.test.ts`.
