/**
 * Dream proposal admission: the deterministic per-proposal decision loop that
 * turns validated model proposals into queued pending candidates, quarantine
 * records and operator notes. It owns ordering, deduplication, collision,
 * safety and provisional-save rules and the counters reported for a run.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { scanThreatFields } from "./content-safety.js";
import type { MemoryLocation } from "./domain-stores.js";
import type { DreamProposal } from "./dream-validation.js";
import { normalizeEntryNameKey } from "./entry-name.js";
import { describeLocation } from "./entry-write.js";
import { errorMessage } from "./errors.js";
import type { PendingToolResult } from "./pending.js";
import {
  candidateSignature,
  type ProvisionalCandidate,
  type ProvisionalCandidateProposal,
} from "./provisional-store.js";
import {
  type QuarantineFinding,
  type QuarantineWriteResult,
  scanTextForQuarantine,
} from "./quarantine.js";
import type { RejectionFeedback, RejectionInput } from "./review-store.js";
import type { MemoryResult } from "./store.js";

export interface DreamAdmissionScan {
  readonly total: number;
  readonly scanned: number;
  readonly outsideWindow: number;
}

export interface DreamAdmissionOutcome {
  readonly queued: number;
  readonly duplicates: number;
  readonly refusedCollision: number;
  readonly quarantined: number;
  readonly skipped: number;
  readonly notes: readonly string[];
  readonly warnings: readonly string[];
  readonly savedIds: readonly string[];
  readonly refreshed: number;
}

/** The pending write admission enqueues; structurally compatible with `PendingWrites.add`. */
export interface DreamAdmissionPendingWrite {
  readonly id: string;
  readonly createdAt: string;
  readonly scope: DreamProposal["scope"];
  readonly operation: DreamProposal["action"];
  readonly origin: "shared";
  readonly description: string;
  readonly source: "dream";
  readonly evidence?: string;
  readonly provenance: "model";
  readonly proposalOnly: true;
  readonly execute: () => Promise<PendingToolResult>;
  readonly onReject: (rejection?: RejectionInput) => Promise<void>;
}

export interface DreamAdmissionReviewStore {
  saveCandidate(
    projectKey: string,
    proposal: ProvisionalCandidateProposal,
    scan: DreamAdmissionScan,
  ): Promise<ProvisionalCandidate>;
}

export interface DreamAdmissionPendingQueue {
  add(write: DreamAdmissionPendingWrite): unknown;
  /** Overwrite metadata of an already queued shared candidate after an in-place refresh. */
  replace?(write: DreamAdmissionPendingWrite): unknown;
}

export interface DreamAdmissionQuarantine {
  record(input: {
    readonly source: "model";
    readonly finding: QuarantineFinding;
  }): Promise<QuarantineWriteResult>;
}

export interface DreamAdmissionInput {
  readonly projectKey: string;
  readonly proposals: readonly DreamProposal[];
  readonly activeCandidates: readonly ProvisionalCandidate[];
  readonly recentRejections: readonly RejectionFeedback[];
  readonly initialActiveSignatures: ReadonlySet<string>;
  readonly resolveLocation: (location: MemoryLocation) => Promise<MemoryResult<unknown>>;
  readonly reviewStore: DreamAdmissionReviewStore;
  readonly pendingWrites: DreamAdmissionPendingQueue;
  readonly quarantine: DreamAdmissionQuarantine;
  readonly scan: DreamAdmissionScan;
  /** Runs the candidate confirmation path built into each queued pending write. */
  readonly executeCandidate: (candidateId: string) => Promise<PendingToolResult>;
  /** Runs the candidate rejection hook built into each queued pending write. */
  readonly rejectCandidate: (candidateId: string, rejection?: RejectionInput) => Promise<void>;
  /** Ownership, lock and abort guard run before every write side effect. */
  readonly beforeWrite?: () => Promise<void>;
}

export function proposalLocation(proposal: DreamProposal): MemoryLocation {
  if (proposal.scope === "global") return "global";
  if (proposal.scope === "profile") return "profile";
  return proposal.domain ?? "self";
}

