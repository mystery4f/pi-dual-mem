/**
 * Shared panel layout helpers: fixed-height content budgeting, width clipping,
 * named section assembly, and terminal-row clamping used by the config,
 * memory, and pending review panels.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** A section of rendered panel rows, in final frame order. */
export type LineBlock = readonly string[];

export interface PanelSections {
  readonly header?: LineBlock;
  readonly tabs?: LineBlock;
  readonly body?: LineBlock;
  readonly status?: LineBlock;
  readonly hints?: LineBlock;
  readonly footer?: LineBlock;
}

export interface TerminalClampOptions {
  readonly lines: string[];
  readonly terminalRows: number | undefined;
  readonly hintLines: readonly string[];
  readonly renderHint: (line: string) => string;
  readonly renderBottom: () => string;
}

export interface ContentBudgetOptions {
  readonly terminalRows: number | undefined;
  readonly requestedRows: number;
  readonly fixedRows: number;
  readonly minRows: number;
}

/** Clip styled text to a display width, marking truncation with an ellipsis. */
export function clipWidth(text: string, width: number): string {
  const safeWidth = Math.max(1, Math.floor(width));
  return truncateToWidth(text, safeWidth, "…", false);
}

/** Pad styled text with trailing spaces to at least the given display width. */
export function padToWidth(text: string, width: number): string {
  return `${text}${" ".repeat(Math.max(0, width - visibleWidth(text)))}`;
}

/**
 * Fixed content height for a framed panel: the tallest group's row count,
 * clamped to the panel window. Every tab/group uses the same height so
 * switching between them does not resize the frame.
 */
export function fixedContentHeight(
  groups: readonly (readonly unknown[] | number)[],
  options: { readonly maxRows?: number; readonly minRows?: number } = {},
): number {
  let tallest = 0;
  for (const group of groups) {
    const height = typeof group === "number" ? group : group.length;
    if (height > tallest) tallest = height;
  }
  const minRows = Math.max(1, options.minRows ?? 1);
  const capped = options.maxRows === undefined ? tallest : Math.min(tallest, options.maxRows);
  return Math.max(minRows, capped);
}

/** Pad a line block with blank rows (or a fill) to a fixed height. */
export function padToHeight(lines: readonly string[], height: number, fill = ""): string[] {
  const padded = [...lines];
  while (padded.length < height) padded.push(fill);
  return padded;
}

/**
 * Body rows left after panel chrome and terminal rows are accounted for,
 * bounded by the requested row count and a minimum.
 */
export function contentBudget(options: ContentBudgetOptions): number {
  const { terminalRows, requestedRows, fixedRows, minRows } = options;
  if (terminalRows === undefined) return requestedRows;
  return Math.max(minRows, Math.min(requestedRows, terminalRows - fixedRows));
}

/** Flatten named section blocks into one frame's lines, in panel order. */
export function assembleSections(sections: PanelSections): string[] {
  const lines: string[] = [];
  for (const block of [
    sections.header,
    sections.tabs,
    sections.body,
    sections.status,
    sections.hints,
    sections.footer,
  ]) {
    if (block !== undefined) lines.push(...block);
  }
  return lines;
}

/**
 * Keep a finished frame within the terminal height: preserve the top, replace
 * the tail with the hint rows and bottom border.
 */
export function clampToTerminal(options: TerminalClampOptions): string[] {
  const { lines, terminalRows, hintLines, renderHint, renderBottom } = options;
  if (terminalRows === undefined || lines.length <= terminalRows) return lines;
  const keep = Math.max(2, terminalRows - hintLines.length - 1);
  return [...lines.slice(0, keep), ...hintLines.map(renderHint), renderBottom()].slice(
    0,
    terminalRows,
  );
}
