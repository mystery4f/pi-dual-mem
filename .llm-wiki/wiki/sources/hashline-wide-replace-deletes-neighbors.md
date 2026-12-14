---
type: source
title: hashline 大范围 replace 会静默吞掉相邻块
status: insight
category: tooling
created: 2026-12-14
updated: 2026-12-14
slug: hashline-wide-replace-deletes-neighbors
---

# hashline 大范围 replace 会静默吞掉相邻块

## 结论

用 hashline `replace` 做「整段重写」时，`remove_from`/`remove_to` 锚点一旦偏了一行，删掉的是相邻块（字段声明、构造函数头、import 行），而工具本身只校验首尾行内容匹配——首尾恰好对得上时它会静默删多。

## 本次两次实例

- class 字段区：把 `askod..abcxp` 当整个字段块替换，实际区间吞掉了后面的 `readonly ...` 字段与 `constructor(` 头，靠 post-edit diff 立刻发现，整段重写修复。
- import 行：拿陈旧的 `const configCwd` 行当锚点，新 import 落进了函数体；后 edit diff 显示位置不对，`undo` 恢复。

## 判据

- 删除/移动前先 `read` 该段，边界行必须是你要删的第一行/最后一行本身，不能是它的邻居。
- 每次编辑后读工具返回的 diff，只看 `-` 行是否全是预期内容；有意外就停止，用 `undo_last_change` 回退，不要在错的状态上继续叠改。
- 大段重写宁愿 `write` 整个文件，也别用一次大范围 replace。

相关：[[pi-plugin]]

*Category: tooling*

---
*Captured: 2026-12-14*

## Related

_Add links to related pages._
