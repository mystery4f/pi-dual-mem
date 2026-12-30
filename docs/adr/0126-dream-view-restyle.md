# ADR-0126 — Compact dream-view tool calls

## Background

ADR-0064 established the read-only, Pi-style transcript for `/dual-mem dream-view` and its safety labels: tool calls are dream-model actions, tool results are data, and neither may be mistaken for the other. It rendered every tool call as a pending box and every result as a second success/error box, each padded with empty background rows. A single read took roughly eight lines, repeated the tool name three times and collapsed results only after ten lines, so a long durable transcript was slow to scan.

The reference viewer in `pi-subagents-lite` shows a denser pi-native shape: one background block per call, a one-line call summary such as `read src/a.ts:3-7`, a three-line result preview and a single summary row for a run of calls. The idea matches the dream transcript's purpose: browsing a whole durable history (about 1983 entries), not following one live turn.

## Decision

- Render one background block per tool call, in `toolPendingBg` while no result is attached, `toolSuccessBg` on success and `toolErrorBg` on error. The first row keeps the `Dream model action · ` prefix and then uses a pi-style one-line call: shell commands as `$ <command>` or `PS> <command>`, built-in read/write/edit/grep/find/ls shapes, `codemode`, and `name key=value ...` for every other (all `dream_*`) tool. Arguments are sanitized before rendering, and `o` removes the 100-character call cap and appends the expanded `key: value` argument lines.
- Keep the `Tool result · <toolName> · success|error` row inside the same block, as required by ADR-0064; the label contract stays and only the two-box shape is superseded. Result bodies render on `toolOutput` and collapse to three lines with `... (N more lines, o to expand)`. A muted duration follows the call when the result records `durationMs`.
- When `o` is off, fold 2+ consecutive call-only assistant units into one ` Dream model action · N tools (name, name) ` row on `toolPendingBg`, with names deduplicated in first-seen order. A unit is call-only when it has no text blocks and its thinking is hidden; standalone tool results never fold. `o` expands both arguments/results and every folded call.
- Wrap the dream prompt in a full-width `customMessageBg` block with one blank background row before and after the content, using the same `wrapInBg` shape as the reference, while keeping the `Dream prompt · input (not a model action)` label and the existing quoted-data treatment.
- Add a dim separator inside the panel frame after the header and before the footer, and make the footer one row with a scroll readout `<current>/<total> · <pct>%`, the `t`/`o`/`i` toggles on the left and the navigation hints on the right. The widest left variant that fits is used; narrow widths keep the two-line fallback and all existing key bindings.
- Terminal sanitization for call arguments, call lines and tool output uses `sanitizeTerminalText` exported from `src/display-text.ts`: it strips CSI, DEC private-mode and OSC/DCS string sequences and removes control, bidi and interlinear annotation characters instead of replacing them with spaces. This supersedes ADR-0096's `replaceControlCharacters` behaviour for dream-view; `sanitizeDisplayText` keeps its existing behaviour for the other surfaces.
- Keep the read-only guarantee, theme-token rendering, width safety, lazy per-unit render cache and scroll cursor semantics.
- Add `n` and `p` to jump the viewport top to the next and previous dream prompt unit (`Dream prompt · input`), without wrapping and never targeting the synthetic session header.

## Rejected options

- **Port the reference's "finished turn above the last model reply" global fold**: the dream transcript is a whole durable history, so folding everything above the last reply would leave one row and defeat browsing. The fold is limited to consecutive call runs.
- **Keep empty background padding rows around each block**: they double the height of every call without adding information; the one-block shape removes them.
- **Split calls and results into two boxes as in ADR-0064**: it repeats the tool name and status and makes results look like separate actions. A single block with an explicit `Tool result` row keeps the safety label while reading as one action.
- **Collapse tool output at ten lines**: too long for scanning long transcripts; three lines plus the expand hint matches the reference and keeps the full body behind `o`.

## Consequences

- A read call drops from about eight rows to four, and repeated calls fold into one row until expanded.
- ADR-0064's actor and data labels remain; only its tool-box geometry is superseded.
- Tests cover pi-style call lines for every built-in and generic tool, sanitization, three-line previews, durations, run folding, prompt jumps and the panel footer readout.
