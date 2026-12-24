/**
 * Pending review panel: list view with a bounded item window, detail view with
 * independent line scrolling, reject-reason sub-screen, and terminal-height
 * budgeting. Read-only over data sources; actions still go through callbacks.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { DEFAULT_DESCRIPTION_CHAR_LIMIT, DEFAULT_ENTRY_BODY_CHAR_LIMIT } from "../config.js";
import { formatPendingBacklogWarningForCount, type PendingSummary } from "../pending.js";
import type { PendingBundleState, PendingMeta } from "../pending-bundles.js";
import {
  type PendingActionResult,
  type PendingReview,
  type PendingReviewItem,
  pendingReviewBlockedReason,
} from "../pending-review.js";
import { REJECTION_CODES, type RejectionCode, type RejectionInput } from "../review-store.js";
import {
  assembleSections,
  clampToTerminal,
  clipWidth,
  contentBudget,
  type LineBlock,
  padToWidth,
} from "./layout.js";
import { buildDetailLines } from "./pending-panel-detail.js";
import {
  buildHeaderSegments,
  buildListRow,
  type Card,
  type CardDisplay,
  fitHeaderSegments,
  isHistoryState,
  type Paint,
  type PaintColor,
  rowColumnWidths,
  sanitizeCard,
  sanitizeDisplayText,
  stateBadgeColor,
} from "./pending-panel-format.js";

const ESC = "\u001b";

export interface PendingPanelKeybindings {
  matches(data: string, binding: string): boolean;
}

export interface PendingPanelLimits {
  readonly description?: number;
  readonly content?: number;
}

export interface PendingPanelOptions {
  readonly theme: Theme;
  readonly keybindings: PendingPanelKeybindings;
  /** The one pending review interface: items, metadata, summary and actions. */
  readonly pendingReview: PendingReview;
  readonly refresh?: () => Promise<void> | void;
  readonly refreshIntervalMs?: number;
  readonly onChanged?: () => Promise<void> | void;
  readonly requestRender?: () => void;
  readonly done: () => void;
  readonly visibleRows?: number;
  readonly detailRows?: number;
  readonly maxPending?: number;
  /** Include applied/rejected/refused history rows (default false; the panel shows pending work only). */
  readonly includeHistory?: boolean;
  readonly limits?: PendingPanelLimits;
  readonly rejectReasonFlow?: boolean;
  /** Terminal height source; shrinks the list/detail body window to fit. */
  readonly getTerminalRows?: () => number | undefined;
  /** Clock for the list-row age display. */
  readonly now?: () => number;
  /** Mounted as a centered overlay: rows get a solid background so the transcript behind them stays hidden. */
  readonly overlay?: boolean;
}

interface CardOverride {
  readonly state: PendingBundleState;
  readonly detail?: string;
  readonly revision?: string;
}

interface RejectFlow {
  readonly cardKey: string;
  readonly step: "code" | "note";
  readonly code?: RejectionCode;
  readonly fromDetail: boolean;
  note: string;
}

interface RenderTarget {
  readonly line: number;
  readonly cardKey: string;
}

interface DetailCache {
  readonly key: string;
  readonly fingerprint: string;
  readonly width: number;
  readonly lines: readonly string[];
}

const DEFAULT_VISIBLE_ROWS = 10;
const DEFAULT_DETAIL_ROWS = 16;
const _MIN_BODY_ROWS = 3;
const MAX_DETAIL_SCROLL_STEP = 200;

function cleanTypedInput(value: string): string {
  return Array.from(sanitizeDisplayText(value))
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 32 && code !== 127;
    })
    .join("");
}

