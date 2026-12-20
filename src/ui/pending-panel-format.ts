/**
 * Pure formatting helpers for the pending review list: untrusted-text
 * sanitization, state colors, header summary, and one-card list rows.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import {
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { PendingWrite } from "../pending.js";
import type { PendingBundleState, PendingMeta } from "../pending-bundles.js";

export type PaintColor = "accent" | "border" | "muted" | "success" | "warning" | "error";
export type Paint = (color: PaintColor, text: string) => string;
export type Bold = (text: string) => string;

export interface CardOperation {
  readonly action: string;
  readonly target: string;
  readonly domain?: string;
  readonly category?: string;
  readonly description?: string;
  readonly content?: string;
  readonly reason?: string;
  readonly baseline: string;
  readonly diffSummary: string;
  readonly added: number;
  readonly removed: number;
}

export type CardSource =
  | {
      readonly type: "bundle";
      readonly entry: import("../pending-bundles.js").PendingBundleEntry;
    }
  | {
      readonly type: "review";
      readonly item: import("../review-store.js").ReviewItem;
      readonly entry?: import("../pending-bundles.js").PendingBundleEntry;
      readonly legacy?: PendingWrite;
    }
  | { readonly type: "legacy"; readonly item: PendingWrite };

export interface Card {
  readonly key: string;
  readonly id: string;
  readonly kind: "bundle" | "single";
  readonly source: CardSource;
  readonly title: string;
  readonly summary: string;
  readonly state: PendingBundleState;
  readonly stateDetail?: string;
  readonly revision?: string;
  readonly operations: readonly CardOperation[];
  readonly domains: readonly string[];
  readonly reason?: string;
  readonly evidence?: {
    readonly recordIds: readonly string[];
    readonly note?: string;
  };
  readonly risks: readonly string[];
  readonly quarantine?: string;
  readonly decision?: import("../review-store.js").ReviewDecision;
  readonly sourceLabel: string;
  readonly sourceMeta?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly unreadable?: boolean;
}

export interface CardDisplay {
  readonly state: PendingBundleState;
  readonly detail: string | undefined;
}

export interface ListRowOptions {
  readonly width: number;
  readonly focused: boolean;
  readonly checked: boolean;
  readonly paint: Paint;
  readonly bold: Bold;
  readonly nowMs: number;
}

export const SOURCE_ORDER = ["heuristic", "model", "dream", "unspecified"] as const;
export const STATE_ORDER: readonly PendingBundleState[] = [
  "quarantine",
  "invalid",
  "error",
  "busy",
  "conflict",
  "rolled-back",
  "stale",
  "applied",
  "rejected",
  "refused",
  "pending",
];

export function isHistoryState(state: PendingBundleState): boolean {
  return state === "applied" || state === "rejected" || state === "refused";
}

export function stateColor(
  state: PendingBundleState,
): "accent" | "muted" | "success" | "warning" | "error" {
  switch (state) {
    case "applied":
      return "success";
    case "rejected":
      return "muted";
    case "refused":
      return "warning";
    case "pending":
      return "accent";
    case "busy":
      return "accent";
    case "quarantine":
    case "stale":
    case "invalid":
      return "warning";
    case "conflict":
    case "rolled-back":
    case "error":
      return "error";
  }
}

/** Strip terminal control sequences while preserving explicit line breaks. */
export function sanitizeDisplayText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => replaceControlCharacters(stripTerminalSequences(line)))
    .join("\n");
}

