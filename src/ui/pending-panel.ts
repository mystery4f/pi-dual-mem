/**
 * Pending review panel: list view with a bounded item window, detail view with
 * independent line scrolling, reject-reason sub-screen, and terminal-height
 * budgeting. Read-only over data sources; actions still go through callbacks.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { BundleOperation } from "../bundle-store.js";
import { DEFAULT_DESCRIPTION_CHAR_LIMIT, DEFAULT_ENTRY_BODY_CHAR_LIMIT } from "../config.js";
import {
  formatPendingBacklogWarningForCount,
  type PendingSummary,
  type PendingWrite,
} from "../pending.js";
import type { PendingBundleEntry, PendingBundleState, PendingMeta } from "../pending-bundles.js";
import {
  REJECTION_CODES,
  type RejectionCode,
  type RejectionInput,
  type ReviewItem,
  type ReviewOperation,
  reviewItemTitle,
  reviewOperationFromBundle,
  reviewOperationTarget,
} from "../review-store.js";
import { buildDetailLines } from "./pending-panel-detail.js";
import {
  buildHeaderSegments,
  buildListRow,
  type Card,
  type CardDisplay,
  type CardOperation,
  type CardSource,
  clipCell,
  domainsOf,
  fitHeaderSegments,
  type Paint,
  type PaintColor,
  sanitizeCard,
  sanitizeDisplayText,
  stateColor,
} from "./pending-panel-format.js";

export interface PendingPanelKeybindings {
  matches(data: string, binding: string): boolean;
}

export interface PendingActionResult {
  readonly ok: boolean;
  readonly message: string;
  readonly state?: PendingBundleState;
}

export interface PendingPanelLimits {
  readonly description?: number;
  readonly content?: number;
}

export interface PendingPanelOptions {
  readonly theme: Theme;
  readonly keybindings: PendingPanelKeybindings;
  readonly getItems: () => readonly PendingWrite[];
  readonly getBundles?: () => readonly PendingBundleEntry[];
  readonly getReviewItems?: () => readonly ReviewItem[];
  readonly getMeta?: () => PendingMeta | undefined;
  /** Optional live pending summary; falls back to the panel's pending card count. */
  readonly getPendingSummary?: () => PendingSummary | undefined;
  readonly confirm: (item: PendingWrite) => Promise<PendingActionResult>;
  readonly reject: (
    item: PendingWrite,
    rejection?: RejectionInput,
  ) => Promise<PendingActionResult> | PendingActionResult;
  readonly confirmBundle?: (entry: PendingBundleEntry) => Promise<PendingActionResult>;
  readonly rejectBundle?: (
    entry: PendingBundleEntry,
    rejection?: RejectionInput,
  ) => Promise<PendingActionResult> | PendingActionResult;
  readonly confirmReviewItem?: (item: ReviewItem) => Promise<PendingActionResult>;
  readonly rejectReviewItem?: (
    item: ReviewItem,
    rejection?: RejectionInput,
  ) => Promise<PendingActionResult> | PendingActionResult;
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

