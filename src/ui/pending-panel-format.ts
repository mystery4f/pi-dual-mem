/**
 * Pure formatting helpers for the pending review list: untrusted-text
 * sanitization, header summary, and one-card list rows.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { clipWidth, oneLine as flattenOneLine, sanitizeDisplayText } from "../display-text.js";
import type { PendingBundleState, PendingMeta } from "../pending-bundles.js";
import { formatOldestPending, oldestPendingDays } from "../pending-expiry.js";
import type { PendingReviewItem, PendingReviewOperation } from "../pending-review.js";

export type PaintColor =
  | "accent"
  | "syntaxVariable"
  | "syntaxString"
  | "success"
  | "warning"
  | "error"
  | "muted"
  | "dim"
  | "borderMuted"
  | "text";
export type Paint = (color: PaintColor, text: string) => string;

/** Flatten untrusted display text to one line with terminal controls stripped. */
export function oneLine(text: string): string {
  return flattenOneLine(text, { sanitize: true, whitespace: "line-breaks" });
}

export type CardOperation = PendingReviewOperation;

export interface Card extends PendingReviewItem {
  /** Panel-internal stable row key. */
  readonly key: string;
}

export interface CardDisplay {
  readonly state: PendingBundleState;
  readonly detail: string | undefined;
}

export type Bold = (text: string) => string;

export interface ListRowOptions {
  readonly width: number;
  readonly focused: boolean;
  readonly checked: boolean;
  readonly paint: Paint;
  readonly bold: Bold;
  readonly nowMs: number;
  readonly columnWidths?: { readonly scope: number; readonly action: number };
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
  "withdrawn",
  "pending",
];

export function isHistoryState(state: PendingBundleState): boolean {
  return (
    state === "applied" || state === "rejected" || state === "refused" || state === "withdrawn"
  );
}

/** Sanitize every untrusted display field of a card before rendering. */
export function sanitizeCard(card: PendingReviewItem): PendingReviewItem {
  const operations = card.operations.map((operation) => ({
    ...operation,
    action: oneLine(operation.action),
    target: oneLine(operation.target),
    scope: oneLine(operation.scope),
    name: oneLine(operation.name),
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
            ...(card.decision.reason === undefined
              ? {}
              : { reason: sanitizeDisplayText(card.decision.reason) }),
          },
        }),
    sourceLabel: oneLine(card.sourceLabel),
    ...(card.sourceMeta === undefined ? {} : { sourceMeta: oneLine(card.sourceMeta) }),
  };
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
  readonly checkedCount: number;
  readonly meta?: PendingMeta;
  readonly nowMs?: number;
}

/**
 * Priority-ordered top-border summary segments: fixed title, required pending
 * count, non-pending state counts, kind counts, marked count, then low-priority
 * store metadata. Narrow widths drop the tail, never the fixed prefix.
 */
export function buildHeaderSegments(input: HeaderSummaryInput): string[] {
  const { cards } = input;
  const onlyPendingWrites =
    cards.length > 0 && cards.every((card) => card.kind === "pending-write");
  const hasBundle = cards.some((card) => card.shape === "bundle");
  const segments: string[] = [];
  segments.push(!hasBundle && onlyPendingWrites ? "Pending writes" : "Pending review");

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
  const bundleCount = cards.filter((card) => card.shape === "bundle").length;
  const singleCount = cards.filter((card) => card.shape === "single").length;
  if (bundleCount > 0) {
    segments.push(`${bundleCount} ${bundleCount === 1 ? "bundle" : "bundles"}`);
  }
  if (singleCount > 0) {
    segments.push(`${singleCount} ${singleCount === 1 ? "single" : "singles"}`);
  }
  if (input.checkedCount > 0) segments.push(`marked ${input.checkedCount}`);
  const oldestDays = oldestPendingDays(
    cards.filter((card) => input.displayState(card) === "pending").map((card) => card.createdAt),
    input.nowMs ?? Date.now(),
  );
  if (oldestDays !== undefined && oldestDays > 0) segments.push(formatOldestPending(oldestDays));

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
  const styled = [paint("accent", first), ...parts.slice(1)].join(" · ");
  return clipWidth(styled, maxWidth);
}

