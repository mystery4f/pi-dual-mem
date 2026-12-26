/**
 * Pending queue module: one read-only view over every pending source
 * (canonical review items, legacy proposal bundles, legacy provisional
 * candidates and the session's pending writes). It owns the canonical item
 * shape, conversion from each source, deduplication by id and signature with
 * canonical items winning, source ordering, invalid-file accounting, the
 * canonical directory cap and one summary computation including local writes.
 * Reads never take a lock, write files or run migration.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type BundleConflict,
  type BundleInvalidFile,
  listLegacyActiveBundles,
  type ProposalBundle,
} from "./bundle-store.js";
import { errorMessage } from "./errors.js";
import type { PendingOrigin, PendingProvenance, PendingWrite, PendingWrites } from "./pending.js";
import {
  expireReviewItem,
  oldestPendingDays,
  type PendingExpiryOptions,
  pendingExpireDays,
} from "./pending-expiry.js";
import { encodeProjectKey } from "./project-key.js";
import {
  countLegacyProvisional,
  type ProvisionalCandidate,
  readLegacyProvisionalActive,
} from "./provisional-store.js";
import {
  type QuarantineFinding,
  type QuarantineStore,
  scanTextForQuarantine,
} from "./quarantine.js";
import {
  isReviewItem,
  type ReviewConflict,
  type ReviewDecision,
  type ReviewEvidence,
  type ReviewItem,
  type ReviewItemKind,
  type ReviewOperation,
  type ReviewSource,
  type ReviewStatus,
  reviewItemFromBundle,
  reviewItemFromCandidate,
  reviewItemTitle,
  reviewOperationDomain,
  reviewOperationTarget,
  scanReviewConflicts,
} from "./review-store.js";
import { isConflictCopyName } from "./store/sync-conflict.js";

/** Disk-backed source labels preserved by every public projection. */
export type PendingQueueDiskOrigin = "canonical" | "legacy-bundle" | "legacy-provisional";

/** Where a pending item came from, including the session pending-write queue. */
export type PendingQueueOrigin = PendingQueueDiskOrigin | "pending-write";

/** What a pending item would act on: a whole bundle or a single entry. */
export type PendingQueueKind = ReviewItemKind;

/**
 * A canonical review status plus the invalid marker for unreadable bundle files
 * and the conflict marker for an unresolved Syncthing conflict.
 */
export type PendingQueueStatus = ReviewStatus | "invalid" | "conflict";

/** The panel's visible state for a pending item. */
export type PendingBundleState =
  | "pending"
  | "applied"
  | "rejected"
  | "refused"
  | "withdrawn"
  | "stale"
  | "invalid"
  | "quarantine"
  | "conflict"
  | "busy"
  | "rolled-back"
  | "error";

/** Bundle read metadata shown alongside the pending listing. */
export interface PendingMeta {
  readonly provisionalRefused?: number;
  readonly quarantine?: number;
  readonly loadError?: string;
}

/**
 * The normalized operation shape shared by every pending source. It carries
 * the raw fields recall prints plus the precomputed display fields the panel
 * renders, so adapters only select fields.
 */
export interface PendingQueueOperation {
  readonly action: string;
  readonly scope?: string;
  readonly domain?: string;
  readonly category?: string;
  readonly name: string;
  readonly description?: string;
  readonly content?: string;
  readonly reason?: string;
  readonly target: string;
  readonly panelScope: string;
  readonly panelDescription?: string;
  readonly panelContent?: string;
  readonly baseline: string;
  readonly diffSummary: string;
  readonly added: number;
  readonly removed: number;
}

/** One pending item normalized from every backing source. */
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
  /** Panel state after origin, status, quarantine and overlay resolution. */
  readonly state: PendingBundleState;
  /** Panel title and summary; recall uses the raw title and description above. */
  readonly displayTitle: string;
  readonly displaySummary: string;
  readonly domains: readonly string[];
  readonly sourceLabel: string;
  readonly sourceMeta?: string;
  /** PendingReviewItem.source: the source kind string when one exists. */
  readonly panelSource?: string;
  /** Pending write origin (shared pool or local queue). */
  readonly pendingOrigin?: PendingOrigin;
  readonly provenance?: PendingProvenance;
  readonly proposalOnly?: boolean;
}

/** Deduplicated pending count, its shared/local split and its per-origin split. */
export interface PendingQueueCounts {
  readonly total: number;
  readonly shared: number;
  readonly local: number;
  readonly byOrigin: Readonly<Record<PendingQueueDiskOrigin, number>>;
}

