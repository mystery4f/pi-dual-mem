/**
 * Nightly dream trigger: time parsing, schedule planning, backoff, input
 * fingerprints and the persisted scheduler state.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DualMemConfig, resolveConfig } from "../../src/config.js";
import { DreamRerunRequestStore } from "../../src/dream-activity.js";
import {
  analyzeDreamInputs,
  applyNightlyOutcome,
  DREAM_NIGHTLY_BACKOFF_BASE_MS,
  DREAM_NIGHTLY_BACKOFF_MAX_MS,
  initialNightlyState,
  NightlyDreamScheduler,
  NightlyScheduleStore,
  nextNightlyRun,
  nightlyBackoffMs,
  parseNightlyTime,
  planNightlyTick,
} from "../../src/dream-nightly.js";
import { withFileLock } from "../../src/file-lock.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function localDate(hours: number, minutes = 0, day = 17): Date {
  return new Date(2026, 11, day, hours, minutes, 0, 0);
}

function enabledConfig(): DualMemConfig {
  return resolveConfig({
    dream: {
      model: { provider: "test", id: "dream-1" },
      nightly: { enabled: true, at: "03:00" },
    },
  });
}

describe("nightly time helpers", () => {
  it("parses only valid HH:MM strings", () => {
    expect(parseNightlyTime("03:00")).toEqual({ hours: 3, minutes: 0 });
    expect(parseNightlyTime("23:59")).toEqual({ hours: 23, minutes: 59 });
    expect(parseNightlyTime("24:00")).toBeUndefined();
    expect(parseNightlyTime("3:00")).toBeUndefined();
    expect(parseNightlyTime("03:60")).toBeUndefined();
    expect(parseNightlyTime("")).toBeUndefined();
  });

  it("computes the next local occurrence", () => {
    const sameDay = nextNightlyRun("03:00", localDate(2, 30));
    expect([sameDay.getDate(), sameDay.getHours(), sameDay.getMinutes()]).toEqual([17, 3, 0]);
    const nextDay = nextNightlyRun("03:00", localDate(3, 0));
    expect([nextDay.getDate(), nextDay.getHours()]).toEqual([18, 3]);
  });

  it("backs off exponentially with a 24 hour cap", () => {
    expect(nightlyBackoffMs(1)).toBe(DREAM_NIGHTLY_BACKOFF_BASE_MS);
    expect(nightlyBackoffMs(2)).toBe(2 * DREAM_NIGHTLY_BACKOFF_BASE_MS);
    expect(nightlyBackoffMs(40)).toBe(DREAM_NIGHTLY_BACKOFF_MAX_MS);
  });
});

describe("nightly planning", () => {
  const now = localDate(3, 1);

  function dueState() {
    return {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    };
  }

  it("runs a due nightly slot and carries previous failures and skipped notes", () => {
    const state = {
      ...dueState(),
      lastError: "provider failed",
      skipped: [
        {
          at: now.toISOString(),
          scheduledFor: "2026-12-16T03:00:00.000Z",
          reason: "overlap" as const,
        },
      ],
    };
    const plan = planNightlyTick({
      state,
      at: "03:00",
      now,
      busy: false,
      unchanged: false,
      entryCount: 3,
      inputChars: 100,
      captureCount: 0,
    });
    expect(plan.action).toBe("run");
    if (plan.action !== "run") return;
    expect(plan.previousError).toBe("provider failed");
    expect(plan.notes).toEqual([]);
  });

  it("turns a missed slot into one catch-up run and keeps the missed slot addressable", () => {
    const missed = {
      ...dueState(),
      nextRunAt: localDate(2, 50).toISOString(),
    };
    const plan = planNightlyTick({
      state: missed,
      at: "03:00",
      now,
      busy: false,
      unchanged: false,
      entryCount: 3,
      inputChars: 100,
      captureCount: 0,
    });
    expect(plan).toMatchObject({
      action: "run",
      catchUp: true,
      scheduledFor: missed.nextRunAt,
    });
    if (plan.action !== "run") return;
    expect(plan.state.nextRunAt).toBe(missed.nextRunAt);
    expect(plan.state.missedCatchUp).toEqual({
      scheduledFor: missed.nextRunAt,
      recordedAt: now.toISOString(),
    });
    expect(plan.state.skipped.at(-1)).toMatchObject({
      reason: "missed",
      scheduledFor: missed.nextRunAt,
    });
  });

  it("resumes a persisted missed catch-up without recording a duplicate missed entry", () => {
    const missedScheduledFor = localDate(2, 50).toISOString();
    const pending = {
      ...dueState(),
      nextRunAt: missedScheduledFor,
      missedCatchUp: { scheduledFor: missedScheduledFor, recordedAt: now.toISOString() },
      skipped: [
        {
          at: now.toISOString(),
          scheduledFor: missedScheduledFor,
          reason: "missed" as const,
        },
      ],
    };
    const plan = planNightlyTick({
      state: pending,
      at: "03:00",
      now,
      busy: false,
      unchanged: false,
      entryCount: 3,
      inputChars: 100,
      captureCount: 0,
    });
    expect(plan).toMatchObject({ action: "run", catchUp: true, scheduledFor: missedScheduledFor });
    if (plan.action !== "run") return;
    expect(plan.state).toEqual(pending);
  });

  it("still skips overlap, budget and unchanged slots", () => {
    expect(
      planNightlyTick({
        state: dueState(),
        at: "03:00",
        now,
        busy: true,
        unchanged: false,
        entryCount: 0,
        inputChars: 0,
        captureCount: 0,
      }),
    ).toMatchObject({ action: "skip", reason: "overlap" });
    expect(
      planNightlyTick({
        state: dueState(),
        at: "03:00",
        now,
        busy: false,
        unchanged: false,
        entryCount: 201,
        inputChars: 0,
        captureCount: 0,
      }),
    ).toMatchObject({ action: "skip", reason: "budget" });
    expect(
      planNightlyTick({
        state: {
          ...dueState(),
          lastSuccessAt: localDate(16, 3).toISOString(),
          lastFingerprint: "same",
        },
        at: "03:00",
        now,
        busy: false,
        unchanged: true,
        entryCount: 10,
        inputChars: 100,
        captureCount: 0,
      }),
    ).toMatchObject({ action: "skip", reason: "unchanged" });
  });

  it("clears a missed catch-up when a gate blocks it and advances to the next nightly slot", () => {
    const next = nextNightlyRun("03:00", now).toISOString();
    const missed = () => ({
      ...dueState(),
      nextRunAt: localDate(2, 50).toISOString(),
    });
    const cases = [
      {
        label: "overlap",
        input: {
          state: missed(),
          at: "03:00",
          now,
          busy: true,
          unchanged: false,
          entryCount: 3,
          inputChars: 100,
          captureCount: 0,
        },
      },
      {
        label: "budget",
        input: {
          state: missed(),
          at: "03:00",
          now,
          busy: false,
          unchanged: false,
          entryCount: 201,
          inputChars: 100,
          captureCount: 0,
        },
      },
      {
        label: "empty",
        input: {
          state: missed(),
          at: "03:00",
          now,
          busy: false,
          unchanged: false,
          entryCount: 0,
          inputChars: 100,
          captureCount: 0,
        },
      },
      {
        label: "unchanged",
        input: {
          state: {
            ...missed(),
            lastSuccessAt: localDate(16, 3).toISOString(),
            lastFingerprint: "same",
          },
          at: "03:00",
          now,
          busy: false,
          unchanged: true,
          entryCount: 3,
          inputChars: 100,
          captureCount: 0,
        },
      },
    ] as const;
    for (const testCase of cases) {
      const plan = planNightlyTick(testCase.input);
      expect(plan, testCase.label).toMatchObject({ action: "skip", reason: testCase.label });
      if (plan.action !== "skip") continue;
      expect(plan.state.missedCatchUp, testCase.label).toBeUndefined();
      expect(plan.state.nextRunAt, testCase.label).toBe(next);
      expect(
        plan.state.skipped.map((record) => record.reason),
        testCase.label,
      ).toEqual(["missed", testCase.label]);
    }
  });

  it("skips empty slots without calling the model, including retries", () => {
    expect(
      planNightlyTick({
        state: dueState(),
        at: "03:00",
        now,
        busy: false,
        unchanged: false,
        entryCount: 0,
        inputChars: 0,
        captureCount: 0,
      }),
    ).toMatchObject({ action: "skip", reason: "empty" });
    expect(
      planNightlyTick({
        state: { ...dueState(), nextRunKind: "retry", failureCount: 1, lastError: "failed" },
        at: "03:00",
        now,
        busy: false,
        unchanged: false,
        entryCount: 0,
        inputChars: 0,
        captureCount: 0,
      }),
    ).toMatchObject({ action: "skip", reason: "empty" });
    expect(
      planNightlyTick({
        state: dueState(),
        at: "03:00",
        now,
        busy: false,
        unchanged: false,
        entryCount: 0,
        inputChars: 5,
        captureCount: 1,
      }),
    ).toMatchObject({ action: "run" });
  });

  it("runs unchanged retry slots but skips busy or over-budget retries to the next nightly", () => {
    const retryState = {
      ...dueState(),
      nextRunKind: "retry" as const,
      failureCount: 1,
      lastError: "provider failed",
      lastSuccessAt: localDate(16, 3).toISOString(),
      lastFingerprint: "same",
    };
    expect(
      planNightlyTick({
        state: retryState,
        at: "03:00",
        now,
        busy: false,
        unchanged: true,
        entryCount: 10,
        inputChars: 100,
        captureCount: 0,
      }),
    ).toMatchObject({ action: "run", previousError: "provider failed" });
    const overlap = planNightlyTick({
      state: retryState,
      at: "03:00",
      now,
      busy: true,
      unchanged: false,
      entryCount: 10,
      inputChars: 100,
      captureCount: 0,
    });
    expect(overlap).toMatchObject({ action: "skip", reason: "overlap" });
    if (overlap.action === "skip") {
      expect(overlap.state.nextRunKind).toBe("nightly");
      expect(overlap.state.nextRunAt).toBe(nextNightlyRun("03:00", now).toISOString());
    }
    const budget = planNightlyTick({
      state: retryState,
      at: "03:00",
      now,
      busy: false,
      unchanged: false,
      entryCount: 201,
      inputChars: 100,
      captureCount: 0,
    });
    expect(budget).toMatchObject({ action: "skip", reason: "budget" });
    if (budget.action === "skip") {
      expect(budget.state.nextRunKind).toBe("nightly");
      expect(budget.state.nextRunAt).toBe(nextNightlyRun("03:00", now).toISOString());
    }
  });

  it("returns none before the scheduled slot", () => {
    expect(
      planNightlyTick({
        state: dueState(),
        at: "03:00",
        now: localDate(2, 59),
        busy: false,
        unchanged: false,
        entryCount: 0,
        inputChars: 0,
        captureCount: 0,
      }),
    ).toEqual({ action: "none" });
  });
});

describe("nightly outcomes", () => {
  const now = localDate(3, 1);

  it("records success and clears failures", () => {
    const state = {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      lastError: "old",
      failureCount: 2,
      missedCatchUp: {
        scheduledFor: localDate(2, 0).toISOString(),
        recordedAt: localDate(2, 10).toISOString(),
      },
    };
    const next = applyNightlyOutcome(state, "03:00", now, {
      kind: "success",
      fingerprint: "abc",
      reportPath: "/data/dreams/report.md",
    });
    expect(next).toMatchObject({
      lastSuccessAt: now.toISOString(),
      lastFingerprint: "abc",
      lastReportPath: "/data/dreams/report.md",
      failureCount: 0,
      nextRunKind: "nightly",
    });
    expect(next.lastError).toBeUndefined();
    expect(next.missedCatchUp).toBeUndefined();
  });

  it("backs off after failure and records overlap as a skip", () => {
    const state = {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      missedCatchUp: {
        scheduledFor: localDate(2, 0).toISOString(),
        recordedAt: localDate(2, 10).toISOString(),
      },
    };
    const failed = applyNightlyOutcome(state, "03:00", now, { kind: "failure", error: "boom" });
    expect(failed).toMatchObject({ failureCount: 1, lastError: "boom", nextRunKind: "retry" });
    expect(failed.nextRunAt).toBe(
      new Date(now.getTime() + DREAM_NIGHTLY_BACKOFF_BASE_MS).toISOString(),
    );
    expect(failed.missedCatchUp).toBeUndefined();
    const overlap = applyNightlyOutcome(state, "03:00", now, {
      kind: "overlap",
      detail: "already running",
    });
    expect(overlap.failureCount).toBe(0);
    expect(overlap.skipped.at(-1)).toMatchObject({ reason: "overlap", detail: "already running" });
  });
});

describe("dream input fingerprint", () => {
  it("is stable across ordering and changes with memory content", () => {
    const left = analyzeDreamInputs(
      [
        {
          location: "global",
          entries: [{ name: "b", description: "", type: "convention", body: "two" }],
        },
        {
          location: "self",
          entries: [{ name: "a", description: "", type: "convention", body: "one" }],
        },
      ],
      [
        { id: "2", text: "second" },
        { id: "1", text: "first" },
      ],
    );
    const reordered = analyzeDreamInputs(
      [
        {
          location: "self",
          entries: [{ name: "a", description: "", type: "convention", body: "one" }],
        },
        {
          location: "global",
          entries: [{ name: "b", description: "", type: "convention", body: "two" }],
        },
      ],
      [
        { id: "1", text: "first" },
        { id: "2", text: "second" },
      ],
    );
    expect(reordered.fingerprint).toBe(left.fingerprint);
    expect(left).toEqual({
      fingerprint: expect.any(String),
      entryCount: 2,
      captureCount: 2,
      inputChars: 19,
    });
    const changed = analyzeDreamInputs(
      [
        {
          location: "global",
          entries: [{ name: "b", description: "", type: "convention", body: "changed" }],
        },
      ],
      [],
    );
    expect(changed.fingerprint).not.toBe(left.fingerprint);
  });
});

describe("nightly schedule store", () => {
  it("round-trips state and rejects corrupt files", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-nightly-"));
    roots.push(root);
    const store = new NightlyScheduleStore(root);
    const state = {
      ...initialNightlyState("github.com/acme/repo", "03:00", localDate(2, 0)),
      missedCatchUp: {
        scheduledFor: localDate(2, 50).toISOString(),
        recordedAt: localDate(3, 1).toISOString(),
      },
      skipped: [
        {
          at: localDate(3, 1).toISOString(),
          scheduledFor: localDate(2, 50).toISOString(),
          reason: "missed" as const,
        },
      ],
    };
    await store.save("github.com/acme/repo", state);
    await expect(store.load("github.com/acme/repo")).resolves.toEqual(state);
    await writeFile(
      store.pathFor("github.com/acme/repo"),
      JSON.stringify({
        ...initialNightlyState("github.com/acme/repo", "03:00", localDate(2, 0)),
        missedCatchUp: { scheduledFor: 1 },
      }),
      "utf8",
    );
    await expect(store.load("github.com/acme/repo")).resolves.toBeUndefined();
    await writeFile(store.pathFor("github.com/acme/repo"), "{ broken", "utf8");
    await expect(store.load("github.com/acme/repo")).resolves.toBeUndefined();
  });
});

describe("NightlyDreamScheduler", () => {
  function createScheduler(options: {
    readonly config: DualMemConfig;
    readonly canWriteState?: boolean;
    readonly analyze?: () => {
      fingerprint: string;
      entryCount: number;
      captureCount: number;
      inputChars: number;
    };
  }) {
    const rootPromise = mkdtemp(join(tmpdir(), "pi-dual-mem-nightly-scheduler-"));
    return rootPromise.then((root) => {
      roots.push(root);
      const store = new NightlyScheduleStore(root);
      const rerunStore = new DreamRerunRequestStore(root);
      const now = localDate(3, 1);
      const scheduler = new NightlyDreamScheduler(
        makeOptions({
          store,
          rerunStore,
          config: options.config,
          canWriteState: options.canWriteState,
          analyze: options.analyze,
          now,
        }),
      );
      return { scheduler, store, rerunStore, now };
    });
  }

  function makeOptions(input: {
    store: NightlyScheduleStore;
    rerunStore: DreamRerunRequestStore;
    config: DualMemConfig;
    canWriteState?: boolean;
    analyze?: () => {
      fingerprint: string;
      entryCount: number;
      captureCount: number;
      inputChars: number;
    };
    now: Date;
    pollMs?: number;
    getContext?: () => ExtensionContext | undefined;
    onError?: (error: unknown) => void;
  }) {
    const ctx = {} as ExtensionContext;
    return {
      store: input.store,
      getConfig: () => input.config,
      getContext: input.getContext ?? (() => ctx),
      getProject: async () => ({ projectKey: "key", root: "/tmp/project" }),
      analyze: async () =>
        input.analyze?.() ?? {
          fingerprint: "same",
          entryCount: 2,
          captureCount: 0,
          inputChars: 10,
        },
      now: () => input.now,
      canWriteState: () => input.canWriteState !== false,
      rerunStore: input.rerunStore,
      ...(input.pollMs === undefined ? {} : { pollMs: input.pollMs }),
      ...(input.onError === undefined ? {} : { onError: input.onError }),
    };
  }

  it("enqueues a rerun request for a due slot and keeps the slot due", async () => {
    const config = enabledConfig();
    const { scheduler, store, rerunStore } = await createScheduler({ config });
    const due = {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    };
    await store.save("key", due);
    await scheduler.tick();
    const request = await rerunStore.load("key");
    expect(request).toMatchObject({
      reasons: ["nightly"],
      scheduledFor: due.nextRunAt,
      mode: "full",
    });
    const state = await store.load("key");
    expect(state).toMatchObject({ failureCount: 0, nextRunAt: due.nextRunAt, skipped: [] });
    expect(state?.lastSuccessAt).toBeUndefined();
  });

  it("persists a missed catch-up before enqueueing once", async () => {
    const config = enabledConfig();
    const { scheduler, store, rerunStore, now } = await createScheduler({ config });
    const missedDue = localDate(2, 50).toISOString();
    await store.save("key", {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: missedDue,
    });
    const enqueue = vi.spyOn(rerunStore, "enqueue");
    await scheduler.tick();
    await scheduler.tick();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(await rerunStore.load("key")).toMatchObject({
      reasons: ["nightly"],
      scheduledFor: missedDue,
      mode: "full",
    });
    const state = await store.load("key");
    expect(state).toMatchObject({
      nextRunAt: missedDue,
      missedCatchUp: { scheduledFor: missedDue, recordedAt: now.toISOString() },
    });
    expect(state?.skipped.at(-1)).toMatchObject({ reason: "missed", scheduledFor: missedDue });
  });

  it("clears a missed catch-up without enqueueing when the budget blocks it", async () => {
    const config = enabledConfig();
    const { scheduler, store, rerunStore, now } = await createScheduler({
      config,
      analyze: () => ({
        fingerprint: "over-budget",
        entryCount: 201,
        captureCount: 0,
        inputChars: 10,
      }),
    });
    const missedDue = localDate(2, 50).toISOString();
    await store.save("key", {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: missedDue,
    });
    await scheduler.tick();
    expect(await rerunStore.load("key")).toBeUndefined();
    const state = await store.load("key");
    expect(state?.missedCatchUp).toBeUndefined();
    expect(state?.nextRunAt).toBe(nextNightlyRun("03:00", now).toISOString());
    expect(state?.skipped.map((record) => record.reason)).toEqual(["missed", "budget"]);
  });

  it("does nothing while nightly is disabled", async () => {
    const config = resolveConfig({ dream: { model: { provider: "test", id: "dream-1" } } });
    const { scheduler, store, rerunStore } = await createScheduler({ config });
    await store.save("key", {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    });
    await scheduler.tick();
    expect(await rerunStore.load("key")).toBeUndefined();
  });

  it("does not write a due slot without coordinator leadership", async () => {
    const config = enabledConfig();
    const { scheduler, store, rerunStore } = await createScheduler({
      config,
      canWriteState: false,
    });
    const due = {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    };
    await store.save("key", due);
    await scheduler.tick();
    expect(await rerunStore.load("key")).toBeUndefined();
    const state = await store.load("key");
    expect(state).toMatchObject({
      failureCount: 0,
      nextRunAt: localDate(3, 0).toISOString(),
      nextRunKind: "nightly",
    });
    expect(state?.lastSuccessAt).toBeUndefined();
  });

  it("records expected store errors and keeps polling", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-nightly-error-"));
    roots.push(root);
    class FlakyStore extends NightlyScheduleStore {
      calls = 0;
      failNext = true;
      override async load(projectKey: string) {
        this.calls += 1;
        if (this.failNext) {
          this.failNext = false;
          throw new Error("disk unavailable");
        }
        return super.load(projectKey);
      }
    }
    const store = new FlakyStore(root);
    let errors = 0;
    const scheduler = new NightlyDreamScheduler(
      makeOptions({
        store,
        rerunStore: new DreamRerunRequestStore(root),
        config: enabledConfig(),
        now: localDate(3, 1),
        pollMs: 5,
        onError: () => {
          errors += 1;
        },
      }),
    );
    scheduler.start({} as ExtensionContext);
    const deadline = Date.now() + 1_000;
    while ((errors < 1 || store.calls < 2) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    scheduler.stop();
    await scheduler.drain();
    expect(errors).toBeGreaterThanOrEqual(1);
    expect(store.calls).toBeGreaterThanOrEqual(2);
  });

  it("keeps the initial tick rejection contained when context lookup throws", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-nightly-error-"));
    roots.push(root);
    let calls = 0;
    let errors = 0;
    const scheduler = new NightlyDreamScheduler(
      makeOptions({
        store: new NightlyScheduleStore(root),
        rerunStore: new DreamRerunRequestStore(root),
        config: enabledConfig(),
        now: localDate(3, 1),
        pollMs: 10_000,
        getContext: () => {
          calls += 1;
          if (calls === 1) throw new Error("context unavailable");
          return undefined;
        },
        onError: () => {
          errors += 1;
        },
      }),
    );
    scheduler.start({} as ExtensionContext);
    const deadline = Date.now() + 1_000;
    while (errors < 1 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    scheduler.stop();
    await scheduler.drain();
    expect(errors).toBe(1);
    expect(calls).toBe(1);
  });
});

describe("withFileLock timeout", () => {
  it("reports the lock path when another owner keeps the lock directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-nightly-lock-"));
    try {
      const lockPath = join(root, "dream-nightly.lock");
      await mkdir(lockPath, { recursive: true });
      await writeFile(join(lockPath, "owner.json"), '{"token":"other"}\n', "utf8");
      await expect(
        withFileLock(lockPath, async () => {}, { timeoutMs: 50, staleMs: 60_000 }),
      ).rejects.toThrow(`Timed out waiting for file lock ${lockPath}.`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
