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
import {
  initialNightlyState,
  NightlyDreamScheduler,
  NightlyScheduleStore,
} from "../../src/dream-nightly.js";
import {
  SessionEndDreamScheduler,
  SessionEndDreamStateStore,
} from "../../src/dream-session-end.js";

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

describe("scheduler dispatch mode", () => {
  it("session-end records one coalesced rerun request after the shared quiet window instead of running", async () => {
    const root = await makeRoot();
    const activityStore = new DreamProjectActivityStore(root);
    const rerunStore = new DreamRerunRequestStore(root);
    const store = new SessionEndDreamStateStore(root);
    const ctx = {} as ExtensionContext;
    let runs = 0;
    const scheduler = new SessionEndDreamScheduler({
      store,
      getConfig: () =>
        resolveConfig({
          dataDir: root,
          dream: { model: { provider: "test", id: "dream-1" }, sessionEnd: { enabled: true } },
        }),
      getProject: async () => ({ projectKey: "project", root }),
      analyze: async () => ({ activityKey: "baseline" }),
      isBusy: () => false,
      run: async () => {
        runs += 1;
        return { ok: true };
      },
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
    expect(runs).toBe(0);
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
    let runs = 0;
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
      analyze: async () => ({ fingerprint: "fp", entryCount: 1, inputChars: 10 }),
      isBusy: () => true,
      run: async () => {
        runs += 1;
        return { ok: true };
      },
      rerunStore,
      now: () => now,
    });
    await scheduler.tick();
    expect(runs).toBe(0);
    const request = await rerunStore.load("project");
    expect(request).toMatchObject({
      reasons: ["nightly"],
      scheduledFor: dueState.nextRunAt,
    });
    const state = await store.load("project");
    expect(state).toMatchObject({ nextRunAt: dueState.nextRunAt, skipped: [] });
  });
});