/** Read-side accounting and counter view for one pending queue read. */
export interface PendingQueueSummary extends PendingQueueCounts {
  readonly invalidFiles: number;
  readonly skippedFiles: number;
  readonly provisionalRefused?: number;
  readonly quarantine?: number;
  readonly oldestPendingDays?: number;
  readonly errors: readonly string[];
}

export interface PendingQueueRead {
  readonly items: readonly PendingQueueItem[];
  readonly summary: PendingQueueSummary;
}

export interface PendingQueueOptions {
  readonly dataDir?: string;
  readonly quarantine?: QuarantineStore;
  /** Read retired legacy directories before migration; disable for partial read models. */
  readonly readLegacySources?: boolean;
  /** Days a pending item stays live before it is read as system-withdrawn. */
  readonly expireDays?: number;
  readonly now?: () => number;
}

export interface PendingQueueReadOptions {
  /** Session pending writes included in the item list and local counts. */
  readonly pendingWrites?: PendingWrites;
  /**
   * ReviewStore listing items for the panel projection. When supplied, the
   * read returns the historical review listing order instead of the recall
   * proposal order; the summary still counts only pending disk sources and
   * local pending writes.
   */
  readonly reviewItems?: readonly ReviewItem[];
}

/** Overlay a matching legacy bundle entry applies to a review item. */
export interface PendingQueueReviewOverlay {
  readonly state: PendingBundleState;
  readonly detail?: string;
  readonly revision?: string;
  readonly unreadable?: boolean;
}

/** Maximum directory entries inspected for the canonical pending directory. */
export const RECALL_PENDING_DIR_CAP = 200;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const STATE_RANK: Record<PendingBundleState, number> = {
  pending: 0,
  quarantine: 1,
  rejected: 2,
  refused: 3,
  withdrawn: 4,
  applied: 4,
  stale: 5,
  invalid: 6,
  conflict: 7,
  busy: 8,
  "rolled-back": 9,
  error: 10,
};

function isSafeId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 200 && SAFE_ID.test(value)
  );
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

/** Adapt the queue's read accounting into the pending review metadata shape. */
export function pendingQueueMeta(summary: PendingQueueSummary): PendingMeta {
  return {
    ...(summary.provisionalRefused === undefined
      ? {}
      : { provisionalRefused: summary.provisionalRefused }),
    ...(summary.quarantine === undefined ? {} : { quarantine: summary.quarantine }),
    ...(summary.errors.length === 0 ? {} : { loadError: summary.errors.join(" ") }),
  };
}

/** Pending bundle queue items in the panel's historical state-first order. */
export function pendingBundleQueueItems(items: readonly PendingQueueItem[]): PendingQueueItem[] {
  return items
    .filter((item) => item.kind === "bundle" || item.origin === "legacy-bundle")
    .sort((left, right) => {
      const rank = STATE_RANK[left.state] - STATE_RANK[right.state];
      if (rank !== 0) return rank;
      const leftCreated = left.bundle?.createdAt ?? "";
      const rightCreated = right.bundle?.createdAt ?? "";
      if (leftCreated !== rightCreated) return leftCreated.localeCompare(rightCreated);
      return left.id.localeCompare(right.id);
    });
}

function collectDomains(operations: readonly PendingQueueOperation[]): string[] {
  const seen = new Set<string>();
  const domains: string[] = [];
  for (const operation of operations) {
    const domain = operation.domain;
    if (domain === undefined || domain === "" || seen.has(domain)) continue;
    seen.add(domain);
    domains.push(domain);
  }
  return domains;
}

function queueOperationFromReview(operation: ReviewOperation): PendingQueueOperation {
  const added = operation.diff.added;
  const removed = operation.diff.removed;
  return {
    action: operation.action,
    ...(operation.scope === undefined ? {} : { scope: operation.scope }),
    ...(operation.domain === undefined ? {} : { domain: operation.domain }),
    ...(operation.category === undefined ? {} : { category: String(operation.category) }),
    name: operation.name,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    ...(operation.content === undefined ? {} : { content: operation.content }),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
    target: reviewOperationTarget(operation),
    panelScope: reviewOperationDomain(operation),
    ...(operation.action === "delete" ? {} : { panelDescription: operation.description ?? "" }),
    ...(operation.action === "upsert" ? { panelContent: operation.content ?? "" } : {}),
    baseline: operation.baseline,
    diffSummary: `+${added} / -${removed}`,
    added,
    removed,
  };
}

