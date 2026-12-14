---
type: source
title: pi-dual-mem 四个预算键中三个从未生效
status: insight
category: architecture
created: 2026-12-14
updated: 2026-12-14
slug: pi-dual-mem-budget-keys-truth
---

# pi-dual-mem 四个预算键中三个从未生效

## 结论

`src/config.ts:9-12` 的四个预算键里，只有 `entryBodyCharLimit`（4000，`src/entry-store.ts` 里拒绝写入）真正起作用。

- `indexCharLimit`（12000，按库）只用于状态栏与 `/dual-mem status` 的 `index: N / 12000` 显示，写入从不拒绝。
- `injectionCharLimit`（30000）在 config.ts 之外零引用——死键，直到 1cea731 才接上。
- `descriptionCharLimit`（200）只在 upsert 工具描述里提，不校验。

## 影响判断的推论

- 限额是「按库」的：全局、自身域、每个已激活共享域各 12000；未激活共享域不注入、不占额度。
- 状态栏百分比用 `Math.min(100, …)` 封顶（`src/index.ts` percentOf），超限不可见；D 段是各库平均占用，单库爆表被平均掩盖。
- 判断「某键有没有用」的唯一可靠办法：`grep -rn <key> src/` 看引用点，而不是读 config.ts 的类型定义。

## 落地

1cea731 给 `indexCharLimit` 接上了写入闸 `E_CAPACITY`（src/entry-store.ts 的 upsertLocked：projected > limit 且 projected > current 才拒绝，收缩放行），并按 docs/scope-v3.md:30/:195 的验收线把 `injectionCharLimit` 接成「超限从最后激活的共享域按最旧丢，全局与自身域永不丢」，实现在 src/injection-budget.ts。

相关：[[pi-plugin]]

*Category: architecture*

---
*Captured: 2026-12-14*

## Related

_Add links to related pages._
