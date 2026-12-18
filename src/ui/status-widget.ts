/**
 * Status widget rendered above the editor. The folded line keeps memory usage,
 * pending/dream counts and the domain count when they fit; the expanded card
 * renders semantic rows for usage, actions, and domains/capture stats instead
 * of one long line. A left click toggles the expanded card.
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

const ESC = String.fromCharCode(27);
const RESET = `${ESC}[0m`;
const PADDING_X = 1;
export const MUTED_COLOR = "38;2;118;129;134";
function muted(text: string): string {
  return `${ESC}[${MUTED_COLOR}m${text}${RESET}`;
}
const SECTION_SEPARATOR = ` ${muted("│")} `;
const PART_SEPARATOR = ` ${muted("·")} `;
const PART_SEPARATOR_WIDTH = visibleWidth(PART_SEPARATOR);

export interface FoldedStatus {
  /** Colored memory usage percentages, e.g. `mem G 12% · S 4%`. Always kept. */
  readonly usage: string;
  /** Colored domain count, dropped first when the line is too narrow. */
  readonly domains?: string;
  /** Colored pending summary; kept ahead of the domain count. */
  readonly pending?: string;
  /** Colored dream activity; kept ahead of the domain count. */
  readonly dream?: string;
}

export interface ExpandedStatus {
  /** Colored usage percentages row. Always kept. */
  readonly usage: string;
  /** Colored action fragments, wrapped across rows at the separator. */
  readonly actions?: readonly string[];
  /** Colored label shown before the domain badges. */
  readonly domainsLabel: string;
  /** Colored badges in display order, e.g. `● self`, `● git`. */
  readonly domains: readonly string[];
  /** Colored count fallback used when not even one badge fits. */
  readonly domainsCompact: string;
  /** Colored non-zero capture stats. */
  readonly capture?: string;
}

export interface StatusWidgetOptions {
  /** Segments of the folded line. */
  readonly folded: FoldedStatus;
  /** Rows of the card shown after a left click. */
  readonly expanded: ExpandedStatus;
  /** Read the expansion state kept outside the widget instance. */
  readonly isExpanded: () => boolean;
  /** Toggle the external expansion state and request a repaint. */
  readonly onToggle: () => void;
}

function fullDomains(status: ExpandedStatus): string {
  return status.domains.length === 0
    ? status.domainsCompact
    : `${status.domainsLabel}  ${status.domains.join("  ")}`;
}

/** Fit domain badges into the available width, ending with `+k` for omitted badges. */
function fitDomains(status: ExpandedStatus, available: number): string | undefined {
  if (available < 1) return undefined;
  const full = fullDomains(status);
  if (full === "") return undefined;
  if (visibleWidth(full) <= available) return full;
  const labelWidth = visibleWidth(status.domainsLabel);
  let used = labelWidth;
  let shown = 0;
  for (let index = 0; index < status.domains.length; index += 1) {
    const badge = status.domains[index] ?? "";
    const rest = status.domains.length - (index + 1);
    const reserve = rest === 0 ? 0 : 2 + visibleWidth(`+${rest}`);
    const next = used + 2 + visibleWidth(badge);
    if (next + reserve > available) break;
    used = next;
    shown = index + 1;
  }
  if (shown > 0 && shown < status.domains.length) {
    const rest = status.domains.length - shown;
    return `${status.domainsLabel}  ${status.domains.slice(0, shown).join("  ")}  ${muted(`+${rest}`)}`;
  }
  return visibleWidth(status.domainsCompact) <= available ? status.domainsCompact : undefined;
}

