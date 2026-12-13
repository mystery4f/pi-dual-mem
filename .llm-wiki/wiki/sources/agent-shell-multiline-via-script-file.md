---
type: source
title: 多行命令走脚本文件而不是套 bash -c
status: insight
created: 2026-12-13
updated: 2026-12-13
slug: agent-shell-multiline-via-script-file
---

# 多行命令走脚本文件而不是套 bash -c

**结论**：多步命令和带格式体的正文不要套在 `bash -c '…'` 里，走脚本文件或 `--body-file`。

**证据（2026-12-13，一天之内）**

- 引号解析失败 34 次，都是把 heredoc 或多行命令嵌进单引号引起的。
- 最危险的一次：`gh issue create` 的正文用 heredoc 嵌在 `bash -c '…'` 里，外层引号先闭合，正文里的反引号被当成命令执行：一个文件路径被当命令报「权限不够」，`npm run verify` 被误跑了一次。没有造成改动，也没有建出重复 issue。
- 输出过滤器关闭时，678 次 bash 调用里有 27 次输出被截断，只捞回 11 次。

**做法**

- 三步以上的操作写成 `.tmp/` 下的脚本文件，每步打印一行结论和退出码，再执行脚本文件。
- 给外部工具的长正文用工具自带的文件参数（`gh issue create --body-file`）。
- 顺序敏感的门禁逐个读退出码，不用 `a && b` 串起来。
- 注意：会话里的代码执行沙箱可能看不到刚写入的文件，刚写完的脚本要用普通 bash 跑。

相关：[[sources/obs-2026-12-13-git-push-报-tls-unexpected-eof-根因是全局-gitconfig-的-http-proxy-n]]



---
*Captured: 2026-12-13*

## Related

_Add links to related pages._
