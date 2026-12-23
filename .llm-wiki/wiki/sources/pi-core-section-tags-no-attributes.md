---
type: source
title: pi core builds custom section tags itself; no tag attributes
status: insight
category: pi-plugin
created: 2026-12-23
updated: 2026-12-23
slug: pi-core-section-tags-no-attributes
---

# pi core builds custom section tags itself; no tag attributes

pi core renders custom system-prompt sections itself: `dist/core/system-prompt.js:118-125` builds `<${name}>\n${content}\n</${name}>` (pi install: `/home/shui4/.local/share/mise/installs/node/26.14.0/lib/node_modules/@earendil-works/pi-coding-agent`). There is no attribute slot on the wrapper tag, so extra metadata (e.g. a file path for a section) must be the first line of the section content.

Consequence for pi-dual-mem profile injection: `<dual-mem-profile>` cannot get `path="…"`; the plugin will render `path: profile/entries/user-persona.md` as the first content line instead (issue #93).

*Category: pi-plugin*

---
*Captured: 2026-12-23*

## Related

_Add links to related pages._
