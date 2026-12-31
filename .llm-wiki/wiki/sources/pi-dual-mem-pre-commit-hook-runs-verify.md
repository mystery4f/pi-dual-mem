---
type: source
title: pi-dual-mem pre-commit hook 跑全套 verify，commit 要给足超时
status: insight
category: devops
created: 2026-12-31
updated: 2026-12-31
slug: pi-dual-mem-pre-commit-hook-runs-verify
---

# pi-dual-mem pre-commit hook 跑全套 verify，commit 要给足超时

pi-dual-mem 仓库的 `.githooks/pre-commit`（由 `npm ci` 的 `prepare` 脚本 `git config core.hooksPath .githooks` 安装）在提交前对暂存树跑 `npm run verify`，耗时随平台差一个数量级：Linux 上约 5 秒，这台 Windows 机器实测 78–90 秒、最高 180 秒。

后果：默认 60 秒超时的 bash 调 `git commit` 会被杀（`Command timed out after 60 seconds`）。所以 Windows 上 `git commit` 的 bash 调用要给 `timeout: 300` 以上（`AGENTS.md:59` 的 180 秒只是下限，实测能顶到 180）。

另一个坑：用 `git add -N <file>` 只是为了 `git diff` 能看到新文件，它不算真正暂存，直接 `git commit` 会报 `no changes added to commit`——先 `git add <files>` 再 commit。

验证：`git push` 后 `git --no-pager status -sb` 无 ahead 即成功。

*Category: devops*

---
*Captured: 2026-12-31*

## Related

_Add links to related pages._
