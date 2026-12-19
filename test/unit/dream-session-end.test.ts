/**
 * Session-end dream scheduler: activity keys, persisted state, debounce,
 * minimum interval, failure retry and overlap handling.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DualMemConfig, resolveConfig } from "../../src/config.js";
import {
  computeSessionEndActivityKey,
  DREAM_SESSION_END_DEBOUNCE_MS,
  DREAM_SESSION_END_MIN_INTERVAL_MS,
  type SessionEndDreamRunInput,
  type SessionEndDreamRunResult,
  SessionEndDreamScheduler,
  SessionEndDreamStateStore,
} from "../../src/dream-session-end.js";

const roots: string[] = [];
const ctx = {} as ExtensionContext;

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
  vi.useRealTimers();
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-session-end-"));
  roots.push(root);
  return root;
}

function enabledConfig(dataDir: string): DualMemConfig {
  return resolveConfig({
    dataDir,
    dream: {
      model: { provider: "test", id: "dream-1" },
      sessionEnd: { enabled: true },
    },
  });
}

describe("session-end activity key", () => {
  it("changes when conversation capture IDs change", () => {
    const base = computeSessionEndActivityKey({ captureIds: ["capture-a", "capture-b"] });
    expect(computeSessionEndActivityKey({ captureIds: ["capture-b", "capture-a"] })).toBe(base);
    expect(computeSessionEndActivityKey({ captureIds: ["capture-a", "capture-c"] })).not.toBe(base);
  });
});

describe("session-end state store", () => {
  it("round-trips state and ignores corrupt files", async () => {
    const root = await makeRoot();
    const store = new SessionEndDreamStateStore(root);
    expect(await store.load("project")).toBeUndefined();
    await store.save("project", {
      version: 2,
      projectKey: "project",
      lastActivityKey: "key",
      lastAttemptAt: "2026-12-17T00:00:00.000Z",
    });
    expect(await store.load("project")).toEqual({
      version: 2,
      projectKey: "project",
      lastActivityKey: "key",
      lastAttemptAt: "2026-12-17T00:00:00.000Z",
    });
    const path = store.pathFor("project");
    await import("node:fs/promises").then(({ writeFile }) => writeFile(path, "{bad", "utf8"));
    expect(await store.load("project")).toBeUndefined();
  });
});

describe("session-end scheduler", () => {
  function makeScheduler(options: {
    dataDir: string;
    now?: () => Date;
    analyze?: () => Promise<{ activityKey: string }>;
    run?: (
      ctx: ExtensionContext,
      input: SessionEndDreamRunInput,
    ) => Promise<SessionEndDreamRunResult>;
    isBusy?: () => boolean;
    debounceMs?: number;
    minIntervalMs?: number;
    config?: () => DualMemConfig;
  }) {
    const store = new SessionEndDreamStateStore(options.dataDir);
    const runs: SessionEndDreamRunInput[] = [];
    const activity = "initial";
    const scheduler = new SessionEndDreamScheduler({
      store,
      getConfig: options.config ?? (() => enabledConfig(options.dataDir)),
      getProject: async () => ({ projectKey: "project", root: options.dataDir }),
      analyze:
        options.analyze ??
        (async () => ({
          activityKey: activity,
        })),
      isBusy: options.isBusy ?? (() => false),
      run:
        options.run ??
        (async (_ctx, input) => {
          runs.push(input);
          return { ok: true, reportPath: "report.md" };
        }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
      ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
    });
    return { store, scheduler, runs };
  }

  it("initializes the baseline on prepare and does not run without changes", async () => {
    const root = await makeRoot();
    let runs = 0;
    const { scheduler, store } = makeScheduler({
      dataDir: root,
      debounceMs: 10_000,
      run: async () => {
        runs += 1;
        return { ok: true };
      },
    });
    await scheduler.prepare(ctx);
    const state = await store.load("project");
    expect(state?.lastActivityKey).toBeDefined();
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toBe(0);
    expect((await store.load("project"))?.lastSuccessAt).toBeUndefined();
    scheduler.stop();
  });

  it("runs after activity changes and updates the baseline on success", async () => {
    const root = await makeRoot();
    let activity = "initial";
    const { scheduler, store, runs } = makeScheduler({
      dataDir: root,
      debounceMs: 10_000,
      analyze: async () => ({ activityKey: activity }),
      now: () => new Date("2026-12-17T12:00:00.000Z"),
    });
    await scheduler.prepare(ctx);
    activity = "changed";
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    expect(await store.load("project")).toMatchObject({
      lastSuccessAt: "2026-12-17T12:00:00.000Z",
      lastReportPath: "report.md",
      lastActivityKey: "changed",
    });
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    scheduler.stop();
  });

  it("enforces the minimum interval between attempts", async () => {
    const root = await makeRoot();
    let activity = "initial";
    let now = new Date(2026, 11, 17, 12, 0, 0);
    const { scheduler, store, runs } = makeScheduler({
      dataDir: root,
      debounceMs: 10_000,
      analyze: async () => ({ activityKey: activity }),
      now: () => now,
    });
    await scheduler.prepare(ctx);
    activity = "first";
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    activity = "second";
    now = new Date(now.getTime() + 60_000);
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    now = new Date(now.getTime() + DREAM_SESSION_END_MIN_INTERVAL_MS);
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(2);
    expect(await store.load("project")).toMatchObject({ lastActivityKey: "second" });
    scheduler.stop();
  });

  it("keeps the previous baseline on failure and retries the same activity after cooldown", async () => {
    const root = await makeRoot();
    let activity = "initial";
    let now = new Date(2026, 11, 17, 12, 0, 0);
    const { scheduler, store, runs } = makeScheduler({
      dataDir: root,
      debounceMs: 10_000,
      analyze: async () => ({ activityKey: activity }),
      now: () => now,
      run: async (_ctx, input) => {
        runs.push(input);
        if (runs.length === 1) return { ok: false, error: "provider failed" };
        return { ok: true };
      },
    });
    await scheduler.prepare(ctx);
    activity = "first";
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    expect(await store.load("project")).toMatchObject({
      lastError: "provider failed",
      lastActivityKey: "initial",
    });
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    now = new Date(now.getTime() + DREAM_SESSION_END_MIN_INTERVAL_MS);
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(2);
    expect(runs[1]?.previousError).toBe("provider failed");
    expect(await store.load("project")).toMatchObject({ lastActivityKey: "first" });
    expect((await store.load("project"))?.lastError).toBeUndefined();
    scheduler.stop();
  });

  it("skips blocked runs and retries when the lock is free", async () => {
    const root = await makeRoot();
    let activity = "initial";
    let busy = false;
    let overlap = true;
    const { scheduler, store, runs } = makeScheduler({
      dataDir: root,
      debounceMs: 10_000,
      analyze: async () => ({ activityKey: activity }),
      isBusy: () => busy,
      run: async (_ctx, input) => {
        runs.push(input);
        if (overlap) return { ok: false, overlap: true, error: "already running" };
        return { ok: true };
      },
    });
    await scheduler.prepare(ctx);
    activity = "changed";
    busy = true;
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(0);
    busy = false;
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    expect((await store.load("project"))?.lastAttemptAt).toBeUndefined();
    overlap = false;
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(2);
    expect((await store.load("project"))?.lastSuccessAt).toBeDefined();
    scheduler.stop();
  });

  it("debounces settled events and respects cancellation", async () => {
    const root = await makeRoot();
    let activity = "initial";
    const { scheduler, runs } = makeScheduler({
      dataDir: root,
      debounceMs: 20,
      analyze: async () => ({ activityKey: activity }),
    });
    await scheduler.prepare(ctx);
    activity = "changed";
    expect(DREAM_SESSION_END_DEBOUNCE_MS).toBe(30_000);
    scheduler.noteSettled(ctx);
    expect(runs).toHaveLength(0);
    const deadline = Date.now() + 5_000;
    while (runs.length === 0) {
      if (Date.now() >= deadline) throw new Error("timed out waiting for scheduler run");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(runs).toHaveLength(1);
    activity = "changed-again";
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runs).toHaveLength(1);
    scheduler.stop();
  });

  it("does nothing when disabled or when the model is missing", async () => {
    const root = await makeRoot();
    let runs = 0;
    const store = new SessionEndDreamStateStore(root);
    const scheduler = new SessionEndDreamScheduler({
      store,
      getConfig: () => resolveConfig({ dataDir: root }),
      getProject: async () => ({ projectKey: "project", root }),
      analyze: async () => ({ activityKey: "activity" }),
      isBusy: () => false,
      run: async () => {
        runs += 1;
        return { ok: true };
      },
      debounceMs: 1,
      minIntervalMs: 0,
    });
    await scheduler.prepare(ctx);
    scheduler.noteSettled(ctx);
    await scheduler.tick();
    expect(runs).toBe(0);
    scheduler.stop();
  });
  it("does not record a cancelled run as a failed attempt", async () => {
    const root = await makeRoot();
    let activity = "initial";
    let cancelled = true;
    const { scheduler, store, runs } = makeScheduler({
      dataDir: root,
      debounceMs: 10_000,
      analyze: async () => ({ activityKey: activity }),
      run: async (_ctx, input) => {
        runs.push(input);
        if (cancelled) return { ok: false, cancelled: true, error: "Dream cancelled." };
        return { ok: true };
      },
    });
    await scheduler.prepare(ctx);
    activity = "changed";
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    expect(await store.load("project")).toEqual({
      version: 2,
      projectKey: "project",
      lastActivityKey: "initial",
    });
    cancelled = false;
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(2);
    expect(await store.load("project")).toMatchObject({
      lastSuccessAt: expect.any(String),
      lastActivityKey: "changed",
    });
    scheduler.stop();
  });

  it("saves the pre-run activity baseline when captures arrive during the run", async () => {
    const root = await makeRoot();
    let activity = "initial";
    const { scheduler, store, runs } = makeScheduler({
      dataDir: root,
      debounceMs: 10_000,
      minIntervalMs: 0,
      analyze: async () => ({ activityKey: activity }),
      run: async (_ctx, input) => {
        runs.push(input);
        activity = "during-run";
        return { ok: true };
      },
    });
    await scheduler.prepare(ctx);
    activity = "first";
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    expect(await store.load("project")).toMatchObject({ lastActivityKey: "first" });
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(2);
    expect(await store.load("project")).toMatchObject({ lastActivityKey: "during-run" });
    scheduler.stop();
  });

  it("schedules a delayed retry when new activity arrives during cooldown", async () => {
    const root = await makeRoot();
    let activity = "initial";
    const { scheduler, store, runs } = makeScheduler({
      dataDir: root,
      debounceMs: 5,
      minIntervalMs: 80,
      analyze: async () => ({ activityKey: activity }),
    });
    await scheduler.prepare(ctx);
    activity = "first";
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    activity = "second";
    scheduler.noteSettled(ctx);
    scheduler.cancel();
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    const deadline = Date.now() + 2_000;
    let state = await store.load("project");
    while (runs.length < 2 || state?.lastActivityKey !== "second") {
      if (Date.now() >= deadline) throw new Error("timed out waiting for cooldown retry");
      await new Promise((resolve) => setTimeout(resolve, 5));
      state = await store.load("project");
    }
    expect(runs).toHaveLength(2);
    expect(await store.load("project")).toMatchObject({ lastActivityKey: "second" });
    scheduler.stop();
  });
});
