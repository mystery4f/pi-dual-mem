/**
 * Single-line status widget rendered above the editor. The status line keeps
 * its ANSI colors and truncates with a trailing ellipsis instead of wrapping.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const PADDING_X = 1;

export class StatusWidget implements Component {
  constructor(private readonly status: string) {}

  invalidate(): void {}

  render(width: number): readonly string[] {
    if (!Number.isFinite(width) || width < 1) return [""];
    const safeWidth = Math.max(1, Math.floor(width));
    const paddingX = Math.min(PADDING_X, Math.max(0, Math.floor((safeWidth - 1) / 2)));
    const contentWidth = Math.max(1, safeWidth - paddingX * 2);
    const normalized = this.status.replace(/\t/g, "   ");
    const content = truncateToWidth(normalized, contentWidth, "…", false);
    const margin = " ".repeat(paddingX);
    const line = `${margin}${content}${margin}`;
    const remaining = Math.max(0, safeWidth - visibleWidth(line));
    return [`${line}${" ".repeat(remaining)}`];
  }
}
