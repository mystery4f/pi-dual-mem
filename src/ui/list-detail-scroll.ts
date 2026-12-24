/**
 * One list-detail scroll model shared by the memory and pending review panels.
 * It owns the row-window math (fixed line pages and variable-height card
 * flow), focus-follow placement, detail window derivation, detail scrolling
 * bounds, the `↑/↓ more` markers and the body-row assembly that places those
 * markers around the visible slice.
 *
 * The module is pure: callers pass row heights, budgets and scroll positions,
 * and receive plain rows. Panel-specific styling stays in the panels, so the
 * same model serves both frames without importing the pi TUI.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** Largest single detail-scroll step, keeping a wheel burst or key repeat bounded. */
export const MAX_DETAIL_SCROLL_STEP = 200;

/** An item list expressed as row heights; `heightOf` must return at least 1. */
export interface ListRowMetrics {
  readonly count: number;
  readonly heightOf: (index: number) => number;
}

/**
 * How a list window follows the focused row:
 *
 * - `follow`: minimal movement, bottom-aligning when the focus moves below the
 *   window and top-aligning when it moves above. Fixed line-page lists use it.
 * - `center`: grow the window upward from the focused row until half the
 *   budget is used, then fill downward.
 * - `top`: keep the previous start while the focus is visible, otherwise put
 *   the focused row at the top.
 * - `manual`: never follow the focus; scroll only from the requested start.
 */
export type ListWindowPolicy = "follow" | "center" | "top" | "manual";

export interface ListWindowOptions {
  readonly rows: ListRowMetrics;
  /** Visible body rows, including any rows reserved for the two markers. */
  readonly budget: number;
  /** Row index that must stay visible, or -1/undefined when nothing is focused. */
  readonly focusIndex?: number;
  /** Previous window start, clamped to a legal page. */
  readonly scrollStart?: number;
  readonly policy?: ListWindowPolicy;
  /** Rows held back inside `budget` for `↑`/`↓` markers (0 when markers are extra). */
  readonly markerRows?: number;
  /** Clamp a stale start so the last page stays full instead of shrinking to one row. */
  readonly fullLastPage?: boolean;
}

export interface ListWindow {
  readonly start: number;
  readonly end: number;
  readonly total: number;
  readonly windowed: boolean;
  /** Content is taller than the budget, even if a single oversized row hides the markers. */
  readonly overBudget: boolean;
}

export interface DetailWindowOptions {
  readonly total: number;
  readonly budget: number;
  readonly scroll: number;
}

export interface DetailWindow {
  readonly start: number;
  readonly end: number;
  readonly total: number;
  readonly windowed: boolean;
  readonly visible: number;
  readonly maxScroll: number;
  /** Scroll position after clamping to the legal range. */
  readonly scroll: number;
}

/** A window slice that can be rendered; list and detail windows both satisfy it. */
export interface WindowSlice {
  readonly start: number;
  readonly end: number;
  readonly total: number;
  readonly windowed: boolean;
}

export type ScrollMarkerKind = "list" | "list-compact" | "detail";

export interface ScrollMarkers {
  readonly above?: string;
  readonly below?: string;
}

export interface ScrollBodyRow {
  readonly lines: readonly string[];
  /** Stable identity for mouse hit-testing on this row's first line. */
  readonly targetKey?: string;
}

export interface ScrollBodyTarget {
  readonly line: number;
  readonly key: string;
}

export interface ScrollBodyOptions {
  readonly window: WindowSlice;
  readonly markerKind: ScrollMarkerKind;
  readonly renderRow: (index: number) => ScrollBodyRow;
  /** Wrap one plain content line in the panel's body-row chrome. */
  readonly renderLine: (line: string) => string;
  /** Wrap a marker line; defaults to `renderLine`. */
  readonly renderMarker?: (line: string) => string;
  /** Optional divider drawn after every visible row except the last. */
  readonly renderSeparator?: () => string;
  /** Absolute frame line of body row 0; targets are reported relative to it. */
  readonly lineOffset?: number;
}

