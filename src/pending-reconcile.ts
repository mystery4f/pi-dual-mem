/**
 * Build shared pending view items from canonical pending dream candidates.
 * The returned item's execute and reject closures act on the canonical review
 * item, so a stale view never writes twice.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ChangeLog } from "./changes.js";
import type { DualMemConfig } from "./config.js";
import type { DomainStores, MemoryLocation } from "./domain-stores.js";
import { describeLocation } from "./entry-write.js";
import { type PendingToolResult, type PendingWrite, PendingWriteStaleError } from "./pending.js";
import type { ProvenanceStore } from "./provenance.js";
import type { ProvisionalCandidate } from "./provisional-store.js";
import type { RejectionInput, ReviewStore } from "./review-store.js";
import type { UsageStore } from "./usage.js";

export interface ProvisionalCandidateExecutionOptions {
  readonly ctx: ExtensionContext;
  readonly config: DualMemConfig;
  readonly domainStores: DomainStores;
  readonly changeLog?: ChangeLog;
  readonly provenance?: ProvenanceStore;
  readonly usage?: UsageStore;
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
}

export type ProvisionalCandidateExecutor = (
  projectKey: string,
  candidateId: string,
  options: ProvisionalCandidateExecutionOptions,
  reviewStore: ReviewStore,
) => Promise<PendingToolResult>;

export interface SharedPendingDeps {
  readonly ctx: ExtensionContext;
  readonly getConfig: () => DualMemConfig;
  readonly domainStores: DomainStores;
  readonly changeLog?: ChangeLog;
  readonly provenance?: ProvenanceStore;
  readonly usage?: UsageStore;
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
  readonly reviewStore: ReviewStore;
  readonly executeProvisionalCandidate: ProvisionalCandidateExecutor;
}

function candidateLocationLabel(candidate: ProvisionalCandidate): string {
  const location: MemoryLocation =
    candidate.scope === "global" || candidate.scope === "profile"
      ? candidate.scope
      : (candidate.domain ?? "self");
  return describeLocation(location);
}

function candidateDescription(candidate: ProvisionalCandidate): string {
  const label = candidateLocationLabel(candidate);
  return candidate.action === "upsert"
    ? `dream upsert ${label} (${candidate.category ?? "other"}): ${candidate.name}`
    : `dream delete ${label}: ${candidate.name}`;
}

export function createSharedPendingWrite(
  candidate: ProvisionalCandidate,
  deps: SharedPendingDeps,
): PendingWrite {
  return {
    id: candidate.id,
    origin: "shared",
    scope: candidate.scope,
    operation: candidate.action,
    description: candidateDescription(candidate),
    createdAt: candidate.createdAt,
    source: "dream",
    ...(candidate.reason !== undefined ? { evidence: candidate.reason } : {}),
    provenance: "model",
    proposalOnly: true,
    execute: () =>
      deps.executeProvisionalCandidate(
        candidate.projectKey,
        candidate.id,
        {
          ctx: deps.ctx,
          config: deps.getConfig(),
          domainStores: deps.domainStores,
          changeLog: deps.changeLog,
          provenance: deps.provenance,
          usage: deps.usage,
          onChanged: deps.onChanged,
        },
        deps.reviewStore,
      ),
    onReject: async (rejection?: RejectionInput) => {
      const note = rejection?.note?.trim();
      const recorded = await deps.reviewStore.recordDecision(candidate.projectKey, candidate.id, {
        outcome: "rejected",
        ...(rejection?.code === undefined ? {} : { code: rejection.code }),
        ...(note === undefined || note === "" ? {} : { note }),
        at: new Date().toISOString(),
        by: "user",
      });
      if (!recorded.ok) {
        if (recorded.code === "E_STALE" || recorded.code === "E_NO_BUNDLE") {
          throw new PendingWriteStaleError(candidate.id);
        }
        throw new Error(recorded.message);
      }
      await deps.onChanged?.(deps.ctx).catch(() => undefined);
    },
  };
}
