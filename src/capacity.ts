/**
 * Shared index-usage math for the status widget and model-facing tool output.
 * One place computes usage, limit, percent and the ok / near / full level so
 * every surface reports the same numbers and warnings.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

export const NEAR_FULL_PERCENT = 90;

export type IndexCapacityLevel = "ok" | "near" | "full";

export interface IndexCapacity {
  readonly usage: number;
  readonly limit: number;
  readonly percent: number;
  readonly level: IndexCapacityLevel;
}

export function indexCapacity(usage: number, limit: number): IndexCapacity {
  const safeUsage = Number.isFinite(usage) && usage > 0 ? usage : 0;
  if (!Number.isFinite(limit) || limit <= 0) {
    return { usage: safeUsage, limit: 0, percent: 0, level: "ok" };
  }
  const percent = Math.min(100, Math.round((safeUsage / limit) * 100));
  const level: IndexCapacityLevel =
    percent >= 100 ? "full" : percent >= NEAR_FULL_PERCENT ? "near" : "ok";
  return { usage: safeUsage, limit, percent, level };
}

export function formatIndexCapacity(usage: number, limit: number): string {
  const capacity = indexCapacity(usage, limit);
  const details = [`${capacity.percent}%`];
  if (capacity.level === "full") {
    details.push("full; merge or delete entries first; /dual-mem audit lists candidates");
  } else if (capacity.level === "near") {
    details.push("near full; /dual-mem audit lists candidates");
  }
  const used = capacity.usage.toLocaleString("en-US");
  const max = capacity.limit.toLocaleString("en-US");
  return `${used} / ${max} characters (${details.join(", ")})`;
}