function queueOperationFromPendingWrite(item: PendingWrite): PendingQueueOperation {
  const domain = item.scope === "global" ? "global" : item.scope === "profile" ? "profile" : "self";
  const deleteOperation = item.operation === "delete";
  return {
    action: item.operation,
    domain,
    name: item.id,
    ...(deleteOperation ? {} : { description: item.description }),
    target: `${domain}:${item.id}`,
    panelScope: domain,
    ...(deleteOperation ? {} : { panelDescription: item.description }),
    baseline: "unknown",
    diffSummary: deleteOperation ? "delete full entry" : "pending write",
    added: 0,
    removed: 0,
  };
}

function reviewItemScanText(item: ReviewItem): string {
  const parts: string[] = [item.summary];
  if (item.reason !== undefined && item.reason !== "") parts.push(item.reason);
  for (const operation of item.operations) {
    if (operation.reason !== undefined && operation.reason !== "") parts.push(operation.reason);
    if (operation.action === "create_domain" || operation.action === "update_domain") {
      parts.push(operation.name, operation.description ?? "");
      continue;
    }
    parts.push(operation.name);
    if (operation.action === "upsert") {
      if (operation.description !== undefined && operation.description !== "") {
        parts.push(operation.description);
      }
      parts.push(operation.content ?? "");
    }
  }
  return parts.join("\n");
}

function reviewStatusState(item: ReviewItem): PendingBundleState {
  if (item.status === "pending") {
    if (item.quarantine !== undefined || item.risks?.includes("quarantine") === true) {
      return "quarantine";
    }
    return "pending";
  }
  if (item.status === "rejected") return "rejected";
  if (item.status === "refused") return "refused";
  if (item.status === "withdrawn") return "withdrawn";
  return "applied";
}

function reviewStateFromQueueFields(item: PendingQueueItem): PendingBundleState {
  if (item.status === "conflict") return "conflict";
  if (item.status === "pending") {
    if (item.quarantine !== undefined || item.risks?.includes("quarantine") === true) {
      return "quarantine";
    }
    return "pending";
  }
  if (item.status === "rejected") return "rejected";
  if (item.status === "refused") return "refused";
  if (item.status === "withdrawn") return "withdrawn";
  if (item.status === "invalid") return "invalid";
  return "applied";
}

function bundleState(
  status: PendingQueueStatus,
  quarantine: string | undefined,
  unreadable: boolean | undefined,
): PendingBundleState {
  if (unreadable === true || status === "invalid") return "invalid";
  if (quarantine !== undefined && status === "pending") return "quarantine";
  return status as PendingBundleState;
}

function reviewSourceLabel(
  sourceKind: string,
  kind: PendingQueueKind,
  state: PendingBundleState,
): string {
  const pending = state === "pending";
  return [
    sourceKind,
    ...(kind === "single" && pending && sourceKind === "legacy" ? ["proposal-only"] : []),
  ]
    .filter((part) => part.trim() !== "")
    .join(" ");
}

function sourceMetaFor(source: ReviewSource): string | undefined {
  const meta = [source.model, source.provider, source.runId]
    .filter((part): part is string => part !== undefined && part !== "")
    .join(" ");
  return meta === "" ? undefined : meta;
}

/**
 * Convert one ReviewItem (pending, historical or freshly migrated) into the
 * canonical pending item shape. The optional overlay carries the matching
 * legacy bundle entry's state, detail, revision and readability.
 */
