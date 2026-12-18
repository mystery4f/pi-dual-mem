/**
 * Transient dream progress widget shown while a dream run is active. It shows
 * the current outcome, stage, record/candidate counts, pending count and error
 * text on a width-safe card; the host clears it once the run ends. The final
 * report and notifications stay in the conversation history.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { type Component, truncateToWidth } from "@earendil-works/pi-tui";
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
      return AMBER;
    case "failed":
      return RED;
    case "running":
      return BLUE;
  }
}
const STAGE_LABELS: Record<DreamProgressStage, string> = {
  scanning: "scanning captures",
  "asking-model": "asking model",
  validating: "validating response",
  queuing: "queuing candidates",
  saving: "saving report",
};

/** Build the progress card rows for the available content width. */
export function formatDreamProgress(progress: DreamProgress, width: number): string[] {
  if (width < 1) return [];
  let header = `${muted("dream")} ${styled(progress.outcome, outcomeColor(progress.outcome))}`;
  if (progress.outcome === "running" && progress.stage !== undefined) {
    header = `${header} ${muted("·")} ${muted(STAGE_LABELS[progress.stage])}`;
  }
  const lines: string[] = [header];

  const countParts: string[] = [];
  if (progress.scanned !== undefined || progress.total !== undefined) {
    countParts.push(muted(`records ${progress.scanned ?? 0}/${progress.total ?? 0}`));
  }
  if (progress.outsideWindow !== undefined && progress.outsideWindow > 0) {
    countParts.push(muted(`outside ${progress.outsideWindow}`));
  }
  if (progress.consumed !== undefined) {
    countParts.push(muted(`consumed ${progress.consumed}`));
  }
  if (progress.remaining !== undefined) {
    countParts.push(muted(`remaining ${progress.remaining}`));
  }
  if (progress.pending !== undefined) {
    countParts.push(muted(`pending ${progress.pending}`));
  }
  const candidateFields: string[] = [];
  if (progress.queued !== undefined) candidateFields.push(`queued ${progress.queued}`);
  if (progress.duplicates !== undefined && progress.duplicates > 0) {
    candidateFields.push(`duplicates ${progress.duplicates}`);
  }
  if (progress.quarantined !== undefined && progress.quarantined > 0) {
    candidateFields.push(`quarantined ${progress.quarantined}`);
  }
  if (progress.skipped !== undefined && progress.skipped > 0) {
    candidateFields.push(`skipped ${progress.skipped}`);
  }
  if (progress.refusedCollision !== undefined && progress.refusedCollision > 0) {
    candidateFields.push(`refusedCollision ${progress.refusedCollision}`);
  }
  if (candidateFields.length > 0) {
    countParts.push(muted(`candidates ${candidateFields.join(" · ")}`));
  }
  lines.push(...packParts(countParts, width));

  if (progress.error !== undefined && progress.error !== "") {
    const errorLine = `${muted("error")} ${styled(progress.error, RED)}`;
    lines.push(truncateToWidth(errorLine, width, "…", false));
  }
  return lines.length === 0 ? [""] : lines;
}

export class DreamProgressWidget implements Component {
  private progress: DreamProgress;

  constructor(progress: DreamProgress) {
    this.progress = progress;
  }

  update(progress: DreamProgress): void {
    this.progress = progress;
  }

  invalidate(): void {}

  render(width: number): readonly string[] {
    if (!Number.isFinite(width) || width < 1) return [""];
    const safeWidth = Math.max(1, Math.floor(width));
    const paddingX = Math.min(PADDING_X, Math.max(0, Math.floor((safeWidth - 1) / 2)));
    const contentWidth = Math.max(1, safeWidth - paddingX * 2);
    return padWidgetLines(formatDreamProgress(this.progress, contentWidth), safeWidth);
  }
}
