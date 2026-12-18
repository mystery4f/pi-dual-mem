/**
 * Single-line status widget rendered above the editor. The collapsed line shows
 * each library's entry count; a left click toggles the usage line. When the
 * expanded line is wider than the terminal it drops lower-priority segments in
 * order (usage, pending writes, domain badges, then capture stats) instead of
 * cutting a segment in half, falling back to an ellipsis only for the usage
 * line itself.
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
export const MUTED_COLOR = "38;2;118;129;134";
const SEPARATOR = `  \x1b[${MUTED_COLOR}m│\x1b[0m  `;
const SEPARATOR_WIDTH = visibleWidth(SEPARATOR);

export interface ExpandedStatus {
  /** Colored usage percentages, e.g. `mem G 12% · S 4%`. Always kept. */
  readonly usage: string;
  /** Colored label shown before the domain badges. */
  readonly domainsLabel: string;
  /** Colored badges in display order, e.g. `● self`, `● git`. */
  readonly domains: readonly string[];
  /** Colored count fallback used when not even one badge fits. */
  readonly domainsCompact: string;
  /** Colored non-zero capture stats; dropped first when the line is too wide. */
  readonly capture?: string;
  /** Colored pending write summary; kept ahead of domain badges and capture stats. */
  readonly pending?: string;
}

export interface StatusWidgetOptions {
  /** Default line: library entry counts and pending write count. */
  readonly collapsed: string;
  /** Segments of the line shown after a left click. */
  readonly expanded: ExpandedStatus;
  /** Read the expansion state kept outside the widget instance. */
  readonly isExpanded: () => boolean;
  /** Toggle the external expansion state and request a repaint. */
  readonly onToggle: () => void;
}

function joinParts(parts: readonly string[]): string {
  return parts.join(SEPARATOR);
}

function fullDomains(expanded: ExpandedStatus): string {
  return expanded.domains.length === 0
    ? expanded.domainsCompact
    : `${expanded.domainsLabel}  ${expanded.domains.join("  ")}`;
}

/** Fit domain badges into the available width, ending with `+k` for omitted badges. */
function fitDomains(expanded: ExpandedStatus, available: number): string | undefined {
  if (available < 1) return undefined;
  const full = fullDomains(expanded);
  if (full === "") return undefined;
  if (visibleWidth(full) <= available) return full;
  const labelWidth = visibleWidth(expanded.domainsLabel);
  let used = labelWidth;
  let shown = 0;
  for (let index = 0; index < expanded.domains.length; index += 1) {
    const badge = expanded.domains[index] ?? "";
    const rest = expanded.domains.length - (index + 1);
    const reserve = rest === 0 ? 0 : 2 + visibleWidth(`+${rest}`);
    const next = used + 2 + visibleWidth(badge);
    if (next + reserve > available) break;
    used = next;
    shown = index + 1;
  }
  if (shown > 0 && shown < expanded.domains.length) {
    const rest = expanded.domains.length - shown;
    return `${expanded.domainsLabel}  ${expanded.domains.slice(0, shown).join("  ")}  \x1b[${MUTED_COLOR}m+${rest}\x1b[0m`;
  }
  return visibleWidth(expanded.domainsCompact) <= available ? expanded.domainsCompact : undefined;
}

/** Build the expanded line for a content width, dropping lower-priority segments first. */
export function formatExpanded(status: ExpandedStatus, width: number): string {
  const domains = fullDomains(status);
  const domainParts = domains === "" ? [] : [domains];
  const capture = status.capture === undefined ? [] : [status.capture];
  const pending = status.pending === undefined ? [] : [status.pending];

  const withEverything = joinParts([status.usage, ...domainParts, ...capture, ...pending]);
  if (visibleWidth(withEverything) <= width) return withEverything;

  const withoutCapture = joinParts([status.usage, ...domainParts, ...pending]);
  if (visibleWidth(withoutCapture) <= width) return withoutCapture;

  if (status.pending !== undefined) {
    const base = joinParts([status.usage, status.pending]);
    if (visibleWidth(base) <= width) {
      const fitted = fitDomains(status, width - visibleWidth(base) - SEPARATOR_WIDTH);
      return fitted === undefined ? base : joinParts([status.usage, fitted, status.pending]);
    }
  }

  const fitted = fitDomains(status, width - visibleWidth(status.usage) - SEPARATOR_WIDTH);
  if (fitted !== undefined) return joinParts([status.usage, fitted]);

  return truncateToWidth(status.usage, width, "…", false);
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
    const raw = this.options.isExpanded()
      ? formatExpanded(this.options.expanded, contentWidth)
      : this.options.collapsed;
    const normalized = raw.replace(/\t/g, "   ");
    const content = truncateToWidth(normalized, contentWidth, "…", false);
    const margin = " ".repeat(paddingX);
    const line = `${margin}${content}${margin}`;
    const remaining = Math.max(0, safeWidth - visibleWidth(line));
    return [`${line}${" ".repeat(remaining)}`];
  }
}
