/**
 * Transient dream progress widget shown while a dream run is active. It shows
 * the current outcome, stage, model/project context, record/candidate counts
 * and error text; a left click toggles the expanded detail card. The host clears
 * it once the run ends. The final report and notifications stay in the
 * conversation history.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { DreamProgress, DreamProgressOutcome, DreamProgressStage } from "../dream.js";
import { MUTED_COLOR, packParts, padWidgetLines } from "./status-widget.js";

const ESC = String.fromCharCode(27);
const RESET = `${ESC}[0m`;
const PADDING_X = 1;
const GREEN = "38;2;104;183;141";
const BLUE = "38;2;105;173;208";
const AMBER = "38;2;222;141;90";
const RED = "38;2;224;108;108";

function muted(text: string): string {
  return `${ESC}[${MUTED_COLOR}m${text}${RESET}`;
}
function styled(text: string, color: string): string {
  return `${ESC}[${color}m${text}${RESET}`;
}
function outcomeColor(outcome: DreamProgressOutcome): string {
  switch (outcome) {
    case "completed":
      return GREEN;
    case "skipped":
    case "cancelled":
    case "interrupted":
      return AMBER;
    case "failed":
      return RED;
    case "running":
      return BLUE;
  }
}
export const STAGE_LABELS: Record<DreamProgressStage, string> = {
  scanning: "scanning captures",
  "asking-model": "asking model",
  validating: "validating response",
  queuing: "queuing candidates",
  saving: "saving report",
};

function contextParts(progress: DreamProgress): string[] {
  const parts: string[] = [];
  if (progress.model !== undefined && progress.model !== "") {
    parts.push(muted(`model ${progress.model}`));
  }
  if (progress.project !== undefined && progress.project !== "") {
    parts.push(muted(`project ${progress.project}`));
  }
  return parts;
}

function recordParts(progress: DreamProgress, includeZeros: boolean): string[] {
  const parts: string[] = [];
  if (progress.scanned !== undefined || progress.total !== undefined) {
    parts.push(muted(`records ${progress.scanned ?? 0}/${progress.total ?? 0}`));
  }
  if (progress.outsideWindow !== undefined && (includeZeros || progress.outsideWindow > 0)) {
    parts.push(muted(`outside ${progress.outsideWindow}`));
  }
  if (progress.unreadable !== undefined && (includeZeros || progress.unreadable > 0)) {
    parts.push(muted(`unreadable ${progress.unreadable}`));
  }
  if (progress.consumed !== undefined) {
    parts.push(muted(`consumed ${progress.consumed}`));
  }
  if (progress.remaining !== undefined) {
    parts.push(muted(`remaining ${progress.remaining}`));
  }
  return parts;
}

function pendingText(progress: DreamProgress): string {
  const total = progress.pending ?? 0;
  if (progress.pendingShared === undefined && progress.pendingLocal === undefined) {
    return `pending ${total}`;
  }
  return `pending ${total} (shared ${progress.pendingShared ?? 0} · local ${progress.pendingLocal ?? 0})`;
}
function collapsedCountParts(progress: DreamProgress): string[] {
  const parts: string[] = [];
  if (progress.scanned !== undefined || progress.total !== undefined) {
    parts.push(muted(`records ${progress.scanned ?? 0}/${progress.total ?? 0}`));
  }
  if (progress.pending !== undefined && progress.pending > 0) {
    parts.push(muted(pendingText(progress)));
  }
  const fields: string[] = [];
  if (progress.queued !== undefined && progress.queued > 0)
    fields.push(`queued ${progress.queued}`);
  if (progress.duplicates !== undefined && progress.duplicates > 0) {
    fields.push(`duplicates ${progress.duplicates}`);
  }
  if (progress.quarantined !== undefined && progress.quarantined > 0) {
    fields.push(`quarantined ${progress.quarantined}`);
  }
  if (progress.skipped !== undefined && progress.skipped > 0)
    fields.push(`skipped ${progress.skipped}`);
  if (progress.refusedCollision !== undefined && progress.refusedCollision > 0) {
    fields.push(`refusedCollision ${progress.refusedCollision}`);
  }
  if (fields.length > 0) {
    parts.push(muted(`candidates ${fields.join(" · ")}`));
  }
  return parts;
}

function expandedCandidateParts(progress: DreamProgress): string[] {
  const fields: string[] = [];
  if (progress.queued !== undefined) {
    fields.push(`candidates queued ${progress.queued}`);
  }
  if (progress.duplicates !== undefined) {
    fields.push(`duplicates ${progress.duplicates}`);
  }
  if (progress.quarantined !== undefined) {
    fields.push(`quarantined ${progress.quarantined}`);
  }
  if (progress.skipped !== undefined) {
    fields.push(`skipped ${progress.skipped}`);
  }
  if (progress.refusedCollision !== undefined) {
    fields.push(`refusedCollision ${progress.refusedCollision}`);
  }
  if (fields.length === 0) return [];
  if (progress.queued === undefined) fields.unshift("candidates");
  return fields.map((field) => muted(field));
}

function errorLine(progress: DreamProgress, width: number): string | undefined {
  if (progress.error === undefined || progress.error === "") return undefined;
  return truncateToWidth(`${muted("error")} ${styled(progress.error, RED)}`, width, "…", false);
}

function reportLine(progress: DreamProgress, width: number): string | undefined {
  if (progress.reportPath === undefined || progress.reportPath === "") return undefined;
  return truncateToWidth(`${muted("report")} ${progress.reportPath}`, width, "…", false);
}

function headerLine(progress: DreamProgress): string {
  let header = `${muted("dream")} ${styled(progress.outcome, outcomeColor(progress.outcome))}`;
  if (progress.outcome === "running" && progress.stage !== undefined) {
    header = `${header} ${muted("·")} ${muted(STAGE_LABELS[progress.stage])}`;
  }
  if (
    progress.outcome === "running" &&
    progress.attempt !== undefined &&
    progress.attempts !== undefined &&
    progress.attempts > 1
  ) {
    header = `${header} ${muted("·")} ${muted(`attempt ${progress.attempt}/${progress.attempts}`)}`;
  }
  return header;
}

/** Build the progress card rows for the available content width. */
export function formatDreamProgress(
  progress: DreamProgress,
  width: number,
  expanded = false,
): string[] {
  if (width < 1) return [];
  const header = headerLine(progress);
  if (!expanded) {
    const parts = [header, ...collapsedCountParts(progress)];
    if (progress.error !== undefined && progress.error !== "") {
      parts.push(`${muted("error")} ${styled(progress.error, RED)}`);
    }
    return [truncateToWidth(parts.join(` ${muted("·")} `), width, "…", false)];
  }
  const lines: string[] = [header];
  const context = contextParts(progress);
  if (context.length > 0) lines.push(...packParts(context, width));
  const records = recordParts(progress, true);
  if (records.length > 0) lines.push(...packParts(records, width));
  if (progress.pending !== undefined) {
    lines.push(...packParts([muted(pendingText(progress))], width));
  }
  const candidates = expandedCandidateParts(progress);
  if (candidates.length > 0) lines.push(...packParts(candidates, width));
  const report = reportLine(progress, width);
  if (report !== undefined) lines.push(report);
  const error = errorLine(progress, width);
  if (error !== undefined) lines.push(error);
  return lines.length === 0 ? [""] : lines;
}

export class DreamProgressWidget implements Component {
  private progress: DreamProgress;
  private expanded = false;
  private requestRender: (() => void) | undefined;

  constructor(progress: DreamProgress) {
    this.progress = progress;
  }

  update(progress: DreamProgress): void {
    this.progress = progress;
  }

  setRequestRender(requestRender: (() => void) | undefined): void {
    this.requestRender = requestRender;
  }

  invalidate(): void {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    this.expanded = !this.expanded;
    this.requestRender?.();
    return { handled: true };
  }

  render(width: number): readonly string[] {
    if (!Number.isFinite(width) || width < 1) return [""];
    const safeWidth = Math.max(1, Math.floor(width));
    const paddingX = Math.min(PADDING_X, Math.max(0, Math.floor((safeWidth - 1) / 2)));
    const contentWidth = Math.max(1, safeWidth - paddingX * 2);
    return padWidgetLines(
      formatDreamProgress(this.progress, contentWidth, this.expanded),
      safeWidth,
    );
  }
}
