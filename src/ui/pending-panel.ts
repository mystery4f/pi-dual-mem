/**
 * Interactive review panel for pending writes: a scrollable checkbox list with
 * per-item confirm/reject, batch actions over marked items, a detail area for
 * the focused candidate and a result line for the latest action.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { formatPendingBacklogWarning, type PendingWrite, pendingCounts } from "../pending.js";

export interface PendingPanelKeybindings {
  matches(data: string, binding: string): boolean;
}

export interface PendingActionResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface PendingPanelOptions {
  readonly theme: Theme;
  readonly keybindings: PendingPanelKeybindings;
  readonly getItems: () => readonly PendingWrite[];
  readonly confirm: (item: PendingWrite) => Promise<PendingActionResult>;
  readonly reject: (item: PendingWrite) => Promise<PendingActionResult> | PendingActionResult;
  readonly onChanged?: () => Promise<void> | void;
  readonly requestRender?: () => void;
  readonly done: () => void;
  /** Maximum candidate rows shown before the window scrolls (default 10). */
  readonly visibleRows?: number;
  /** Dream pending backlog warning threshold; omit to hide the warning. */
  readonly maxPending?: number;
}

const DEFAULT_VISIBLE_ROWS = 10;
const SOURCE_ORDER = ["heuristic", "model", "dream", "unspecified"] as const;

export class PendingPanel implements Component {
  capturesViewportInput = true;
  private itemsState: PendingWrite[];
  private readonly checked = new Set<string>();
  private cursorIndex = 0;
  private finished = false;
  private busy = false;
  private result: PendingActionResult | undefined;
  private readonly visibleRows: number;

  constructor(private readonly options: PendingPanelOptions) {
    this.itemsState = [...options.getItems()];
    this.visibleRows = Math.max(1, Math.floor(options.visibleRows ?? DEFAULT_VISIBLE_ROWS));
  }

  get items(): readonly PendingWrite[] {
    return this.itemsState;
  }

