# 记忆整理评估（memory curation evaluation）

本文说明 issue #30 的确定性评估方法：规则整理的精确率/召回率基线、holdout 与调参样本的隔离、回放夹具（replay fixtures）和刷新流程。所有评估都在本机 CI 中运行，不调用真实模型。

## 运行方法

仓库根目录执行：

```bash
npm run eval:curation
```

脚本 `scripts/eval-curation.mjs` 依次运行：

- `test/unit/curation-eval.test.ts`：在标注样本集上运行规则整理器 `analyzeUserPrompt`，统计 TP/FP/FN/TN 与 precision/recall，并检查阈值。
- `test/integration/curation-replay.test.ts`：加载 `eval/curation/replay.json`，通过假扩展执行 prompt 采集、确认/拒绝命令与落盘断言；测试配置了会抛错的假模型 provider，并断言模型调用数为 0。

可选参数：

```bash
npm run eval:curation -- --fixture eval/curation/holdout.jsonl
npm run eval:curation -- --replay eval/curation/replay.json
npm run eval:curation -- --replay-only
```

输出中的 `[curation-eval]` 行给出基线指标，`[replay-eval]` 行给出回放用例数与模型调用数。

## 基线指标与阈值

当前基线（`eval/curation/holdout.jsonl`，24 条样本）：

```
[curation-eval] samples=24 TP=12 FP=0 FN=0 TN=12 precision=1.000 recall=1.000 minPrecision=0.95 minRecall=0.8
```

测试固定的最低阈值：

- precision（精确率）≥ 0.95：真候选占全部提议的比例。
- recall（召回率）≥ 0.80：标注为正的样本中成功提议的比例。

基线是人工构造的小型标注集，只用于防止规则改动造成明显退化；100% 不等于真实对话中的生产准确率，也不能满足 `docs/scope-v2.md`「自动接受」所需的不少于 200 句真实标注集条件。不要把这条基线的通过当作启用自动写入的依据。

## 标注样本格式与隔离

`eval/curation/holdout.jsonl` 与 `eval/curation/tuning.jsonl` 每行一个 JSON 对象：

```json
{"id":"h-001","prompt":"记住，所有项目都别用 pnpm。","expected":{"scope":"global","category":"convention","content":"记住，所有项目都别用 pnpm。"}}
```

- `prompt`：用户原始输入。
- `expected`：`null` 表示不应产生候选；否则包含 `scope`（`global` / `domain`）、可选的 `domain`、`category`、`content`。测试按字段完整匹配，`scope`/`domain`/`category`/`content` 任一不符即失败。
- 当前测试固定 `activeDomains: ["frontend"]`、`definedDomains: ["frontend", "backend"]`；新增域路由样本时需同步更新这两个常量或增加独立 fixture。
- `tuning.jsonl` 只用于开发与调参，`holdout.jsonl` 只用于评估；默认测试会断言两边 prompt 互不重复，holdout 至少 20 条。
- 样本必须使用合成数据，不含真实密钥或私人信息；密钥形态样本使用无效的合成串（例如 `sk-` 加占位字符）。

## Holdout 刷新流程

- 调参只改 `tuning.jsonl`：新增线索词、作用域标记、任务词、引用/代码块/引用行、否定句、秘密形态等样本先放进 tuning，不放进 holdout。
- holdout 只运行评估，不拿它反推规则；若因规则改动导致 holdout 失败，先判断是规则退化还是标注错误，不要直接把 `expected` 改成实际输出。
- 需要升级 holdout 时，冻结旧 holdout（保留在仓库历史中作为对照），新建至少 20 条未参与调参的用户 prompt 样本，覆盖正例（global/self/shared preference/convention）与负例（问题、任务型、代码块/引用行/引用文本、密钥形态、未激活/未定义域）。
- 每次刷新后先运行 `npm run eval:curation`，把新的基线数字与阈值判定写入本文件；若调整阈值或测试常量，需在 PR/提交说明中写明原因和旧值对比。
- 真实对话样本不得直接写入仓库 fixture；如需使用真实样本，先脱敏并只保留合成化改写文本。

## 回放夹具格式

`eval/curation/replay.json` 顶层为 `schemaVersion`、`description`、`cases`。每个 case：

```json
{
  "id": "confirm-new-self-convention",
  "description": "A clear self-domain convention is queued, then promoted only after confirm.",
  "config": {},
  "seed": [],
  "steps": [
    { "type": "prompt", "text": "以后都别用 pnpm", "expect": { "queued": true } },
    { "type": "command", "args": "confirm pending-1", "expect": { "type": "info", "messageContains": ["Saved in domain self (convention)"] } }
  ],
  "expect": { "pending": 0, "entryCount": 1, "writtenContains": ["以后都别用 pnpm"] }
}
```

- `seed`：预置条目，通过 `dual_mem_upsert` 写入，重放已有条目和去重场景。
- `steps`：按顺序执行 `prompt`（模拟 `before_agent_start` 用户输入）或 `command`（`/dual-mem` 子命令）。
- step `expect`：`queued` 表示是否产生 `pi-dual-mem:candidate` 消息；`notificationContains` 为空数组时要求没有新通知；命令检查 `type` / `messageContains`。
- case `expect`：`pending` 来自 `status` 输出解析；`entryCount` 为数据目录下 `.md` 文件数；`filesContain` 检查相对路径片段；`writtenContains` 检查条目正文；`changesExists` / `changesContains` 检查 `changes.jsonl`。
- 回放测试给用户配置写入 `curate.model = { provider: "eval", id: "fake" }`，但 `createModelProvider` 的 `complete` 会抛错并计数；整个测试只发出 prompt 和命令，不触发 `session_compact`，最后断言 `modelCalls` 为空。真实模型整理仍由 `test/integration/curate-model.test.ts` 覆盖。

## 当前局限

- holdout 只有 24 条合成样本，不能证明开放输入上的准确率，也不能替代 scope v2 规定的 200 条真实标注集。
- 规则整理的中文/英文线索词、作用域标记与任务词是启发式；新增表达应先补 tuning 样本再改规则。
- 回放夹具验证的是插件内候选队列、确认/拒绝命令和普通写入路径的决定性结果，不覆盖模型 provider 的调用、模型输出校验的边界（这些在 model 单元/集成测试中）。
- 评估脚本不联网，只读取仓库内 `eval/curation` 夹具与测试临时目录，不调用真实模型。
