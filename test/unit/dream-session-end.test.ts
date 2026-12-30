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
import { type CaptureRecord, CaptureStore } from "../../src/capture-store.js";
import { type DualMemConfig, resolveConfig } from "../../src/config.js";
import {
  type DreamProjectActivity,
  DreamProjectActivityStore,
  DreamRerunRequestStore,
} from "../../src/dream-activity.js";
import { readDreamRunRecords } from "../../src/dream-run-records.js";

const markerOf = (activityKey: string, observedAtMs: number): DreamProjectActivity => ({
  version: 1,
  projectKey: "p",
  revision: 1,
  lastSettleAt: new Date(observedAtMs).toISOString(),
  lastSettleSessionId: "s",
  activityKey,
  captureCount: 1,
  observedAtMs,
  updatedAt: new Date(observedAtMs).toISOString(),
});

import {
  applySessionEndOutcome,
  computeSessionEndActivityKey,
  DREAM_SESSION_END_MAX_IDLE_POLL_MS,
  DREAM_SESSION_END_POLL_MS,
  hasSessionEndHint,
  nextSessionEndIdleDelayMs,
  planSessionEndTick,
  readSessionEndSignal,
  SessionEndDreamScheduler,
  SessionEndDreamStateStore,
} from "../../src/dream-session-end.js";

const roots: string[] = [];
const ctx = {} as ExtensionContext;

afterEach(async () => {
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 })),
  );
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

