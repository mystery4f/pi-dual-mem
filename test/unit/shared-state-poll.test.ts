/**
 * Shared-state poll backoff: an idle session backs off to one check a minute,
 * an active dream keeps the 1 s cadence, and settle or leadership changes
 * reset the schedule.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { EventEmitter } from "node:events";
import { existsSync, type FSWatcher, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DreamCoordinator } from "../../src/dream-coordinator.js";
import type { DreamProjectState, DreamProjectStateStore } from "../../src/dream-state.js";
import { encodeProjectKey } from "../../src/project-key.js";
import { type ActiveDreamRun, createSharedDreamState } from "../../src/shared-dream-state.js";

const PROJECT = "project-key";
/** Same debounce as the production watcher. */
const WATCH_DEBOUNCE_MS = 50;

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function activeState(heartbeatAt: Date): DreamProjectState {
  return {
    version: 1,
    projectKey: PROJECT,
    active: {
      runId: "run-1",
      sessionId: "other-session",
      pid: 123,
      hostname: "host",
      startedAt: new Date(heartbeatAt.getTime() - 1_000).toISOString(),
      heartbeatAt: heartbeatAt.toISOString(),
    },
  };
}

class FakeWatch extends EventEmitter {
  closed = false;

  close(): void {
    this.closed = true;
  }
}

interface WatchCall {
  readonly path: string;
  readonly watcher: FakeWatch;
}

function stateFileName(): string {
  return `${encodeProjectKey(PROJECT)}.json`;
}

function coordinator(): DreamCoordinator {
  return { isLeader: () => true } as unknown as DreamCoordinator;
}

interface HarnessOptions {
  pollMs?: number;
  state?: () => DreamProjectState | undefined;
  failWatch?: number;
}

function harness(options: HarnessOptions = {}) {
  const tempRoot = mkdtempSync(join(tmpdir(), "pi-dual-mem-state-"));
  tempRoots.push(tempRoot);
  const stateDir = join(tempRoot, "dreams", "state");
  let loads = 0;
  let currentCoordinator: DreamCoordinator | undefined = coordinator();
  let leader = true;
  let watchFailures = options.failWatch ?? 0;
  const finish = vi.fn(
    async (projectKey: string, last: Record<string, unknown>, _runId?: string) => ({
      version: 1,
      projectKey,
      last,
    }),
  );
  const updateActive = vi.fn(async (projectKey: string, active: Record<string, unknown>) => ({
    version: 1,
    projectKey,
    active,
  }));
  const watchCalls: WatchCall[] = [];
  const projectStateStore = {
    load: vi.fn(async () => {
      loads += 1;
      return options.state?.();
    }),
    settleStale: vi.fn(async () => undefined),
    finish,
    updateActive,
    stateDir: () => stateDir,
  } as unknown as DreamProjectStateStore;
  const onPanelChange = vi.fn();
  const shared = createSharedDreamState({
    projectStateStore,
    getCoordinator: () => currentCoordinator,
    isLeader: () => leader,
    getCoordinatorProjectKey: () => PROJECT,
    now: () => new Date(),
    pollMs: options.pollMs ?? 1_000,
    onPanelChange,
    watch: (path) => {
      if (watchFailures > 0) {
        watchFailures -= 1;
        throw new Error("watch unavailable");
      }
      const watcher = new FakeWatch();
      watchCalls.push({ path, watcher });
      return watcher as unknown as FSWatcher;
    },
  });
  shared.selectProject(PROJECT);
  return {
    shared,
    stateDir,
    ctx: {} as ExtensionContext,
    onPanelChange,
    loads: () => loads,
    setCoordinator: (next: DreamCoordinator | undefined) => {
      currentCoordinator = next;
    },
    setLeader: (value: boolean) => {
      leader = value;
    },
    finish,
    updateActive,
    watchers: () => watchCalls,
  };
}