export function buildMetaLine(meta: PendingMeta | undefined): string | undefined {
  if (meta === undefined) return undefined;
  const parts: string[] = [];
  if (meta.provisionalRefused !== undefined) {
    parts.push(`legacy refused ${meta.provisionalRefused}`);
  }
  if (meta.quarantine !== undefined) parts.push(`quarantine store ${meta.quarantine}`);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/** Semantic colour for an operation verb: never the scope colour. */
export function actionColor(action: string): PaintColor {
  if (action === "delete") return "error";
  if (action === "upsert") return "syntaxString";
  if (action === "create_domain") return "success";
  return "accent";
}

/** Semantic colour for a state badge; pending stays muted so scope stands out. */
export function stateBadgeColor(state: PendingBundleState): PaintColor {
  switch (state) {
    case "quarantine":
    case "stale":
    case "conflict":
    case "busy":
    case "rolled-back":
      return "warning";
    case "invalid":
    case "error":
      return "error";
    case "applied":
      return "success";
    case "pending":
      return "muted";
    default:
      return "dim";
  }
}

/** Stable per-view column widths for scope badge and action verb (bounded). */
export function rowColumnWidths(cards: readonly Card[]): { scope: number; action: number } {
  let scope = 8;
  let action = 4;
  for (const card of cards) {
    const first = card.operations[0];
    if (first === undefined) continue;
    scope = Math.max(scope, visibleWidth(`[${first.scope}]`));
    action = Math.max(action, visibleWidth(first.action));
  }
  return { scope: Math.min(28, scope), action: Math.min(16, action) };
}

function detailTone(state: PendingBundleState): PaintColor {
  const badge = stateBadgeColor(state);
  return badge === "muted" || badge === "success" ? "dim" : badge;
}

/**
 * Render one card as exactly two lines: line 1 holds state + title (plus cursor
 * and whole-card mark); line 2 always starts at the fixed scope/action columns
 * and appends name, category, then truncated state detail/risks, with right-aligned
 * dim metadata when space allows. Scope and action never move with detail length.
 */
export function buildListRow(card: Card, display: CardDisplay, options: ListRowOptions): string[] {
  const { width, focused, paint, bold } = options;
  const columnWidths = options.columnWidths ?? rowColumnWidths([card]);
  const cursor = focused ? paint("accent", "❯") : " ";
  const mark = options.checked ? paint("success", "✓") : " ";
  const badge = paint(stateBadgeColor(display.state), `[${display.state}]`);
  const titleText = focused ? bold(card.title) : card.title;
  const line1 = clipWidth(`${cursor}${mark} ${badge} ${titleText}`, width);

  const rawDetail = display.detail === undefined ? "" : oneLine(display.detail);
  const detail = rawDetail.toLowerCase() === display.state.toLowerCase() ? "" : rawDetail;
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
    .filter(
      (risk) =>
        risk !== "" &&
        risk !== display.state &&
        (detail === "" || !detail.toLowerCase().includes(risk.toLowerCase())),
    );

  let line2Core: string;
  if (card.operations.length === 0 || card.operations[0] === undefined) {
    line2Core = detail === "" ? "" : paint(detailTone(display.state), detail);
  } else {
    const first = card.operations[0];
    const scopeRaw = `[${first.scope}]`;
    const scopePainted = paint("syntaxVariable", scopeRaw);
    const scopePad = " ".repeat(Math.max(0, columnWidths.scope - visibleWidth(scopeRaw)));
    const actionPainted = paint(actionColor(first.action), bold(first.action));
    const actionPad = " ".repeat(Math.max(0, columnWidths.action - visibleWidth(first.action)));
    const extra = card.operations.length > 1 ? ` (+${card.operations.length - 1})` : "";
    const category = first.category === undefined ? "" : oneLine(first.category);
    const categoryPart = category === "" ? "" : ` · ${paint("muted", category)}`;
    line2Core =
      `${scopePainted}${scopePad} ${actionPainted}${actionPad} ${first.name}${extra}${categoryPart}` +
      (detail === ""
        ? ""
        : `${paint("borderMuted", " · ")}${paint(detailTone(display.state), detail)}`);
  }

  const riskPart =
    visibleRisks.length > 0
      ? `${line2Core === "" ? "" : paint("borderMuted", " · ")}${paint("warning", `risk: ${visibleRisks.join(", ")}`)}`
      : "";
  const left = `   ${line2Core}${riskPart}`;
  const prefixWidth = 3;
  let right = "";
  if (width >= 80) {
    const rightParts = [card.sourceLabel];
    if (card.evidence !== undefined) rightParts.push(`ev ${card.evidence.recordIds.length}`);
    const age = formatAge(card.createdAt, options.nowMs);
    if (age !== undefined) rightParts.push(age);
    const rightText = rightParts.filter((part) => part.trim() !== "").join(" · ");
    const plainLeftWidth = Math.min(width - prefixWidth, visibleWidth(left));
    if (rightText !== "" && width - prefixWidth - plainLeftWidth - visibleWidth(rightText) >= 8) {
      right = paint("dim", rightText);
    }
  }

  const availableLeft = right === "" ? width : width - visibleWidth(right);
  const clippedLeft = clipWidth(left, Math.max(0, availableLeft));
  let line2 = clippedLeft;
  if (right !== "") {
    const gap = Math.max(2, width - visibleWidth(line2) - visibleWidth(right));
    line2 = `${line2}${" ".repeat(gap)}${right}`;
  }
  return [line1, clipWidth(line2, width)];
}
