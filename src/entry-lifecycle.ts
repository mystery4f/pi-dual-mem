/**
 * Entry lifecycle rules (ADR-0111): why an entry retires from injection.
 * Retired entries stay on disk and remain readable, searchable and listable;
 * only the injection seam hides them. Pure functions over records and usage.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { EntryRecord } from "./entry-file.js";
import type { UsageEntry } from "./usage.js";

/** Days without activity (read, list or injection) after which an entry is stale. */
export const LIFECYCLE_STALE_AFTER_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1_000;

export type RetiredReason = "expired" | "superseded" | "stale";

function parseTimestamp(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** UTC calendar day (`YYYY-MM-DD`) for one instant. */
function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Decide whether one entry has retired from injection, and why.
 * Precedence: expired (`validUntil` before today UTC), superseded (another
 * same-library entry's `supersedes` names it), stale (last activity, the
 * latest of `lastUsedAt` and `createdAt`, farther back than
 * `LIFECYCLE_STALE_AFTER_DAYS` days).
 */
export function retiredReason(
  entries: readonly EntryRecord[],
  entry: EntryRecord,
  usage: UsageEntry | undefined,
  now: Date,
): RetiredReason | undefined {
  if (entry.validUntil !== undefined && entry.validUntil < utcDay(now)) return "expired";
  if (
    entries.some(
      (candidate) => candidate.name !== entry.name && candidate.supersedes === entry.name,
    )
  ) {
    return "superseded";
  }
  const lastActive = Math.max(
    parseTimestamp(usage?.lastUsedAt) ?? Number.NEGATIVE_INFINITY,
    parseTimestamp(entry.createdAt) ?? Number.NEGATIVE_INFINITY,
  );
  if (
    Number.isFinite(lastActive) &&
    now.getTime() - lastActive > LIFECYCLE_STALE_AFTER_DAYS * DAY_MS
  ) {
    return "stale";
  }
  return undefined;
}
