---
type: source
title: grep 非唯一命中当锚点会改错行
status: insight
category: gotcha
created: 2026-12-30
updated: 2026-12-30
slug: hashline-grep-duplicate-hit-wrong-line
---

# grep 非唯一命中当锚点会改错行

用 grep 拿锚点直接 replace 时，如果匹配文本在文件里出现多次（实测 `↑↓ scroll` 同时出现在两个测试断言里），拿到的第一处命中不是目标行，编辑会静默落到别处。这次被 `npm run verify` 的 tsc 抓住（`TS2304: Cannot find name 'narrow'`），恢复后又补改目标行才绿。

做法：多命中模式先用 context/行号/更长的唯一文本锁定目标行，或直接 read 目标区间拿锚点；改完跑一次 verify。

*Category: gotcha*

---
*Captured: 2026-12-30*

## Related

_Add links to related pages._
