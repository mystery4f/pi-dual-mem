# pi-dual-mem

## 记住对话和条目 {#store}
files: [src/capture-*.ts, src/entry-*.ts, src/domain-*.ts, src/store/**, src/memory*.ts, src/profile-document-checks.ts]
links: [dream, pending]

- [x] 对话记录落成可消费的流水 {#capture-records}
  tech: src/capture-store.ts
- [ ] 流水改成按保留期清理，不再谁读谁搬走 {#capture-retention}
  tech: src/capture-store.ts
  from: agent

## 做梦整理记忆 {#dream}
files: [src/dream-*.ts, src/dream/**, src/curate.ts, src/quarantine.ts]
needs: [store]
links: [pending]

- [x] 分成会话结束跑的轻活和夜间跑的重活 {#dream-modes}
  tech: src/dream-mode.ts, src/dream-session-end.ts, src/dream-nightly.ts
- [x] 做梦走独立的持久运行时并保留工具化调查 {#dream-durable}
  tech: src/dream-durable.ts, src/dream-durable-execution.ts, src/dream-tools.ts
- [ ] 轻活和重活各记自己的读取进度 {#dream-per-mode-cursor}
  tech: src/dream-state.ts, src/dream-run.ts, src/dream-run-records.ts
  from: agent
- [ ] 会话结束先筛疑似能记的信号，筛不出不调模型 {#dream-session-end-gate}
  tech: src/dream-session-end.ts, src/curate.ts
  from: agent
- [ ] 空手只留一行运行统计，不写报告文件 {#dream-empty-no-report}
  tech: src/dream-run.ts, src/dream-run-recorder.ts, src/dream-run-records.ts
  from: agent

## 管待确认的提案 {#pending}
files: [src/pending*.ts, src/review-store.ts, src/bundle-*.ts, src/apply-intent.ts, src/provisional-store.ts]
links: [dream]

- [x] 做梦提案按事务组原子确认 {#pending-bundles}
  tech: src/bundle-transaction.ts, src/pending-bundles.ts

## 提供命令和工具 {#commands}
files: [src/commands/**, src/tools/**, src/index.ts]

- [x] 做梦命令拆成轻活和夜间两条 {#dream-commands}
  tech: src/commands/memory-dream.ts, src/index.ts

## 显示面板和状态栏 {#ui}
files: [src/ui/**]

- [x] 做梦进度和转录可在面板里看 {#dream-view}
  tech: src/ui/dream-view-panel.ts, src/ui/dream-progress-widget.ts

## 注入提示词和配置 {#config}
files: [src/injection*.ts, src/config*.ts, src/status.ts, skills/**, docs/**, README*.md]

- [x] 配置目录和面板支持嵌套开关 {#config-catalog}
  tech: src/config-catalog.ts, src/config-writer.ts

## decisions

- 做梦两种模式都保留：会话结束跑轻活，夜间跑重活；只留夜间这一条路被否决。
- 捕获记录不做「读一次就搬走」的一次性消费，两个模式各记自己读到哪，归档只按保留期清理。
- 没料不调模型；跑完没候选只留一行运行统计，不写报告文件。
