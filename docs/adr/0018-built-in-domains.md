# ADR-0018 — 内置域与自动激活（`pi-plugin`）

## 背景

v3 的共享域靠项目 `.pi/pi-dual-mem.json` 的 `domains` 声明激活。2026-12-15 实查本机：`~/.pi/agent/pi-dual-mem.json` 已定义 `pi-plugin`，`domains/shared/pi-plugin/entries` 已有条目，但没有任何项目写 `domains`，`activeDomains` 恒为空，`pi-plugin` 一次都没被注入。

用户要求：`pi-plugin` 是内置共享域，「不用配置，就存在」，识别方式由我定。

插件开发只发生在两类位置：

- pi 包仓库：仓库根 `package.json` 的 `pi` 清单声明资源字段（`extensions` / `skills` / `prompts` / `themes`，即 pi 自己的 `hasManifestResourceFields` 判据）。本机 17 个插件仓库全中；107 个非插件仓库根只有一个命中（`walmart/crawl`），它本身带 `pi.skills`，是真命中。
- pi home（`~/.pi`）：配置、提示词、技能与 agent 意图所在；`~/.pi` 本身不是仓库也没有 `pi` 清单，只能靠位置识别。

## 决定

- 内置定义：`src/builtin-domains.ts` 的 `BUILT_IN_DOMAINS` 随插件发布 `pi-plugin` 及其英文说明。`loadConfig` 先铺内置定义，再用用户的 `domainDefinitions` 覆盖同名项。纯函数 `resolveConfig` 不碰内置定义，原有空定义断言继续成立。
- 识别规则（`detectBuiltInDomains`，同步读盘）：
  - 从 cwd 向上找第一个含 `.git` 的目录作仓库根（没有 `.git` 时取 cwd），读仓库根的 `package.json`；`pi` 是对象且任一资源字段是字符串数组 → 激活，原因 `package.json pi manifest`。
  - cwd 在 pi home 内 → 激活，原因 `pi home`。home 取 `agentDir` 的上一级，且只有该级目录名为 `.pi`（`CONFIG_DIR_NAME`）时才认，避免测试或非常规布局的 `<tmp>/agent` 误触发。
- 激活：自动激活的域去重后追加在显式列表（项目 `domains` 或 `defaultDomains`）末尾，不改变显式项顺序。不加关闭开关。
- 展示：`DualMemConfig.detectedDomains` 记 `name` 与 `reason`；`/dual-mem status` 在域行标 `(auto: <reason>)`。
- 空域：激活但为空的共享域只出现在 `Active domains` 索引，不产生 `## domain` 条目块（修正 v3 实现与 scope-v3 的不一致）。库目录缺失时读为空库，首次写入才建目录；自动激活不建空目录。
- 用户自定义域仍只靠显式激活；内置域名单不扩。

## 被否决的选项

- **在 `loadConfig` 里认路径名硬编码激活**（如 cwd 含 `pi-dual-mem`）：目录改名或换仓库即失效，也与仓库内容无关。
- **自动激活时顺手建域目录**：`~/.pi` 里每个会话都会命中，会造出大量空目录。
- **`autoDomains` 开关**：用户要的就是零配置；多一个键只多一处能配错的地方。
- **以 `.pi/` 目录存在为信号**：工作区里的 `.pi/` 是项目配置，不是插件仓库（本仓自己就有）。

## 后果

- 在 pi 插件仓库或 `~/.pi` 里开会话，零配置就注入 `pi-plugin` 索引；`/dual-mem status` 显示 `Domain pi-plugin (auto: package.json pi manifest)`。
- 非插件仓库与普通临时目录不激活。
- 注入预算截断按现有顺序丢尾部，自动激活的域排在显式域之后，先被截。
- 测试：`test/unit/builtin-domains.test.ts`、`test/unit/config.test.ts`、`test/integration/injection.test.ts`、`test/integration/command.test.ts`、`test/unit/entry-store.test.ts`。