export interface ScrollBody {
  readonly lines: string[];
  readonly targets: ScrollBodyTarget[];
}

function clampInt(value: number, min: number, max: number): number {
  const floored = Math.floor(value);
  if (!Number.isFinite(floored)) return min;
  return Math.max(min, Math.min(max, floored));
}

function wholeNumber(value: number, fallback: number): number {
  const floored = Math.floor(value);
  return Number.isFinite(floored) ? floored : fallback;
}

function safeHeight(heightOf: (index: number) => number, index: number): number {
  const height = Math.floor(heightOf(index));
  return Number.isFinite(height) && height >= 1 ? height : 1;
}

/**
 * Resolve the visible list slice. Row heights are honoured whole: a row that
 * would overflow the budget starts the next window instead of being split. A
 * manual page shows a single oversized row alone; the focus-driven policies
 * keep the legacy empty slice for that edge case. `fullLastPage` models a
 * fixed line-page list whose window should not shrink when a stale scroll
 * start points past the final full page; the default flow model clamps to the
 * last row instead.
 */
export function resolveListWindow(options: ListWindowOptions): ListWindow {
  const count = Math.max(0, wholeNumber(options.rows.count, 0));
  const budget = Math.max(1, wholeNumber(options.budget, 1));
  if (count === 0) {
    return { start: 0, end: 0, total: 0, windowed: false, overBudget: false };
  }
  const heights: number[] = [];
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    const height = safeHeight(options.rows.heightOf, index);
    heights.push(height);
    total += height;
  }
  if (total <= budget) {
    return { start: 0, end: count, total, windowed: false, overBudget: false };
  }
  const markerRows = Math.max(0, wholeNumber(options.markerRows ?? 0, 0));
  const capacity = Math.max(1, budget - markerRows);
  const policy = options.policy ?? "follow";
  const focusValue = options.focusIndex;
  const focusIndex =
    focusValue === undefined || !Number.isFinite(focusValue) || focusValue < 0
      ? -1
      : Math.min(Math.floor(focusValue), count - 1);

  const fitEnd = (from: number): number => {
    let used = 0;
    let index = from;
    while (index < count) {
      const height = heights[index] ?? 1;
      if (used + height > capacity) break;
      used += height;
      index += 1;
    }
    return index;
  };

  const fitStartEndingAt = (endIndex: number): number => {
    let used = 0;
    let index = endIndex;
    while (index >= 0) {
      const height = heights[index] ?? 1;
      if (used + height > capacity) break;
      used += height;
      index -= 1;
    }
    return Math.min(endIndex, index + 1);
  };

  const lastStart = options.fullLastPage === true ? fitStartEndingAt(count - 1) : count - 1;
  const clampStart = (value: number): number => clampInt(value, 0, lastStart);
  const scrollStart = clampStart(options.scrollStart ?? 0);

  let start = scrollStart;
  let end = fitEnd(start);

  if (policy === "center" && focusIndex >= 0) {
    start = clampStart(focusIndex);
    let used = heights[start] ?? 1;
    const half = Math.ceil(budget / 2);
    while (start > 0) {
      const previous = heights[start - 1] ?? 1;
      if (used + previous > capacity) break;
      used += previous;
      start -= 1;
      if (used >= half) break;
    }
    end = fitEnd(start);
    if (!(focusIndex >= start && focusIndex < end)) {
      start = clampStart(focusIndex);
      end = fitEnd(start);
    }
  } else if (policy === "follow" && focusIndex >= 0) {
    if (focusIndex < start) {
      start = focusIndex;
    } else if (focusIndex >= end) {
      start = fitStartEndingAt(focusIndex);
    }
    start = clampStart(start);
    end = fitEnd(start);
  } else if (policy === "top" && focusIndex >= 0) {
    if (!(focusIndex >= start && focusIndex < end)) {
      start = clampStart(focusIndex);
      end = fitEnd(start);
    }
  }

  // A manual page always shows at least the first row even when that row is
  // taller than the budget; the focus-driven policies keep the old behavior of
  // an empty slice in that edge case.
  if (policy === "manual" && end <= start) {
    end = Math.min(count, start + 1);
  }

  const windowed = start > 0 || end < count;
  return { start, end, total, windowed, overBudget: true };
}

