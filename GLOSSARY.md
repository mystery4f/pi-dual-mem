# GLOSSARY

pi-dual-mem 的领域词汇。一个概念一个词；`_避免_` 行列出不要再用的说法。

## 记忆条目（memory entry）

一条可长期保存的事实或约定，是记忆库的最小写入单位。条目是 Markdown 列表中的一行，格式为 `- [category] content`；替换与删除按唯一子串定位。

_避免_: 记忆项、memory item、记录。

## 记忆分类（category）

条目的类型标签，只允许六个值：`preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow`。分类写在条目行首的方括号里，注入时按这个固定顺序分组。

_避免_: 类型、type、标签。

## 全局记忆（global memory）

跨项目通用的记忆库，保存用户偏好、通用技术规范与长期事实。默认文件是 `global/MEMORY.md`。

_避免_: 用户记忆、user memory、通用库。

## 项目记忆（project memory）

只属于当前项目的记忆库，保存技术栈、目录结构、接口约定、已知 Bug 与阶段决策。默认文件是 `projects/<项目键>/MEMORY.md`。

_避免_: 工作区记忆、workspace memory、仓库库。

## 作用域（scope）

记忆条目所属的层级，只有两个值：`global` 与 `project`。`project` 永远指当前项目，不指任意其他项目。

_避免_: 层级、level、target。

## 项目键（project key）

项目的稳定身份。优先取第一个可用的 git remote，归一化为 `host/path`；没有可用 remote 时取项目根的绝对路径，前缀 `local/`。项目键编码成单级目录名后落在磁盘上。

_避免_: 项目名、仓库名、project id。

## 记忆存储（memory store）

一个作用域对应的 `MEMORY.md` 文件加它在内存中的条目列表。存储只负责读写与容量校验，不负责注入。

_避免_: 数据库、database、缓存。

## 记忆快照（memory snapshot）

会话第一次进入时从两个存储读出的注入文本，按会话冻结并持久化。同一会话的 resume、fork 与普通轮次都复用它；只有新会话或压缩后才重新生成。

_避免_: 注入缓存、prompt cache、快照缓存。

## 注入（injection）

把记忆快照放进系统提示的固定 section：`global_memory`、`project_memory`。指导文本放在 `memory_guidance`。注入只改 `systemPromptOptions.sections`，不整体替换系统提示。

_避免_: 拼提示、prompt 拼接、塞上下文。

## 记忆指导（memory guidance）

插件随系统提示注入的一段固定规则，说明什么时候保存、保存到哪个作用域、冲突时项目记忆优先，以及不要主动向用户汇报“根据记忆”。

_避免_: 记忆提示词、guidance 文案、规则块。

## 自动收集（auto-collection）

v2 起要提供的能力：插件在对话过程中自动识别值得长期保存的内容，形成候选记忆或直接写入，不依赖模型显式调用 `dual_mem_upsert`。v1 不启用，避免额外模型调用与误写；v2 设计时再定义触发时机、用户确认、去重与容量策略。

_避免_: 自动记忆、后台记忆提取、自动学习。

## 工具卡片（tool card）

`dual_mem_` 工具在对话里的行内呈现，不是独立面板。卡片首行固定展示工具名、`scope` 徽标与 `category` 徽标；默认显示摘要，展开后显示完整内容与用量（ADR-0008）。

_避免_: 工具 UI、面板、悬浮层、原始 JSON 参数块。
