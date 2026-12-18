---
type: source
title: git push 失败：gh credential helper 指向旧 mise 路径
status: insight
category: devops
created: 2026-12-18
updated: 2026-12-18
slug: git-push-gh-credential-helper-stale-path
---

# git push 失败：gh credential helper 指向旧 mise 路径

本机全局 git 配置的 `credential.https://github.com.helper` 与 `credential.https://gist.github.com.helper` 仍指向旧的绝对路径 `.../mise/installs/gh/2.106.1/gh_2.106.1_linux_amd64/bin/gh`；当前 `command -v gh` 是 `.../gh/latest/gh_2.107.0_linux_amd64/bin/gh`。未修复时每次 `git push` 都会报 `没有那个文件或目录` / `could not read Username for 'https://github.com'`。

验证过的临时绕过：`GH=$(command -v gh); HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 git -c credential.helper= -c credential.helper="!$GH auth git-credential" push -q origin main`。直接 `git push` 偶发 `TLS connect error: unexpected eof`，带上显式代理环境变量后成功；会话中另有 gh GraphQL TLS handshake timeout 与 30 秒命令超时。根治需要把全局 helper 改为当前 gh 路径或 `!/usr/bin/env gh auth git-credential`（尚未改，等用户确认）。相关旧页：[[sources/obs-2026-12-13-git-push-报-tls-unexpected-eof-根因是全局-gitconfig-的-http-proxy-n]]。

*Category: devops*

---
*Captured: 2026-12-18*

## Related

_Add links to related pages._
