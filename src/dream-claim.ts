/**
 * Claim scope for pending dream triggers: take the planned requests off their
 * sidecars once, and put them back through one idempotent undo when no run
 * owns them. The dispatch and manual start paths both use this scope instead
 * of pairing every failure branch with its own restore call.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { DreamRerunRequest, DreamRerunRequestStore } from "./dream-activity.js";
import type { PendingTriggerClaims } from "./dream-dispatch.js";
import type { DreamManualRequest, DreamManualRequestStore } from "./dream-state.js";

/** The two request queues a dispatch attempt claims from. */
export interface TriggerClaimStores {
  readonly manualRequestStore: Pick<DreamManualRequestStore, "take" | "restore">;
  readonly rerunStore: Pick<DreamRerunRequestStore, "take" | "restore">;
}

/** Requests taken for one attempt; `restore` puts back whatever was taken. */
export interface TriggerClaim {
  readonly manualRequest: DreamManualRequest | undefined;
  readonly rerunRequest: DreamRerunRequest | undefined;
  /** True when a planned claim lost the race and its request was not taken. */
  readonly incomplete: boolean;
  /** Idempotent: the second and later calls are no-ops. */
  restore(): Promise<void>;
}

/** Take the planned trigger requests and return their single undo handle. */
export async function claimPendingTriggers(
  stores: TriggerClaimStores,
  projectKey: string,
  claims: PendingTriggerClaims,
): Promise<TriggerClaim> {
  const manualRequest = claims.manual
    ? await stores.manualRequestStore.take(projectKey).catch(() => undefined)
    : undefined;
  const rerunRequest = claims.rerun
    ? await stores.rerunStore.take(projectKey).catch(() => undefined)
    : undefined;
  const incomplete =
    (claims.manual && manualRequest === undefined) || (claims.rerun && rerunRequest === undefined);
  let restored = false;
  return {
    manualRequest,
    rerunRequest,
    incomplete,
    async restore(): Promise<void> {
      if (restored) return;
      restored = true;
      if (manualRequest !== undefined) {
        await stores.manualRequestStore.restore(manualRequest).catch(() => undefined);
      }
      if (rerunRequest !== undefined) {
        await stores.rerunStore.restore(rerunRequest).catch(() => undefined);
      }
    },
  };
}