function clampInt(value: number, min: number, max: number): number {
  const floored = Math.floor(value);
  if (!Number.isFinite(floored)) return min;
  return Math.max(min, Math.min(max, floored));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class PendingPanel implements Component {
  readonly capturesViewportInput = true;

  private readonly options: PendingPanelOptions;
  private itemsState: readonly PendingWrite[];
  private bundlesState: readonly PendingBundleEntry[];
  private reviewItemsState: readonly ReviewItem[];
  private meta: PendingMeta | undefined;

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
    this.itemsState = options.getItems();
    this.bundlesState = options.getBundles?.() ?? [];
    this.reviewItemsState = options.getReviewItems?.() ?? [];
    this.meta = options.getMeta?.();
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

  get items(): readonly PendingWrite[] {
    return this.itemsState;
  }

  get bundles(): readonly PendingBundleEntry[] {
    return this.bundlesState;
  }

  get reviewItems(): readonly ReviewItem[] {
    return this.reviewItemsState;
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
    const paint = this.paint.bind(this);
    const bold = this.bold.bind(this);
    const cards = this.cards();

    if (this.rejectFlow !== undefined) {
      return this.renderRejectFlow(safeWidth, contentWidth, paint);
    }

    const statusLines = this.statusLines(contentWidth, paint);
    const selectedCard =
      this.viewMode === "detail"
        ? this.detailCard()
        : (cards.find((card) => card.key === this.cursorKey) ?? cards[0]);
    const hintLines = this.hintLines(contentWidth, safeWidth, paint, selectedCard);
    const terminalRows = this.terminalRows();

    if (this.viewMode === "detail" && selectedCard !== undefined) {
      return this.renderDetailFrame(
        selectedCard,
        safeWidth,
        contentWidth,
        paint,
        statusLines,
        hintLines,
        terminalRows,
      );
    }
    return this.renderListFrame(
      cards,
      safeWidth,
      contentWidth,
      paint,
      bold,
      statusLines,
      hintLines,
      terminalRows,
    );
  }

  private renderListFrame(
    cards: readonly Card[],
    safeWidth: number,
    contentWidth: number,
    paint: Paint,
    bold: (text: string) => string,
    statusLines: readonly string[],
    hintLines: readonly string[],
    terminalRows: number | undefined,
  ): string[] {
    const lines: string[] = [];
    const targets: RenderTarget[] = [];
    const dateNow = this.options.now?.() ?? Date.now();

    if (cards.length === 0) {
      const segments = buildHeaderSegments({
        cards,
        displayState: (card) => this.displayCard(card).state,
        checkedCount: this.checked.size,
        meta: this.meta,
      });
      const maxTitle = Math.max(1, safeWidth - 6);
      const titleStyled = fitHeaderSegments(segments, maxTitle, paint);
      lines.push(this.topBorder(titleStyled, undefined, safeWidth));
      lines.push(this.bodyRow(paint("muted", "No pending writes."), safeWidth));
      for (const line of statusLines) lines.push(this.bodyRow(line, safeWidth));
      for (const line of hintLines) lines.push(this.bodyRow(line, safeWidth));
      lines.push(this.bottomBorder(safeWidth));
      this.lastRenderTargets = [];
      return lines;
    }

    const allRows = cards.map((card) => {
      const display = this.displayCard(card);
      return {
        card,
        lines: buildListRow(card, display, {
          width: contentWidth,
          focused: card.key === this.cursorKey,
          checked: this.checked.has(card.id),
          paint,
          bold,
          nowMs: dateNow,
        }),
      };
    });

    let contentBudget = this.visibleRows;
    if (terminalRows !== undefined) {
      const available = terminalRows - 2 - statusLines.length - hintLines.length - 2;
      contentBudget = clampInt(Math.min(this.visibleRows, available), 3, this.visibleRows);
    }
    const totalLines = allRows.reduce((sum, row) => sum + row.lines.length, 0);
    const windowedBySize = totalLines > contentBudget;
    let start = 0;
    let end = cards.length;
    if (windowedBySize) {
      const cursorIndex = Math.max(
        0,
        cards.findIndex((card) => card.key === this.cursorKey),
      );
      const buildEnd = (from: number): number => {
        let used = 0;
        let index = from;
        while (index < allRows.length) {
          const row = allRows[index];
          if (row === undefined) break;
          if (used + row.lines.length > contentBudget) break;
          used += row.lines.length;
          index += 1;
        }
        return index;
      };
      if (this.manualScroll) {
        start = Math.max(0, Math.min(this.listScrollStart, cards.length - 1));
        end = buildEnd(start);
        if (end <= start) end = Math.min(cards.length, start + 1);
      } else {
        if (this.centerCursor) {
          let candidate = cursorIndex;
          let used = allRows[cursorIndex]?.lines.length ?? 0;
          const half = Math.ceil(contentBudget / 2);
          while (candidate > 0) {
            const previous = allRows[candidate - 1];
            if (previous === undefined) break;
            if (used + previous.lines.length > contentBudget) break;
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
          this.centerCursor = false;
        } else {
          start = Math.max(0, Math.min(this.listScrollStart, cards.length - 1));
          end = buildEnd(start);
          if (!(cursorIndex >= start && cursorIndex < end)) {
            start = cursorIndex;
            end = buildEnd(start);
          }
        }
        this.listScrollStart = start;
      }
    }

    const currentIndex = Math.max(
      0,
      cards.findIndex((card) => card.key === this.cursorKey),
    );
    const windowed = windowedBySize && (start > 0 || end < cards.length);
    const position = windowed ? `${currentIndex + 1}/${cards.length}` : undefined;
    const posWidth = position === undefined ? 0 : 1 + visibleWidth(position);
    const maxTitle = Math.max(1, safeWidth - 6 - posWidth);
    const segments = buildHeaderSegments({
      cards,
      displayState: (card) => this.displayCard(card).state,
      checkedCount: this.checked.size,
      meta: this.meta,
    });
    const titleStyled = fitHeaderSegments(segments, maxTitle, paint);
    lines.push(this.topBorder(titleStyled, position, safeWidth));

    let visibleCount = 0;
    if (windowed && start > 0) {
      lines.push(this.bodyRow(paint("muted", `↑ ${start} more`), safeWidth));
    }
    for (let index = start; index < end; index += 1) {
      const row = allRows[index];
      if (row === undefined) continue;
      visibleCount += 1;
      for (const content of row.lines) {
        targets.push({ line: lines.length, cardKey: row.card.key });
        lines.push(this.bodyRow(content, safeWidth));
      }
    }
    if (windowed && end < cards.length) {
      lines.push(this.bodyRow(paint("muted", `↓ ${cards.length - end} more`), safeWidth));
    }
    this.lastListWindowCount = visibleCount;
    for (const line of statusLines) lines.push(this.bodyRow(line, safeWidth));
    for (const line of hintLines) lines.push(this.bodyRow(line, safeWidth));
    lines.push(this.bottomBorder(safeWidth));
    this.lastRenderTargets = targets;
    return this.clampToTerminal(lines, safeWidth, terminalRows, hintLines);
  }

  private renderDetailFrame(
    card: Card,
    safeWidth: number,
    contentWidth: number,
    paint: Paint,
    statusLines: readonly string[],
    hintLines: readonly string[],
    terminalRows: number | undefined,
  ): string[] {
    const lines: string[] = [];
    const display = this.displayCard(card);
    const _blockedConfirm = this.blockedAction(card, "confirm");
    const _blockedReject = this.blockedAction(card, "reject");
    const detailLines = this.detailLinesFor(card, contentWidth);
    const total = detailLines.length;

    let contentBudget = this.detailRows;
    if (terminalRows !== undefined) {
      const available = terminalRows - 2 - statusLines.length - hintLines.length - 2;
      contentBudget = clampInt(Math.min(this.detailRows, available), 3, this.detailRows);
    }
    const windowed = total > contentBudget;
    const visible = Math.min(total, contentBudget);
    this.lastDetailVisible = visible;
    const maxScroll = Math.max(0, total - visible);
    this.detailScrollValue = Math.max(0, Math.min(this.detailScrollValue, maxScroll));
    const start = this.detailScrollValue;
    const end = Math.min(total, start + visible);
    const position = windowed ? `${start + 1}–${end}/${total}` : undefined;
    const posWidth = position === undefined ? 0 : 1 + visibleWidth(position);
    const maxTitle = Math.max(1, safeWidth - 6 - posWidth);
    const stateText = `[${display.state}]`;
    const rawTitle = `Pending review · ${card.id} · ${stateText}`;
    const titleStyled =
      maxTitle <= visibleWidth(rawTitle)
        ? clipCell(paint("accent", rawTitle), maxTitle)
        : `${paint("accent", `Pending review · ${card.id} · `)}${paint(stateColor(display.state), stateText)}`;
    lines.push(this.topBorder(titleStyled, position, safeWidth));

    if (windowed && start > 0) {
      lines.push(this.bodyRow(paint("muted", `↑ ${start} lines above`), safeWidth));
    }
    for (let index = start; index < end; index += 1) {
      lines.push(this.bodyRow(detailLines[index] ?? "", safeWidth));
    }
    if (windowed && end < total) {
      lines.push(this.bodyRow(paint("muted", `↓ ${total - end} lines below`), safeWidth));
    }
    for (const line of statusLines) lines.push(this.bodyRow(line, safeWidth));
    for (const line of hintLines) lines.push(this.bodyRow(line, safeWidth));
    lines.push(this.bottomBorder(safeWidth));
    this.lastRenderTargets = [];
    return this.clampToTerminal(lines, safeWidth, terminalRows, hintLines);
  }

  private renderRejectFlow(safeWidth: number, contentWidth: number, paint: Paint): string[] {
    const body = this.rejectFlowBodyLines(contentWidth, paint);
    const hintText = this.rejectFlowHintText();
    const hintLines = wrapTextWithAnsi(paint("muted", hintText), contentWidth);
    const terminalRows = this.terminalRows();
    let visibleBody = body;
    if (terminalRows !== undefined) {
      const available = Math.max(1, terminalRows - 2 - hintLines.length);
      visibleBody = body.slice(0, available);
    }
    const maxTitle = Math.max(1, safeWidth - 6);
    const titleStyled = clipCell(paint("accent", "Reject reason"), maxTitle);
    const lines: string[] = [this.topBorder(titleStyled, undefined, safeWidth)];
    for (const line of visibleBody) lines.push(this.bodyRow(line, safeWidth));
    for (const line of hintLines) lines.push(this.bodyRow(line, safeWidth));
    lines.push(this.bottomBorder(safeWidth));
    this.lastRenderTargets = [];
    return this.clampToTerminal(lines, safeWidth, terminalRows, hintLines);
  }

  private clampToTerminal(
    lines: string[],
    safeWidth: number,
    terminalRows: number | undefined,
    hintLines: readonly string[],
  ): string[] {
    if (terminalRows === undefined || lines.length <= terminalRows) return lines;
    const keep = Math.max(2, terminalRows - hintLines.length - 1);
    const head = lines.slice(0, keep);
    const hintRows = hintLines.map((line) => this.bodyRow(line, safeWidth));
    const bottom = this.bottomBorder(safeWidth);
    const out = [...head, ...hintRows, bottom];
    return out.slice(0, terminalRows);
  }

  private themeFg(color: PaintColor, text: string): string {
    return this.options.theme.fg(color, text);
  }

  private paint(color: PaintColor, text: string): string {
    return this.themeFg(color, text);
  }

  private bold(text: string): string {
    return this.options.theme.bold(text);
  }

  private topBorder(titleStyled: string, position: string | undefined, width: number): string {
    const posPart = position === undefined ? "" : ` ${this.paint("muted", position)}`;
    const maxTitle = Math.max(1, width - 6 - (posPart === "" ? 0 : visibleWidth(posPart)));
    const fitted = truncateToWidth(titleStyled, maxTitle, "…", false);
    const filler = Math.max(
      1,
      width - 5 - visibleWidth(fitted) - (posPart === "" ? 0 : visibleWidth(posPart)),
    );
    return `${this.themeFg("border", "╭─ ")}${fitted}${posPart}${this.themeFg("border", ` ${"─".repeat(filler)}╮`)}`;
  }

  private bottomBorder(width: number): string {
    return this.themeFg("border", `╰${"─".repeat(Math.max(2, width - 2))}╯`);
  }

  private bodyRow(content: string, width: number): string {
    const cellWidth = Math.max(1, width - 4);
    const cell = clipCell(content, cellWidth);
    const padded = `${cell}${" ".repeat(Math.max(0, cellWidth - visibleWidth(cell)))}`;
    return `${this.themeFg("border", "│")} ${padded} ${this.themeFg("border", "│")}`;
  }

  private terminalRows(): number | undefined {
    const rows = this.options.getTerminalRows?.();
    if (rows === undefined || !Number.isFinite(rows) || rows <= 0) return undefined;
    return Math.floor(rows);
  }

  private statusLines(contentWidth: number, paint: Paint): string[] {
    const lines: string[] = [];
    const pushWrapped = (text: string, color?: PaintColor): void => {
      const safe = sanitizeDisplayText(text);
      for (const raw of safe.split("\n")) {
        if (raw === "") {
          lines.push("");
          continue;
        }
        const styled = color === undefined ? raw : paint(color, raw);
        for (const part of wrapTextWithAnsi(styled, contentWidth)) lines.push(part);
      }
    };
    if (this.options.maxPending !== undefined) {
      const pendingCount =
        this.options.getPendingSummary?.()?.total ??
        this.cards().filter((card) => this.displayCard(card).state === "pending").length;
      const warning = formatPendingBacklogWarningForCount(pendingCount, this.options.maxPending);
      if (warning !== undefined) pushWrapped(warning, "warning");
    }
    if (this.meta?.loadError !== undefined && this.meta.loadError !== "") {
      pushWrapped(this.meta.loadError, "error");
    }
    if (this.refreshError !== undefined && this.refreshError !== "") {
      pushWrapped(this.refreshError, "error");
    }
    if (this.busy) pushWrapped("Working…", "accent");
    if (this.notice !== undefined && this.notice !== "") {
      pushWrapped(this.notice, "muted");
    }
    if (this.result !== undefined) {
      pushWrapped(`Result: ${this.result}`, this.resultOkState ? "success" : "error");
    }
    return lines;
  }

  private hintLines(
    contentWidth: number,
    safeWidth: number,
    paint: Paint,
    selected: Card | undefined,
  ): string[] {
    const text = this.hintText(safeWidth, selected);
    return wrapTextWithAnsi(paint("muted", text), contentWidth);
  }

  private hintText(safeWidth: number, selected: Card | undefined): string {
    const short = safeWidth < 60;
    const wide = safeWidth >= 76;
    if (this.viewMode === "detail") {
      if (selected === undefined) return "Esc back · q close";
      const readOnly =
        this.blockedAction(selected, "confirm") !== undefined &&
        this.blockedAction(selected, "reject") !== undefined;
      if (short) {
        return readOnly
          ? "jk scroll · PgUp/PgDn · Esc back · q close (read-only)"
          : "jk scroll · PgUp/PgDn · Esc back";
      }
      if (readOnly) {
        return "↑↓/jk scroll · PgUp/PgDn page · Esc back · q close (read-only)";
      }
      const bundleSuffix = selected.kind === "bundle" ? " bundle" : "";
      return wide
        ? `↑↓/jk scroll · PgUp/PgDn page · y confirm${bundleSuffix} · r reject · Esc back · q close`
        : `↑↓ scroll · PgUp/PgDn page · y confirm${bundleSuffix} · r reject · Esc back · q close`;
    }
    if (selected === undefined) return "Esc close";
    if (selected.kind === "bundle") {
      if (short) return "Enter detail · y confirm · r reject · Esc";
      return wide
        ? "↑↓/jk move · Enter detail · y confirm bundle · r reject · Esc close"
        : "↑↓ move · Enter detail · y confirm bundle · r reject · Esc close";
    }
    if (short) return "Enter detail · y/r · Space mark · Esc";
    return wide
      ? "↑↓/jk move · Enter detail · y confirm · r reject · Space mark · c/x batch · Esc close"
      : "↑↓ move · Enter detail · y confirm · r reject · Space mark · c/x batch · Esc close";
  }

  private rejectFlowHintText(): string {
    if (this.rejectFlow?.step === "code") {
      return "1-8 choose · 0/Enter skip · Esc cancel";
    }
    return "type · Enter confirm · Esc confirm · Backspace delete";
  }

  private rejectFlowBodyLines(contentWidth: number, paint: Paint): string[] {
    const flow = this.rejectFlow;
    if (flow === undefined) return [];
    const lines: string[] = [];
    const pushWrapped = (styled: string): void => {
      for (const part of wrapTextWithAnsi(styled, contentWidth)) lines.push(part);
    };
    if (flow.step === "code") {
      pushWrapped(
        paint("accent", "Reject reason (optional) — 1-8 choose, 0/Enter skip, Esc cancel"),
      );
      for (let index = 0; index < REJECTION_CODES.length; index += 1) {
        pushWrapped(paint("muted", `  ${index + 1}. ${REJECTION_CODES[index]}`));
      }
      pushWrapped(paint("muted", "  0. skip reason (reject without reason)"));
      return lines;
    }
    pushWrapped(
      paint(
        "accent",
        `Reject reason: ${flow.code ?? "none"} · type a short note (optional), Enter confirm, Esc confirm`,
      ),
    );
    pushWrapped(paint("muted", `  note: ${flow.note === "" ? "(none)" : flow.note}`));
    return lines;
  }

  private handleListInput(data: string): void {
    const cards = this.cards();
    if (cards.length === 0) {
      if (
        data === "q" ||
        this.keyMatches(data, "tui.select.cancel") ||
        this.keyMatches(data, "tui.select.confirm")
      ) {
        this.finish();
      }
      return;
    }
    if (data === "q" || this.keyMatches(data, "tui.select.cancel")) {
      this.finish();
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
    if (this.keyMatches(data, "tui.select.up") || data === "k" || data === "\x1b[A") {
      this.moveCursor(-1);
      return;
    }
    if (this.keyMatches(data, "tui.select.down") || data === "j" || data === "\x1b[B") {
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
      if (card.kind === "single") this.toggleMark(card);
      return;
    }
    if (data === "a") {
      if (card.kind === "single") this.toggleAll(cards);
      return;
    }
    if (data === "y" || (data === "c" && card.kind === "bundle")) {
      void this.runCard(card, "confirm");
      return;
    }
    if (data === "c" && card.kind === "single") {
      void this.runMarked("confirm");
      return;
    }
    if (data === "x") {
      if (card.kind === "bundle") void this.runCard(card, "reject");
      else void this.runMarked("reject");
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
      void this.runCard(card, "confirm");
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
        const card = this.cards().find((candidate) => candidate.key === flow.cardKey);
        if (card !== undefined) void this.runCard(card, "reject");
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
      flow.note = flow.note.slice(0, -1);
      this.requestRender();
      return;
    }
    if (data.length === 1) {
      const code = data.charCodeAt(0);
      if (code >= 32 && code !== 127) {
        flow.note = (flow.note + data).slice(0, 200);
        this.requestRender();
      }
    }
  }

  private submitRejectFlow(): void {
    const flow = this.rejectFlow;
    if (flow === undefined) return;
    this.rejectFlow = undefined;
    const card = this.cards().find((candidate) => candidate.key === flow.cardKey);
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
    void this.runCard(card, "reject", rejection);
  }

  private startRejectFlow(card: Card): void {
    if (!this.rejectReasonFlow) {
      void this.runCard(card, "reject");
      return;
    }
    this.rejectFlow = { cardKey: card.key, step: "code", note: "" };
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
    return this.cards().find((card) => card.key === this.detailCardKeyValue);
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

  private cards(): Card[] {
    const cards: Card[] = [];
    const seen = new Set<string>();
    const bundleById = new Map(this.bundlesState.map((entry) => [entry.id, entry]));
    const legacyById = new Map(this.itemsState.map((item) => [item.id, item]));
    for (const item of this.reviewItemsState) {
      const source: CardSource = {
        type: "review",
        item,
        ...(bundleById.get(item.id) === undefined ? {} : { entry: bundleById.get(item.id) }),
        ...(legacyById.get(item.id) === undefined ? {} : { legacy: legacyById.get(item.id) }),
      };
      const card = sanitizeCard(this.cardFromReview(source));
      if (
        this.options.includeHistory !== true &&
        (card.state === "applied" || card.state === "rejected" || card.state === "refused")
      )
        continue;
      cards.push(card);
      seen.add(item.id);
    }
    for (const entry of this.bundlesState) {
      if (seen.has(entry.id)) continue;
      const card = sanitizeCard(this.cardFromBundleEntry(entry));
      if (
        this.options.includeHistory !== true &&
        (card.state === "applied" || card.state === "rejected" || card.state === "refused")
      )
        continue;
      cards.push(card);
    }
    for (const item of this.itemsState) {
      if (seen.has(item.id)) continue;
      cards.push(sanitizeCard(this.cardFromLegacy(item)));
    }
    return cards;
  }

  private cardFromBundleEntry(entry: PendingBundleEntry): Card {
    const bundle = entry.bundle;
    if (bundle === undefined) {
      return {
        key: `bundle:${entry.id}`,
        id: entry.id,
        kind: "bundle",
        source: { type: "bundle", entry },
        title: "(unreadable bundle)",
        summary: "(unreadable bundle)",
        state: entry.state,
        ...(entry.detail === undefined ? {} : { stateDetail: entry.detail }),
        ...(entry.revision === undefined ? {} : { revision: entry.revision }),
        operations: [],
        domains: [],
        risks: entry.state === "quarantine" ? ["quarantine"] : [],
        ...(entry.state === "quarantine" && entry.detail !== undefined
          ? { quarantine: entry.detail }
          : {}),
        sourceLabel: "bundle",
        ...(entry.unreadable === true ? { unreadable: true } : {}),
      };
    }
    const operations = bundle.operations.map((operation) => this.bundleOperationToCard(operation));
    const sourceMeta = "";
    return {
      key: `bundle:${entry.id}`,
      id: entry.id,
      kind: "bundle",
      source: { type: "bundle", entry },
      title: bundle.summary,
      summary: bundle.summary,
      state: entry.state,
      ...(entry.detail === undefined ? {} : { stateDetail: entry.detail }),
      ...(entry.revision === undefined ? {} : { revision: entry.revision }),
      operations,
      domains: domainsOf(operations),
      ...(bundle.reason === undefined ? {} : { reason: bundle.reason }),
      ...(bundle.evidence === undefined
        ? {}
        : {
            evidence: {
              recordIds: [...(bundle.evidence.recordIds ?? [])],
              ...(bundle.evidence.note === undefined ? {} : { note: bundle.evidence.note }),
            },
          }),
      risks:
        entry.state === "quarantine" ? ["quarantine"] : entry.state === "stale" ? ["stale"] : [],
      ...(entry.state === "quarantine" && entry.detail !== undefined
        ? { quarantine: entry.detail }
        : {}),
      sourceLabel: bundle.source,
      ...(sourceMeta === "" ? {} : { sourceMeta }),
      createdAt: bundle.createdAt,
      updatedAt: bundle.updatedAt,
      ...(entry.unreadable === true ? { unreadable: true } : {}),
    };
  }

  private cardFromReview(source: Extract<CardSource, { type: "review" }>): Card {
    const { item, entry } = source;
    const operations = item.operations.map((operation) => this.reviewOperationToCard(operation));
    const entryState = entry?.state;
    const reviewState = this.reviewStatusState(item);
    const state =
      reviewState === "pending" && entryState !== undefined && entryState !== "pending"
        ? entryState
        : reviewState;
    const pending = state === "pending";
    const sourceLabel = [
      item.source.kind,
      ...(item.kind === "single" && pending && item.source.kind === "legacy"
        ? ["proposal-only"]
        : []),
    ]
      .filter((part): part is string => part !== undefined && part.trim() !== "")
      .join(" ");
    const sourceMeta = [item.source.model, item.source.provider, item.source.runId]
      .filter((part): part is string => part !== undefined && part !== "")
      .join(" ");
    return {
      key: `${item.kind === "bundle" ? "bundle" : "single"}:${item.id}`,
      id: item.id,
      kind: item.kind,
      source,
      title: item.kind === "single" ? reviewItemTitle(item) : item.title,
      summary: item.summary,
      state,
      ...(entry?.detail === undefined ? {} : { stateDetail: entry.detail }),
      revision: entry?.revision ?? item.revision,
      operations,
      domains: domainsOf(operations),
      ...(item.reason === undefined ? {} : { reason: item.reason }),
      ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
      ...(item.quarantine === undefined ? {} : { quarantine: item.quarantine }),
      risks:
        item.risks !== undefined ? [...item.risks] : state === "quarantine" ? ["quarantine"] : [],
      ...(item.decision === undefined ? {} : { decision: item.decision }),
      sourceLabel,
      ...(sourceMeta === "" ? {} : { sourceMeta }),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      ...(entry?.unreadable === true ? { unreadable: true } : {}),
    };
  }

  private cardFromLegacy(item: PendingWrite): Card {
    const operation = this.legacyOperation(item);
    const tags = [
      item.origin,
      item.source,
      item.provenance,
      item.proposalOnly === true ? "proposal-only" : undefined,
    ]
      .filter((part): part is string => part !== undefined && part.trim() !== "")
      .join(" ");
    return {
      key: `single:${item.id}`,
      id: item.id,
      kind: "single",
      source: { type: "legacy", item },
      title: item.description,
      summary: item.description,
      state: "pending",
      revision: item.createdAt,
      operations: [operation],
      domains: domainsOf([operation]),
      ...(item.evidence === undefined ? {} : { evidence: { recordIds: [], note: item.evidence } }),
      risks: [],
      sourceLabel: tags,
      createdAt: item.createdAt,
      unreadable: false,
    };
  }

  private bundleOperationToCard(operation: BundleOperation): CardOperation {
    return this.reviewOperationToCard(reviewOperationFromBundle(operation));
  }

  private reviewOperationToCard(operation: ReviewOperation): CardOperation {
    const action = operation.action;
    const target = reviewOperationTarget(operation);
    return {
      action,
      target,
      ...(operation.domain === undefined ? {} : { domain: operation.domain }),
      ...(operation.category === undefined ? {} : { category: operation.category }),
      ...(action === "delete" ? {} : { description: operation.description ?? "" }),
      ...(action === "upsert" ? { content: operation.content ?? "" } : {}),
      ...(operation.reason === undefined ? {} : { reason: operation.reason }),
      baseline: operation.baseline,
      diffSummary: `+${operation.diff.added} / -${operation.diff.removed}`,
      added: operation.diff.added,
      removed: operation.diff.removed,
    };
  }

  private legacyOperation(item: PendingWrite): CardOperation {
    const domain = item.scope === "global" ? "global" : "self";
    return {
      action: item.operation,
      target: `${domain}:${item.id}`,
      domain,
      ...(item.operation === "delete" ? {} : { description: item.description }),
      baseline: "unknown",
      diffSummary: item.operation === "delete" ? "delete full entry" : "pending write",
      added: 0,
      removed: 0,
    };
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

  private reviewStatusState(item: ReviewItem): PendingBundleState {
    if (item.status === "pending") {
      if (item.quarantine !== undefined || item.risks?.includes("quarantine") === true) {
        return "quarantine";
      }
      return "pending";
    }
    if (item.status === "rejected") return "rejected";
    if (item.status === "refused") return "refused";
    return "applied";
  }

  private toggleMark(card: Card): void {
    if (card.kind !== "single") return;
    if (this.checked.has(card.id)) this.checked.delete(card.id);
    else this.checked.add(card.id);
    this.requestRender();
  }

  private toggleAll(cards: readonly Card[]): void {
    const singles = cards.filter((card) => card.kind === "single");
    if (singles.length === 0) return;
    if (singles.every((card) => this.checked.has(card.id))) {
      for (const card of singles) this.checked.delete(card.id);
    } else {
      for (const card of singles) this.checked.add(card.id);
    }
    this.requestRender();
  }

  private blockedAction(card: Card, action: "confirm" | "reject"): string | undefined {
    const display = this.displayCard(card);
    const verb = action === "confirm" ? "confirmed" : "rejected";
    const label = card.kind === "bundle" ? "Bundle" : "Item";
    if (card.unreadable) {
      if (action === "confirm") {
        return `Bundle ${card.id} is invalid and cannot be ${verb}; repair or remove the active bundle file.`;
      }
      return `Bundle ${card.id} is invalid and cannot be ${verb}.`;
    }
    if (display.state === "invalid" && (action === "confirm" || card.unreadable)) {
      return `${label} ${card.id} is invalid and cannot be ${verb}.`;
    }
    if (display.state === "refused") {
      return `${label} ${card.id} was already refused; there is nothing to ${action}.`;
    }
    if (display.state === "rejected") {
      return `${label} ${card.id} was already rejected; there is nothing to ${action}.`;
    }
    if (display.state === "applied") {
      return `${label} ${card.id} was already applied; there is nothing to ${action}.`;
    }
    if (display.state === "quarantine" && action === "confirm") {
      return `${label} ${card.id} is quarantined by the memory safety scan; reject it or review the source before confirming.`;
    }
    return undefined;
  }

  private async runMarked(action: "confirm" | "reject"): Promise<void> {
    const cards = this.cards().filter(
      (card) => card.kind === "single" && this.checked.has(card.id),
    );
    if (cards.length === 0) {
      this.result = "No items marked; press space to mark items first.";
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
  ): Promise<void> {
    await this.runCards([card], action, rejection);
  }

  private async runCards(
    cards: readonly Card[],
    action: "confirm" | "reject",
    rejection?: RejectionInput,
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
              card.kind === "bundle"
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
    const hasUnresolved = this.cards().some((card) => this.displayCard(card).state !== "applied");
    if (!hasUnresolved && allOk) this.finish();
  }

  private async executeCard(
    card: Card,
    action: "confirm" | "reject",
    rejection?: RejectionInput,
  ): Promise<PendingActionResult> {
    const source = card.source;
    if (source.type === "legacy") {
      return action === "confirm"
        ? this.options.confirm(source.item)
        : this.options.reject(source.item, rejection);
    }
    if (source.type === "bundle") {
      if (action === "confirm") {
        if (this.options.confirmBundle === undefined) {
          return { ok: false, message: "Bundle actions are not configured." };
        }
        return this.options.confirmBundle(source.entry);
      }
      if (this.options.rejectBundle === undefined) {
        return { ok: false, message: "Bundle actions are not configured." };
      }
      return this.options.rejectBundle(source.entry, rejection);
    }
    const { item, entry, legacy } = source;
    if (legacy !== undefined) {
      return action === "confirm"
        ? this.options.confirm(legacy)
        : this.options.reject(legacy, rejection);
    }
    if (item.kind === "bundle" && entry !== undefined) {
      if (action === "confirm") {
        if (this.options.confirmBundle === undefined) {
          return { ok: false, message: "Bundle actions are not configured." };
        }
        return this.options.confirmBundle(entry);
      }
      if (this.options.rejectBundle === undefined) {
        return { ok: false, message: "Bundle actions are not configured." };
      }
      return this.options.rejectBundle(entry, rejection);
    }
    if (action === "confirm") {
      if (this.options.confirmReviewItem === undefined) {
        return { ok: false, message: "Review item actions are not configured." };
      }
      return this.options.confirmReviewItem(item);
    }
    if (this.options.rejectReviewItem === undefined) {
      return { ok: false, message: "Review item actions are not configured." };
    }
    return this.options.rejectReviewItem(item, rejection);
  }

  private syncSources(): void {
    const oldCards = this.cards();
    const oldIndex = Math.max(
      0,
      oldCards.findIndex((card) => card.key === this.cursorKey),
    );
    const oldDetailKey = this.detailCardKeyValue;
    const oldDetailCard =
      oldDetailKey === undefined ? undefined : oldCards.find((card) => card.key === oldDetailKey);

    this.itemsState = this.options.getItems();
    this.bundlesState = this.options.getBundles?.() ?? [];
    this.reviewItemsState = this.options.getReviewItems?.() ?? [];
    this.meta = this.options.getMeta?.();

    const liveCards = this.cards();
    const liveKeys = new Set(liveCards.map((card) => card.key));
    const liveIds = new Set(liveCards.map((card) => card.id));

    for (const id of [...this.checked]) {
      if (!liveIds.has(id)) this.checked.delete(id);
    }
    for (const [id, override] of this.overrides) {
      const live = liveCards.find((card) => card.id === id);
      if (live === undefined || override.revision !== live.revision) {
        this.overrides.delete(id);
      }
    }

    if (oldDetailKey !== undefined) {
      const liveDetail = liveCards.find((card) => card.key === oldDetailKey);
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

    if (liveCards.length === 0) {
      this.cursorKey = undefined;
      this.listScrollStart = 0;
      this.manualScroll = false;
      this.centerCursor = true;
      return;
    }
    if (this.cursorKey === undefined || !liveKeys.has(this.cursorKey)) {
      const next = liveCards[Math.min(oldIndex, liveCards.length - 1)];
      this.cursorKey = next?.key;
      this.manualScroll = false;
      this.centerCursor = true;
    }
    this.listScrollStart = Math.max(
      0,
      Math.min(this.listScrollStart, Math.max(0, liveCards.length - 1)),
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
