/**
 * Pure read-only collector for pending review proposals. Reads the canonical
 * review queue directly from disk and reuses the pure read methods of the
 * bundle and provisional stores; it never instantiates ReviewStore, takes
 * review locks or runs migration.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BundleStore } from "./bundle-store.js";
import type { DualMemConfig } from "./config.js";
import { type PendingSummary, type PendingWrites, pendingCounts } from "./pending.js";
import { encodeProjectKey } from "./project-key.js";
import { type ProvisionalCandidate, ProvisionalStore } from "./provisional-store.js";
import {
  isReviewItem,
  type ReviewItem,
  reviewItemFromBundle,
  reviewItemFromCandidate,
} from "./review-store.js";

/** Maximum directory entries inspected for the canonical pending directory. */
export const RECALL_PENDING_DIR_CAP = 200;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface RecallPendingOperation {
  readonly action: string;
  readonly scope?: string;
  readonly domain?: string;
  readonly category?: string;
  readonly name: string;
  readonly description?: string;
  readonly content?: string;
  readonly reason?: string;
}

export interface RecallPendingProposal {
  readonly id: string;
  readonly signature: string;
  readonly source: "canonical" | "legacy-bundle" | "legacy-provisional";
  readonly sourceOrder: number;
  readonly title: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly reason?: string;
  readonly operations: readonly RecallPendingOperation[];
}

export interface RecallPendingReadResult {
  readonly proposals: readonly RecallPendingProposal[];
  readonly invalidFiles: number;
  readonly skippedFiles: number;
}

function isSafeId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 200 && SAFE_ID.test(value)
  );
}

function operationsFromReviewItem(item: ReviewItem): readonly RecallPendingOperation[] {
  return item.operations.map((operation) => ({
    action: operation.action,
    ...(operation.scope === undefined ? {} : { scope: operation.scope }),
    ...(operation.domain === undefined ? {} : { domain: operation.domain }),
    ...(operation.category === undefined ? {} : { category: String(operation.category) }),
    name: operation.name,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    ...(operation.content === undefined ? {} : { content: operation.content }),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
  }));
}

function proposalFromReviewItem(
  item: ReviewItem,
  source: RecallPendingProposal["source"],
  sourceOrder: number,
): RecallPendingProposal {
  return {
    id: item.id,
    signature: item.signature,
    source,
    sourceOrder,
    title: item.title,
    summary: item.summary,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(item.reason === undefined ? {} : { reason: item.reason }),
    operations: operationsFromReviewItem(item),
  };
}

interface DirReadOutcome {
  readonly proposals: RecallPendingProposal[];
  readonly invalidFiles: number;
  readonly skippedFiles: number;
}

function canonicalValidator(
  projectKey: string,
): (parsed: unknown, fileName: string) => ReviewItem | undefined {
  return (parsed: unknown, fileName: string): ReviewItem | undefined => {
    if (!isReviewItem(parsed)) return undefined;
    if (!isSafeId(parsed.id) || parsed.projectKey !== projectKey) return undefined;
    if (fileName !== `${parsed.id}.json`) return undefined;
    if (parsed.status !== "pending") return undefined;
    return parsed;
  };
}

async function readCanonicalPending(
  dir: string,
  projectKey: string,
  startOrder: number,
): Promise<DirReadOutcome> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { proposals: [], invalidFiles: 0, skippedFiles: 0 };
    }
    return { proposals: [], invalidFiles: 1, skippedFiles: 0 };
  }
  const skippedFiles =
    names.length > RECALL_PENDING_DIR_CAP ? names.length - RECALL_PENDING_DIR_CAP : 0;
  if (names.length > RECALL_PENDING_DIR_CAP) names = names.slice(0, RECALL_PENDING_DIR_CAP);
  const validate = canonicalValidator(projectKey);
  const proposals: RecallPendingProposal[] = [];
  let invalidFiles = 0;
  let order = startOrder;
  for (const fileName of names) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(join(dir, fileName), "utf8"));
    } catch {
      invalidFiles += 1;
      continue;
    }
    const item = validate(parsed, fileName);
    if (item === undefined) {
      invalidFiles += 1;
      continue;
    }
    proposals.push(proposalFromReviewItem(item, "canonical", order));
    order += 1;
  }
  return { proposals, invalidFiles, skippedFiles };
}