function clampInt(value: number, min: number, max: number): number {
  const floored = Math.floor(value);
  if (!Number.isFinite(floored)) return min;
  return Math.max(min, Math.min(max, floored));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PendingFrameStyle {
  readonly theme: Theme;
  readonly overlay: boolean;
  readonly paint: Paint;
  readonly bold: (text: string) => string;
  readonly safeWidth: number;
  readonly contentWidth: number;
}

interface PendingListRow {
  readonly card: Card;
  readonly lines: readonly string[];
}

function pendingSolidRow(theme: Theme, overlay: boolean, row: string): string {
  if (!overlay) return row;
  try {
    return theme.bg("toolPendingBg", `${ESC}[39m${row}`);
  } catch {
    return row;
  }
}

function pendingBodyRow(style: PendingFrameStyle, content: string): string {
  const cellWidth = Math.max(1, style.safeWidth - 4);
  const cell = clipWidth(content, cellWidth);
  const padded = padToWidth(cell, cellWidth);
  const row = `${style.paint("borderMuted", "│ ")}${padded}${style.paint("borderMuted", " │")}`;
  return pendingSolidRow(style.theme, style.overlay, row);
}

function pendingTopBorder(
  style: PendingFrameStyle,
  titleStyled: string,
  position: string | undefined,
): string {
  const width = style.safeWidth;
  const posPlain = position === undefined ? "" : ` ${position}`;
  const posStyled = position === undefined ? "" : style.paint("dim", posPlain);
  const maxTitle = Math.max(1, width - 6 - visibleWidth(posPlain));
  const fitted = clipWidth(titleStyled, maxTitle);
  const filler = Math.max(0, width - 5 - visibleWidth(fitted) - visibleWidth(posPlain));
  const left = style.paint("borderMuted", "╭─ ");
  const right = style.paint("borderMuted", ` ${"─".repeat(filler)}╮`);
  return pendingSolidRow(style.theme, style.overlay, `${left}${fitted}${posStyled}${right}`);
}

function pendingBottomBorder(style: PendingFrameStyle): string {
  return pendingSolidRow(
    style.theme,
    style.overlay,
    style.paint("borderMuted", `╰${"─".repeat(Math.max(0, style.safeWidth - 2))}╯`),
  );
}

function pendingCardDivider(style: PendingFrameStyle): string {
  return style.paint("borderMuted", `  ${"─".repeat(Math.max(0, style.contentWidth - 4))}`);
}

interface PendingStatusState {
  readonly maxPending: number | undefined;
  readonly summary: PendingSummary | undefined;
  readonly allCards: readonly Card[];
  readonly displayState: (card: Card) => PendingBundleState;
  readonly meta: PendingMeta | undefined;
  readonly refreshError: string | undefined;
  readonly busy: boolean;
  readonly notice: string | undefined;
  readonly result: string | undefined;
  readonly resultOk: boolean;
  readonly contentWidth: number;
  readonly paint: Paint;
}

function buildPendingStatusLines(state: PendingStatusState): string[] {
  const {
    maxPending,
    summary,
    allCards,
    displayState,
    meta,
    refreshError,
    busy,
    notice,
    result,
    resultOk,
    contentWidth,
    paint,
  } = state;
  const lines: string[] = [];
  const pushStyled = (text: string, color: PaintColor): void => {
    const safe = sanitizeDisplayText(text);
    for (const raw of safe.split("\n")) {
      if (raw === "") {
        lines.push("");
        continue;
      }
      for (const part of wrapTextWithAnsi(raw, contentWidth)) lines.push(paint(color, part));
    }
  };
  if (maxPending !== undefined) {
    const pendingCount =
      summary?.total ?? allCards.filter((card) => displayState(card) === "pending").length;
    const warning = formatPendingBacklogWarningForCount(pendingCount, maxPending);
    if (warning !== undefined) pushStyled(warning, "warning");
  }
  if (meta?.loadError !== undefined && meta.loadError !== "") {
    pushStyled(meta.loadError, "error");
  }
  if (refreshError !== undefined && refreshError !== "") {
    pushStyled(refreshError, "warning");
  }
  if (busy) pushStyled("Working…", "muted");
  if (notice !== undefined && notice !== "") {
    pushStyled(notice, "muted");
  }
  if (result !== undefined) {
    pushStyled(`Result: ${result}`, resultOk ? "success" : "error");
  }
  return lines;
}

interface PendingHintState {
  readonly viewMode: "list" | "detail";
  readonly rejectFlow: RejectFlow | undefined;
  readonly selected: Card | undefined;
  readonly selectedReadOnly: boolean;
  readonly filterQuery: string;
  readonly filterInput: boolean;
  readonly contentWidth: number;
  readonly safeWidth: number;
  readonly paint: Paint;
}

function buildPendingHintText(state: PendingHintState): string {
  const { viewMode, selected, selectedReadOnly, filterQuery, filterInput, safeWidth, paint } =
    state;
  const short = safeWidth < 60;
  const sep = paint("borderMuted", " │ ");
  const muted = (text: string): string => paint("muted", text);
  if (viewMode === "detail") {
    if (selected === undefined) return muted("Esc back · q close");
    if (short) {
      return selectedReadOnly
        ? muted("jk scroll · PgUp/PgDn · Esc back (read-only)")
        : muted("jk scroll · PgUp/PgDn · Esc back");
    }
    const actions = muted("current: y confirm · r reject");
    const nav = muted("↑↓/jk scroll · PgUp/PgDn page");
    const close = muted("Esc back · q close");
    if (selectedReadOnly) return `${nav}${sep}${muted("(read-only)")}${sep}${close}`;
    return `${nav}${sep}${actions}${sep}${close}`;
  }
  if (selected === undefined) {
    return filterQuery !== "" || filterInput
      ? `${muted("/ edit filter")}${sep}${muted("Esc clear filter")}${sep}${muted("q close")}`
      : `${muted("/ filter")}${sep}${muted("Enter detail")}${sep}${muted("Esc close · q close")}`;
  }
  if (short) {
    return muted(
      filterQuery !== ""
        ? "Enter detail · y/r current · c/x marked · Esc clear filter"
        : "Enter detail · y/r current · c/x marked · Esc close",
    );
  }
  const groups = [
    muted("↑↓/jk move · Enter detail"),
    muted("current: y confirm · r reject"),
    muted("marked: Space mark · c/x batch"),
    filterQuery !== ""
      ? muted("/ filter · Esc clear filter · q close")
      : muted("/ filter · Esc close"),
  ];
  return groups.join(sep);
}

function buildPendingHintLines(state: PendingHintState): string[] {
  const { viewMode, rejectFlow, selected, filterQuery, contentWidth, safeWidth, paint } = state;
  const text = buildPendingHintText(state);
  if (visibleWidth(text) <= contentWidth) return [text];
  if (
    viewMode === "list" &&
    rejectFlow === undefined &&
    selected !== undefined &&
    safeWidth >= 80
  ) {
    const sep = paint("borderMuted", " │ ");
    const muted = (value: string): string => paint("muted", value);
    const line1 = [muted("↑↓/jk move · Enter detail"), muted("current: y confirm · r reject")].join(
      sep,
    );
    const line2 = [
      muted("marked: Space mark · c/x batch"),
      muted(filterQuery !== "" ? "/ filter · Esc clear filter" : "/ filter · Esc close"),
    ].join(sep);
    if (visibleWidth(line1) <= contentWidth && visibleWidth(line2) <= contentWidth) {
      return [line1, line2];
    }
  }
  return wrapTextWithAnsi(text, contentWidth);
}

interface PendingRejectFrameState {
  readonly flow: RejectFlow;
  readonly terminalRows: number | undefined;
  readonly style: PendingFrameStyle;
}

function pendingRejectFlowHintText(flow: RejectFlow): string {
  if (flow.step === "code") return "1-8 choose · 0/Enter skip · Esc cancel";
  return "type · Enter confirm · Esc confirm · Backspace delete";
}

function buildPendingRejectFlowBodyLines(
  flow: RejectFlow,
  contentWidth: number,
  paint: Paint,
): string[] {
  const lines: string[] = [];
  const pushWrapped = (styled: string): void => {
    for (const part of wrapTextWithAnsi(styled, contentWidth)) lines.push(part);
  };
  if (flow.step === "code") {
    pushWrapped(paint("accent", "Reject reason (optional) — 1-8 choose, 0/Enter skip, Esc cancel"));
    for (let index = 0; index < REJECTION_CODES.length; index += 1) {
      pushWrapped(`  ${index + 1}. ${REJECTION_CODES[index]}`);
    }
    pushWrapped("  0. skip reason (reject without reason)");
    return lines;
  }
  pushWrapped(
    paint(
      "accent",
      `Reject reason: ${flow.code ?? "none"} · type a short note (optional), Enter confirm, Esc confirm`,
    ),
  );
  pushWrapped(`  note: ${flow.note === "" ? "(none)" : flow.note}`);
  return lines;
}

function buildPendingRejectFrame(state: PendingRejectFrameState): string[] {
  const { flow, terminalRows, style } = state;
  const body = buildPendingRejectFlowBodyLines(flow, style.contentWidth, style.paint);
  const hintLines = wrapTextWithAnsi(pendingRejectFlowHintText(flow), style.contentWidth);
  let visibleBody = body;
  if (terminalRows !== undefined) {
    const available = Math.max(1, terminalRows - 2 - hintLines.length);
    visibleBody = body.slice(0, available);
  }
  const maxTitle = Math.max(1, style.safeWidth - 6);
  const titleStyled = clipWidth(style.paint("accent", "Reject reason"), maxTitle);
  const lines = assembleSections({
    header: [pendingTopBorder(style, titleStyled, undefined)],
    body: visibleBody.map((line) => pendingBodyRow(style, line)),
    hints: hintLines.map((line) => pendingBodyRow(style, line)),
    footer: [pendingBottomBorder(style)],
  });
  return clampToTerminal({
    lines,
    terminalRows,
    hintLines,
    renderHint: (line) => pendingBodyRow(style, line),
    renderBottom: () => pendingBottomBorder(style),
  });
}

interface PendingListHeaderState {
  readonly allCards: readonly Card[];
  readonly displayState: (card: Card) => PendingBundleState;
  readonly checkedCount: number;
  readonly meta: PendingMeta | undefined;
  readonly position: string | undefined;
  readonly filterLines: readonly string[];
  readonly style: PendingFrameStyle;
}

function buildPendingListHeader(state: PendingListHeaderState): LineBlock {
  const { allCards, displayState, checkedCount, meta, position, filterLines, style } = state;
  const posWidth = position === undefined ? 0 : 1 + visibleWidth(position);
  const maxTitle = Math.max(1, style.safeWidth - 6 - posWidth);
  const segments = buildHeaderSegments({
    cards: allCards,
    displayState,
    checkedCount,
    meta,
  });
  const titleStyled = fitHeaderSegments(segments, maxTitle, style.paint);
  const lines: string[] = [pendingTopBorder(style, titleStyled, position)];
  for (const line of filterLines) lines.push(pendingBodyRow(style, line));
  return lines;
}

interface PendingListBodyState {
  readonly cards: readonly Card[];
  readonly allCards: readonly Card[];
  readonly allRows: readonly PendingListRow[];
  readonly start: number;
  readonly end: number;
  readonly windowed: boolean;
  readonly lineOffset: number;
  readonly style: PendingFrameStyle;
}

function buildPendingListBody(state: PendingListBodyState): {
  readonly lines: LineBlock;
  readonly targets: readonly RenderTarget[];
  readonly visibleCount: number;
} {
  const { cards, allCards, allRows, start, end, windowed, lineOffset, style } = state;
  const lines: string[] = [];
  const targets: RenderTarget[] = [];
  if (cards.length === 0) {
    lines.push(
      pendingBodyRow(
        style,
        style.paint(
          "muted",
          allCards.length === 0
            ? "No pending writes."
            : "No items match filter. Press / to edit or Esc to clear.",
        ),
      ),
    );
    return { lines, targets, visibleCount: 0 };
  }
  let visibleCount = 0;
  if (windowed && start > 0) {
    lines.push(pendingBodyRow(style, style.paint("dim", `↑ ${start} more`)));
  }
  for (let index = start; index < end; index += 1) {
    const row = allRows[index];
    if (row === undefined) continue;
    visibleCount += 1;
    for (const content of row.lines) {
      targets.push({ line: lineOffset + lines.length, cardKey: row.card.key });
      lines.push(pendingBodyRow(style, content));
    }
    if (index < end - 1) lines.push(pendingBodyRow(style, pendingCardDivider(style)));
  }
  if (windowed && end < cards.length) {
    lines.push(pendingBodyRow(style, style.paint("dim", `↓ ${cards.length - end} more`)));
  }
  return { lines, targets, visibleCount };
}

interface PendingListFrameState {
  readonly cards: readonly Card[];
  readonly allCards: readonly Card[];
  readonly filterLines: readonly string[];
  readonly statusLines: readonly string[];
  readonly hintLines: readonly string[];
  readonly cursorKey: string | undefined;
  readonly checked: ReadonlySet<string>;
  readonly meta: PendingMeta | undefined;
  readonly displayCard: (card: Card) => CardDisplay;
  readonly displayState: (card: Card) => PendingBundleState;
  readonly visibleRows: number;
  readonly terminalRows: number | undefined;
  readonly manualScroll: boolean;
  readonly centerCursor: boolean;
  readonly listScrollStart: number;
  readonly nowMs: number;
  readonly style: PendingFrameStyle;
}

interface PendingListFrameResult {
  readonly lines: string[];
  readonly targets: readonly RenderTarget[];
  readonly listScrollStart: number;
  readonly centerCursor: boolean;
  readonly lastListWindowCount: number;
}

function buildPendingListFrame(state: PendingListFrameState): PendingListFrameResult {
  const {
    cards,
    allCards,
    filterLines,
    statusLines,
    hintLines,
    cursorKey,
    checked,
    meta,
    displayCard,
    displayState,
    visibleRows,
    terminalRows,
    manualScroll,
    centerCursor,
    listScrollStart,
    nowMs,
    style,
  } = state;
  const budget = contentBudget({
    terminalRows,
    requestedRows: visibleRows,
    fixedRows: filterLines.length + statusLines.length + hintLines.length + 4,
    minRows: 2,
  });
  const columnWidths = rowColumnWidths(allCards);
  const allRows: PendingListRow[] = cards.map((card) => ({
    card,
    lines: buildListRow(card, displayCard(card), {
      width: style.contentWidth,
      focused: card.key === cursorKey,
      checked: checked.has(card.id),
      paint: style.paint,
      bold: style.bold,
      nowMs,
      columnWidths,
    }),
  }));
  const totalLines = allRows.reduce((sum, row) => sum + row.lines.length, 0);
  let start = 0;
  let end = cards.length;
  let nextListScrollStart = listScrollStart;
  let nextCenterCursor = centerCursor;
  if (allRows.length > 0) {
    const windowedBySize = totalLines > budget;
    if (windowedBySize) {
      const cursorIndex = Math.max(
        0,
        cards.findIndex((card) => card.key === cursorKey),
      );
      const buildEnd = (from: number): number => {
        let used = 0;
        let index = from;
        while (index < allRows.length) {
          const row = allRows[index];
          if (row === undefined) break;
          if (used + row.lines.length > budget) break;
          used += row.lines.length;
          index += 1;
        }
        return index;
      };
      if (manualScroll) {
        start = Math.max(0, Math.min(listScrollStart, cards.length - 1));
        end = buildEnd(start);
        if (end <= start) end = Math.min(cards.length, start + 1);
      } else {
        if (centerCursor) {
          let candidate = cursorIndex;
          let used = allRows[cursorIndex]?.lines.length ?? 0;
          const half = Math.ceil(budget / 2);
          while (candidate > 0) {
            const previous = allRows[candidate - 1];
            if (previous === undefined) break;
            if (used + previous.lines.length > budget) break;
            used += previous.lines.length;
            candidate -= 1;
            if (used >= half) break;
          }
          start = candidate;
          end = buildEnd(start);
          if (!(cursorIndex >= start && cursorIndex < end)) {
            start = cursorIndex;
            end = buildEnd(start);
          }
          nextCenterCursor = false;
        } else {
          start = Math.max(0, Math.min(listScrollStart, cards.length - 1));
          end = buildEnd(start);
          if (!(cursorIndex >= start && cursorIndex < end)) {
            start = cursorIndex;
            end = buildEnd(start);
          }
        }
        nextListScrollStart = start;
      }
    }
  }
  const currentIndex = Math.max(
    0,
    cards.findIndex((card) => card.key === cursorKey),
  );
  const windowed = cards.length > 0 && totalLines > budget && (start > 0 || end < cards.length);
  const position = windowed && cards.length > 0 ? `${currentIndex + 1}/${cards.length}` : undefined;
  const header = buildPendingListHeader({
    allCards,
    displayState,
    checkedCount: checked.size,
    meta,
    position,
    filterLines,
    style,
  });
  const body = buildPendingListBody({
    cards,
    allCards,
    allRows,
    start,
    end,
    windowed,
    lineOffset: header.length,
    style,
  });
  const lines = assembleSections({
    header,
    body: body.lines,
    status: statusLines.map((line) => pendingBodyRow(style, line)),
    hints: hintLines.map((line) => pendingBodyRow(style, line)),
    footer: [pendingBottomBorder(style)],
  });
  const clamped = clampToTerminal({
    lines,
    terminalRows,
    hintLines,
    renderHint: (line) => pendingBodyRow(style, line),
    renderBottom: () => pendingBottomBorder(style),
  });
  return {
    lines: clamped,
    targets: body.targets,
    listScrollStart: nextListScrollStart,
    centerCursor: nextCenterCursor,
    lastListWindowCount: body.visibleCount,
  };
}

interface PendingDetailHeaderState {
  readonly card: Card;
  readonly display: CardDisplay;
  readonly position: string | undefined;
  readonly filterLines: readonly string[];
  readonly style: PendingFrameStyle;
}

function buildPendingDetailHeader(state: PendingDetailHeaderState): LineBlock {
  const { card, display, position, filterLines, style } = state;
  const posWidth = position === undefined ? 0 : 1 + visibleWidth(position);
  const maxTitle = Math.max(1, style.safeWidth - 6 - posWidth);
  const titleStyled = clipWidth(
    `${style.paint("accent", "Pending review")}${style.paint("dim", " · ")}${card.id} ${style.paint(stateBadgeColor(display.state), `[${display.state}]`)}`,
    maxTitle,
  );
  const lines: string[] = [pendingTopBorder(style, titleStyled, position)];
  for (const line of filterLines) lines.push(pendingBodyRow(style, line));
  return lines;
}

interface PendingDetailBodyState {
  readonly detailLines: readonly string[];
  readonly start: number;
  readonly end: number;
  readonly windowed: boolean;
  readonly total: number;
  readonly style: PendingFrameStyle;
}

function buildPendingDetailBody(state: PendingDetailBodyState): LineBlock {
  const { detailLines, start, end, windowed, total, style } = state;
  const lines: string[] = [];
  if (windowed && start > 0) {
    lines.push(pendingBodyRow(style, style.paint("dim", `↑ ${start} lines above`)));
  }
  for (let index = start; index < end; index += 1) {
    lines.push(pendingBodyRow(style, detailLines[index] ?? ""));
  }
  if (windowed && end < total) {
    lines.push(pendingBodyRow(style, style.paint("dim", `↓ ${total - end} lines below`)));
  }
  return lines;
}

interface PendingDetailFrameState {
  readonly card: Card;
  readonly display: CardDisplay;
  readonly detailLines: readonly string[];
  readonly filterLines: readonly string[];
  readonly statusLines: readonly string[];
  readonly hintLines: readonly string[];
  readonly detailRows: number;
  readonly detailScroll: number;
  readonly terminalRows: number | undefined;
  readonly style: PendingFrameStyle;
}

interface PendingDetailFrameResult {
  readonly lines: string[];
  readonly detailScroll: number;
  readonly visible: number;
}

function buildPendingDetailFrame(state: PendingDetailFrameState): PendingDetailFrameResult {
  const {
    card,
    display,
    detailLines,
    filterLines,
    statusLines,
    hintLines,
    detailRows,
    detailScroll,
    terminalRows,
    style,
  } = state;
  const total = detailLines.length;
  const budget = contentBudget({
    terminalRows,
    requestedRows: detailRows,
    fixedRows: filterLines.length + statusLines.length + hintLines.length + 4,
    minRows: 2,
  });
  const windowed = total > budget;
  const visible = Math.min(total, budget);
  const maxScroll = Math.max(0, total - visible);
  const clampedScroll = Math.max(0, Math.min(detailScroll, maxScroll));
  const start = clampedScroll;
  const end = Math.min(total, start + visible);
  const position = windowed ? `${start + 1}–${end}/${total}` : undefined;
  const header = buildPendingDetailHeader({ card, display, position, filterLines, style });
  const body = buildPendingDetailBody({
    detailLines,
    start,
    end,
    windowed,
    total,
    style,
  });
  const lines = assembleSections({
    header,
    body,
    status: statusLines.map((line) => pendingBodyRow(style, line)),
    hints: hintLines.map((line) => pendingBodyRow(style, line)),
    footer: [pendingBottomBorder(style)],
  });
  return {
    lines: clampToTerminal({
      lines,
      terminalRows,
      hintLines,
      renderHint: (line) => pendingBodyRow(style, line),
      renderBottom: () => pendingBottomBorder(style),
    }),
    detailScroll: clampedScroll,
    visible,
  };
}

export class PendingPanel implements Component {
  readonly capturesViewportInput = true;

  private readonly options: PendingPanelOptions;
  private itemsState: readonly PendingReviewItem[];
  private meta: PendingMeta | undefined;
  private summary: PendingSummary | undefined;

  private readonly checked = new Set<string>();
  private readonly overrides = new Map<string, CardOverride>();

  private cursorKey: string | undefined;
  private listScrollStart = 0;
  private centerCursor = true;
  private manualScroll = false;

  private viewMode: "list" | "detail" = "list";
  private detailCardKeyValue: string | undefined;
  private detailScrollValue = 0;
  private detailCache: DetailCache | undefined;

  private finished = false;
  private busy = false;
  private refreshInFlight = false;
  private refreshError: string | undefined;
  private result: string | undefined;
  private resultOkState = false;
  private notice: string | undefined;
  private rejectFlow: RejectFlow | undefined;
  private filterQuery = "";
  private filterDraft = "";
  private filterDraftBackup = "";
  private filterInput = false;

  private readonly visibleRows: number;
  private readonly detailRows: number;
  private readonly descriptionLimit: number;
  private readonly contentLimit: number;
  private readonly rejectReasonFlow: boolean;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;

  private lastContentWidth = 0;
  private lastDetailVisible = 0;
  private lastListWindowCount = 0;
  private lastRenderTargets: readonly RenderTarget[] = [];

  constructor(options: PendingPanelOptions) {
    this.options = options;
    this.itemsState = options.pendingReview.listItems();
    this.meta = options.pendingReview.meta();
    this.summary = options.pendingReview.summary();
    this.visibleRows = clampInt(options.visibleRows ?? DEFAULT_VISIBLE_ROWS, 3, 10);
    this.detailRows = clampInt(options.detailRows ?? DEFAULT_DETAIL_ROWS, 3, 16);
    this.descriptionLimit = Math.max(
      1,
      Math.floor(options.limits?.description ?? DEFAULT_DESCRIPTION_CHAR_LIMIT),
    );
    this.contentLimit = Math.max(
      1,
      Math.floor(options.limits?.content ?? DEFAULT_ENTRY_BODY_CHAR_LIMIT),
    );
    this.rejectReasonFlow = options.rejectReasonFlow !== false;
    const first = this.cards()[0];
    this.cursorKey = first?.key;
    if (
      options.refresh !== undefined &&
      options.refreshIntervalMs !== undefined &&
      options.refreshIntervalMs > 0
    ) {
      this.refreshTimer = setInterval(() => void this.refresh(), options.refreshIntervalMs);
      this.refreshTimer.unref?.();
    }
  }

  get items(): readonly PendingReviewItem[] {
    return this.itemsState;
  }

  get pendingMeta(): PendingMeta | undefined {
    return this.meta;
  }

  get cursor(): number {
    const cards = this.cards();
    const index = cards.findIndex((card) => card.key === this.cursorKey);
    return Math.max(index, 0);
  }

  get selectedIds(): string[] {
    return [...this.checked];
  }

  get isFinished(): boolean {
    return this.finished;
  }

  get resultMessage(): string | undefined {
    return this.result;
  }

  get resultOk(): boolean {
    return this.resultOkState;
  }

  get mode(): "list" | "detail" {
    return this.viewMode;
  }

  get detailKey(): string | undefined {
    return this.detailCardKeyValue;
  }

  get detailCardKey(): string | undefined {
    return this.detailCardKeyValue;
  }

  get detailScroll(): number {
    return this.detailScrollValue;
  }

  get detailScrollOffset(): number {
    return this.detailScrollValue;
  }

  get detailLineCount(): number {
    const card = this.detailCard();
    if (card === undefined) return 0;
    const width = this.lastContentWidth > 0 ? this.lastContentWidth : 76;
    return this.detailLinesFor(card, width).length;
  }

  invalidate(): void {
    this.detailCache = undefined;
    this.lastRenderTargets = [];
  }

  async refresh(): Promise<void> {
    if (this.finished || this.busy || this.refreshInFlight) return;
    if (this.options.refresh === undefined) {
      this.syncSources();
      this.requestRender();
      return;
    }
    this.refreshInFlight = true;
    try {
      await this.options.refresh();
      this.refreshError = undefined;
    } catch (error) {
      this.refreshError = `Refresh failed: ${errorMessage(error)}`;
    } finally {
      this.refreshInFlight = false;
    }
    if (this.finished) return;
    this.syncSources();
    this.requestRender();
  }

  handleInput(data: string): void {
    if (this.finished) return;
    if (this.rejectFlow !== undefined) {
      this.handleRejectFlowInput(data);
      return;
    }
    if (this.busy) return;
    if (this.filterInput) {
      this.handleFilterInput(data);
      return;
    }
    if (this.viewMode === "detail") {
      this.handleDetailInput(data);
      return;
    }
    this.handleListInput(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.finished || this.busy || this.rejectFlow !== undefined) return undefined;
    if (this.viewMode === "detail") {
      if (event.type !== "wheel") return undefined;
      const delta = event.wheelDelta ?? 0;
      if (delta === 0) return undefined;
      this.scrollDetailBy(delta * 3);
      return { handled: true, render: true };
    }

    if (event.type === "wheel") {
      const delta = event.wheelDelta ?? 0;
      if (delta === 0) return undefined;
      this.scrollListBy(delta);
      return { handled: true, render: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    const target = this.lastRenderTargets.find((entry) => entry.line === event.y);
    if (target === undefined) return undefined;
    const card = this.cards().find((candidate) => candidate.key === target.cardKey);
    if (card === undefined) return undefined;
    this.cursorKey = card.key;
    this.manualScroll = false;
    this.centerCursor = false;
    if ((event.clickCount ?? 0) >= 2) {
      this.openDetail(card);
    } else {
      this.requestRender();
    }
    return { handled: true, render: true };
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(20, Math.floor(width));
    const contentWidth = Math.max(1, safeWidth - 4);
    this.lastContentWidth = contentWidth;
    const style = this.frameStyle(safeWidth, contentWidth);
    const cards = this.cards();

    if (this.rejectFlow !== undefined) {
      return this.renderRejectFrame(this.rejectFlow, style);
    }

    const allCards = this.allCards();
    const statusLines = this.currentStatusLines(allCards, style);
    const selectedCard =
      this.viewMode === "detail"
        ? this.detailCard()
        : (cards.find((card) => card.key === this.cursorKey) ?? cards[0]);
    const hintLines = this.currentHintLines(selectedCard, style);
    const terminalRows = this.terminalRows();

    if (this.viewMode === "detail" && selectedCard !== undefined) {
      return this.renderDetailFrame(selectedCard, style, statusLines, hintLines, terminalRows);
    }
    return this.renderListFrame(cards, allCards, style, statusLines, hintLines, terminalRows);
  }

  private frameStyle(safeWidth: number, contentWidth: number): PendingFrameStyle {
    return {
      theme: this.options.theme,
      overlay: this.options.overlay === true,
      paint: this.paint.bind(this),
      bold: this.bold.bind(this),
      safeWidth,
      contentWidth,
    };
  }

  private currentStatusLines(allCards: readonly Card[], style: PendingFrameStyle): string[] {
    return buildPendingStatusLines({
      maxPending: this.options.maxPending,
      summary: this.summary,
      allCards,
      displayState: (card) => this.displayCard(card).state,
      meta: this.meta,
      refreshError: this.refreshError,
      busy: this.busy,
      notice: this.notice,
      result: this.result,
      resultOk: this.resultOkState,
      contentWidth: style.contentWidth,
      paint: style.paint,
    });
  }

  private currentHintLines(selectedCard: Card | undefined, style: PendingFrameStyle): string[] {
    const selectedReadOnly =
      this.viewMode === "detail" &&
      selectedCard !== undefined &&
      this.blockedAction(selectedCard, "confirm") !== undefined &&
      this.blockedAction(selectedCard, "reject") !== undefined;
    return buildPendingHintLines({
      viewMode: this.viewMode,
      rejectFlow: this.rejectFlow,
      selected: selectedCard,
      selectedReadOnly,
      filterQuery: this.filterQuery,
      filterInput: this.filterInput,
      contentWidth: style.contentWidth,
      safeWidth: style.safeWidth,
      paint: style.paint,
    });
  }

  private renderRejectFrame(flow: RejectFlow, style: PendingFrameStyle): string[] {
    this.lastRenderTargets = [];
    return buildPendingRejectFrame({ flow, terminalRows: this.terminalRows(), style });
  }

  private renderDetailFrame(
    card: Card,
    style: PendingFrameStyle,
    statusLines: readonly string[],
    hintLines: readonly string[],
    terminalRows: number | undefined,
  ): string[] {
    const filterLines = this.filterLines(style.contentWidth).filter(() => !this.filterInput);
    const detailLines = this.detailLinesFor(card, style.contentWidth);
    const result = buildPendingDetailFrame({
      card,
      display: this.displayCard(card),
      detailLines,
      filterLines,
      statusLines,
      hintLines,
      detailRows: this.detailRows,
      detailScroll: this.detailScrollValue,
      terminalRows,
      style,
    });
    this.lastDetailVisible = result.visible;
    this.detailScrollValue = result.detailScroll;
    this.lastRenderTargets = [];
    return result.lines;
  }

  private renderListFrame(
    cards: readonly Card[],
    allCards: readonly Card[],
    style: PendingFrameStyle,
    statusLines: readonly string[],
    hintLines: readonly string[],
    terminalRows: number | undefined,
  ): string[] {
    const filterLines = this.filterLines(style.contentWidth);
    const dateNow = this.options.now?.() ?? Date.now();
    const result = buildPendingListFrame({
      cards,
      allCards,
      filterLines,
      statusLines,
      hintLines,
      cursorKey: this.cursorKey,
      checked: this.checked,
      meta: this.meta,
      displayCard: (card) => this.displayCard(card),
      displayState: (card) => this.displayCard(card).state,
      visibleRows: this.visibleRows,
      terminalRows,
      manualScroll: this.manualScroll,
      centerCursor: this.centerCursor,
      listScrollStart: this.listScrollStart,
      nowMs: dateNow,
      style,
    });
    this.listScrollStart = result.listScrollStart;
    this.centerCursor = result.centerCursor;
    this.lastListWindowCount = result.lastListWindowCount;
    this.lastRenderTargets = result.targets;
    return result.lines;
  }

  private paint(color: PaintColor, text: string): string {
    const candidates: readonly ThemeColor[] =
      color === "syntaxVariable"
        ? ["syntaxVariable", "mdLink"]
        : color === "syntaxString"
          ? ["syntaxString", "warning"]
          : [color];
    for (const candidate of candidates) {
      try {
        return this.options.theme.fg(candidate as ThemeColor, text);
      } catch {
        // Optional token omitted by a custom theme: try the fallback token.
      }
    }
    return text;
  }

  private bold(text: string): string {
    return this.options.theme.bold(text);
  }

  private terminalRows(): number | undefined {
    const rows = this.options.getTerminalRows?.();
    if (rows === undefined || !Number.isFinite(rows) || rows <= 0) return undefined;
    return Math.floor(rows);
  }

  private handleListInput(data: string): void {
    const isCancel = data === "\x1b" || this.keyMatches(data, "tui.select.cancel");
    if (isCancel) {
      if (this.filterQuery !== "") {
        this.clearFilter();
        return;
      }
      this.finish();
      return;
    }
    if (data === "q") {
      this.finish();
      return;
    }
    if (data === "/") {
      this.filterInput = true;
      this.filterDraft = this.filterQuery;
      this.filterDraftBackup = this.filterQuery;
      this.notice = undefined;
      this.requestRender();
      return;
    }

    const cards = this.cards();
    if (cards.length === 0) {
      if (this.keyMatches(data, "tui.select.confirm") && this.filterQuery === "") this.finish();
      return;
    }

    const pageSize = Math.max(1, this.lastListWindowCount || this.visibleRows);
    if (
      this.keyMatches(data, "tui.select.pageUp") ||
      data === "\x1b[5~" ||
      data === "pageup" ||
      data === "u"
    ) {
      this.scrollListBy(-pageSize);
      return;
    }
    if (this.keyMatches(data, "tui.select.pageDown") || data === "\x1b[6~" || data === "pagedown") {
      this.scrollListBy(pageSize);
      return;
    }
    if (
      this.keyMatches(data, "tui.select.up") ||
      data === "up" ||
      data === "k" ||
      data === "\x1b[A"
    ) {
      this.moveCursor(-1);
      return;
    }
    if (
      this.keyMatches(data, "tui.select.down") ||
      data === "down" ||
      data === "j" ||
      data === "\x1b[B"
    ) {
      this.moveCursor(1);
      return;
    }
    const card = this.currentCard();
    if (card === undefined) return;
    if (
      this.keyMatches(data, "tui.select.confirm") ||
      data === "\r" ||
      data === "\n" ||
      data === "enter"
    ) {
      this.openDetail(card);
      return;
    }
    if (data === " ") {
      this.toggleMark(card);
      return;
    }
    if (data === "a") {
      this.toggleAll(cards);
      return;
    }
    if (data === "y") {
      void this.runCard(card, "confirm");
      return;
    }
    if (data === "c") {
      void this.runMarked("confirm");
      return;
    }
    if (data === "x") {
      void this.runMarked("reject");
      return;
    }
    if (data === "r") {
      const blocked = this.blockedAction(card, "reject");
      if (blocked !== undefined) {
        this.result = blocked;
        this.resultOkState = false;
        this.requestRender();
        return;
      }
      this.startRejectFlow(card);
    }
  }
  private handleDetailInput(data: string): void {
    const card = this.detailCard();
    if (card === undefined) return;
    if (data === "q") {
      this.finish();
      return;
    }
    if (
      this.keyMatches(data, "tui.select.cancel") ||
      data === "b" ||
      data === "h" ||
      data === "left" ||
      data === "\x1b[D"
    ) {
      this.backToList();
      return;
    }
    if (this.keyMatches(data, "tui.select.up") || data === "k" || data === "\x1b[A") {
      this.scrollDetailBy(-1);
      return;
    }
    if (this.keyMatches(data, "tui.select.down") || data === "j" || data === "\x1b[B") {
      this.scrollDetailBy(1);
      return;
    }
    const page = Math.max(1, this.lastDetailVisible || this.detailRows);
    if (this.keyMatches(data, "tui.select.pageUp") || data === "\x1b[5~" || data === "pageup") {
      this.scrollDetailBy(-page);
      return;
    }
    if (this.keyMatches(data, "tui.select.pageDown") || data === "\x1b[6~" || data === "pagedown") {
      this.scrollDetailBy(page);
      return;
    }
    if (data === "g" || data === "home" || data === "\x1b[H" || data === "\x1b[1~") {
      this.scrollDetailTo(0);
      return;
    }
    if (data === "G" || data === "end" || data === "\x1b[F" || data === "\x1b[4~") {
      this.scrollDetailTo(Number.POSITIVE_INFINITY);
      return;
    }
    if (data === "y") {
      void this.runCard(card, "confirm", undefined, true);
      return;
    }
    if (data === "r") {
      const blocked = this.blockedAction(card, "reject");
      if (blocked !== undefined) {
        this.result = blocked;
        this.resultOkState = false;
        this.requestRender();
        return;
      }
      this.startRejectFlow(card);
    }
  }

  private handleRejectFlowInput(data: string): void {
    const flow = this.rejectFlow;
    if (flow === undefined) return;
    if (flow.step === "code") {
      if (this.keyMatches(data, "tui.select.cancel")) {
        this.rejectFlow = undefined;
        this.requestRender();
        return;
      }
      if (
        data === "0" ||
        data === "s" ||
        this.keyMatches(data, "tui.select.confirm") ||
        data === "\r" ||
        data === "\n" ||
        data === "enter"
      ) {
        this.rejectFlow = undefined;
        const card = this.allCards().find((candidate) => candidate.key === flow.cardKey);
        if (card !== undefined) void this.runCard(card, "reject", undefined, flow.fromDetail);
        return;
      }
      if (/^[1-8]$/.test(data)) {
        const code = REJECTION_CODES[Number(data) - 1];
        if (code !== undefined) {
          this.rejectFlow = { ...flow, step: "note", code, note: "" };
          this.requestRender();
        }
      }
      return;
    }
    if (this.keyMatches(data, "tui.select.cancel")) {
      this.submitRejectFlow();
      return;
    }
    if (
      this.keyMatches(data, "tui.select.confirm") ||
      data === "\r" ||
      data === "\n" ||
      data === "enter"
    ) {
      this.submitRejectFlow();
      return;
    }
    if (data === "\x7f" || data === "\b") {
      flow.note = Array.from(flow.note).slice(0, -1).join("");
      this.requestRender();
      return;
    }
    if (!data.startsWith("\x1b")) {
      const clean = cleanTypedInput(data);
      if (clean !== "") {
        flow.note = Array.from(flow.note + clean)
          .slice(0, 200)
          .join("");
        this.requestRender();
      }
    }
  }

  private submitRejectFlow(): void {
    const flow = this.rejectFlow;
    if (flow === undefined) return;
    this.rejectFlow = undefined;
    const card = this.allCards().find((candidate) => candidate.key === flow.cardKey);
    if (card === undefined) {
      this.requestRender();
      return;
    }
    let rejection: RejectionInput = {};
    if (flow.step === "note") {
      const note = flow.note.trim();
      rejection = {
        ...(flow.code === undefined ? {} : { code: flow.code }),
        ...(note === "" ? {} : { note }),
      };
    }
    void this.runCard(card, "reject", rejection, flow.fromDetail);
  }

  private startRejectFlow(card: Card): void {
    const fromDetail = this.viewMode === "detail";
    if (!this.rejectReasonFlow) {
      void this.runCard(card, "reject", undefined, fromDetail);
      return;
    }
    this.rejectFlow = { cardKey: card.key, step: "code", note: "", fromDetail };
    this.requestRender();
  }

  private openDetail(card: Card): void {
    this.viewMode = "detail";
    this.detailCardKeyValue = card.key;
    this.detailScrollValue = 0;
    this.notice = undefined;
    this.detailCache = undefined;
    this.requestRender();
  }

  private backToList(): void {
    this.viewMode = "list";
    this.detailCardKeyValue = undefined;
    this.detailScrollValue = 0;
    this.requestRender();
  }

  private detailCard(): Card | undefined {
    if (this.detailCardKeyValue === undefined) return undefined;
    return this.allCards().find((card) => card.key === this.detailCardKeyValue);
  }

  private detailLinesFor(card: Card, width: number): readonly string[] {
    const display = this.displayCard(card);
    const blockedConfirm = this.blockedAction(card, "confirm");
    const blockedReject = this.blockedAction(card, "reject");
    const fingerprint = [
      JSON.stringify(card),
      display.state,
      display.detail ?? "",
      blockedConfirm ?? "",
      blockedReject ?? "",
      String(this.descriptionLimit),
      String(this.contentLimit),
    ].join("\u0000");
    if (
      this.detailCache !== undefined &&
      this.detailCache.key === card.key &&
      this.detailCache.width === width &&
      this.detailCache.fingerprint === fingerprint
    ) {
      return this.detailCache.lines;
    }
    const lines = buildDetailLines(card, display, {
      width,
      paint: this.paint.bind(this),
      bold: this.bold.bind(this),
      descriptionLimit: this.descriptionLimit,
      contentLimit: this.contentLimit,
      ...(blockedConfirm === undefined ? {} : { blockedConfirm }),
      ...(blockedReject === undefined ? {} : { blockedReject }),
    });
    this.detailCache = {
      key: card.key,
      fingerprint,
      width,
      lines,
    };
    return lines;
  }

  private scrollListBy(delta: number): void {
    const cards = this.cards();
    if (cards.length === 0 || delta === 0) return;
    const maxStart = Math.max(0, cards.length - 1);
    const next = Math.max(0, Math.min(this.listScrollStart + delta, maxStart));
    this.manualScroll = true;
    this.centerCursor = false;
    if (next !== this.listScrollStart) this.listScrollStart = next;
    this.requestRender();
  }

  private scrollDetailBy(delta: number): void {
    const card = this.detailCard();
    if (card === undefined || delta === 0) return;
    const width = this.lastContentWidth > 0 ? this.lastContentWidth : 76;
    const total = this.detailLinesFor(card, width).length;
    const visible = this.lastDetailVisible > 0 ? this.lastDetailVisible : this.detailRows;
    const max = Math.max(0, total - visible);
    const bounded = Math.max(-MAX_DETAIL_SCROLL_STEP, Math.min(MAX_DETAIL_SCROLL_STEP, delta));
    const next = Math.max(0, Math.min(this.detailScrollValue + bounded, max));
    if (next !== this.detailScrollValue) {
      this.detailScrollValue = next;
      this.requestRender();
    }
  }

  private scrollDetailTo(position: number): void {
    const card = this.detailCard();
    if (card === undefined) return;
    const width = this.lastContentWidth > 0 ? this.lastContentWidth : 76;
    const total = this.detailLinesFor(card, width).length;
    const visible = this.lastDetailVisible > 0 ? this.lastDetailVisible : this.detailRows;
    const max = Math.max(0, total - visible);
    const next = Math.max(0, Math.min(position, max));
    if (next !== this.detailScrollValue) {
      this.detailScrollValue = next;
      this.requestRender();
    }
  }

  private currentCard(): Card | undefined {
    const cards = this.cards();
    return cards.find((card) => card.key === this.cursorKey) ?? cards[0];
  }

  private allCards(): Card[] {
    const cards: Card[] = [];
    for (const item of this.itemsState) {
      const sanitized = sanitizeCard(item);
      const card: Card = { ...sanitized, key: this.cardKey(item) };
      if (this.options.includeHistory !== true && isHistoryState(card.state)) continue;
      cards.push(card);
    }
    return cards;
  }

  private cards(): Card[] {
    const all = this.allCards();
    const query = this.filterQuery.trim();
    if (query === "") return all;
    return all.filter((card) => this.matchesFilter(card));
  }

  private matchesFilter(card: Card): boolean {
    const terms = this.filterQuery.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return true;
    const display = this.displayCard(card);
    const haystack = [
      card.id,
      card.title,
      card.summary,
      display.state,
      display.detail ?? "",
      card.sourceLabel,
      ...card.operations.flatMap((op) => [
        op.scope,
        op.domain ?? "",
        op.action,
        op.category ?? "",
        op.name,
      ]),
    ]
      .join("\n")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  }

  private filterLines(contentWidth: number): string[] {
    if (this.filterInput) {
      const counts = this.paint(
        "dim",
        ` (${this.cards().length}/${this.allCards().length}) · Enter apply · Esc cancel`,
      );
      return [
        clipWidth(
          `${this.paint("accent", "Filter:")}${this.paint("text", ` ${this.filterDraft}`)}${counts}`,
          contentWidth,
        ),
      ];
    }
    if (this.filterQuery !== "") {
      return [
        clipWidth(
          `${this.paint("accent", `Filter: ${this.filterQuery} (${this.cards().length}/${this.allCards().length})`)} ${this.paint("dim", "· Esc clear")}`,
          contentWidth,
        ),
      ];
    }
    return [];
  }

  private handleFilterInput(data: string): void {
    if (data === "\x1b" || this.keyMatches(data, "tui.select.cancel")) {
      this.filterQuery = this.filterDraftBackup;
      this.filterDraft = this.filterDraftBackup;
      this.filterInput = false;
      this.clampCursorToVisible();
      this.requestRender();
      return;
    }
    if (
      this.keyMatches(data, "tui.select.confirm") ||
      data === "\r" ||
      data === "\n" ||
      data === "enter"
    ) {
      this.filterQuery = this.filterDraft;
      this.filterInput = false;
      this.clampCursorToVisible();
      this.requestRender();
      return;
    }
    if (data === "\x15") {
      this.filterDraft = "";
      this.filterQuery = "";
      this.clampCursorToVisible();
      this.requestRender();
      return;
    }
    if (data === "\x7f" || data === "\b") {
      this.filterDraft = Array.from(this.filterDraft).slice(0, -1).join("");
      this.filterQuery = this.filterDraft;
      this.clampCursorToVisible();
      this.requestRender();
      return;
    }
    if (data.startsWith("\x1b")) return;
    const clean = cleanTypedInput(data);
    if (clean === "") return;
    this.filterDraft = Array.from(this.filterDraft + clean)
      .slice(0, 120)
      .join("");
    this.filterQuery = this.filterDraft;
    this.clampCursorToVisible();
    this.requestRender();
  }

  private clearFilter(): void {
    this.filterQuery = "";
    this.filterDraft = "";
    this.filterDraftBackup = "";
    this.filterInput = false;
    this.clampCursorToVisible();
    this.requestRender();
  }

  private clampCursorToVisible(): void {
    const visible = this.cards();
    if (visible.some((card) => card.key === this.cursorKey)) return;
    this.cursorKey = visible[0]?.key;
    this.listScrollStart = 0;
    this.manualScroll = false;
    this.centerCursor = true;
  }

  private cardKey(item: PendingReviewItem): string {
    return `${item.shape === "bundle" ? "bundle" : "single"}:${item.id}`;
  }

  private displayCard(card: Card): CardDisplay {
    const override = this.overrides.get(card.id);
    if (override !== undefined) {
      return {
        state: override.state,
        detail:
          override.detail ??
          card.stateDetail ??
          (card.state === "quarantine" ? card.quarantine : undefined),
      };
    }
    return {
      state: card.state,
      detail: card.stateDetail ?? (card.state === "quarantine" ? card.quarantine : undefined),
    };
  }

  private toggleMark(card: Card): void {
    if (this.checked.has(card.id)) this.checked.delete(card.id);
    else this.checked.add(card.id);
    this.requestRender();
  }

  private toggleAll(cards: readonly Card[]): void {
    if (cards.length === 0) return;
    if (cards.every((card) => this.checked.has(card.id))) {
      for (const card of cards) this.checked.delete(card.id);
    } else {
      for (const card of cards) this.checked.add(card.id);
    }
    this.requestRender();
  }

  private blockedAction(card: Card, action: "confirm" | "reject"): string | undefined {
    const display = this.displayCard(card);
    return pendingReviewBlockedReason(card, display.state, action);
  }

  private async runMarked(action: "confirm" | "reject"): Promise<void> {
    const cards = this.cards().filter((card) => this.checked.has(card.id));
    if (cards.length === 0) {
      this.result = "No items marked; press space to mark visible items first.";
      this.resultOkState = false;
      this.requestRender();
      return;
    }
    await this.runCards(cards, action);
  }

  private async runCard(
    card: Card,
    action: "confirm" | "reject",
    rejection?: RejectionInput,
    returnToList = false,
  ): Promise<void> {
    await this.runCards([card], action, rejection, returnToList);
  }

  private async runCards(
    cards: readonly Card[],
    action: "confirm" | "reject",
    rejection?: RejectionInput,
    returnToList = false,
  ): Promise<void> {
    if (this.busy || cards.length === 0) return;
    const outcomes: Array<{ id: string; outcome: PendingActionResult }> = [];
    this.busy = true;
    this.requestRender();
    try {
      for (const card of cards) {
        const blocked = this.blockedAction(card, action);
        if (blocked !== undefined) {
          outcomes.push({ id: card.id, outcome: { ok: false, message: blocked } });
          continue;
        }
        let outcome: PendingActionResult;
        try {
          outcome = await this.executeCard(card, action, rejection);
        } catch (error) {
          outcome = {
            ok: false,
            message:
              card.shape === "bundle"
                ? `Proposal bundle ${card.id} failed: ${errorMessage(error)}`
                : `Pending write ${card.id} failed: ${errorMessage(error)}`,
            state: "error",
          };
        }
        if (outcome.ok) {
          this.overrides.delete(card.id);
          this.checked.delete(card.id);
        } else {
          this.overrides.set(card.id, {
            state: outcome.state ?? "error",
            detail: outcome.message,
            ...(card.revision === undefined ? {} : { revision: card.revision }),
          });
        }
        outcomes.push({ id: card.id, outcome });
        try {
          await this.options.onChanged?.();
        } catch {
          // Refresh warnings are surfaced by the next refresh pass.
        }
      }
    } finally {
      this.busy = false;
    }
    this.syncSources();
    if (outcomes.length === 1 && outcomes[0] !== undefined) {
      this.result = outcomes[0].outcome.message;
      this.resultOkState = outcomes[0].outcome.ok;
    } else {
      this.resultOkState = outcomes.every((entry) => entry.outcome.ok);
      this.result = outcomes.map((entry) => `${entry.id}: ${entry.outcome.message}`).join(" | ");
    }
    this.requestRender();
    const allOk = outcomes.every((entry) => entry.outcome.ok);
    const hasUnresolved = this.allCards().some(
      (card) => this.displayCard(card).state !== "applied",
    );
    if (!hasUnresolved && allOk) {
      this.finish();
      return;
    }
    if (returnToList && allOk && this.viewMode === "detail") this.backToList();
  }

  private async executeCard(
    card: Card,
    action: "confirm" | "reject",
    rejection?: RejectionInput,
  ): Promise<PendingActionResult> {
    if (action === "confirm") return this.options.pendingReview.confirm(card.id);
    return this.options.pendingReview.reject(card.id, rejection);
  }

  private syncSources(): void {
    const oldCards = this.allCards();
    const oldIndex = Math.max(
      0,
      oldCards.findIndex((card) => card.key === this.cursorKey),
    );
    const oldDetailKey = this.detailCardKeyValue;
    const oldDetailCard =
      oldDetailKey === undefined ? undefined : oldCards.find((card) => card.key === oldDetailKey);

    this.itemsState = this.options.pendingReview.listItems();
    this.meta = this.options.pendingReview.meta();
    this.summary = this.options.pendingReview.summary();

    const liveAll = this.allCards();
    const liveIds = new Set(liveAll.map((card) => card.id));

    for (const id of [...this.checked]) {
      if (!liveIds.has(id)) this.checked.delete(id);
    }
    for (const [id, override] of this.overrides) {
      const live = liveAll.find((card) => card.id === id);
      if (live === undefined || override.revision !== live.revision) {
        this.overrides.delete(id);
      }
    }

    if (oldDetailKey !== undefined) {
      const liveDetail = liveAll.find((card) => card.key === oldDetailKey);
      if (liveDetail === undefined) {
        const missingId = oldDetailCard?.id ?? oldDetailKey;
        this.notice = `Review item ${missingId} is no longer available.`;
        this.viewMode = "list";
        this.detailCardKeyValue = undefined;
        this.detailScrollValue = 0;
        this.detailCache = undefined;
      } else {
        if (oldDetailCard?.revision !== liveDetail.revision) {
          this.detailCache = undefined;
          const width = this.lastContentWidth > 0 ? this.lastContentWidth : 76;
          const total = this.detailLinesFor(liveDetail, width).length;
          const visible = this.lastDetailVisible > 0 ? this.lastDetailVisible : this.detailRows;
          this.detailScrollValue = Math.max(
            0,
            Math.min(this.detailScrollValue, Math.max(0, total - visible)),
          );
        }
      }
    }

    const liveVisible = this.cards();
    const liveKeys = new Set(liveVisible.map((card) => card.key));
    if (liveVisible.length === 0) {
      this.cursorKey = undefined;
      this.listScrollStart = 0;
      this.manualScroll = false;
      this.centerCursor = true;
      return;
    }
    if (this.cursorKey === undefined || !liveKeys.has(this.cursorKey)) {
      const next = liveVisible[Math.min(oldIndex, liveVisible.length - 1)] ?? liveVisible[0];
      this.cursorKey = next?.key;
      this.manualScroll = false;
      this.centerCursor = true;
    }
    this.listScrollStart = Math.max(
      0,
      Math.min(this.listScrollStart, Math.max(0, liveVisible.length - 1)),
    );
  }
  private moveCursor(delta: number): void {
    const cards = this.cards();
    if (cards.length === 0) return;
    const current = cards.findIndex((card) => card.key === this.cursorKey);
    const start = Math.max(current, 0);
    const next = (start + delta + cards.length) % cards.length;
    const card = cards[next];
    if (card === undefined) return;
    this.cursorKey = card.key;
    this.centerCursor = true;
    this.manualScroll = false;
    this.requestRender();
  }

  private keyMatches(data: string, binding: string): boolean {
    return this.options.keybindings.matches(data, binding);
  }

  private requestRender(): void {
    this.options.requestRender?.();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.refreshTimer !== undefined) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.options.done();
  }
}