export function proposalDescription(proposal: DreamProposal, location: MemoryLocation): string {
  const label = describeLocation(location);
  if (proposal.action === "upsert") {
    return `dream upsert ${label} (${proposal.category}): ${proposal.name}`;
  }
  return `dream delete ${label}: ${proposal.name}`;
}

type CandidateContent = Pick<
  ProvisionalCandidate,
  "action" | "scope" | "domain" | "category" | "name" | "description" | "content" | "reason"
>;

function sameCandidateContent(left: CandidateContent, right: CandidateContent): boolean {
  return (
    left.action === right.action &&
    left.scope === right.scope &&
    (left.domain ?? "") === (right.domain ?? "") &&
    normalizeEntryNameKey(left.name) === normalizeEntryNameKey(right.name) &&
    (left.category ?? "") === (right.category ?? "") &&
    left.description === right.description &&
    (left.content ?? "") === (right.content ?? "") &&
    (left.reason ?? "") === (right.reason ?? "")
  );
}

/**
 * Apply the dream admission policy to one model response in proposal order.
 * Every refusal rule and counter lives here so a run and a direct test see the
 * same decisions; the caller supplies the stores and the write guard.
 *
 * @test-only Legacy JSON proposal admission; production runs stage proposal
 * bundles through the dream tools.
 */
