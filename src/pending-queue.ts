/**
 * Pending queue module: one read-only view over the three sources of pending
 * proposals (canonical review items, legacy proposal bundles and legacy
 * provisional candidates). It owns conversion to one internal item shape,
 * deduplication by id and signature with canonical items winning, source
 * ordering, invalid-file accounting, the canonical directory cap and counts per
 * origin. Reads never take a lock, write files or run migration.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type BundleInvalidFile, BundleStore, type ProposalBundle } from "./bundle-store.js";
import { encodeProjectKey } from "./project-key.js";
import { type ProvisionalCandidate, ProvisionalStore } from "./provisional-store.js";
import {
  type QuarantineFinding,
  type QuarantineStore,
  scanTextForQuarantine,
} from "./quarantine.js";
import {
  isReviewItem,
  type ReviewDecision,
  type ReviewEvidence,
  type ReviewItem,
  type ReviewItemKind,
  type ReviewOperation,
  type ReviewSource,
  type ReviewStatus,
  reviewItemFromBundle,
  reviewItemFromCandidate,
} from "./review-store.js";

/** Where a pending item came from. */
export type PendingQueueOrigin = "canonical" | "legacy-bundle" | "legacy-provisional";

/** What a pending item would act on: a whole bundle or a single entry. */
export type PendingQueueKind = ReviewItemKind;

/** A canonical review status plus the invalid marker for unreadable bundle files. */
export type PendingQueueStatus = ReviewStatus | "invalid";

/** The normalized operation shape shared by every pending source. */
export type PendingQueueOperation = ReviewOperation;

/** One pending item normalized from any of the three backing sources. */
export interface PendingQueueItem {
  readonly id: string;
  readonly signature: string;
  readonly kind: PendingQueueKind;
  readonly origin: PendingQueueOrigin;
  /** Collection order before deduplication; canonical items come first. */
  readonly sourceOrder: number;
  readonly title: string;
  readonly description: string;
  readonly status: PendingQueueStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revision?: string;
  readonly reason?: string;
  readonly operations: readonly PendingQueueOperation[];
  readonly source: ReviewSource;
  readonly evidence?: ReviewEvidence;
  readonly risks?: readonly string[];
  readonly quarantine?: string;
  /** Panel detail for quarantine or invalid entries. */
  readonly detail?: string;
  readonly decision?: ReviewDecision;
  readonly legacyId?: string;
  /** Original active bundle behind a legacy-bundle item. */
  readonly bundle?: ProposalBundle;
  /** True when this is an unreadable active bundle file rather than a parsed bundle. */
  readonly unreadable?: boolean;
}

/** Deduplicated pending count and its split per source origin. */
export interface PendingQueueCounts {
  readonly total: number;
  readonly byOrigin: Readonly<Record<PendingQueueOrigin, number>>;
}

/** Read-side accounting and counter view for one pending queue read. */
export interface PendingQueueSummary extends PendingQueueCounts {
  readonly invalidFiles: number;
  readonly skippedFiles: number;
  readonly provisionalRefused?: number;
  readonly quarantine?: number;
  readonly errors: readonly string[];
}

export interface PendingQueueRead {
  readonly items: readonly PendingQueueItem[];
  readonly summary: PendingQueueSummary;
}

export interface PendingQueueOptions {
  readonly dataDir?: string;
  readonly bundleStore?: BundleStore;
  readonly provisionalStore?: ProvisionalStore;
  readonly quarantine?: QuarantineStore;
  /** Construct missing legacy stores from dataDir; disable for partial read models. */
  readonly readLegacySources?: boolean;
}

/** Maximum directory entries inspected for the canonical pending directory. */
export const RECALL_PENDING_DIR_CAP = 200;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isSafeId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 200 && SAFE_ID.test(value)
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

function isCanonicalPending(
  parsed: unknown,
  projectKey: string,
  fileName: string,
): parsed is ReviewItem {
  if (!isReviewItem(parsed)) return false;
  if (!isSafeId(parsed.id) || parsed.projectKey !== projectKey) return false;
  if (fileName !== `${parsed.id}.json`) return false;
  return parsed.status === "pending";
}

function itemFromReviewItem(item: ReviewItem, sourceOrder: number): PendingQueueItem {
  return {
    id: item.id,
    signature: item.signature,
    kind: item.kind,
    origin: "canonical",
    sourceOrder,
    title: item.title,
    description: item.summary,
    status: item.status,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    revision: item.revision,
    ...(item.reason === undefined ? {} : { reason: item.reason }),
    operations: item.operations,
    source: item.source,
    ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
    ...(item.risks === undefined ? {} : { risks: [...item.risks] }),
    ...(item.quarantine === undefined ? {} : { quarantine: item.quarantine }),
    ...(item.decision === undefined ? {} : { decision: item.decision }),
    ...(item.legacyId === undefined ? {} : { legacyId: item.legacyId }),
  };
}

