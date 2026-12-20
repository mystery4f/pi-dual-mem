/**
 * Interactive pending review panel: vertical card workbench. Each bundle is one
 * card and each legacy single item is a one-operation card; whole-bundle
 * confirm/reject, optional rejection reason picker, expansion, scrolling, mouse
 * handling, live refresh and width degradation.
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
import { formatPendingBacklogWarning, type PendingWrite, pendingCounts } from "../pending.js";
import type { PendingBundleEntry, PendingBundleState, PendingMeta } from "../pending-bundles.js";
import {
  REJECTION_CODES,
  type RejectionCode,
  type RejectionInput,
  type ReviewEvidence,
  type ReviewItem,
  type ReviewOperation,
  reviewItemTitle,
  reviewOperationDomain,
  reviewOperationFromBundle,
  reviewOperationTarget,
} from "../review-store.js";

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
  /** Canonical ReviewItem v2 cards; when present legacy rows are merged by id. */
  readonly getReviewItems?: () => readonly ReviewItem[];
  readonly getMeta?: () => PendingMeta | undefined;
  readonly confirm: (item: PendingWrite) => Promise<PendingActionResult>;
  readonly reject: (
    item: PendingWrite,
    rejection?: RejectionInput,
  ) => Promise<PendingActionResult> | PendingActionResult;
  readonly confirmBundle?: (entry: PendingBundleEntry) => Promise<PendingActionResult>;
  readonly rejectBundle?: (
    entry: PendingBundleEntry,
    rejection?: RejectionInput,
  ) => Promise<PendingActionResult>;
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
  /** Maximum rows shown before the window scrolls (default 10). */
  readonly visibleRows?: number;
  /** Dream pending backlog warning threshold; omit to hide the warning. */
  readonly maxPending?: number;
  /** Character limits used to label over-limit descriptions and bodies. */
  readonly limits?: PendingPanelLimits;
  /** Whether r opens the optional rejection reason picker (default true). */
  readonly rejectReasonFlow?: boolean;
}

type CardSource =
  | {
      readonly type: "bundle";
      readonly entry: PendingBundleEntry;
      readonly review?: ReviewItem;
    }
  | {
      readonly type: "review";
      readonly item: ReviewItem;
      readonly entry?: PendingBundleEntry;
      readonly legacy?: PendingWrite;
    }
  | { readonly type: "legacy"; readonly item: PendingWrite };

interface CardOperation {
  readonly action: string;
  readonly target: string;
  readonly domain: string;
  readonly category?: string;
  readonly description?: string;
  readonly content?: string;
  readonly reason?: string;
  readonly baseline: string;
  readonly diffSummary: string;
  readonly added: number;
  readonly removed: number;
}

interface Card {
  readonly key: string;
  readonly id: string;
  readonly kind: "bundle" | "single";
  readonly source: CardSource;
  readonly title: string;
  readonly summary: string;
  readonly state: PendingBundleState;
  readonly detail?: string;
  readonly revision?: string;
  readonly operations: readonly CardOperation[];
  readonly domains: readonly string[];
  readonly reason?: string;
  readonly evidence?: ReviewEvidence;
  readonly risks: readonly string[];
  readonly decision?: ReviewItem["decision"];
  readonly sourceLabel: string;
  readonly unreadable: boolean;
}

interface LayoutLine {
  readonly text: string;
  readonly rowKey?: string;
  readonly ownerKey?: string;
  readonly toggleKey?: string;
  readonly toggleKind?: ToggleKind;
}

type ToggleKind = "card" | "legacyMark";

interface RenderTarget {
  readonly line: number;
  readonly rowKey?: string;
  readonly ownerKey?: string;
  readonly toggleKey?: string;
  readonly toggleKind?: ToggleKind;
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
  readonly note: string;
}

const DEFAULT_VISIBLE_ROWS = 10;
const SOURCE_ORDER = ["heuristic", "model", "dream", "unspecified"] as const;
const STATE_ORDER: readonly PendingBundleState[] = [
  "pending",
  "quarantine",
  "rejected",
  "refused",
  "applied",
  "stale",
  "invalid",
  "conflict",
  "busy",
  "rolled-back",
  "error",
];

function isHistoryState(state: PendingBundleState): boolean {
  return state === "applied" || state === "rejected" || state === "refused";
}

function stateColor(
  state: PendingBundleState,
): "success" | "muted" | "warning" | "error" | "accent" {
  if (state === "pending") return "success";
  if (state === "refused" || state === "rejected" || state === "applied") return "muted";
  if (state === "quarantine") return "warning";
  return "error";
}

