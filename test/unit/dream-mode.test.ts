/**
 * Light session-end dream mode helpers, dispatch routing, per-mode daily budget,
 * handoff mode and rerun coalescing.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../../src/config.js";
import { DreamRerunRequestStore } from "../../src/dream-activity.js";
import { planPendingTrigger } from "../../src/dream-dispatch.js";
import { buildDreamHandoff } from "../../src/dream-journal.js";
import {
  dreamModeStorageKey,
  dreamModeStorageLabel,
  parseDreamRunMode,
} from "../../src/dream-mode.js";
import { countDailyModelCalls, type DreamRunRecord } from "../../src/dream-run-records.js";
import { DreamManualRequestStore } from "../../src/dream-state.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function manual(mode?: "full" | "light") {
  return {
    version: 1 as const,
    projectKey: "project",
    requestId: "request",
    requestedAt: "2026-12-20T12:00:00.000Z",
    sessionId: "session",
    ...(mode === undefined ? {} : { mode }),
  };
}

function nightlyState() {
  return {
    version: 1 as const,
    projectKey: "project",
    nextRunAt: "2026-12-20T03:00:00.000Z",
    nextRunKind: "nightly" as const,
    failureCount: 0,
    skipped: [],
  };
}

describe("dream run modes", () => {
  it("parses modes strictly and separates per-mode storage keys", () => {
    expect(parseDreamRunMode("light")).toBe("light");
    expect(parseDreamRunMode("full")).toBe("full");
    expect(parseDreamRunMode("LIGHT")).toBeUndefined();
    expect(dreamModeStorageKey("project", "full")).toBe("project");
    expect(dreamModeStorageKey("project", "light")).toBe("project::light");
    expect(dreamModeStorageLabel("project")).toBe("project");
    expect(dreamModeStorageLabel("project::light")).toBe("project (light)");
  });

  it("routes manual, session-end and nightly triggers to the right mode", () => {
    const config = resolveConfig({
      dream: {
        model: { provider: "test", id: "dream" },
        sessionEnd: { enabled: true },
        nightly: { enabled: true },
      },
    });
    const now = new Date("2026-12-20T12:00:00.000Z");
    const base = {
      marker: undefined,
      sessionEndState: undefined,
      nightlyState: undefined,
      config,
      now,
      runtimeBusy: false,
    };
    expect(planPendingTrigger({ ...base, manual: manual("light"), rerun: undefined }).mode).toBe(
      "light",
    );
    expect(planPendingTrigger({ ...base, manual: manual(), rerun: undefined }).mode).toBe("full");
    expect(planPendingTrigger({ ...base, manual: undefined, rerun: undefined }).mode).toBe("full");
    const marker = {
      version: 1 as const,
      projectKey: "project",
      revision: 1,
      lastSettleAt: now.toISOString(),
      lastSettleSessionId: "session",
      activityKey: "changed",
      captureCount: 1,
      observedAtMs: now.getTime() - 120_000,
      updatedAt: now.toISOString(),
    };
    expect(
      planPendingTrigger({
        ...base,
        manual: undefined,
        rerun: {
          version: 1,
          projectKey: "project",
          requestId: "r",
          requestedAt: now.toISOString(),
          sessionId: "session",
          reasons: ["session-end"],
          mode: "light",
        },
        marker,
      }),
    ).toMatchObject({ action: "run", reasons: ["session-end"], mode: "light" });
    expect(
      planPendingTrigger({
        ...base,
        manual: undefined,
        rerun: {
          version: 1,
          projectKey: "project",
          requestId: "stored-full",
          requestedAt: now.toISOString(),
          sessionId: "session",
          reasons: ["session-end"],
          mode: "full",
        },
        marker,
      }),
    ).toMatchObject({ action: "run", reasons: ["session-end"], mode: "full" });
    expect(
      planPendingTrigger({
        ...base,
        manual: undefined,
        rerun: {
          version: 1,
          projectKey: "project",
          requestId: "legacy",
          requestedAt: now.toISOString(),
          sessionId: "session",
          reasons: ["session-end"],
        },
        marker,
      }),
    ).toMatchObject({ action: "run", reasons: ["session-end"], mode: "full" });
    expect(
      planPendingTrigger({
        ...base,
        manual: manual(),
        rerun: undefined,
        marker,
      }),
    ).toMatchObject({ action: "run", reasons: ["manual", "session-end"], mode: "full" });
    expect(
      planPendingTrigger({
        ...base,
        manual: manual("light"),
        rerun: undefined,
        nightlyState: nightlyState(),
      }),
    ).toMatchObject({ action: "run", reasons: ["manual", "nightly"], mode: "full" });
  });

  it("coalesces rerun modes and upgrades to full when nightly joins session-end", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-mode-rerun-"));
    roots.push(root);
    const store = new DreamRerunRequestStore(root);
    const light = await store.enqueue({
      projectKey: "project",
      sessionId: "session",
      reason: "session-end",
      mode: "light",
    });
    expect(light.mode).toBe("light");
    const merged = await store.enqueue({
      projectKey: "project",
      sessionId: "session",
      reason: "nightly",
      mode: "full",
    });
    expect(merged).toMatchObject({ reasons: ["nightly", "session-end"], mode: "full" });
  });

  it("round-trips manual request modes and rejects malformed ones", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-mode-manual-"));
    roots.push(root);
    const store = new DreamManualRequestStore(root);
    await store.enqueue({ projectKey: "project", sessionId: "session", mode: "light" });
    expect(await store.take("project")).toMatchObject({ mode: "light" });
  });

  it("counts the daily budget per mode and treats legacy records as full", () => {
    const today = new Date("2026-12-20T12:00:00.000Z");
    const base: DreamRunRecord = {
      version: 1,
      at: "2026-12-20T10:00:00.000Z",
      projectKey: "project",
      outcome: "completed",
      modelCalls: 2,
    };
    const records: DreamRunRecord[] = [
      base,
      { ...base, at: "2026-12-20T11:00:00.000Z", mode: "full", modelCalls: 3 },
      { ...base, at: "2026-12-20T11:30:00.000Z", mode: "light", modelCalls: 4 },
    ];
    expect(countDailyModelCalls(records, "project", today)).toBe(5);
    expect(countDailyModelCalls(records, "project", today, "full")).toBe(5);
    expect(countDailyModelCalls(records, "project", today, "light")).toBe(4);
  });

  it("marks the run mode in the journal handoff and omits it for legacy journals", () => {
    const journal = {
      version: 1 as const,
      projectKey: "project",
      updatedAt: "2026-12-20T12:00:00.000Z",
      lastRun: {
        at: "2026-12-20T12:00:00.000Z",
        outcome: "completed" as const,
        model: "test/model",
        rounds: 1,
        scanned: 1,
        outsideWindow: 0,
        queued: 0,
        duplicates: 0,
        refusedCollision: 0,
        quarantined: 0,
        skipped: 0,
      },
    };
    expect(buildDreamHandoff(journal, {})?.includes("Mode:")).toBe(false);
    const light = buildDreamHandoff(
      { ...journal, lastRun: { ...journal.lastRun, mode: "light" as const } },
      {},
    );
    expect(light).toContain("Mode: light.");
    const full = buildDreamHandoff(
      { ...journal, lastRun: { ...journal.lastRun, mode: "full" as const } },
      {},
    );
    expect(full).toContain("Mode: full.");
    expect(buildDreamHandoff(journal, { mode: "full" })).toContain("Mode: full.");
  });
});