function itemFromBundle(bundle: ProposalBundle, sourceOrder: number): PendingQueueItem {
  const item = reviewItemFromBundle(bundle);
  const finding = bundle.status === "pending" ? quarantineFindingForBundle(bundle) : undefined;
  const detail =
    finding === undefined ? undefined : `Quarantine rule ${finding.rule}: ${finding.preview}`;
  return {
    id: item.id,
    signature: item.signature,
    kind: item.kind,
    origin: "legacy-bundle",
    sourceOrder,
    title: item.title,
    description: item.summary,
    status: item.status,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    revision: item.revision,
    ...(item.reason === undefined ? {} : { reason: item.reason }),
    operations: item.operations,
    source: item.source,
    ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
    ...(detail === undefined ? {} : { risks: ["quarantine"], quarantine: detail, detail }),
    bundle,
  };
}

function itemFromInvalidBundle(invalid: BundleInvalidFile): PendingQueueItem {
  const detail = `${invalid.fileName}: ${invalid.reason}`;
  return {
    id: invalid.id,
    signature: "",
    kind: "bundle",
    origin: "legacy-bundle",
    sourceOrder: 0,
    title: "(unreadable bundle)",
    description: "(unreadable bundle)",
    status: "invalid",
    createdAt: "",
    updatedAt: "",
    revision: `invalid:${invalid.fileName}:${invalid.reason}`,
    operations: [],
    source: { kind: "dream" },
    detail,
    unreadable: true,
  };
}

function isPendingLegacyCandidate(candidate: ProvisionalCandidate, projectKey: string): boolean {
  return (
    candidate.projectKey === projectKey && candidate.status === "pending" && isSafeId(candidate.id)
  );
}

function itemFromCandidate(candidate: ProvisionalCandidate, sourceOrder: number): PendingQueueItem {
  const item = reviewItemFromCandidate(candidate);
  return {
    id: item.id,
    signature: item.signature,
    kind: item.kind,
    origin: "legacy-provisional",
    sourceOrder,
    title: item.title,
    description: item.summary,
    status: item.status,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    revision: item.revision,
    ...(item.reason === undefined ? {} : { reason: item.reason }),
    operations: item.operations,
    source: item.source,
    ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
    ...(item.risks === undefined ? {} : { risks: [...item.risks] }),
    ...(item.quarantine === undefined ? {} : { quarantine: item.quarantine }),
    ...(item.decision === undefined ? {} : { decision: item.decision }),
    ...(item.legacyId === undefined ? {} : { legacyId: item.legacyId }),
  };
}

interface CanonicalRead {
  readonly items: PendingQueueItem[];
  readonly invalidFiles: number;
  readonly skippedFiles: number;
}

async function readCanonicalPending(
  dir: string,
  projectKey: string,
  startOrder: number,
): Promise<CanonicalRead> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { items: [], invalidFiles: 0, skippedFiles: 0 };
    }
    return { items: [], invalidFiles: 1, skippedFiles: 0 };
  }
  const skippedFiles =
    names.length > RECALL_PENDING_DIR_CAP ? names.length - RECALL_PENDING_DIR_CAP : 0;
  if (names.length > RECALL_PENDING_DIR_CAP) names = names.slice(0, RECALL_PENDING_DIR_CAP);
  const items: PendingQueueItem[] = [];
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
    if (!isCanonicalPending(parsed, projectKey, fileName)) {
      invalidFiles += 1;
      continue;
    }
    items.push(itemFromReviewItem(parsed, order));
    order += 1;
  }
  return { items, invalidFiles, skippedFiles };
}

function mergeBundleOverlay(
  winner: PendingQueueItem,
  shadowed: PendingQueueItem,
): PendingQueueItem {
  const detail = winner.detail === undefined ? shadowed.detail : undefined;
  const risk =
    shadowed.risks?.includes("quarantine") === true && winner.risks?.includes("quarantine") !== true
      ? ["quarantine"]
      : [];
  if (detail === undefined && risk.length === 0) return winner;
  return {
    ...winner,
    ...(detail === undefined ? {} : { detail }),
    ...(risk.length === 0 ? {} : { risks: [...(winner.risks ?? []), ...risk] }),
  };
}

function dedupe(items: readonly PendingQueueItem[]): PendingQueueItem[] {
  const deduped: PendingQueueItem[] = [];
  const byId = new Map<string, number>();
  const seenSignatures = new Set<string>();
  for (const item of items) {
    const existingIndex = byId.get(item.id);
    if (existingIndex !== undefined) {
      const existing = deduped[existingIndex];
      if (existing !== undefined && existing.origin === "canonical") {
        deduped[existingIndex] = mergeBundleOverlay(existing, item);
      }
      continue;
    }
    if (item.status === "pending" && seenSignatures.has(item.signature)) continue;
    if (item.status === "pending") seenSignatures.add(item.signature);
    byId.set(item.id, deduped.length);
    deduped.push(item);
  }
  return deduped;
}