export function pendingQueueItemFromReview(
  item: ReviewItem,
  options: {
    readonly origin?: PendingQueueOrigin;
    readonly sourceOrder?: number;
    readonly overlay?: PendingQueueReviewOverlay;
    readonly expireDays?: number;
    readonly nowMs?: number;
  } = {},
): PendingQueueItem {
  const source = expireReviewItem(item, {
    ...(options.expireDays === undefined ? {} : { expireDays: options.expireDays }),
    ...(options.nowMs === undefined ? {} : { nowMs: options.nowMs }),
  });
  const origin = options.origin ?? "canonical";
  let reviewState = reviewStatusState(source);
  const scanFinding =
    source.kind === "bundle" && source.status === "pending" && source.quarantine === undefined
      ? scanTextForQuarantine(reviewItemScanText(source))
      : undefined;
  const scanDetail =
    scanFinding === undefined
      ? undefined
      : `Quarantine rule ${scanFinding.rule}: ${scanFinding.preview}`;
  if (reviewState === "pending" && scanDetail !== undefined) reviewState = "quarantine";
  const overlayState = options.overlay?.state;
  const state =
    reviewState === "pending" && overlayState !== undefined && overlayState !== "pending"
      ? overlayState
      : reviewState;
  const operations = source.operations.map(queueOperationFromReview);
  const risks =
    source.risks !== undefined ? [...source.risks] : state === "quarantine" ? ["quarantine"] : [];
  const sourceMeta = sourceMetaFor(source.source);
  const detail = options.overlay?.detail ?? scanDetail;
  const revision = options.overlay?.revision ?? source.revision;
  return {
    id: source.id,
    signature: source.signature,
    kind: source.kind,
    origin,
    sourceOrder: options.sourceOrder ?? 0,
    title: source.title,
    description: source.summary,
    status: source.status,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    revision,
    ...(source.reason === undefined ? {} : { reason: source.reason }),
    operations,
    source: source.source,
    ...(source.evidence === undefined ? {} : { evidence: source.evidence }),
    risks,
    ...(source.quarantine === undefined
      ? detail !== undefined && state === "quarantine"
        ? { quarantine: detail }
        : {}
      : { quarantine: source.quarantine }),
    ...(detail === undefined ? {} : { detail }),
    ...(source.decision === undefined ? {} : { decision: source.decision }),
    ...(source.legacyId === undefined ? {} : { legacyId: source.legacyId }),
    state,
    displayTitle: source.kind === "single" ? reviewItemTitle(source) : source.title,
    displaySummary: source.summary,
    domains: collectDomains(operations),
    sourceLabel: reviewSourceLabel(source.source.kind, source.kind, state),
    ...(sourceMeta === undefined ? {} : { sourceMeta }),
    panelSource: source.source.kind,
    ...(options.overlay?.unreadable === true ? { unreadable: true } : {}),
  };
}

function itemFromBundle(
  bundle: ProposalBundle,
  sourceOrder: number,
  expiry: PendingExpiryOptions,
): PendingQueueItem {
  const item = reviewItemFromBundle(bundle);
  const finding = bundle.status === "pending" ? quarantineFindingForBundle(bundle) : undefined;
  const detail =
    finding === undefined ? undefined : `Quarantine rule ${finding.rule}: ${finding.preview}`;
  const base = pendingQueueItemFromReview(item, {
    origin: "legacy-bundle",
    sourceOrder,
    expireDays: expiry.expireDays,
    nowMs: expiry.nowMs,
  });
  return {
    ...base,
    displayTitle: bundle.summary,
    displaySummary: bundle.summary,
    state: bundleState(base.status, detail, false),
    risks: detail === undefined ? [] : ["quarantine"],
    ...(detail === undefined ? {} : { quarantine: detail, detail }),
    sourceLabel: bundle.source,
    panelSource: bundle.source,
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
    state: "invalid",
    displayTitle: "(unreadable bundle)",
    displaySummary: "(unreadable bundle)",
    domains: [],
    sourceLabel: "bundle",
    risks: [],
  };
}

/** Project one unresolved legacy active bundle conflict as its own queue row. */
function itemFromBundleConflict(conflict: BundleConflict, sourceOrder: number): PendingQueueItem {
  const detail = `legacy bundle: ${conflict.reason} · copies ${conflict.copies.join(", ")}`;
  return {
    id: conflict.id,
    signature: "",
    kind: "bundle",
    origin: "legacy-bundle",
    sourceOrder,
    title: `(conflict) ${conflict.id}`,
    description: conflict.reason,
    status: "conflict",
    createdAt: "",
    updatedAt: "",
    revision: `conflict:${conflict.copies.join(",")}`,
    operations: [],
    source: { kind: "dream" },
    detail,
    state: "conflict",
    displayTitle: `(conflict) ${conflict.id}`,
    displaySummary: conflict.reason,
    domains: [],
    sourceLabel: "bundle",
    risks: [],
  };
}

function isPendingLegacyCandidate(candidate: ProvisionalCandidate, projectKey: string): boolean {
  return (
    candidate.projectKey === projectKey && candidate.status === "pending" && isSafeId(candidate.id)
  );
}

function itemFromCandidate(
  candidate: ProvisionalCandidate,
  sourceOrder: number,
  expiry: PendingExpiryOptions,
): PendingQueueItem {
  return pendingQueueItemFromReview(reviewItemFromCandidate(candidate), {
    origin: "legacy-provisional",
    sourceOrder,
    expireDays: expiry.expireDays,
    nowMs: expiry.nowMs,
  });
}

