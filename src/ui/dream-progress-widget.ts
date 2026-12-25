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
import type { DreamProgress, DreamProgressOutcome, DreamProgressStage } from "../dream-run.js";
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

function recordParts(progress: DreamProgress): string[] {
  const parts: string[] = [];
  if (progress.scanned !== undefined || progress.total !== undefined) {
    parts.push(muted(`records ${progress.scanned ?? 0}/${progress.total ?? 0}`));
  }
  if (progress.unreadable !== undefined && progress.unreadable > 0) {
    parts.push(muted(`unreadable ${progress.unreadable}`));
  }
  return parts;
}

function candidateFields(progress: DreamProgress): string[] {
  const fields: string[] = [];
  if (progress.queued !== undefined && progress.queued > 0) {
    fields.push(`queued ${progress.queued}`);
  }
  if (progress.duplicates !== undefined && progress.duplicates > 0) {
    fields.push(`duplicates ${progress.duplicates}`);
  }
  if (progress.quarantined !== undefined && progress.quarantined > 0) {
    fields.push(`quarantined ${progress.quarantined}`);
  }
  if (progress.skipped !== undefined && progress.skipped > 0) {
    fields.push(`skipped ${progress.skipped}`);
  }
  if (progress.refusedCollision !== undefined && progress.refusedCollision > 0) {
    fields.push(`refusedCollision ${progress.refusedCollision}`);
  }
  return fields;
}

function collapsedCountParts(progress: DreamProgress): string[] {
  const parts: string[] = [];
  if (progress.scanned !== undefined || progress.total !== undefined) {
    parts.push(muted(`records ${progress.scanned ?? 0}/${progress.total ?? 0}`));
  }
  const fields = candidateFields(progress);
  if (fields.length > 0) {
    parts.push(muted(`candidates ${fields.join(" · ")}`));
  }
  return parts;
}

function expandedCandidateParts(progress: DreamProgress): string[] {
  const fields = candidateFields(progress);
  return fields.length === 0 ? [] : [muted(`candidates ${fields.join(" · ")}`)];
}

const MAX_EXPANDED_ERROR_LINES = 6;

function splitErrorLines(error: string): string[] {
  return error
    .split(/\r\n|\r|\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

function collapsedErrorText(progress: DreamProgress): string | undefined {
  if (progress.error === undefined || progress.error === "") return undefined;
  const lines = splitErrorLines(progress.error);
  if (lines.length === 0) return undefined;
  const suffix = lines.length > 1 ? "…" : "";
  return `${muted("error")} ${styled(lines[0] ?? "", RED)}${muted(suffix)}`;
}

function errorLines(progress: DreamProgress, width: number): string[] {
  if (progress.error === undefined || progress.error === "") return [];
  const lines = splitErrorLines(progress.error);
  if (lines.length === 0) return [];
  const shown = lines.slice(0, MAX_EXPANDED_ERROR_LINES);
  const rendered = shown.map((line) =>
    truncateToWidth(`${muted("error")} ${styled(line, RED)}`, width, "…", false),
  );
  if (lines.length > shown.length) rendered.push(muted("error …"));
  return rendered;
}

function reportLine(progress: DreamProgress, width: number): string | undefined {
  if (progress.reportPath === undefined || progress.reportPath === "") return undefined;
  return truncateToWidth(`${muted("report")} ${progress.reportPath}`, width, "…", false);
}

function headerLine(progress: DreamProgress, now: number | Date): string {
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
  if (progress.outcome !== "running") {
    const age = formatRelativeAge(progress.finishedAt, now);
    if (age !== undefined) header = `${header} ${muted("·")} ${muted(age)}`;
  }
  return header;
}

/** Relative age of an ISO timestamp: "just now", "Nm ago", "Nh ago", or "Nd ago". */
export function formatRelativeAge(
  timestamp: string | undefined,
  now: number | Date = Date.now(),
): string | undefined {
  if (timestamp === undefined || timestamp === "") return undefined;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return undefined;
  const nowMs = now instanceof Date ? now.getTime() : now;
  const elapsed = Math.max(0, nowMs - parsed);
  if (elapsed < 60_000) return "just now";
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Build the progress card rows for the available content width. */
export function formatDreamProgress(
  progress: DreamProgress,
  width: number,
  expanded = false,
  now: number | Date = Date.now(),
): string[] {
  if (width < 1) return [];
  const header = headerLine(progress, now);
  if (!expanded) {
    const parts = [header, ...collapsedCountParts(progress)];
    const error = collapsedErrorText(progress);
    if (error !== undefined) parts.push(error);
    return [truncateToWidth(parts.join(` ${muted("·")} `), width, "…", false)];
  }
  const lines: string[] = [header];
  const context = contextParts(progress);
  if (context.length > 0) lines.push(...packParts(context, width));
  const summary = [...recordParts(progress)];
  summary.push(...expandedCandidateParts(progress));
  if (summary.length > 0) lines.push(...packParts(summary, width));
  const report = reportLine(progress, width);
  if (report !== undefined) lines.push(report);
  lines.push(...errorLines(progress, width));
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
