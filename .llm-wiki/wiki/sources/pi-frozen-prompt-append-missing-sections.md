---
type: source
title: pi 冻结提示词下追加段的做法与等价读法
status: insight
created: 2026-12-13
updated: 2026-12-13
slug: pi-frozen-prompt-append-missing-sections
---

# pi 冻结提示词下追加段的做法与等价读法

**结论**：pi 扩展往系统提示词加段，默认写 `sections`；发现本轮提示词已被冻结时，把自己的段追加到冻结文本上再返回 `{ systemPrompt }`。追加前只补缺的段，比对用完整渲染块，不用裸标签。

**要点**

- 两种读法等价：读 `event.systemPromptOptions.forceSystemPrompt`（pi-dual-mem，提交 `74f133e`）和读 `event.systemPrompt`（pi-pretty-task，提交 `790fac9`）在同一时刻看到同一状态，因为执行器给每个处理函数的是同一个 `currentOptions` 对象，`event.systemPrompt` 是按它即时渲染的取值器。pi-pretty-task 的 ADR 一度把前一种写成「用户侧看不到」，对 pi-dual-mem 不成立：真实会话里九条规则可见，线路探针两轮都有。
- 只补缺的段（pi-dual-mem ADR-0011）：按 `<段名>` 换行内容换行 `</段名>` 的完整块判断缺失，冻结文本里只是提到段名不算存在。
- 裸标签守卫会误判（pi-pretty-task `24bb93d`）：守卫 `prompt.includes("<pretty-task>")` 被它自己项目 AGENTS.md 里的一句正文命中，段永不追加。守卫判据必须是完整段。
- 未冻结时不要返回 `{ systemPrompt }`，否则等于自己把提示词冻结，之后的段变化都进不去。

相关：[[syntheses/pi-冻结提示词总图谁冻结谁丢段怎么修怎么测]]、[[sources/obs-2026-12-13-pi-pretty-task-790fac9-线路验收通过-两种冻结提示词读法等价]]、[[sources/obs-2026-12-13-pi-dual-mem-adr-0011-冻结提示词只补缺失段-按完整段匹配]]



---
*Captured: 2026-12-13*

## Related

_Add links to related pages._