describe("shared-state poll backoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops polling once the idle backoff reaches its cap", async () => {
    const h = harness();
    h.shared.startPoll(h.ctx);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.loads()).toBe(1);

    // Idle delays double: 2 s, 4 s, 8 s, 16 s, 32 s, then the 60 s cap.
    for (const gap of [2_000, 4_000, 8_000, 16_000, 32_000, 60_000]) {
      const before = h.loads();
      await vi.advanceTimersByTimeAsync(gap - 1);
      expect(h.loads()).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.loads()).toBe(before + 1);
    }

    // At the cap: no load for a full 60 s window after the last tick.
    const before = h.loads();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(h.loads()).toBe(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.loads()).toBe(before + 1);
  });

  it("shows another session's active dream within one 1 s interval", async () => {
    const h = harness({ state: () => activeState(new Date()) });
    h.shared.startPoll(h.ctx);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.loads()).toBe(1);
    expect(h.shared.progress()?.outcome).toBe("running");
    expect(h.onPanelChange).toHaveBeenCalledTimes(1);

    // Still active: the cadence stays at 1 s instead of backing off.
    for (let i = 2; i <= 5; i += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.loads()).toBe(i);
    }
  });

  it("treats a stale active heartbeat as idle", async () => {
    const h = harness({ state: () => activeState(new Date(Date.now() - 120_000)) });
    h.shared.startPoll(h.ctx);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.loads()).toBe(1);
    expect(h.shared.progress()?.outcome).toBe("interrupted");

    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.loads()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.loads()).toBe(2);
  });

  it("polls immediately on pollNow and resets the backoff", async () => {
    const h = harness();
    h.shared.startPoll(h.ctx);

    // Ramp the idle backoff: ticks at 1 s, 3 s, 7 s, 15 s, 31 s, 63 s.
    await vi.advanceTimersByTimeAsync(63_000);
    expect(h.loads()).toBe(6);

    const before = h.loads();
    await h.shared.pollNow(h.ctx);
    expect(h.loads()).toBe(before + 1);

    // The next scheduled tick is back at the 1 s base delay.
    await vi.advanceTimersByTimeAsync(999);
    expect(h.loads()).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.loads()).toBe(before + 2);
  });

  it("resets the backoff when the coordinator or leader changes", async () => {
    const h = harness();
    h.shared.startPoll(h.ctx);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.loads()).toBe(1);

    // Next tick is 2 s away; a new coordinator identity resets the delay.
    h.setCoordinator(coordinator());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.loads()).toBe(2);

    // After the reset the next tick is 1 s away, not 4 s.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.loads()).toBe(3);

    h.setLeader(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.loads()).toBe(4);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.loads()).toBe(5);
  });

  it("writes terminal state even when leadership was lost", async () => {
    const h = harness();
    const run: ActiveDreamRun = {
      runId: "run-1",
      projectKey: PROJECT,
      sessionId: "session-a",
      startedAt: "2026-01-02T03:04:05.000Z",
      domains: [],
      controller: new AbortController(),
      ownsLock: true,
      interrupted: false,
      finished: false,
      latestProgress: { outcome: "running", stage: "saving", queued: 2 },
    };
    h.shared.enqueueActive(run, { outcome: "running", stage: "saving", queued: 2 });
    h.setLeader(false);
    await h.shared.finishRun(run, "completed", "/tmp/report.md", undefined);
    expect(h.finish).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ outcome: "completed", reportPath: "/tmp/report.md", queued: 2 }),
      "run-1",
    );
    expect(h.shared.cached(PROJECT)?.last?.outcome).toBe("completed");
  });

  it("does not poll when pollMs is zero", async () => {
    const h = harness({ pollMs: 0 });
    h.shared.startPoll(h.ctx);
    await h.shared.pollNow(h.ctx);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.loads()).toBe(0);
  });
});

