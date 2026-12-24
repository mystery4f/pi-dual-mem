/**
 * Build shared pending view items from authoritative provisional candidates.
 * The returned item's execute and reject closures act on the candidate id under
 * the provisional store's per-candidate lock, so a stale view never writes twice.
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
import type { ProvisionalCandidate, ProvisionalStore } from "./provisional-store.js";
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
  provisionalStore: ProvisionalStore,
) => Promise<PendingToolResult>;

export interface SharedPendingDeps {
  readonly ctx: ExtensionContext;
  readonly getConfig: () => DualMemConfig;
  readonly domainStores: DomainStores;
  readonly changeLog?: ChangeLog;
  readonly provenance?: ProvenanceStore;
  readonly usage?: UsageStore;
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
  readonly provisionalStore: ProvisionalStore;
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
        deps.provisionalStore,
      ),
    onReject: async () => {
      const refused = await deps.provisionalStore.markRefused(candidate.projectKey, candidate.id);
      if (refused === undefined) throw new PendingWriteStaleError(candidate.id);
      await deps.onChanged?.(deps.ctx).catch(() => undefined);
    },
  };
}
