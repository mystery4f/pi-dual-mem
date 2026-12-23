---
type: source
title: "Observation: aihead core work has no worktree flag; create a git worktree and pass --cwd"
tags:
  - aihead
  - worktree
  - dispatch
  - worker
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-aihead-core-work-has-no-worktree-flag-create-a-git-worktree
relevance: medium
observed_at: 2026-12-23T15:18:45.295Z
source_context: Dispatching aihead core work without a worktree
---

# 🔍 Observation: aihead core work has no worktree flag; create a git worktree and pass --cwd

aihead core work has no --worktree flag (options: -cwd, -harness, -model, -effort, -name, -parent, -timeout, -frozen-run-reference). The worker runs pi in the given --cwd and switches that checkout to its feature branch itself, so dispatching with the repo root as --cwd leaves the main session's directory on the worker's branch. To isolate, create a worktree first (`git worktree add .worktrees/<name> -b <branch>`) and pass `--cwd .worktrees/<name>`; remove the worktree and local branch after merging to main.

*Relevance: medium*
*Context: Dispatching aihead core work without a worktree*
*Tags: aihead worktree dispatch worker*

---
*Observed: 2026-12-23T15:18:45.295Z*
