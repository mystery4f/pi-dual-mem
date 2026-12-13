---
type: source
title: "Observation: issue #12 的 origin 优先修复已回退，改为待记录"
tags:
  - pi-dual-mem
  - issue-12
  - revert
  - project-key
  - multi-repo
  - decision
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-issue-12-的-origin-优先修复已回退-改为待记录
relevance: high
observed_at: 2026-12-13T15:34:53.410Z
source_context: "pi-dual-mem：用户叫停 issue #12 的修复，改为记录待办"
---

# ⭐ Observation: issue #12 的 origin 优先修复已回退，改为待记录

用户 2026-12-13 明确指示（m00349）：issue #12 的 origin 优先修复不要，先记录、后续再改；给出的原因是某些场景下不同的工程属于同一个项目（多仓库同属一项目），所以多 remote 取哪个必须跟那套分组设计一起定。已 `git revert` 成提交 350d827，src/project-key.ts、test/unit/project-key.test.ts、docs/adr/0005-project-key.md 与修复前基线 92b4896 逐字节一致（`git diff --stat 92b4896..HEAD -- 这三个路径` 为空）。issue #12 已重开并留英文说明；`.pi-plugin-chain-state.md` 的 Backlog 加了一条待设计项；项目记忆里项目键那条已回退成「按 remote 名排序，多 remote 取哪个仍未定（#12）」。bug 1（undo 跨工作区）保留，修复在 cfdcfb5。CI 49128426059 在 head 845662a 上 verify (ubuntu-latest) 与 verify (windows-latest) 均 success；本地 npm run verify exit 0、106 用例。教训：用户交办的「诊断并修 bug」不等于「把所有能修的 bug 都修掉」，涉及身份或分组语义的改动要先问再动。

*Relevance: high*
*Context: pi-dual-mem：用户叫停 issue #12 的修复，改为记录待办*
*Tags: pi-dual-mem issue-12 revert project-key multi-repo decision*

---
*Observed: 2026-12-13T15:34:53.410Z*