export function packParts(parts: readonly string[], width: number): string[] {
  if (width < 1) return [];
  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;
  const flush = (): void => {
    if (current !== "") {
      lines.push(current);
      current = "";
      currentWidth = 0;
    }
  };
  for (const raw of parts) {
    if (raw === "") continue;
    const partWidth = visibleWidth(raw);
    if (partWidth > width) {
      flush();
      lines.push(truncateToWidth(raw, width, "…", false));
      continue;
    }
    if (current === "") {
      current = raw;
      currentWidth = partWidth;
      continue;
    }
    const candidateWidth = currentWidth + PART_SEPARATOR_WIDTH + partWidth;
    if (candidateWidth <= width) {
      current = `${current}${PART_SEPARATOR}${raw}`;
      currentWidth = candidateWidth;
    } else {
      flush();
      current = raw;
      currentWidth = partWidth;
    }
  }
  flush();
  return lines;
}

function domainRowLines(status: ExpandedStatus, available: number): string[] {
  if (available < 1) return [];
  const domains = fullDomains(status);
  const capture =
    status.capture === undefined || status.capture === "" ? undefined : status.capture;
  if (domains !== "" && capture !== undefined) {
    const combined = `${domains}${SECTION_SEPARATOR}${capture}`;
    if (visibleWidth(combined) <= available) return [combined];
    const fitted = fitDomains(status, available);
    if (fitted !== undefined) {
      return [fitted, truncateToWidth(capture, available, "…", false)];
    }
    return [truncateToWidth(combined, available, "…", false)];
  }
  if (domains !== "") {
    const fitted = fitDomains(status, available);
    if (fitted !== undefined) return [fitted];
    return [truncateToWidth(domains, available, "…", false)];
  }
  if (capture !== undefined) return [truncateToWidth(capture, available, "…", false)];
  return [];
}

/** Build the folded line, dropping the domain count before truncating the rest. */
export function formatFolded(status: FoldedStatus, width: number): string {
  if (width < 1) return "";
  const sections = [status.usage, status.domains, status.pending, status.dream].filter(
    (value): value is string => value !== undefined && value !== "",
  );
  if (sections.length === 0) return "";
  const full = sections.join(SECTION_SEPARATOR);
  if (visibleWidth(full) <= width) return full;
  const withoutDomains = [status.usage, status.pending, status.dream]
    .filter((value): value is string => value !== undefined && value !== "")
    .join(SECTION_SEPARATOR);
  if (visibleWidth(withoutDomains) <= width) return withoutDomains;
  return truncateToWidth(withoutDomains, width, "…", false);
}

/** Build the expanded card rows for the available content width. */
export function formatExpanded(status: ExpandedStatus, width: number): string[] {
  if (width < 1) return [];
  const lines: string[] = [];
  if (status.usage !== "") {
    lines.push(truncateToWidth(status.usage, width, "…", false));
  }
  lines.push(...packParts(status.actions ?? [], width));
  lines.push(...domainRowLines(status, width));
  return lines.length === 0 ? [""] : lines;
}

/** Pad and clip raw widget lines to exactly the terminal width. */
export function padWidgetLines(rawLines: readonly string[], width: number): string[] {
  if (!Number.isFinite(width) || width < 1) return [""];
  const safeWidth = Math.max(1, Math.floor(width));
  const paddingX = Math.min(PADDING_X, Math.max(0, Math.floor((safeWidth - 1) / 2)));
  const contentWidth = Math.max(1, safeWidth - paddingX * 2);
  const margin = " ".repeat(paddingX);
  const lines = rawLines.length === 0 ? [""] : rawLines;
  return lines.map((raw) => {
    const normalized = raw.replace(/\t/g, "   ");
    const content = truncateToWidth(normalized, contentWidth, "…", false);
    const line = `${margin}${content}${margin}`;
    const remaining = Math.max(0, safeWidth - visibleWidth(line));
    return `${line}${" ".repeat(remaining)}`;
  });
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
    const rawLines = this.options.isExpanded()
      ? formatExpanded(this.options.expanded, contentWidth)
      : [formatFolded(this.options.folded, contentWidth)];
    return padWidgetLines(rawLines, safeWidth);
  }
}