function itemFromPendingWrite(item: PendingWrite, sourceOrder: number): PendingQueueItem {
  const operation = queueOperationFromPendingWrite(item);
  const operations = [operation];
  const tags = [
    item.origin,
    item.source,
    item.provenance,
    item.proposalOnly === true ? "proposal-only" : undefined,
  ]
    .filter((part): part is string => part !== undefined && part.trim() !== "")
    .join(" ");
  const evidence = item.evidence === undefined ? undefined : { recordIds: [], note: item.evidence };
  return {
    id: item.id,
    signature: `pending-write:${item.id}`,
    kind: "single",
    origin: "pending-write",
    sourceOrder,
    title: item.description,
    description: item.description,
    status: "pending",
    createdAt: item.createdAt,
    updatedAt: item.createdAt,
    revision: item.createdAt,
    operations,
    source: { kind: item.source ?? "heuristic" },
    ...(evidence === undefined ? {} : { evidence }),
    risks: [],
    state: "pending",
    displayTitle: item.description,
    displaySummary: item.description,
    domains: collectDomains(operations),
    sourceLabel: tags,
    ...(item.source === undefined ? {} : { panelSource: item.source }),
    pendingOrigin: item.origin,
    ...(item.provenance === undefined ? {} : { provenance: item.provenance }),
    ...(item.proposalOnly === true ? { proposalOnly: true } : {}),
  };
}

interface CanonicalRead {
  readonly items: PendingQueueItem[];
  readonly invalidFiles: number;
  readonly skippedFiles: number;
}

function itemFromInvalidCanonicalFile(fileName: string, reason: string): PendingQueueItem {
  const detail = `${fileName}: ${reason}`;
  const id = fileName.replace(/\.json$/, "");
  return {
    id,
    signature: "",
    kind: "bundle",
    origin: "canonical",
    sourceOrder: 0,
    title: "(unreadable review item)",
    description: "(unreadable review item)",
    status: "invalid",
    createdAt: "",
    updatedAt: "",
    revision: `invalid:${fileName}:${reason}`,
    operations: [],
    source: { kind: "dream" },
    detail,
    unreadable: true,
    state: "invalid",
    displayTitle: "(unreadable review item)",
    displaySummary: "(unreadable review item)",
    domains: [],
    sourceLabel: "canonical",
    risks: [],
  };
}

async function readHistoryItemIds(dir: string): Promise<ReadonlySet<string>> {
  try {
    const names = await readdir(dir);
    return new Set(
      names
        .filter((name) => name.endsWith(".json") && !isConflictCopyName(name))
        .map((name) => name.slice(0, -5)),
    );
  } catch {
    return new Set();
  }
}

/**
 * Project one unresolved Syncthing conflict as its own queue row: the id stays
 * visible with state `conflict`, never silently picked, and counts as pending
 * work in the status bar.
 */
function itemFromReviewConflict(conflict: ReviewConflict, sourceOrder: number): PendingQueueItem {
  const representative = conflict.canonical ?? conflict.copies[0]?.item;
  if (representative === undefined) {
    const fileName = `${conflict.id}.json`;
    return itemFromInvalidCanonicalFile(fileName, conflict.reason);
  }
  const base = pendingQueueItemFromReview(representative, {
    origin: "canonical",
    sourceOrder,
  });
  const detail = `${conflict.directory}: ${conflict.reason} · copies ${conflict.copies
    .map((copy) => copy.name)
    .join(", ")}`;
  return {
    ...base,
    status: "conflict",
    state: "conflict",
    detail,
    revision: `conflict:${conflict.copies.map((copy) => copy.name).join(",")}`,
    sourceLabel: reviewSourceLabel(representative.source.kind, representative.kind, "conflict"),
  };
}

async function readCanonicalConflicts(
  root: string,
  startOrder: number,
): Promise<PendingQueueItem[]> {
  const items: PendingQueueItem[] = [];
  let order = startOrder;
  for (const directory of ["pending", "history"] as const) {
    const scan = await scanReviewConflicts(join(root, directory), directory).catch(() => ({
      conflicts: [] as ReviewConflict[],
    }));
    for (const conflict of scan.conflicts) {
      items.push(itemFromReviewConflict(conflict, order));
      order += 1;
    }
  }
  return items;
}

