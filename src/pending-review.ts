/**
 * Pending review module: one plain item shape and one interface object for the
 * pending review surface. The canonical read model (source conversion,
 * deduplication, ordering, listing overlay and summary counts) lives in
 * PendingQueue; this module owns the public output adapters and the full
 * lifecycle: collection, metadata, reconciliation, confirmation and rejection,
 * including the review lock, reconcile-before-action and stale handling.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  type BundleTransactionOptions,
  confirmBundle,
  rejectBundle,
  withdrawBundle,
} from "./bundle-transaction.js";
import { resolveCaptureProject } from "./capture-observation.js";
import type { ChangeLog } from "./changes.js";
import type { DualMemConfig } from "./config.js";
import type { DomainStores } from "./domain-stores.js";
import { errorMessage } from "./errors.js";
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
  pendingBundleEntryFromQueue,
} from "./pending-bundles.js";
import { expireReviewItem } from "./pending-expiry.js";
import {
  PendingQueue,
  type PendingQueueDiskOrigin,
  type PendingQueueItem,
  type PendingQueueOperation,
  type PendingQueueRead,
  pendingQueueItemFromReview,
  pendingQueueMeta,
} from "./pending-queue.js";
import {
  createSharedPendingWrite,
  type ProvisionalCandidateExecutor,
} from "./pending-reconcile.js";
import type { ProvenanceStore } from "./provenance.js";
import type { QuarantineStore } from "./quarantine.js";
import type {
  RejectionInput,
  ReviewConflict,
  ReviewEvidence,
  ReviewItem,
  ReviewStore,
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
  /** Withdraw one item by id without recording a rejection or rejection feedback. */
  withdraw?(id: string): Promise<PendingActionResult>;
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

function proposalOperationFromQueueOperation(
  operation: PendingQueueOperation,
): RecallPendingOperation {
  return {
    action: operation.action,
    ...(operation.scope === undefined ? {} : { scope: operation.scope }),
    ...(operation.domain === undefined ? {} : { domain: operation.domain }),
    ...(operation.category === undefined ? {} : { category: operation.category }),
    name: operation.name,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    ...(operation.content === undefined ? {} : { content: operation.content }),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
  };
}

function proposalFromQueueItem(
  item: PendingQueueItem & { readonly origin: PendingQueueDiskOrigin },
): RecallPendingProposal {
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
    operations: item.operations.map(proposalOperationFromQueueOperation),
  };
}

function isRecallProposalItem(
  item: PendingQueueItem,
): item is PendingQueueItem & { readonly origin: PendingQueueDiskOrigin } {
  return item.origin !== "pending-write" && item.status === "pending" && item.unreadable !== true;
}

function pendingQueueFor(config: DualMemConfig): PendingQueue {
  return new PendingQueue({
    dataDir: config.dataDir,
    ...(config.pending?.expireDays === undefined ? {} : { expireDays: config.pending.expireDays }),
  });
}

