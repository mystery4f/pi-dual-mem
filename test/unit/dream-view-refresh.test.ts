/**
 * Unit tests for the read-only detail refresher: polls only while active,
 * skips overlapping loads, stops on request, and is disabled by a
 * non-positive interval.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { startDetailRefresher } from "../../src/ui/dream-view-refresh.js";

describe("dream view detail refresher", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("polls while active and stops after stop()", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => undefined);
    const refresher = startDetailRefresher({ intervalMs: 1_000, isActive: () => true, load });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(1);
    refresher.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("skips a poll while inactive", async () => {
    vi.useFakeTimers();
    let active = false;
    const load = vi.fn(async () => undefined);
    const refresher = startDetailRefresher({ intervalMs: 1_000, isActive: () => active, load });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).not.toHaveBeenCalled();
    active = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(1);
    refresher.stop();
  });

  it("skips overlapping loads while one is still running", async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    const load = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const refresher = startDetailRefresher({ intervalMs: 1_000, isActive: () => true, load });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(2);
    refresher.stop();
  });

  it("does nothing with a non-positive interval", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => undefined);
    const refresher = startDetailRefresher({ intervalMs: 0, isActive: () => true, load });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).not.toHaveBeenCalled();
    refresher.stop();
  });
});
