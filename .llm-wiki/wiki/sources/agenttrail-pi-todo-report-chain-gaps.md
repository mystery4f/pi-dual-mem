---
type: source
title: Agenttrail todo 上报链路的两处缺口与 reload 缓存坑
status: insight
category: bugfix
created: 2026-12-30
updated: 2026-12-30
slug: agenttrail-pi-todo-report-chain-gaps
---

# Agenttrail todo 上报链路的两处缺口与 reload 缓存坑

## 现象
pi 的 `todo` 工具列表在 Agenttrail Map 上不显示。

## 根因（三处）
1. 客户端 `~/.pi/agent/npm/node_modules/agenttrail-pi/index.js` 的 `todos()` 只读 `result.details.todos` 并取 `text/content/title`；实际装的 `@juicesharp/rpiv-todo` 返回 `details.tasks`，字段是 `subject`。→ 打补丁 `details.todos ?? details.tasks`、`?? t?.subject`。
2. Agenttrail 服务器（npx agenttrail，缓存在 `AppData/Local/npm-cache/_npx/.../agenttrail/bin/agenttrail.mjs`）的 `handleHookEvent` 没有 `TodoUpdate` 分支（`else return false`），且 `lib/tasks.mjs` 的 `TODO_TOOL` 正则只认 `TodoWrite|todo_write|write_todos`，不认 pi 的 `todo`。→ 补 `import { taskList }` + `else if (kind === 'TodoUpdate') commitTaskEffect(run, { replace: taskList(ev.todos || []) }, Date.now())`。
3. 修完客户端后 `/reload` 不生效：pi 的扩展加载走 `jiti.import` → 原生 ESM import，Node 按 URL 缓存模块，`moduleCache:false` 拦不住。必须完全重启 pi 进程。

## 验证
- `curl POST /hook {hook_event_name:'TodoUpdate', todos:[...]}` → `/world` 的 `runs[].todos` 正确出现。
- 重启 pi 后调用一次 todo 工具（update），`/world` 立即有 3 条 todos。

## 注意
- `TodoUpdate` 只在 `tool_execution_end` 时发，不是 session 启动时发；重启后要碰一次 todo 工具 Map 才有列表。
- 服务器和客户端的补丁都在 node_modules / npx 缓存里，npm 升级会覆盖。

*Category: bugfix*

---
*Captured: 2026-12-30*

## Related

_Add links to related pages._
