# ADR-0049 — Pi-style read-only dream transcript

## Background

`/dual-mem dream-view` opened durable pi-durable JSONL stores and flattened every entry's model messages into plain text. The detail view repeated all entry kinds and dates in one remainder block and scrolled a single list of wrapped lines. Tool calls, tool results, thinking blocks, message roles and stop reasons were lost, so the view read as a debug log rather than a conversation and could not be scanned the way Pi renders a session.

The durable stores themselves already contain the complete structured model history, including assistant thinking and tool-call blocks, matched tool-result messages, resets and runtime documents. The only gap was the read-only projection and renderer.

## Decision

- Keep `/dual-mem dream-view` as the read-only TUI overlay and keep the existing command, refresh-poller and read-only storage contracts. No durable file is written, repaired or mutated.
- Extend the dream-view projection in `src/dream-view.ts` so each `DreamViewEntry` carries its ordered structured messages (role, content blocks, tool-call id, stop reason, error text, provider/model/api and timestamp) alongside the flattened text fallback. Attributed `thinking`, `text`, `toolCall`, `image` and other blocks are preserved; `toolResult` messages stay matched to their `toolCall` ids; reset markers keep their head id; raw runtime documents keep their JSON body.
- Add `TranscriptView` and `buildTranscriptModel` in `src/ui/dream-view-transcript.ts`. The transcript renders Pi's message shapes with `@earendil-works/pi-tui` `Markdown` and the host theme tokens: user text on the user-message background, assistant Markdown, collapsed thinking labels, pending/success/error tool boxes with tool-titled headers, 100-character collapsed argument previews, 10-line output previews, reset dividers, collapsed raw documents and optional id/kind/date labels.
- Render transcript units lazily on a line cursor and cache each unit's rendered lines per width, so scrolling and live updates only measure messages that become visible and keep the reader's position when new entries arrive.
- Label actors in the transcript: dream-model turns carry a `Dream model` heading; tool calls render as pending `Dream model action · <tool>` boxes while their results render as separate `Tool result · <tool> · success/error` boxes; resets render as `Runtime reset` dividers, non-empty runtime system messages as `Runtime record · system (not dream model action)`, and raw runtime documents as `Runtime data` headings. Split `pi.user` prompts with `splitDreamPrompt`: instructions render on the custom-message background, while the `<memory-data>` payload renders collapsed under a dimmed `Quoted data from <memory-data> ... (DATA, not dream model actions)` label until `o` expands it, so captured project conversations and memory libraries never look like dream-model messages.
- Put the session header (project, directory, conversations, documents, checkpoints, entry count) at the top of the same scrollable transcript, and keep live dream progress pinned above it.
- Keyboard controls in detail view: `↑`/`↓` or `k`/`j` scroll one line, `PgUp`/`PgDn` or `u`/`d` scroll one page, `g`/`G` jump to top/end, `t` toggles thinking, `o` toggles expanded text/arguments/output, `i` toggles info labels, `←`/`b`/`h` returns to the project list, and `Esc`/`q` closes the panel.
- Extend the shared integration `FakeTheme` with the same `bg`, `italic`, `underline` and `strikethrough` methods as the real Pi theme so integration tests exercise the real Markdown renderer.

## Rejected options

- **Keep the flat text dump and only add colors**: the data needed for a readable transcript (roles, thinking, tool calls, results) is already in the durable files; flattening it loses the structure permanently.
- **Export HTML like Pi's session export**: that is a browser artifact, not the terminal overlay this command already is, and would add a second interaction model and lifecycle.
- **Write a custom Markdown renderer**: reusing pi-tui's `Markdown` with Pi's theme matches Pi's own transcript styling and avoids maintaining a second parser.
- **Keep the old whole-document wrapped-line cache**: wrapping every entry on every width change defeats lazy rendering on large transcripts; per-unit caching inside the transcript view is both simpler and enough.

## Consequences

- Detail view now looks and scrolls like Pi's own session transcript while remaining strictly read-only.
- Existing flat `text` fields remain available for searching, tests and fallback rendering of unknown block types.
- `src/ui/wrapped-lines.ts` keeps only the shared `wrapLine` helper; the dream-view no longer uses `createWrappedLinesCache`.
- Tests cover projected message structure, Markdown/thinking/tool rendering, actor and quoted-prompt labels, argument and text collapse budgets, width safety, scrolling bounds, cache reuse and real integration reads against durable JSONL storage.