export async function admitDreamProposals(
  input: DreamAdmissionInput,
): Promise<DreamAdmissionOutcome> {
  const {
    projectKey,
    proposals,
    activeCandidates,
    recentRejections,
    initialActiveSignatures,
    resolveLocation,
    reviewStore,
    pendingWrites,
    quarantine,
    scan,
    executeCandidate,
    rejectCandidate,
  } = input;
  const beforeWrite = input.beforeWrite ?? (async (): Promise<void> => {});
  const notes: string[] = [];
  const warnings: string[] = [];
  const savedIds: string[] = [];
  let queued = 0;
  let duplicates = 0;
  let refusedCollision = 0;
  let quarantined = 0;
  let skipped = 0;
  let refreshed = 0;

  const activeBySignature = new Map<string, ProvisionalCandidate>();
  for (const candidate of activeCandidates) {
    activeBySignature.set(candidateSignature(candidate), candidate);
  }
  const recentRejectedBySignature = new Map<string, RejectionFeedback>();
  for (const rejection of recentRejections) {
    recentRejectedBySignature.set(rejection.signature, rejection);
  }
  const seenProposals = new Map<
    string,
    { readonly proposal: ProvisionalCandidateProposal; readonly id?: string }
  >();

  for (const [index, proposal] of proposals.entries()) {
    await beforeWrite();
    const label = `candidate ${index + 1}`;
    const location = proposalLocation(proposal);
    const description = proposalDescription(proposal, location);
    const signature = candidateSignature({
      action: proposal.action,
      scope: proposal.scope,
      ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
      name: proposal.name,
    });
    const proposalRecord: ProvisionalCandidateProposal =
      proposal.action === "upsert"
        ? {
            action: "upsert",
            scope: proposal.scope,
            ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
            category: proposal.category,
            name: proposal.name,
            description: proposal.description,
            content: proposal.content,
            ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
          }
        : {
            action: "delete",
            scope: proposal.scope,
            ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
            name: proposal.name,
            description,
            ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
          };
    const prior = seenProposals.get(signature);
    let refreshId: string | undefined;
    if (prior !== undefined) {
      if (sameCandidateContent(prior.proposal, proposalRecord)) {
        duplicates += 1;
        notes.push(
          `${label} duplicate: same signature appeared earlier in this response (${description})`,
        );
        continue;
      }
      if (prior.id !== undefined) refreshId = prior.id;
    }
    seenProposals.set(signature, { proposal: proposalRecord });
    const priorRejection = recentRejectedBySignature.get(signature);
    if (priorRejection !== undefined) {
      refusedCollision += 1;
      notes.push(
        `${label} ${priorRejection.outcome === "refused" ? "refused-collision" : "rejected-collision"}: ${description} matches ${priorRejection.outcome} ${priorRejection.id}`,
      );
      continue;
    }
    const scanText =
      proposal.action === "upsert"
        ? [proposal.name, proposal.description, proposal.content, proposal.reason ?? ""].join("\n")
        : [proposal.name, proposal.reason ?? ""].join("\n");
    const finding = scanTextForQuarantine(scanText);
    if (finding !== undefined) {
      await beforeWrite();
      const stored = await quarantine.record({ source: "model", finding });
      quarantined += 1;
      if (stored.ok) {
        notes.push(
          `${label} quarantined as ${stored.value.id} (${finding.rule})${finding.matched === undefined ? "" : ` matched "${finding.matched}"`}`,
        );
      } else {
        notes.push(
          `${label} rejected (${finding.rule}); quarantine write failed: ${stored.message}`,
        );
      }
      warnings.push(
        `${label} quarantined (${finding.rule})${finding.matched === undefined ? "" : ` matched "${finding.matched}"`}`,
      );
      continue;
    }
    if (proposal.action === "upsert") {
      const [threat] = scanThreatFields([
        { field: "name", text: proposal.name },
        { field: "description", text: proposal.description },
        { field: "content", text: proposal.content },
      ]);
      const unsafe =
        threat === undefined
          ? undefined
          : `Unsafe content [${threat.rule}] in ${threat.field} (${threat.excerpt})`;
      if (unsafe !== undefined) {
        skipped += 1;
        const message = `${label} skipped: ${unsafe}`;
        warnings.push(message);
        notes.push(message);
        continue;
      }
    }
    const existing = activeBySignature.get(signature);
    if (existing?.status === "refused") {
      refusedCollision += 1;
      notes.push(`${label} refused-collision: ${description} matches refused ${existing.id}`);
      continue;
    }
    if (refreshId === undefined && existing?.status === "pending") {
      if (sameCandidateContent(existing, proposalRecord)) {
        duplicates += 1;
        notes.push(`${label} duplicate: already pending as ${existing.id} (${description})`);
        continue;
      }
      refreshId = existing.id;
    }
    if (
      refreshId === undefined &&
      existing === undefined &&
      initialActiveSignatures.has(signature)
    ) {
      skipped += 1;
      notes.push(`${label} skipped: candidate was resolved during this dream run (${description})`);
      continue;
    }
    const resolved = await resolveLocation(location);
    if (!resolved.ok) {
      skipped += 1;
      notes.push(`${label} skipped: ${resolved.message}`);
      continue;
    }
    let saved: ProvisionalCandidate;
    try {
      await beforeWrite();
      saved = await reviewStore.saveCandidate(projectKey, proposalRecord, scan);
    } catch (error) {
      skipped += 1;
      const warning = `${label} skipped: provisional candidate could not be saved: ${errorMessage(error)}`;
      warnings.push(warning);
      notes.push(warning);
      continue;
    }
    if (saved.status === "refused") {
      refusedCollision += 1;
      notes.push(`${label} refused-collision: ${description} matches refused ${saved.id}`);
      continue;
    }
    const pendingWrite: DreamAdmissionPendingWrite = {
      id: saved.id,
      createdAt: saved.createdAt,
      scope: proposal.scope,
      operation: proposal.action,
      origin: "shared",
      description,
      source: "dream",
      ...(proposal.reason === undefined ? {} : { evidence: proposal.reason }),
      provenance: "model",
      proposalOnly: true,
      execute: () => executeCandidate(saved.id),
      onReject: (rejection) => rejectCandidate(saved.id, rejection),
    };
    if (refreshId !== undefined) {
      if (pendingWrites.replace !== undefined) pendingWrites.replace(pendingWrite);
      else pendingWrites.add(pendingWrite);
      refreshed += 1;
      seenProposals.set(signature, { proposal: proposalRecord, id: saved.id });
      notes.push(`${label} refreshed pending candidate ${saved.id}: ${description}`);
      continue;
    }
    pendingWrites.add(pendingWrite);
    queued += 1;
    savedIds.push(saved.id);
    seenProposals.set(signature, { proposal: proposalRecord, id: saved.id });
    notes.push(`${label} queued as ${saved.id}: ${description}`);
  }

  return {
    queued,
    duplicates,
    refusedCollision,
    quarantined,
    skipped,
    refreshed,
    notes,
    warnings,
    savedIds,
  };
}
