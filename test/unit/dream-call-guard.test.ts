/**
 * Deterministic pre-flight dream call guard: new captures, new candidates,
 * daily call limit and explicit round requests, with no model or store access.
 */
import { describe, expect, it } from "vitest";
import { shouldCallModel } from "../../src/dream-call-guard.js";

const base = {
  windowCaptureIds: [] as string[],
  candidateSignatures: [] as string[],
  attemptedCaptureIds: [] as string[],
  seenCandidateSignatures: [] as string[],
  modelCallsToday: 0,
  dailyCallLimit: 10,
};

describe("shouldCallModel", () => {
  it("skips an empty or already-attempted window and seen candidates", () => {
    expect(shouldCallModel(base)).toMatchObject({
      call: false,
      reason: "no-new-input",
    });
    expect(
      shouldCallModel({
        ...base,
        windowCaptureIds: ["rec-1"],
        attemptedCaptureIds: ["rec-1"],
        candidateSignatures: ["candidate:upsert|global||pnpm"],
        seenCandidateSignatures: ["candidate:upsert|global||pnpm"],
      }),
    ).toMatchObject({ call: false, reason: "no-new-input" });
  });

  it("calls the model for a new capture or a new candidate", () => {
    expect(
      shouldCallModel({
        ...base,
        windowCaptureIds: ["rec-1"],
        attemptedCaptureIds: [],
      }),
    ).toEqual({ call: true });
    expect(
      shouldCallModel({
        ...base,
        candidateSignatures: ["candidate:upsert|global||pnpm"],
        seenCandidateSignatures: [],
      }),
    ).toEqual({ call: true });
  });

  it("enforces the per-project daily cap and reports the limit reason", () => {
    const limited = shouldCallModel({
      ...base,
      windowCaptureIds: ["rec-1"],
      modelCallsToday: 2,
      dailyCallLimit: 2,
    });
    expect(limited.call).toBe(false);
    if (!limited.call) {
      expect(limited.reason).toBe("daily-call-limit");
      expect(limited.detail).toContain("2/2");
    }
  });

  it("lets an explicit round request bypass idle detection but not the daily cap", () => {
    expect(shouldCallModel({ ...base, request: "focus on auth" })).toEqual({ call: true });
    expect(
      shouldCallModel({
        ...base,
        request: "focus on auth",
        modelCallsToday: 10,
        dailyCallLimit: 10,
      }),
    ).toMatchObject({ call: false, reason: "daily-call-limit" });
  });
});
