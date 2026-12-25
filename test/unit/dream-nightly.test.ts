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
import { afterEach, describe, expect, it } from "vitest";
import { type DualMemConfig, resolveConfig } from "../../src/config.js";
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
    });
    expect(plan.action).toBe("run");
    if (plan.action !== "run") return;
    expect(plan.previousError).toBe("provider failed");
    expect(plan.notes).toEqual([]);
  });

  it("skips missed, overlap, budget and unchanged slots", () => {
    expect(
      planNightlyTick({
        state: { ...dueState(), nextRunAt: localDate(2, 50).toISOString() },
        at: "03:00",
        now,
        busy: false,
        unchanged: false,
        entryCount: 0,
        inputChars: 0,
      }),
    ).toMatchObject({ action: "skip", reason: "missed" });
    expect(
      planNightlyTick({
        state: dueState(),
        at: "03:00",
        now,
        busy: true,
        unchanged: false,
        entryCount: 0,
        inputChars: 0,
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
      }),
    ).toMatchObject({ action: "skip", reason: "unchanged" });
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
  });

  it("backs off after failure and records overlap as a skip", () => {
    const state = initialNightlyState("key", "03:00", localDate(2, 0));
    const failed = applyNightlyOutcome(state, "03:00", now, { kind: "failure", error: "boom" });
    expect(failed).toMatchObject({ failureCount: 1, lastError: "boom", nextRunKind: "retry" });
    expect(failed.nextRunAt).toBe(
      new Date(now.getTime() + DREAM_NIGHTLY_BACKOFF_BASE_MS).toISOString(),
    );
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
    expect(left).toEqual({ fingerprint: expect.any(String), entryCount: 2, inputChars: 19 });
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
    const state = initialNightlyState("github.com/acme/repo", "03:00", localDate(2, 0));
    await store.save("github.com/acme/repo", state);
    await expect(store.load("github.com/acme/repo")).resolves.toEqual(state);
    await writeFile(store.pathFor("github.com/acme/repo"), "{ broken", "utf8");
    await expect(store.load("github.com/acme/repo")).resolves.toBeUndefined();
  });
});

describe("NightlyDreamScheduler", () => {
  class FakeStore extends NightlyScheduleStore {}

  function createScheduler(options: {
    readonly config: DualMemConfig;
    readonly run: Parameters<typeof makeOptions>[0]["run"];
    readonly canWriteState?: boolean;
    readonly busy?: boolean;
    readonly analyze?: () => { fingerprint: string; entryCount: number; inputChars: number };
  }) {
    const rootPromise = mkdtemp(join(tmpdir(), "pi-dual-mem-nightly-scheduler-"));
    return rootPromise.then((root) => {
      roots.push(root);
      const store = new FakeStore(root);
      const now = localDate(3, 1);
      const scheduler = new NightlyDreamScheduler(
        makeOptions({
          store,
          config: options.config,
          run: options.run,
          busy: options.busy,
          canWriteState: options.canWriteState,
          analyze: options.analyze,
          now,
        }),
      );
      return { scheduler, store, now };
    });
  }

  function makeOptions(input: {
    store: NightlyScheduleStore;
    config: DualMemConfig;
    run: (
      ctx: ExtensionContext,
      input: {
        projectKey: string;
        projectRoot: string;
        config: DualMemConfig;
        previousError?: string;
        notes: readonly string[];
      },
    ) => Promise<{
      ok: boolean;
      reportPath?: string;
      error?: string;
      overlap?: boolean;
      cancelled?: boolean;
    }>;
    busy?: boolean;
    canWriteState?: boolean;
    analyze?: () => { fingerprint: string; entryCount: number; inputChars: number };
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
        input.analyze?.() ?? { fingerprint: "same", entryCount: 2, inputChars: 10 },
      isBusy: () => input.busy === true,
      run: input.run,
      now: () => input.now,
      canWriteState: () => input.canWriteState !== false,
      ...(input.pollMs === undefined ? {} : { pollMs: input.pollMs }),
      ...(input.onError === undefined ? {} : { onError: input.onError }),
    };
  }

  it("runs a due slot, saves success and records the report path", async () => {
    const config = enabledConfig();
    const { scheduler, store } = await createScheduler({
      config,
      run: async () => ({ ok: true, reportPath: "/tmp/report.md" }),
    });
    await store.save("key", {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    });
    await scheduler.tick();
    const state = await store.load("key");
    expect(state).toMatchObject({
      failureCount: 0,
      nextRunKind: "nightly",
      lastReportPath: "/tmp/report.md",
    });
    expect(state?.lastSuccessAt).toBeDefined();
  });

  it("records a failure and schedules a retry", async () => {
    const config = enabledConfig();
    const { scheduler, store } = await createScheduler({
      config,
      run: async () => ({ ok: false, error: "provider unavailable" }),
    });
    await store.save("key", {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    });
    await scheduler.tick();
    const state = await store.load("key");
    expect(state).toMatchObject({
      failureCount: 1,
      lastError: "provider unavailable",
      nextRunKind: "retry",
    });
  });

  it("does nothing while nightly is disabled", async () => {
    const config = resolveConfig({ dream: { model: { provider: "test", id: "dream-1" } } });
    let runs = 0;
    const { scheduler } = await createScheduler({
      config,
      run: async () => {
        runs += 1;
        return { ok: true };
      },
    });
    await scheduler.tick();
    expect(runs).toBe(0);
  });

  it("skips a due slot when another dream is running", async () => {
    const config = enabledConfig();
    const { scheduler, store } = await createScheduler({
      config,
      busy: true,
      run: async () => ({ ok: true }),
    });
    await store.save("key", {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    });
    await scheduler.tick();
    const state = await store.load("key");
    expect(state?.skipped.at(-1)?.reason).toBe("overlap");
  });
  it("does not record a cancelled run as a failure", async () => {
    const config = enabledConfig();
    const { scheduler, store } = await createScheduler({
      config,
      run: async () => ({ ok: false, cancelled: true, error: "Dream cancelled." }),
    });
    await store.save("key", {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    });
    await scheduler.tick();
    const state = await store.load("key");
    expect(state).toMatchObject({ failureCount: 0, nextRunKind: "nightly" });
    expect(state?.lastError).toBeUndefined();
  });
  it("does not run or write a due slot without coordinator leadership", async () => {
    const config = enabledConfig();
    let runs = 0;
    const { scheduler, store } = await createScheduler({
      config,
      canWriteState: false,
      run: async () => {
        runs += 1;
        return { ok: true };
      },
    });
    await store.save("key", {
      ...initialNightlyState("key", "03:00", localDate(2, 0)),
      nextRunAt: localDate(3, 0).toISOString(),
    });
    await scheduler.tick();
    expect(runs).toBe(0);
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
        config: enabledConfig(),
        run: async () => ({ ok: true }),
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
        config: enabledConfig(),
        run: async () => ({ ok: true }),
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
