---
type: source
title: "Observation: pi update hard-resets a registered git package checkout (dev repo wiped)"
tags:
  - pi
  - package-manager
  - git
  - reset
  - pitfall
  - pi-dual-mem
  - workers
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-pi-update-hard-resets-a-registered-git-package-checkout-dev
relevance: high
observed_at: 2026-12-23T12:09:38.709Z
source_context: diagnosing a worker worktree reset in pi-dual-mem
---

# ⭐ 观察：pi update 会把受管的 git 包目录硬重置（开发仓库被清空）

pi 的包管理器把 git 安装的包目录当成自己的，更新时会硬重置它。本仓库的开发目录 ~/.pi/agent/git/github.com/mystery4f/pi-dual-mem 在 ~/.pi/agent/settings.json 的 `packages` 里登记为 `git:github.com/mystery4f/pi-dual-mem`，插件就是从这个开发目录加载的。机制（pi 核心 dist/core/package-manager.js）：`update()` → `updateConfiguredSources` → `updateGit`（1728 行）→ `getLocalGitUpdateTarget` → `ensureGitRef(targetDir, fetchArgs, "@{upstream}")`（1799 行）：先 `git fetch`，本地 HEAD 和目标不一致就跑 `git reset --hard @{u}`（1822 行），然后 `cleanAndInstallGitDependencies` → `git clean -fdx` + npm install。触发方式：`pi update`、`pi update --extensions`、`pi update --all`（用户确认之前跑过 `pi update --all`），或 pi-updater 扩展的 `/update` 提示；启动时没有任何东西会自动跑 update（interactive-mode.js:4099 只显示「Package Updates Available」横幅）。2026-12-23 19:54 实际发生：一个工人未提交的改动、.pi/tasks 状态、.codegraph 和 package-lock 改动全被清掉，HEAD 被挪回 origin/main；工人靠 `git reset --hard <它最后一个提交>` 恢复并重做了那一步。查过并排除的触发者：pi-agent-reload、@vanillagreen/pi-extension-manager、pi-package-manager、mystery4f/pi-extensions（都不调用 packageManager.update）。规则：有工人在受管的 git 包目录里干活时绝不跑 `pi update`；根治办法是把登记的包指向一个单独的 clone（或去掉登记），用户尚未决定。

*相关度：高*

*背景：排查 pi-dual-mem 里工人工作区被重置的原因*
*Tags: pi package-manager git reset pitfall pi-dual-mem workers*

---
*Observed: 2026-12-23T12:09:38.709Z*
