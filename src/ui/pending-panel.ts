/**
 * Interactive pending review panel: transactional proposal bundle cards with
 * ordered operations and inline detail, legacy pending writes, whole-bundle
 * confirm/reject, scrolling, mouse handling and live refresh.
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
import type { BundleDeleteOperation, BundleOperation } from "../bundle-store.js";
import { DEFAULT_DESCRIPTION_CHAR_LIMIT, DEFAULT_ENTRY_BODY_CHAR_LIMIT } from "../config.js";
import { formatPendingBacklogWarning, type PendingWrite, pendingCounts } from "../pending.js";
import type { PendingBundleEntry, PendingBundleState, PendingMeta } from "../pending-bundles.js";

export interface PendingPanelKeybindings {
  matches(data: string, binding: string): boolean;
}

export interface PendingActionResult {
  readonly ok: boolean;
  readonly message: string;
  /** Local state label shown on a bundle after an action failure. */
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
  readonly getMeta?: () => PendingMeta | undefined;
  readonly confirm: (item: PendingWrite) => Promise<PendingActionResult>;
  readonly reject: (item: PendingWrite) => Promise<PendingActionResult> | PendingActionResult;
  readonly confirmBundle?: (entry: PendingBundleEntry) => Promise<PendingActionResult>;
  readonly rejectBundle?: (entry: PendingBundleEntry) => Promise<PendingActionResult>;
  readonly refresh?: () => Promise<void> | void;
  readonly refreshIntervalMs?: number;
  readonly onChanged?: () => Promise<void> | void;
  readonly requestRender?: () => void;
  readonly done: () => void;
  /** Maximum candidate rows shown before the window scrolls (default 10). */
  readonly visibleRows?: number;
  /** Dream pending backlog warning threshold; omit to hide the warning. */
  readonly maxPending?: number;
  /** Character limits used to label over-limit descriptions and bodies. */
  readonly limits?: PendingPanelLimits;
}

type SelectableRow =
  | {
      readonly kind: "bundle";
      readonly key: string;
      readonly bundleId: string;
      readonly entry: PendingBundleEntry;
    }
  | {
      readonly kind: "operation";
      readonly key: string;
      readonly bundleId: string;
      readonly entry: PendingBundleEntry;
      readonly operationIndex: number;
    }
  | { readonly kind: "legacy"; readonly key: string; readonly item: PendingWrite };

type ToggleKind = "bundle" | "operation" | "legacyMark";

interface LayoutLine {
  readonly text: string;
  readonly rowKey?: string;
  readonly ownerKey?: string;
  readonly toggleKey?: string;
  readonly toggleKind?: ToggleKind;
}

interface RenderTarget {
  readonly line: number;
  readonly rowKey?: string;
  readonly ownerKey?: string;
  readonly toggleKey?: string;
  readonly toggleKind?: ToggleKind;
}

interface BundleOverride {
  readonly state: PendingBundleState;
  readonly detail?: string;
  readonly revision?: string;
}

const DEFAULT_VISIBLE_ROWS = 10;
const SOURCE_ORDER = ["heuristic", "model", "dream", "unspecified"] as const;
const STATE_ORDER: readonly PendingBundleState[] = [
  "pending",
  "refused",
  "stale",
  "invalid",
  "quarantine",
  "conflict",
  "busy",
  "rolled-back",
  "error",
];

function stateColor(state: PendingBundleState): "success" | "muted" | "warning" | "error" {
  if (state === "pending") return "success";
  if (state === "refused") return "muted";
  if (state === "quarantine") return "warning";
  return "error";
}

function oneLine(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, " ").trim();
}

function entryLocation(operation: {
  readonly scope: "global" | "domain";
  readonly domain?: string;
}): string {
  if (operation.scope === "global") return "global";
  const domain = (operation.domain ?? "").trim();
  return domain === "" || domain === "self" ? "self" : domain;
}

function baselineSummary(baseline: string): string {
  if (baseline === "absent") return "absent";
  return baseline.length > 12 ? `${baseline.slice(0, 12)}…` : baseline;
}

export class PendingPanel implements Component {
  capturesViewportInput = true;
  private itemsState: PendingWrite[];
  private bundlesState: PendingBundleEntry[];
  private meta: PendingMeta | undefined;
  private readonly checked = new Set<string>();
  private readonly expandedBundles = new Set<string>();
  private readonly expandedOps = new Set<string>();
  private readonly overrides = new Map<string, BundleOverride>();
  private cursorKey: string | undefined;
  private scrollStart = 0;
  private centerCursor = false;
  private manualScroll = false;
  private lastLayoutMaxScroll = 0;
  private lastRenderTargets: RenderTarget[] = [];
  private finished = false;
  private busy = false;
  private refreshInFlight = false;
  private refreshError: string | undefined;
  private result: PendingActionResult | undefined;
  private readonly visibleRows: number;
  private readonly descriptionLimit: number;
  private readonly contentLimit: number;
  private refreshTimer: ReturnType<typeof setInterval> | undefined = undefined;