async function collectPendingRead(
  config: DualMemConfig,
  projectKey: string,
): Promise<RecallPendingReadResult> {
  const read = await pendingQueueFor(config).read(projectKey);
  return {
    proposals: read.items.filter(isRecallProposalItem).map(proposalFromQueueItem),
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

function pendingSummaryFromRead(read: PendingQueueRead): PendingSummary {
  return {
    total: read.summary.total,
    shared: read.summary.shared,
    local: read.summary.local,
    ...(read.summary.oldestPendingDays === undefined
      ? {}
      : { oldestDays: read.summary.oldestPendingDays }),
  };
}

async function pendingSummaryFrom(
  config: DualMemConfig | undefined,
  projectKey: string | undefined,
  pendingWrites: PendingWrites | undefined,
): Promise<PendingSummary> {
  if (config === undefined || projectKey === undefined) {
    return pendingSummaryFromRead(PendingQueue.localRead(pendingWrites));
  }
  try {
    return pendingSummaryFromRead(
      await pendingQueueFor(config).read(projectKey, { pendingWrites }),
    );
  } catch {
    return pendingSummaryFromRead(PendingQueue.localRead(pendingWrites));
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

function isStalePendingResult(details: unknown): boolean {
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { stale?: unknown }).stale === true
  );
}

function pendingReviewOperationFromQueueOperation(
  operation: PendingQueueOperation,
): PendingReviewOperation {
  return {
    action: operation.action,
    target: operation.target,
    scope: operation.panelScope,
    name: operation.name,
    ...(operation.domain === undefined ? {} : { domain: operation.domain }),
    ...(operation.category === undefined ? {} : { category: operation.category }),
    ...(operation.panelDescription === undefined
      ? {}
      : { description: operation.panelDescription }),
    ...(operation.panelContent === undefined ? {} : { content: operation.panelContent }),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
    baseline: operation.baseline,
    diffSummary: operation.diffSummary,
    added: operation.added,
    removed: operation.removed,
  };
}

function pendingReviewItemFromQueueItem(item: PendingQueueItem): PendingReviewItem {
  const kind: PendingReviewKind =
    item.origin === "pending-write"
      ? "pending-write"
      : item.origin === "legacy-bundle"
        ? "bundle"
        : "review-item";
  const includeTimestamps = !(item.origin === "legacy-bundle" && item.bundle === undefined);
  return {
    id: item.id,
    kind,
    shape: item.kind === "bundle" ? "bundle" : "single",
    title: item.displayTitle,
    summary: item.displaySummary,
    state: item.state,
    ...(item.detail === undefined ? {} : { stateDetail: item.detail }),
    ...(item.revision === undefined ? {} : { revision: item.revision }),
    operations: item.operations.map(pendingReviewOperationFromQueueOperation),
    domains: [...item.domains],
    ...(item.reason === undefined ? {} : { reason: item.reason }),
    ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
    risks: [...(item.risks ?? [])],
    ...(item.quarantine === undefined ? {} : { quarantine: item.quarantine }),
    ...(item.origin === "legacy-bundle" || item.decision === undefined
      ? {}
      : { decision: item.decision }),
    sourceLabel: item.sourceLabel,
    ...(item.sourceMeta === undefined ? {} : { sourceMeta: item.sourceMeta }),
    ...(item.panelSource === undefined ? {} : { source: item.panelSource }),
    ...(item.pendingOrigin === undefined ? {} : { origin: item.pendingOrigin }),
    ...(item.provenance === undefined ? {} : { provenance: item.provenance }),
    ...(item.proposalOnly === true ? { proposalOnly: true } : {}),
    ...(includeTimestamps
      ? {
          createdAt: item.createdAt,
          ...(item.origin === "pending-write" ? {} : { updatedAt: item.updatedAt }),
        }
      : {}),
    ...(item.unreadable === true
      ? { unreadable: true }
      : item.origin === "pending-write"
        ? { unreadable: false }
        : {}),
  };
}

/** The shared blocked-action message used by both the panel and module actions. */
export function pendingReviewBlockedReason(
  item: PendingReviewItem,
  state: PendingBundleState,
  action: "confirm" | "reject" | "withdraw",
): string | undefined {
  const verb =
    action === "confirm" ? "confirmed" : action === "withdraw" ? "withdrawn" : "rejected";
  const label = item.shape === "bundle" ? "Bundle" : "Item";
  if (item.unreadable) {
    if (action === "confirm") {
      return `Bundle ${item.id} is invalid and cannot be confirmed; repair or remove the active bundle file.`;
    }
    return `Bundle ${item.id} is invalid and cannot be ${verb}.`;
  }
  if (state === "invalid" && (action === "confirm" || action === "withdraw" || item.unreadable)) {
    return `${label} ${item.id} is invalid and cannot be ${verb}.`;
  }
  if (state === "conflict" && action === "withdraw") {
    return `${label} ${item.id} has an unresolved sync conflict; choose the canonical or copy version first.`;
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
  if (action === "withdraw" && item.kind !== "pending-write" && item.source !== "dream") {
    return `${label} ${item.id} is not a dream proposal and cannot be withdrawn.`;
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
  private listingItems: readonly PendingQueueItem[] = [];
  private reviewItems: ReviewItem[] = [];
  private conflicts: readonly ReviewConflict[] = [];
  private listingLoaded = false;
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

  private queueFor(config: DualMemConfig): PendingQueue {
    return new PendingQueue({
      dataDir: config.dataDir,
      ...(config.pending?.expireDays === undefined
        ? {}
        : { expireDays: config.pending.expireDays }),
      ...(this.deps.quarantine === undefined ? {} : { quarantine: this.deps.quarantine }),
    });
  }

  private async reconcilePool(ctx: ExtensionContext): Promise<void> {
    const config = this.deps.getConfig();
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      const local = PendingQueue.localRead(this.deps.pendingWrites);
      this.summaryCache = pendingSummaryFromRead(local);
      if (!this.listingLoaded) this.listingItems = local.items;
      return;
    }
    try {
      this.deps.onProjectSelected?.(projectKey);
    } catch {
      // Selecting the shared project is best effort.
    }
    const ok = await reconcileSharedPending(
      this.deps.reviewStore,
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
          reviewStore: this.deps.reviewStore,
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
      const read = await this.queueFor(config).read(projectKey, {
        pendingWrites: this.deps.pendingWrites,
        ...(this.listingLoaded ? { reviewItems: this.reviewItems } : {}),
      });
      this.summaryCache = pendingSummaryFromRead(read);
      this.listingItems = this.listingLoaded
        ? read.items
        : PendingQueue.localRead(this.deps.pendingWrites).items;
    } catch {
      const local = PendingQueue.localRead(this.deps.pendingWrites);
      this.summaryCache = pendingSummaryFromRead(local);
      if (!this.listingLoaded || this.listingItems.length === 0) this.listingItems = local.items;
    }
  }

  listItems(kind?: PendingReviewKind): readonly PendingReviewItem[] {
    if (kind === "pending-write") {
      return PendingQueue.localRead(this.deps.pendingWrites).items.map(
        pendingReviewItemFromQueueItem,
      );
    }
    const items = this.listingItems.map(pendingReviewItemFromQueueItem);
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

  async withdraw(id: string): Promise<PendingActionResult> {
    return this.runAction("withdraw", id);
  }

  private async loadListing(): Promise<void> {
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      this.listingItems = [];
      this.reviewItems = [];
      this.conflicts = [];
      this.listingLoaded = false;
      this.metaCache = undefined;
      return;
    }
    const config = this.deps.getConfig();
    let reviewItems: ReviewItem[] = [];
    let conflicts: readonly ReviewConflict[] = [];
    let reviewError: string | undefined;
    try {
      const listing = await this.deps.reviewStore.listDetailed(projectKey);
      const expireDays = config.pending?.expireDays;
      const nowMs = Date.now();
      reviewItems = [...listing.pending, ...listing.history].map((item) =>
        expireReviewItem(item, {
          ...(expireDays === undefined ? {} : { expireDays }),
          nowMs,
        }),
      );
      conflicts = listing.conflicts;
      if (listing.invalid.length > 0) {
        reviewError = `Unreadable review item file(s): ${listing.invalid
          .map((entry) => entry.path)
          .join(", ")}`;
      }
    } catch (error) {
      reviewItems = [];
      conflicts = [];
      reviewError = errorMessage(error);
    }
    let read: PendingQueueRead;
    try {
      read = await this.queueFor(config).read(projectKey, {
        pendingWrites: this.deps.pendingWrites,
        reviewItems,
      });
    } catch (error) {
      this.listingItems = [];
      this.reviewItems = [];
      this.listingLoaded = true;
      this.metaCache = { loadError: errorMessage(error) };
      return;
    }
    let meta: PendingMeta | undefined = pendingQueueMeta(read.summary);
    if (reviewError !== undefined) {
      meta = { ...(meta ?? {}), loadError: reviewError };
    }
    this.listingItems = read.items;
    this.reviewItems = reviewItems;
    this.conflicts = conflicts;
    this.listingLoaded = true;
    this.metaCache = meta;
  }

  private transactionOptions(): BundleTransactionOptions | undefined {
    const ctx = this.ctx;
    const projectKey = this.projectKey;
    if (ctx === undefined || projectKey === undefined) return undefined;
    return {
      ctx,
      projectKey,
      reviewStore: this.deps.reviewStore,
      userConfigPath: this.deps.userConfigPath,
      domainStores: this.deps.domainStores,
      ...(this.deps.changeLog === undefined ? {} : { changeLog: this.deps.changeLog }),
      ...(this.deps.provenance === undefined ? {} : { provenance: this.deps.provenance }),
      writePolicy: this.deps.getConfig().writePolicy,
      onConfigChanged: () => {
        this.deps.getConfig();
      },
    };
  }

  private async runAction(
    action: "confirm" | "reject" | "withdraw",
    id: string,
    rejection?: RejectionInput,
  ): Promise<PendingActionResult> {
    const ctx = this.ctx;
    if (ctx === undefined) {
      return { ok: false, message: "Pending review is unavailable." };
    }
    const known = this.deps.pendingWrites.list().find((item) => item.id === id);
    const cachedReview = this.reviewItems.find((item) => item.id === id);
    const cachedBundleItem = this.listingItems.find(
      (item) => item.origin === "legacy-bundle" && item.id === id,
    );
    const cachedBundle =
      cachedBundleItem === undefined ? undefined : pendingBundleEntryFromQueue(cachedBundleItem);
    await this.reconcile(ctx);
    if (this.conflicts.some((conflict) => conflict.id === id)) {
      if (action === "withdraw") {
        return {
          ok: false,
          message: `Review item ${id} has an unresolved sync conflict; choose the canonical or copy version first.`,
        };
      }
      return this.resolveConflictItem(id, action);
    }
    const active = this.deps.pendingWrites.list().find((item) => item.id === id);
    if (known !== undefined && active === undefined) {
      if (known.origin === "shared") {
        await this.deps.onChanged?.(ctx).catch(() => undefined);
        return { ok: false, message: new PendingWriteStaleError(id).message };
      }
      return { ok: false, message: `Unknown pending write: ${id}.` };
    }
    if (known !== undefined && active !== undefined) {
      if (action === "confirm") return this.confirmPendingWrite(ctx, id, active);
      if (action === "reject") return this.rejectPendingWrite(ctx, id, active, rejection);
      return this.withdrawPendingWrite(ctx, id, active);
    }
    const invalidItem = this.listingItems.find(
      (item) => item.id === id && item.unreadable === true,
    );
    if (invalidItem !== undefined) {
      const item = pendingReviewItemFromQueueItem(invalidItem);
      const blocked = pendingReviewBlockedReason(item, item.state, action);
      if (blocked !== undefined) return { ok: false, message: blocked };
    }
    if (cachedReview !== undefined) {
      const item = pendingReviewItemFromQueueItem(pendingQueueItemFromReview(cachedReview));
      const blocked = pendingReviewBlockedReason(item, item.state, action);
      if (blocked !== undefined) return { ok: false, message: blocked };
      if (cachedReview.kind === "bundle") {
        if (action === "confirm") {
          return this.confirmBundleItem({ id: cachedReview.id, state: item.state });
        }
        if (action === "reject") {
          return this.rejectBundleItem({ id: cachedReview.id, state: item.state }, rejection);
        }
        return this.withdrawReviewItem(cachedReview);
      }
      if (action === "confirm") {
        if (active !== undefined) return this.confirmPendingWrite(ctx, id, active);
        return {
          ok: false,
          message: `Review item ${id} has no active pending write to apply; nothing was changed.`,
        };
      }
      if (action === "reject") return this.rejectReviewItem(cachedReview, rejection);
      return this.withdrawReviewItem(cachedReview);
    }
    if (cachedBundle !== undefined && cachedBundleItem !== undefined) {
      const item = pendingReviewItemFromQueueItem(cachedBundleItem);
      const blocked = pendingReviewBlockedReason(item, item.state, action);
      if (blocked !== undefined) return { ok: false, message: blocked };
      if (action === "confirm") return this.confirmBundleItem(cachedBundle);
      if (action === "reject") return this.rejectBundleItem(cachedBundle, rejection);
      return this.withdrawLegacyBundle(cachedBundle.id);
    }
    if (active !== undefined) {
      if (action === "confirm") return this.confirmPendingWrite(ctx, id, active);
      if (action === "reject") return this.rejectPendingWrite(ctx, id, active, rejection);
      return this.withdrawPendingWrite(ctx, id, active);
    }
    return { ok: false, message: `Unknown pending write: ${id}.` };
  }

  /**
   * Resolve one Syncthing conflict from the panel: confirm keeps the canonical
   * record, reject keeps the newest conflict copy. The chosen side is written
   * back to the canonical name and every copy of the group is deleted.
   */
  private async resolveConflictItem(
    id: string,
    action: "confirm" | "reject",
  ): Promise<PendingActionResult> {
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      return { ok: false, message: "Pending review is unavailable." };
    }
    const side = action === "confirm" ? "canonical" : "copy";
    return this.runUnderReviewLock(id, "Review item", async () => {
      const resolved = await this.deps.reviewStore.resolveConflict(projectKey, id, side);
      if (!resolved.ok) return { ok: false, message: resolved.message };
      const kept = side === "canonical" ? "canonical version" : "conflict copy";
      return {
        ok: true,
        message: `Resolved sync conflict ${id}: kept the ${kept} and removed the other side.`,
      };
    });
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
          if (!recorded.ok && recorded.code === "E_STALE") {
            const current = await this.deps.reviewStore.lookup(key, pending.id);
            if (current?.status !== "applied" || current.decision?.outcome !== "confirmed") {
              return {
                ok: false,
                message: `Pending write ${id} was applied, but recording its review decision failed: ${recorded.message}`,
              };
            }
          } else if (!recorded.ok && recorded.code !== "E_NO_BUNDLE") {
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
        await pending.onReject?.(rejection);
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
        if (!recorded.ok && recorded.code === "E_STALE") {
          const current = await this.deps.reviewStore.lookup(key, pending.id);
          const expectedNote = rejection?.note?.trim();
          const sameNote =
            (current?.decision?.note ?? undefined) ===
            (expectedNote === undefined || expectedNote === "" ? undefined : expectedNote);
          if (
            current?.status !== "rejected" ||
            current.decision?.outcome !== "rejected" ||
            current.decision?.code !== rejection?.code ||
            !sameNote
          ) {
            return { ok: false, message: recorded.message };
          }
        } else if (!recorded.ok && recorded.code !== "E_NO_BUNDLE") {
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
          "Proposal bundle review is unavailable; no review store or config path is configured.",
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
          "Proposal bundle review is unavailable; no review store or config path is configured.",
      };
    }
    const result = await rejectBundle(txOptions, entry.id, rejection);
    if (!result.ok) {
      return { ok: false, message: result.message, state: bundleFailureState(result) };
    }
    return { ok: true, message: `Rejected bundle ${result.value.id}; nothing was written.` };
  }

  private async withdrawPendingWrite(
    ctx: ExtensionContext,
    id: string,
    peeked: PendingWrite,
  ): Promise<PendingActionResult> {
    const queue = this.deps.pendingWrites;
    const key = peeked.origin === "shared" ? this.projectKey : undefined;
    const run = async (): Promise<PendingActionResult> => {
      if (key !== undefined) {
        const recorded = await this.deps.reviewStore.withdrawPending(key, id);
        if (!recorded.ok) {
          await this.reconcile(ctx).catch(() => undefined);
          return { ok: false, message: recorded.message };
        }
      }
      const pending = queue.reject(id);
      if (pending === undefined) {
        if (peeked.origin === "shared") {
          await this.reconcile(ctx).catch(() => undefined);
          await this.deps.onChanged?.(ctx).catch(() => undefined);
          return { ok: false, message: new PendingWriteStaleError(id).message };
        }
        return { ok: false, message: `Unknown pending write: ${id}.` };
      }
      return { ok: true, message: `Withdrew pending write ${pending.id}; nothing was written.` };
    };
    if (key !== undefined) return this.runUnderReviewLock(id, "Pending write", run);
    return run();
  }

  private async withdrawReviewItem(item: ReviewItem): Promise<PendingActionResult> {
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      return { ok: false, message: "Review item actions are not configured." };
    }
    return this.runUnderReviewLock(item.id, "Review item", async () => {
      const recorded = await this.deps.reviewStore.withdrawPending(projectKey, item.id);
      if (!recorded.ok) return { ok: false, message: recorded.message };
      const label = item.kind === "bundle" ? "bundle" : "review item";
      return { ok: true, message: `Withdrew ${label} ${item.id}; nothing was written.` };
    });
  }

  private async withdrawLegacyBundle(id: string): Promise<PendingActionResult> {
    const txOptions = this.transactionOptions();
    if (txOptions === undefined) {
      return {
        ok: false,
        message:
          "Proposal bundle review is unavailable; no review store or config path is configured.",
      };
    }
    const result = await withdrawBundle(txOptions, id);
    if (!result.ok) {
      return { ok: false, message: result.message, state: bundleFailureState(result) };
    }
    return { ok: true, message: `Withdrew bundle ${result.value.id}; nothing was written.` };
  }

  private async rejectReviewItem(
    item: ReviewItem,
    rejection?: RejectionInput,
  ): Promise<PendingActionResult> {
    const projectKey = this.projectKey;
    if (projectKey === undefined) {
      return { ok: false, message: "Review item actions are not configured." };
    }
    return this.runUnderReviewLock(item.id, "Review item", async () => {
      const note = rejection?.note?.trim();
      const recorded = await this.deps.reviewStore.recordDecision(projectKey, item.id, {
        outcome: "rejected",
        ...(rejection?.code === undefined ? {} : { code: rejection.code }),
        ...(note === undefined || note === "" ? {} : { note }),
        at: new Date().toISOString(),
        by: "user",
      });
      if (!recorded.ok) {
        return { ok: false, message: recorded.message };
      }
      return { ok: true, message: `Rejected review item ${item.id}; nothing was written.` };
    });
  }
}
