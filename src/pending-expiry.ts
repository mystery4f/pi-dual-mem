/**
 * Pending lifecycle helpers: expiry is derived from createdAt + pending.expireDays
 * and expired pending items are projected as system-withdrawn on read, with no
 * write and no rejection feedback.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { DEFAULT_PENDING_EXPIRE_DAYS } from "./config-defaults.js";
import type { ReviewItem } from "./review-store.js";

export const MS_PER_DAY = 86_400_000;

export interface PendingExpiryOptions {
  readonly expireDays?: number;
  readonly nowMs?: number;
}

/** Normalize a configured expireDays value to a positive whole number of days. */
export function pendingExpireDays(value: number | undefined): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 1) return Math.floor(value);
  return DEFAULT_PENDING_EXPIRE_DAYS;
}

/** Timestamp at which a pending item created at `createdAt` expires, if parseable. */
export function pendingExpiryTime(createdAt: string, expireDays: number): number | undefined {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return undefined;
  return created + expireDays * MS_PER_DAY;
}

/** True when a pending item has reached its derived expiry time. */
export function isPendingExpired(createdAt: string, expireDays: number, nowMs: number): boolean {
  const expiresAt = pendingExpiryTime(createdAt, expireDays);
  return expiresAt !== undefined && nowMs >= expiresAt;
}

/**
 * Project one review item: a pending item past its derived expiry time reads as
 * withdrawn by the system with reason expired. Decided items are returned
 * untouched, so history records never change.
 */
export function expireReviewItem(item: ReviewItem, options: PendingExpiryOptions = {}): ReviewItem {
  if (item.status !== "pending") return item;
  const expireDays = pendingExpireDays(options.expireDays);
  const nowMs = options.nowMs ?? Date.now();
  const expiresAt = pendingExpiryTime(item.createdAt, expireDays);
  if (expiresAt === undefined || nowMs < expiresAt) return item;
  const at = new Date(expiresAt).toISOString();
  return {
    ...item,
    status: "withdrawn",
    updatedAt: at,
    revision: `${at}:withdrawn`,
    decision: {
      outcome: "withdrawn",
      reason: "expired",
      at,
      by: "system",
    },
  };
}

/** Whole days elapsed since `createdAt`, floored at zero. */
export function ageDays(createdAt: string | undefined, nowMs: number): number | undefined {
  if (createdAt === undefined) return undefined;
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return undefined;
  return Math.max(0, Math.floor((nowMs - created) / MS_PER_DAY));
}

/** Whole days of the oldest parseable timestamp, or undefined when none parse. */
export function oldestPendingDays(
  createdAts: readonly (string | undefined)[],
  nowMs: number,
): number | undefined {
  let oldest = Number.POSITIVE_INFINITY;
  for (const createdAt of createdAts) {
    if (createdAt === undefined) continue;
    const created = Date.parse(createdAt);
    if (!Number.isFinite(created)) continue;
    if (created < oldest) oldest = created;
  }
  if (!Number.isFinite(oldest)) return undefined;
  return Math.max(0, Math.floor((nowMs - oldest) / MS_PER_DAY));
}

/** Compact label shared by the status bar and the pending panel title. */
export function formatOldestPending(days: number): string {
  return `oldest ${days}d`;
}