  constructor(private readonly options: PendingPanelOptions) {
    this.itemsState = [...options.getItems()];
    this.bundlesState = [...(options.getBundles?.() ?? [])];
    this.meta = options.getMeta?.();
    this.visibleRows = Math.max(1, Math.floor(options.visibleRows ?? DEFAULT_VISIBLE_ROWS));
    this.descriptionLimit = Math.max(
      1,
      Math.floor(options.limits?.description ?? DEFAULT_DESCRIPTION_CHAR_LIMIT),
    );
    this.contentLimit = Math.max(
      1,
      Math.floor(options.limits?.content ?? DEFAULT_ENTRY_BODY_CHAR_LIMIT),
    );
    this.cursorKey = this.selectableRows()[0]?.key;
    const intervalMs = Math.floor(options.refreshIntervalMs ?? 0);
    if (intervalMs > 0 && options.refresh !== undefined) {
      const timer = setInterval(
        () => {
          void this.refresh();
        },
        Math.max(1, intervalMs),
      );
      if (typeof timer === "object" && typeof timer.unref === "function") timer.unref();
      this.refreshTimer = timer;
    }
  }

  get items(): readonly PendingWrite[] {
    return this.itemsState;
  }

  get bundles(): readonly PendingBundleEntry[] {
    return this.bundlesState;
  }

  get cursor(): number {
    const rows = this.selectableRows();
    const index = rows.findIndex((row) => row.key === this.cursorKey);
    return Math.max(index, 0);
  }

  get isFinished(): boolean {
    return this.finished;
  }

  get resultMessage(): string | undefined {
    return this.result?.message;
  }

  selectedIds(): readonly string[] {
    return this.itemsState.filter((item) => this.checked.has(item.id)).map((item) => item.id);
  }

  invalidate(): void {}

