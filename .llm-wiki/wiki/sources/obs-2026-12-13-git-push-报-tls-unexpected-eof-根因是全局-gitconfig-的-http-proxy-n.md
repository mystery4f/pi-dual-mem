---
type: source
title: "Observation: git push 报 TLS unexpected eof：根因是全局 gitconfig 的 http.proxy，NO_PROXY='*' 直连绕过"
tags:
  - git
  - proxy
  - network
  - pi-dual-mem
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-git-push-报-tls-unexpected-eof-根因是全局-gitconfig-的-http-proxy-n
relevance: medium
observed_at: 2026-12-13T12:20:51.255Z
source_context: "推送 pi-dual-mem 的两个本地提交并确认 CI（todo #15）"
---

# 🔍 Observation: git push 报 TLS unexpected eof：根因是全局 gitconfig 的 http.proxy，NO_PROXY='*' 直连绕过

pi-dual-mem 的两个提交（68c3826、ceef092）推送连续失败 6 次，报 `TLS connect error: error:0A000126:SSL routines::unexpected eof while reading`，直连与显式走 http://127.0.0.1:7890 都一样。根因：`~/.gitconfig` 里有 `http.proxy http://127.0.0.1:7890` 和 `https.proxy http://127.0.0.1:7890`，所有 git 的 HTTPS 都走这个代理；FlClash 进程在、7890 端口在监听，但它的出口当时不通（`curl -x http://127.0.0.1:7890 https://github.com/` 报同一个 TLS 错误）。而直连是通的：`curl --noproxy '*'` 到 github.com 200；带 `NO_PROXY='*'` 的 `git ls-remote` 成功，不带就失败。所以之前以为的「直连也不通」是假象——命令没带 NO_PROXY，仍然走了代理。绕法：`NO_PROXY='*' no_proxy='*' git push -q`，一次成功；没有改用户的全局 gitconfig。排查顺序：先 `git config --show-origin --get-regexp '^https?\.'` 看 http.proxy，再用 `NO_PROXY='*'` 重跑同一条命令对比。这条是单机单次的网络状态，不进记忆库，只记案例。另：`gh` 不读 gitconfig 的代理，只读环境变量，所以 `gh issue view`、`gh run view` 一直能用。

*Relevance: medium*
*Context: 推送 pi-dual-mem 的两个本地提交并确认 CI（todo #15）*
*Tags: git proxy network pi-dual-mem*

---
*Observed: 2026-12-13T12:20:51.255Z*
