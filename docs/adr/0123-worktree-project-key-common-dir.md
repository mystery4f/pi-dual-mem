# ADR-0123 — Derive the fallback project key from the git common directory

## Background

`resolveProjectIdentity` derives a project key from a git remote URL when the
repository has a usable one. Otherwise it falls back to `local/<absolute root>`,
where root comes from `git rev-parse --show-toplevel` (or the real absolute cwd
outside git).

A linked worktree reports its own directory as its toplevel, so every worktree of
a remote-less repository gets a different key. Everything keyed by the project —
memory stores, capture records, pending proposals, the dream coordinator lease and
`dream.lock` — then splits per worktree, and each worktree runs its own dream.

## Decision

- When no usable remote exists, derive the fallback key from the git common
  directory instead of the toplevel: run
  `git rev-parse --path-format=absolute --git-common-dir`; when the returned
  directory is named `.git`, its parent directory is the repository root; otherwise
  the common directory is used only when it is itself a bare repository
  (`--is-bare-repository`), so a submodule admin directory or a separate git dir
  keeps the toplevel. The key stays `local/<that root>`.
- For the main checkout this resolves to the same root the toplevel gives today, so
  the main checkout's key is unchanged and existing stores need no migration.
  Linked worktrees resolve to the main checkout's root and share its key; `root` is
  the shared root too, so a dream started in a linked worktree reads the main
  checkout's working tree.
- `normalizeRemoteUrl` and the remote-derived key path are unchanged; a repository
  with a usable remote keeps its existing key.
- Outside git (no repository) the fallback stays the real absolute cwd.

## Rejected options

- **Keep the toplevel fallback and require a manual `project.key`**: puts the fix on
  every user of a local repository with worktrees; the configuration exists for
  deliberate grouping, not for a default that is wrong.
- **Add a migration that rewrites existing local keys**: the chosen derivation keeps
  the main checkout's key identical, so there is nothing to migrate.
- **Key off the worktree's git dir (`.git` file target)**: each linked worktree has
  its own administrative directory, which would keep the split.

## Consequences

- All worktrees of a remote-less repository share one project key, one coordinator
  lease and one dream lock.
- `--path-format=absolute` needs git 2.31 or newer; on older git the fallback stays
  on the toplevel path and worktrees stay split (no error surfaced).
- Subdirectory sessions resolve to the repository root through the same git call,
  as they already do through the toplevel.

## Acceptance

- Unit tests for project identity: main checkout, linked worktree, subdirectory of
  either and a bare repository's worktree resolve to one key; a repository with a
  usable remote keeps its remote-derived key; the main checkout key equals today's
  `local/<root>` value.
- `npm run verify` and `npm run check:english` stay green.
