/**
 * Unit coverage for the pending trigger claim scope: take the planned requests
 * once and put them back through one idempotent undo.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it, vi } from "vitest";
import type { DreamRerunRequest } from "../../src/dream-activity.js";
import { claimPendingTriggers } from "../../src/dream-claim.js";
import type { DreamManualRequest } from "../../src/dream-state.js";

const MANUAL: DreamManualRequest = {
  version: 1,
  projectKey: "project-key",
  requestId: "manual-1",
  requestedAt: "2026-12-31T00:00:00.000Z",
  sessionId: "session-1",
};

const RERUN: DreamRerunRequest = {
  version: 1,
  projectKey: "project-key",
  requestId: "rerun-1",
  requestedAt: "2026-12-31T00:00:00.000Z",
  sessionId: "session-1",
  reasons: ["session-end"],
};

function createStores(options?: {
  readonly manual?: DreamManualRequest | undefined;
  readonly rerun?: DreamRerunRequest | undefined;
}) {
  const manualRestore = vi.fn(async (request: DreamManualRequest) => request);
  const rerunRestore = vi.fn(async (request: DreamRerunRequest) => request);
  return {
    manualRestore,
    rerunRestore,
    manualRequestStore: {
      take: vi.fn(async () => options?.manual),
      restore: manualRestore,
    },
    rerunStore: {
      take: vi.fn(async () => options?.rerun),
      restore: rerunRestore,
    },
  };
}

describe("claimPendingTriggers", () => {
  it("takes the planned requests and restores them exactly once", async () => {
    const stores = createStores({ manual: MANUAL, rerun: RERUN });
    const claim = await claimPendingTriggers(stores, "project-key", {
      manual: true,
      rerun: true,
    });

    expect(claim.manualRequest).toBe(MANUAL);
    expect(claim.rerunRequest).toBe(RERUN);
    expect(claim.incomplete).toBe(false);

    await claim.restore();
    await claim.restore();

    expect(stores.manualRestore).toHaveBeenCalledTimes(1);
    expect(stores.rerunRestore).toHaveBeenCalledTimes(1);
    expect(stores.manualRestore).toHaveBeenCalledWith(MANUAL);
    expect(stores.rerunRestore).toHaveBeenCalledWith(RERUN);
  });

  it("leaves queues the plan did not claim untouched", async () => {
    const stores = createStores({ manual: MANUAL, rerun: RERUN });
    const claim = await claimPendingTriggers(stores, "project-key", {
      manual: false,
      rerun: true,
    });

    expect(claim.manualRequest).toBeUndefined();
    expect(stores.manualRequestStore.take).not.toHaveBeenCalled();

    await claim.restore();

    expect(stores.manualRestore).not.toHaveBeenCalled();
    expect(stores.rerunRestore).toHaveBeenCalledWith(RERUN);
  });

  it("reports an incomplete claim when a planned take lost the race", async () => {
    const stores = createStores({ rerun: RERUN });
    const claim = await claimPendingTriggers(stores, "project-key", {
      manual: true,
      rerun: true,
    });

    expect(claim.incomplete).toBe(true);
    expect(claim.manualRequest).toBeUndefined();

    await claim.restore();

    expect(stores.manualRestore).not.toHaveBeenCalled();
    expect(stores.rerunRestore).toHaveBeenCalledWith(RERUN);
  });

  it("treats a failed take as an empty claim", async () => {
    const stores = createStores();
    stores.manualRequestStore.take.mockRejectedValueOnce(new Error("take failed"));

    const claim = await claimPendingTriggers(stores, "project-key", {
      manual: true,
      rerun: false,
    });

    expect(claim.manualRequest).toBeUndefined();
    expect(claim.incomplete).toBe(true);
  });

  it("still restores the other queue when one restore fails", async () => {
    const stores = createStores({ manual: MANUAL, rerun: RERUN });
    stores.manualRestore.mockRejectedValueOnce(new Error("restore failed"));

    const claim = await claimPendingTriggers(stores, "project-key", {
      manual: true,
      rerun: true,
    });

    await expect(claim.restore()).resolves.toBeUndefined();

    expect(stores.rerunRestore).toHaveBeenCalledWith(RERUN);
  });

  it("does nothing when the plan claims nothing", async () => {
    const stores = createStores({ manual: MANUAL, rerun: RERUN });
    const claim = await claimPendingTriggers(stores, "project-key", {
      manual: false,
      rerun: false,
    });

    await claim.restore();

    expect(stores.manualRestore).not.toHaveBeenCalled();
    expect(stores.rerunRestore).not.toHaveBeenCalled();
  });
});
