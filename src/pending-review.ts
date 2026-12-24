/**
 * Pending review module: one plain item shape and one interface object for the
 * three sources of pending changes (session pending writes, proposal bundles and
 * canonical review items). It owns the full lifecycle: collection, summary,
 * metadata, reconciliation, confirmation and rejection, including the review
 * lock, reconcile-before-action and stale handling.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type BundleOperation, BundleStore, type ProposalBundle } from "./bundle-store.js";
import {
  type BundleTransactionOptions,
  confirmBundle,
  rejectBundle,
} from "./bundle-transaction.js";
import { resolveCaptureProject } from "./capture-store.js";
import type { ChangeLog } from "./changes.js";
import type { DualMemConfig } from "./config.js";
import type { DomainStores } from "./domain-stores.js";
import {
  type PendingOrigin,
  type PendingProvenance,
  type PendingSummary,
  type PendingToolResult,
  type PendingWrite,
  PendingWriteStaleError,
  type PendingWrites,
  pendingCounts,
  reconcileSharedPending,
} from "./pending.js";
import {
  bundleFailureState,
  type PendingBundleEntry,
  type PendingBundleState,
  type PendingMeta,
  pendingBundleEntriesFromQueue,
  pendingBundleQueueItems,
  pendingQueueMeta,
  quarantineFindingForBundle,
} from "./pending-bundles.js";
import { PendingQueue, type PendingQueueItem, type PendingQueueRead } from "./pending-queue.js";
import {
  createSharedPendingWrite,
  type ProvisionalCandidateExecutor,
} from "./pending-reconcile.js";
import type { ProvenanceStore } from "./provenance.js";
import { ProvisionalStore } from "./provisional-store.js";
import type { QuarantineStore } from "./quarantine.js";
import {
  type RejectionInput,
  type ReviewEvidence,
  type ReviewItem,
  type ReviewOperation,
  type ReviewStore,
  reviewItemTitle,
  reviewOperationDomain,
  reviewOperationFromBundle,
  reviewOperationTarget,
} from "./review-store.js";
import type { SnapshotService } from "./snapshot.js";
import type { UsageStore } from "./usage.js";

/** One pending review item kind: the three sources it can come from. */
export type PendingReviewKind = "pending-write" | "bundle" | "review-item";

/** How the item is acted on in the panel: a single item or a whole bundle. */
export type PendingReviewShape = "single" | "bundle";

export interface PendingReviewOperation {
  readonly action: string;
  readonly target: string;
  readonly scope: string;
  readonly name: string;
  readonly domain?: string;
  readonly category?: string;
  readonly description?: string;
  readonly content?: string;
  readonly reason?: string;
  readonly baseline: string;
  readonly diffSummary: string;
  readonly added: number;
  readonly removed: number;
}

/**
 * The only pending review data shape: flat display fields built from whichever
 * backing store produced the item.
 */
export interface PendingReviewItem {
  readonly id: string;
  readonly kind: PendingReviewKind;
  readonly shape: PendingReviewShape;
  readonly title: string;
  readonly summary: string;
  readonly state: PendingBundleState;
  readonly stateDetail?: string;
  readonly revision?: string;
  readonly operations: readonly PendingReviewOperation[];
  readonly domains: readonly string[];
  readonly reason?: string;
  readonly evidence?: ReviewEvidence;
  readonly risks: readonly string[];
  readonly quarantine?: string;
  readonly decision?: ReviewItem["decision"];
  readonly sourceLabel: string;
  readonly sourceMeta?: string;
  readonly source?: string;
  /** Present only for session pending writes: shared pool or local queue. */
  readonly origin?: PendingOrigin;
  readonly provenance?: PendingProvenance;
  readonly proposalOnly?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly unreadable?: boolean;
}

export interface PendingActionResult {
  readonly ok: boolean;
  readonly message: string;
  readonly state?: PendingBundleState;
}

/** Everything the pending review module needs from the extension wiring. */
export interface PendingReviewDeps {
  readonly pendingWrites: PendingWrites;
  readonly provisionalStore: ProvisionalStore;
  readonly bundleStore: BundleStore;
  readonly reviewStore: ReviewStore;
  readonly quarantine?: QuarantineStore;
  readonly domainStores: DomainStores;
  readonly changeLog?: ChangeLog;
  readonly provenance?: ProvenanceStore;
  readonly usage?: UsageStore;
  readonly snapshots: SnapshotService;
  readonly getConfig: () => DualMemConfig;
  readonly userConfigPath: string;
  /** Dream candidate executor used by shared pending write closures. */
  readonly executeProvisionalCandidate: ProvisionalCandidateExecutor;
  /** Refresh extension state after a pending item changes (status widget, snapshot refs). */
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
  /** Select the resolved project in shared dream state. */
  readonly onProjectSelected?: (projectKey: string) => void;
  /** Record reconciliation diagnostics after a shared-pool pull. */
  readonly onReconciled?: (
    ctx: ExtensionContext,
    outcome: {
      readonly ok: boolean;
      readonly projectKey?: string;
      readonly shared: number;
      readonly local: number;
    },
  ) => Promise<void> | void;
}

