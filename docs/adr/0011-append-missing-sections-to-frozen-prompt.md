# ADR-0011 — 冻结系统提示词下追加记忆段，只补缺失段

## 背景

- pi 的 `before_agent_start` 里，任一扩展返回 `{ systemPrompt }`，pi 就把这段文本存进 `systemPromptOptions.forceSystemPrompt`，此后只写 sections 的扩展到不了模型。本机至少 12 个扩展会返回，最早的排在 packages 第 6 位，ADR-0003 的 sections 注入在真实环境里因此失效。
- 提交 74f133e 的修法是读 `forceSystemPrompt`：是字符串，就把三段追加到冻结文本后面再次冻结。
- pi-pretty-task 走过同一条路（c0c13af → 790fac9 → 24bb93d）：它用裸标签 `prompt.includes("<pretty-task>")` 判断“已经注入过”，被自己提示词正文里的标签字样命中，守卫恒真，段永远不再追加。
- pi-dual-mem 的无条件追加今天安全，只因为它是本机 packages 的最后一个。同一个包被加载两次，或更早的扩展已经渲染过同样的段，就会重复注入。

## 决定

- 冻结文本是字符串时仍然追加，但只追加冻结文本里缺失的段。
- “缺失”的判据是完整渲染块：`<name>`、内容、`</name>` 三部分整体不出现在冻结文本里才算缺失。提示词正文提到 `<dual-mem-guidance>` 这样的裸标签不算已有。
- 内容为空的段不参与匹配，也不追加。
- 未冻结（`forceSystemPrompt` 为 `undefined`）时行为不变：只写 sections，交给 pi 渲染。
- 判据与输出共用同一个渲染函数：`sectionsMissingFrom(prompt, sections)` 与 `renderSectionsForPrompt(sections)` 都调用 `renderSection`，保证比较用的文本和最终写出的文本逐字一致。
- 测试落在既有的 `before_agent_start` 接缝上，三种情形：完整段已在，不追加也不重新冻结；冻结文本只含部分段，只补缺的；冻结文本只在正文里提到标签，仍然追加完整段。

## 被否决的选项

- **把 pi-dual-mem 挪到 packages 最后，保持无条件追加**：冻结者至少 12 个，顺序只对今天的安装成立；换一台机器或多装一个扩展就回到重复注入。
- **折叠之后把自己的三段从 sections 里拿掉**：只能防“更晚的扩展再折一次”，对“更早的扩展已含同样的段”无效，还会让转录里的段补丁与实际提示词不一致。
- **用裸标签判断是否已有**：pi-pretty-task 已经踩过，提示词正文里的标签字样会让守卫恒真。
- **改读 `event.systemPrompt`**（pi-pretty-task 790fac9 的写法）：pi 的 runner 里 `systemPromptOptions` 就是被原地改写的同一个对象，`event.systemPrompt` 是按它即时渲染的取值器，两种读法在同一时刻看到同一状态，换读法不解决任何已知问题。

## 后果

- 同一段内容在一轮提示词里只出现一次，不论冻结者有几个、顺序如何。
- 匹配是逐字比较：冻结文本里的段只要与当前渲染结果有一个字符不同（例如条目被改写），就被视为缺失并再追加一次；能避免的只有完全相同的重复。
- 不跨轮累积：线路探针连续两轮的系统消息长度相同（13713 字符），说明追加过的冻结文本不会带到下一轮；`/dual-mem refresh` 之后下一轮提示词就是新内容。
