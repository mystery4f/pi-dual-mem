# 记忆回放效果评估（#38）

这个评估脚本把同一组固定回放任务分别跑在「注入记忆」和「关闭记忆」两种模式下，衡量记忆是否真的改善回答。它把当前记忆存储冻结到临时快照，在隔离目录中运行任务并写出报告，不会改动真实记忆条目。

## 运行方法

仓库根目录执行：

```bash
npm run eval:replay
```

默认使用 `eval/replay/tasks.json`、当前工作目录作为项目根、`<agentDir>/dual-mem` 作为数据目录，报告写到 `<dataDir>/dreams/replay-<YYYY-MM-DD>.md`。需要模型时传：

```bash
npm run eval:replay -- --project-root /path/to/project --model provider/id --thinking low
```

常用参数：

- `--tasks <file>`：换一份任务夹具。
- `--data-dir <dir>`：换记忆数据目录。
- `--source-agent-dir <dir>`：提供 Pi 配置（认证、模型表）的 agent 目录，默认 `~/.pi/agent`。
- `--model <pattern>`、`--thinking <level>`：传给 Pi 的模型参数。
- `--runner <path>`：用 JSON 假 runner 代替 `pi`，用于测试和冒烟，不发起模型调用。
- `--out <file.md>`：指定报告路径；落在记忆存储内部的路径会被拒绝。
- `--timeout <ms>`：单次运行超时，默认 180000。

## 快照冻结与复用

快照只复制源数据目录中的 `global/entries`、`domains`，以及所有主机的 `provenance-*.json` 和 `usage-*.json` 文件（跳过 `.sync-conflict-*`），不复制 captures、provisional/dream 产物、报告等状态。每次运行把快照恢复到全新的临时数据目录，再通过手工来源（`source: confirm`）写入该任务的 seed。两种模式的写入策略都是 `off`；`off` 运行完全不加载扩展。

```bash
# 只打印冻结快照的 manifest。
npm run eval:replay -- --snapshot-only --save-snapshot .tmp/replay-snapshot

# 用同一份快照再次评估。
npm run eval:replay -- --snapshot .tmp/replay-snapshot --out .tmp/replay-report.md
```

`--snapshot <dir>` 和 `--save-snapshot <dir>` 不能同时使用。

## 任务夹具格式

`eval/replay/tasks.json` 顶层是 `schemaVersion: 1` 和非空 `tasks` 数组。每个任务包含：

- `id`、可选 `category`、`prompt`、`expectedEntries`，以及 `expect`（`containsAll` / `containsAny` / `notContains` 的字面检查）。
- `seed`：只写入临时回放数据目录的预置条目。字段为 `location`（`global`、`self` 或 `shared:<domain>`）、`name`、可选 `description`、`type`（如 `preference`、`gotcha`）和 `body`。

仓库里的夹具是合成数据，共四个任务：全局偏好、项目自身约定、全局坑点和无记忆对照。不要把真实密钥或私人提示词写进夹具或报告。

## 指标与局限

每个任务在两种模式下，`pass` 要求回答非空且满足字面检查。token 数取自 provider 返回的 JSON `usage`，缺失时显示 `n/a`。检索命中数统计 session JSONL 的系统段 `dual-mem-global` / `dual-mem-domains` 中出现了多少个 `expectedEntries`。报告写到 `--out` 指定路径（默认 `dreams/`），不会写进条目或旁路存储。

只有不带假 runner 手动执行时才会真正调用 Pi CLI；测试使用假 runner 和纯函数，不发起模型或网络调用。四个合成任务只是方向性冒烟证据，不代表生产准确率。报告可能含提示词和模型回答，私人报告不要提交。夹具、隔离、辅助函数和报告路径的测试见 `test/unit/eval-replay.test.ts`。
