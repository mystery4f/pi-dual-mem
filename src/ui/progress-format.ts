/**
 * Shared progress-count wording for the status-adjacent progress widget and
 * the read-only dream view panel.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { DreamProgress } from "../dream-run.js";
import type { DreamViewProgress } from "../dream-view.js";
import { formatDate } from "../format-date.js";

export interface ProgressFormatFields {
  readonly model?: string;
  readonly updatedAt?: string;
  readonly scanned?: number;
  readonly total?: number;
  readonly unreadable?: number;
  readonly queued?: number;
  readonly duplicates?: number;
  readonly quarantined?: number;
  readonly skipped?: number;
  readonly refusedCollision?: number;
}

export interface FormatProgressCountsOptions {
  /** Keep candidate counters that are explicitly present with value zero. */
  readonly includeZeroCandidates?: boolean;
}

export interface FormattedProgressCounts {
  readonly model?: string;
  readonly records?: string;
  readonly unreadable?: string;
  readonly candidates: readonly string[];
  readonly updated?: string;
}

const CANDIDATE_FIELDS = [
  ["queued", "queued"],
  ["duplicates", "duplicates"],
  ["quarantined", "quarantined"],
  ["skipped", "skipped"],
  ["refusedCollision", "refusedCollision"],
] as const;

export function formatProgressCounts(
  progress: ProgressFormatFields,
  options: FormatProgressCountsOptions = {},
): FormattedProgressCounts {
  const includeZero = options.includeZeroCandidates === true;
  const model = progress.model !== undefined && progress.model !== "" ? progress.model : undefined;
  const records =
    progress.scanned !== undefined || progress.total !== undefined
      ? `records ${progress.scanned ?? 0}/${progress.total ?? 0}`
      : undefined;
  const unreadable =
    progress.unreadable !== undefined && (includeZero || progress.unreadable > 0)
      ? `unreadable ${progress.unreadable}`
      : undefined;
  const candidates: string[] = [];
  for (const [field, label] of CANDIDATE_FIELDS) {
    const value = progress[field];
    if (value !== undefined && (includeZero || value > 0)) candidates.push(`${label} ${value}`);
  }
  const updated =
    progress.updatedAt !== undefined
      ? `updated ${formatDate(progress.updatedAt) ?? progress.updatedAt}`
      : undefined;
  return {
    ...(model === undefined ? {} : { model }),
    ...(records === undefined ? {} : { records }),
    ...(unreadable === undefined ? {} : { unreadable }),
    candidates,
    ...(updated === undefined ? {} : { updated }),
  };
}

export interface ProgressSummaryOptions extends FormatProgressCountsOptions {
  readonly includeModel?: boolean;
  readonly includeUpdated?: boolean;
}

export function progressSummaryParts(
  progress: ProgressFormatFields | DreamProgress | DreamViewProgress,
  options: ProgressSummaryOptions = {},
): string[] {
  const counts = formatProgressCounts(progress, options);
  const parts: string[] = [];
  if (options.includeModel !== false && counts.model !== undefined) {
    parts.push(`model ${counts.model}`);
  }
  if (counts.records !== undefined) parts.push(counts.records);
  if (counts.candidates.length > 0) {
    parts.push(`candidates ${counts.candidates.join(" · ")}`);
  }
  if (options.includeUpdated !== false && counts.updated !== undefined) {
    parts.push(counts.updated);
  }
  return parts;
}
