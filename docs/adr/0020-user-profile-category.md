# ADR-0020 — 新增 user-profile 记忆分类
> 已被 ADR-0063 取代：`user-profile` 分类移除，人物画像改由独立的 profile 记忆库承载。

## 背景

记忆分类自 ADR-0002 起固定为 `preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow` 六个值。用户要求在分类里新增「用户画像」，用于存放归纳提炼后的用户画像、偏好与稳定规律：把反复观察到的偏好、习惯合并成一条画像，而不是逐条记录单次事件。仓库要求读者可见的字符串全英文（AGENTS.md "Language"），因此英文 key 取 `user-profile`。

## 决定

- `MEMORY_CATEGORIES` 末尾新增 `user-profile`，固定顺序排在 `workflow` 之后；`entry-store` 的分类排序、`entry-file` 的错误提示与工具枚举都引用同一份枚举，不再另抄一份分类清单。
- `user-profile` 与 `preference` 并存：`preference` 仍表示单条偏好，`user-profile` 专收归纳提炼后的画像条目；不限制写入的作用域，global 与 domain 都可写。
- 注入指导文本增加一条规则：写 `user-profile` 是归纳，不是流水账，按 name 更新同一条画像。
- 工具描述、卡片颜色、`import-legacy` 的合法分类、GLOSSARY 与技能说明同步列出 `user-profile`。

## 被否决的选项

- **把 `preference` 改名为 `user-profile`**：用户选择两者并存，`preference` 继续承载单条偏好。
- **限定只能写入全局库**：用户选择不加校验分支，是否写全局交给已有的 domain 路由规则判断。
- **中文分类字面量 `用户画像`**：`check:english` 会拒绝 CJK 文本，枚举值必须是英文 `user-profile`。

## 后果

- 分类枚举变为七个值；手写条目 frontmatter 的 `type` 可以写 `user-profile`，旧条目不受影响。
- 注入索引新增 `user-profile:` 分组，位置在 `workflow:` 之后。
