/**
 * The single leader gate: a lost lease produces one error message from one
 * place, and runtime entry points refuse through that gate.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { DREAM_LEASE_LOST_MESSAGE, type DreamCoordinator } from "../../src/dream-coordinator.js";
import { createDreamRuntime, type DreamRuntimeDeps } from "../../src/dream-runtime.js";
import { createLeaderGate } from "../../src/dream-triggers.js";

function coordinatorWithLease(isLeader: boolean): DreamCoordinator {
  return {
    projectKey: "project",
    isLeader: () => isLeader,
    assertLeadership: async () => undefined,
  } as unknown as DreamCoordinator;
}

function runtimeWithGate(isLeader: boolean) {
  const gate = createLeaderGate(() => coordinatorWithLease(isLeader));
  const deps = { gate } as unknown as DreamRuntimeDeps;
  return { gate, runtime: createDreamRuntime(deps) };
}

describe("leader gate", () => {
  it("reports lease loss through one message", () => {
    const gate = createLeaderGate(() => coordinatorWithLease(false));
    expect(gate.holdsLease("project")).toBe(false);
    expect(() => gate.requireLeader("project")).toThrow(DREAM_LEASE_LOST_MESSAGE);
    expect(gate.requireLeader).toThrow(DREAM_LEASE_LOST_MESSAGE);
  });

  it("refuses a different project key even while the lease is held", () => {
    const gate = createLeaderGate(() => coordinatorWithLease(true));
    expect(gate.holdsLease("other")).toBe(false);
    expect(() => gate.requireLeader("other")).toThrow(DREAM_LEASE_LOST_MESSAGE);
  });

  it("does not require the leader lease to open the runtime for reset", async () => {
    const { runtime } = runtimeWithGate(false);
    let message = "";
    try {
      await runtime.open({} as ExtensionContext, {
        config: {} as never,
        projectKey: "project",
        model: {} as never,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toBe(DREAM_LEASE_LOST_MESSAGE);
  });

  it("refuses startLocked without running when the lease is lost", () => {
    const { runtime } = runtimeWithGate(false);
    const started = runtime.startLocked({} as ExtensionContext, {
      projectKey: "project",
      projectRoot: "/tmp/project",
      config: {} as never,
    });
    expect(started.started).toBe(false);
    if (!started.started) {
      expect(started.result.overlap).toBe(true);
      expect(started.result.error).toBe(
        "Dream is coordinated by another session for this project.",
      );
    }
  });
  it("refuses startLocked from another project while the lease is held", () => {
    const { runtime } = runtimeWithGate(true);
    const started = runtime.startLocked({} as ExtensionContext, {
      projectKey: "other",
      projectRoot: "/tmp/other",
      config: {} as never,
    });
    expect(started.started).toBe(false);
    if (!started.started) {
      expect(started.result.overlap).toBe(true);
      expect(started.result.error).toBe(
        "Dream is coordinated by another session for this project.",
      );
    }
  });

  it("passes leadership checks while the lease is held", () => {
    const gate = createLeaderGate(() => coordinatorWithLease(true));
    expect(gate.holdsLease("project")).toBe(true);
    expect(gate.requireLeader("project")).toBeDefined();
  });
});
