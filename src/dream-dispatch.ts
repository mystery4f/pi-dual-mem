/**
 * Pure planning for pending dream triggers: decides whether a coordinator
 * should start a run now, wait for the session-end quiet/cooldown window,
 * or drop a stale rerun request.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { DualMemConfig } from "./config.js";
import type { DreamProjectActivity, DreamRerunRequest } from "./dream-activity.js";
import type { DreamRunMode } from "./dream-mode.js";
import type { NightlyScheduleState } from "./dream-nightly.js";
import {
  DREAM_SESSION_END_DEBOUNCE_MS,
  DREAM_SESSION_END_MIN_INTERVAL_MS,
  type SessionEndDreamState,
} from "./dream-session-end.js";
import type { DreamManualRequest } from "./dream-state.js";

export type PendingTriggerReason = "manual" | "session-end" | "nightly";

export interface PendingTriggerInput {
  readonly manual: DreamManualRequest | undefined;
  readonly rerun: DreamRerunRequest | undefined;
  readonly marker: DreamProjectActivity | undefined;
  readonly sessionEndState: SessionEndDreamState | undefined;
  readonly nightlyState: NightlyScheduleState | undefined;
  readonly config: DualMemConfig;
  readonly now: Date;
  readonly runtimeBusy: boolean;
  readonly debounceMs?: number;
  readonly minIntervalMs?: number;
  /** Wall-clock instant for the quiet window; defaults to `now`. */
  readonly wallNowMs?: number;
}

export interface PendingTriggerClaims {
  readonly manual: boolean;
  readonly rerun: boolean;
}

export interface PendingTriggerPlan {
  readonly action: "none" | "run";
  readonly reasons: readonly PendingTriggerReason[];
  readonly claims: PendingTriggerClaims;
  readonly sessionEndEligible: boolean;
  readonly nightlyEligible: boolean;
  readonly retryAfter?: number;
  readonly discardRerun?: boolean;
  readonly previousError?: string;
  readonly mode: DreamRunMode;
}

const NO_CLAIMS: PendingTriggerClaims = { manual: false, rerun: false };

/** Pure plan of what the coordinator dispatcher should do with pending triggers. */
export function planPendingTrigger(input: PendingTriggerInput): PendingTriggerPlan {
  const model = input.config.dream?.model ?? null;
  if (model === null || input.runtimeBusy) {
    return {
      action: "none",
      reasons: [],
      claims: NO_CLAIMS,
      sessionEndEligible: false,
      nightlyEligible: false,
      mode: "full",
    };
  }

  const manualRequested = input.manual !== undefined;
  const rerunReasons = new Set(input.rerun?.reasons ?? []);
  const nowMs = input.now.getTime();

  const sessionEndEnabled = input.config.dream?.sessionEnd?.enabled === true;
  const sessionEndChanged =
    input.marker !== undefined &&
    sessionEndEnabled &&
    (input.sessionEndState === undefined ||
      input.sessionEndState.lastActivityKey !== input.marker.activityKey);
  const debounceMs = input.debounceMs ?? DREAM_SESSION_END_DEBOUNCE_MS;
  const minIntervalMs = input.minIntervalMs ?? DREAM_SESSION_END_MIN_INTERVAL_MS;
  const quietRemaining =
    input.marker === undefined
      ? 0
      : input.marker.observedAtMs + debounceMs - (input.wallNowMs ?? nowMs);
  const lastAttemptAt = input.sessionEndState?.lastAttemptAt;
  const lastAttempt = lastAttemptAt === undefined ? Number.NaN : Date.parse(lastAttemptAt);
  const cooldownRemaining = Number.isFinite(lastAttempt)
    ? minIntervalMs - (nowMs - lastAttempt)
    : 0;
  const quietElapsed = quietRemaining <= 0;
  const cooled = cooldownRemaining <= 0;

  let sessionEndEligible = false;
  if (sessionEndChanged) {
    if (rerunReasons.has("session-end")) {
      sessionEndEligible = manualRequested || (quietElapsed && cooled);
    } else {
      sessionEndEligible = manualRequested;
    }
  }
  const sessionEndReason = sessionEndEligible;

  const nightlyEnabled = input.config.dream?.nightly?.enabled === true;
  const nightlyDue =
    input.nightlyState !== undefined && Date.parse(input.nightlyState.nextRunAt) <= nowMs;
  const nightlyEligible =
    nightlyEnabled &&
    nightlyDue &&
    input.nightlyState !== undefined &&
    (rerunReasons.has("nightly") || manualRequested);
  const nightlyReason = nightlyEligible;

  const reasons: PendingTriggerReason[] = [];
  if (manualRequested) reasons.push("manual");
  if (sessionEndReason) reasons.push("session-end");
  if (nightlyReason) reasons.push("nightly");
  const manualMode = input.manual === undefined ? undefined : (input.manual.mode ?? "full");
  const mode: DreamRunMode = nightlyReason
    ? "full"
    : (manualMode ?? (sessionEndReason ? "light" : "full"));

  const waitingForSessionEnd =
    sessionEndChanged && rerunReasons.has("session-end") && !sessionEndReason;
  const retryAfter =
    waitingForSessionEnd || (!manualRequested && !sessionEndReason && !nightlyReason)
      ? Math.max(0, quietRemaining, cooldownRemaining)
      : 0;

  if (waitingForSessionEnd) {
    return {
      action: "none",
      reasons: [],
      claims: NO_CLAIMS,
      sessionEndEligible: false,
      nightlyEligible,
      mode,
      ...(retryAfter > 0 ? { retryAfter } : {}),
    };
  }

  if (!manualRequested && !sessionEndReason && !nightlyReason) {
    return {
      action: "none",
      reasons: [],
      claims: NO_CLAIMS,
      sessionEndEligible,
      nightlyEligible,
      mode,
      ...(retryAfter > 0 ? { retryAfter } : {}),
      ...(input.rerun === undefined ? {} : { discardRerun: true }),
    };
  }

  const previousError =
    input.manual?.previousError ??
    (nightlyReason ? input.nightlyState?.lastError : undefined) ??
    (sessionEndReason ? input.sessionEndState?.lastError : undefined);

  return {
    action: "run",
    reasons,
    claims: {
      manual: manualRequested,
      rerun: input.rerun !== undefined,
    },
    sessionEndEligible,
    nightlyEligible,
    mode,
    ...(previousError === undefined ? {} : { previousError }),
  };
}
