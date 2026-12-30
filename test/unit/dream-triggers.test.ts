/**
 * Unit coverage for shared project activity markers, coalesced rerun requests,
 * and scheduler dispatch mode.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../../src/config.js";
import { DreamProjectActivityStore, DreamRerunRequestStore } from "../../src/dream-activity.js";
import { DreamCoordinatorStore } from "../../src/dream-coordinator.js";
import {
  initialNightlyState,
  NightlyDreamScheduler,
  NightlyScheduleStore,
} from "../../src/dream-nightly.js";
import type { DreamLockedInput, DreamLockedResult, DreamRuntime } from "../../src/dream-runtime.js";
import {
  SessionEndDreamScheduler,
  SessionEndDreamStateStore,
} from "../../src/dream-session-end.js";
import { DreamManualRequestStore, DreamProjectStateStore } from "../../src/dream-state.js";
import {
  createDreamTriggers,
  createLeaderGate,
  type DreamTriggerDeps,
} from "../../src/dream-triggers.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.map((root) =>
      rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    ),
  );
  roots.length = 0;
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-triggers-"));
  roots.push(root);
  return root;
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
  throw new Error("timed out waiting for condition");
}
interface TriggerFixtureOptions {
  readonly dataDir?: string;
  readonly config?: () => ReturnType<typeof resolveConfig>;
  readonly startLocked?: (
    ctx: ExtensionContext,
    input: DreamLockedInput,
  ) => ReturnType<DreamRuntime["startLocked"]>;
  readonly gate?: DreamTriggerDeps["gate"];
  readonly sessionDomains?: () => readonly string[] | undefined;
  readonly coordinatorRetryMs?: number;
  readonly sessionEndPollMs?: number;
  readonly nightlyPollMs?: number;
  readonly now?: () => Date;
}

function triggerFixture(root: string, options: TriggerFixtureOptions = {}) {
  const dataDir = options.dataDir ?? root;
  const defaultConfig = resolveConfig({
    dataDir,
    project: { key: "project" },
    dream: { model: { provider: "test", id: "dream-1" } },
  });
  const config = () => options.config?.() ?? defaultConfig;
  const coordinatorStore = new DreamCoordinatorStore(dataDir);
  const projectStateStore = new DreamProjectStateStore(dataDir);
  const manualRequestStore = new DreamManualRequestStore(dataDir);
  const nightlyStore = new NightlyScheduleStore(dataDir);
  const sessionEndStore = new SessionEndDreamStateStore(dataDir);
  const activityStore = new DreamProjectActivityStore(dataDir);
  const rerunStore = new DreamRerunRequestStore(dataDir);
  const starts: DreamLockedInput[] = [];
  const background: Promise<unknown>[] = [];
  const runtime = {
    isRunning: () => false,
    startLocked: (ctx: ExtensionContext, input: DreamLockedInput) => {
      starts.push(input);
      return options.startLocked === undefined
        ? ({ started: true, promise: Promise.resolve({ ok: true }) } as ReturnType<
            DreamRuntime["startLocked"]
          >)
        : options.startLocked(ctx, input);
    },
    runLocked: async () => ({ ok: true }),
    enqueueHeartbeat: () => undefined,
    interruptActive: () => undefined,
    stop: async () => undefined,
    open: async () => {
      throw new Error("runtime.open is not used in trigger unit tests");
    },
  } as unknown as DreamRuntime;
  const sharedState = { load: async () => undefined } as unknown as DreamTriggerDeps["sharedState"];
  let triggers: ReturnType<typeof createDreamTriggers> | undefined;
  const gate = options.gate ?? createLeaderGate(() => triggers?.coordinator());
  const created = createDreamTriggers({
    gate,
    runtime,
    sharedState,
    coordinatorStore,
    projectStateStore,
    manualRequestStore,
    nightlyStore,
    sessionEndStore,
    activityStore,
    rerunStore,
    agentDir: join(root, "agent"),
    ensureConfig: config,
    sessionDomains: options.sessionDomains ?? (() => undefined),
    resolveCurrentProject: async (ctx) => ({
      projectKey: config().projectKey ?? "project",
      root: ctx.cwd,
    }),
    readNightlyStats: async () => ({
      fingerprint: "fp",
      entryCount: 1,
      captureCount: 0,
      inputChars: 0,
    }),
    readSessionEndActivity: async () => ({ activityKey: "baseline", captureCount: 0 }),
    readSessionEndSignal: async () => ({ hasHint: true, scanned: 1 }),
    trackBackground: (promise) => {
      background.push(promise);
    },
    ...(options.now === undefined ? {} : { now: options.now }),
    coordinatorRetryMs: options.coordinatorRetryMs ?? 10,
    coordinatorHeartbeatMs: 60_000,
    sessionEndPollMs: options.sessionEndPollMs ?? 60_000,
    nightlyPollMs: options.nightlyPollMs ?? 60_000,
  });
  triggers = created;
  return {
    triggers: created,
    starts,
    coordinatorStore,
    projectStateStore,
    manualRequestStore,
    nightlyStore,
    sessionEndStore,
    activityStore,
    rerunStore,
    awaitBackground: async () => {
      while (background.length > 0) {
        const pending = background.splice(0);
        await Promise.allSettled(pending);
      }
    },
  };
}

function triggerCtx(root: string, sessionId = "session-trigger"): ExtensionContext {
  return {
    cwd: root,
    sessionManager: { getSessionId: () => sessionId },
    ui: { notify: () => undefined },
  } as unknown as ExtensionContext;
}
describe("shared dream activity marker", () => {
  it("bumps revision, records settle summary, and ignores corrupt files", async () => {
    const root = await makeRoot();
    const store = new DreamProjectActivityStore(root);
    const first = await store.recordSettled({
      projectKey: "project",
      sessionId: "session-a",
      activityKey: "key-a",
      captureCount: 2,
      now: () => new Date("2026-12-17T00:00:00.000Z"),
      observedAtMs: 100,
    });
    expect(first).toMatchObject({
      version: 1,
      projectKey: "project",
      revision: 1,
      lastSettleAt: "2026-12-17T00:00:00.000Z",
      lastSettleSessionId: "session-a",
      activityKey: "key-a",
      captureCount: 2,
      observedAtMs: 100,
    });
    const second = await store.recordSettled({
      projectKey: "project",
      sessionId: "session-b",
      activityKey: "key-b",
      captureCount: 3,
      now: () => new Date("2026-12-17T00:01:00.000Z"),
      observedAtMs: 200,
    });
    expect(second).toMatchObject({
      revision: 2,
      lastSettleSessionId: "session-b",
      activityKey: "key-b",
      captureCount: 3,
      observedAtMs: 200,
    });
    await writeFile(store.pathFor("project"), "{bad", "utf8");
    expect(await store.load("project")).toBeUndefined();
  });
});

describe("coalesced rerun request store", () => {
  it("merges reasons into one request, restores without losing them, and takes at most once", async () => {
    const root = await makeRoot();
    const store = new DreamRerunRequestStore(root);
    const first = await store.enqueue({
      projectKey: "project",
      sessionId: "session-a",
      reason: "nightly",
      scheduledFor: "2026-12-17T03:00:00.000Z",
    });
    const merged = await store.enqueue({
      projectKey: "project",
      sessionId: "session-b",
      reason: "session-end",
    });
    expect(merged.requestId).toBe(first.requestId);
    expect(merged.reasons).toEqual(["nightly", "session-end"]);
    expect(merged.scheduledFor).toBe("2026-12-17T03:00:00.000Z");

    const taken = await store.take("project");
    expect(taken?.reasons).toEqual(["nightly", "session-end"]);
    expect(await store.take("project")).toBeUndefined();

    if (taken !== undefined) {
      await store.restore(taken);
      await store.enqueue({
        projectKey: "project",
        sessionId: "session-c",
        reason: "session-end",
      });
      expect((await store.take("project"))?.reasons).toEqual(["nightly", "session-end"]);
    }
  });
});

describe("trigger lifecycle regressions", () => {
  it("loads activity markers only for the requested project", async () => {
    const root = await makeRoot();
    const store = new DreamProjectActivityStore(root);
    await store.recordSettled({
      projectKey: "project-a",
      sessionId: "session-a",
      activityKey: "key-a",
      captureCount: 1,
      observedAtMs: 100,
    });
    await store.recordSettled({
      projectKey: "project-b",
      sessionId: "session-b",
      activityKey: "key-b",
      captureCount: 2,
      observedAtMs: 200,
    });
    expect((await store.load("project-a"))?.activityKey).toBe("key-a");
  });

  it("does not start a queued manual request after shutdown begins", async () => {
    const root = await makeRoot();
    const fixture = triggerFixture(root);
    await fixture.manualRequestStore.merge({
      projectKey: "project",
      sessionId: "queued-session",
      request: "queued request",
    });
    await fixture.triggers.stopSchedulersAndDrain();
    await fixture.triggers.startManualDream(triggerCtx(root));
    expect(fixture.starts).toHaveLength(0);
    expect((await fixture.manualRequestStore.load("project"))?.request).toBe("queued request");
  });

  it("does not spin immediately when this session's runtime is already running", async () => {
    const root = await makeRoot();
    const results: DreamLockedResult[] = [
      { ok: false, overlap: true, overlapReason: "running", error: "running" },
      { ok: true },
    ];
    const fixture = triggerFixture(root, {
      startLocked: () =>
        ({
          started: true,
          promise: Promise.resolve(results.shift() ?? { ok: true }),
        }) as unknown as ReturnType<DreamRuntime["startLocked"]>,
    });
    const ctx = triggerCtx(root);
    const coordinator = await fixture.triggers.ensureCoordinator(ctx, "project");
    await fixture.manualRequestStore.merge({
      projectKey: "project",
      sessionId: "queued-session",
      domains: ["old"],
      previousError: "old error",
      request: "queued request",
    });
    await coordinator.start();
    await waitUntil(async () => (await fixture.manualRequestStore.load("project")) !== undefined);
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(fixture.starts).toHaveLength(1);
    await fixture.triggers.stopSchedulersAndDrain();
  });

  it("retries after a bounded delay when the dream lock is held elsewhere", async () => {
    const root = await makeRoot();
    const results: DreamLockedResult[] = [
      { ok: false, overlap: true, overlapReason: "lock", error: "locked" },
      { ok: true },
    ];
    const fixture = triggerFixture(root, {
      startLocked: () =>
        ({
          started: true,
          promise: Promise.resolve(results.shift() ?? { ok: true }),
        }) as unknown as ReturnType<DreamRuntime["startLocked"]>,
    });
    const ctx = triggerCtx(root);
    const coordinator = await fixture.triggers.ensureCoordinator(ctx, "project");
    await fixture.manualRequestStore.merge({
      projectKey: "project",
      sessionId: "queued-session",
      request: "queued request",
    });
    await coordinator.start();
    await waitUntil(() => fixture.starts.length >= 2, 2_500);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(fixture.starts).toHaveLength(2);
    await fixture.triggers.stopSchedulersAndDrain();
  });

  it("merges queued manual fields on manual start and consumes the queue after success", async () => {
    const root = await makeRoot();
    const fixture = triggerFixture(root);
    const ctx = triggerCtx(root);
    // Drain the coordinator's first dispatch before queueing, so startManualDream's
    // claim is the one that merges these fields (no scheduled-poll race).
    const coordinator = await fixture.triggers.ensureCoordinator(ctx, "project");
    expect(await coordinator.start()).toBe(true);
    await fixture.awaitBackground();
    expect(coordinator.isLeader()).toBe(true);
    await fixture.manualRequestStore.merge({
      projectKey: "project",
      sessionId: "queued-session",
      domains: ["old"],
      previousError: "old error",
      request: "old request",
    });
    await fixture.triggers.startManualDream(ctx, {
      previousError: "new error",
      request: "new request",
    });
    await fixture.awaitBackground();
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.starts[0]).toMatchObject({
      previousError: "new error",
      request: "new request",
    });
    expect(fixture.starts[0]?.sessionDomains).toContain("old");
    expect(await fixture.manualRequestStore.load("project")).toBeUndefined();
    await fixture.triggers.stopSchedulersAndDrain();
    await fixture.triggers.stopCoordinator();
  });

  it("merges restored manual requests with an existing queued request", async () => {
    const root = await makeRoot();
    const store = new DreamManualRequestStore(root);
    await store.merge({
      projectKey: "project",
      sessionId: "first-session",
      domains: ["old"],
      previousError: "old error",
      request: "old request",
      now: () => new Date("2026-12-17T00:00:00.000Z"),
    });
    await store.restore({
      version: 1,
      projectKey: "project",
      requestId: "restored-id",
      requestedAt: "2026-12-17T00:00:01.000Z",
      sessionId: "restored-session",
      domains: ["new"],
      previousError: "restored error",
      request: "restored request",
    });
    const merged = await store.load("project");
    expect(merged).toMatchObject({
      previousError: "restored error",
      request: "restored request",
      sessionId: "restored-session",
    });
    expect(merged?.domains).toEqual(expect.arrayContaining(["old", "new"]));
  });

  it("keeps a newer queued request when an older one is restored", async () => {
    const root = await makeRoot();
    const store = new DreamManualRequestStore(root);
    await store.merge({
      projectKey: "project",
      sessionId: "newer-session",
      previousError: "newer error",
      request: "newer request",
      now: () => new Date("2026-12-17T00:00:05.000Z"),
    });
    await store.restore({
      version: 1,
      projectKey: "project",
      requestId: "older-id",
      requestedAt: "2026-12-17T00:00:01.000Z",
      sessionId: "older-session",
      domains: ["older"],
      previousError: "older error",
      request: "older request",
    });
    const merged = await store.load("project");
    expect(merged).toMatchObject({
      sessionId: "newer-session",
      previousError: "newer error",
      request: "newer request",
    });
    expect(merged?.domains).toEqual(expect.arrayContaining(["older"]));
  });

  it("restores a claimed manual request when the started dream overlaps", async () => {
    const root = await makeRoot();
    const fixture = triggerFixture(root, {
      startLocked: () =>
        ({
          started: true,
          promise: Promise.resolve({
            ok: false,
            overlap: true,
            overlapReason: "running",
            error: "running",
          }),
        }) as unknown as ReturnType<DreamRuntime["startLocked"]>,
    });
    const ctx = triggerCtx(root);
    const coordinator = await fixture.triggers.ensureCoordinator(ctx, "project");
    expect(await coordinator.start()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await fixture.manualRequestStore.merge({
      projectKey: "project",
      sessionId: "queued-session",
      request: "queued request",
    });
    await fixture.triggers.startManualDream(ctx);
    await waitUntil(async () => (await fixture.manualRequestStore.load("project")) !== undefined);
    expect((await fixture.manualRequestStore.load("project"))?.request).toBe("queued request");
    await fixture.triggers.stopSchedulersAndDrain();
    await fixture.triggers.stopCoordinator();
  });
  it("replaces the coordinator and reacquires the lease when dataDir or project key changes", async () => {
    const rootA = await makeRoot();
    const rootB = await makeRoot();
    let activeConfig = resolveConfig({
      dataDir: rootA,
      project: { key: "project-a" },
      dream: { model: { provider: "test", id: "dream-1" } },
    });
    const fixture = triggerFixture(rootA, {
      dataDir: rootA,
      config: () => activeConfig,
    });
    const ctx = triggerCtx(rootA);
    const first = await fixture.triggers.ensureCoordinator(ctx, "project-a");
    expect(await first.start()).toBe(true);
    expect(fixture.triggers.gate.holdsLease("project-a")).toBe(true);
    expect(await new DreamCoordinatorStore(rootA).load("project-a")).toBeDefined();

    activeConfig = resolveConfig({
      dataDir: rootB,
      project: { key: "project-b" },
      dream: { model: { provider: "test", id: "dream-1" } },
    });
    fixture.coordinatorStore.configure(rootB);
    await fixture.triggers.onConfigChanged();
    expect(fixture.triggers.coordinatorProjectKey()).toBe("project-b");
    expect(fixture.triggers.coordinator()?.projectKey).toBe("project-b");
    expect(fixture.triggers.gate.holdsLease("project-b")).toBe(true);
    expect(fixture.triggers.gate.holdsLease("project-a")).toBe(false);
    expect(await new DreamCoordinatorStore(rootA).load("project-a")).toBeUndefined();
    expect(await new DreamCoordinatorStore(rootB).load("project-b")).toBeDefined();
    await fixture.triggers.stopSchedulersAndDrain();
    await fixture.triggers.stopCoordinator();
  });
});

describe("scheduler dispatch mode", () => {
  it("session-end records one coalesced rerun request after the shared quiet window instead of running", async () => {
    const root = await makeRoot();
    const activityStore = new DreamProjectActivityStore(root);
    const rerunStore = new DreamRerunRequestStore(root);
    const store = new SessionEndDreamStateStore(root);
    const ctx = {} as ExtensionContext;
    const scheduler = new SessionEndDreamScheduler({
      store,
      getConfig: () =>
        resolveConfig({
          dataDir: root,
          dream: { model: { provider: "test", id: "dream-1" }, sessionEnd: { enabled: true } },
        }),
      getProject: async () => ({ projectKey: "project", root }),
      analyze: async () => ({ activityKey: "baseline" }),
      activityStore,
      rerunStore,
      debounceMs: 25,
      minIntervalMs: 0,
      pollMs: 5,
      now: () => new Date("2026-12-17T12:00:00.000Z"),
    });
    await scheduler.prepare(ctx);
    await activityStore.recordSettled({
      projectKey: "project",
      sessionId: "session-a",
      activityKey: "changed",
      captureCount: 1,
    });
    scheduler.noteSettled(ctx);
    await waitUntil(async () => (await rerunStore.load("project")) !== undefined);
    expect(await rerunStore.load("project")).toMatchObject({ reasons: ["session-end"] });
    expect((await store.load("project"))?.lastSuccessAt).toBeUndefined();
    scheduler.stop();
  });

  it("nightly records a rerun request while busy instead of writing an overlap skip", async () => {
    const root = await makeRoot();
    const store = new NightlyScheduleStore(root);
    const rerunStore = new DreamRerunRequestStore(root);
    const now = new Date(2026, 11, 17, 3, 1, 0, 0);
    const dueState = {
      ...initialNightlyState("project", "03:00", new Date(2026, 11, 16, 3, 0, 0, 0)),
      nextRunAt: new Date(2026, 11, 17, 3, 0, 0, 0).toISOString(),
    };
    await store.save("project", dueState);
    const scheduler = new NightlyDreamScheduler({
      store,
      getConfig: () =>
        resolveConfig({
          dataDir: root,
          dream: {
            model: { provider: "test", id: "dream-1" },
            nightly: { enabled: true, at: "03:00" },
          },
        }),
      getContext: () => ({}) as ExtensionContext,
      getProject: async () => ({ projectKey: "project", root }),
      analyze: async () => ({ fingerprint: "fp", entryCount: 1, captureCount: 0, inputChars: 10 }),
      rerunStore,
      now: () => now,
    });
    await scheduler.tick();
    await scheduler.tick();
    const request = await rerunStore.load("project");
    expect(request).toMatchObject({
      reasons: ["nightly"],
      scheduledFor: dueState.nextRunAt,
    });
    const state = await store.load("project");
    expect(state).toMatchObject({ nextRunAt: dueState.nextRunAt, skipped: [] });
  });
});
