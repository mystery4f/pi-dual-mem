---
type: source
title: "Observation: ADR-0067 拒绝反馈注入 dream prompt 的设计与派工（issue #92）"
tags:
  - dream
  - rejection-feedback
  - adr
  - issue-92
  - pi-dual-mem
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-adr-0067-拒绝反馈注入-dream-prompt-的设计与派工-issue-92
relevance: high
observed_at: 2026-12-23T12:30:35.611Z
source_context: 设计拒绝反馈注入 dream prompt 方案并派工
---

# ⭐ Observation: ADR-0067 拒绝反馈注入 dream prompt 的设计与派工（issue #92）

用户问：在 pending 面板拒绝 dream 提案并填了原因，dream agent 下次运行一定看得到吗？源码结论（src/dream.ts:629、src/dream-tools.ts:539-548、src/review-store.ts:1050）：备注只通过 dream_list_candidates 这个可选工具调用进入模型视野，prompt 本身不注入；硬保证只有 signature 碰撞检查（dream.ts:2128 rejected-collision）。用户（m01119）授权自行设计、开票、开工。

决策（ADR-0067，docs/adr/0067-rejection-feedback-in-dream-prompt.md，随分支 feat/rejection-feedback-prompt 提交）：buildDreamPrompt 在 <run-header> 后追加 <rejection-feedback> 数据块，最多 10 条、每条一行（outcome/code/单行 note/紧凑 operations），DREAM_REJECTION_FEEDBACK_MAX_CHARS=1200，超预算先丢最旧，单行过长跳过；不放 signature 与时间戳。instructions "Memory admission" 段加一行说明它是 DATA 不是证据。dream_list_candidates 输出不变。ADR-0061「投诉不进 prompt」只针对 work-mode 投诉，不受影响。否决：只改说明行（无可观测变化）；提高 160 字 note 上限（改 review-store 边界，另行处理）；放进 run-header 或 round-request；当指令注入。

执行：issue #92 已开（gh，经代理）。工人 t166（aihead core work，magpie/group/deepseek-flash-ha）在 ../pi-dual-mem-wt-rejection 开工，简报 .tmp/issue92-brief.md，完成后 hc send t14n。待办 todo #3。

*Relevance: high*
*Context: 设计拒绝反馈注入 dream prompt 方案并派工*
*Tags: dream rejection-feedback adr issue-92 pi-dual-mem*

---
*Observed: 2026-12-23T12:30:35.611Z*