  /** Re-read sources after a live refresh tick or external change. */
  async refresh(): Promise<void> {
    if (this.finished || this.busy || this.refreshInFlight) return;
    const refresh = this.options.refresh;
    if (refresh === undefined) {
      this.syncSources();
      this.requestRender();
      return;
    }
    this.refreshInFlight = true;
    try {
      await refresh();
      this.refreshError = undefined;
    } catch (error) {
      this.refreshError = `Refresh failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.refreshInFlight = false;
    }
    if (this.finished) return;
    this.syncSources();
    this.requestRender();
  }

  handleInput(data: string): void {
    if (this.finished || this.busy) return;
    if (this.options.keybindings.matches(data, "tui.select.cancel") || data === "q") {
      this.finish();
      return;
    }
    const rows = this.selectableRows();
    if (rows.length === 0) {
      if (this.options.keybindings.matches(data, "tui.select.confirm")) this.finish();
      return;
    }
    if (data === "\x1b[5~" || data === "pageup" || data === "u") {
      this.scrollBy(-this.visibleRows);
      return;
    }
    if (data === "\x1b[6~" || data === "pagedown") {
      this.scrollBy(this.visibleRows);
      return;
    }
    if (this.options.keybindings.matches(data, "tui.select.up")) {
      this.moveCursor(-1);
      return;
    }
    if (this.options.keybindings.matches(data, "tui.select.down")) {
      this.moveCursor(1);
      return;
    }
    const row = this.currentRow();
    if (row === undefined) return;
    if (row.kind === "legacy") {
      this.handleLegacyInput(data, row.item);
      return;
    }
    this.handleBundleInput(data, row);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.finished) return undefined;
    if (event.type === "wheel") {
      const delta = event.wheelDelta ?? 0;
      if (delta === 0) return undefined;
      this.scrollBy(delta);
      return { handled: true, render: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return undefined;
    const line = Math.floor(event.y);
    const target = this.lastRenderTargets.find((entry) => entry.line === line);
    if (target === undefined) return undefined;
    const selectKey = target.rowKey ?? target.ownerKey;
    if (selectKey === undefined) return undefined;
    const rows = this.selectableRows();
    if (!rows.some((row) => row.key === selectKey)) return undefined;
    this.cursorKey = selectKey;
    this.centerCursor = false;
    this.manualScroll = false;
    if ((event.clickCount ?? 1) >= 2 && target.toggleKey !== undefined) {
      this.toggleByTarget(target.toggleKind, target.toggleKey);
    }
    this.requestRender();
    return { handled: true, render: true };
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(20, Math.floor(width));
    const border = (text: string): string => this.options.theme.fg("border", text);
    const muted = (text: string): string => this.options.theme.fg("muted", text);
    const titleText =
      this.bundlesState.length === 0
        ? `Pending writes (${this.itemsState.length})`
        : `Pending review (${this.bundlesState.length} ${this.bundlesState.length === 1 ? "bundle" : "bundles"} · ${this.itemsState.length} pending)`;
    const title = this.options.theme.fg("toolTitle", titleText);
    const titleWidth = Math.max(1, safeWidth - 6);
    const fittedTitle = truncateToWidth(title, titleWidth, "…", false);
    const filler = "─".repeat(Math.max(1, safeWidth - 5 - visibleWidth(fittedTitle)));
    const topBorder = `${border("╭─ ")}${fittedTitle}${border(` ${filler}╮`)}`;
    const contentWidth = Math.max(1, safeWidth - 4);

    const bodyEntries: Array<{
      readonly text: string;
      readonly target?: Omit<RenderTarget, "line">;
    }> = [];
    const push = (text: string, target?: Omit<RenderTarget, "line">): void => {
      bodyEntries.push(target === undefined ? { text } : { text, target });
    };

    const hasContent = this.bundlesState.length > 0 || this.itemsState.length > 0;
    if (!hasContent) {
      push(muted("No pending writes."));
      this.pushMetaLines(push, muted);
      if (this.result !== undefined) {
        push(
          this.options.theme.fg(
            this.result.ok ? "success" : "error",
            `Result: ${this.result.message}`,
          ),
        );
      }
      push(muted("Esc close"));
    } else {
      if (this.bundlesState.length > 0) {
        push(muted(this.bundleSummaryLine()));
      }
      if (this.itemsState.length > 0) {
        push(muted(this.legacySummaryLine()));
        const backlogWarning = this.backlogWarning();
        if (backlogWarning !== undefined) {
          push(this.options.theme.fg("warning", backlogWarning));
        }
      }
      this.pushMetaLines(push, muted);

      const layout = this.buildLayout(contentWidth);
      const height = this.visibleRows;
      let start = 0;
      let end = 0;
      if (layout.length > 0) {
        const maxStart = Math.max(0, layout.length - height);
        this.lastLayoutMaxScroll = maxStart;
        const selectedLine = layout.findIndex((line) => line.rowKey === this.cursorKey);
        if (selectedLine >= 0) {
          const outside =
            selectedLine < this.scrollStart || selectedLine >= this.scrollStart + height;
          if (this.centerCursor || (outside && !this.manualScroll)) {
            this.scrollStart = Math.max(
              0,
              Math.min(selectedLine - Math.floor(height / 2), maxStart),
            );
            this.centerCursor = false;
            this.manualScroll = false;
          }
        }
        this.scrollStart = Math.max(0, Math.min(this.scrollStart, maxStart));
        start = this.scrollStart;
        end = Math.min(layout.length, start + height);
      } else {
        this.lastLayoutMaxScroll = 0;
        this.scrollStart = 0;
      }

      if (start > 0) push(muted(`… ${start} above`));
      for (let index = start; index < end; index += 1) {
        const line = layout[index];
        if (line === undefined) continue;
        const target: Omit<RenderTarget, "line"> = {
          ...(line.rowKey === undefined ? {} : { rowKey: line.rowKey }),
          ...(line.ownerKey === undefined ? {} : { ownerKey: line.ownerKey }),
          ...(line.toggleKey === undefined ? {} : { toggleKey: line.toggleKey }),
          ...(line.toggleKind === undefined ? {} : { toggleKind: line.toggleKind }),
        };
        push(line.text, Object.keys(target).length === 0 ? undefined : target);
      }
      if (end < layout.length) push(muted(`… ${layout.length - end} below`));

      const selection = this.currentRow();
      if (selection?.kind === "legacy") {
        const focused = selection.item;
        push(muted("─".repeat(Math.min(contentWidth, 60))));
        const tags: string[] = [
          focused.origin,
          focused.source ?? "unspecified",
          focused.operation,
          focused.scope,
        ];
        if (focused.provenance !== undefined) tags.push(focused.provenance);
        if (focused.proposalOnly === true) tags.push("proposal-only");
        push(this.options.theme.fg("toolTitle", focused.id));
        push(muted(tags.join(" · ")));
        push(focused.description);
        push(muted(`Evidence: ${focused.evidence ?? "(none)"}`));
      }
      if (this.result !== undefined) {
        push(
          this.options.theme.fg(
            this.result.ok ? "success" : "error",
            `Result: ${this.result.message}`,
          ),
        );
      }
      if (selection?.kind === "bundle") {
        push(muted("Bundle: ↑↓ move · Enter/y confirm · r/x reject"));
        push(muted("Space expand bundle · PgUp/PgDn scroll"));
      } else if (selection?.kind === "operation") {
        push(muted("Operation: ↑↓ move · Enter/Space expand"));
        push(muted("Whole bundle: y/c confirm · r/x reject"));
      }
      if (this.itemsState.length > 0) {
        push(muted("Cursor: ↑↓ move · Enter/y confirm · r reject"));
        push(muted("Marked: space toggle · a toggle all · c confirm · x reject"));
      }
      if (this.bundlesState.length > 0 && selection?.kind === "legacy") {
        push(muted("Bundles: Esc close · live refresh active"));
      }
      if (this.bundlesState.length > 0 || layout.length > height) {
        push(muted("PgUp/PgDn scroll · mouse wheel scroll"));
      }
      push(muted("Esc close"));
    }

    const lines: string[] = [topBorder];
    this.lastRenderTargets = [];
    for (const entry of bodyEntries) {
      for (const wrapped of this.wrapLine(entry.text, contentWidth)) {
        const lineIndex = lines.length;
        if (entry.target !== undefined) {
          this.lastRenderTargets.push({ line: lineIndex, ...entry.target });
        }
        lines.push(`${border("│")} ${this.pad(wrapped, contentWidth)} ${border("│")}`);
      }
    }
    lines.push(border(`╰${"─".repeat(safeWidth - 2)}╯`));
    return lines;
  }

  private pushMetaLines(
    push: (text: string, target?: Omit<RenderTarget, "line">) => void,
    muted: (text: string) => string,
  ): void {
    const metaLine = this.metaLine();
    if (metaLine !== undefined) push(muted(metaLine));
    if (this.meta?.loadError !== undefined) {
      push(this.options.theme.fg("error", this.meta.loadError));
    }
    if (this.refreshError !== undefined) {
      push(this.options.theme.fg("error", this.refreshError));
    }
  }

  private buildLayout(width: number): LayoutLine[] {
    const lines: LayoutLine[] = [];
    const muted = (text: string): string => this.options.theme.fg("muted", text);
    for (const entry of this.bundlesState) {
      this.appendBundleLines(entry, lines, width);
    }
    if (this.bundlesState.length > 0 && this.itemsState.length > 0) {
      lines.push({ text: muted("─".repeat(Math.min(width, 60))) });
    }
    for (const item of this.itemsState) {
      const key = `legacy:${item.id}`;
      lines.push({
        text: this.renderItem(item, key === this.cursorKey, width),
        rowKey: key,
        ownerKey: key,
        toggleKey: `legacy-mark:${item.id}`,
        toggleKind: "legacyMark",
      });
    }
    return lines;
  }

  private appendBundleLines(entry: PendingBundleEntry, lines: LayoutLine[], width: number): void {
    const theme = this.options.theme;
    const muted = (text: string): string => theme.fg("muted", text);
    const headerKey = `bundle:${entry.id}`;
    const focused = this.cursorKey === headerKey;
    const display = this.displayEntry(entry);
    const bundle = entry.bundle;
    const cursor = focused ? theme.fg("accent", "❯") : " ";
    const badge = theme.fg(stateColor(display.state), `[${display.state}]`);
    const id = theme.fg(focused ? "accent" : "toolTitle", entry.id);
    const summary = bundle?.summary ?? "(unreadable bundle)";
    lines.push({
      text: truncateToWidth(`${cursor} ${badge} ${id} ${summary}`, width, "…", false),
      rowKey: headerKey,
      ownerKey: headerKey,
      ...(bundle === undefined
        ? {}
        : { toggleKey: `bundle-detail:${entry.id}`, toggleKind: "bundle" as const }),
    });
    const detail = this.displayDetail(entry);
    if (detail !== undefined && detail !== "") {
      this.appendWrapped(
        lines,
        "  ",
        theme.fg(stateColor(display.state), detail),
        width,
        headerKey,
      );
    }
    if (bundle === undefined) return;
    const expanded = this.expandedBundles.has(entry.id);
    const reason = bundle.reason?.trim() ?? "";
    if (reason !== "") {
      if (expanded) {
        this.appendWrapped(lines, `  ${muted("reason:")} `, reason, width, headerKey);
      } else {
        lines.push({
          text: truncateToWidth(`  ${muted("reason:")} ${oneLine(reason)}`, width, "…", false),
          ownerKey: headerKey,
        });
      }
    }
    if (expanded) {
      this.appendLabeledDetail(lines, "Full summary", bundle.summary, width, headerKey);
      const metaText = `created ${bundle.createdAt} · updated ${bundle.updatedAt} · source ${bundle.source}`;
      this.appendWrapped(lines, "  ", muted(metaText), width, headerKey);
    }
    if (bundle.operations.length === 0) {
      lines.push({
        text: truncateToWidth(`  ${muted("No operations in this bundle.")}`, width, "…", false),
        ownerKey: headerKey,
      });
      return;
    }
    for (let index = 0; index < bundle.operations.length; index += 1) {
      const operation = bundle.operations[index];
      if (operation === undefined) continue;
      this.appendOperationLines(entry.id, operation, index, lines, width);
    }
  }

  private appendOperationLines(
    bundleId: string,
    operation: BundleOperation,
    index: number,
    lines: LayoutLine[],
    width: number,
  ): void {
    const theme = this.options.theme;
    const muted = (text: string): string => theme.fg("muted", text);
    const opKey = `bundle:${bundleId}#${index}`;
    const expandedKey = `${bundleId}#${index}`;
    const focused = this.cursorKey === opKey;
    const expanded = this.expandedOps.has(expandedKey);
    const cursor = focused ? theme.fg("accent", "❯") : " ";
    const marker = expanded ? "▾" : "▸";
    const label = `${index + 1}. ${operation.action} ${this.operationLabel(operation)}`;
    lines.push({
      text: truncateToWidth(
        `${cursor} ${marker} ${theme.fg(focused ? "accent" : "toolTitle", label)}`,
        width,
        "…",
        false,
      ),
      rowKey: opKey,
      ownerKey: opKey,
      toggleKey: `op-detail:${expandedKey}`,
      toggleKind: "operation",
    });
    lines.push({
      text: truncateToWidth(
        `  ${muted("effect:")} ${this.effectText(operation)}`,
        width,
        "…",
        false,
      ),
      ownerKey: opKey,
    });
    const description =
      operation.action === "upsert" ||
      operation.action === "create_domain" ||
      operation.action === "update_domain"
        ? operation.description
        : undefined;
    if (description !== undefined) {
      this.appendLengthLine(lines, "description", description, this.descriptionLimit, width, opKey);
    }
    if (operation.action === "upsert") {
      this.appendLengthLine(lines, "content", operation.content, this.contentLimit, width, opKey);
    }
    const reason = operation.reason?.trim() ?? "";
    if (reason !== "") {
      lines.push({
        text: truncateToWidth(`  ${muted("reason:")} ${oneLine(reason)}`, width, "…", false),
        ownerKey: opKey,
      });
    }
    if (!expanded) return;
    if (description !== undefined) {
      this.appendLabeledDetail(
        lines,
        `Full description (${description.length}/${this.descriptionLimit})`,
        description === "" ? "(none)" : description,
        width,
        opKey,
      );
    }
    if (operation.action === "upsert") {
      this.appendLabeledDetail(
        lines,
        `Full content (${operation.content.length}/${this.contentLimit})`,
        operation.content === "" ? "(empty)" : operation.content,
        width,
        opKey,
      );
    }
    if (reason !== "") {
      this.appendLabeledDetail(lines, "Full reason", reason, width, opKey);
    }
    this.appendWrapped(lines, `  ${muted("baseline:")} `, operation.baseline, width, opKey);
  }

  private appendLengthLine(
    lines: LayoutLine[],
    label: "description" | "content",
    value: string,
    limit: number,
    width: number,
    ownerKey: string,
  ): void {
    const theme = this.options.theme;
    const muted = (text: string): string => theme.fg("muted", text);
    const over = value.length > limit;
    const status = `${value.length}/${limit}${over ? " over limit" : ""}`;
    const statusText = over ? theme.fg("warning", status) : status;
    const preview =
      value === "" ? (label === "description" ? "(none)" : "(empty)") : oneLine(value);
    lines.push({
      text: truncateToWidth(`  ${muted(label)} (${statusText}): ${preview}`, width, "…", false),
      ownerKey,
    });
  }

  private appendLabeledDetail(
    lines: LayoutLine[],
    label: string,
    value: string,
    width: number,
    ownerKey: string,
  ): void {
    lines.push({
      text: truncateToWidth(`  ${this.options.theme.fg("muted", `${label}:`)}`, width, "…", false),
      ownerKey,
    });
    this.appendWrapped(lines, "    ", value, width, ownerKey);
  }

  private appendWrapped(
    lines: LayoutLine[],
    prefix: string,
    text: string,
    width: number,
    ownerKey: string,
  ): void {
    const prefixWidth = visibleWidth(prefix);
    const available = Math.max(1, width - prefixWidth);
    const paragraphs = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    for (const paragraph of paragraphs) {
      if (paragraph === "") {
        lines.push({ text: prefix.trimEnd(), ownerKey });
        continue;
      }
      for (const part of wrapTextWithAnsi(paragraph, available)) {
        lines.push({
          text: truncateToWidth(`${prefix}${part}`, width, "…", false),
          ownerKey,
        });
      }
    }
  }

  private operationLabel(operation: BundleOperation): string {
    switch (operation.action) {
      case "upsert":
        return `${entryLocation(operation)}:${operation.name} · ${operation.category}`;
      case "delete":
        return this.deleteLabel(operation);
      case "create_domain":
      case "update_domain":
        return operation.name;
    }
  }

  private deleteLabel(operation: BundleDeleteOperation): string {
    return `${entryLocation(operation)}:${operation.name}`;
  }

  private effectText(operation: BundleOperation): string {
    const baseline = `baseline ${baselineSummary(operation.baseline)}`;
    switch (operation.action) {
      case "upsert":
        return `${operation.baseline === "absent" ? "creates a new entry" : "replaces the existing entry"} · ${baseline}`;
      case "delete":
        return `deletes the existing entry · ${baseline}`;
      case "create_domain":
        return `creates a shared domain definition and activates it in this project · ${baseline}`;
      case "update_domain":
        return `updates the shared domain definition and activation · ${baseline}`;
    }
  }

  private displayEntry(entry: PendingBundleEntry): {
    readonly state: PendingBundleState;
    readonly detail: string | undefined;
  } {
    const override = this.overrides.get(entry.id);
    if (override !== undefined) {
      return { state: override.state, detail: override.detail };
    }
    return { state: entry.state, detail: entry.detail };
  }

  private displayDetail(entry: PendingBundleEntry): string | undefined {
    return this.displayEntry(entry).detail;
  }

  private bundleSummaryLine(): string {
    const counts = new Map<PendingBundleState, number>();
    for (const entry of this.bundlesState) {
      const state = this.displayEntry(entry).state;
      counts.set(state, (counts.get(state) ?? 0) + 1);
    }
    const parts = [`bundles ${this.bundlesState.length}`, `pending ${counts.get("pending") ?? 0}`];
    for (const state of STATE_ORDER) {
      if (state === "pending") continue;
      const count = counts.get(state);
      if (count !== undefined && count > 0) parts.push(`${state} ${count}`);
    }
    return parts.join(" · ");
  }

  private legacySummaryLine(): string {
    const counts = new Map<string, number>();
    for (const item of this.itemsState) {
      const key = item.source ?? "unspecified";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const origin = pendingCounts(this.itemsState);
    const parts = [`total ${origin.total}`, `shared ${origin.shared}`, `local ${origin.local}`];
    for (const key of SOURCE_ORDER) {
      const count = counts.get(key);
      if (count !== undefined) parts.push(`${key} ${count}`);
    }
    const marked = this.checked.size;
    if (marked > 0) parts.push(`marked ${marked}`);
    return parts.join(" · ");
  }

  private metaLine(): string | undefined {
    const meta = this.meta;
    if (meta === undefined) return undefined;
    const parts: string[] = [];
    if (meta.provisionalPending !== undefined || meta.provisionalRefused !== undefined) {
      parts.push(
        `provisional ${meta.provisionalPending ?? 0} pending · ${meta.provisionalRefused ?? 0} refused`,
      );
    }
    if (meta.quarantine !== undefined) parts.push(`quarantine ${meta.quarantine}`);
    return parts.length === 0 ? undefined : parts.join(" · ");
  }

  private backlogWarning(): string | undefined {
    const maxPending = this.options.maxPending;
    if (maxPending === undefined) return undefined;
    return formatPendingBacklogWarning(this.itemsState, maxPending);
  }

  private renderItem(item: PendingWrite, focused: boolean, width: number): string {
    const theme = this.options.theme;
    const cursor = focused ? theme.fg("accent", "❯") : " ";
    const checkbox = this.checked.has(item.id)
      ? theme.fg("success", "[x]")
      : theme.fg("muted", "[ ]");
    const tags: string[] = [item.origin];
    if (item.source !== undefined) tags.push(item.source);
    if (item.provenance !== undefined) tags.push(item.provenance);
    if (item.proposalOnly === true) tags.push("proposal-only");
    const tagText = tags.length === 0 ? "" : ` ${theme.fg("muted", `[${tags.join(" ")}]`)}`;
    const id = theme.fg(focused ? "accent" : "toolTitle", item.id);
    const line = `${cursor} ${checkbox} ${id}${tagText} ${item.description}`;
    return truncateToWidth(line, width, "…", false);
  }

  private selectableRows(): SelectableRow[] {
    const rows: SelectableRow[] = [];
    for (const entry of this.bundlesState) {
      rows.push({ kind: "bundle", key: `bundle:${entry.id}`, bundleId: entry.id, entry });
      if (entry.bundle === undefined) continue;
      for (let index = 0; index < entry.bundle.operations.length; index += 1) {
        rows.push({
          kind: "operation",
          key: `bundle:${entry.id}#${index}`,
          bundleId: entry.id,
          entry,
          operationIndex: index,
        });
      }
    }
    for (const item of this.itemsState) {
      rows.push({ kind: "legacy", key: `legacy:${item.id}`, item });
    }
    return rows;
  }

  private currentRow(): SelectableRow | undefined {
    return this.selectableRows().find((row) => row.key === this.cursorKey);
  }

  private handleLegacyInput(data: string, item: PendingWrite): void {
    if (data === " ") {
      this.toggleLegacy(item);
      return;
    }
    if (data === "a") {
      this.toggleAll();
      return;
    }
    if (this.options.keybindings.matches(data, "tui.select.confirm") || data === "y") {
      void this.runItems([item], "confirm");
      return;
    }
    if (data === "r") {
      void this.runItems([item], "reject");
      return;
    }
    if (data === "c") {
      void this.runMarked("confirm");
      return;
    }
    if (data === "x") void this.runMarked("reject");
  }

  private handleBundleInput(
    data: string,
    row: Extract<SelectableRow, { kind: "bundle" | "operation" }>,
  ): void {
    if (data === " " || data === "d") {
      if (row.kind === "bundle") {
        if (row.entry.bundle !== undefined) this.toggleBundleExpansion(row.bundleId);
      } else {
        this.toggleOperationExpansion(row.bundleId, row.operationIndex);
      }
      return;
    }
    if (this.options.keybindings.matches(data, "tui.select.confirm")) {
      if (row.kind === "bundle") void this.runBundle(row.entry, "confirm");
      else this.toggleOperationExpansion(row.bundleId, row.operationIndex);
      return;
    }
    if (data === "y" || data === "c") {
      void this.runBundle(row.entry, "confirm");
      return;
    }
    if (data === "r" || data === "x") void this.runBundle(row.entry, "reject");
  }

  private toggleBundleExpansion(bundleId: string): void {
    if (this.expandedBundles.has(bundleId)) this.expandedBundles.delete(bundleId);
    else this.expandedBundles.add(bundleId);
    this.requestRender();
  }

  private toggleOperationExpansion(bundleId: string, operationIndex: number): void {
    const key = `${bundleId}#${operationIndex}`;
    if (this.expandedOps.has(key)) this.expandedOps.delete(key);
    else this.expandedOps.add(key);
    this.requestRender();
  }

  private toggleLegacy(item: PendingWrite): void {
    if (this.checked.has(item.id)) this.checked.delete(item.id);
    else this.checked.add(item.id);
    this.requestRender();
  }

  private toggleByTarget(kind: ToggleKind | undefined, key: string): void {
    if (kind === "bundle") {
      const id = key.startsWith("bundle-detail:") ? key.slice("bundle-detail:".length) : key;
      if (this.bundlesState.some((entry) => entry.id === id && entry.bundle !== undefined)) {
        this.toggleBundleExpansion(id);
      }
      return;
    }
    if (kind === "operation") {
      const raw = key.startsWith("op-detail:") ? key.slice("op-detail:".length) : key;
      const separator = raw.lastIndexOf("#");
      if (separator <= 0) return;
      const id = raw.slice(0, separator);
      const index = Number.parseInt(raw.slice(separator + 1), 10);
      if (Number.isInteger(index)) this.toggleOperationExpansion(id, index);
      return;
    }
    if (kind === "legacyMark") {
      const id = key.startsWith("legacy-mark:") ? key.slice("legacy-mark:".length) : key;
      const item = this.itemsState.find((candidate) => candidate.id === id);
      if (item !== undefined) this.toggleLegacy(item);
    }
  }

  private toggleAll(): void {
    const allChecked = this.itemsState.every((item) => this.checked.has(item.id));
    if (allChecked) {
      for (const item of this.itemsState) this.checked.delete(item.id);
    } else {
      for (const item of this.itemsState) this.checked.add(item.id);
    }
    this.requestRender();
  }

  private async runMarked(action: "confirm" | "reject"): Promise<void> {
    const marked = this.itemsState.filter((item) => this.checked.has(item.id));
    if (marked.length === 0) {
      this.result = { ok: false, message: "No items marked; press space to mark items first." };
      this.requestRender();
      return;
    }
    await this.runItems(marked, action);
  }

  private async runItems(
    items: readonly PendingWrite[],
    action: "confirm" | "reject",
  ): Promise<void> {
    if (this.busy || items.length === 0) return;
    this.busy = true;
    const results: Array<{ id: string; outcome: PendingActionResult }> = [];
    for (const item of items) {
      let outcome: PendingActionResult;
      try {
        outcome =
          action === "confirm" ? await this.options.confirm(item) : await this.options.reject(item);
      } catch (error) {
        outcome = {
          ok: false,
          message: `Pending write ${item.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      results.push({ id: item.id, outcome });
      try {
        await this.options.onChanged?.();
      } catch {
        // A status refresh failure must not block the remaining pending items.
      }
    }
    this.busy = false;
    this.syncSources();
    if (results.length === 1) {
      const only = results[0];
      if (only !== undefined) this.result = only.outcome;
    } else {
      const ok = results.every((entry) => entry.outcome.ok);
      const message = results.map((entry) => `${entry.id}: ${entry.outcome.message}`).join(" | ");
      this.result = { ok, message };
    }
    this.requestRender();
    const allOk = results.every((entry) => entry.outcome.ok);
    if (this.selectableRows().length === 0 && allOk) this.finish();
  }

  private blockedBundleAction(
    entry: PendingBundleEntry,
    action: "confirm" | "reject",
    state: PendingBundleState,
  ): string | undefined {
    const verb = action === "confirm" ? "confirmed" : "rejected";
    if (entry.bundle === undefined) {
      if (entry.unreadable === true) {
        return `Bundle ${entry.id} is invalid and cannot be ${verb}; repair or remove the active bundle file.`;
      }
      return `Bundle ${entry.id} is invalid and cannot be ${verb}.`;
    }
    if (state === "invalid" && action === "confirm") {
      return `Bundle ${entry.id} is invalid and cannot be ${verb}.`;
    }
    if (entry.bundle.status === "refused" || state === "refused") {
      return `Bundle ${entry.id} was already refused; there is nothing to ${action}.`;
    }
    if (state === "quarantine" && action === "confirm") {
      return `Bundle ${entry.id} is quarantined by the memory safety scan; reject it or review the source before confirming.`;
    }
    return undefined;
  }

  private async runBundle(entry: PendingBundleEntry, action: "confirm" | "reject"): Promise<void> {
    if (this.busy) return;
    const display = this.displayEntry(entry);
    const blocked = this.blockedBundleAction(entry, action, display.state);
    if (blocked !== undefined) {
      this.result = { ok: false, message: blocked };
      this.requestRender();
      return;
    }
    const callback = action === "confirm" ? this.options.confirmBundle : this.options.rejectBundle;
    if (callback === undefined) {
      this.result = { ok: false, message: "Bundle actions are not configured." };
      this.requestRender();
      return;
    }
    this.busy = true;
    let outcome: PendingActionResult;
    try {
      outcome = await callback(entry);
    } catch (error) {
      outcome = {
        ok: false,
        message: `Proposal bundle ${entry.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        state: "error",
      };
    }
    if (outcome.ok) {
      this.overrides.delete(entry.id);
    } else {
      const state = outcome.state ?? "error";
      this.overrides.set(entry.id, {
        state,
        ...(outcome.message === undefined ? {} : { detail: outcome.message }),
        ...(entry.revision === undefined ? {} : { revision: entry.revision }),
      });
    }
    try {
      await this.options.onChanged?.();
    } catch {
      // A status refresh failure must not hide the bundle action result.
    }
    this.syncSources();
    this.busy = false;
    this.result = outcome;
    this.requestRender();
    if (outcome.ok && this.selectableRows().length === 0) this.finish();
  }

  private syncSources(): void {
    const oldRows = this.selectableRows();
    const oldIndex = Math.max(
      0,
      oldRows.findIndex((row) => row.key === this.cursorKey),
    );
    this.itemsState = [...this.options.getItems()];
    this.bundlesState = [...(this.options.getBundles?.() ?? [])];
    this.meta = this.options.getMeta?.();
    const liveLegacy = new Set(this.itemsState.map((item) => item.id));
    for (const id of [...this.checked]) {
      if (!liveLegacy.has(id)) this.checked.delete(id);
    }
    const liveBundles = new Set(
      this.bundlesState.filter((entry) => entry.bundle !== undefined).map((entry) => entry.id),
    );
    for (const id of [...this.expandedBundles]) {
      if (!liveBundles.has(id)) this.expandedBundles.delete(id);
    }
    for (const key of [...this.expandedOps]) {
      const separator = key.lastIndexOf("#");
      const id = separator < 0 ? key : key.slice(0, separator);
      if (!liveBundles.has(id)) this.expandedOps.delete(key);
    }
    for (const [id, override] of [...this.overrides]) {
      const entry = this.bundlesState.find((candidate) => candidate.id === id);
      if (entry === undefined || override.revision !== entry.revision) this.overrides.delete(id);
    }
    const newRows = this.selectableRows();
    if (newRows.length === 0) {
      this.cursorKey = undefined;
      this.scrollStart = 0;
      this.centerCursor = false;
      this.manualScroll = false;
      return;
    }
    if (this.cursorKey === undefined || !newRows.some((row) => row.key === this.cursorKey)) {
      const index = Math.min(oldIndex, newRows.length - 1);
      this.cursorKey = newRows[index]?.key;
      this.centerCursor = true;
      this.manualScroll = false;
    }
  }

  private moveCursor(delta: number): void {
    const rows = this.selectableRows();
    if (rows.length === 0) return;
    const current = rows.findIndex((row) => row.key === this.cursorKey);
    const base = Math.max(current, 0);
    const next = (base + delta + rows.length) % rows.length;
    this.cursorKey = rows[next]?.key;
    this.centerCursor = true;
    this.manualScroll = false;
    this.requestRender();
  }

  private scrollBy(delta: number): void {
    const maxStart = this.lastLayoutMaxScroll;
    const next = Math.max(0, Math.min(this.scrollStart + delta, maxStart));
    if (next === this.scrollStart) return;
    this.scrollStart = next;
    this.manualScroll = true;
    this.centerCursor = false;
    this.requestRender();
  }

  private requestRender(): void {
    this.options.requestRender?.();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.refreshTimer !== undefined) clearInterval(this.refreshTimer);
    this.options.done();
  }

  private wrapLine(line: string, width: number): string[] {
    if (line === "") return [""];
    return wrapTextWithAnsi(line, width).map((part) => truncateToWidth(part, width, "…", false));
  }

  private pad(text: string, width: number): string {
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
  }
}