async function _waitUntil(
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

describe("session-end tick planning and scheduler", () => {
  it("plans skip, none, wait and enqueue from state, marker and timing", () => {
    const config = enabledConfig("/tmp/data");
    const now = new Date("2026-01-01T00:00:00.000Z");
    const base = {
      config,
      now,
      debounceMs: 1_000,
      minIntervalMs: 10_000,
    };
    expect(planSessionEndTick({ ...base, state: undefined, marker: undefined })).toEqual({
      action: "skip",
    });
    const state = { version: 2 as const, projectKey: "p", lastActivityKey: "a" };
    expect(planSessionEndTick({ ...base, state, marker: undefined })).toEqual({ action: "none" });
    expect(
      planSessionEndTick({
        ...base,
        state,
        marker: markerOf("a", now.getTime()),
      }),
    ).toEqual({ action: "none" });
    expect(
      planSessionEndTick({
        ...base,
        state,
        marker: markerOf("b", now.getTime()),
      }),
    ).toEqual({ action: "wait", delayMs: 1_000 });
    expect(
      planSessionEndTick({
        ...base,
        wallNowMs: now.getTime(),
        state,
        marker: markerOf("b", now.getTime() - 1_000),
      }),
    ).toEqual({ action: "enqueue", activityKey: "b" });
    expect(
      planSessionEndTick({
        ...base,
        wallNowMs: now.getTime(),
        state: { ...state, lastAttemptAt: new Date(now.getTime() - 5_000).toISOString() },
        marker: markerOf("b", now.getTime() - 1_000),
      }),
    ).toEqual({ action: "wait", delayMs: 5_000 });
  });

  it("applies outcome transitions in one pure place", () => {
    const finishedAt = new Date("2026-01-01T00:00:00.000Z");
    const state = { version: 2 as const, projectKey: "p", lastActivityKey: "a" };
    expect(
      applySessionEndOutcome(state, "p", "a", { ok: false, cancelled: true }, finishedAt),
    ).toEqual(state);
    const success = applySessionEndOutcome(
      state,
      "p",
      "b",
      { ok: true, reportPath: "/r.md" },
      finishedAt,
    );
    expect(success).toMatchObject({
      lastActivityKey: "b",
      lastReportPath: "/r.md",
      lastSuccessAt: finishedAt.toISOString(),
    });
    const failure = applySessionEndOutcome(
      state,
      "p",
      "b",
      { ok: false, error: "boom" },
      finishedAt,
    );
    expect(failure).toMatchObject({
      lastActivityKey: "a",
      lastError: "boom",
      lastAttemptAt: finishedAt.toISOString(),
    });
  });

  it("initializes the baseline on prepare and enqueues only after activity changes", async () => {
    const root = await makeRoot();
    const store = new SessionEndDreamStateStore(root);
    const activityStore = new DreamProjectActivityStore(root);
    const rerunStore = new DreamRerunRequestStore(root);
    let activity = "initial";
    const _sends: string[] = [];
    const scheduler = new SessionEndDreamScheduler({
      store,
      activityStore,
      rerunStore,
      getConfig: () => enabledConfig(root),
      getProject: async () => ({ projectKey: "p", root }),
      analyze: async () => ({ activityKey: activity }),
      debounceMs: 0,
      minIntervalMs: 0,
      pollMs: 60_000,
    });
    await scheduler.prepare(ctx);
    await scheduler.tick();
    expect((await store.load("p"))?.lastActivityKey).toBe("initial");
    expect(await rerunStore.take("p")).toBeUndefined();

    activity = "changed";
    await activityStore.recordSettled({
      projectKey: "p",
      sessionId: "s",
      activityKey: "changed",
      captureCount: 2,
      observedAtMs: Date.now() - 60_000,
    });
    scheduler.noteSettled(ctx);
    await scheduler.tick();
    const req = await rerunStore.take("p");
    expect(req?.reasons).toEqual(["session-end"]);
    expect(req?.mode).toBe("light");
    scheduler.stop();
    await scheduler.drain();
  });

  it("records a no-signal skip without enqueueing when the signal probe finds no hint", async () => {
    const root = await makeRoot();
    const store = new SessionEndDreamStateStore(root);
    const activityStore = new DreamProjectActivityStore(root);
    const rerunStore = new DreamRerunRequestStore(root);
    let activity = "baseline";
    const scheduler = new SessionEndDreamScheduler({
      store,
      activityStore,
      rerunStore,
      getConfig: () => enabledConfig(root),
      getProject: async () => ({ projectKey: "p", root }),
      analyze: async () => ({ activityKey: activity }),
      readSignal: async () => ({ hasHint: false, scanned: 2 }),
      debounceMs: 0,
      minIntervalMs: 0,
      pollMs: 60_000,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    await scheduler.prepare(ctx);
    activity = "changed";
    await activityStore.recordSettled({
      projectKey: "p",
      sessionId: "s",
      activityKey: "changed",
      captureCount: 2,
      observedAtMs: Date.now() - 60_000,
    });
    scheduler.noteSettled(ctx);
    await scheduler.tick();
    expect(await rerunStore.take("p")).toBeUndefined();
    const state = await store.load("p");
    expect(state?.lastActivityKey).toBe("changed");
    expect(state?.lastAttemptAt).toBeUndefined();
    expect(state?.lastSuccessAt).toBeUndefined();
    expect(await readDreamRunRecords(root)).toEqual([
      expect.objectContaining({
        at: "2026-01-01T00:00:00.000Z",
        projectKey: "p",
        outcome: "skipped",
        modelCalls: 0,
        reason: "no-signal",
        scanned: 2,
        consumed: 0,
        mode: "light",
      }),
    ]);
    scheduler.stop();
    await scheduler.drain();
  });

  it("enqueues a light run when the signal probe finds a hint", async () => {
    const root = await makeRoot();
    const store = new SessionEndDreamStateStore(root);
    const activityStore = new DreamProjectActivityStore(root);
    const rerunStore = new DreamRerunRequestStore(root);
    let activity = "baseline";
    const scheduler = new SessionEndDreamScheduler({
      store,
      activityStore,
      rerunStore,
      getConfig: () => enabledConfig(root),
      getProject: async () => ({ projectKey: "p", root }),
      analyze: async () => ({ activityKey: activity }),
      readSignal: async () => ({ hasHint: true, scanned: 1 }),
      debounceMs: 0,
      minIntervalMs: 0,
      pollMs: 60_000,
    });
    await scheduler.prepare(ctx);
    activity = "changed";
    await activityStore.recordSettled({
      projectKey: "p",
      sessionId: "s",
      activityKey: "changed",
      captureCount: 1,
      observedAtMs: Date.now() - 60_000,
    });
    scheduler.noteSettled(ctx);
    await scheduler.tick();
    const request = await rerunStore.take("p");
    expect(request?.reasons).toEqual(["session-end"]);
    expect(request?.mode).toBe("light");
    expect(await readDreamRunRecords(root)).toEqual([]);
    scheduler.stop();
    await scheduler.drain();
  });

  it("does not enqueue when disabled", async () => {
    const root = await makeRoot();
    const store = new SessionEndDreamStateStore(root);
    const activityStore = new DreamProjectActivityStore(root);
    const rerunStore = new DreamRerunRequestStore(root);
    const scheduler = new SessionEndDreamScheduler({
      store,
      activityStore,
      rerunStore,
      getConfig: () =>
        resolveConfig({ dataDir: root, dream: { model: null, sessionEnd: { enabled: true } } }),
      getProject: async () => ({ projectKey: "p", root }),
      analyze: async () => ({ activityKey: "x" }),
      debounceMs: 0,
      minIntervalMs: 0,
      pollMs: 60_000,
    });
    await scheduler.prepare(ctx);
    await scheduler.tick();
    expect(await rerunStore.take("p")).toBeUndefined();
    scheduler.stop();
    await scheduler.drain();
  });
});
describe("session-end signal gate", () => {
  const project = { projectKey: "p", root: "/repo", cwd: "/repo" };
  const userRecord = (id: string, text: string): CaptureRecord => ({
    v: 1,
    id,
    projectKey: "p",
    root: "/repo",
    cwd: "/repo",
    sessionId: "s",
    createdAt: "2026-01-01T00:00:00.000Z",
    kind: "user",
    text,
  });

  it("matches only user captures that carry a curation hint", () => {
    const domains = { activeDomains: [], definedDomains: [] };
    expect(hasSessionEndHint([userRecord("a", "explain the build script")], domains)).toBe(false);
    expect(hasSessionEndHint([userRecord("b", "Remember: always use pnpm")], domains)).toBe(true);
    expect(
      hasSessionEndHint(
        [{ ...userRecord("c", "Remember: always use pnpm"), kind: "assistant" }],
        domains,
      ),
    ).toBe(false);
  });

  it("reads only the captures after the light read cursor", async () => {
    const root = await makeRoot();
    const store = new CaptureStore(root);
    const append = async (text: string): Promise<string> => {
      const result = await store.append(project, "s", { kind: "user", text });
      if (!result.ok) throw new Error(`append failed: ${result.reason}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return result.id;
    };
    const firstId = await append("Remember: always use pnpm");
    const secondId = await append("Explain the build script");
    const thirdId = await append("Always keep the changelog updated");
    const fourthId = await append("Show the failing test output");
    const { records } = await store.readActive("p");
    const position = (id: string) => {
      const record = records.find((entry) => entry.id === id);
      if (record === undefined) throw new Error(`missing record ${id}`);
      return { id: record.id, createdAt: record.createdAt };
    };
    const reader = (cursor?: { id: string; createdAt?: string }) =>
      readSessionEndSignal({
        captureStore: store,
        config: enabledConfig(root),
        projectKey: "p",
        ...(cursor === undefined ? {} : { cursor }),
      });
    // The hint before the light cursor was already processed; only the unread tail counts.
    expect(await reader(position(thirdId))).toEqual({ hasHint: false, scanned: 1 });
    expect(await reader(position(secondId))).toEqual({ hasHint: true, scanned: 2 });
    expect(await reader(position(fourthId))).toEqual({ hasHint: false, scanned: 0 });
    expect(await reader()).toEqual({ hasHint: true, scanned: 4 });
    expect(await reader(position(firstId))).toEqual({ hasHint: true, scanned: 3 });
  });

  it("fails open when unread records sit outside the capture window", async () => {
    const root = await makeRoot();
    const store = new CaptureStore(root);
    const project = { projectKey: "p", root: "/repo", cwd: "/repo" };
    for (const text of [
      "explain the build script",
      "show the failing test output",
      "describe the deployment steps",
      "Remember: always use pnpm",
    ]) {
      const result = await store.append(project, "s", { kind: "user", text });
      if (!result.ok) throw new Error(`append failed: ${result.reason}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const config = resolveConfig({
      dataDir: root,
      capture: { window: 2 },
      dream: { model: { provider: "test", id: "dream-1" }, sessionEnd: { enabled: true } },
    });
    const signal = await readSessionEndSignal({ captureStore: store, config, projectKey: "p" });
    expect(signal).toEqual({ hasHint: true, scanned: 2 });
  });

  it("fails open when curation heuristics are disabled", async () => {
    const root = await makeRoot();
    const store = new CaptureStore(root);
    const result = await store.append({ projectKey: "p", root: "/repo", cwd: "/repo" }, "s", {
      kind: "user",
      text: "Remember: always use pnpm",
    });
    if (!result.ok) throw new Error(`append failed: ${result.reason}`);
    const config = resolveConfig({
      dataDir: root,
      curate: { heuristics: false },
      dream: { model: { provider: "test", id: "dream-1" }, sessionEnd: { enabled: true } },
    });
    expect(await readSessionEndSignal({ captureStore: store, config, projectKey: "p" })).toEqual({
      hasHint: true,
      scanned: 0,
    });
  });
});

describe("session-end idle poll backoff", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts at one second and caps at sixty seconds", () => {
    expect(DREAM_SESSION_END_POLL_MS).toBe(1_000);
    expect(DREAM_SESSION_END_MAX_IDLE_POLL_MS).toBe(60_000);
    let delay = DREAM_SESSION_END_POLL_MS;
    const seen: number[] = [delay];
    for (let index = 0; index < 8; index += 1) {
      delay = nextSessionEndIdleDelayMs(DREAM_SESSION_END_POLL_MS, delay);
      seen.push(delay);
    }
    expect(seen).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
  });

  it("keeps one idle timer at the cap instead of a busy timer while idle", async () => {
    vi.useFakeTimers();
    const state = { version: 2 as const, projectKey: "p", lastActivityKey: "a" };
    const store = {
      load: async () => state,
      save: async () => state,
      update: async () => state,
    } as unknown as SessionEndDreamStateStore;
    const activityStore = {
      load: async () => undefined,
    } as unknown as DreamProjectActivityStore;
    const rerunStore = {
      enqueue: async () => ({ version: 1, projectKey: "p" }),
      load: async () => undefined,
    } as unknown as DreamRerunRequestStore;
    let projects = 0;
    const scheduler = new SessionEndDreamScheduler({
      store,
      activityStore,
      rerunStore,
      getConfig: () => enabledConfig("/tmp/data"),
      getProject: async () => {
        projects += 1;
        return { projectKey: "p", root: "/tmp/data" };
      },
      analyze: async () => ({ activityKey: "a" }),
    });
    await scheduler.prepare(ctx);
    const afterPrepare = projects;
    await vi.advanceTimersByTimeAsync(1);
    expect(projects).toBe(afterPrepare + 1);
    for (const gap of [2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]) {
      const before = projects;
      await vi.advanceTimersByTimeAsync(gap - 1);
      expect(projects).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(projects).toBe(before + 1);
    }
    scheduler.stop();
    await scheduler.drain();
  });
});
