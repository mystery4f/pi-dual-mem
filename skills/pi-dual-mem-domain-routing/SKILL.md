---
name: pi-dual-mem-domain-routing
description: "Choose the right pi-dual-mem library for a memory write and manage shared domains — triggers: where to save a memory, which memory domain, memory placement, domain choice, shared domain, cross-project lesson, create a domain, update a domain description, dual_mem_create_domain, dual_mem_update_domain, the fact went into AGENTS.md instead of a domain."
metadata:
  author: mystery4f
  version: "1.0"
created: 2026-12-26T01:20
updated: 2026-12-26T01:20
---
# pi-dual-mem domain routing

Before every memory write, decide which library owns the fact. A wrong library hides the fact from the projects that need it and pollutes the ones that do not.

## Ask the ownership question first

- Is the fact about the person (identity, background, language or reading constraints, personality, thinking style, communication style, strengths or weak spots, general collaboration preference)? → **profile**, the single `user-persona` document.
- Would the fact still be true in another repository? → **a shared domain**. Never self, never a project `AGENTS.md`, README or other project doc.
- Is it about this repository only (its code, paths, history, commands, release steps)? → **self** domain of this project.
- Is it a working standard that holds in every project on every machine and is not about a person? → **global**.
- Otherwise it is subject knowledge for an existing shared domain (for example `pi-plugin`, `git`, `typescript`, `code`). Use that domain when it is active in the project.

A shared domain's description is only a hint: judge by the domain name, the description and the entries already there. A vague, empty or wrong description never rules a domain out.

## Destination table

| Fact | Scope / domain | Tool |
| --- | --- | --- |
| How the user wants to be talked to or worked with | `scope: profile`, name `user-persona` | `dual_mem_upsert` |
| Repo-specific behaviour, paths, commands | `scope: domain`, omit `domain` (self) | `dual_mem_upsert` |
| Cross-repo subject knowledge with a matching active shared domain | `scope: domain`, `domain: <name>` | `dual_mem_upsert` |
| Cross-repo subject knowledge, no matching active shared domain | ask the user | create then activate a domain |
| universal non-person working standard | `scope: global` | `dual_mem_upsert` |

Never park reusable cross-project knowledge in the project's `AGENTS.md`, README, code comments or docs: those files are repository-specific and other repositories never load them.

## Shared domain lifecycle

- **Defined vs active**: a shared domain must be defined in the user config (`<agentDir>/pi-dual-mem.json`, `domains.definitions`) before use; a project activates it through `domains.active` in `<project>/.pi/pi-dual-mem.json` (or `domains.defaults` at user level, a detector, or `/dual-mem domains` for the current session). Defining a domain never activates it in any project.
- **Look first**: `dual_mem_list_domains` shows every defined domain, its description, whether it is active here, and what the tool calls suggest next.
- **Create**: `dual_mem_create_domain` with `name` and `description` writes the definition to the user config and leaves a `.bak`; it refuses a name that is already defined. Ask the user before creating a domain that no existing domain covers.
- **Update**: `dual_mem_update_domain` with `name` and `description` changes a description. It accepts a user-defined domain and a built-in one (a user definition with the same name replaces the built-in description). Unknown names are refused; create first.
- **Activate**: add the name to `domains.active` in the project's `.pi/pi-dual-mem.json`. Settings are read at session start, so a new definition or description applies after a restart or `/dual-mem refresh`.

Built-in domains: `pi-plugin`, `git`, `java`, `typescript`; they need no definition entry. Their one-line descriptions live in `src/builtin-domains.ts`.

## Examples

- "The extension failed to load because of conflict markers in an installed checkout" → `pi-plugin` (a plugin runtime fact, true in any repo).
- "This repo's dream runs use the coordinator lease under `dreams/coordinator/`" → self.
- "The user hates hedging and wants one recommendation first" → profile.
- "Worktree branches merge into main and get deleted right after" → `git`.
- "Prefer no CJK in plugin source" → `pi-plugin` or `code`, not self.

## Commands

- `/dual-mem domain new <name> "<description>"` — same write as `dual_mem_create_domain`.
- `/dual-mem domain update <name> "<description>"` — same write as `dual_mem_update_domain`.
- `/dual-mem domains` — pick active domains for this session only.
