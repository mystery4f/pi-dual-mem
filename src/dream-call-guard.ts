/**
 * Deterministic pre-flight guard for dream model calls (ADR-0107). It decides
 * from local state only whether a run has anything new to process and whether
 * the project has model calls left for today; no model, network or store write
 * happens before this check.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

export type DreamCallSkipReason = "no-new-input" | "daily-call-limit";

export interface DreamCallGuardInput {
  /** Capture record ids in the current scan window. */
  readonly windowCaptureIds: readonly string[];
  /** Pending candidate signatures and pending proposal bundle keys visible to the run. */
  readonly candidateSignatures: readonly string[];
  /** Capture ids already attempted by the previous terminal run for this project. */
  readonly attemptedCaptureIds: readonly string[];
  /** Candidate signatures already seen by the previous terminal run for this project. */
  readonly seenCandidateSignatures: readonly string[];
  /** Model calls already recorded for this project on the current local day. */
  readonly modelCallsToday: number;
  /** Configured per-project daily model-call cap. */
  readonly dailyCallLimit: number;
  /** Explicit operator round request; it always asks for one model round. */
  readonly request?: string;
}

export type DreamCallGuardDecision =
  | { readonly call: true }
  | {
      readonly call: false;
      readonly reason: DreamCallSkipReason;
      readonly detail: string;
    };

/** Decide whether one dream run may call the model, with a concrete skip reason. */
export function shouldCallModel(input: DreamCallGuardInput): DreamCallGuardDecision {
  if (input.modelCallsToday >= input.dailyCallLimit) {
    return {
      call: false,
      reason: "daily-call-limit",
      detail: `daily model call limit reached for this project (${input.modelCallsToday}/${input.dailyCallLimit})`,
    };
  }
  if (input.request !== undefined && input.request.trim() !== "") {
    return { call: true };
  }
  const attempted = new Set(input.attemptedCaptureIds);
  if (input.windowCaptureIds.some((id) => !attempted.has(id))) {
    return { call: true };
  }
  const seen = new Set(input.seenCandidateSignatures);
  if (input.candidateSignatures.some((signature) => !seen.has(signature))) {
    return { call: true };
  }
  return {
    call: false,
    reason: "no-new-input",
    detail: "no new unconsumed captures or candidates since the last run",
  };
}