/** The single interface the command layer and the panel depend on. */
export interface PendingReview {
  /** Pull the authoritative shared pool and remember the current context. */
  reconcile(ctx: ExtensionContext): Promise<void>;
  /** Reconcile and reload the cached items, metadata and summary. */
  refresh(ctx: ExtensionContext): Promise<void>;
  /** Cached plain items, optionally limited to one kind. */
  listItems(kind?: PendingReviewKind): readonly PendingReviewItem[];
  /** Cached metadata from the last refresh. */
  meta(): PendingMeta | undefined;
  /** Cached live pending summary. */
  summary(): PendingSummary;
  /** Confirm one item by id. */
  confirm(id: string): Promise<PendingActionResult>;
  /** Reject one item by id, passing an optional rejection code and note. */
  reject(id: string, rejection?: RejectionInput): Promise<PendingActionResult>;
}

export { RECALL_PENDING_DIR_CAP } from "./pending-queue.js";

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

function proposalFromQueueItem(item: PendingQueueItem): RecallPendingProposal {
  return {
    id: item.id,
    signature: item.signature,
    source: item.origin,
    sourceOrder: item.sourceOrder,
    title: item.title,
    summary: item.description,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(item.reason === undefined ? {} : { reason: item.reason }),
    operations: item.operations.map((operation) => ({
      action: operation.action,
      ...(operation.scope === undefined ? {} : { scope: operation.scope }),
      ...(operation.domain === undefined ? {} : { domain: operation.domain }),
      ...(operation.category === undefined ? {} : { category: String(operation.category) }),
      name: operation.name,
      ...(operation.description === undefined ? {} : { description: operation.description }),
      ...(operation.content === undefined ? {} : { content: operation.content }),
      ...(operation.reason === undefined ? {} : { reason: operation.reason }),
    })),
  };
}

interface PendingCollectionStores {
  readonly bundleStore?: BundleStore;
  readonly provisionalStore?: ProvisionalStore;
}

function pendingQueueFor(
  config: DualMemConfig,
  stores: PendingCollectionStores = {},
): PendingQueue {
  return new PendingQueue({
    dataDir: config.dataDir,
    bundleStore: stores.bundleStore ?? new BundleStore(config.dataDir),
    provisionalStore: stores.provisionalStore ?? new ProvisionalStore(config.dataDir),
  });
}

async function collectPendingRead(
  config: DualMemConfig,
  projectKey: string,
  stores: PendingCollectionStores = {},
): Promise<RecallPendingReadResult> {
  const read = await pendingQueueFor(config, stores).read(projectKey);
  return {
    proposals: read.items
      .filter((item) => item.status === "pending" && item.unreadable !== true)
      .map(proposalFromQueueItem),
    invalidFiles: read.summary.invalidFiles,
    skippedFiles: read.summary.skippedFiles,
  };
}

/**
 * Read pending proposals from canonical and legacy queues in canonical-first
 * priority order, deduplicated by id and by signature (canonical wins). This
 * stays read-only: it never takes a review lock and never runs migration.
 */
export async function readRecallPending(
  config: DualMemConfig,
  projectKey: string,
): Promise<RecallPendingReadResult> {
  return collectPendingRead(config, projectKey);
}

function queuePendingSummary(pendingWrites: PendingWrites | undefined): PendingSummary {
  return pendingCounts(pendingWrites?.list() ?? []);
}

async function pendingSummaryFrom(
  config: DualMemConfig | undefined,
  projectKey: string | undefined,
  pendingWrites: PendingWrites | undefined,
  stores: PendingCollectionStores = {},
): Promise<PendingSummary> {
  if (config === undefined || projectKey === undefined) return queuePendingSummary(pendingWrites);
  try {
    const read = await pendingQueueFor(config, stores).read(projectKey);
    const proposalIds = new Set(
      read.items
        .filter((item) => item.status === "pending" && item.unreadable !== true)
        .map((item) => item.id),
    );
    const localIds = new Set<string>();
    for (const item of pendingWrites?.list() ?? []) {
      if (item.origin !== "local" || proposalIds.has(item.id)) continue;
      localIds.add(item.id);
    }
    const shared = read.summary.total;
    const local = localIds.size;
    return { total: shared + local, shared, local };
  } catch {
    return queuePendingSummary(pendingWrites);
  }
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
  return pendingSummaryFrom(config, projectKey, pendingWrites);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isStalePendingResult(details: unknown): boolean {
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { stale?: unknown }).stale === true
  );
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

