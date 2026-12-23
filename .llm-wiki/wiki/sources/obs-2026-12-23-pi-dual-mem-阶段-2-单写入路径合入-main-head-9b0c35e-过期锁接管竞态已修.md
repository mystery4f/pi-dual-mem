---
type: source
title: "Observation: pi-dual-mem 阶段 2 单写入路径合入 main（HEAD 9b0c35e），过期锁接管竞态已修"
tags:
  - pi-dual-mem
  - phase-2
  - file-lock
  - atomicWrite
  - owner-token
  - review
  - merged
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-pi-dual-mem-阶段-2-单写入路径合入-main-head-9b0c35e-过期锁接管竞态已修
relevance: high
observed_at: 2026-12-23T12:15:39.662Z
source_context: 验收 pi-dual-mem 阶段 2 交付
---

# ⭐ Observation: pi-dual-mem 阶段 2 单写入路径合入 main（HEAD 9b0c35e），过期锁接管竞态已修

pi-dual-mem 阶段 2「单写入路径」已合入 main 并推送（HEAD 9b0c35e，6 个提交：ae4ea8d ADR-0065、ee3f7bb atomicWrite + 四处原地写入、1ec9547 全部手写覆盖写改走 atomicWrite、d852f0c 持有者令牌 + 心跳 + 核对令牌释放、526e478 中英文持久化文档、9b0c35e 过期锁接管修复）。流程：第一个工人 t15d 完成实现后被 pi update 清过一次工作区（见另一条观察），自己恢复并重做完；交付由第二个工人 t163（herdr-core run，模型 magpie group/deepseek-flash-ha）做：独立 verify → 双轴评审 → 修 BLOCKING → verify → push。评审发现 1 个 BLOCKING：两个等待者同时判定同一个锁过期，都去 rm，第二个 rm 把第一个等待者刚建好的新锁删了，两个都进了临界区，违反规格 2.4「等待者只能接管 mtime 早于过期窗口的锁」。修法 src/file-lock.ts reclaimStaleLock：先把过期锁 rename 到隔离名（`.stale-<pid>-<uuid>`），rename 失败说明别人已处理就返回 false；rename 成功后再 stat 隔离文件核对 mtime，没过期（说明持有者刚心跳过）就 restoreQuarantinedLock 放回去，真过期才删；+4 个回归测试。主会话复跑 npm run verify exit 0：108 文件 / 1078 通过 / 1 跳过。5 个非阻塞项留档 .tmp/phase2-review.md（dream.ts 按 ADR 保留；dream-nightly.test.ts 的 withFileLock 超时测试放错位置且重复；atomicWrite 的 mkdir 没用 retryTransientFs；domain-detectors.ts 的 writeFileSync 不在本阶段范围）。遗留：开发目录仍是 pi 受管 git 包，pi update 还会清它；待用户决定是否把登记指向单独 clone。

*Relevance: high*
*Context: 验收 pi-dual-mem 阶段 2 交付*
*Tags: pi-dual-mem phase-2 file-lock atomicWrite owner-token review merged*

---
*Observed: 2026-12-23T12:15:39.662Z*