function oneLine(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, " ").trim();
}

function locationOf(operation: {
  readonly scope?: "global" | "domain";
  readonly domain?: string;
}): string {
  if (operation.scope === "global") return "global";
  const domain = (operation.domain ?? "").trim();
  return domain === "" || domain === "self" ? "self" : domain;
}

function baselineSummary(baseline: string): string {
  if (baseline === "absent" || baseline === "unknown") return baseline;
  return baseline.length > 12 ? `${baseline.slice(0, 12)}…` : baseline;
}

function bundleOperationToCard(operation: BundleOperation): CardOperation {
  const review = reviewOperationFromBundle(operation);
  const target =
    operation.action === "create_domain" || operation.action === "update_domain"
      ? operation.name
      : `${locationOf(operation)}:${operation.name}`;
  const description = operation.action === "delete" ? undefined : operation.description;
  const content = operation.action === "upsert" ? operation.content : undefined;
  return {
    action: operation.action,
    target,
    domain: reviewOperationDomain(review),
    ...(operation.action === "upsert" ? { category: operation.category } : {}),
    ...(description === undefined ? {} : { description }),
    ...(content === undefined ? {} : { content }),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
    baseline: operation.baseline,
    diffSummary: review.diff.summary,
    added: review.diff.added,
    removed: review.diff.removed,
  };
}

function reviewOperationToCard(operation: ReviewOperation): CardOperation {
  return {
    action: operation.action,
    target: reviewOperationTarget(operation),
    domain: reviewOperationDomain(operation),
    ...(operation.category === undefined ? {} : { category: String(operation.category) }),
    ...(operation.description === undefined ? {} : { description: operation.description }),
    ...(operation.content === undefined ? {} : { content: operation.content }),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
    baseline: operation.baseline,
    diffSummary: operation.diff.summary,
    added: operation.diff.added,
    removed: operation.diff.removed,
  };
}

function legacyOperation(item: PendingWrite): CardOperation {
  const action = item.operation === "delete" ? "delete" : "upsert";
  const domain = item.scope === "global" ? "global" : "self";
  const target = `${domain}:${item.id}`;
  return {
    action,
    target,
    domain,
    description: item.description,
    baseline: "unknown",
    diffSummary: item.operation === "delete" ? "delete full entry" : "pending write",
    added: 0,
    removed: 0,
  };
}

function reviewStatusState(item: ReviewItem): PendingBundleState {
  if (item.status === "pending") {
    return item.quarantine !== undefined || item.risks?.includes("quarantine") === true
      ? "quarantine"
      : "pending";
  }
  if (item.status === "rejected") return "rejected";
  if (item.status === "refused") return "refused";
  return "applied";
}

function domainsOf(operations: readonly CardOperation[]): string[] {
  const domains = new Set<string>();
  for (const operation of operations) {
    if (operation.domain !== "") domains.add(operation.domain);
  }
  return [...domains];
}

export class PendingPanel implements Component {
  capturesViewportInput = true;
  private itemsState: PendingWrite[];
  private bundlesState: PendingBundleEntry[];
  private reviewItemsState: ReviewItem[];
  private meta: PendingMeta | undefined;
  private readonly checked = new Set<string>();
  private readonly expandedCards = new Set<string>();
  private readonly overrides = new Map<string, CardOverride>();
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
  private rejectFlow: RejectFlow | undefined;
  private readonly visibleRows: number;
  private readonly descriptionLimit: number;
  private readonly contentLimit: number;
  private readonly rejectReasonFlow: boolean;
  private refreshTimer: ReturnType<typeof setInterval> | undefined = undefined;

