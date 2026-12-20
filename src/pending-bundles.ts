/**
 * Read-only view model for pending review: proposition bundles plus capture
 * provisional/quarantine counters, with local state labels for blocked entries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { BundleStore, ProposalBundle } from "./bundle-store.js";
import type { ProvisionalStore } from "./provisional-store.js";
import type { QuarantineFinding, QuarantineStore } from "./quarantine.js";
import { scanTextForQuarantine } from "./quarantine.js";
import type { MemoryFailure } from "./store.js";

export type PendingBundleState =
  | "pending"
  | "applied"
  | "rejected"
  | "refused"
  | "stale"
  | "invalid"
  | "quarantine"
  | "conflict"
  | "busy"
  | "rolled-back"
  | "error";

export interface PendingBundleEntry {
  readonly id: string;
  readonly bundle?: ProposalBundle;
  readonly state: PendingBundleState;
  readonly detail?: string;
  /** Revision token used to keep or drop local action-failure labels across refreshes. */
  readonly revision?: string;
  /** Whether the entry came from an unreadable active file rather than a parsed bundle. */
  readonly unreadable?: boolean;
}

export interface PendingMeta {
  readonly provisionalPending?: number;
  readonly provisionalRefused?: number;
  readonly quarantine?: number;
  readonly loadError?: string;
}

export interface PendingBundleListing {
  readonly entries: readonly PendingBundleEntry[];
  readonly meta: PendingMeta;
}

export interface PendingBundleReviewInput {
  readonly projectKey: string;
  readonly bundleStore?: BundleStore;
  readonly provisionalStore?: ProvisionalStore;
  readonly quarantine?: QuarantineStore;
}

/** Concatenate every bundle text field that can carry untrusted instructions. */
export function bundleScanText(bundle: ProposalBundle): string {
  const parts: string[] = [bundle.summary];
  if (bundle.reason !== undefined && bundle.reason !== "") parts.push(bundle.reason);
  for (const operation of bundle.operations) {
    if (operation.reason !== undefined && operation.reason !== "") parts.push(operation.reason);
    if (operation.action === "create_domain" || operation.action === "update_domain") {
      parts.push(operation.name, operation.description);
      continue;
    }
    parts.push(operation.name);
    if (operation.action === "upsert") {
      if (operation.description !== undefined && operation.description !== "") {
        parts.push(operation.description);
      }
      parts.push(operation.content);
    }
  }
  return parts.join("\n");
}

export function quarantineFindingForBundle(bundle: ProposalBundle): QuarantineFinding | undefined {
  return scanTextForQuarantine(bundleScanText(bundle));
}

const STATE_RANK: Record<PendingBundleState, number> = {
  pending: 0,
  quarantine: 1,
  rejected: 2,
  refused: 3,
  applied: 4,
  stale: 5,
  invalid: 6,
  conflict: 7,
  busy: 8,
  "rolled-back": 9,
  error: 10,
};

/** Map a bundle transaction failure onto the panel's visible state label. */
export function bundleFailureState(failure: MemoryFailure): PendingBundleState {
  if (failure.message.includes("was rolled back")) return "rolled-back";
  switch (failure.code) {
    case "E_STALE":
    case "E_NO_BUNDLE":
      return "stale";
    case "E_INVALID":
      return "invalid";
    case "E_CONFLICT":
    case "E_CAPACITY":
      return "conflict";
    case "E_LOCK_TIMEOUT":
      return "busy";
    default:
      return "error";
  }
}

export async function loadPendingBundleReview(
  input: PendingBundleReviewInput,
): Promise<PendingBundleListing> {
  const entries: PendingBundleEntry[] = [];
  let provisionalPending: number | undefined;
  let provisionalRefused: number | undefined;
  let quarantine: number | undefined;
  const errors: string[] = [];

  if (input.bundleStore !== undefined) {
    try {
      const listing = await input.bundleStore.listActiveDetailed(input.projectKey);
      for (const bundle of listing.bundles) {
        const finding =
          bundle.status === "pending" ? quarantineFindingForBundle(bundle) : undefined;
        entries.push({
          id: bundle.id,
          bundle,
          state: finding === undefined ? bundle.status : "quarantine",
          ...(finding === undefined
            ? {}
            : { detail: `Quarantine rule ${finding.rule}: ${finding.preview}` }),
          revision: `${bundle.updatedAt}:${bundle.status}`,
        });
      }
      for (const invalid of listing.invalid) {
        entries.push({
          id: invalid.id,
          state: "invalid",
          detail: `${invalid.fileName}: ${invalid.reason}`,
          revision: `invalid:${invalid.fileName}:${invalid.reason}`,
          unreadable: true,
        });
      }
    } catch (error) {
      errors.push(
        `Could not read proposal bundles: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  entries.sort((left, right) => {
    const rank = STATE_RANK[left.state] - STATE_RANK[right.state];
    if (rank !== 0) return rank;
    const leftCreated = left.bundle?.createdAt ?? "";
    const rightCreated = right.bundle?.createdAt ?? "";
    if (leftCreated !== rightCreated) return leftCreated.localeCompare(rightCreated);
    return left.id.localeCompare(right.id);
  });

  if (input.provisionalStore !== undefined) {
    try {
      const counts = await input.provisionalStore.counts(input.projectKey);
      provisionalPending = counts.pending;
      provisionalRefused = counts.refused;
    } catch (error) {
      errors.push(
        `Could not read provisional counts: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (input.quarantine !== undefined) {
    try {
      const listed = await input.quarantine.list();
      if (listed.ok) quarantine = listed.records.length;
      else errors.push(`Could not read quarantine: ${listed.message}`);
    } catch (error) {
      errors.push(
        `Could not read quarantine: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    entries,
    meta: {
      ...(provisionalPending === undefined ? {} : { provisionalPending }),
      ...(provisionalRefused === undefined ? {} : { provisionalRefused }),
      ...(quarantine === undefined ? {} : { quarantine }),
      ...(errors.length === 0 ? {} : { loadError: errors.join(" ") }),
    },
  };
}
