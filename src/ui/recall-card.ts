/**
 * Card renderer and data shape for the transcript entry appended when opt-in
 * recall fires: the user sees a compact, human-readable card while the model
 * receives the bounded `<dual-mem-recall>` block separately.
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
import type { RecallConfirmedItem, RecallPendingItem } from "../recall.js";
import { categoryColor } from "./memory-card.js";

export const RECALL_ENTRY_TYPE = "pi-dual-mem:recall-card";

export interface RecallCardData {
  readonly query: string;
  readonly confirmed: readonly RecallConfirmedItem[];
  readonly confirmedTotal: number;
  readonly pending: readonly RecallPendingItem[];
  readonly pendingTotal: number;
  readonly truncated: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isConfirmedItem(value: unknown): value is RecallConfirmedItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.library === "string" &&
    typeof value.name === "string" &&
    typeof value.description === "string" &&
    (value.category === undefined || typeof value.category === "string") &&
    (value.snippet === undefined || typeof value.snippet === "string")
  );
}

function isPendingItem(value: unknown): value is RecallPendingItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.operationCount === "number" &&
    typeof value.label === "string" &&
    (value.category === undefined || typeof value.category === "string") &&
    typeof value.detail === "string"
  );
}

function fromLegacy(value: Record<string, unknown>): RecallCardData | undefined {
  if (typeof value.query !== "string" || !Array.isArray(value.lines)) return undefined;
  const confirmed: RecallConfirmedItem[] = [];
  const pending: RecallPendingItem[] = [];
  for (const raw of value.lines) {
    if (typeof raw !== "string") continue;
    if (raw.startsWith("- [pending] ")) {
      const parsed = /^- \[pending\] (\d+) ops: (.+?)(?: \[([^\]]+)\])?: (.*)$/.exec(raw);
      if (parsed === null) {
        pending.push({ operationCount: 1, label: "pending", detail: raw.slice(12) });
      } else {
        pending.push({
          operationCount: Number.parseInt(parsed[1] ?? "1", 10),
          label: parsed[2] ?? "pending",
          ...(parsed[3] === undefined ? {} : { category: parsed[3] }),
          detail: parsed[4] ?? "",
        });
      }
      continue;
    }
    const match = /^- \[([^\]]+)\] (.*)$/.exec(raw);
    if (match === null) {
      confirmed.push({ library: "", name: raw.replace(/^- /, ""), description: "" });
      continue;
    }
    const rest = match[2] ?? "";
    const colon = rest.indexOf(": ");
    const name = colon >= 0 ? rest.slice(0, colon) : rest;
    const body = colon >= 0 ? rest.slice(colon + 2) : "";
    const dash = body.indexOf(" — ");
    const description = dash >= 0 ? body.slice(0, dash) : body;
    const snippet = dash >= 0 ? body.slice(dash + 3) : undefined;
    confirmed.push({
      library: match[1] ?? "",
      name,
      description,
      ...(snippet === undefined ? {} : { snippet }),
    });
  }
  return {
    query: value.query,
    confirmed,
    confirmedTotal:
      typeof value.confirmedTotal === "number" ? value.confirmedTotal : confirmed.length,
    pending,
    pendingTotal: typeof value.pendingTotal === "number" ? value.pendingTotal : pending.length,
    truncated: value.truncated === true,
  };
}

/** Normalize persisted card data, including entries written by the first draft. */
export function normalizeRecallCardData(value: unknown): RecallCardData | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.query !== "string") return undefined;
  if (
    Array.isArray(value.confirmed) &&
    Array.isArray(value.pending) &&
    value.confirmed.every(isConfirmedItem) &&
    value.pending.every(isPendingItem) &&
    typeof value.confirmedTotal === "number" &&
    typeof value.pendingTotal === "number" &&
    typeof value.truncated === "boolean"
  ) {
    return {
      query: value.query,
      confirmed: value.confirmed,
      confirmedTotal: value.confirmedTotal,
      pending: value.pending,
      pendingTotal: value.pendingTotal,
      truncated: value.truncated,
    };
  }
  return fromLegacy(value);
}

export function isRecallCardData(value: unknown): value is RecallCardData {
  return normalizeRecallCardData(value) !== undefined;
}

function wrapPlain(text: string, width: number, maxLines?: number): string[] {
  if (width < 1) return [];
  if (text.length === 0) return [""];
  const wrapped = wrapTextWithAnsi(text, width).map((line) =>
    truncateToWidth(line, width, "…", false),
  );
  if (maxLines === undefined || wrapped.length <= maxLines) return wrapped;
  const kept = wrapped.slice(0, maxLines);
  const lastIndex = kept.length - 1;
  const last = kept[lastIndex] ?? "";
  kept[lastIndex] = `${truncateToWidth(last, Math.max(0, width - 1), "", false)}…`;
  return kept;
}

function padTo(line: string, width: number): string {
  return line + " ".repeat(Math.max(0, width - visibleWidth(line)));
}

class RecallCard implements Component {
  constructor(
    private readonly data: RecallCardData,
    private readonly theme: Theme,
    private readonly expanded: boolean,
  ) {}

  invalidate(): void {}

