/**
 * Shared-state poll backoff: an idle session backs off to one check a minute,
 * an active dream keeps the 1 s cadence, and settle or leadership changes
 * reset the schedule.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DreamCoordinator } from "../../src/dream-coordinator.js";
import type { DreamProjectState, DreamProjectStateStore } from "../../src/dream-state.js";
import { type ActiveDreamRun, createSharedDreamState } from "../../src/shared-dream-state.js";

const PROJECT = "project-key";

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

function coordinator(): DreamCoordinator {
  return { isLeader: () => true } as unknown as DreamCoordinator;
}

function harness(options: { pollMs?: number; state?: () => DreamProjectState | undefined } = {}) {
  let loads = 0;
  let currentCoordinator: DreamCoordinator | undefined = coordinator();
  let leader = true;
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
  const projectStateStore = {
    load: vi.fn(async () => {
      loads += 1;
      return options.state?.();
    }),
    settleStale: vi.fn(async () => undefined),
    finish,
    updateActive,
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
  });
  shared.selectProject(PROJECT);
  return {
    shared,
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
