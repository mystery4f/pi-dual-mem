/**
 * Single-line status widget rendered above the editor. The collapsed line shows
 * each library's entry count; a left click toggles the full usage line. Both
 * lines keep ANSI colors and truncate with a trailing ellipsis instead of wrapping.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";

const PADDING_X = 1;

export interface StatusWidgetOptions {
  /** Default line: library entry counts. */
  readonly collapsed: string;
  /** Line shown after a left click: usage percentages and domain badges. */
  readonly expanded: string;
  /** Read the expansion state kept outside the widget instance. */
  readonly isExpanded: () => boolean;
  /** Toggle the external expansion state and request a repaint. */
  readonly onToggle: () => void;
}

export class StatusWidget implements Component {
  constructor(private readonly options: StatusWidgetOptions) {}

  invalidate(): void {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    this.options.onToggle();
    return { handled: true };
  }

  render(width: number): readonly string[] {
    if (!Number.isFinite(width) || width < 1) return [""];
    const safeWidth = Math.max(1, Math.floor(width));
    const paddingX = Math.min(PADDING_X, Math.max(0, Math.floor((safeWidth - 1) / 2)));
    const contentWidth = Math.max(1, safeWidth - paddingX * 2);
    const status = this.options.isExpanded() ? this.options.expanded : this.options.collapsed;
    const normalized = status.replace(/\t/g, "   ");
    const content = truncateToWidth(normalized, contentWidth, "…", false);
    const margin = " ".repeat(paddingX);
    const line = `${margin}${content}${margin}`;
    const remaining = Math.max(0, safeWidth - visibleWidth(line));
    return [`${line}${" ".repeat(remaining)}`];
  }
}