  render(width: number): readonly string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const muted = (text: string) => this.theme.fg("muted", text);
    const accent = (text: string) => this.theme.fg("accent", text);
    const title = this.theme.fg("toolTitle", "Memory recall");
    const counts = muted(this.countsText());
    if (safeWidth < 24) {
      return [truncateToWidth(`${title} ${muted("·")} ${counts}`, safeWidth, "…", false)];
    }
    const border = (text: string) => this.theme.fg("border", text);
    const contentWidth = safeWidth - 4;
    const body: string[] = [];
    if (this.expanded) {
      for (const line of wrapPlain(`query: ${this.data.query}`, contentWidth, 3)) {
        body.push(padTo(muted(line), contentWidth));
      }
      if (this.data.confirmed.length + this.data.pending.length > 0) {
        body.push(" ".repeat(contentWidth));
      }
      this.data.confirmed.forEach((item, index) => {
        if (index > 0) body.push(" ".repeat(contentWidth));
        body.push(padTo(this.itemLine(item, contentWidth, accent, muted), contentWidth));
        const detailWidth = Math.max(1, contentWidth - 2);
        if (item.description !== "") {
          for (const line of wrapPlain(item.description, detailWidth, 2)) {
            body.push(padTo(`  ${line}`, contentWidth));
          }
        }
        if (item.snippet !== undefined && item.snippet !== "") {
          const snippetWidth = Math.max(1, detailWidth - 2);
          for (const line of wrapPlain(item.snippet, snippetWidth, 2)) {
            body.push(padTo(`  ${muted("↳ ")}${muted(line)}`, contentWidth));
          }
        }
      });
      if (this.data.pending.length > 0) {
        if (this.data.confirmed.length > 0) body.push(" ".repeat(contentWidth));
        body.push(padTo(this.theme.fg("warning", "Pending — not approved memory"), contentWidth));
        this.data.pending.forEach((item, index) => {
          if (index > 0) body.push(" ".repeat(contentWidth));
          body.push(padTo(this.pendingItemLine(item, contentWidth), contentWidth));
          if (item.detail !== "") {
            const detailWidth = Math.max(1, contentWidth - 2);
            for (const line of wrapPlain(item.detail, detailWidth, 2)) {
              body.push(padTo(`  ${muted(line)}`, contentWidth));
            }
          }
        });
      }
    } else {
      body.push(
        padTo(
          muted(
            `query: ${truncateToWidth(this.data.query, Math.max(1, contentWidth - 7), "…", false)}`,
          ),
          contentWidth,
        ),
      );
      for (const item of this.data.confirmed) {
        body.push(padTo(this.itemLine(item, contentWidth, accent, muted), contentWidth));
      }
      for (const item of this.data.pending) {
        body.push(padTo(this.pendingItemLine(item, contentWidth), contentWidth));
      }
      if (this.data.confirmed.length === 0 && this.data.pending.length === 0) {
        body.push(padTo(muted("(nothing recalled)"), contentWidth));
      }
    }
    if (body.length === 0) body.push(" ".repeat(contentWidth));
    const header = `${title} ${muted("·")} ${counts}`;
    const fitted = truncateToWidth(header, Math.max(1, safeWidth - 7), "…", false);
    const fillerWidth = Math.max(1, safeWidth - 5 - visibleWidth(fitted));
    const lines = [
      `${border("╭─ ")}${fitted}${border(` ${"─".repeat(fillerWidth)}╮`)}`,
      ...body.map(
        (line) =>
          `${border("│")} ${padTo(truncateToWidth(line, contentWidth, "…", false), contentWidth)} ${border("│")}`,
      ),
      border(`╰${"─".repeat(Math.max(0, safeWidth - 2))}╯`),
    ];
    return lines;
  }

  private countsText(): string {
    const confirmed =
      this.data.confirmedTotal === this.data.confirmed.length
        ? `${this.data.confirmed.length} recalled`
        : `${this.data.confirmed.length} of ${this.data.confirmedTotal} recalled`;
    if (this.data.pending.length === 0) return confirmed;
    const pending =
      this.data.pendingTotal > this.data.pending.length
        ? `${this.data.pending.length} of ${this.data.pendingTotal} pending`
        : `${this.data.pending.length} pending`;
    return `${confirmed} · ${pending}`;
  }

  private itemLine(
    item: RecallConfirmedItem,
    width: number,
    accent: (text: string) => string,
    muted: (text: string) => string,
  ): string {
    const badges: string[] = [];
    if (item.category !== undefined && item.category !== "") {
      badges.push(this.theme.fg(categoryColor(item.category), `[${item.category}]`));
    }
    if (item.library !== "") badges.push(muted(`[${item.library}]`));
    const badge = badges.join(" ");
    const badgeWidth = visibleWidth(badge);
    const nameWidth = Math.max(4, width - 2 - (badgeWidth > 0 ? badgeWidth + 2 : 0));
    const name = this.theme.fg("toolTitle", truncateToWidth(item.name, nameWidth, "…", false));
    const left = `${accent("•")} ${name}`;
    if (badgeWidth === 0) return padTo(left, width);
    const gap = Math.max(1, width - visibleWidth(left) - badgeWidth);
    return padTo(`${left}${" ".repeat(gap)}${badge}`, width);
  }

  private pendingItemLine(item: RecallPendingItem, width: number): string {
    const category = item.category === undefined ? "" : ` [${item.category}]`;
    const label = `${item.label}${category} · ${item.operationCount} op${item.operationCount === 1 ? "" : "s"}`;
    const line = `${this.theme.fg("warning", "!")} ${label}`;
    return padTo(truncateToWidth(line, width, "…", false), width);
  }
}

export function renderRecallCard(data: RecallCardData, expanded: boolean, theme: Theme): Component {
  return new RecallCard(data, theme, expanded);
}