async function readCanonicalPending(
  dir: string,
  projectKey: string,
  startOrder: number,
  decidedIds: ReadonlySet<string>,
  expiry: PendingExpiryOptions,
): Promise<CanonicalRead> {
  let names: string[];
  try {
    names = (await readdir(dir))
      .filter((name) => name.endsWith(".json") && !isConflictCopyName(name))
      .sort();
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
    let reason: string | undefined;
    let stale = false;
    try {
      parsed = JSON.parse(await readFile(join(dir, fileName), "utf8"));
    } catch {
      reason = "Invalid JSON";
    }
    if (reason === undefined) {
      if (!isReviewItem(parsed)) reason = "Invalid ReviewItem v2 shape";
      else if (!isSafeId(parsed.id) || parsed.projectKey !== projectKey) {
        reason = "Invalid ReviewItem v2 shape";
      } else if (fileName !== `${parsed.id}.json`) {
        reason = "File name does not match ReviewItem id";
      } else if (decidedIds.has(parsed.id)) {
        // Stale pending copy left when a crash interrupted a decision write after
        // history recorded it; history is authoritative, so skip the copy.
        stale = true;
      } else if (parsed.status !== "pending") {
        reason = "ReviewItem is not pending";
      }
    }
    if (stale) continue;
    if (reason !== undefined) {
      invalidFiles += 1;
      items.push(itemFromInvalidCanonicalFile(fileName, reason));
      continue;
    }
    const valid = parsed as ReviewItem;
    items.push(
      pendingQueueItemFromReview(valid, {
        origin: "canonical",
        sourceOrder: order,
        expireDays: expiry.expireDays,
        nowMs: expiry.nowMs,
      }),
    );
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
  const merged: PendingQueueItem = {
    ...winner,
    ...(detail === undefined ? {} : { detail }),
    ...(risk.length === 0 ? {} : { risks: [...(winner.risks ?? []), ...risk] }),
  };
  if (merged.origin === "canonical") {
    const state = reviewStateFromQueueFields(merged);
    return {
      ...merged,
      state,
      sourceLabel: reviewSourceLabel(merged.source.kind, merged.kind, state),
    };
  }
  return merged;
}

function dedupe(items: readonly PendingQueueItem[]): PendingQueueItem[] {
  const deduped: PendingQueueItem[] = [];
  const byId = new Map<string, number>();
  const seenSignatures = new Set<string>();
  for (const item of items) {
    const existingIndex = byId.get(item.id);
    if (existingIndex !== undefined) {
      const existing = deduped[existingIndex];
      if (existing !== undefined && existing.status !== "conflict" && item.status === "conflict") {
        deduped[existingIndex] = item;
      } else if (existing !== undefined && existing.origin === "canonical") {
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

function countPending(
  items: readonly PendingQueueItem[],
): Readonly<Record<PendingQueueDiskOrigin, number>> {
  const byOrigin: Record<PendingQueueDiskOrigin, number> = {
    canonical: 0,
    "legacy-bundle": 0,
    "legacy-provisional": 0,
  };
  for (const item of items) {
    if (item.origin === "pending-write") continue;
    if (item.status !== "pending" && item.status !== "conflict") continue;
    if (item.unreadable === true) continue;
    byOrigin[item.origin] += 1;
  }
  return byOrigin;
}

function buildReadItems(
  diskItems: readonly PendingQueueItem[],
  pendingWrites: readonly PendingWrite[] | undefined,
  reviewItems: readonly ReviewItem[] | undefined,
  expiry: PendingExpiryOptions,
): PendingQueueItem[] {
  const writes = pendingWrites ?? [];
  if (reviewItems === undefined) {
    const items = [...diskItems];
    const seen = new Set(items.map((item) => item.id));
    let order = items.length;
    for (const write of writes) {
      if (seen.has(write.id)) continue;
      seen.add(write.id);
      items.push(itemFromPendingWrite(write, order));
      order += 1;
    }
    return items;
  }
  const canonicalById = new Map<string, PendingQueueItem>();
  const conflictById = new Map<string, PendingQueueItem>();
  const bundleById = new Map<string, PendingQueueItem>();
  for (const item of diskItems) {
    if (item.origin === "canonical" && item.status === "conflict") conflictById.set(item.id, item);
    else if (item.origin === "canonical") canonicalById.set(item.id, item);
    else if (item.origin === "legacy-bundle") bundleById.set(item.id, item);
  }
  const items: PendingQueueItem[] = [];
  const seen = new Set<string>();
  const writesById = new Map(writes.map((write) => [write.id, write]));
  for (const reviewItem of reviewItems) {
    const conflicted = conflictById.get(reviewItem.id);
    if (conflicted !== undefined) {
      items.push(conflicted);
      seen.add(conflicted.id);
      continue;
    }
    const matchingWrite =
      reviewItem.status === "pending" ? writesById.get(reviewItem.id) : undefined;
    if (matchingWrite !== undefined) {
      const converted = itemFromPendingWrite(matchingWrite, items.length);
      items.push(converted);
      seen.add(converted.id);
      continue;
    }
    const queued = reviewItem.status === "pending" ? canonicalById.get(reviewItem.id) : undefined;
    if (queued !== undefined) {
      items.push(queued);
      seen.add(queued.id);
      continue;
    }
    const bundle = bundleById.get(reviewItem.id);
    const overlay: PendingQueueReviewOverlay | undefined =
      bundle === undefined
        ? undefined
        : {
            state: bundle.state,
            ...(bundle.detail === undefined ? {} : { detail: bundle.detail }),
            ...(bundle.revision === undefined ? {} : { revision: bundle.revision }),
            ...(bundle.unreadable === true ? { unreadable: true } : {}),
          };
    const converted = pendingQueueItemFromReview(reviewItem, {
      origin: "canonical",
      sourceOrder: items.length,
      ...(overlay === undefined ? {} : { overlay }),
      ...(expiry.expireDays === undefined ? {} : { expireDays: expiry.expireDays }),
      ...(expiry.nowMs === undefined ? {} : { nowMs: expiry.nowMs }),
    });
    items.push(converted);
    seen.add(converted.id);
  }
  for (const bundleItem of pendingBundleQueueItems(diskItems)) {
    if (seen.has(bundleItem.id)) continue;
    items.push(bundleItem);
    seen.add(bundleItem.id);
  }
  for (const write of writes) {
    if (seen.has(write.id)) continue;
    items.push(itemFromPendingWrite(write, items.length));
    seen.add(write.id);
  }
  return items;
}

/**
 * Read-only pending queue over the canonical review directory plus the legacy
 * bundle and provisional stores. Records source failures in the summary instead
 * of throwing so callers can keep their last view; per-item conversion failures
 * still propagate to the caller that owns the view.
 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readCanonicalRefusedCount(dir: string, projectKey: string): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let refused = 0;
  for (const name of names) {
    if (!name.endsWith(".json") || isConflictCopyName(name)) continue;
    try {
      const parsed: unknown = JSON.parse(await readFile(join(dir, name), "utf8"));
      if (
        isReviewItem(parsed) &&
        parsed.projectKey === projectKey &&
        parsed.kind === "single" &&
        (parsed.status === "refused" || parsed.status === "rejected")
      ) {
        refused += 1;
      }
    } catch {
      // Invalid canonical files are reported by the review store, not counts.
    }
  }
  return refused;
}

export class PendingQueue {
  private readonly dataDir: string | undefined;
  private readonly readLegacySources: boolean;
  private readonly quarantine: QuarantineStore | undefined;
  private readonly expireDays: number;
  private readonly now: () => number;

  constructor(options: PendingQueueOptions = {}) {
    this.dataDir = options.dataDir;
    this.readLegacySources = options.readLegacySources !== false;
    this.quarantine = options.quarantine;
    this.expireDays = pendingExpireDays(options.expireDays);
    this.now = options.now ?? Date.now;
  }

  /** Canonical read over session pending writes only, without touching disk. */
  static localRead(pendingWrites?: PendingWrites): PendingQueueRead {
    const writes = pendingWrites?.list() ?? [];
    const items = writes.map((write, index) => itemFromPendingWrite(write, index));
    let shared = 0;
    let local = 0;
    const seen = new Set<string>();
    for (const write of writes) {
      if (seen.has(write.id)) continue;
      seen.add(write.id);
      if (write.origin === "shared") shared += 1;
      else local += 1;
    }
    const oldest = oldestPendingDays(
      items.filter((item) => item.status === "pending").map((item) => item.createdAt),
      Date.now(),
    );
    return {
      items,
      summary: {
        total: shared + local,
        shared,
        local,
        byOrigin: { canonical: 0, "legacy-bundle": 0, "legacy-provisional": 0 },
        invalidFiles: 0,
        skippedFiles: 0,
        ...(oldest === undefined || oldest === 0 ? {} : { oldestPendingDays: oldest }),
        errors: [],
      },
    };
  }

  async read(projectKey: string, options: PendingQueueReadOptions = {}): Promise<PendingQueueRead> {
    const errors: string[] = [];
    let invalidFiles = 0;
    let skippedFiles = 0;
    let order = 0;
    const valid: PendingQueueItem[] = [];
    const invalid: PendingQueueItem[] = [];

    const nowMs = this.now();
    const expiry: PendingExpiryOptions = { expireDays: this.expireDays, nowMs };
    let migrated = false;
    if (this.dataDir !== undefined) {
      const root = join(this.dataDir, "reviews", encodeProjectKey(projectKey));
      migrated = await pathExists(join(root, "migrated-v2.json"));
      const canonicalDir = join(root, "pending");
      const decidedIds = await readHistoryItemIds(join(root, "history"));
      const canonical = await readCanonicalPending(
        canonicalDir,
        projectKey,
        order,
        decidedIds,
        expiry,
      );
      valid.push(...canonical.items);
      invalidFiles += canonical.invalidFiles;
      skippedFiles += canonical.skippedFiles;
      order += canonical.items.length;
      const conflicts = await readCanonicalConflicts(root, order);
      valid.push(...conflicts);
      order += conflicts.length;
    }

    const readLegacy = this.dataDir !== undefined && this.readLegacySources && !migrated;
    if (readLegacy && this.dataDir !== undefined) {
      try {
        const listing = await listLegacyActiveBundles(this.dataDir, projectKey);
        invalidFiles += listing.invalid.length;
        for (const bundle of listing.bundles) {
          const pending = bundle.status === "pending";
          valid.push(itemFromBundle(bundle, order, expiry));
          if (pending) order += 1;
        }
        for (const conflict of listing.conflicts) {
          valid.push(itemFromBundleConflict(conflict, order));
          order += 1;
        }
        for (const entry of listing.invalid) invalid.push(itemFromInvalidBundle(entry));
      } catch (error) {
        invalidFiles += 1;
        errors.push(`Could not read proposal bundles: ${errorMessage(error)}`);
      }
    }

    let provisionalRefused: number | undefined;
    if (readLegacy && this.dataDir !== undefined) {
      let countsError: string | undefined;
      let candidates: readonly ProvisionalCandidate[] | undefined;
      try {
        provisionalRefused = (await countLegacyProvisional(this.dataDir, projectKey)).refused;
      } catch (error) {
        countsError = errorMessage(error);
      }
      try {
        const result = await readLegacyProvisionalActive(this.dataDir, projectKey);
        if (result.ok) {
          candidates = result.candidates;
          if (provisionalRefused === undefined) {
            provisionalRefused = result.candidates.filter(
              (candidate) => candidate.status !== "pending",
            ).length;
          }
        } else {
          invalidFiles += 1;
        }
      } catch {
        invalidFiles += 1;
      }
      if (countsError !== undefined) {
        errors.push(`Could not read provisional counts: ${countsError}`);
      }
      if (candidates !== undefined) {
        for (const candidate of candidates) {
          if (!isPendingLegacyCandidate(candidate, projectKey)) continue;
          valid.push(itemFromCandidate(candidate, order, expiry));
          order += 1;
        }
      }
    } else if (this.dataDir !== undefined) {
      if (options.reviewItems !== undefined) {
        provisionalRefused = options.reviewItems.filter(
          (item) =>
            item.kind === "single" && (item.status === "refused" || item.status === "rejected"),
        ).length;
      } else {
        provisionalRefused = await readCanonicalRefusedCount(
          join(this.dataDir, "reviews", encodeProjectKey(projectKey), "history"),
          projectKey,
        );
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

    const diskItems = [...dedupe(valid), ...invalid];
    const byOrigin = countPending(diskItems);
    const shared = byOrigin.canonical + byOrigin["legacy-bundle"] + byOrigin["legacy-provisional"];
    const pendingIds = new Set(
      diskItems
        .filter((item) => item.status === "pending" && item.unreadable !== true)
        .map((item) => item.id),
    );
    const writes = options.pendingWrites?.list() ?? [];
    const localIds = new Set<string>();
    for (const write of writes) {
      if (write.origin !== "local" || pendingIds.has(write.id)) continue;
      localIds.add(write.id);
    }
    const local = localIds.size;
    const items = buildReadItems(
      diskItems,
      options.pendingWrites === undefined ? undefined : writes,
      options.reviewItems,
      expiry,
    );
    const oldest = oldestPendingDays(
      items
        .filter((item) => item.status === "pending" && item.unreadable !== true)
        .map((item) => item.createdAt),
      nowMs,
    );
    return {
      items,
      summary: {
        total: shared + local,
        shared,
        local,
        byOrigin,
        invalidFiles,
        skippedFiles,
        ...(provisionalRefused === undefined ? {} : { provisionalRefused }),
        ...(quarantine === undefined ? {} : { quarantine }),
        ...(oldest === undefined || oldest === 0 ? {} : { oldestPendingDays: oldest }),
        errors,
      },
    };
  }
}
