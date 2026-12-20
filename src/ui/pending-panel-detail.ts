/**
 * Detail-view line builder for the pending review panel. Produces wrapped,
 * width-safe sections while preserving explicit newlines and long values.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { formatDate } from "../format-date.js";
import {
  type Bold,
  type Card,
  type CardDisplay,
  clipCell,
  isHistoryState,
  type Paint,
  sanitizeDisplayText,
  stateColor,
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
    lines.push(clipCell(text, width));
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
  const pushColoredFull = (
    value: string,
    prefix: string,
    color: "success" | "warning" | "error" | "muted" | "accent",
  ): void => {
    const available = Math.max(1, width - visibleWidth(prefix));
    for (const line of normalizeLines(value)) {
      if (line === "") {
        push("");
        continue;
      }
      for (const part of wrapTextWithAnsi(paint(color, line), available)) {
        push(`${prefix}${part}`);
      }
    }
  };
  const fieldLabel = (label: string): string =>
    `${label}${" ".repeat(Math.max(1, LABEL_WIDTH - visibleWidth(label)))}`;
  const pushLabeled = (
    label: string,
    value: string,
    options: {
      readonly color?: "warning" | "muted" | "accent";
      readonly valueIndent?: string;
    } = {},
  ): void => {
    const coloredLabel = paint("muted", fieldLabel(label));
    const indent = options.valueIndent ?? "    ";
    const singleLine = !value.includes("\n") && !value.includes("\r");
    if (width >= 60 && singleLine && LABEL_WIDTH + visibleWidth(value) <= width) {
      const valueText = options.color === undefined ? value : paint(options.color, value);
      push(`${coloredLabel}${valueText}`);
      return;
    }
    push(coloredLabel.trimEnd());
    if (options.color === undefined) {
      pushFull(value, indent);
    } else {
      pushColoredFull(value, indent, options.color);
    }
  };
  const pushLabeledStyled = (
    label: string,
    styledValue: string,
    plainWidth: number,
    indent: string,
  ): void => {
    const coloredLabel = paint("muted", fieldLabel(label));
    if (width >= 60 && !styledValue.includes("\n") && LABEL_WIDTH + plainWidth <= width) {
      push(`${coloredLabel}${styledValue}`);
      return;
    }
    push(coloredLabel.trimEnd());
    pushStyled(styledValue, indent);
  };
  const section = (name: string): void => {
    const lead = `── ${name} `;
    const filler = "─".repeat(Math.max(0, width - visibleWidth(lead)));
    push(paint("muted", `${lead}${filler}`));
  };

  section("Summary");
  pushStyled(ctx.bold(paint("accent", card.title)));
  const summary = card.summary.trim();
  if (summary !== "" && summary !== card.title) pushFull(summary);

  pushLabeled("id", card.id);
  const sourceText = [card.sourceLabel, card.sourceMeta]
    .filter((part): part is string => part !== undefined && part.trim() !== "")
    .join(" ");
  const kindValue = sourceText === "" ? card.kind : `${card.kind} · source ${sourceText}`;
  pushLabeled("kind", kindValue);
  const created = utcDate(card.createdAt);
  const updated = utcDate(card.updatedAt);
  if (created !== undefined || updated !== undefined) {
    const valueParts: string[] = [];
    if (created !== undefined) valueParts.push(`created ${created}`);
    if (updated !== undefined) valueParts.push(`updated ${updated}`);
    pushLabeled("created", valueParts.join(" · "));
  }

  const stateDetail =
    display.detail === undefined ? "" : sanitizeDisplayText(display.detail).trim();
  const stateLabel = `[${display.state}]`;
  const statePaint = stateColor(display.state);
  if (stateDetail === "") {
    const coloredLabel = paint(statePaint, fieldLabel(stateLabel));
    push(coloredLabel.trimEnd());
  } else if (!stateDetail.includes("\n") && LABEL_WIDTH + visibleWidth(stateDetail) <= width) {
    push(`${paint(statePaint, fieldLabel(stateLabel))}${paint(statePaint, stateDetail)}`);
  } else {
    push(paint(statePaint, fieldLabel(stateLabel)).trimEnd());
    pushColoredFull(stateDetail, "    ", statePaint);
  }

  const blockedConfirm = ctx.blockedConfirm;
  const blockedReject = ctx.blockedReject;
  const whole = card.kind === "bundle" ? "whole bundle" : "item";
  let actionStyled: string;
  let actionPlain: string;
  if (isHistoryState(display.state)) {
    actionPlain = `read-only (${display.state})`;
    actionStyled = paint("muted", actionPlain);
  } else if (blockedConfirm !== undefined && blockedReject !== undefined) {
    actionPlain = `read-only (${display.state})`;
    actionStyled = paint("muted", actionPlain);
  } else {
    const confirmPart =
      blockedConfirm === undefined
        ? paint("accent", `y confirm ${whole}`)
        : paint("warning", `confirm blocked: ${sanitizeDisplayText(blockedConfirm)}`);
    const rejectPart =
      blockedReject === undefined
        ? paint("accent", `r reject ${whole}`)
        : paint("warning", `reject blocked: ${sanitizeDisplayText(blockedReject)}`);
    actionStyled = `${confirmPart}${paint("muted", " · ")}${rejectPart}`;
    actionPlain = `${blockedConfirm === undefined ? `y confirm ${whole}` : `confirm blocked: ${blockedConfirm}`} · ${blockedReject === undefined ? `r reject ${whole}` : `reject blocked: ${blockedReject}`}`;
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
    if (risks.length > 0) pushLabeled("risks", risks.join(", "), { color: "warning" });
    if (quarantine !== "") pushLabeled("quarantine", quarantine);
  }

  section(`Operations (${card.operations.length})`);
  if (card.operations.length === 0) {
    push(paint("muted", "No operations in this bundle."));
  }
  for (let index = 0; index < card.operations.length; index += 1) {
    const operation = card.operations[index];
    if (operation === undefined) continue;
    const category =
      operation.category === undefined || operation.category.trim() === ""
        ? ""
        : paint("muted", ` · ${operation.category}`);
    pushStyled(
      `${paint("accent", `${index + 1}. ${operation.action}`)} ${operation.target}${category}`,
    );
    const domain = operation.domain ?? "?";
    const diff = `${operation.diffSummary} (+${operation.added}/-${operation.removed} lines)`;
    const shortBaseline = operation.baseline === "absent" || operation.baseline === "unknown";
    if (shortBaseline) {
      pushStyled(
        `   ${paint("muted", "domain")} ${domain}${paint("muted", " · diff ")}${diff}${paint("muted", " · baseline ")}${operation.baseline}`,
      );
    } else {
      pushStyled(`   ${paint("muted", "domain")} ${domain}${paint("muted", " · diff ")}${diff}`);
      pushLabeled("baseline", operation.baseline, { valueIndent: "    " });
    }
    if (operation.description !== undefined) {
      const description = operation.description;
      const length = description.length;
      const over = length > ctx.descriptionLimit;
      const label = `   description (${length}/${ctx.descriptionLimit})`;
      const styled = `${paint("muted", label)}${over ? paint("warning", " · over limit") : ""}`;
      pushStyled(styled);
      if (description === "") push(paint("muted", "    (none)"));
      else pushFull(description, "    ");
    }
    if (operation.content !== undefined) {
      const content = operation.content;
      const length = content.length;
      const over = length > ctx.contentLimit;
      const label = `   content (${length}/${ctx.contentLimit})`;
      const styled = `${paint("muted", label)}${over ? paint("warning", " · over limit") : ""}`;
      pushStyled(styled);
      if (content === "") push(paint("muted", "    (empty)"));
      else pushFull(content, "    ");
    }
    const operationReason = operation.reason?.trim() ?? "";
    if (operationReason !== "") {
      push(paint("muted", "   reason"));
      pushFull(operationReason, "    ");
    }
  }

  if (card.decision !== undefined) {
    section("Decision");
    const decision = card.decision;
    const parts = [`${decision.outcome} · by ${decision.by}`];
    if (decision.code !== undefined) parts.push(`code ${decision.code}`);
    parts.push(`at ${decision.at}`);
    pushLabeled("decision", parts.join(" · "));
    if (decision.note !== undefined) {
      pushLabeled("note", decision.note.trim() === "" ? "(empty)" : decision.note);
    }
  }

  return lines;
}