/** Resolve the detail slice and clamp a requested scroll to its legal range. */
export function resolveDetailWindow(options: DetailWindowOptions): DetailWindow {
  const total = Math.max(0, wholeNumber(options.total, 0));
  const budget = Math.max(1, wholeNumber(options.budget, 1));
  const windowed = total > budget;
  const visible = Math.min(total, budget);
  const maxScroll = Math.max(0, total - visible);
  const scroll = clampInt(options.scroll, 0, maxScroll);
  const start = scroll;
  const end = Math.min(total, start + visible);
  return { start, end, total, windowed, visible, maxScroll, scroll };
}

/** Detail scroll after a relative step, bounded by the page range and the step cap. */
export function scrollDetailBy(
  current: number,
  total: number,
  visible: number,
  delta: number,
): number {
  if (delta === 0 || Number.isNaN(delta)) return current;
  const max = Math.max(0, total - visible);
  const bounded = Math.max(
    -MAX_DETAIL_SCROLL_STEP,
    Math.min(MAX_DETAIL_SCROLL_STEP, Math.floor(delta)),
  );
  return Math.max(0, Math.min(current + bounded, max));
}

/** Detail scroll after an absolute request (`Infinity` means the end). */
export function scrollDetailTo(total: number, visible: number, position: number): number {
  const max = Math.max(0, total - visible);
  return Math.max(0, Math.min(position, max));
}

/**
 * Marker lines for a windowed slice. The two list variants differ in wording
 * from the detail view: list pages count items, detail pages count lines.
 */
export function scrollMarkers(window: WindowSlice, kind: ScrollMarkerKind): ScrollMarkers {
  if (!window.windowed) return {};
  const above = window.start;
  const below = Math.max(0, window.total - window.end);
  const labels: Record<
    ScrollMarkerKind,
    { readonly above: (count: number) => string; readonly below: (count: number) => string }
  > = {
    list: {
      above: (count) => `↑ ${count} more above`,
      below: (count) => `↓ ${count} more below`,
    },
    "list-compact": {
      above: (count) => `↑ ${count} more`,
      below: (count) => `↓ ${count} more`,
    },
    detail: {
      above: (count) => `↑ ${count} lines above`,
      below: (count) => `↓ ${count} lines below`,
    },
  };
  return {
    ...(above > 0 ? { above: labels[kind].above(above) } : {}),
    ...(below > 0 ? { below: labels[kind].below(below) } : {}),
  };
}

/**
 * Assemble the visible body: the above marker, each visible row's lines with
 * optional dividers between rows, then the below marker. Rows report their
 * absolute frame line through `lineOffset` so mouse targets keep pointing at
 * the right frame row.
 */
export function buildScrollBody(options: ScrollBodyOptions): ScrollBody {
  const { window, markerKind, renderRow, renderLine } = options;
  const renderMarker = options.renderMarker ?? renderLine;
  const lineOffset = options.lineOffset ?? 0;
  const lines: string[] = [];
  const targets: ScrollBodyTarget[] = [];
  const markers = scrollMarkers(window, markerKind);
  if (markers.above !== undefined) lines.push(renderMarker(markers.above));
  for (let index = window.start; index < window.end; index += 1) {
    const row = renderRow(index);
    for (const content of row.lines) {
      if (row.targetKey !== undefined) {
        targets.push({ line: lineOffset + lines.length, key: row.targetKey });
      }
      lines.push(renderLine(content));
    }
    if (options.renderSeparator !== undefined && index < window.end - 1) {
      lines.push(options.renderSeparator());
    }
  }
  if (markers.below !== undefined) lines.push(renderMarker(markers.below));
  return { lines, targets };
}