function reviewStatusStateFromQueue(item: PendingQueueItem): PendingBundleState {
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

function reviewItemTitleFromQueue(item: PendingQueueItem): string {
  const operation = item.kind === "single" ? item.operations[0] : undefined;
  return operation === undefined
    ? item.title
    : `${operation.action} ${reviewOperationTarget(operation)}`;
}

function operationFromReview(operation: ReviewOperation): PendingReviewOperation {
  const action = operation.action;
  return {
    action,
    target: reviewOperationTarget(operation),
    scope: reviewOperationDomain(operation),
    name: operation.name,
    ...(operation.domain === undefined ? {} : { domain: operation.domain }),
    ...(operation.category === undefined ? {} : { category: operation.category }),
    ...(action === "delete" ? {} : { description: operation.description ?? "" }),
    ...(action === "upsert" ? { content: operation.content ?? "" } : {}),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
    baseline: operation.baseline,
    diffSummary: `+${operation.diff.added} / -${operation.diff.removed}`,
    added: operation.diff.added,
    removed: operation.diff.removed,
  };
}

function operationFromBundle(operation: BundleOperation): PendingReviewOperation {
  return operationFromReview(reviewOperationFromBundle(operation));
}

function legacyOperation(item: PendingWrite): PendingReviewOperation {
  const domain = item.scope === "global" ? "global" : item.scope === "profile" ? "profile" : "self";
  return {
    action: item.operation,
    target: `${domain}:${item.id}`,
    scope: domain,
    name: item.id,
    domain,
    ...(item.operation === "delete" ? {} : { description: item.description }),
    baseline: "unknown",
    diffSummary: item.operation === "delete" ? "delete full entry" : "pending write",
    added: 0,
    removed: 0,
  };
}

function collectDomains(operations: readonly PendingReviewOperation[]): string[] {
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

/** The shared blocked-action message used by both the panel and module actions. */
export function pendingReviewBlockedReason(
  item: PendingReviewItem,
  state: PendingBundleState,
  action: "confirm" | "reject",
): string | undefined {
  const verb = action === "confirm" ? "confirmed" : "rejected";
  const label = item.shape === "bundle" ? "Bundle" : "Item";
  if (item.unreadable) {
    if (action === "confirm") {
      return `Bundle ${item.id} is invalid and cannot be confirmed; repair or remove the active bundle file.`;
    }
    return `Bundle ${item.id} is invalid and cannot be rejected.`;
  }
  if (state === "invalid" && (action === "confirm" || item.unreadable)) {
    return `${label} ${item.id} is invalid and cannot be ${verb}.`;
  }
  if (state === "refused") {
    return `${label} ${item.id} was already refused; there is nothing to ${action}.`;
  }
  if (state === "rejected") {
    return `${label} ${item.id} was already rejected; there is nothing to ${action}.`;
  }
  if (state === "withdrawn") {
    return `${label} ${item.id} was already withdrawn; there is nothing to ${action}.`;
  }
  if (state === "applied") {
    return `${label} ${item.id} was already applied; there is nothing to ${action}.`;
  }
  if (state === "quarantine" && action === "confirm") {
    return `${label} ${item.id} is quarantined by the memory safety scan; reject it or review the source before confirming.`;
  }
  return undefined;
}

/** One status detail line per pending write item, matching the legacy queue format. */
export function formatPendingReviewDetails(items: readonly PendingReviewItem[]): string[] {
  return items.map((item) => {
    const tags: string[] = [];
    if (item.provenance !== undefined) tags.push(item.provenance);
    if (item.proposalOnly === true) tags.push("proposal-only");
    const tag = tags.length === 0 ? "" : ` [${tags.join(", ")}]`;
    return `- ${item.id}${tag} · ${item.title}`;
  });
}

export class PendingReviewService implements PendingReview {
  private ctx: ExtensionContext | undefined;
  private projectKey: string | undefined;
  private queueItems: readonly PendingQueueItem[] = [];
  private queueBundleItems: readonly PendingQueueItem[] = [];
  private bundleEntries: PendingBundleEntry[] = [];
  private reviewItems: ReviewItem[] = [];
  private metaCache: PendingMeta | undefined;
  private summaryCache: PendingSummary = { total: 0, shared: 0, local: 0 };

  constructor(private readonly deps: PendingReviewDeps) {}

  async refresh(ctx: ExtensionContext): Promise<void> {
    await this.resolveProject(ctx);
    await this.loadListing();
    await this.reconcilePool(ctx);
  }

  async reconcile(ctx: ExtensionContext): Promise<void> {
    await this.resolveProject(ctx);
    await this.reconcilePool(ctx);
  }

  private async resolveProject(ctx: ExtensionContext): Promise<string | undefined> {
    this.ctx = ctx;
    const config = this.deps.getConfig();
    let projectKey: string | undefined;
    try {
      const project = await resolveCaptureProject(ctx.cwd, {
        projectKey: config.projectKey,
        aliases: config.projectAliases,
      });
      projectKey = project.projectKey;
    } catch {
      projectKey = undefined;
    }
    this.projectKey = projectKey;
    return projectKey;
  }

  private async reconcilePool(ctx: ExtensionContext): Promise<void> {
    const config = this.deps.getConfig();
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      this.summaryCache = pendingCounts(this.deps.pendingWrites.list());
      return;
    }
    try {
      this.deps.onProjectSelected?.(projectKey);
    } catch {
      // Selecting the shared project is best effort.
    }
    const ok = await reconcileSharedPending(
      this.deps.provisionalStore,
      projectKey,
      this.deps.pendingWrites,
      (candidate) =>
        createSharedPendingWrite(candidate, {
          ctx,
          getConfig: this.deps.getConfig,
          domainStores: this.deps.domainStores,
          ...(this.deps.changeLog === undefined ? {} : { changeLog: this.deps.changeLog }),
          ...(this.deps.provenance === undefined ? {} : { provenance: this.deps.provenance }),
          ...(this.deps.usage === undefined ? {} : { usage: this.deps.usage }),
          onChanged: this.deps.onChanged,
          provisionalStore: this.deps.provisionalStore,
          executeProvisionalCandidate: this.deps.executeProvisionalCandidate,
        }),
    ).catch(() => false);
    const counts = pendingCounts(this.deps.pendingWrites.list());
    try {
      await this.deps.onReconciled?.(ctx, {
        ok,
        projectKey,
        shared: counts.shared,
        local: counts.local,
      });
    } catch {
      // Diagnostics never break reconciliation.
    }
    try {
      this.summaryCache = await pendingSummaryFrom(config, projectKey, this.deps.pendingWrites, {
        bundleStore: this.deps.bundleStore,
        provisionalStore: this.deps.provisionalStore,
      });
    } catch {
      this.summaryCache = counts;
    }
  }

  listItems(kind?: PendingReviewKind): readonly PendingReviewItem[] {
    if (kind === "pending-write") {
      return this.deps.pendingWrites.list().map((item) => this.itemFromPendingWrite(item));
    }
    const items: PendingReviewItem[] = [];
    const seen = new Set<string>();
    const bundleById = new Map(this.bundleEntries.map((entry) => [entry.id, entry]));
    const queuedCanonical = new Map<string, PendingQueueItem>();
    for (const item of this.queueItems) {
      if (item.origin === "canonical") queuedCanonical.set(item.id, item);
    }
    for (const reviewItem of this.reviewItems) {
      const queued =
        reviewItem.status === "pending" ? queuedCanonical.get(reviewItem.id) : undefined;
      items.push(
        queued === undefined
          ? this.itemFromReview(reviewItem, bundleById.get(reviewItem.id))
          : this.itemFromQueue(queued),
      );
      seen.add(reviewItem.id);
    }
    for (const queueItem of this.queueBundleItems) {
      if (seen.has(queueItem.id)) continue;
      items.push(this.itemFromQueue(queueItem));
    }
    for (const pending of this.deps.pendingWrites.list()) {
      if (seen.has(pending.id)) continue;
      items.push(this.itemFromPendingWrite(pending));
    }
    return kind === undefined ? items : items.filter((item) => item.kind === kind);
  }

  meta(): PendingMeta | undefined {
    return this.metaCache;
  }

  summary(): PendingSummary {
    return this.summaryCache;
  }

  async confirm(id: string): Promise<PendingActionResult> {
    return this.runAction("confirm", id);
  }

  async reject(id: string, rejection?: RejectionInput): Promise<PendingActionResult> {
    return this.runAction("reject", id, rejection);
  }

  private async loadListing(): Promise<void> {
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      this.queueItems = [];
      this.queueBundleItems = [];
      this.bundleEntries = [];
      this.reviewItems = [];
      this.metaCache = undefined;
      return;
    }
    const config = this.deps.getConfig();
    let read: PendingQueueRead;
    try {
      read = await new PendingQueue({
        dataDir: config.dataDir,
        bundleStore: this.deps.bundleStore,
        provisionalStore: this.deps.provisionalStore,
        ...(this.deps.quarantine === undefined ? {} : { quarantine: this.deps.quarantine }),
      }).read(projectKey);
    } catch (error) {
      this.queueItems = [];
      this.queueBundleItems = [];
      this.bundleEntries = [];
      this.reviewItems = [];
      this.metaCache = { loadError: errorMessage(error) };
      return;
    }
    const queueBundleItems = pendingBundleQueueItems(read.items);
    let meta: PendingMeta | undefined = pendingQueueMeta(read.summary);
    let reviewItems: ReviewItem[] = [];
    try {
      const listing = await this.deps.reviewStore.listDetailed(projectKey);
      reviewItems = [...listing.pending, ...listing.history];
      if (listing.invalid.length > 0) {
        meta = {
          ...(meta ?? {}),
          loadError: `Unreadable review item file(s): ${listing.invalid
            .map((entry) => entry.path)
            .join(", ")}`,
        };
      }
    } catch (error) {
      reviewItems = [];
      meta = { ...(meta ?? {}), loadError: errorMessage(error) };
    }
    this.queueItems = read.items;
    this.queueBundleItems = queueBundleItems;
    this.bundleEntries = pendingBundleEntriesFromQueue(read.items);
    this.reviewItems = reviewItems;
    this.metaCache = meta;
  }

  private itemFromPendingWrite(item: PendingWrite): PendingReviewItem {
    const operation = legacyOperation(item);
    const tags = [
      item.origin,
      item.source,
      item.provenance,
      item.proposalOnly === true ? "proposal-only" : undefined,
    ]
      .filter((part): part is string => part !== undefined && part.trim() !== "")
      .join(" ");
    return {
      id: item.id,
      kind: "pending-write",
      shape: "single",
      title: item.description,
      summary: item.description,
      state: "pending",
      revision: item.createdAt,
      operations: [operation],
      domains: collectDomains([operation]),
      ...(item.evidence === undefined ? {} : { evidence: { recordIds: [], note: item.evidence } }),
      risks: [],
      sourceLabel: tags,
      origin: item.origin,
      ...(item.source === undefined ? {} : { source: item.source }),
      ...(item.provenance === undefined ? {} : { provenance: item.provenance }),
      ...(item.proposalOnly === true ? { proposalOnly: true } : {}),
      createdAt: item.createdAt,
      unreadable: false,
    };
  }

  private itemFromQueue(item: PendingQueueItem): PendingReviewItem {
    return item.origin === "legacy-bundle"
      ? this.itemFromQueuedBundle(item)
      : this.itemFromQueuedReview(item);
  }

  private itemFromQueuedBundle(item: PendingQueueItem): PendingReviewItem {
    const bundle = item.bundle;
    if (bundle === undefined) {
      return {
        id: item.id,
        kind: "bundle",
        shape: "bundle",
        title: "(unreadable bundle)",
        summary: "(unreadable bundle)",
        state: item.unreadable === true ? "invalid" : (item.status as PendingBundleState),
        ...(item.detail === undefined ? {} : { stateDetail: item.detail }),
        ...(item.revision === undefined ? {} : { revision: item.revision }),
        operations: [],
        domains: [],
        risks: item.quarantine === undefined ? [] : ["quarantine"],
        ...(item.quarantine === undefined ? {} : { quarantine: item.quarantine }),
        sourceLabel: "bundle",
        ...(item.unreadable === true ? { unreadable: true } : {}),
      };
    }
    const state: PendingBundleState =
      item.quarantine !== undefined && item.status === "pending"
        ? "quarantine"
        : (item.status as PendingBundleState);
    const operations = item.operations.map((operation) => operationFromReview(operation));
    return {
      id: item.id,
      kind: "bundle",
      shape: "bundle",
      title: bundle.summary,
      summary: bundle.summary,
      state,
      ...(item.detail === undefined ? {} : { stateDetail: item.detail }),
      ...(item.revision === undefined ? {} : { revision: item.revision }),
      operations,
      domains: collectDomains(operations),
      ...(item.reason === undefined ? {} : { reason: item.reason }),
      ...(item.evidence === undefined
        ? {}
        : {
            evidence: {
              recordIds: [...(item.evidence.recordIds ?? [])],
              ...(item.evidence.note === undefined ? {} : { note: item.evidence.note }),
            },
          }),
      risks: state === "quarantine" ? ["quarantine"] : [],
      ...(state === "quarantine" && item.detail !== undefined ? { quarantine: item.detail } : {}),
      sourceLabel: bundle.source,
      source: bundle.source,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      ...(item.unreadable === true ? { unreadable: true } : {}),
    };
  }

  private itemFromQueuedReview(item: PendingQueueItem): PendingReviewItem {
    const operations = item.operations.map((operation) => operationFromReview(operation));
    const state = reviewStatusStateFromQueue(item);
    const pending = state === "pending";
    const sourceLabel = [
      item.source.kind,
      ...(item.kind === "single" && pending && item.source.kind === "legacy"
        ? ["proposal-only"]
        : []),
    ]
      .filter((part): part is string => part !== undefined && part.trim() !== "")
      .join(" ");
    const sourceMeta = [item.source.model, item.source.provider, item.source.runId]
      .filter((part): part is string => part !== undefined && part !== "")
      .join(" ");
    return {
      id: item.id,
      kind: "review-item",
      shape: item.kind,
      title: item.kind === "single" ? reviewItemTitleFromQueue(item) : item.title,
      summary: item.description,
      state,
      ...(item.detail === undefined ? {} : { stateDetail: item.detail }),
      ...(item.revision === undefined ? {} : { revision: item.revision }),
      operations,
      domains: collectDomains(operations),
      ...(item.reason === undefined ? {} : { reason: item.reason }),
      ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
      ...(item.quarantine === undefined ? {} : { quarantine: item.quarantine }),
      risks:
        item.risks !== undefined ? [...item.risks] : state === "quarantine" ? ["quarantine"] : [],
      ...(item.decision === undefined ? {} : { decision: item.decision }),
      sourceLabel,
      ...(sourceMeta === "" ? {} : { sourceMeta }),
      source: item.source.kind,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      ...(item.unreadable === true ? { unreadable: true } : {}),
    };
  }

  private itemFromBundleEntry(entry: PendingBundleEntry): PendingReviewItem {
    const bundle = entry.bundle;
    if (bundle === undefined) {
      return {
        id: entry.id,
        kind: "bundle",
        shape: "bundle",
        title: "(unreadable bundle)",
        summary: "(unreadable bundle)",
        state: entry.state,
        ...(entry.detail === undefined ? {} : { stateDetail: entry.detail }),
        ...(entry.revision === undefined ? {} : { revision: entry.revision }),
        operations: [],
        domains: [],
        risks: entry.state === "quarantine" ? ["quarantine"] : [],
        ...(entry.state === "quarantine" && entry.detail !== undefined
          ? { quarantine: entry.detail }
          : {}),
        sourceLabel: "bundle",
        ...(entry.unreadable === true ? { unreadable: true } : {}),
      };
    }
    const operations = bundle.operations.map((operation) => operationFromBundle(operation));
    return {
      id: entry.id,
      kind: "bundle",
      shape: "bundle",
      title: bundle.summary,
      summary: bundle.summary,
      state: entry.state,
      ...(entry.detail === undefined ? {} : { stateDetail: entry.detail }),
      ...(entry.revision === undefined ? {} : { revision: entry.revision }),
      operations,
      domains: collectDomains(operations),
      ...(bundle.reason === undefined ? {} : { reason: bundle.reason }),
      ...(bundle.evidence === undefined
        ? {}
        : {
            evidence: {
              recordIds: [...(bundle.evidence.recordIds ?? [])],
              ...(bundle.evidence.note === undefined ? {} : { note: bundle.evidence.note }),
            },
          }),
      risks:
        entry.state === "quarantine" ? ["quarantine"] : entry.state === "stale" ? ["stale"] : [],
      ...(entry.state === "quarantine" && entry.detail !== undefined
        ? { quarantine: entry.detail }
        : {}),
      sourceLabel: bundle.source,
      source: bundle.source,
      createdAt: bundle.createdAt,
      updatedAt: bundle.updatedAt,
      ...(entry.unreadable === true ? { unreadable: true } : {}),
    };
  }

  private itemFromReview(
    item: ReviewItem,
    entry: PendingBundleEntry | undefined,
  ): PendingReviewItem {
    const operations = item.operations.map((operation) => operationFromReview(operation));
    const entryState = entry?.state;
    const reviewState = reviewStatusState(item);
    const state =
      reviewState === "pending" && entryState !== undefined && entryState !== "pending"
        ? entryState
        : reviewState;
    const pending = state === "pending";
    const sourceLabel = [
      item.source.kind,
      ...(item.kind === "single" && pending && item.source.kind === "legacy"
        ? ["proposal-only"]
        : []),
    ]
      .filter((part): part is string => part !== undefined && part.trim() !== "")
      .join(" ");
    const sourceMeta = [item.source.model, item.source.provider, item.source.runId]
      .filter((part): part is string => part !== undefined && part !== "")
      .join(" ");
    return {
      id: item.id,
      kind: "review-item",
      shape: item.kind,
      title: item.kind === "single" ? reviewItemTitle(item) : item.title,
      summary: item.summary,
      state,
      ...(entry?.detail === undefined ? {} : { stateDetail: entry.detail }),
      revision: entry?.revision ?? item.revision,
      operations,
      domains: collectDomains(operations),
      ...(item.reason === undefined ? {} : { reason: item.reason }),
      ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
      ...(item.quarantine === undefined ? {} : { quarantine: item.quarantine }),
      risks:
        item.risks !== undefined ? [...item.risks] : state === "quarantine" ? ["quarantine"] : [],
      ...(item.decision === undefined ? {} : { decision: item.decision }),
      sourceLabel,
      ...(sourceMeta === "" ? {} : { sourceMeta }),
      source: item.source.kind,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      ...(entry?.unreadable === true ? { unreadable: true } : {}),
    };
  }

  private async loadActiveBundleEntry(id: string): Promise<PendingBundleEntry | undefined> {
    const projectKey = this.projectKey;
    const store = this.deps.bundleStore as BundleStore & {
      get?: (key: string, bundleId: string) => Promise<ProposalBundle | undefined>;
    };
    if (projectKey === undefined || typeof store.get !== "function") return undefined;
    try {
      const bundle = await store.get(projectKey, id);
      if (bundle === undefined) return undefined;
      const finding = bundle.status === "pending" ? quarantineFindingForBundle(bundle) : undefined;
      const detail =
        finding === undefined ? undefined : `Quarantine rule ${finding.rule}: ${finding.preview}`;
      return {
        id: bundle.id,
        bundle,
        state: finding === undefined ? bundle.status : "quarantine",
        ...(detail === undefined ? {} : { detail }),
        revision: `${bundle.updatedAt}:${bundle.status}`,
      };
    } catch {
      return undefined;
    }
  }

  private transactionOptions(): BundleTransactionOptions | undefined {
    const ctx = this.ctx;
    const projectKey = this.projectKey;
    if (ctx === undefined || projectKey === undefined) return undefined;
    return {
      ctx,
      projectKey,
      bundleStore: this.deps.bundleStore,
      userConfigPath: this.deps.userConfigPath,
      domainStores: this.deps.domainStores,
      ...(this.deps.changeLog === undefined ? {} : { changeLog: this.deps.changeLog }),
      onConfigChanged: () => {
        this.deps.getConfig();
      },
    };
  }

  private async runAction(
    action: "confirm" | "reject",
    id: string,
    rejection?: RejectionInput,
  ): Promise<PendingActionResult> {
    const ctx = this.ctx;
    if (ctx === undefined) {
      return { ok: false, message: "Pending review is unavailable." };
    }
    const known = this.deps.pendingWrites.list().find((item) => item.id === id);
    const cachedReview = this.reviewItems.find((item) => item.id === id);
    const cachedBundle = this.bundleEntries.find((entry) => entry.id === id);
    await this.reconcile(ctx);
    const active = this.deps.pendingWrites.list().find((item) => item.id === id);
    if (known !== undefined && active === undefined) {
      if (known.origin === "shared") {
        await this.deps.onChanged?.(ctx).catch(() => undefined);
        return { ok: false, message: new PendingWriteStaleError(id).message };
      }
      return { ok: false, message: `Unknown pending write: ${id}.` };
    }
    if (known !== undefined && active !== undefined) {
      return action === "confirm"
        ? this.confirmPendingWrite(ctx, id, active)
        : this.rejectPendingWrite(ctx, id, active, rejection);
    }
    if (cachedReview !== undefined) {
      const reviewBundle =
        cachedBundle ??
        (cachedReview.kind === "bundle" ? await this.loadActiveBundleEntry(id) : undefined);
      const item = this.itemFromReview(cachedReview, reviewBundle);
      const blocked = pendingReviewBlockedReason(item, item.state, action);
      if (blocked !== undefined) return { ok: false, message: blocked };
      if (cachedReview.kind === "bundle") {
        if (reviewBundle !== undefined) {
          return action === "confirm"
            ? this.confirmBundleItem(reviewBundle)
            : this.rejectBundleItem(reviewBundle, rejection);
        }
        if (action === "confirm") {
          return {
            ok: false,
            message: `Bundle ${id} has no active proposal bundle to apply; use its bundle entry or reject it.`,
          };
        }
        return this.rejectReviewItem(cachedReview, rejection);
      }
      if (action === "confirm") {
        if (active !== undefined) return this.confirmPendingWrite(ctx, id, active);
        return {
          ok: false,
          message: `Review item ${id} has no active pending write to apply; nothing was changed.`,
        };
      }
      return this.rejectReviewItem(cachedReview, rejection);
    }
    if (cachedBundle !== undefined) {
      const item = this.itemFromBundleEntry(cachedBundle);
      const blocked = pendingReviewBlockedReason(item, item.state, action);
      if (blocked !== undefined) return { ok: false, message: blocked };
      return action === "confirm"
        ? this.confirmBundleItem(cachedBundle)
        : this.rejectBundleItem(cachedBundle, rejection);
    }
    if (active !== undefined) {
      return action === "confirm"
        ? this.confirmPendingWrite(ctx, id, active)
        : this.rejectPendingWrite(ctx, id, active, rejection);
    }
    return { ok: false, message: `Unknown pending write: ${id}.` };
  }

  private async runUnderReviewLock(
    id: string,
    label: "Pending write" | "Review item",
    work: () => Promise<PendingActionResult>,
  ): Promise<PendingActionResult> {
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      return { ok: false, message: "Pending review is unavailable." };
    }
    let runStarted = false;
    try {
      return await this.deps.reviewStore.withProjectLock(projectKey, async () => {
        runStarted = true;
        return work();
      });
    } catch (error) {
      const detail = errorMessage(error);
      return {
        ok: false,
        message: runStarted
          ? `${label} ${id} failed: ${detail}`
          : `${label} ${id} could not acquire the review lock; nothing was changed. ${detail}`,
      };
    }
  }

  private async confirmPendingWrite(
    ctx: ExtensionContext,
    id: string,
    peeked: PendingWrite,
  ): Promise<PendingActionResult> {
    const queue = this.deps.pendingWrites;
    const key = peeked.origin === "shared" ? this.projectKey : undefined;
    const run = async (): Promise<PendingActionResult> => {
      const pending = queue.take(id);
      if (pending === undefined) {
        if (peeked.origin === "shared") {
          await this.reconcile(ctx).catch(() => undefined);
          await this.deps.onChanged?.(ctx).catch(() => undefined);
          return { ok: false, message: new PendingWriteStaleError(id).message };
        }
        return { ok: false, message: `Unknown pending write: ${id}.` };
      }
      try {
        const result: PendingToolResult = await pending.execute();
        const text = result.content.map((part) => part.text).join("\n");
        const stale = result.isError === true && isStalePendingResult(result.details);
        if (result.isError === true && !stale) {
          queue.add(pending);
        }
        if (stale) {
          await this.reconcile(ctx).catch(() => undefined);
          await this.deps.onChanged?.(ctx).catch(() => undefined);
        }
        if (!stale && result.isError !== true && key !== undefined) {
          const recorded = await this.deps.reviewStore.recordDecision(key, pending.id, {
            outcome: "confirmed",
            at: new Date().toISOString(),
            by: "user",
          });
          if (!recorded.ok && recorded.code !== "E_NO_BUNDLE") {
            return {
              ok: false,
              message: `Pending write ${id} was applied, but recording its review decision failed: ${recorded.message}`,
            };
          }
        }
        return { ok: result.isError !== true, message: text };
      } catch (error) {
        queue.add(pending);
        return {
          ok: false,
          message: `Pending write ${id} failed: ${errorMessage(error)}`,
        };
      }
    };
    if (key !== undefined) return this.runUnderReviewLock(id, "Pending write", run);
    return run();
  }

  private async rejectPendingWrite(
    ctx: ExtensionContext,
    id: string,
    peeked: PendingWrite,
    rejection?: RejectionInput,
  ): Promise<PendingActionResult> {
    const queue = this.deps.pendingWrites;
    const key = peeked.origin === "shared" ? this.projectKey : undefined;
    const run = async (): Promise<PendingActionResult> => {
      const pending = queue.reject(id);
      if (pending === undefined) {
        if (peeked.origin === "shared") {
          await this.reconcile(ctx).catch(() => undefined);
          await this.deps.onChanged?.(ctx).catch(() => undefined);
          return { ok: false, message: new PendingWriteStaleError(id).message };
        }
        return { ok: false, message: `Unknown pending write: ${id}.` };
      }
      try {
        await pending.onReject?.();
      } catch (error) {
        if (error instanceof PendingWriteStaleError) {
          await this.reconcile(ctx).catch(() => undefined);
          await this.deps.onChanged?.(ctx).catch(() => undefined);
          return { ok: false, message: error.message };
        }
        queue.add(pending);
        return {
          ok: false,
          message: `Pending write ${id} reject hook failed: ${errorMessage(error)}`,
        };
      }
      if (key !== undefined) {
        const note = rejection?.note?.trim();
        const recorded = await this.deps.reviewStore.recordDecision(key, pending.id, {
          outcome: "rejected",
          ...(rejection?.code === undefined ? {} : { code: rejection.code }),
          ...(note === undefined || note === "" ? {} : { note }),
          at: new Date().toISOString(),
          by: "user",
        });
        if (!recorded.ok && recorded.code !== "E_NO_BUNDLE") {
          return { ok: false, message: recorded.message };
        }
      }
      return { ok: true, message: `Rejected pending write ${pending.id}; nothing was written.` };
    };
    if (key !== undefined) return this.runUnderReviewLock(id, "Pending write", run);
    return run();
  }

  private async confirmBundleItem(entry: PendingBundleEntry): Promise<PendingActionResult> {
    const txOptions = this.transactionOptions();
    if (txOptions === undefined) {
      return {
        ok: false,
        message:
          "Proposal bundle review is unavailable; no bundle store or config path is configured.",
      };
    }
    if (entry.bundle === undefined) {
      return {
        ok: false,
        message: `Bundle ${entry.id} is invalid and cannot be confirmed.`,
        state: "invalid",
      };
    }
    const result = await confirmBundle(txOptions, entry.id);
    if (!result.ok) {
      return { ok: false, message: result.message, state: bundleFailureState(result) };
    }
    const outcome = result.value;
    let message = `Confirmed bundle ${outcome.bundle.id}: applied ${outcome.applied.length} operation(s), ${outcome.changeCount} change(s) recorded${outcome.configChanged ? ", config updated" : ""}.`;
    if (outcome.warnings.length > 0) {
      message += ` Warnings: ${outcome.warnings.join("; ")}`;
    }
    if (outcome.configChanged) {
      try {
        this.deps.getConfig();
        await this.deps.snapshots.refresh(this.ctx as ExtensionContext);
      } catch (error) {
        message += ` Live refresh failed: ${errorMessage(error)}`;
      }
    }
    return { ok: true, message };
  }

  private async rejectBundleItem(
    entry: PendingBundleEntry,
    rejection?: RejectionInput,
  ): Promise<PendingActionResult> {
    const txOptions = this.transactionOptions();
    if (txOptions === undefined) {
      return {
        ok: false,
        message:
          "Proposal bundle review is unavailable; no bundle store or config path is configured.",
      };
    }
    if (entry.bundle === undefined) {
      return {
        ok: false,
        message: `Bundle ${entry.id} is invalid and cannot be rejected.`,
        state: "invalid",
      };
    }
    const result = await rejectBundle(txOptions, entry.id, rejection);
    if (!result.ok) {
      return { ok: false, message: result.message, state: bundleFailureState(result) };
    }
    return { ok: true, message: `Rejected bundle ${result.value.id}; nothing was written.` };
  }

  private async rejectReviewItem(
    item: ReviewItem,
    rejection?: RejectionInput,
  ): Promise<PendingActionResult> {
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      return { ok: false, message: "Review item actions are not configured." };
    }
    const provisionalStore = this.deps.provisionalStore;
    return this.runUnderReviewLock(item.id, "Review item", async () => {
      let legacyRefused = false;
      if (item.kind !== "bundle") {
        try {
          const legacy = await provisionalStore.get(projectKey, item.id);
          if (legacy !== undefined && legacy.status === "pending") {
            legacyRefused = (await provisionalStore.markRefused(projectKey, item.id)) !== undefined;
          }
        } catch {
          // Keep the canonical decision path authoritative; legacy cleanup is best effort.
        }
      }
      const note = rejection?.note?.trim();
      const recorded = await this.deps.reviewStore.recordDecision(projectKey, item.id, {
        outcome: "rejected",
        ...(rejection?.code === undefined ? {} : { code: rejection.code }),
        ...(note === undefined || note === "" ? {} : { note }),
        at: new Date().toISOString(),
        by: "user",
      });
      if (!recorded.ok) {
        return {
          ok: false,
          message: legacyRefused
            ? `Legacy candidate ${item.id} was marked refused, but recording its review decision failed: ${recorded.message}`
            : recorded.message,
        };
      }
      return { ok: true, message: `Rejected review item ${item.id}; nothing was written.` };
    });
  }
}
