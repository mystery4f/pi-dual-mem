/**
 * Detail-view line builder for the pending review panel. Produces wrapped,
 * width-safe sections while preserving explicit newlines and long values.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { clipWidth, sanitizeDisplayText } from "../display-text.js";
import { formatDate } from "../format-date.js";
import {
  actionColor,
  type Bold,
  type Card,
  type CardDisplay,
  isHistoryState,
  type Paint,
  stateBadgeColor,
} from "./pending-panel-format.js";

export interface DetailContext {
  readonly width: number;
  readonly paint: Paint;
  readonly bold: Bold;
  readonly descriptionLimit: number;
  readonly contentLimit: number;
  readonly blockedConfirm?: string;
  readonly blockedReject?: string;
}

const LABEL_WIDTH = 11;

function normalizeLines(text: string): string[] {
  return sanitizeDisplayText(text).split("\n");
}

function utcDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const formatted = formatDate(value);
  return formatted === undefined ? undefined : `${formatted} UTC`;
}

/** Build every detail line for one card, already wrapped to `ctx.width`. */
export function buildDetailLines(card: Card, display: CardDisplay, ctx: DetailContext): string[] {
  const { width, paint } = ctx;
  const lines: string[] = [];
  const push = (text: string): void => {
    lines.push(clipWidth(text, width));
  };
  const pushStyled = (styled: string, prefix = ""): void => {
    if (styled === "") {
      if (prefix !== "") push("");
      return;
    }
    const available = Math.max(1, width - visibleWidth(prefix));
    for (const part of wrapTextWithAnsi(styled, available)) {
      push(prefix === "" ? part : `${prefix}${part}`);
    }
  };
  const pushFull = (value: string, prefix = ""): void => {
    const available = Math.max(1, width - visibleWidth(prefix));
    for (const line of normalizeLines(value)) {
      if (line === "") {
        push("");
        continue;
      }
      for (const part of wrapTextWithAnsi(line, available)) {
        push(prefix === "" ? part : `${prefix}${part}`);
      }
    }
  };
  const fieldLabel = (label: string): string =>
    `${label}${" ".repeat(Math.max(1, LABEL_WIDTH - visibleWidth(label)))}`;
  const pushLabeled = (
    label: string,
    value: string,
    options: { readonly valueIndent?: string } = {},
  ): void => {
    const labelText = paint("muted", fieldLabel(label));
    const indent = options.valueIndent ?? "    ";
    const singleLine = !value.includes("\n") && !value.includes("\r");
    if (width >= 60 && singleLine && LABEL_WIDTH + visibleWidth(value) <= width) {
      push(`${labelText}${value}`);
      return;
    }
    push(labelText.trimEnd());
    pushFull(value, indent);
  };
  const pushLabeledStyled = (
    label: string,
    styledValue: string,
    plainWidth: number,
    indent: string,
  ): void => {
    const labelText = paint("muted", fieldLabel(label));
    if (width >= 60 && !styledValue.includes("\n") && LABEL_WIDTH + plainWidth <= width) {
      push(`${labelText}${styledValue}`);
      return;
    }
    push(labelText.trimEnd());
    pushStyled(styledValue, indent);
  };
  const section = (name: string): void => {
    const lead = `── ${name} `;
    const filler = "─".repeat(Math.max(0, width - visibleWidth(lead)));
    push(`${paint("muted", ctx.bold(lead))}${paint("borderMuted", filler)}`);
  };

  const summary = sanitizeDisplayText(card.summary).trim();
  section("Summary");
  pushStyled(ctx.bold(card.title));
  if (summary !== "" && summary !== card.title) pushFull(summary);
  pushLabeled("id", card.id);
  const sourceText = [card.sourceLabel, card.sourceMeta]
    .filter((part): part is string => part !== undefined && part.trim() !== "")
    .join(" ");
  const kindValue = sourceText === "" ? card.shape : `${card.shape} · source ${sourceText}`;
  pushLabeled("kind", kindValue);
  if (card.shape === "bundle") {
    const groupText = "atomic transaction · confirmed or rejected as one group";
    pushLabeledStyled("group", paint("muted", groupText), visibleWidth(groupText), "    ");
  }
  const created = utcDate(card.createdAt);
  const updated = utcDate(card.updatedAt);
  if (created !== undefined || updated !== undefined) {
    const valueParts: string[] = [];
    if (created !== undefined) valueParts.push(created);
    if (updated !== undefined) valueParts.push(`updated ${updated}`);
    pushLabeled("created", valueParts.join(" · "));
  }

  const stateDetail =
    display.detail === undefined ? "" : sanitizeDisplayText(display.detail).trim();
  const stateLabel = `[${display.state}]`;
  const stateColor = stateBadgeColor(display.state);
  const detailPlain = stateDetail === "" ? "" : ` ${stateDetail}`;
  const stateStyled = `${paint(stateColor, stateLabel)}${stateDetail === "" ? "" : paint("muted", detailPlain)}`;
  pushLabeledStyled("state", stateStyled, visibleWidth(stateLabel + detailPlain), "    ");

  const blockedConfirm = ctx.blockedConfirm;
  const blockedReject = ctx.blockedReject;
  const whole = card.shape === "bundle" ? "bundle" : "item";
  let actionStyled: string;
  let actionPlain: string;
  if (
    isHistoryState(display.state) ||
    (blockedConfirm !== undefined && blockedReject !== undefined)
  ) {
    actionPlain = `read-only (${display.state})`;
    actionStyled = paint("muted", actionPlain);
  } else {
    const confirmText =
      blockedConfirm === undefined
        ? `y confirm ${whole}`
        : `confirm blocked: ${sanitizeDisplayText(blockedConfirm)}`;
    const rejectText =
      blockedReject === undefined
        ? `r reject ${whole}`
        : `reject blocked: ${sanitizeDisplayText(blockedReject)}`;
    const confirmPart =
      blockedConfirm === undefined ? paint("success", confirmText) : paint("muted", confirmText);
    const rejectPart =
      blockedReject === undefined ? paint("warning", rejectText) : paint("muted", rejectText);
    actionStyled = `${confirmPart} · ${rejectPart}`;
    actionPlain = `${confirmText} · ${rejectText}`;
  }
  pushLabeledStyled("action", actionStyled, visibleWidth(actionPlain), "    ");

  const reason = card.reason?.trim() ?? "";
  if (reason !== "") {
    section("Reason");
    pushFull(reason);
  }

  if (card.evidence !== undefined) {
    const hasRecords = card.evidence.recordIds.length > 0;
    const hasNote = card.evidence.note !== undefined && card.evidence.note !== "";
    if (hasRecords || hasNote) {
      section("Evidence");
      if (hasRecords) pushLabeled("records", card.evidence.recordIds.join(", "));
      if (hasNote) {
        const note = card.evidence.note ?? "";
        pushLabeled("note", note.trim() === "" ? "(empty)" : note);
      }
    }
  }

  const risks = card.risks
    .map((risk) => sanitizeDisplayText(risk).trim())
    .filter((risk) => risk !== "");
  const quarantine = card.quarantine?.trim() ?? "";
  if (risks.length > 0 || quarantine !== "") {
    section("Risks & quarantine");
    if (risks.length > 0) pushLabeled("risks", risks.join(", "));
    if (quarantine !== "") pushLabeled("quarantine", quarantine);
  }

  section(`Operations (${card.operations.length}${card.shape === "bundle" ? " · atomic" : ""})`);
  if (card.operations.length === 0) {
    push(card.shape === "bundle" ? "No operations in this bundle." : "No operations recorded.");
  }
  for (let index = 0; index < card.operations.length; index += 1) {
    const operation = card.operations[index];
    if (operation === undefined) continue;
    const categorySuffix =
      operation.category === undefined || operation.category.trim() === ""
        ? ""
        : ` · ${paint("muted", operation.category)}`;
    pushStyled(
      `${paint("dim", `${index + 1}.`)} ${paint("syntaxVariable", `[${operation.scope}]`)} ${paint(actionColor(operation.action), ctx.bold(operation.action))} ${operation.name}${categorySuffix}`,
    );
    const domain = operation.domain ?? "";
    const domainPrefix = domain === "" ? "" : `domain ${domain} · `;
    const diff = `${operation.diffSummary} (+${operation.added}/-${operation.removed} lines)`;
    const shortBaseline = operation.baseline === "absent" || operation.baseline === "unknown";
    if (shortBaseline) {
      pushStyled(`   ${domainPrefix}diff ${diff} · baseline ${operation.baseline}`);
    } else {
      pushStyled(`   ${domainPrefix}diff ${diff}`);
      pushLabeled("baseline", operation.baseline, { valueIndent: "    " });
    }
    if (operation.description !== undefined) {
      const description = operation.description;
      const length = description.length;
      const over = length > ctx.descriptionLimit;
      const label = `   description (${length}/${ctx.descriptionLimit})`;
      pushStyled(`${label}${over ? " · over limit" : ""}`);
      if (description === "") push("    (none)");
      else pushFull(description, "    ");
    }
    if (operation.content !== undefined) {
      const content = operation.content;
      const length = content.length;
      const over = length > ctx.contentLimit;
      const label = `   content (${length}/${ctx.contentLimit})`;
      pushStyled(`${label}${over ? " · over limit" : ""}`);
      if (content === "") push("    (empty)");
      else pushFull(content, "    ");
    }
    const operationReason = operation.reason?.trim() ?? "";
    if (operationReason !== "") {
      push("   reason");
      pushFull(operationReason, "    ");
    }
  }

  if (card.decision !== undefined) {
    section("Decision");
    const decision = card.decision;
    const parts = [`${decision.outcome} · by ${decision.by}`];
    if (decision.code !== undefined) parts.push(`code ${decision.code}`);
    if (decision.reason !== undefined) parts.push(`reason ${decision.reason}`);
    parts.push(`at ${decision.at}`);
    pushLabeled("decision", parts.join(" · "));
    if (decision.note !== undefined) {
      pushLabeled("note", decision.note.trim() === "" ? "(empty)" : decision.note);
    }
  }

  return lines;
}
