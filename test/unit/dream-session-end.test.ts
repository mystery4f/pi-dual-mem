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
import { DreamProjectActivityStore, DreamRerunRequestStore } from "../../src/dream-activity.js";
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

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (await predicate()) return;
  throw new Error("timed out waiting for condition");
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
    activityStore?: DreamProjectActivityStore;
    rerunStore?: DreamRerunRequestStore;
    onTrigger?: () => void;
    pollMs?: number;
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
      ...(options.activityStore === undefined ? {} : { activityStore: options.activityStore }),
      ...(options.rerunStore === undefined ? {} : { rerunStore: options.rerunStore }),
      ...(options.onTrigger === undefined ? {} : { onTrigger: options.onTrigger }),
      ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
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

  it("backs off idle polling, caches config per scheduler, and triggers only on changes", async () => {
    const root = await makeRoot();
    const activityStore = new DreamProjectActivityStore(root);
    const rerunStore = new DreamRerunRequestStore(root);
    let loads = 0;
    const originalLoad = activityStore.load.bind(activityStore);
    vi.spyOn(activityStore, "load").mockImplementation(async (projectKey) => {
      loads += 1;
      return originalLoad(projectKey);
    });
    let configReads = 0;
    let triggers = 0;
    const { scheduler } = makeScheduler({
      dataDir: root,
      activityStore,
      rerunStore,
      pollMs: 1,
      debounceMs: 5,
      onTrigger: () => {
        triggers += 1;
      },
      config: () => {
        configReads += 1;
        return enabledConfig(root);
      },
    });
    await scheduler.prepare(ctx);
    await new Promise((resolve) => setTimeout(resolve, 30));
    triggers = 0;
    const beforeIdle = loads;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(triggers).toBe(0);
    expect(loads - beforeIdle).toBeGreaterThanOrEqual(1);
    expect(loads - beforeIdle).toBeLessThan(20);
    expect(configReads).toBe(1);

    await activityStore.recordSettled({
      projectKey: "project",
      sessionId: "session-a",
      activityKey: "changed",
      captureCount: 1,
    });
    await waitUntil(async () => (await rerunStore.load("project")) !== undefined);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(triggers).toBe(1);
    expect(configReads).toBe(1);
    scheduler.stop();
    await scheduler.drain();
  });

  it("reschedules polling after a thrown tick and overlapping ticks", async () => {
    const root = await makeRoot();
    const activityStore = new DreamProjectActivityStore(root);
    let loads = 0;
    let failNext = false;
    let holdNext = false;
    let release: (() => void) | undefined;
    const originalLoad = activityStore.load.bind(activityStore);
    vi.spyOn(activityStore, "load").mockImplementation(async (projectKey) => {
      loads += 1;
      if (failNext) {
        failNext = false;
        throw new Error("disk unavailable");
      }
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return originalLoad(projectKey);
    });
    const store = new SessionEndDreamStateStore(root);
    const scheduler = new SessionEndDreamScheduler({
      store,
      getConfig: () => enabledConfig(root),
      getProject: async () => ({ projectKey: "project", root }),
      analyze: async () => ({ activityKey: "baseline" }),
      isBusy: () => false,
      run: async () => ({ ok: true }),
      activityStore,
      rerunStore: new DreamRerunRequestStore(root),
      pollMs: 5,
      debounceMs: 5,
    });
    await scheduler.prepare(ctx);
    const beforeFail = loads;
    failNext = true;
    await waitUntil(() => loads >= beforeFail + 2, 1_000);

    holdNext = true;
    const first = scheduler.tick();
    const second = scheduler.tick();
    await waitUntil(() => release !== undefined, 500);
    release?.();
    await Promise.all([first, second]);
    const afterOverlap = loads;
    await waitUntil(() => loads > afterOverlap, 500);
    scheduler.stop();
    await scheduler.drain();
  });

  it("re-arms the poll on repeated prepare and after cancel", async () => {
    const root = await makeRoot();
    const activityStore = new DreamProjectActivityStore(root);
    let loads = 0;
    vi.spyOn(activityStore, "load").mockImplementation(async () => {
      loads += 1;
      return undefined;
    });
    const { scheduler } = makeScheduler({
      dataDir: root,
      activityStore,
      rerunStore: new DreamRerunRequestStore(root),
      pollMs: 5,
      debounceMs: 5,
    });
    await scheduler.prepare(ctx);
    const beforeCancel = loads;
    scheduler.cancel();
    await waitUntil(() => loads >= beforeCancel + 2, 500);
    const beforePrepare = loads;
    await scheduler.prepare(ctx);
    await waitUntil(() => loads >= beforePrepare + 2, 500);
    scheduler.stop();
    await scheduler.drain();
  });

  it("re-arms when session-end is enabled or the model appears at runtime", async () => {
    const root = await makeRoot();
    let config = resolveConfig({ dataDir: root });
    let activity = "initial";
    const first = makeScheduler({
      dataDir: root,
      debounceMs: 5,
      minIntervalMs: 0,
      config: () => config,
      analyze: async () => ({ activityKey: activity }),
    });
    await first.scheduler.prepare(ctx);
    config = enabledConfig(root);
    await first.scheduler.refreshConfig();
    activity = "changed";
    first.scheduler.noteSettled(ctx);
    first.scheduler.cancel();
    await first.scheduler.tick();
    expect(first.runs).toHaveLength(1);
    first.scheduler.stop();

    const root2 = await makeRoot();
    let config2 = enabledConfig(root2);
    let activity2 = "initial";
    const second = makeScheduler({
      dataDir: root2,
      debounceMs: 5,
      minIntervalMs: 0,
      config: () => config2,
      analyze: async () => ({ activityKey: activity2 }),
    });
    await second.scheduler.prepare(ctx);
    config2 = resolveConfig({ dataDir: root2 });
    await second.scheduler.refreshConfig();
    activity2 = "changed";
    config2 = enabledConfig(root2);
    second.scheduler.noteSettled(ctx);
    second.scheduler.cancel();
    await second.scheduler.tick();
    expect(second.runs).toHaveLength(1);
    second.scheduler.stop();
  });
});