describe("shared dream state watcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reloads and repaints once when the watched state file changes", async () => {
    const h = harness({ state: () => activeState(new Date()) });
    h.shared.startPoll(h.ctx);
    const [call] = h.watchers();
    expect(call?.path).toBe(h.stateDir);

    call?.watcher.emit("change", "rename", stateFileName());
    await vi.advanceTimersByTimeAsync(WATCH_DEBOUNCE_MS - 1);
    expect(h.loads()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.loads()).toBe(1);
    expect(h.onPanelChange).toHaveBeenCalledTimes(1);
  });

  it("collapses a burst of writes inside one window into one read", async () => {
    const h = harness({ state: () => activeState(new Date()) });
    h.shared.startPoll(h.ctx);
    const watcher = h.watchers()[0]?.watcher;

    watcher?.emit("change", "change", stateFileName());
    await vi.advanceTimersByTimeAsync(20);
    watcher?.emit("change", "change", stateFileName());
    await vi.advanceTimersByTimeAsync(20);
    watcher?.emit("change", "change", stateFileName());
    await vi.advanceTimersByTimeAsync(9);
    expect(h.loads()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.loads()).toBe(1);
    expect(h.onPanelChange).toHaveBeenCalledTimes(1);

    // No trailing read once the stream stops after the window closed.
    await vi.advanceTimersByTimeAsync(WATCH_DEBOUNCE_MS * 4);
    expect(h.loads()).toBe(1);
  });

  it("keeps reloading when writes arrive faster than the window", async () => {
    const h = harness({ state: () => activeState(new Date()) });
    h.shared.startPoll(h.ctx);
    const watcher = h.watchers()[0]?.watcher;

    for (let elapsed = 0; elapsed < 200; elapsed += 20) {
      watcher?.emit("change", "change", stateFileName());
      await vi.advanceTimersByTimeAsync(20);
    }
    // A write every 20 ms never starves the fixed window: one read per 50 ms.
    expect(h.loads()).toBeGreaterThanOrEqual(3);
  });

  it("ignores events for other state files and reloads on a missing filename", async () => {
    const h = harness({ state: () => activeState(new Date()) });
    h.shared.startPoll(h.ctx);
    const watcher = h.watchers()[0]?.watcher;

    watcher?.emit("change", "rename", "another-project.json");
    await vi.advanceTimersByTimeAsync(WATCH_DEBOUNCE_MS * 4);
    expect(h.loads()).toBe(0);
    expect(h.onPanelChange).not.toHaveBeenCalled();

    watcher?.emit("change", "rename", null);
    await vi.advanceTimersByTimeAsync(WATCH_DEBOUNCE_MS);
    expect(h.loads()).toBe(1);
  });

  it("falls back to polling when the watcher emits an error", async () => {
    const h = harness({ state: () => activeState(new Date()) });
    h.shared.startPoll(h.ctx);
    const call = h.watchers()[0];
    call?.watcher.emit("error", new Error("watch failed"));
    expect(call?.watcher.closed).toBe(true);

    call?.watcher.emit("change", "change", stateFileName());
    await vi.advanceTimersByTimeAsync(WATCH_DEBOUNCE_MS);
    expect(h.loads()).toBe(0);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.loads()).toBe(1);
    expect(h.onPanelChange).toHaveBeenCalledTimes(1);
  });

  it("retries the watch on the next startPoll after a startup failure", async () => {
    const h = harness({ failWatch: 1, state: () => activeState(new Date()) });
    h.shared.startPoll(h.ctx);
    expect(h.watchers()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.loads()).toBe(1);

    h.shared.startPoll(h.ctx);
    expect(h.watchers()).toHaveLength(1);
  });

  it("closes the watcher when polling stops", async () => {
    const h = harness();
    h.shared.startPoll(h.ctx);
    const watcher = h.watchers()[0]?.watcher;
    h.shared.stopPoll();
    expect(watcher?.closed).toBe(true);

    watcher?.emit("change", "change", stateFileName());
    await vi.advanceTimersByTimeAsync(WATCH_DEBOUNCE_MS * 2);
    expect(h.loads()).toBe(0);
  });

  it("creates neither a timer nor a watcher when pollMs is zero", async () => {
    const h = harness({ pollMs: 0 });
    h.shared.startPoll(h.ctx);
    expect(h.watchers()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.loads()).toBe(0);
  });

  it("creates the state directory before watching when it is missing", async () => {
    const h = harness({ state: () => activeState(new Date()) });
    expect(existsSync(h.stateDir)).toBe(false);
    h.shared.startPoll(h.ctx);
    expect(existsSync(h.stateDir)).toBe(true);
    expect(h.watchers()).toHaveLength(1);
    expect(h.watchers()[0]?.path).toBe(h.stateDir);
  });
});