  get cursor(): number {
    return this.cursorIndex;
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

  handleInput(data: string): void {
    if (this.finished || this.busy) return;
    const count = this.itemsState.length;
    if (count === 0) {
      if (
        this.options.keybindings.matches(data, "tui.select.cancel") ||
        this.options.keybindings.matches(data, "tui.select.confirm") ||
        data === "q"
      ) {
        this.finish();
      }
      return;
    }
    if (this.options.keybindings.matches(data, "tui.select.cancel") || data === "q") {
      this.finish();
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
    if (data === " ") {
      this.toggleCurrent();
      return;
    }
    if (data === "a") {
      this.toggleAll();
      return;
    }
    if (this.options.keybindings.matches(data, "tui.select.confirm") || data === "y") {
      const item = this.currentItem();
      if (item !== undefined) void this.runItems([item], "confirm");
      return;
    }
    if (data === "r") {
      const item = this.currentItem();
      if (item !== undefined) void this.runItems([item], "reject");
      return;
    }
    if (data === "c") {
      void this.runMarked("confirm");
      return;
    }
    if (data === "x") {
      void this.runMarked("reject");
    }
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(20, Math.floor(width));
    const border = (text: string): string => this.options.theme.fg("border", text);
    const title = this.options.theme.fg("toolTitle", `Pending writes (${this.itemsState.length})`);
    const titleWidth = Math.max(1, safeWidth - 6);
    const fittedTitle = truncateToWidth(title, titleWidth, "…", false);
    const filler = "─".repeat(Math.max(1, safeWidth - 5 - visibleWidth(fittedTitle)));
    const lines: string[] = [`${border("╭─ ")}${fittedTitle}${border(` ${filler}╮`)}`];

    const contentWidth = Math.max(1, safeWidth - 4);
    const body: string[] = [];
    if (this.itemsState.length === 0) {
      body.push(this.options.theme.fg("muted", "No pending writes."));
      if (this.result !== undefined) {
        body.push(
          this.options.theme.fg(
            this.result.ok ? "success" : "error",
            `Result: ${this.result.message}`,
          ),
        );
      }
      body.push(this.options.theme.fg("muted", "Esc close"));
    } else {
      body.push(this.options.theme.fg("muted", this.summaryLine()));
      const backlogWarning = this.backlogWarning();
      if (backlogWarning !== undefined) {
        body.push(this.options.theme.fg("warning", backlogWarning));
      }
      const { start, end } = this.windowRange();
      if (start > 0) body.push(this.options.theme.fg("muted", `… ${start} above`));
      for (let index = start; index < end; index += 1) {
        const item = this.itemsState[index];
        if (item === undefined) continue;
        body.push(this.renderItem(item, index, contentWidth));
      }
      if (end < this.itemsState.length) {
        body.push(this.options.theme.fg("muted", `… ${this.itemsState.length - end} below`));
      }
      body.push(this.options.theme.fg("muted", "─".repeat(Math.min(contentWidth, 60))));
      const focused = this.currentItem();
      if (focused !== undefined) {
        const tags: string[] = [
          focused.origin,
          focused.source ?? "unspecified",
          focused.operation,
          focused.scope,
        ];
        if (focused.provenance !== undefined) tags.push(focused.provenance);
        if (focused.proposalOnly === true) tags.push("proposal-only");
        body.push(this.options.theme.fg("toolTitle", focused.id));
        body.push(this.options.theme.fg("muted", tags.join(" · ")));
        body.push(focused.description);
        body.push(this.options.theme.fg("muted", `Evidence: ${focused.evidence ?? "(none)"}`));
      }
      if (this.result !== undefined) {
        body.push(
          this.options.theme.fg(
            this.result.ok ? "success" : "error",
            `Result: ${this.result.message}`,
          ),
        );
      }
      body.push(this.options.theme.fg("muted", "Cursor: ↑↓ move · Enter/y confirm · r reject"));
      body.push(
        this.options.theme.fg(
          "muted",
          "Marked: space toggle · a toggle all · c confirm · x reject",
        ),
      );
      body.push(this.options.theme.fg("muted", "Esc close"));
    }

    for (const line of body) {
      for (const wrapped of this.wrapLine(line, contentWidth)) {
        lines.push(`${border("│")} ${this.pad(wrapped, contentWidth)} ${border("│")}`);
      }
    }
    lines.push(border(`╰${"─".repeat(safeWidth - 2)}╯`));
    return lines;
  }

  private summaryLine(): string {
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

  private backlogWarning(): string | undefined {
    const maxPending = this.options.maxPending;
    if (maxPending === undefined) return undefined;
    return formatPendingBacklogWarning(this.itemsState, maxPending);
  }

  private renderItem(item: PendingWrite, index: number, width: number): string {
    const focused = index === this.cursorIndex;
    const cursor = focused ? this.options.theme.fg("accent", "❯") : " ";
    const checkbox = this.checked.has(item.id)
      ? this.options.theme.fg("success", "[x]")
      : this.options.theme.fg("muted", "[ ]");
    const tags: string[] = [item.origin];
    if (item.source !== undefined) tags.push(item.source);
    if (item.provenance !== undefined) tags.push(item.provenance);
    if (item.proposalOnly === true) tags.push("proposal-only");
    const tagText =
      tags.length === 0 ? "" : ` ${this.options.theme.fg("muted", `[${tags.join(" ")}]`)}`;
    const id = this.options.theme.fg(focused ? "accent" : "toolTitle", item.id);
    const line = `${cursor} ${checkbox} ${id}${tagText} ${item.description}`;
    return truncateToWidth(line, width, "…", false);
  }

  private windowRange(): { start: number; end: number } {
    const count = this.itemsState.length;
    if (count <= this.visibleRows) return { start: 0, end: count };
    const maxStart = count - this.visibleRows;
    const start = Math.max(
      0,
      Math.min(this.cursorIndex - Math.floor(this.visibleRows / 2), maxStart),
    );
    return { start, end: start + this.visibleRows };
  }

  private currentItem(): PendingWrite | undefined {
    return this.itemsState[this.cursorIndex];
  }

  private moveCursor(delta: number): void {
    const count = this.itemsState.length;
    if (count === 0) return;
    this.cursorIndex = (this.cursorIndex + delta + count) % count;
    this.requestRender();
  }

  private toggleCurrent(): void {
    const item = this.currentItem();
    if (item === undefined) return;
    if (this.checked.has(item.id)) this.checked.delete(item.id);
    else this.checked.add(item.id);
    this.requestRender();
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
    this.refreshItems();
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
    if (this.itemsState.length === 0 && allOk) this.finish();
  }

  private refreshItems(): void {
    this.itemsState = [...this.options.getItems()];
    const liveIds = new Set(this.itemsState.map((item) => item.id));
    for (const id of [...this.checked]) {
      if (!liveIds.has(id)) this.checked.delete(id);
    }
    if (this.itemsState.length === 0) this.cursorIndex = 0;
    else this.cursorIndex = Math.min(this.cursorIndex, this.itemsState.length - 1);
  }

  private requestRender(): void {
    this.options.requestRender?.();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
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