  constructor(private readonly options: PendingPanelOptions) {
    this.itemsState = [...options.getItems()];
    this.bundlesState = [...(options.getBundles?.() ?? [])];
    this.reviewItemsState = [...(options.getReviewItems?.() ?? [])];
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
    this.rejectReasonFlow = options.rejectReasonFlow !== false;
    this.cursorKey = this.cards()[0]?.key;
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

  get reviewItems(): readonly ReviewItem[] {
    return this.reviewItemsState;
  }

  get cursor(): number {
    const cards = this.cards();
    const index = cards.findIndex((card) => card.key === this.cursorKey);
    return Math.max(index, 0);
  }

  get isFinished(): boolean {
    return this.finished;
  }

  get resultMessage(): string | undefined {
    return this.result?.message;
  }

  selectedIds(): readonly string[] {
    return [...this.checked];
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
    if (this.finished) return;
    if (this.rejectFlow !== undefined) {
      this.handleRejectFlowInput(data);
      return;
    }
    if (this.busy) return;
    if (this.options.keybindings.matches(data, "tui.select.cancel") || data === "q") {
      this.finish();
      return;
    }
    const cards = this.cards();
    if (cards.length === 0) {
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
    const card = this.currentCard();
    if (card === undefined) return;
    if (data === " ") {
      if (card.kind === "bundle") this.toggleExpansion(card.key);
      else this.toggleMark(card);
      return;
    }
    if (data === "a" && card.kind === "single") {
      this.toggleAll();
      return;
    }
    if (data === "d") {
      this.toggleExpansion(card.key);
      return;
    }
    if (
      this.options.keybindings.matches(data, "tui.select.confirm") ||
      data === "\r" ||
      data === "\n"
    ) {
      this.toggleExpansion(card.key);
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
        this.result = { ok: false, message: blocked };
        this.requestRender();
        return;
      }
      this.startRejectFlow(card);
    }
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
    const cards = this.cards();
    if (!cards.some((card) => card.key === selectKey)) return undefined;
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
    const cards = this.cards();
    const bundleCount = cards.filter((card) => card.kind === "bundle").length;
    const singleCount = cards.filter(
      (card) => card.kind === "single" && this.displayCard(card).state === "pending",
    ).length;
    const titleText =
      bundleCount === 0
        ? `Pending writes (${singleCount})`
        : `Pending review (${bundleCount} ${bundleCount === 1 ? "bundle" : "bundles"} · ${singleCount} pending)`;
    const title = this.options.theme.fg("accent", titleText);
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

    const hasContent = cards.length > 0 || this.itemsState.length > 0;
    if (!hasContent && this.rejectFlow === undefined) {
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
      if (cards.some((card) => card.kind === "bundle")) {
        push(muted(this.bundleSummaryLine(cards)));
      }
      if (this.itemsState.length > 0 || cards.some((card) => card.kind === "single")) {
        push(muted(this.legacySummaryLine()));
        const backlogWarning = this.backlogWarning();
        if (backlogWarning !== undefined) {
          push(this.options.theme.fg("warning", backlogWarning));
        }
      }
      this.pushMetaLines(push, muted);
      if (this.busy) push(this.options.theme.fg("accent", "Working…"));
      if (this.rejectFlow !== undefined) {
        this.appendRejectFlow(push, contentWidth);
      }

      const layout = this.buildLayout(contentWidth, cards);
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

      const selection = this.currentCard();
      if (selection?.kind === "bundle") {
        push(muted("Bundle: ↑↓ move · y confirm · r reject · Enter expand"));
        push(muted("Space expand bundle · PgUp/PgDn scroll"));
      } else if (selection?.kind === "single") {
        push(muted("Single item: ↑↓ move · y confirm · r reject · Enter expand"));
        push(muted("Marked: space toggle · a toggle all · c confirm · x reject"));
      }
      if (this.result !== undefined) {
        push(
          this.options.theme.fg(
            this.result.ok ? "success" : "error",
            `Result: ${this.result.message}`,
          ),
        );
      }
      if (cards.length > 0 || layout.length > height) {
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

  private appendRejectFlow(
    push: (text: string, target?: Omit<RenderTarget, "line">) => void,
    _width: number,
  ): void {
    const flow = this.rejectFlow;
    if (flow === undefined) return;
    const accent = (text: string): string => this.options.theme.fg("accent", text);
    const muted = (text: string): string => this.options.theme.fg("muted", text);
    if (flow.step === "code") {
      push(accent("Reject reason (optional) — 1-8 choose, 0/Enter skip, Esc cancel"));
      for (let index = 0; index < REJECTION_CODES.length; index += 1) {
        push(muted(`  ${index + 1}. ${REJECTION_CODES[index]}`));
      }
      push(muted("  0. skip reason (reject without reason)"));
      return;
    }
    push(
      accent(
        `Reject reason: ${flow.code ?? "none"} · type a short note (optional), Enter confirm, Esc skip note`,
      ),
    );
    push(muted(`  note: ${flow.note === "" ? "(none)" : flow.note}`));
  }

  private handleRejectFlowInput(data: string): void {
    const flow = this.rejectFlow;
    if (flow === undefined) return;
    if (flow.step === "code") {
      if (data === "\x1b" || this.options.keybindings.matches(data, "tui.select.cancel")) {
        this.rejectFlow = undefined;
        this.requestRender();
        return;
      }
      if (data === "0" || data === "s" || data === "\r" || data === "\n" || data === "enter") {
        this.rejectFlow = undefined;
        const card = this.cards().find((candidate) => candidate.key === flow.cardKey);
        if (card !== undefined) void this.runCard(card, "reject");
        return;
      }
      if (/^[1-8]$/.test(data)) {
        const code = REJECTION_CODES[Number.parseInt(data, 10) - 1];
        this.rejectFlow = { ...flow, step: "note", ...(code === undefined ? {} : { code }) };
        this.requestRender();
      }
      return;
    }
    if (data === "\r" || data === "\n" || data === "enter") {
      this.submitRejectFlow();
      return;
    }
    if (data === "\x1b" || this.options.keybindings.matches(data, "tui.select.cancel")) {
      this.submitRejectFlow();
      return;
    }
    if (data === "\x7f" || data === "\b") {
      this.rejectFlow = { ...flow, note: flow.note.slice(0, -1) };
      this.requestRender();
      return;
    }
    if (data.length === 1 && data >= " " && data !== "\x7f") {
      this.rejectFlow = { ...flow, note: (flow.note + data).slice(0, 200) };
      this.requestRender();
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
    const rejection: RejectionInput = {
      ...(flow.code === undefined ? {} : { code: flow.code }),
      ...(flow.note.trim() === "" ? {} : { note: flow.note.trim() }),
    };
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

  private buildLayout(width: number, cards: readonly Card[]): LayoutLine[] {
    const lines: LayoutLine[] = [];
    for (const card of cards) this.appendCardLines(card, lines, width);
    return lines;
  }

  private appendCardLines(card: Card, lines: LayoutLine[], width: number): void {
    const theme = this.options.theme;
    const muted = (text: string): string => theme.fg("muted", text);
    const display = this.displayCard(card);
    const focused = this.cursorKey === card.key;
    const expanded = this.expandedCards.has(card.key);
    const narrow = width < 76;
    const wide = width >= 116;
    const cursor = focused ? theme.fg("accent", "❯") : " ";
    const badge = theme.fg(stateColor(display.state), `[${display.state}]`);
    const title = theme.fg(focused ? "accent" : "muted", card.title);
    const id = theme.fg(focused ? "accent" : "muted", card.id);
    const domainBadges = narrow
      ? card.domains.length === 0
        ? ""
        : ` [${card.domains[0]}]`
      : card.domains.length === 0
        ? ""
        : ` ${card.domains.map((domain) => `[${domain}]`).join(" ")}`;
    const opBadge = `[${card.operations.length} op${card.operations.length === 1 ? "" : "s"}]`;
    const riskBadges =
      display.state === "quarantine"
        ? " [risk: quarantine]"
        : display.state === "stale"
          ? " [risk: stale]"
          : "";
    const header = `${cursor} ${badge} ${id} ${title}${domainBadges} ${opBadge}${riskBadges}`;
    lines.push({
      text: truncateToWidth(header, width, "…", false),
      rowKey: card.key,
      ownerKey: card.key,
      toggleKey: `card:${card.key}`,
      toggleKind: "card",
    });

    const summaryParts = [
      `ops ${card.operations.length}`,
      `evidence ${card.evidence?.recordIds.length ?? 0}`,
      `source ${card.sourceLabel}`,
      card.kind === "bundle" ? "whole-bundle" : "single",
    ];
    if (wide && card.revision !== undefined) summaryParts.push(`rev ${card.revision}`);
    if (!narrow) {
      lines.push({
        text: truncateToWidth(`  ${muted(summaryParts.join(" · "))}`, width, "…", false),
        ownerKey: card.key,
      });
    }

    if (display.detail !== undefined && display.detail !== "") {
      lines.push({
        text: truncateToWidth(
          `  ${theme.fg(stateColor(display.state), display.detail)}`,
          width,
          "…",
          false,
        ),
        ownerKey: card.key,
      });
    }
    const reason = card.reason?.trim() ?? "";
    if (reason !== "") {
      lines.push({
        text: truncateToWidth(`  ${muted("reason:")} ${oneLine(reason)}`, width, "…", false),
        ownerKey: card.key,
      });
    }
    const evidenceSummary =
      card.evidence === undefined
        ? ""
        : card.evidence.recordIds.length > 0
          ? `${card.evidence.recordIds.join(", ")}${card.evidence.note === undefined ? "" : ` · ${card.evidence.note}`}`
          : (card.evidence.note ?? "");
    if (evidenceSummary.trim() !== "") {
      lines.push({
        text: truncateToWidth(
          `  ${muted("Evidence:")} ${oneLine(evidenceSummary)}`,
          width,
          "…",
          false,
        ),
        ownerKey: card.key,
      });
    }
    if (card.risks.length > 0) {
      lines.push({
        text: truncateToWidth(`  ${muted("risk:")} ${card.risks.join(", ")}`, width, "…", false),
        ownerKey: card.key,
      });
    }

    for (let index = 0; index < card.operations.length; index += 1) {
      const operation = card.operations[index];
      if (operation === undefined) continue;
      this.appendOperationLines(card, operation, index, lines, width, expanded, narrow);
    }
    if (card.operations.length === 0) {
      lines.push({
        text: truncateToWidth(`  ${muted("No operations in this bundle.")}`, width, "…", false),
        ownerKey: card.key,
      });
    }

    if (expanded) {
      this.appendLabeledDetail(lines, "Full summary", card.summary, width, card.key);
      const metaText = `created ${card.source.type === "review" ? card.source.item.createdAt : card.source.type === "bundle" ? (card.source.entry.bundle?.createdAt ?? "unknown") : card.source.item.createdAt} · source ${card.sourceLabel}${card.decision === undefined ? "" : ` · decision ${card.decision.outcome} by ${card.decision.by}`}`;
      this.appendWrapped(lines, "  ", muted(metaText), width, card.key);
      const evidenceText =
        card.evidence === undefined || card.evidence.recordIds.length === 0
          ? (card.evidence?.note ?? "(none)")
          : `${card.evidence.recordIds.join(", ")}${card.evidence.note === undefined ? "" : ` · ${card.evidence.note}`}`;
      this.appendWrapped(lines, `  ${muted("evidence:")} `, evidenceText, width, card.key);
      if (card.risks.length > 0) {
        this.appendWrapped(lines, `  ${muted("risks:")} `, card.risks.join(", "), width, card.key);
      }
      if (card.decision !== undefined) {
        const decisionText = [
          card.decision.outcome,
          `by ${card.decision.by}`,
          ...(card.decision.code === undefined ? [] : [`code ${card.decision.code}`]),
          ...(card.decision.note === undefined ? [] : [`note ${card.decision.note}`]),
          `at ${card.decision.at}`,
        ].join(" · ");
        this.appendWrapped(lines, `  ${muted("decision:")} `, decisionText, width, card.key);
      }
    }

    const actionHint = isHistoryState(this.displayCard(card).state)
      ? "history · read-only"
      : card.kind === "bundle"
        ? "y confirm bundle · r reject"
        : "y confirm · r reject";
    lines.push({
      text: truncateToWidth(
        `  ${muted(`[${actionHint}] [Enter ${expanded ? "collapse" : "expand"}]`)}`,
        width,
        "…",
        false,
      ),
      ownerKey: card.key,
    });
  }

  private appendOperationLines(
    card: Card,
    operation: CardOperation,
    index: number,
    lines: LayoutLine[],
    width: number,
    expanded: boolean,
    narrow: boolean,
  ): void {
    const theme = this.options.theme;
    const muted = (text: string): string => theme.fg("muted", text);
    const actionWord = operation.action;
    const category = narrow || operation.category === undefined ? "" : ` · ${operation.category}`;
    const diff = `+${operation.added}/-${operation.removed} lines`;
    const label = `${index + 1}. ${actionWord} ${operation.target}${category}${narrow ? ` · ${diff}` : ""}`;
    lines.push({
      text: truncateToWidth(`  ${theme.fg("accent", label)}`, width, "…", false),
      ownerKey: card.key,
    });
    if (!narrow) {
      lines.push({
        text: truncateToWidth(
          `    ${muted("diff:")} ${operation.diffSummary} (${diff}) · baseline ${baselineSummary(operation.baseline)}`,
          width,
          "…",
          false,
        ),
        ownerKey: card.key,
      });
    }
    if (operation.description !== undefined) {
      const preview = operation.description === "" ? "(none)" : oneLine(operation.description);
      const status = `${operation.description.length}/${this.descriptionLimit}${operation.description.length > this.descriptionLimit ? " over limit" : ""}`;
      lines.push({
        text: truncateToWidth(`    ${muted(`desc (${status}):`)} ${preview}`, width, "…", false),
        ownerKey: card.key,
      });
    }
    if (operation.content !== undefined) {
      const preview = operation.content === "" ? "(empty)" : oneLine(operation.content);
      const status = `${operation.content.length}/${this.contentLimit}${operation.content.length > this.contentLimit ? " over limit" : ""}`;
      lines.push({
        text: truncateToWidth(`    ${muted(`content (${status}):`)} ${preview}`, width, "…", false),
        ownerKey: card.key,
      });
    }
    const reason = operation.reason?.trim() ?? "";
    if (reason !== "") {
      lines.push({
        text: truncateToWidth(`    ${muted("reason:")} ${oneLine(reason)}`, width, "…", false),
        ownerKey: card.key,
      });
    }
    if (!expanded) return;
    if (operation.description !== undefined) {
      this.appendLabeledDetail(
        lines,
        `Full description (${operation.description.length}/${this.descriptionLimit})`,
        operation.description === "" ? "(none)" : operation.description,
        width,
        card.key,
      );
    }
    if (operation.content !== undefined) {
      this.appendLabeledDetail(
        lines,
        `Full content (${operation.content.length}/${this.contentLimit})`,
        operation.content === "" ? "(empty)" : operation.content,
        width,
        card.key,
      );
    }
    if (reason !== "") this.appendLabeledDetail(lines, "Full reason", reason, width, card.key);
    this.appendWrapped(lines, `    ${muted("baseline:")} `, operation.baseline, width, card.key);
  }

  private appendLabeledDetail(
    lines: LayoutLine[],
    label: string,
    value: string,
    width: number,
    ownerKey: string,
  ): void {
    lines.push({
      text: truncateToWidth(
        `    ${this.options.theme.fg("muted", `${label}:`)}`,
        width,
        "…",
        false,
      ),
      ownerKey,
    });
    this.appendWrapped(lines, "      ", value, width, ownerKey);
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

  private displayCard(card: Card): {
    readonly state: PendingBundleState;
    readonly detail: string | undefined;
  } {
    const override = this.overrides.get(card.id);
    if (override !== undefined) return { state: override.state, detail: override.detail };
    return { state: card.state, detail: card.detail };
  }

  private bundleSummaryLine(cards: readonly Card[]): string {
    const bundleCards = cards.filter((card) => card.kind === "bundle");
    const counts = new Map<PendingBundleState, number>();
    for (const card of bundleCards) {
      const state = this.displayCard(card).state;
      counts.set(state, (counts.get(state) ?? 0) + 1);
    }
    const parts = [`bundles ${bundleCards.length}`, `pending ${counts.get("pending") ?? 0}`];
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

  private cards(): Card[] {
    const cards: Card[] = [];
    const bundleById = new Map(this.bundlesState.map((entry) => [entry.id, entry]));
    const legacyById = new Map(this.itemsState.map((item) => [item.id, item]));
    const seen = new Set<string>();
    for (const item of this.reviewItemsState) {
      const entry = bundleById.get(item.id);
      const legacy = legacyById.get(item.id);
      const source: CardSource =
        item.kind === "bundle"
          ? {
              type: "review",
              item,
              ...(entry === undefined ? {} : { entry }),
              ...(legacy === undefined ? {} : { legacy }),
            }
          : {
              type: "review",
              item,
              ...(entry === undefined ? {} : { entry }),
              ...(legacy === undefined ? {} : { legacy }),
            };

      cards.push(this.cardFromReview(item, source, entry, legacy));
      seen.add(item.id);
    }
    for (const entry of this.bundlesState) {
      if (seen.has(entry.id)) continue;
      cards.push(this.cardFromBundleEntry(entry));
      seen.add(entry.id);
    }
    for (const item of this.itemsState) {
      if (seen.has(item.id)) continue;
      cards.push(this.cardFromLegacy(item));
      seen.add(item.id);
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
        ...(entry.detail === undefined ? {} : { detail: entry.detail }),
        ...(entry.revision === undefined ? {} : { revision: entry.revision }),
        operations: [],
        domains: [],
        risks: entry.state === "quarantine" ? ["quarantine"] : [],
        sourceLabel: "bundle",
        unreadable: entry.unreadable === true,
      };
    }
    const operations = bundle.operations.map(bundleOperationToCard);
    return {
      key: `bundle:${entry.id}`,
      id: entry.id,
      kind: "bundle",
      source: { type: "bundle", entry },
      title: oneLine(bundle.summary),
      summary: oneLine(bundle.summary),
      state: entry.state,
      ...(entry.detail === undefined ? {} : { detail: entry.detail }),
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
      sourceLabel: bundle.source,
      unreadable: entry.unreadable === true,
    };
  }

  private cardFromReview(
    item: ReviewItem,
    source: CardSource,
    entry?: PendingBundleEntry,
    legacy?: PendingWrite,
  ): Card {
    const operations = item.operations.map(reviewOperationToCard);
    const entryState = entry?.state;
    const reviewState = reviewStatusState(item);
    const state =
      reviewState === "pending" && entryState !== undefined && entryState !== "pending"
        ? entryState
        : reviewState;
    return {
      key: `${item.kind === "bundle" ? "bundle" : "single"}:${item.id}`,
      id: item.id,
      kind: item.kind,
      source: {
        ...source,
        ...(entry === undefined ? {} : { entry }),
        ...(legacy === undefined ? {} : { legacy }),
      },
      title: item.kind === "single" ? reviewItemTitle(item) : oneLine(item.title),
      summary: oneLine(item.summary),
      state,
      ...(entry?.detail === undefined ? {} : { detail: entry.detail }),
      ...(item.quarantine === undefined ? {} : { detail: item.quarantine }),
      revision: entry?.revision ?? item.revision,
      operations,
      domains: domainsOf(operations),
      ...(item.reason === undefined ? {} : { reason: item.reason }),
      ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
      risks: item.risks ?? (state === "quarantine" ? ["quarantine"] : []),
      ...(item.decision === undefined ? {} : { decision: item.decision }),
      sourceLabel: [
        item.source.kind,
        ...(item.kind === "single" && item.status === "pending" && item.source.kind === "legacy"
          ? ["proposal-only"]
          : []),
      ].join(" "),
      unreadable: entry?.unreadable === true,
    };
  }

  private cardFromLegacy(item: PendingWrite): Card {
    const operations = [legacyOperation(item)];
    const tags: string[] = [item.origin];
    if (item.source !== undefined) tags.push(item.source);
    if (item.provenance !== undefined) tags.push(item.provenance);
    if (item.proposalOnly === true) tags.push("proposal-only");
    return {
      key: `single:${item.id}`,
      id: item.id,
      kind: "single",
      source: { type: "legacy", item },
      title: oneLine(item.description),
      summary: oneLine(item.description),
      state: "pending",
      revision: item.createdAt,
      operations,
      domains: domainsOf(operations),
      ...(item.evidence === undefined ? {} : { evidence: { recordIds: [], note: item.evidence } }),
      risks: [],
      sourceLabel: tags.join(" "),
      unreadable: false,
    };
  }

  private currentCard(): Card | undefined {
    return this.cards().find((card) => card.key === this.cursorKey);
  }

  private toggleExpansion(cardKey: string): void {
    if (this.expandedCards.has(cardKey)) this.expandedCards.delete(cardKey);
    else this.expandedCards.add(cardKey);
    this.requestRender();
  }

  private toggleMark(card: Card): void {
    if (this.checked.has(card.id)) this.checked.delete(card.id);
    else this.checked.add(card.id);
    this.requestRender();
  }

  private toggleByTarget(kind: ToggleKind | undefined, key: string): void {
    if (kind === "card") {
      const cardKey = key.startsWith("card:") ? key.slice("card:".length) : key;
      if (this.cards().some((card) => card.key === cardKey)) this.toggleExpansion(cardKey);
      return;
    }
    if (kind === "legacyMark") {
      const id = key.startsWith("legacy-mark:") ? key.slice("legacy-mark:".length) : key;
      const card = this.cards().find((candidate) => candidate.id === id);
      if (card !== undefined) this.toggleMark(card);
    }
  }

  private toggleAll(): void {
    const singles = this.cards().filter((card) => card.kind === "single");
    const allChecked = singles.every((card) => this.checked.has(card.id));
    if (allChecked) {
      for (const card of singles) this.checked.delete(card.id);
    } else {
      for (const card of singles) this.checked.add(card.id);
    }
    this.requestRender();
  }

  private async runMarked(action: "confirm" | "reject"): Promise<void> {
    const cards = this.cards().filter(
      (card) => card.kind === "single" && this.checked.has(card.id),
    );
    if (cards.length === 0) {
      this.result = { ok: false, message: "No items marked; press space to mark items first." };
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
    const results: Array<{ id: string; outcome: PendingActionResult }> = [];
    for (const card of cards) {
      const blocked = this.blockedAction(card, action);
      if (blocked !== undefined) {
        results.push({ id: card.id, outcome: { ok: false, message: blocked } });
        continue;
      }
      this.busy = true;
      this.requestRender();
      let outcome: PendingActionResult;
      try {
        outcome = await this.executeCard(card, action, rejection);
      } catch (error) {
        outcome = {
          ok: false,
          message:
            card.kind === "bundle"
              ? `Proposal bundle ${card.id} failed: ${error instanceof Error ? error.message : String(error)}`
              : `Pending write ${card.id} failed: ${error instanceof Error ? error.message : String(error)}`,
          state: "error",
        };
      }
      if (outcome.ok) {
        this.overrides.delete(card.id);
        this.checked.delete(card.id);
      } else {
        const state = outcome.state ?? "error";
        this.overrides.set(card.id, {
          state,
          ...(outcome.message === undefined ? {} : { detail: outcome.message }),
          ...(card.revision === undefined ? {} : { revision: card.revision }),
        });
      }
      results.push({ id: card.id, outcome });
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
      const callback =
        action === "confirm" ? this.options.confirmBundle : this.options.rejectBundle;
      if (callback === undefined) {
        return { ok: false, message: "Bundle actions are not configured." };
      }
      if (action === "confirm") {
        return (callback as (entry: PendingBundleEntry) => Promise<PendingActionResult>)(
          source.entry,
        );
      }
      return (
        callback as (
          entry: PendingBundleEntry,
          rejection?: RejectionInput,
        ) => Promise<PendingActionResult>
      )(source.entry, rejection);
    }
    // review item
    if (source.legacy !== undefined) {
      return action === "confirm"
        ? this.options.confirm(source.legacy)
        : this.options.reject(source.legacy, rejection);
    }
    if (source.item.kind === "bundle" && source.entry !== undefined) {
      if (action === "confirm") {
        const callback = this.options.confirmBundle;
        if (callback === undefined)
          return { ok: false, message: "Bundle actions are not configured." };
        return callback(source.entry);
      }
      const callback = this.options.rejectBundle;
      if (callback === undefined)
        return { ok: false, message: "Bundle actions are not configured." };
      return callback(source.entry, rejection);
    }
    if (action === "confirm") {
      const callback = this.options.confirmReviewItem;
      if (callback === undefined)
        return { ok: false, message: "Review item actions are not configured." };
      return callback(source.item);
    }
    const callback = this.options.rejectReviewItem;
    if (callback === undefined)
      return { ok: false, message: "Review item actions are not configured." };
    return callback(source.item, rejection);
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

  private syncSources(): void {
    const oldCards = this.cards();
    const oldIndex = Math.max(
      0,
      oldCards.findIndex((card) => card.key === this.cursorKey),
    );
    this.itemsState = [...this.options.getItems()];
    this.bundlesState = [...(this.options.getBundles?.() ?? [])];
    this.reviewItemsState = [...(this.options.getReviewItems?.() ?? [])];
    this.meta = this.options.getMeta?.();
    const liveCards = this.cards();
    const liveIds = new Set(liveCards.map((card) => card.id));
    for (const id of [...this.checked]) {
      if (!liveIds.has(id)) this.checked.delete(id);
    }
    const liveKeys = new Set(liveCards.map((card) => card.key));
    for (const key of [...this.expandedCards]) {
      if (!liveKeys.has(key)) this.expandedCards.delete(key);
    }
    for (const [id, override] of [...this.overrides]) {
      const card = liveCards.find((candidate) => candidate.id === id);
      if (card === undefined || override.revision !== card.revision) this.overrides.delete(id);
    }
    if (liveCards.length === 0) {
      this.cursorKey = undefined;
      this.scrollStart = 0;
      this.centerCursor = false;
      this.manualScroll = false;
      return;
    }
    if (this.cursorKey === undefined || !liveKeys.has(this.cursorKey)) {
      const index = Math.min(oldIndex, liveCards.length - 1);
      this.cursorKey = liveCards[index]?.key;
      this.centerCursor = true;
      this.manualScroll = false;
    }
  }

  private moveCursor(delta: number): void {
    const cards = this.cards();
    if (cards.length === 0) return;
    const current = cards.findIndex((card) => card.key === this.cursorKey);
    const base = Math.max(current, 0);
    const next = (base + delta + cards.length) % cards.length;
    this.cursorKey = cards[next]?.key;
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