function isPendingLegacyCandidate(candidate: ProvisionalCandidate, projectKey: string): boolean {
  return (
    candidate.projectKey === projectKey && candidate.status === "pending" && isSafeId(candidate.id)
  );
}

/**
 * Read pending proposals from canonical and legacy queues in canonical-first
 * priority order, deduplicated by id and by signature (canonical wins).
 */
export async function readRecallPending(
  config: DualMemConfig,
  projectKey: string,
): Promise<RecallPendingReadResult> {
  const encoded = encodeProjectKey(projectKey);
  const canonicalDir = join(config.dataDir, "reviews", encoded, "pending");

  let sourceOrder = 0;
  const outcomes: RecallPendingProposal[] = [];
  let invalidFiles = 0;
  let skippedFiles = 0;

  const canonical = await readCanonicalPending(canonicalDir, projectKey, sourceOrder);
  outcomes.push(...canonical.proposals);
  sourceOrder += canonical.proposals.length;
  invalidFiles += canonical.invalidFiles;
  skippedFiles += canonical.skippedFiles;

  try {
    const bundleStore = new BundleStore(config.dataDir);
    const listing = await bundleStore.listActiveDetailed(projectKey);
    invalidFiles += listing.invalid.length;
    for (const bundle of listing.bundles) {
      if (bundle.status !== "pending") continue;
      outcomes.push(
        proposalFromReviewItem(reviewItemFromBundle(bundle), "legacy-bundle", sourceOrder),
      );
      sourceOrder += 1;
    }
  } catch {
    invalidFiles += 1;
  }

  try {
    const provisionalStore = new ProvisionalStore(config.dataDir);
    const result = await provisionalStore.readActive(projectKey);
    if (!result.ok) {
      invalidFiles += 1;
    } else {
      for (const candidate of result.candidates) {
        if (!isPendingLegacyCandidate(candidate, projectKey)) continue;
        outcomes.push(
          proposalFromReviewItem(
            reviewItemFromCandidate(candidate),
            "legacy-provisional",
            sourceOrder,
          ),
        );
        sourceOrder += 1;
      }
    }
  } catch {
    invalidFiles += 1;
  }

  const seenIds = new Set<string>();
  const seenSignatures = new Set<string>();
  const proposals: RecallPendingProposal[] = [];
  for (const proposal of outcomes) {
    if (seenIds.has(proposal.id) || seenSignatures.has(proposal.signature)) continue;
    seenIds.add(proposal.id);
    seenSignatures.add(proposal.signature);
    proposals.push(proposal);
  }
  return { proposals, invalidFiles, skippedFiles };
}

function queuePendingSummary(pendingWrites: PendingWrites | undefined): PendingSummary {
  return pendingCounts(pendingWrites?.list() ?? []);
}

/**
 * Live pending summary for every status surface: deduplicated project
 * proposals from readRecallPending plus session-local pending writes whose ids
 * are not already in those proposals. Falls back to the in-memory queue counts
 * when the project key or config is unavailable or the read fails.
 */
export async function readPendingSummary(
  config: DualMemConfig | undefined,
  projectKey: string | undefined,
  pendingWrites: PendingWrites | undefined,
): Promise<PendingSummary> {
  if (config === undefined || projectKey === undefined) return queuePendingSummary(pendingWrites);
  try {
    const listing = await readRecallPending(config, projectKey);
    const proposalIds = new Set(listing.proposals.map((proposal) => proposal.id));
    const localIds = new Set<string>();
    for (const item of pendingWrites?.list() ?? []) {
      if (item.origin !== "local" || proposalIds.has(item.id)) continue;
      localIds.add(item.id);
    }
    const shared = listing.proposals.length;
    const local = localIds.size;
    return { total: shared + local, shared, local };
  } catch {
    return queuePendingSummary(pendingWrites);
  }
}