export function oneLine(text: string): string {
  return sanitizeDisplayText(text)
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

/** Clip text to a display width, marking truncation with an ellipsis. */
export function clipCell(text: string, width: number): string {
  const safeWidth = Math.max(1, Math.floor(width));
  return truncateToWidth(text, safeWidth, "…", false);
}

/** Sanitize every untrusted display field of a card before rendering. */
export function sanitizeCard(card: Card): Card {
  const operations = card.operations.map((operation) => ({
    ...operation,
    action: oneLine(operation.action),
    target: oneLine(operation.target),
    ...(operation.domain === undefined ? {} : { domain: oneLine(operation.domain) }),
    ...(operation.category === undefined ? {} : { category: oneLine(operation.category) }),
    ...(operation.description === undefined
      ? {}
      : { description: sanitizeDisplayText(operation.description) }),
    ...(operation.content === undefined ? {} : { content: sanitizeDisplayText(operation.content) }),
    ...(operation.reason === undefined ? {} : { reason: sanitizeDisplayText(operation.reason) }),
    baseline: oneLine(operation.baseline),
    diffSummary: oneLine(operation.diffSummary),
  }));
  return {
    ...card,
    id: oneLine(card.id),
    title: oneLine(card.title),
    summary: sanitizeDisplayText(card.summary),
    ...(card.stateDetail === undefined
      ? {}
      : { stateDetail: sanitizeDisplayText(card.stateDetail) }),
    operations,
    domains: card.domains.map((domain) => oneLine(domain)),
    ...(card.reason === undefined ? {} : { reason: sanitizeDisplayText(card.reason) }),
    ...(card.evidence === undefined
      ? {}
      : {
          evidence: {
            recordIds: card.evidence.recordIds.map((id) => oneLine(id)),
            ...(card.evidence.note === undefined
              ? {}
              : { note: sanitizeDisplayText(card.evidence.note) }),
          },
        }),
    risks: card.risks.map((risk) => sanitizeDisplayText(risk)),
    ...(card.quarantine === undefined ? {} : { quarantine: sanitizeDisplayText(card.quarantine) }),
    ...(card.decision === undefined
      ? {}
      : {
          decision: {
            ...card.decision,
            outcome: oneLine(card.decision.outcome) as typeof card.decision.outcome,
            by: oneLine(card.decision.by) as typeof card.decision.by,
            ...(card.decision.code === undefined
              ? {}
              : { code: oneLine(card.decision.code) as NonNullable<typeof card.decision.code> }),
            at: oneLine(card.decision.at),
            ...(card.decision.note === undefined
              ? {}
              : { note: sanitizeDisplayText(card.decision.note) }),
          },
        }),
    sourceLabel: oneLine(card.sourceLabel),
    ...(card.sourceMeta === undefined ? {} : { sourceMeta: oneLine(card.sourceMeta) }),
  };
}

export function locationOf(operation: {
  readonly action: string;
  readonly scope?: string;
  readonly domain?: string;
  readonly name: string;
}): string {
  const scope = operation.scope ?? "self";
  const base = operation.domain === undefined ? scope : `${scope}/${operation.domain}`;
  return `${base}:${operation.name}`;
}

export function baselineSummary(baseline: string): string {
  const one = oneLine(baseline);
  if (one === "absent" || one === "unknown") return one;
  return one.length <= 12 ? one : `${one.slice(0, 12)}…`;
}

export function domainsOf(operations: readonly CardOperation[]): string[] {
  const seen = new Set<string>();
  const domains: string[] = [];
  for (const operation of operations) {
    const domain = operation.domain;
    if (domain === undefined || domain === "" || seen.has(domain)) continue;
    seen.add(domain);
    domains.push(domain);
  }
  return domains;
}

/** Compact age for the list row's right-aligned metadata column. */
export function formatAge(createdAt: string | undefined, nowMs: number): string | undefined {
  if (createdAt === undefined) return undefined;
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return undefined;
  const elapsed = Math.max(0, nowMs - created);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

export interface HeaderSummaryInput {
  readonly cards: readonly Card[];
  readonly displayState: (card: Card) => PendingBundleState;
  readonly legacyItems?: readonly PendingWrite[];
  readonly checkedCount: number;
  readonly meta?: PendingMeta;
}

/**
 * Priority-ordered top-border summary segments: fixed title, required pending
 * count, non-pending state counts, kind counts, marked count, then low-priority
 * store metadata. Narrow widths drop the tail, never the fixed prefix.
 */
export function buildHeaderSegments(input: HeaderSummaryInput): string[] {
  const { cards } = input;
  const onlyLegacy =
    cards.length > 0 &&
    cards.every((card) => card.kind === "single" && card.source.type === "legacy");
  const hasBundle = cards.some((card) => card.kind === "bundle");
  const segments: string[] = [];
  segments.push(!hasBundle && onlyLegacy ? "Pending writes" : "Pending review");

  const stateCounts = new Map<PendingBundleState, number>();
  for (const card of cards) {
    const state = input.displayState(card);
    stateCounts.set(state, (stateCounts.get(state) ?? 0) + 1);
  }
  segments.push(`${stateCounts.get("pending") ?? 0} pending`);
  for (const state of STATE_ORDER) {
    if (state === "pending") continue;
    const count = stateCounts.get(state);
    if (count !== undefined && count > 0) segments.push(`${count} ${state}`);
  }
  const bundleCount = cards.filter((card) => card.kind === "bundle").length;
  const singleCount = cards.filter((card) => card.kind === "single").length;
  if (bundleCount > 0) {
    segments.push(`${bundleCount} ${bundleCount === 1 ? "bundle" : "bundles"}`);
  }
  if (singleCount > 0) {
    segments.push(`${singleCount} ${singleCount === 1 ? "single" : "singles"}`);
  }
  if (input.checkedCount > 0) segments.push(`marked ${input.checkedCount}`);

  const metaLine = buildMetaLine(input.meta);
  if (metaLine !== undefined) {
    for (const part of metaLine.split(" · ")) {
      if (part !== "") segments.push(part);
    }
  }
  return segments;
}

/** Fit header segments to width by dropping the tail, never cutting mid-segment. */
export function fitHeaderSegments(
  segments: readonly string[],
  maxWidth: number,
  paint: Paint,
): string {
  const parts = [...segments];
  if (parts.length === 0) return "";
  while (parts.length > 1 && visibleWidth(parts.join(" · ")) > maxWidth) parts.pop();
  const first = parts[0] ?? "";
  const styled = [
    paint("accent", first),
    ...parts.slice(1).map((part) => paint("muted", part)),
  ].join(paint("muted", " · "));
  return clipCell(styled, maxWidth);
}

export function buildMetaLine(meta: PendingMeta | undefined): string | undefined {
  if (meta === undefined) return undefined;
  const parts: string[] = [];
  if (meta.provisionalPending !== undefined || meta.provisionalRefused !== undefined) {
    parts.push(
      `provisional ${meta.provisionalPending ?? 0} pending/${meta.provisionalRefused ?? 0} refused`,
    );
  }
  if (meta.quarantine !== undefined) parts.push(`quarantine store ${meta.quarantine}`);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/**
 * Render one list card as at most two lines: cursor/mark/badge/title, then a
 * four-space-indented context line with state detail, risks, operation summary,
 * optional domains, and right-aligned source/evidence/age metadata.
 */
export function buildListRow(card: Card, display: CardDisplay, options: ListRowOptions): string[] {
  const { width, focused, paint, bold } = options;
  const cursor = focused ? paint("accent", "❯") : " ";
  const mark = card.kind === "single" && options.checked ? ` ${paint("success", "✓")}` : "";
  const badge = paint(stateColor(display.state), `[${display.state}]`);
  const titleText = focused ? bold(paint("accent", card.title)) : card.title;
  const line1 = clipCell(`${cursor}${mark} ${badge} ${titleText}`, width);

  const cells: string[] = [];
  const detail = display.detail === undefined ? "" : oneLine(display.detail);
  if (detail !== "") cells.push(paint(stateColor(display.state), detail));
  const riskLabels = [...card.risks];
  if (
    card.quarantine !== undefined &&
    display.state !== "quarantine" &&
    !riskLabels.includes("quarantine")
  ) {
    riskLabels.unshift("quarantine");
  }
  const visibleRisks = riskLabels
    .map((risk) => oneLine(risk))
    .filter((risk) => risk !== "" && risk !== display.state);
  if (visibleRisks.length > 0) {
    cells.push(paint("warning", `risk: ${visibleRisks.join(", ")}`));
  }
  const first = card.operations[0];
  if (first === undefined) {
    cells.push(paint("muted", "No operations"));
  } else {
    const category = first.category === undefined ? "" : oneLine(first.category);
    const categoryPart = category === "" ? "" : paint("muted", ` · ${category}`);
    if (card.operations.length === 1) {
      cells.push(`${paint("accent", first.action)} ${first.target}${categoryPart}`);
    } else {
      cells.push(
        `${card.operations.length} ops: ${paint("accent", first.action)} ${first.target} +${card.operations.length - 1}${categoryPart}`,
      );
    }
  }
  if (width >= 60 && card.operations.length > 1 && card.domains.length > 0) {
    cells.push(paint("muted", `[${card.domains.join("] [")}]`));
  }
  const separator = paint("muted", " · ");
  const left = cells.join(separator);
  const prefix = options.focused ? `${paint("accent", "│")}   ` : "    ";
  const prefixWidth = 4;
  const leftWidth = visibleWidth(left);

  let right = "";
  if (width >= 80) {
    const rightParts = [card.sourceLabel];
    if (card.evidence !== undefined) rightParts.push(`ev ${card.evidence.recordIds.length}`);
    const age = formatAge(card.createdAt, options.nowMs);
    if (age !== undefined) rightParts.push(age);
    const rightText = rightParts.filter((part) => part.trim() !== "").join(" · ");
    if (rightText !== "") {
      const styledRight = paint("muted", rightText);
      if (width - prefixWidth - leftWidth - visibleWidth(styledRight) >= 8) {
        right = styledRight;
      }
    }
  }

  if (left === "" && right === "") return [line1];
  const availableLeft =
    right === "" ? width - prefixWidth : width - prefixWidth - visibleWidth(right);
  const clippedLeft = clipCell(left, Math.max(0, availableLeft));
  let line2 = `${prefix}${clippedLeft}`;
  if (right !== "") {
    const gap = Math.max(2, width - visibleWidth(line2) - visibleWidth(right));
    line2 = `${line2}${" ".repeat(gap)}${right}`;
  }
  line2 = clipCell(line2, width);
  return [line1, line2];
}
