/**
 * Memory panel: browse every active library's entries in one list, open an
 * entry in a scrollable detail view, and delete an entry after an explicit
 * in-panel confirmation. Read-only over the host data; deletion goes through
 * the injected callback so the command layer keeps the single writer path.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { DEFAULT_DESCRIPTION_CHAR_LIMIT } from "../config.js";
import type { MemoryLocation } from "../domain-stores.js";
import { type EntryRecord, indexDetail } from "../entry-file.js";
import { formatDate } from "../format-date.js";
import type { ProvenanceLevel } from "../provenance.js";
import { provenanceLabel } from "../provenance.js";
import {
  assembleSections,
  clampToTerminal,
  clipWidth,
  contentBudget,
  type LineBlock,
  padToWidth,
} from "./layout.js";
import { oneLine, sanitizeDisplayText } from "./pending-panel-format.js";

export interface MemoryPanelKeybindings {
  matches(data: string, binding: string): boolean;
}

export interface MemoryPanelLibrary {
  readonly location: MemoryLocation;
  readonly label: string;
  readonly entries: readonly EntryRecord[];
  readonly invalid?: number;
  readonly indexUsage?: number;
  readonly indexLimit?: number;
  readonly error?: string;
  readonly provenance?: Readonly<Record<string, ProvenanceLevel>>;
}

export interface MemoryPanelDeleteResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface MemoryPanelOptions {
  readonly theme: Theme;
  readonly keybindings: MemoryPanelKeybindings;
  readonly getLibraries: () => readonly MemoryPanelLibrary[];
  readonly deleteEntry: (
    library: MemoryLocation,
    entry: EntryRecord,
  ) => Promise<MemoryPanelDeleteResult>;
  readonly refresh?: () => Promise<void> | void;
  readonly requestRender?: () => void;
  readonly done: () => void;
  readonly visibleRows?: number;
  readonly detailRows?: number;
  readonly descriptionLimit?: number;
  readonly getTerminalRows?: () => number | undefined;
}

interface Row {
  readonly key: string;
  readonly library: MemoryPanelLibrary;
  readonly entry: EntryRecord;
}

interface DisplayLine {
  readonly text?: string;
  readonly row?: Row;
  readonly entryIndex?: number;
}

interface RenderTarget {
  readonly line: number;
  readonly rowKey: string;
}

type ViewMode = "list" | "detail";
type MemoryPaintColor = "accent" | "warning" | "error";

const DEFAULT_VISIBLE_ROWS = 10;
const DEFAULT_DETAIL_ROWS = 16;
const LABEL_WIDTH = 11;
const MAX_DETAIL_SCROLL_STEP = 200;

function clampInt(value: number, min: number, max: number): number {
  const floored = Math.floor(value);
  if (!Number.isFinite(floored)) return min;
  return Math.max(min, Math.min(max, floored));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rowKeyFor(location: MemoryLocation, name: string): string {
  return `${location}\u0000${name}`;
}

function utcDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const formatted = formatDate(value);
  return formatted === undefined ? undefined : `${formatted} UTC`;
}

type MemoryPaint = (color: MemoryPaintColor, text: string) => string;
type MemoryBold = (text: string) => string;

function memoryTopBorder(titleStyled: string, position: string | undefined, width: number): string {
  const posPart = position === undefined ? "" : ` ${position}`;
  const maxTitle = Math.max(1, width - 6 - (posPart === "" ? 0 : visibleWidth(posPart)));
  const fitted = clipWidth(titleStyled, maxTitle);
  const filler = Math.max(
    1,
    width - 5 - visibleWidth(fitted) - (posPart === "" ? 0 : visibleWidth(posPart)),
  );
  return `╭─ ${fitted}${posPart} ${"─".repeat(filler)}╮`;
}

function memoryBottomBorder(width: number): string {
  return `╰${"─".repeat(Math.max(2, width - 2))}╯`;
}

function memoryBodyRow(content: string, width: number): string {
  const cellWidth = Math.max(1, width - 4);
  const cell = clipWidth(content, cellWidth);
  return `│ ${padToWidth(cell, cellWidth)} │`;
}

function buildMemoryListHeader(args: {
  readonly rowCount: number;
  readonly position: string | undefined;
  readonly safeWidth: number;
  readonly paint: MemoryPaint;
}): LineBlock {
  const titleText = `Memory · ${args.rowCount} ${args.rowCount === 1 ? "entry" : "entries"}`;
  const titleStyled = clipWidth(args.paint("accent", titleText), Math.max(1, args.safeWidth - 6));
  return [memoryTopBorder(titleStyled, args.position, args.safeWidth)];
}

function buildMemoryDetailHeader(args: {
  readonly row: Row;
  readonly position: string | undefined;
  readonly safeWidth: number;
  readonly paint: MemoryPaint;
}): LineBlock {
  const titleText = `Memory · ${oneLine(args.row.entry.name)}`;
  const titleStyled = clipWidth(args.paint("accent", titleText), Math.max(1, args.safeWidth - 6));
  return [memoryTopBorder(titleStyled, args.position, args.safeWidth)];
}

function buildMemoryListDisplayLines(args: {
  readonly entryTotal: number;
  readonly width: number;
  readonly libraries: readonly MemoryPanelLibrary[];
  readonly paint: MemoryPaint;
  readonly bold: MemoryBold;
}): DisplayLine[] {
  const { entryTotal, width, libraries, paint, bold } = args;
  const lines: DisplayLine[] = [];
  if (entryTotal === 0) lines.push({ text: clipWidth("No memories.", width) });
  let entryIndex = 0;
  for (const library of libraries) {
    const failed = library.error !== undefined;
    const count = failed ? 0 : library.entries.length;
    const parts = [`${count} ${count === 1 ? "entry" : "entries"}`];
    const invalid = library.invalid ?? 0;
    if (invalid > 0) parts.push(`${invalid} invalid`);
    if (failed) parts.push("unavailable");
    const header = `${oneLine(library.label)} (${parts.join(" · ")})`;
    lines.push({ text: clipWidth(bold(paint("accent", header)), width) });
    if (failed) continue;
    for (const entry of library.entries) {
      lines.push({
        row: { key: rowKeyFor(library.location, entry.name), library, entry },
        entryIndex,
      });
      entryIndex += 1;
    }
  }
  return lines;
}

function buildMemoryRow(args: {
  readonly row: Row;
  readonly focused: boolean;
  readonly width: number;
  readonly paint: MemoryPaint;
  readonly bold: MemoryBold;
  readonly descriptionLimit: number;
}): string {
  const { row, focused, width, paint, bold, descriptionLimit } = args;
  const cursor = focused ? paint("accent", "❯") : " ";
  const badge = paint("accent", `[${oneLine(row.library.location)}]`);
  const category = oneLine(row.entry.type);
  const detail = oneLine(
    indexDetail(
      {
        name: oneLine(row.entry.name),
        ...(row.entry.description === undefined
          ? {}
          : { description: oneLine(row.entry.description) }),
        body: oneLine(row.entry.body),
      },
      descriptionLimit,
    ),
  );
  const detailStyled = focused ? bold(paint("accent", detail)) : detail;
  return clipWidth(`${cursor} ${badge} ${category} · ${detailStyled}`, width);
}

interface MemoryListWindow {
  readonly start: number;
  readonly end: number;
  readonly windowed: boolean;
  readonly visibleCount: number;
}

function resolveMemoryListWindow(args: {
  readonly displayLines: readonly DisplayLine[];
  readonly selectedIndex: number;
  readonly scrollStart: number;
  readonly budget: number;
}): MemoryListWindow {
  const { displayLines, selectedIndex, scrollStart, budget } = args;
  const total = displayLines.length;
  const windowed = total > budget;
  const windowSize = windowed ? Math.max(1, budget - 2) : total;
  const selectedDisplayIndex =
    selectedIndex >= 0 ? displayLines.findIndex((line) => line.entryIndex === selectedIndex) : -1;
  let start = 0;
  if (total > 0) {
    const maxStart = Math.max(0, total - windowSize);
    start = Math.max(0, Math.min(scrollStart, maxStart));
    if (selectedDisplayIndex >= 0) {
      if (selectedDisplayIndex < start) start = selectedDisplayIndex;
      else if (selectedDisplayIndex >= start + windowSize) {
        start = selectedDisplayIndex - windowSize + 1;
      }
    }
    start = Math.max(0, Math.min(start, maxStart));
  }
  const end = Math.min(total, start + windowSize);
  let visibleEntries = 0;
  for (let lineIndex = start; lineIndex < end; lineIndex += 1) {
    if (displayLines[lineIndex]?.row !== undefined) visibleEntries += 1;
  }
  return { start, end, windowed, visibleCount: Math.max(1, visibleEntries) };
}

interface MemoryListBodyState {
  readonly displayLines: readonly DisplayLine[];
  readonly start: number;
  readonly end: number;
  readonly windowed: boolean;
  readonly selectedIndex: number;
  readonly safeWidth: number;
  readonly contentWidth: number;
  readonly paint: MemoryPaint;
  readonly bold: MemoryBold;
  readonly descriptionLimit: number;
  readonly lineOffset: number;
}

function buildMemoryListBody(state: MemoryListBodyState): {
  readonly lines: LineBlock;
  readonly targets: readonly RenderTarget[];
} {
  const { displayLines, start, end, windowed, selectedIndex, safeWidth, lineOffset } = state;
  const lines: string[] = [];
  const targets: RenderTarget[] = [];
  const hasAbove = windowed && start > 0;
  const hasBelow = windowed && end < displayLines.length;
  if (hasAbove) lines.push(memoryBodyRow(`↑ ${start} more above`, safeWidth));
  for (let lineIndex = start; lineIndex < end; lineIndex += 1) {
    const displayLine = displayLines[lineIndex];
    if (displayLine === undefined) continue;
    if (displayLine.row !== undefined) {
      targets.push({ line: lineOffset + lines.length, rowKey: displayLine.row.key });
      const focused = displayLine.entryIndex === selectedIndex;
      lines.push(
        memoryBodyRow(
          buildMemoryRow({
            row: displayLine.row,
            focused,
            width: state.contentWidth,
            paint: state.paint,
            bold: state.bold,
            descriptionLimit: state.descriptionLimit,
          }),
          safeWidth,
        ),
      );
    } else {
      lines.push(memoryBodyRow(displayLine.text ?? "", safeWidth));
    }
  }
  if (hasBelow) lines.push(memoryBodyRow(`↓ ${displayLines.length - end} more below`, safeWidth));
  return { lines, targets };
}

interface MemoryDetailBodyState {
  readonly detailLines: readonly string[];
  readonly start: number;
  readonly end: number;
  readonly windowed: boolean;
  readonly total: number;
  readonly safeWidth: number;
}

function buildMemoryDetailBody(state: MemoryDetailBodyState): LineBlock {
  const { detailLines, start, end, windowed, total, safeWidth } = state;
  const lines: string[] = [];
  if (windowed && start > 0) lines.push(memoryBodyRow(`↑ ${start} lines above`, safeWidth));
  for (let index = start; index < end; index += 1) {
    lines.push(memoryBodyRow(detailLines[index] ?? "", safeWidth));
  }
  if (windowed && end < total) {
    lines.push(memoryBodyRow(`↓ ${total - end} lines below`, safeWidth));
  }
  return lines;
}

interface MemoryStatusState {
  readonly libraries: readonly MemoryPanelLibrary[];
  readonly refreshError: string | undefined;
  readonly busy: boolean;
  readonly confirming: Row | undefined;
  readonly result: string | undefined;
  readonly contentWidth: number;
  readonly paint: MemoryPaint;
}

function buildMemoryStatusLines(state: MemoryStatusState): string[] {
  const { libraries, refreshError, busy, confirming, result, contentWidth, paint } = state;
  const lines: string[] = [];
  const pushWrapped = (text: string): void => {
    const safe = sanitizeDisplayText(text);
    for (const raw of safe.split("\n")) {
      if (raw === "") {
        lines.push("");
        continue;
      }
      for (const part of wrapTextWithAnsi(raw, contentWidth)) lines.push(part);
    }
  };
  for (const library of libraries) {
    if (library.error !== undefined && library.error !== "") {
      pushWrapped(`${oneLine(library.label)} unavailable: ${library.error}`);
    }
  }
  if (refreshError !== undefined && refreshError !== "") {
    pushWrapped(refreshError);
  }
  if (busy) pushWrapped("Working…");
  if (confirming !== undefined) {
    const text = `Delete "${oneLine(confirming.entry.name)}" from ${oneLine(confirming.library.label)}? Press y to confirm; any other key cancels.`;
    for (const part of wrapTextWithAnsi(paint("warning", text), contentWidth)) {
      lines.push(part);
    }
  }
  if (result !== undefined) pushWrapped(`Result: ${result}`);
  return lines;
}

function buildMemoryListHintLines(args: {
  readonly contentWidth: number;
  readonly safeWidth: number;
  readonly hasRows: boolean;
  readonly confirmDeleteKey: string | undefined;
}): string[] {
  const { contentWidth, safeWidth, hasRows, confirmDeleteKey } = args;
  const short = safeWidth < 60;
  const wide = safeWidth >= 76;
  let text: string;
  if (confirmDeleteKey !== undefined) {
    text = "y confirm · any other key cancels";
  } else if (!hasRows) {
    text = "r reload · Esc close";
  } else if (short) {
    text = "Enter detail · d delete · r reload · q close";
  } else if (wide) {
    text = "↑↓/jk move · Enter detail · d delete · r reload · PgUp/PgDn page · Esc/q close";
  } else {
    text = "↑↓ move · Enter detail · d delete · r reload · q close";
  }
  return wrapTextWithAnsi(text, contentWidth);
}

function buildMemoryDetailHintLines(args: {
  readonly contentWidth: number;
  readonly safeWidth: number;
  readonly confirmDeleteKey: string | undefined;
}): string[] {
  const { contentWidth, safeWidth, confirmDeleteKey } = args;
  if (confirmDeleteKey !== undefined) {
    return wrapTextWithAnsi("y confirm · any other key cancels", contentWidth);
  }
  const short = safeWidth < 60;
  const wide = safeWidth >= 76;
  const text = short
    ? "jk scroll · d delete · r reload · Esc back · q close"
    : wide
      ? "↑↓/jk scroll · PgUp/PgDn page · d delete · r reload · Esc back · q close"
      : "↑↓ scroll · PgUp/PgDn page · d delete · r reload · Esc back · q close";
  return wrapTextWithAnsi(text, contentWidth);
}

function buildMemoryDetailLines(row: Row, width: number): string[] {
  const lines: string[] = [];
  const push = (text: string): void => {
    lines.push(clipWidth(text, width));
  };
  const pushFull = (value: string, prefix = ""): void => {
    const available = Math.max(1, width - visibleWidth(prefix));
    for (const raw of sanitizeDisplayText(value).split("\n")) {
      if (raw === "") {
        push(prefix === "" ? "" : prefix.trimEnd());
        continue;
      }
      for (const part of wrapTextWithAnsi(raw, available)) {
        push(prefix === "" ? part : `${prefix}${part}`);
      }
    }
  };
  const label = (text: string): string =>
    `${text}${" ".repeat(Math.max(1, LABEL_WIDTH - visibleWidth(text)))}`;
  const pushLabeled = (name: string, value: string): void => {
    const singleLine = !value.includes("\n") && !value.includes("\r");
    const clean = singleLine ? oneLine(value) : sanitizeDisplayText(value);
    if (width >= 60 && singleLine && LABEL_WIDTH + visibleWidth(clean) <= width) {
      push(`${label(name)}${clean}`);
      return;
    }
    push(label(name).trimEnd());
    pushFull(clean, "    ");
  };
  pushLabeled("Library", row.library.label);
  pushLabeled("Category", row.entry.type);
  pushLabeled("Name", row.entry.name);
  if (row.entry.description !== undefined && row.entry.description.trim() !== "") {
    pushLabeled("Description", row.entry.description);
  }
  const created = utcDate(row.entry.createdAt);
  if (created !== undefined) pushLabeled("Created", created);
  const modified = utcDate(row.entry.modifiedAt);
  if (modified !== undefined) pushLabeled("Modified", modified);
  const level = row.library.provenance?.[row.entry.name];
  if (level !== undefined) pushLabeled("Provenance", provenanceLabel(level));
  const lead = "── Body ";
  push(`${lead}${"─".repeat(Math.max(0, width - visibleWidth(lead)))}`);
  pushFull(row.entry.body);
  return lines;
}

export class MemoryPanel implements Component {
  readonly capturesViewportInput = true;

  private readonly options: MemoryPanelOptions;
  private readonly visibleRows: number;
  private readonly detailRows: number;
  private readonly descriptionLimit: number;

  private librariesState: readonly MemoryPanelLibrary[];
  private viewMode: ViewMode = "list";
  private cursorKey: string | undefined;
  private lastCursorIndex = 0;
  private listScrollStart = 0;
  private detailKeyValue: string | undefined;
  private detailScrollValue = 0;
  private confirmDeleteKey: string | undefined;

  private finished = false;
  private busy = false;
  private refreshError: string | undefined;
  private result: string | undefined;
  private resultOkState = false;

  private lastContentWidth = 0;
  private lastDetailVisible = 0;
  private lastListWindowCount = 0;
  private lastRenderTargets: readonly RenderTarget[] = [];

  constructor(options: MemoryPanelOptions) {
    this.options = options;
    this.visibleRows = clampInt(options.visibleRows ?? DEFAULT_VISIBLE_ROWS, 3, 10);
    this.detailRows = clampInt(options.detailRows ?? DEFAULT_DETAIL_ROWS, 3, 16);
    this.descriptionLimit = Math.max(
      1,
      Math.floor(options.descriptionLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT),
    );
    this.librariesState = options.getLibraries();
    const first = this.rows()[0];
    this.cursorKey = first?.key;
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

  get mode(): ViewMode {
    return this.viewMode;
  }

  get detailKey(): string | undefined {
    return this.detailKeyValue;
  }

  get cursor(): number {
    return Math.max(this.currentIndex(), 0);
  }

  get selectedName(): string | undefined {
    return this.currentRow()?.entry.name;
  }

  get deleteConfirmation(): string | undefined {
    return this.confirmDeleteKey;
  }

  invalidate(): void {
    this.lastRenderTargets = [];
  }

  refresh(): Promise<void> {
    return this.refreshLibraries();
  }

  handleInput(data: string): void {
    if (this.finished) return;
    if (this.confirmDeleteKey !== undefined) {
      this.handleConfirmDeleteInput(data);
      return;
    }
    if (this.busy) return;
    if (data === "r") {
      void this.refreshLibraries();
      return;
    }
    if (this.viewMode === "detail") {
      this.handleDetailInput(data);
      return;
    }
    this.handleListInput(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.finished || this.busy || this.confirmDeleteKey !== undefined) return undefined;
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
      this.moveCursor(delta);
      return { handled: true, render: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    const target = this.lastRenderTargets.find((entry) => entry.line === event.y);
    if (target === undefined) return undefined;
    const row = this.rows().find((candidate) => candidate.key === target.rowKey);
    if (row === undefined) return undefined;
    const wasSelected = row.key === this.cursorKey;
    this.cursorKey = row.key;
    const index = this.currentIndex();
    this.lastCursorIndex = index;
    if ((event.clickCount ?? 0) >= 2 || wasSelected) {
      this.openDetail(row);
    } else {
      this.requestRender();
    }
    return { handled: true, render: true };
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(20, Math.floor(width));
    const contentWidth = Math.max(1, safeWidth - 4);
    this.lastContentWidth = contentWidth;
    if (this.viewMode === "detail" && this.detailRow() === undefined) {
      this.viewMode = "list";
      this.detailKeyValue = undefined;
      this.detailScrollValue = 0;
    }
    const statusLines = this.statusLines(contentWidth);
    const terminalRows = this.terminalRows();
    if (this.viewMode === "detail") {
      const row = this.detailRow();
      if (row !== undefined) {
        const hintLines = this.detailHintLines(contentWidth, safeWidth);
        return this.renderDetailFrame(
          row,
          safeWidth,
          contentWidth,
          statusLines,
          hintLines,
          terminalRows,
        );
      }
    }
    const rows = this.rows();
    const hintLines = this.listHintLines(contentWidth, safeWidth, rows.length > 0);
    return this.renderListFrame(
      rows,
      safeWidth,
      contentWidth,
      statusLines,
      hintLines,
      terminalRows,
    );
  }

  private statusLines(contentWidth: number): string[] {
    return buildMemoryStatusLines({
      libraries: this.librariesState,
      refreshError: this.refreshError,
      busy: this.busy,
      confirming: this.confirmRow(),
      result: this.result,
      contentWidth,
      paint: this.paint.bind(this),
    });
  }

  private listHintLines(contentWidth: number, safeWidth: number, hasRows: boolean): string[] {
    return buildMemoryListHintLines({
      contentWidth,
      safeWidth,
      hasRows,
      confirmDeleteKey: this.confirmDeleteKey,
    });
  }

  private detailHintLines(contentWidth: number, safeWidth: number): string[] {
    return buildMemoryDetailHintLines({
      contentWidth,
      safeWidth,
      confirmDeleteKey: this.confirmDeleteKey,
    });
  }

  private async refreshLibraries(): Promise<void> {
    if (this.options.refresh !== undefined) {
      try {
        await this.options.refresh();
        this.refreshError = undefined;
      } catch (error) {
        this.refreshError = `Could not refresh memories: ${errorMessage(error)}`;
      }
    }
    this.librariesState = this.options.getLibraries();
    if (this.viewMode === "detail" && this.detailRow() === undefined) {
      this.viewMode = "list";
      this.detailKeyValue = undefined;
      this.detailScrollValue = 0;
    }
    if (this.confirmDeleteKey !== undefined && this.confirmRow() === undefined) {
      this.confirmDeleteKey = undefined;
    }
    this.reconcileCursor();
    this.requestRender();
  }

  private renderListFrame(
    rows: readonly Row[],
    safeWidth: number,
    contentWidth: number,
    statusLines: readonly string[],
    hintLines: readonly string[],
    terminalRows: number | undefined,
  ): string[] {
    const paint = this.paint.bind(this);
    const bold = this.bold.bind(this);
    const displayLines = buildMemoryListDisplayLines({
      entryTotal: rows.length,
      width: contentWidth,
      libraries: this.librariesState,
      paint,
      bold,
    });
    const budget = contentBudget({
      terminalRows,
      requestedRows: this.visibleRows,
      fixedRows: statusLines.length + hintLines.length + 4,
      minRows: 3,
    });
    const index = this.currentIndex();
    const window = resolveMemoryListWindow({
      displayLines,
      selectedIndex: index,
      scrollStart: this.listScrollStart,
      budget,
    });
    this.listScrollStart = window.start;
    this.lastListWindowCount = window.visibleCount;
    const position = window.windowed && index >= 0 ? `${index + 1}/${rows.length}` : undefined;
    const header = buildMemoryListHeader({
      rowCount: rows.length,
      position,
      safeWidth,
      paint,
    });
    const body = buildMemoryListBody({
      displayLines,
      start: window.start,
      end: window.end,
      windowed: window.windowed,
      selectedIndex: index,
      safeWidth,
      contentWidth,
      paint,
      bold,
      descriptionLimit: this.descriptionLimit,
      lineOffset: header.length,
    });
    this.lastRenderTargets = body.targets;
    const lines = assembleSections({
      header,
      body: body.lines,
      status: statusLines.map((line) => memoryBodyRow(line, safeWidth)),
      hints: hintLines.map((line) => memoryBodyRow(line, safeWidth)),
      footer: [memoryBottomBorder(safeWidth)],
    });
    return clampToTerminal({
      lines,
      terminalRows,
      hintLines,
      renderHint: (line) => memoryBodyRow(line, safeWidth),
      renderBottom: () => memoryBottomBorder(safeWidth),
    });
  }

  private renderDetailFrame(
    row: Row,
    safeWidth: number,
    contentWidth: number,
    statusLines: readonly string[],
    hintLines: readonly string[],
    terminalRows: number | undefined,
  ): string[] {
    this.lastRenderTargets = [];
    const paint = this.paint.bind(this);
    const detailLines = buildMemoryDetailLines(row, contentWidth);
    const total = detailLines.length;
    const budget = contentBudget({
      terminalRows,
      requestedRows: this.detailRows,
      fixedRows: statusLines.length + hintLines.length + 4,
      minRows: 3,
    });
    const windowed = total > budget;
    const visible = Math.min(total, budget);
    this.lastDetailVisible = visible;
    const maxScroll = Math.max(0, total - visible);
    this.detailScrollValue = Math.max(0, Math.min(this.detailScrollValue, maxScroll));
    const start = this.detailScrollValue;
    const end = Math.min(total, start + visible);
    const position = windowed ? `${start + 1}–${end}/${total}` : undefined;
    const header = buildMemoryDetailHeader({ row, position, safeWidth, paint });
    const body = buildMemoryDetailBody({
      detailLines,
      start,
      end,
      windowed,
      total,
      safeWidth,
    });
    const lines = assembleSections({
      header,
      body,
      status: statusLines.map((line) => memoryBodyRow(line, safeWidth)),
      hints: hintLines.map((line) => memoryBodyRow(line, safeWidth)),
      footer: [memoryBottomBorder(safeWidth)],
    });
    return clampToTerminal({
      lines,
      terminalRows,
      hintLines,
      renderHint: (line) => memoryBodyRow(line, safeWidth),
      renderBottom: () => memoryBottomBorder(safeWidth),
    });
  }
  private handleConfirmDeleteInput(data: string): void {
    const row = this.confirmRow();
    this.confirmDeleteKey = undefined;
    if (data === "y" && row !== undefined) {
      void this.runDelete(row);
      return;
    }
    this.requestRender();
  }

  private handleListInput(data: string): void {
    const rows = this.rows();
    if (rows.length === 0) {
      if (
        data === "q" ||
        data === "\x1b" ||
        this.keyMatches(data, "tui.select.cancel") ||
        data === "\r" ||
        data === "\n" ||
        data === "enter" ||
        this.keyMatches(data, "tui.select.confirm")
      ) {
        this.finish();
      }
      return;
    }
    if (data === "q" || data === "\x1b" || this.keyMatches(data, "tui.select.cancel")) {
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
      this.moveCursor(-pageSize);
      return;
    }
    if (this.keyMatches(data, "tui.select.pageDown") || data === "\x1b[6~" || data === "pagedown") {
      this.moveCursor(pageSize);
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
    const row = this.currentRow();
    if (row === undefined) return;
    if (
      this.keyMatches(data, "tui.select.confirm") ||
      data === "\r" ||
      data === "\n" ||
      data === "enter"
    ) {
      this.openDetail(row);
      return;
    }
    if (data === "d") {
      this.requestDelete(row);
    }
  }

  private handleDetailInput(data: string): void {
    const row = this.detailRow();
    if (row === undefined) {
      this.backToList();
      return;
    }
    if (data === "q") {
      this.finish();
      return;
    }
    if (
      data === "\x1b" ||
      this.keyMatches(data, "tui.select.cancel") ||
      this.keyMatches(data, "tui.select.left") ||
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
    if (
      this.keyMatches(data, "tui.select.pageUp") ||
      data === "\x1b[5~" ||
      data === "pageup" ||
      data === "u"
    ) {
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
    if (data === "d") {
      this.requestDelete(row);
    }
  }

  private requestDelete(row: Row): void {
    this.confirmDeleteKey = row.key;
    this.requestRender();
  }

  private async runDelete(row: Row): Promise<void> {
    if (this.busy) return;
    const removedIndex = this.rows().findIndex((candidate) => candidate.key === row.key);
    this.busy = true;
    this.result = undefined;
    this.resultOkState = false;
    this.requestRender();
    let outcome: MemoryPanelDeleteResult;
    try {
      outcome = await this.options.deleteEntry(row.library.location, row.entry);
    } catch (error) {
      outcome = { ok: false, message: `Unexpected error while deleting memory: ${String(error)}` };
    }
    this.busy = false;
    this.result = outcome.message;
    this.resultOkState = outcome.ok;
    if (outcome.ok) {
      this.viewMode = "list";
      this.detailKeyValue = undefined;
      this.detailScrollValue = 0;
      if (this.options.refresh !== undefined) {
        try {
          await this.options.refresh();
          this.refreshError = undefined;
        } catch (error) {
          this.refreshError = `Could not refresh memories: ${errorMessage(error)}`;
        }
      }
      this.librariesState = this.options.getLibraries();
      const rows = this.rows();
      if (rows.length === 0) {
        this.cursorKey = undefined;
        this.lastCursorIndex = 0;
        this.listScrollStart = 0;
      } else {
        const fallback = removedIndex < 0 ? this.lastCursorIndex : removedIndex;
        const index = Math.max(0, Math.min(fallback, rows.length - 1));
        const next = rows[index];
        this.cursorKey = next?.key;
        this.lastCursorIndex = index;
      }
    }
    this.requestRender();
  }

  private openDetail(row: Row): void {
    this.viewMode = "detail";
    this.detailKeyValue = row.key;
    this.detailScrollValue = 0;
    this.requestRender();
  }

  private backToList(): void {
    this.viewMode = "list";
    this.detailKeyValue = undefined;
    this.detailScrollValue = 0;
    this.requestRender();
  }

  private moveCursor(delta: number): void {
    const rows = this.rows();
    if (rows.length === 0 || delta === 0) return;
    const current = Math.max(this.currentIndex(), 0);
    const index = (((current + delta) % rows.length) + rows.length) % rows.length;
    const row = rows[index];
    if (row === undefined) return;
    this.cursorKey = row.key;
    this.lastCursorIndex = index;
    this.requestRender();
  }

  private scrollDetailBy(delta: number): void {
    const row = this.detailRow();
    if (row === undefined || delta === 0) return;
    const width = this.lastContentWidth > 0 ? this.lastContentWidth : 76;
    const total = buildMemoryDetailLines(row, width).length;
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
    const row = this.detailRow();
    if (row === undefined) return;
    const width = this.lastContentWidth > 0 ? this.lastContentWidth : 76;
    const total = buildMemoryDetailLines(row, width).length;
    const visible = this.lastDetailVisible > 0 ? this.lastDetailVisible : this.detailRows;
    const max = Math.max(0, total - visible);
    const next = Math.max(0, Math.min(position, max));
    if (next !== this.detailScrollValue) {
      this.detailScrollValue = next;
      this.requestRender();
    }
  }

  private reconcileCursor(): void {
    const rows = this.rows();
    if (rows.length === 0) {
      this.cursorKey = undefined;
      this.lastCursorIndex = 0;
      this.listScrollStart = 0;
      return;
    }
    const found = rows.findIndex((row) => row.key === this.cursorKey);
    if (found >= 0) {
      this.lastCursorIndex = found;
      return;
    }
    const index = Math.max(0, Math.min(this.lastCursorIndex, rows.length - 1));
    this.cursorKey = rows[index]?.key;
    this.lastCursorIndex = index;
  }

  private rows(): Row[] {
    const rows: Row[] = [];
    for (const library of this.librariesState) {
      if (library.error !== undefined) continue;
      for (const entry of library.entries) {
        rows.push({ key: rowKeyFor(library.location, entry.name), library, entry });
      }
    }
    return rows;
  }

  private currentIndex(): number {
    const rows = this.rows();
    if (rows.length === 0) return -1;
    const found = rows.findIndex((row) => row.key === this.cursorKey);
    if (found >= 0) {
      this.lastCursorIndex = found;
      return found;
    }
    const index = Math.max(0, Math.min(this.lastCursorIndex, rows.length - 1));
    this.cursorKey = rows[index]?.key;
    this.lastCursorIndex = index;
    return index;
  }

  private currentRow(): Row | undefined {
    const rows = this.rows();
    const index = this.currentIndex();
    return index >= 0 ? rows[index] : undefined;
  }

  private confirmRow(): Row | undefined {
    if (this.confirmDeleteKey === undefined) return undefined;
    return this.rows().find((row) => row.key === this.confirmDeleteKey);
  }

  private detailRow(): Row | undefined {
    if (this.detailKeyValue === undefined) return undefined;
    return this.rows().find((row) => row.key === this.detailKeyValue);
  }

  private paint(color: MemoryPaintColor, text: string): string {
    return this.options.theme.fg(color, text);
  }

  private bold(text: string): string {
    return this.options.theme.bold(text);
  }

  private terminalRows(): number | undefined {
    const rows = this.options.getTerminalRows?.();
    if (rows === undefined || !Number.isFinite(rows) || rows <= 0) return undefined;
    return Math.floor(rows);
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
    this.options.done();
  }
}
