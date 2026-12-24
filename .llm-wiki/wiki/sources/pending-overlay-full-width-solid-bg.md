---
type: source
title: pending 面板撑满 TUI：浮层只刷矩形与整行铺底色的前景泄漏
status: insight
created: 2026-12-24
updated: 2026-12-24
slug: pending-overlay-full-width-solid-bg
---

# pending 面板撑满 TUI：浮层只刷矩形与整行铺底色的前景泄漏

pending 面板从居中浮层（ADR-0076 初版）改为撑满 TUI 的实底浮层，卡片之间加分隔线。

- 触发：用户两次反馈——宽度不够、旁边有聊天文字看不清；卡片之间没有间隔，数不清有几条。
- 机制（读 pi-tui 源码核实）：`compositeTuiLine` 只刷浮层矩形，矩形外保留底层文字，所以窄浮层两侧必然露字；撑满用 `overlayOptions = { width: "100%", margin: 1, maxHeight: "90%", anchor: "center" }`。
- 整行铺底色的坑：`Theme.bg` 只生成 `${bgAnsi}${text}\x1b[49m`（只重置背景），上一行末尾的前景色会漏进行边框；每行包成 `theme.bg("toolPendingBg", ESC + "[39m" + row)`。该 token 在 pi 的 `THEME_TOKENS` 里没有 fallback，自定义主题可以缺它，`Theme.bg` 到调用时才抛 `Unknown theme color`，所以 `solidRow` 把 try/catch 包在真正的调用外面，缺 token 时退回普通行。
- 终端渲染时 pi 给浮层每行包 OSC 8 超链接并以 `\x1b[0m` 收尾，写预览脚本要先去掉这层。
- ADR-0076 初版否决了「`selectedBg` 铺满整行」（怕假主题没有 `bg`、彩字叠蓝底难读）；用户看过效果后接受，否决被推翻，ADR 已补修订记录。
- 验证：`npm run verify` 1152 通过；底色定为 `toolPendingBg`：它是 pi 自己给待定工具框用的底色（`selectedBg` 是选中行高亮）；暗色实测对比度不低于蓝底（scope 4.86 对 4.83、正文 7.99 对 7.93），亮色下两者几乎同色。
- 自检坑：手写的 ANSI→PNG 预览脚本画中文会叠字，逐格颜色以解析输出为准，中文观感只能看真终端。

Related: [[sources/obs-2026-12-24-pending-面板改为居中浮层并按字段分色]]



---
*Captured: 2026-12-24*

## Related

_Add links to related pages._