function countPending(items: readonly PendingQueueItem[]): PendingQueueCounts {
  const byOrigin: Record<PendingQueueOrigin, number> = {
    canonical: 0,
    "legacy-bundle": 0,
    "legacy-provisional": 0,
  };
  for (const item of items) {
    if (item.status !== "pending" || item.unreadable === true) continue;
    byOrigin[item.origin] += 1;
  }
  return {
    total: byOrigin.canonical + byOrigin["legacy-bundle"] + byOrigin["legacy-provisional"],
    byOrigin,
  };
}

/**
 * Read-only pending queue over the canonical review directory plus the legacy
 * bundle and provisional stores. Records source failures in the summary instead
 * of throwing so callers can keep their last view; per-item conversion failures
 * still propagate to the caller that owns the view.
 */
export class PendingQueue {
  private readonly dataDir: string | undefined;
  private readonly bundleStore: BundleStore | undefined;
  private readonly provisionalStore: ProvisionalStore | undefined;
  private readonly quarantine: QuarantineStore | undefined;

  constructor(options: PendingQueueOptions = {}) {
    this.dataDir = options.dataDir;
    const readLegacySources = options.readLegacySources !== false;
    this.bundleStore =
      options.bundleStore ??
      (readLegacySources && options.dataDir !== undefined
        ? new BundleStore(options.dataDir)
        : undefined);
    this.provisionalStore =
      options.provisionalStore ??
      (readLegacySources && options.dataDir !== undefined
        ? new ProvisionalStore(options.dataDir)
        : undefined);
    this.quarantine = options.quarantine;
  }

  async read(projectKey: string): Promise<PendingQueueRead> {
    const errors: string[] = [];
    let invalidFiles = 0;
    let skippedFiles = 0;
    let order = 0;
    const valid: PendingQueueItem[] = [];
    const invalid: PendingQueueItem[] = [];

    if (this.dataDir !== undefined) {
      const canonicalDir = join(this.dataDir, "reviews", encodeProjectKey(projectKey), "pending");
      const canonical = await readCanonicalPending(canonicalDir, projectKey, order);
      valid.push(...canonical.items);
      invalidFiles += canonical.invalidFiles;
      skippedFiles += canonical.skippedFiles;
      order += canonical.items.length;
    }

    if (this.bundleStore !== undefined) {
      let listing: Awaited<ReturnType<BundleStore["listActiveDetailed"]>> | undefined;
      try {
        listing = await this.bundleStore.listActiveDetailed(projectKey);
      } catch (error) {
        invalidFiles += 1;
        errors.push(`Could not read proposal bundles: ${errorMessage(error)}`);
      }
      if (listing !== undefined) {
        invalidFiles += listing.invalid.length;
        for (const bundle of listing.bundles) {
          const pending = bundle.status === "pending";
          valid.push(itemFromBundle(bundle, order));
          if (pending) order += 1;
        }
        for (const entry of listing.invalid) invalid.push(itemFromInvalidBundle(entry));
      }
    }

    let provisionalRefused: number | undefined;
    if (this.provisionalStore !== undefined) {
      const store = this.provisionalStore;
      let countsError: string | undefined;
      let readError: string | undefined;
      let candidates: readonly ProvisionalCandidate[] | undefined;
      if (typeof store.counts === "function") {
        try {
          provisionalRefused = (await store.counts(projectKey)).refused;
        } catch (error) {
          countsError = errorMessage(error);
        }
      }
      if (typeof store.readActive === "function") {
        try {
          const result = await store.readActive(projectKey);
          if (result.ok) {
            candidates = result.candidates;
            if (provisionalRefused === undefined) {
              provisionalRefused = result.candidates.filter(
                (candidate) => candidate.status !== "pending",
              ).length;
            }
          } else {
            invalidFiles += 1;
            if (countsError === undefined && typeof store.counts !== "function") {
              readError = `Provisional candidate pool for ${projectKey} is unreadable.`;
            }
          }
        } catch (error) {
          invalidFiles += 1;
          if (countsError === undefined && typeof store.counts !== "function") {
            readError = errorMessage(error);
          }
        }
      }
      const sourceError = countsError ?? readError;
      if (sourceError !== undefined) {
        errors.push(`Could not read provisional counts: ${sourceError}`);
      }
      if (candidates !== undefined) {
        for (const candidate of candidates) {
          if (!isPendingLegacyCandidate(candidate, projectKey)) continue;
          valid.push(itemFromCandidate(candidate, order));
          order += 1;
        }
      }
    }

    let quarantine: number | undefined;
    if (this.quarantine !== undefined) {
      try {
        const listed = await this.quarantine.list();
        if (listed.ok) quarantine = listed.records.length;
        else errors.push(`Could not read quarantine: ${listed.message}`);
      } catch (error) {
        errors.push(`Could not read quarantine: ${errorMessage(error)}`);
      }
    }

    const items = [...dedupe(valid), ...invalid];
    const counts = countPending(items);
    return {
      items,
      summary: {
        ...counts,
        invalidFiles,
        skippedFiles,
        ...(provisionalRefused === undefined ? {} : { provisionalRefused }),
        ...(quarantine === undefined ? {} : { quarantine }),
        errors,
      },
    };
  }
}
