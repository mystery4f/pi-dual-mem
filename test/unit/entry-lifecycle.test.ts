/**
 * Entry lifecycle retirement rules (ADR-0111): expired, superseded and stale
 * entries retire only from injection.
 */
import { describe, expect, it } from "vitest";
import type { EntryRecord } from "../../src/entry-file.js";
import { LIFECYCLE_STALE_AFTER_DAYS, retiredReason } from "../../src/entry-lifecycle.js";

const NOW = new Date("2026-12-27T12:00:00.000Z");

function entry(overrides: Partial<EntryRecord> = {}): EntryRecord {
  return {
    name: "fact",
    type: "gotcha",
    createdAt: "2026-12-01T00:00:00.000Z",
    modifiedAt: "2026-12-01T00:00:00.000Z",
    body: "body",
    ...overrides,
  };
}

function daysBefore(now: Date, days: number): string {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1_000).toISOString();
}

describe("retiredReason", () => {
  it("retires an entry whose validUntil is before today UTC", () => {
    const expired = entry({ name: "old", validUntil: "2026-12-26" });
    expect(retiredReason([expired], expired, undefined, NOW)).toBe("expired");
    const current = entry({ name: "today", validUntil: "2026-12-27" });
    expect(retiredReason([current], current, undefined, NOW)).toBeUndefined();
  });

  it("retires an entry superseded by another same-library entry", () => {
    const old = entry({ name: "old" });
    const replacement = entry({ name: "new", supersedes: "old" });
    expect(retiredReason([old, replacement], old, undefined, NOW)).toBe("superseded");
    expect(retiredReason([old, replacement], replacement, undefined, NOW)).toBeUndefined();
    expect(retiredReason([old], old, undefined, NOW)).toBeUndefined();
  });

  it("gives expired precedence over superseded and stale", () => {
    const old = entry({
      name: "old",
      validUntil: "2026-01-01",
      createdAt: "2020-01-01T00:00:00.000Z",
    });
    const replacement = entry({ name: "new", supersedes: "old" });
    expect(retiredReason([old, replacement], old, undefined, NOW)).toBe("expired");
  });

  it("retires an entry stale after the configured days without activity", () => {
    expect(LIFECYCLE_STALE_AFTER_DAYS).toBe(180);
    const stale = entry({ createdAt: daysBefore(NOW, 181) });
    expect(retiredReason([stale], stale, undefined, NOW)).toBe("stale");
    const onThreshold = entry({ createdAt: daysBefore(NOW, 180) });
    expect(retiredReason([onThreshold], onThreshold, undefined, NOW)).toBeUndefined();
  });

  it("uses the latest of createdAt and usage lastUsedAt as last activity", () => {
    const oldCreated = entry({ createdAt: daysBefore(NOW, 400) });
    const recentUsage = {
      injections: 1,
      reads: 2,
      lists: 1,
      lastUsedAt: daysBefore(NOW, 10),
    };
    expect(retiredReason([oldCreated], oldCreated, recentUsage, NOW)).toBeUndefined();

    const recentCreated = entry({ createdAt: daysBefore(NOW, 10) });
    const oldUsage = {
      injections: 1,
      reads: 2,
      lists: 1,
      lastUsedAt: daysBefore(NOW, 400),
    };
    expect(retiredReason([recentCreated], recentCreated, oldUsage, NOW)).toBeUndefined();

    const bothOld = entry({ createdAt: daysBefore(NOW, 400) });
    expect(retiredReason([bothOld], bothOld, oldUsage, NOW)).toBe("stale");
  });

  it("does not retire an entry with no usable timestamp", () => {
    const timeless = entry({ createdAt: undefined, modifiedAt: undefined });
    expect(retiredReason([timeless], timeless, undefined, NOW)).toBeUndefined();
  });
});
