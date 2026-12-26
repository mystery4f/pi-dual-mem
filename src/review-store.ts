/**
 * Canonical ReviewItem v2 model and ReviewStore. Migrates legacy provisional
 * single-candidate and proposal-bundle stores once, fails closed on unreadable
 * files, and records immutable decisions with optional rejection feedback.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  type BundleEntryScope,
  type BundleJournal,
  type BundleOperation,
  type BundleOperationAction,
  bundleSignature,
  isProposalBundle,
  mergeLegacyBundleConflicts,
  type ProposalBundle,
  parseBundleJournal,
} from "./bundle-store.js";
import { oneLine as flattenOneLine } from "./display-text.js";
import { normalizeEntryNameKey } from "./entry-name.js";
import { atomicWrite } from "./file-lock.js";
import type { MemoryCategory } from "./memory.js";
import { expireReviewItem, pendingExpireDays } from "./pending-expiry.js";
import { encodeProjectKey } from "./project-key.js";
import {
  candidateSignature,
  type ProvisionalCandidate,
  type ProvisionalCandidateProposal,
  provisionalCandidateId,
} from "./provisional-store.js";
import { scanTextForQuarantine } from "./quarantine.js";
import {
  type ConflictCopy,
  type ConflictRecordCodec,
  type ConflictVerdict,
  isConflictCopyName,
  mergeConflictCopies,
  sameRecord,
  scanConflictCopies,
} from "./store/sync-conflict.js";
import { failure, type MemoryResult, withLock } from "./store.js";

/** Tracks review locks held by the current async flow so nested calls re-enter safely. */
const heldReviewLocks = new AsyncLocalStorage<Set<string>>();

export const REJECTION_CODES = [
  "duplicate",
  "not-worth",
  "wrong-scope",
  "wrong-domain",
  "wrong-category",
  "bad-wording",
  "unsafe",
  "other",
] as const;
export type RejectionCode = (typeof REJECTION_CODES)[number];

/** Short human-readable meaning for each rejection code, shown with the code. */
export const REJECTION_CODE_DESCRIPTIONS: Record<RejectionCode, string> = {
  duplicate: "already covered by an existing entry or documentation",
  "not-worth": "does not meet the memory admission bar",
  "wrong-scope": "placed in the wrong library (profile/global/self)",
  "wrong-domain": "belongs in a different shared domain or in self",
  "wrong-category": "wrong memory category",
  "bad-wording": "wording is unclear, not timeless or includes session noise",
  unsafe: "contains secrets or prompt-like unsafe text",
  other: "user declined without a standard reason",
};

export type ReviewItemKind = "bundle" | "single";
export type ReviewStatus = "pending" | "applied" | "rejected" | "refused" | "withdrawn";
export type ReviewDecisionOutcome = "confirmed" | "rejected" | "refused" | "withdrawn";
export type ReviewDecisionActor = "user" | "policy" | "dream" | "system";
export type ReviewSourceKind = "dream" | "heuristic" | "model" | "legacy";

export interface ReviewDecision {
  readonly outcome: ReviewDecisionOutcome;
  readonly code?: RejectionCode;
  readonly note?: string;
  /** System-side outcome reason, such as `expired` for derived expiry. */
  readonly reason?: string;
  readonly at: string;
  readonly by: ReviewDecisionActor;
}

export interface ReviewOperationDiff {
  readonly added: number;
  readonly removed: number;
  readonly summary: string;
}

export interface ReviewOperation {
  readonly action: BundleOperationAction;
  readonly scope?: BundleEntryScope;
  readonly domain?: string;
  readonly domainActive?: boolean;
  readonly category?: MemoryCategory | string;
  readonly name: string;
  readonly description?: string;
  readonly content?: string;
  readonly reason?: string;
  readonly baseline: string;
  readonly diff: ReviewOperationDiff;
}

export interface ReviewEvidence {
  readonly recordIds: readonly string[];
  readonly note?: string;
}

export interface ReviewSource {
  readonly kind: ReviewSourceKind;
  readonly model?: string;
  readonly provider?: string;
  readonly runId?: string;
}

export interface ReviewItem {
  readonly schema: 2;
  readonly id: string;
  readonly projectKey: string;
  readonly kind: ReviewItemKind;
  readonly revision: string;
  readonly signature: string;
  readonly title: string;
  readonly summary: string;
  readonly source: ReviewSource;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly operations: readonly ReviewOperation[];
  readonly status: ReviewStatus;
  readonly decision?: ReviewDecision;
  readonly evidence?: ReviewEvidence;
  readonly reason?: string;
  readonly risks?: readonly string[];
  readonly quarantine?: string;
  readonly legacyId?: string;
}

export interface ReviewInvalidFile {
  readonly path: string;
  readonly reason: string;
}

export interface ReviewListing {
  readonly pending: readonly ReviewItem[];
  readonly history: readonly ReviewItem[];
  readonly invalid: readonly ReviewInvalidFile[];
  readonly conflicts: readonly ReviewConflict[];
}

/** One Syncthing conflict copy still unresolved next to a canonical review file. */
export interface ReviewConflictCopy {
  readonly name: string;
  readonly path: string;
  readonly at: string;
  readonly host: string;
  readonly item: ReviewItem;
}

/**
 * Unresolved conflict for one review item id: the canonical record and the
 * copies that diverge from it. Derived from disk on every read; never stored.
 */
export interface ReviewConflict {
  readonly id: string;
  readonly directory: "pending" | "history";
  readonly canonicalPath: string;
  readonly canonical: ReviewItem | undefined;
  readonly copies: readonly ReviewConflictCopy[];
  readonly reason: string;
}

/** Which side of a conflict the user kept when resolving it. */
export type ReviewConflictSide = "canonical" | "copy";

export interface ReviewMigrationResult {
  readonly migrated: boolean;
  readonly pending: number;
  readonly history: number;
}

export interface ReviewListOptions {
  /**
   * Skip migration and locking so diagnostics can read canonical files without
   * writing. Invalid files are still reported in full.
   */
  readonly readOnly?: boolean;
}

/** Canonical review directory for one project under a data directory. */
export function reviewRootDir(dataDir: string, projectKey: string): string {
  return join(dataDir, "reviews", encodeProjectKey(projectKey));
}

export interface RejectionOperationSummary {
  readonly action: string;
  readonly target: string;
  readonly domain: string;
}

export interface RejectionFeedback {
  readonly id: string;
  readonly kind: ReviewItemKind;
  readonly signature: string;
  readonly outcome: "rejected" | "refused";
  readonly actor: ReviewDecisionActor;
  readonly action: string;
  readonly target: string;
  readonly domain: string;
  readonly operations: readonly RejectionOperationSummary[];
  readonly code?: RejectionCode;
  readonly note?: string;
  readonly at: string;
}

export interface RejectionInput {
  readonly code?: RejectionCode;
  readonly note?: string;
}

export class ReviewMigrationError extends Error {
  readonly paths: readonly string[];
  constructor(message: string, paths: readonly string[]) {
    super(message);
    this.name = "ReviewMigrationError";
    this.paths = paths;
  }
}

export function isRejectionCode(value: unknown): value is RejectionCode {
  return typeof value === "string" && (REJECTION_CODES as readonly string[]).includes(value);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeId(value: string): boolean {
  return value.length > 0 && value.length <= 200 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

function oneLine(value: string): string {
  return flattenOneLine(value, { whitespace: "newlines" });
}

function safeField(value: string, limit: number): string {
  const line = oneLine(value);
  let cleaned = "";
  for (const char of line) {
    const code = char.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) cleaned += char;
  }
  if (cleaned === "") return "";
  if (scanTextForQuarantine(cleaned) !== undefined) return "[redacted]";
  return cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned;
}

function diffSummary(operation: BundleOperation): ReviewOperationDiff {
  if (operation.action === "delete") {
    const removed = 1;
    return { added: 0, removed, summary: "delete full entry" };
  }
  if (operation.action === "create_domain" || operation.action === "update_domain") {
    const added = Math.max(1, operation.description.split("\n").length);
    return {
      added,
      removed: operation.action === "update_domain" ? 1 : 0,
      summary: operation.action === "create_domain" ? "new domain" : "update domain",
    };
  }
  const added = operation.content === "" ? 0 : operation.content.split("\n").length;
  return {
    added,
    removed: operation.baseline === "absent" ? 0 : 1,
    summary: operation.baseline === "absent" ? "new content" : `replace content +${added}/-1`,
  };
}

export function reviewOperationFromBundle(operation: BundleOperation): ReviewOperation {
  const base = {
    action: operation.action,
    name: operation.name,
    baseline: operation.baseline,
    diff: diffSummary(operation),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
  };
  if (operation.action === "create_domain" || operation.action === "update_domain") {
    return { ...base, description: operation.description };
  }
  return {
    ...base,
    scope: operation.scope,
    ...(operation.domain === undefined ? {} : { domain: operation.domain }),
    ...(operation.action === "upsert"
      ? {
          category: operation.category,
          ...(operation.description === undefined ? {} : { description: operation.description }),
          content: operation.content,
        }
      : {}),
  };
}

export function reviewItemFromBundle(
  bundle: ProposalBundle,
  options: { readonly archived?: boolean } = {},
): ReviewItem {
  const signature = bundleSignature(bundle.projectKey, bundle.summary, bundle.operations);
  const status: ReviewStatus = options.archived
    ? "applied"
    : bundle.status === "refused"
      ? "refused"
      : bundle.status === "withdrawn"
        ? "withdrawn"
        : "pending";
  const decision: ReviewDecision | undefined =
    status === "applied"
      ? { outcome: "confirmed", at: bundle.updatedAt, by: "user" }
      : status === "refused"
        ? { outcome: "refused", at: bundle.updatedAt, by: "policy" }
        : status === "withdrawn"
          ? { outcome: "withdrawn", at: bundle.updatedAt, by: "dream" }
          : undefined;
  return {
    schema: 2,
    id: bundle.id,
    projectKey: bundle.projectKey,
    kind: "bundle",
    revision: `${bundle.updatedAt}:${bundle.status}`,
    signature,
    title: oneLine(bundle.summary),
    summary: bundle.summary,
    source: { kind: "dream" },
    createdAt: bundle.createdAt,
    updatedAt: bundle.updatedAt,
    operations: bundle.operations.map(reviewOperationFromBundle),
    status,
    ...(decision === undefined ? {} : { decision }),
    ...(bundle.evidence === undefined
      ? {}
      : {
          evidence: {
            recordIds: [...(bundle.evidence.recordIds ?? [])],
            ...(bundle.evidence.note === undefined ? {} : { note: bundle.evidence.note }),
          },
        }),
    ...(bundle.reason === undefined ? {} : { reason: bundle.reason }),
    legacyId: bundle.id,
  };
}

export function reviewItemFromCandidate(
  candidate: ProvisionalCandidate,
  options: { readonly archived?: boolean } = {},
): ReviewItem {
  const signature = candidateSignature(candidate);
  const status: ReviewStatus = options.archived
    ? "applied"
    : candidate.status === "refused"
      ? "refused"
      : "pending";
  const decision: ReviewDecision | undefined =
    status === "applied"
      ? { outcome: "confirmed", at: candidate.updatedAt, by: "user" }
      : status === "refused"
        ? { outcome: "refused", at: candidate.updatedAt, by: "policy" }
        : undefined;
  const operation: BundleOperation =
    candidate.action === "upsert"
      ? {
          action: "upsert",
          scope: candidate.scope,
          ...(candidate.domain === undefined ? {} : { domain: candidate.domain }),
          category: (candidate.category ?? "convention") as MemoryCategory,
          name: candidate.name,
          description: candidate.description,
          content: candidate.content ?? "",
          ...(candidate.reason === undefined ? {} : { reason: candidate.reason }),
          baseline: "unknown",
        }
      : {
          action: "delete",
          scope: candidate.scope,
          ...(candidate.domain === undefined ? {} : { domain: candidate.domain }),
          name: candidate.name,
          ...(candidate.reason === undefined ? {} : { reason: candidate.reason }),
          baseline: "unknown",
        };
  const titleSource = candidate.description.trim() === "" ? candidate.name : candidate.description;
  return {
    schema: 2,
    id: candidate.id,
    projectKey: candidate.projectKey,
    kind: "single",
    revision: `${candidate.updatedAt}:${candidate.status}`,
    signature,
    title: oneLine(titleSource),
    summary: oneLine(titleSource),
    source: { kind: "legacy" },
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    operations: [reviewOperationFromBundle(operation)],
    status,
    ...(decision === undefined ? {} : { decision }),
    ...(candidate.reason === undefined ? {} : { reason: candidate.reason }),
    legacyId: candidate.id,
  };
}

/** Build a canonical pending candidate item for a dream proposal. */
export function reviewItemFromCandidateProposal(
  projectKey: string,
  proposal: ProvisionalCandidateProposal,
  timing: { readonly createdAt: string; readonly updatedAt: string; readonly revision: string },
): ReviewItem {
  const signature = candidateSignature(proposal);
  const id = provisionalCandidateId(projectKey, signature);
  const candidate: ProvisionalCandidate = {
    id,
    projectKey,
    action: proposal.action,
    scope: proposal.scope,
    ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
    ...(proposal.category === undefined ? {} : { category: proposal.category }),
    name: proposal.name,
    description: proposal.description,
    ...(proposal.content === undefined ? {} : { content: proposal.content }),
    ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
    status: "pending",
    source: "dream",
    createdAt: timing.createdAt,
    updatedAt: timing.updatedAt,
  };
  const { legacyId: _legacyId, ...item } = reviewItemFromCandidate(candidate);
  return {
    ...item,
    revision: timing.revision,
    source: { kind: "dream" },
  };
}

/** Reconstruct a proposal bundle from a canonical review item. */
export function proposalBundleFromReviewItem(item: ReviewItem): ProposalBundle {
  const operations: BundleOperation[] = item.operations.map((operation) => {
    if (operation.action === "create_domain" || operation.action === "update_domain") {
      return {
        action: operation.action,
        name: operation.name,
        description: operation.description ?? "",
        ...(operation.reason === undefined ? {} : { reason: operation.reason }),
        baseline: operation.baseline,
      } satisfies BundleOperation;
    }
    const scope = operation.scope ?? "global";
    if (operation.action === "upsert") {
      return {
        action: "upsert",
        scope,
        ...(operation.domain === undefined ? {} : { domain: operation.domain }),
        category: (operation.category ?? "convention") as MemoryCategory,
        name: operation.name,
        ...(operation.description === undefined ? {} : { description: operation.description }),
        content: operation.content ?? "",
        ...(operation.reason === undefined ? {} : { reason: operation.reason }),
        baseline: operation.baseline,
      } satisfies BundleOperation;
    }
    return {
      action: "delete",
      scope,
      ...(operation.domain === undefined ? {} : { domain: operation.domain }),
      name: operation.name,
      ...(operation.reason === undefined ? {} : { reason: operation.reason }),
      baseline: operation.baseline,
    } satisfies BundleOperation;
  });
  const status: ProposalBundle["status"] =
    item.status === "withdrawn" ? "withdrawn" : item.status === "pending" ? "pending" : "refused";
  return {
    version: 1,
    id: item.id,
    projectKey: item.projectKey,
    summary: item.summary,
    ...(item.reason === undefined ? {} : { reason: item.reason }),
    ...(item.evidence === undefined
      ? {}
      : {
          evidence: {
            ...(item.evidence.recordIds.length === 0
              ? {}
              : { recordIds: [...item.evidence.recordIds] }),
            ...(item.evidence.note === undefined ? {} : { note: item.evidence.note }),
          },
        }),
    operations,
    status,
    source: "dream",
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

/** Reconstruct a provisional candidate view from a canonical single review item. */
export function candidateFromReviewItem(
  item: ReviewItem,
  options: { readonly statusOverride?: ProvisionalCandidate["status"] } = {},
): ProvisionalCandidate | undefined {
  if (item.kind !== "single") return undefined;
  const operation = item.operations[0];
  if (operation === undefined) return undefined;
  if (operation.action !== "upsert" && operation.action !== "delete") return undefined;
  const scope = operation.scope;
  if (scope !== "global" && scope !== "profile" && scope !== "domain") return undefined;
  const status: ProvisionalCandidate["status"] =
    options.statusOverride ?? (item.status === "pending" ? "pending" : "refused");
  return {
    id: item.id,
    projectKey: item.projectKey,
    action: operation.action,
    scope,
    ...(operation.domain === undefined ? {} : { domain: operation.domain }),
    ...(operation.category === undefined ? {} : { category: String(operation.category) }),
    name: operation.name,
    description: operation.description ?? item.summary,
    ...(operation.action === "upsert" && operation.content !== undefined
      ? { content: operation.content }
      : {}),
    ...(operation.reason === undefined && item.reason === undefined
      ? {}
      : { reason: operation.reason ?? item.reason }),
    status,
    source: "dream",
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function reviewItemTitle(item: ReviewItem): string {
  if (item.kind === "single" && item.operations[0] !== undefined) {
    const operation = item.operations[0];
    return `${operation.action} ${operationTarget(operation)}`;
  }
  return item.title;
}

export function reviewOperationTarget(operation: ReviewOperation): string {
  if (operation.action === "create_domain" || operation.action === "update_domain") {
    return operation.name;
  }
  const location =
    operation.scope === "global" || operation.scope === "profile"
      ? operation.scope
      : (operation.domain ?? "").trim() === "" || operation.domain === "self"
        ? "self"
        : (operation.domain as string);
  return `${location}:${operation.name}`;
}

export function reviewOperationDomain(operation: ReviewOperation): string {
  if (operation.action === "create_domain" || operation.action === "update_domain") return "shared";
  if (operation.scope === "global" || operation.scope === "profile") return operation.scope;
  const domain = (operation.domain ?? "").trim();
  return domain === "" ? "self" : domain;
}

function operationTarget(operation: ReviewOperation): string {
  return reviewOperationTarget(operation);
}

export function reviewItemSignatureFromOperations(
  projectKey: string,
  summary: string,
  operations: readonly BundleOperation[],
): string {
  return bundleSignature(projectKey, summary, operations);
}

export function isReviewItem(value: unknown): value is ReviewItem {
  if (!isRecord(value)) return false;
  if (
    value.schema !== 2 ||
    typeof value.id !== "string" ||
    !isSafeId(value.id) ||
    typeof value.projectKey !== "string" ||
    value.projectKey === "" ||
    (value.kind !== "bundle" && value.kind !== "single") ||
    typeof value.revision !== "string" ||
    typeof value.signature !== "string" ||
    typeof value.title !== "string" ||
    typeof value.summary !== "string" ||
    !isRecord(value.source) ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string" ||
    !Array.isArray(value.operations) ||
    (value.status !== "pending" &&
      value.status !== "applied" &&
      value.status !== "rejected" &&
      value.status !== "refused" &&
      value.status !== "withdrawn")
  ) {
    return false;
  }
  if (value.decision !== undefined) {
    if (!isRecord(value.decision)) return false;
    const outcome = value.decision.outcome;
    if (
      outcome !== "confirmed" &&
      outcome !== "rejected" &&
      outcome !== "refused" &&
      outcome !== "withdrawn"
    )
      return false;
    if (
      value.decision.by !== "user" &&
      value.decision.by !== "policy" &&
      value.decision.by !== "dream" &&
      value.decision.by !== "system"
    )
      return false;
    if (outcome === "withdrawn" && value.decision.by !== "dream" && value.decision.by !== "system")
      return false;
    if (
      outcome !== "withdrawn" &&
      (value.decision.by === "dream" || value.decision.by === "system")
    )
      return false;
    if (typeof value.decision.at !== "string") return false;
    if (value.decision.code !== undefined && !isRejectionCode(value.decision.code)) return false;
    if (value.decision.note !== undefined && typeof value.decision.note !== "string") return false;
    if (value.decision.reason !== undefined && typeof value.decision.reason !== "string")
      return false;
  }
  return value.operations.every((operation) => {
    if (!isRecord(operation)) return false;
    return (
      typeof operation.action === "string" &&
      typeof operation.name === "string" &&
      typeof operation.baseline === "string" &&
      isRecord(operation.diff) &&
      typeof operation.diff.added === "number" &&
      typeof operation.diff.removed === "number" &&
      typeof operation.diff.summary === "string"
    );
  });
}

/** Outcome class of one review record: records in the same class never diverge. */
export type ReviewOutcomeClass = "pending" | "confirmed" | "declined" | "withdrawn";

export function reviewOutcomeClass(item: ReviewItem): ReviewOutcomeClass {
  if (item.status === "pending") return "pending";
  if (item.status === "applied") return "confirmed";
  if (item.status === "withdrawn") return "withdrawn";
  return "declined";
}

function mergeNoteLine(copyName: string): string {
  return `merged ${copyName}`;
}

/** Append the `merged <copy name>` audit line to a decided record's note. */
export function appendMergeNote(item: ReviewItem, copyName: string): ReviewItem {
  const decision = item.decision;
  if (decision === undefined) return item;
  const line = mergeNoteLine(copyName);
  const note = decision.note ?? "";
  if (note.split("\n").includes(line)) return item;
  return {
    ...item,
    decision: { ...decision, note: note === "" ? line : `${note}\n${line}` },
  };
}

/**
 * Compare one Syncthing conflict copy with the canonical review record:
 * identical content is dropped, the same outcome with different metadata keeps
 * the newer `updatedAt` record and notes the merge, and diverging outcomes or
 * proposal content are an explicit conflict.
 */
export function compareReviewItems(
  canonical: ReviewItem | undefined,
  copy: ReviewItem,
  copyName: string,
): ConflictVerdict<ReviewItem> {
  if (canonical === undefined) return { kind: "merged", record: copy };
  if (sameRecord(canonical, copy)) return { kind: "identical" };
  if (canonical.id !== copy.id) return { kind: "conflict", reason: "record id differs" };
  if (canonical.signature !== copy.signature) {
    return { kind: "conflict", reason: "proposal content differs" };
  }
  const canonicalOutcome = reviewOutcomeClass(canonical);
  const copyOutcome = reviewOutcomeClass(copy);
  if (canonicalOutcome !== copyOutcome) {
    return {
      kind: "conflict",
      reason: `outcome diverged: ${canonicalOutcome} vs ${copyOutcome}`,
    };
  }
  if (canonical.decision?.note?.split("\n").includes(mergeNoteLine(copyName)) === true) {
    return { kind: "identical" };
  }
  const winner = copy.updatedAt > canonical.updatedAt ? copy : canonical;
  return { kind: "merged", record: appendMergeNote(winner, copyName) };
}

function serializeReviewItem(item: ReviewItem): string {
  return `${JSON.stringify(item, null, 2)}\n`;
}

const reviewConflictCodec: ConflictRecordCodec<ReviewItem> = {
  parse: (text) => {
    try {
      const parsed: unknown = JSON.parse(text);
      return isReviewItem(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  },
  compare: compareReviewItems,
  serialize: serializeReviewItem,
};

type ReviewFileRead =
  | { readonly state: "absent" }
  | { readonly state: "ok"; readonly record: ReviewItem }
  | { readonly state: "failed"; readonly reason: string };

async function readReviewItemFile(path: string): Promise<ReviewFileRead> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
    return { state: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: "failed", reason: "Invalid JSON" };
  }
  if (!isReviewItem(parsed)) return { state: "failed", reason: "Invalid ReviewItem v2 shape" };
  return { state: "ok", record: parsed };
}

/**
 * Read-only conflict scan of one canonical directory: unresolved copies are
 * returned as conflicts, unreadable copies or canonicals as invalid files.
 * Nothing is written; the locked read path merges mergeable copies first.
 */
export async function scanReviewConflicts(
  dir: string,
  directory: "pending" | "history",
): Promise<{ conflicts: ReviewConflict[]; invalid: ReviewInvalidFile[] }> {
  let groups: Awaited<ReturnType<typeof scanConflictCopies>>;
  try {
    groups = await scanConflictCopies(dir, ".json");
  } catch {
    // The canonical directory read reports an unreadable directory itself.
    return { conflicts: [], invalid: [] };
  }
  const conflicts: ReviewConflict[] = [];
  const invalid: ReviewInvalidFile[] = [];
  for (const group of groups) {
    const canonical = await readReviewItemFile(group.originalPath);
    if (canonical.state === "failed") {
      invalid.push({ path: group.originalPath, reason: canonical.reason });
      continue;
    }
    const canonicalItem = canonical.state === "ok" ? canonical.record : undefined;
    const copies: ReviewConflictCopy[] = [];
    let reason: string | undefined;
    for (const copy of group.copies) {
      const read = await readReviewItemFile(copy.path);
      if (read.state === "failed") {
        invalid.push({ path: copy.path, reason: read.reason });
        continue;
      }
      if (read.state === "absent") continue;
      const verdict = compareReviewItems(canonicalItem, read.record, copy.name);
      if (verdict.kind !== "conflict") continue;
      reason ??= verdict.reason;
      copies.push({
        name: copy.name,
        path: copy.path,
        at: copy.at,
        host: copy.host,
        item: read.record,
      });
    }
    if (copies.length === 0 || reason === undefined) continue;
    const id = group.originalName.replace(/\.json$/, "");
    conflicts.push({
      id,
      directory,
      canonicalPath: group.originalPath,
      canonical: canonicalItem,
      copies,
      reason,
    });
  }
  return { conflicts, invalid };
}

function isLegacyCandidate(value: unknown): value is ProvisionalCandidate {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.projectKey === "string" &&
    (value.action === "upsert" || value.action === "delete") &&
    (value.scope === "global" || value.scope === "domain" || value.scope === "profile") &&
    typeof value.name === "string" &&
    typeof value.description === "string" &&
    (value.status === "pending" || value.status === "refused") &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

interface LegacySnapshot {
  readonly pending: ReviewItem[];
  readonly history: ReviewItem[];
}

interface LegacyFileError {
  readonly path: string;
  readonly reason: string;
}

interface LegacyEntry {
  readonly archived: boolean;
  readonly item: ReviewItem;
}

function resolveLegacyEntryIds(entries: readonly LegacyEntry[]): ReviewItem[] {
  const originalIds = new Set(entries.map((entry) => entry.item.id));
  const usedIds = new Set<string>();
  const resolved: ReviewItem[] = [];
  for (const entry of entries) {
    let id = entry.item.id;
    if (usedIds.has(id)) {
      const base = entry.archived ? `${entry.item.id}-archive` : `${entry.item.id}-legacy`;
      id = base;
      let suffix = 2;
      while (usedIds.has(id) || originalIds.has(id)) {
        id = `${base}-${suffix}`;
        suffix += 1;
      }
    }
    usedIds.add(id);
    resolved.push(id === entry.item.id ? entry.item : { ...entry.item, id });
  }
  return resolved;
}

async function readJsonFiles(dir: string): Promise<{
  files: Array<{ path: string; value: unknown }>;
  errors: LegacyFileError[];
}> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { files: [], errors: [] };
    return { files: [], errors: [{ path: dir, reason: (error as Error).message }] };
  }
  const files: Array<{ path: string; value: unknown }> = [];
  const errors: LegacyFileError[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json") || isConflictCopyName(name)) continue;
    const path = join(dir, name);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      errors.push({ path, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    try {
      files.push({ path, value: JSON.parse(text) as unknown });
    } catch {
      errors.push({ path, reason: "Invalid JSON" });
    }
  }
  return { files, errors };
}

export const REVIEW_LOCK_WAIT_MS = 15_000;
export const REVIEW_LOCK_STALE_MS = 60_000;

export interface ReviewStoreOptions {
  readonly lockWaitMs?: number;
  readonly lockStaleMs?: number;
  readonly expireDays?: number;
  readonly now?: () => number;
}

export interface ReviewStoreConfigureOptions {
  readonly expireDays?: number;
}

export class ReviewStore {
  private dataDir: string;
  private lockWaitMs: number;
  private lockStaleMs: number;
  private expireDays: number;
  private now: () => number;

  constructor(dataDir: string, options: ReviewStoreOptions = {}) {
    this.dataDir = dataDir;
    this.lockWaitMs = options.lockWaitMs ?? REVIEW_LOCK_WAIT_MS;
    this.lockStaleMs = options.lockStaleMs ?? REVIEW_LOCK_STALE_MS;
    this.expireDays = pendingExpireDays(options.expireDays);
    this.now = options.now ?? Date.now;
  }

  configure(dataDir: string, options: ReviewStoreConfigureOptions = {}): void {
    this.dataDir = dataDir;
    if (options.expireDays !== undefined) this.expireDays = pendingExpireDays(options.expireDays);
  }

  private projectPendingItem(item: ReviewItem): ReviewItem {
    return expireReviewItem(item, { expireDays: this.expireDays, nowMs: this.now() });
  }

  /**
   * Run work while holding this project's review lock. Nested calls from the same
   * async flow (for example legacy mutation followed by recordDecision) re-enter
   * the same lock instead of deadlocking, while other processes stay serialized.
   */
  async withProjectLock<T>(projectKey: string, work: () => Promise<T>): Promise<T> {
    const lockPath = this.lockPath(projectKey);
    const held = heldReviewLocks.getStore();
    if (held?.has(lockPath) === true) return work();
    return withLock(
      lockPath,
      async () => {
        const next = new Set(held ?? []);
        next.add(lockPath);
        return heldReviewLocks.run(next, work);
      },
      { waitMs: this.lockWaitMs, staleMs: this.lockStaleMs },
    );
  }

  dataRoot(): string {
    return this.dataDir;
  }

  rootDir(projectKey: string): string {
    return reviewRootDir(this.dataDir, projectKey);
  }

  pendingDir(projectKey: string): string {
    return join(this.rootDir(projectKey), "pending");
  }

  historyDir(projectKey: string): string {
    return join(this.rootDir(projectKey), "history");
  }

  markerPath(projectKey: string): string {
    return join(this.rootDir(projectKey), "migrated-v2.json");
  }

  lockPath(projectKey: string): string {
    return join(this.rootDir(projectKey), "reviews.lock");
  }

  itemPath(projectKey: string, item: ReviewItem): string {
    const dir =
      item.status === "pending" ? this.pendingDir(projectKey) : this.historyDir(projectKey);
    return join(dir, `${item.id}.json`);
  }

  private legacyPaths(projectKey: string) {
    const base = join(this.dataDir, "provisional", encodeProjectKey(projectKey));
    return {
      candidateActive: join(base, "active"),
      candidateArchive: join(base, "archive"),
      bundleActive: join(base, "bundles", "active"),
      bundleArchive: join(base, "bundles", "archive"),
    };
  }

  private async readLegacy(
    projectKey: string,
    options: { readonly failOnInvalid: boolean },
  ): Promise<{ snapshot: LegacySnapshot; errors: LegacyFileError[] }> {
    const paths = this.legacyPaths(projectKey);
    const errors: LegacyFileError[] = [];
    const entries: LegacyEntry[] = [];
    const dirs: Array<{
      dir: string;
      kind: "candidate" | "bundle";
      archived: boolean;
    }> = [
      { dir: paths.candidateActive, kind: "candidate", archived: false },
      { dir: paths.bundleActive, kind: "bundle", archived: false },
      { dir: paths.candidateArchive, kind: "candidate", archived: true },
      { dir: paths.bundleArchive, kind: "bundle", archived: true },
    ];
    for (const entry of dirs) {
      const { files, errors: readErrors } = await readJsonFiles(entry.dir);
      errors.push(...readErrors);
      for (const file of files) {
        const value = file.value;
        if (entry.kind === "bundle") {
          if (!isProposalBundle(value)) {
            errors.push({ path: file.path, reason: "Invalid proposal bundle shape" });
            continue;
          }
          if (value.projectKey !== projectKey) {
            errors.push({ path: file.path, reason: "Bundle belongs to a different project" });
            continue;
          }
          entries.push({
            archived: entry.archived,
            item: reviewItemFromBundle(value, { archived: entry.archived }),
          });
        } else {
          if (!isLegacyCandidate(value)) {
            errors.push({ path: file.path, reason: "Invalid provisional candidate shape" });
            continue;
          }
          if (value.projectKey !== projectKey) {
            errors.push({ path: file.path, reason: "Candidate belongs to a different project" });
            continue;
          }
          entries.push({
            archived: entry.archived,
            item: reviewItemFromCandidate(value, { archived: entry.archived }),
          });
        }
      }
    }
    if (options.failOnInvalid && errors.length > 0) {
      const list = errors.map((error) => `${error.path}: ${error.reason}`).join("; ");
      throw new ReviewMigrationError(
        `Review migration failed; old files were left untouched: ${list}`,
        errors.map((error) => error.path),
      );
    }
    const pending: ReviewItem[] = [];
    const history: ReviewItem[] = [];
    for (const item of resolveLegacyEntryIds(entries)) {
      if (item.status === "pending") pending.push(item);
      else history.push(item);
    }
    return { snapshot: { pending, history }, errors };
  }

  private async readCanonicalDir(
    dir: string,
  ): Promise<{ items: ReviewItem[]; invalid: ReviewInvalidFile[] }> {
    const { files, errors } = await readJsonFiles(dir);
    const items: ReviewItem[] = [];
    const invalid: ReviewInvalidFile[] = errors.map((error) => ({
      path: error.path,
      reason: error.reason,
    }));
    for (const file of files) {
      if (!isReviewItem(file.value)) {
        invalid.push({ path: file.path, reason: "Invalid ReviewItem v2 shape" });
        continue;
      }
      const fileNameId =
        file.path
          .split(/[\\/]/)
          .at(-1)
          ?.replace(/\.json$/, "") ?? "";
      if (file.value.id !== fileNameId) {
        invalid.push({ path: file.path, reason: "File name does not match ReviewItem id" });
        continue;
      }
      items.push(file.value);
    }
    return { items, invalid };
  }

  async migrate(projectKey: string): Promise<ReviewMigrationResult> {
    if (await pathExists(this.markerPath(projectKey))) {
      return { migrated: false, pending: 0, history: 0 };
    }
    const legacy = this.legacyPaths(projectKey);
    const inputs = [
      legacy.candidateActive,
      legacy.candidateArchive,
      legacy.bundleActive,
      legacy.bundleArchive,
      this.pendingDir(projectKey),
      this.historyDir(projectKey),
    ];
    let hasInput = false;
    for (const input of inputs) {
      if (await pathExists(input)) {
        hasInput = true;
        break;
      }
    }
    if (!hasInput) return { migrated: false, pending: 0, history: 0 };
    await mkdir(this.rootDir(projectKey), { recursive: true });
    return this.withProjectLock(projectKey, async () => this.migrateLocked(projectKey));
  }

  private async migrateLocked(projectKey: string): Promise<ReviewMigrationResult> {
    try {
      await readFile(this.markerPath(projectKey), "utf8");
      return { migrated: false, pending: 0, history: 0 };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await mergeLegacyBundleConflicts(this.dataDir, projectKey);
    const { snapshot } = await this.readLegacy(projectKey, { failOnInvalid: true });
    const existingPending = await this.readCanonicalDir(this.pendingDir(projectKey));
    const existingHistory = await this.readCanonicalDir(this.historyDir(projectKey));
    const known = new Map<string, ReviewItem>();
    for (const item of [...existingPending.items, ...existingHistory.items])
      known.set(item.id, item);
    const seen = new Set<string>();
    const plan: ReviewItem[] = [];
    for (const item of [...snapshot.pending, ...snapshot.history]) {
      if (seen.has(item.id)) {
        throw new ReviewMigrationError(
          `Review migration found duplicate legacy item id "${item.id}" for project ${projectKey}.`,
          [this.rootDir(projectKey)],
        );
      }
      seen.add(item.id);
      const existing = known.get(item.id);
      if (existing !== undefined) {
        if (existing.signature !== item.signature || existing.status !== item.status) {
          throw new ReviewMigrationError(
            `Review migration found conflicting canonical item "${item.id}" for project ${projectKey}.`,
            [this.itemPath(projectKey, existing)],
          );
        }
        continue;
      }
      plan.push(item);
    }
    let pendingCount = existingPending.items.length;
    let historyCount = existingHistory.items.length;
    for (const item of plan) {
      if (item.status === "pending") pendingCount += 1;
      else historyCount += 1;
    }
    const written: string[] = [];
    try {
      for (const item of plan) {
        const path = this.itemPath(projectKey, item);
        await atomicWrite(path, `${JSON.stringify(item, null, 2)}\n`);
        written.push(path);
      }
      await atomicWrite(
        this.markerPath(projectKey),
        `${JSON.stringify(
          {
            version: 2,
            projectKey,
            migratedAt: new Date().toISOString(),
            pending: pendingCount,
            history: historyCount,
          },
          null,
          2,
        )}\n`,
      );
    } catch (error) {
      for (const path of written) await rm(path, { force: true }).catch(() => undefined);
      throw error;
    }
    return { migrated: true, pending: pendingCount, history: historyCount };
  }

  async ensureMigrated(projectKey: string): Promise<void> {
    await this.migrate(projectKey);
  }

  private async writeItem(projectKey: string, item: ReviewItem): Promise<void> {
    const path = this.itemPath(projectKey, item);
    await atomicWrite(path, `${JSON.stringify(item, null, 2)}\n`);
  }

  private async removeItemFile(projectKey: string, id: string): Promise<void> {
    await rm(join(this.pendingDir(projectKey), `${id}.json`), { force: true });
  }

  /**
   * Persist a decided item safely: write the decided record into history first,
   * then drop the pending file. A crash between the two steps leaves only a stale
   * pending copy (history already holds the decision); read paths ignore it and
   * locked reads remove it.
   */
  private async commitDecisionLocked(
    projectKey: string,
    existing: ReviewItem,
    updated: ReviewItem,
  ): Promise<void> {
    await this.writeItem(projectKey, updated);
    if (existing.status === "pending") {
      await this.removeItemFile(projectKey, existing.id).catch(() => undefined);
    }
  }

  /** Remove pending copies whose decision is already recorded in history. */
  private async removeStalePendingLocked(projectKey: string): Promise<void> {
    const history = await this.readCanonicalDir(this.historyDir(projectKey));
    if (history.items.length === 0) return;
    const decidedIds = new Set(history.items.map((item) => item.id));
    const pending = await this.readCanonicalDir(this.pendingDir(projectKey));
    for (const item of pending.items) {
      if (!decidedIds.has(item.id)) continue;
      await this.removeItemFile(projectKey, item.id).catch(() => undefined);
    }
  }

  /**
   * Merge Syncthing conflict copies in the canonical pending and history
   * directories. Must run under the project lock; failures stay untouched and
   * are returned so the listing reports them as invalid files.
   */
  private async mergeConflictsLocked(projectKey: string): Promise<ReviewInvalidFile[]> {
    const invalid: ReviewInvalidFile[] = [];
    for (const dir of [this.pendingDir(projectKey), this.historyDir(projectKey)]) {
      try {
        const report = await mergeConflictCopies(dir, ".json", reviewConflictCodec);
        for (const failure of report.failed) invalid.push(failure);
      } catch (error) {
        invalid.push({
          path: dir,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return invalid;
  }

  /** Merge legacy active bundle conflicts while the migration has not run yet. */
  private async mergeLegacyBundlesLocked(projectKey: string): Promise<void> {
    if (await pathExists(this.markerPath(projectKey))) return;
    await mergeLegacyBundleConflicts(this.dataDir, projectKey);
  }

  private async readListing(
    projectKey: string,
    extraInvalid: readonly ReviewInvalidFile[] = [],
  ): Promise<ReviewListing> {
    const pending = await this.readCanonicalDir(this.pendingDir(projectKey));
    const history = await this.readCanonicalDir(this.historyDir(projectKey));
    const pendingConflicts = await scanReviewConflicts(this.pendingDir(projectKey), "pending");
    const historyConflicts = await scanReviewConflicts(this.historyDir(projectKey), "history");
    const decidedIds = new Set(history.items.map((item) => item.id));
    // Expiry is derived on read: an expired pending item is reported as withdrawn
    // by the system without touching its file or the decided history records.
    const projectedPending = pending.items.map((item) => this.projectPendingItem(item));
    const expiredPending = projectedPending.filter(
      (item) =>
        item.status === "withdrawn" && item.decision?.by === "system" && !decidedIds.has(item.id),
    );
    const livePending = projectedPending.filter(
      (item) => !(item.status === "withdrawn" && item.decision?.by === "system"),
    );
    const invalid: ReviewInvalidFile[] = [];
    const seenInvalid = new Set<string>();
    for (const entry of [
      ...pending.invalid,
      ...history.invalid,
      ...pendingConflicts.invalid,
      ...historyConflicts.invalid,
      ...extraInvalid,
    ]) {
      if (seenInvalid.has(entry.path)) continue;
      seenInvalid.add(entry.path);
      invalid.push(entry);
    }
    return {
      pending: livePending
        .filter((item) => !decidedIds.has(item.id))
        .sort(
          (left, right) =>
            left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
        ),
      history: [...history.items, ...expiredPending].sort(
        (left, right) =>
          (right.decision?.at ?? right.updatedAt).localeCompare(
            left.decision?.at ?? left.updatedAt,
          ) || left.id.localeCompare(right.id),
      ),
      invalid,
      conflicts: [...pendingConflicts.conflicts, ...historyConflicts.conflicts],
    };
  }

  async listDetailed(projectKey: string, options: ReviewListOptions = {}): Promise<ReviewListing> {
    if (options.readOnly === true) return this.readListing(projectKey);
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, async () => {
      await this.mergeLegacyBundlesLocked(projectKey);
      const mergeInvalid = await this.mergeConflictsLocked(projectKey);
      await this.removeStalePendingLocked(projectKey);
      return this.readListing(projectKey, mergeInvalid);
    });
  }

  async list(projectKey: string): Promise<ReviewItem[]> {
    const listing = await this.listDetailed(projectKey);
    return [...listing.pending, ...listing.history];
  }

  async listPending(projectKey: string): Promise<ReviewItem[]> {
    const listing = await this.listDetailed(projectKey);
    return [...listing.pending];
  }

  async listHistory(projectKey: string): Promise<ReviewItem[]> {
    const listing = await this.listDetailed(projectKey);
    return [...listing.history];
  }

  async get(projectKey: string, id: string): Promise<ReviewItem | undefined> {
    if (!isSafeId(id)) return undefined;
    const listing = await this.listDetailed(projectKey);
    return [...listing.pending, ...listing.history].find((item) => item.id === id);
  }

  /** Save a new pending item; never overwrite an existing decision or pending revision. */
  async savePending(projectKey: string, item: ReviewItem): Promise<MemoryResult<ReviewItem>> {
    if (!isReviewItem(item) || item.projectKey !== projectKey) {
      return failure("E_INVALID", "Invalid ReviewItem v2 record for this project.");
    }
    if (item.status !== "pending" || item.decision !== undefined) {
      return failure("E_INVALID", "Only undecided pending ReviewItems can be saved as pending.");
    }
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, async () => {
      const existing = await this.getRawLocked(projectKey, item.id);
      if (existing !== undefined) {
        if (existing.signature !== item.signature) {
          return failure(
            "E_STALE",
            `Review item "${item.id}" already exists with different content and cannot be overwritten.`,
          );
        }
        return { ok: true, value: existing };
      }
      await this.writeItem(projectKey, item);
      return { ok: true, value: item };
    });
  }

  private async getRawLocked(projectKey: string, id: string): Promise<ReviewItem | undefined> {
    const history = await this.readCanonicalDir(this.historyDir(projectKey));
    const decided = history.items.find((item) => item.id === id);
    if (decided !== undefined) return decided;
    const pending = await this.readCanonicalDir(this.pendingDir(projectKey));
    const found = pending.items.find((item) => item.id === id);
    return found === undefined ? undefined : this.projectPendingItem(found);
  }

  /**
   * Record a terminal decision. A decision is immutable: once recorded, a second
   * decision for the same item fails with E_STALE instead of overwriting it.
   */
  async recordDecision(
    projectKey: string,
    id: string,
    decision: ReviewDecision,
  ): Promise<MemoryResult<ReviewItem>> {
    if (!isSafeId(id)) return failure("E_INVALID", `Invalid review item id "${id}".`);
    if (decision.outcome === "withdrawn") {
      if (decision.by !== "dream") {
        return failure("E_INVALID", "Only the dream source can withdraw a pending proposal.");
      }
      if (decision.code !== undefined) {
        return failure("E_INVALID", "A withdrawn decision does not take a rejection code.");
      }
    } else if (decision.by === "dream" || decision.by === "system") {
      return failure("E_INVALID", "The dream source can only record withdrawn decisions.");
    }
    if (decision.outcome !== "confirmed" && decision.code !== undefined) {
      if (!isRejectionCode(decision.code)) {
        return failure("E_INVALID", `Unknown rejection code "${String(decision.code)}".`);
      }
    }
    try {
      await this.migrate(projectKey);
    } catch (error) {
      if (error instanceof ReviewMigrationError) {
        return failure("E_MEMORY_UNAVAILABLE", error.message);
      }
      throw error;
    }
    return this.withProjectLock(projectKey, async () => {
      const existing = await this.getRawLocked(projectKey, id);
      if (existing === undefined) {
        return failure("E_NO_BUNDLE", `No review item "${id}" exists for this project.`);
      }
      if (existing.decision !== undefined || existing.status !== "pending") {
        return failure(
          "E_STALE",
          `Review item "${id}" already has decision "${existing.decision?.outcome ?? existing.status}" and cannot be overwritten.`,
        );
      }
      if (decision.outcome === "withdrawn" && existing.source.kind !== "dream") {
        return failure(
          "E_INVALID",
          `Review item "${id}" is not a dream proposal and cannot be withdrawn.`,
        );
      }
      const updated: ReviewItem = this.withDecision(existing, decision);
      await this.commitDecisionLocked(projectKey, existing, updated);
      return { ok: true, value: updated };
    });
  }
  /** Withdraw a pending dream-owned review item; never used for user rejection. */
  async withdrawPending(
    projectKey: string,
    id: string,
    options: { readonly at?: string; readonly note?: string } = {},
  ): Promise<MemoryResult<ReviewItem>> {
    const note = options.note?.trim();
    return this.recordDecision(projectKey, id, {
      outcome: "withdrawn",
      at: options.at ?? new Date().toISOString(),
      by: "dream",
      ...(note === undefined || note === "" ? {} : { note }),
    });
  }

  private withDecision(item: ReviewItem, decision: ReviewDecision): ReviewItem {
    const status: ReviewStatus =
      decision.outcome === "confirmed"
        ? "applied"
        : decision.outcome === "rejected"
          ? "rejected"
          : decision.outcome === "withdrawn"
            ? "withdrawn"
            : "refused";
    const { decision: _previous, ...rest } = item;
    return {
      ...rest,
      status,
      updatedAt: decision.at,
      revision: `${decision.at}:${status}`,
      decision,
    };
  }

  async recentRejections(projectKey: string, limit = 10): Promise<RejectionFeedback[]> {
    const listing = await this.listDetailed(projectKey);
    const rows: RejectionFeedback[] = [];
    for (const item of listing.history) {
      const decision = item.decision;
      if (decision === undefined) continue;
      if (decision.outcome !== "rejected" && decision.outcome !== "refused") continue;
      if (item.status !== "rejected" && item.status !== "refused") continue;
      const operations: RejectionOperationSummary[] = item.operations.map((operation) => ({
        action: operation.action,
        target: safeField(reviewOperationTarget(operation), 200),
        domain: safeField(reviewOperationDomain(operation), 80),
      }));
      const first = operations[0];
      rows.push({
        id: item.id,
        kind: item.kind,
        signature: item.signature,
        outcome: decision.outcome,
        actor: decision.by,
        action: first?.action ?? "bundle",
        target: first?.target ?? item.id,
        domain: first?.domain ?? "",
        operations,
        ...(decision.code === undefined ? {} : { code: decision.code }),
        ...(decision.note === undefined || decision.note.trim() === ""
          ? {}
          : { note: safeField(decision.note, 160) }),
        at: decision.at,
      });
    }
    rows.sort((left, right) => right.at.localeCompare(left.at) || left.id.localeCompare(right.id));
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.floor(limit))) : 10;
    return rows.slice(0, safeLimit);
  }

  /** Read one stored item after migration, taking the project lock for one snapshot. */
  async lookup(projectKey: string, id: string): Promise<ReviewItem | undefined> {
    if (!isSafeId(id)) return undefined;
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, () => this.getRawLocked(projectKey, id));
  }

  /**
   * Resolve one Syncthing conflict by keeping one side: the canonical record
   * (`canonical`) or the newest readable copy (`copy`). The kept record is
   * written back to its canonical path (pending or history by its status) and
   * every copy of the group is deleted.
   */
  async resolveConflict(
    projectKey: string,
    id: string,
    side: ReviewConflictSide,
  ): Promise<MemoryResult<ReviewItem>> {
    if (!isSafeId(id)) return failure("E_INVALID", `Invalid review item id "${id}".`);
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, async () => {
      const groups: Array<{
        dir: string;
        group: { originalPath: string; copies: readonly ConflictCopy[] };
      }> = [];
      for (const dir of [this.pendingDir(projectKey), this.historyDir(projectKey)]) {
        for (const group of await scanConflictCopies(dir, ".json")) {
          if (group.originalName === `${id}.json`) groups.push({ dir, group });
        }
      }
      if (groups.length === 0) {
        return failure("E_NO_BUNDLE", `No unresolved sync conflict exists for "${id}".`);
      }
      let kept: ReviewItem | undefined;
      if (side === "canonical") {
        for (const { group } of groups) {
          const canonical = await readReviewItemFile(group.originalPath);
          if (canonical.state === "ok") kept = canonical.record;
        }
        if (kept === undefined) {
          return failure(
            "E_NO_BUNDLE",
            `The canonical file for "${id}" is missing; keep the conflict copy instead.`,
          );
        }
      } else {
        let best: { at: string; record: ReviewItem } | undefined;
        for (const { group } of groups) {
          for (const copy of group.copies) {
            const read = await readReviewItemFile(copy.path);
            if (read.state !== "ok") continue;
            if (best === undefined || copy.at > best.at) {
              best = { at: copy.at, record: read.record };
            }
          }
        }
        if (best === undefined) {
          return failure(
            "E_NO_BUNDLE",
            `No readable conflict copy exists for "${id}"; keep the canonical version instead.`,
          );
        }
        kept = best.record;
      }
      try {
        await atomicWrite(this.itemPath(projectKey, kept), serializeReviewItem(kept));
        for (const { group } of groups) {
          for (const copy of group.copies) await rm(copy.path, { force: true });
        }
      } catch (error) {
        return failure(
          "E_MEMORY_UNAVAILABLE",
          `Could not resolve the sync conflict for "${id}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (kept.status === "pending") {
        await rm(join(this.historyDir(projectKey), `${id}.json`), { force: true }).catch(
          () => undefined,
        );
      } else {
        await this.removeItemFile(projectKey, id).catch(() => undefined);
      }
      return { ok: true, value: kept };
    });
  }

  private async readCanonicalItemsStrict(dir: string): Promise<ReviewItem[]> {
    let names: string[];
    try {
      names = (await readdir(dir)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const items: ReviewItem[] = [];
    for (const name of names) {
      if (!name.endsWith(".json") || isConflictCopyName(name)) continue;
      const path = join(dir, name);
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!isReviewItem(parsed)) continue;
      if (parsed.id !== name.slice(0, -5)) continue;
      items.push(parsed);
    }
    return items;
  }

  private async canonicalItemsSnapshot(projectKey: string): Promise<ReviewItem[]> {
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, async () => {
      const pending = (await this.readCanonicalItemsStrict(this.pendingDir(projectKey))).map(
        (item) => this.projectPendingItem(item),
      );
      const history = await this.readCanonicalItemsStrict(this.historyDir(projectKey));
      const decidedIds = new Set(history.map((item) => item.id));
      return [...pending.filter((item) => !decidedIds.has(item.id)), ...history];
    });
  }

  /** Active single-candidate views (pending, refused and user-rejected). */
  async listCandidates(projectKey: string): Promise<ProvisionalCandidate[]> {
    const items = await this.canonicalItemsSnapshot(projectKey);
    const candidates: ProvisionalCandidate[] = [];
    for (const item of items) {
      if (item.kind !== "single") continue;
      if (item.status === "applied" || item.status === "withdrawn") continue;
      if (item.id !== provisionalCandidateId(projectKey, item.signature)) continue;
      const candidate = candidateFromReviewItem(item);
      if (candidate !== undefined) candidates.push(candidate);
    }
    candidates.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
    return candidates;
  }

  /** Pending and refused counts for one project's candidate pool. */
  async candidateCounts(projectKey: string): Promise<{ pending: number; refused: number }> {
    const candidates = await this.listCandidates(projectKey);
    let pending = 0;
    let refused = 0;
    for (const candidate of candidates) {
      if (candidate.status === "pending") pending += 1;
      else refused += 1;
    }
    return { pending, refused };
  }

  /** Save or refresh a pending dream candidate as a canonical single review item. */
  async saveCandidate(
    projectKey: string,
    proposal: ProvisionalCandidateProposal,
    _scan?: ProvisionalCandidate["scan"],
  ): Promise<ProvisionalCandidate> {
    const signature = candidateSignature(proposal);
    const id = provisionalCandidateId(projectKey, signature);
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, async () => {
      const existing = await this.getRawLocked(projectKey, id);
      const now = new Date().toISOString();
      if (existing !== undefined) {
        if (existing.kind === "single" && existing.status === "pending") {
          const updated = reviewItemFromCandidateProposal(projectKey, proposal, {
            createdAt: existing.createdAt,
            updatedAt: now,
            revision: `${now}:pending`,
          });
          const next: ReviewItem = { ...updated, id: existing.id };
          await this.writeItem(projectKey, next);
          const candidate = candidateFromReviewItem(next);
          if (candidate !== undefined) return candidate;
        }
        const existingView = candidateFromReviewItem(existing, {
          statusOverride: "refused",
        });
        if (existingView !== undefined) return existingView;
        return {
          id,
          projectKey,
          action: proposal.action,
          scope: proposal.scope,
          ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
          ...(proposal.category === undefined ? {} : { category: proposal.category }),
          name: proposal.name,
          description: proposal.description,
          ...(proposal.content === undefined ? {} : { content: proposal.content }),
          ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
          status: "refused",
          source: "dream",
          createdAt: existing.createdAt,
          updatedAt: existing.updatedAt,
        };
      }
      const item = reviewItemFromCandidateProposal(projectKey, proposal, {
        createdAt: now,
        updatedAt: now,
        revision: `${now}:pending`,
      });
      await this.writeItem(projectKey, item);
      const candidate = candidateFromReviewItem(item);
      if (candidate === undefined) {
        throw new Error(`Cannot build a candidate view for "${id}".`);
      }
      return candidate;
    });
  }

  /** Active proposal bundle views (pending, refused, rejected and withdrawn). */
  async listProposalBundles(projectKey: string): Promise<ProposalBundle[]> {
    const items = await this.canonicalItemsSnapshot(projectKey);
    const bundles: ProposalBundle[] = [];
    for (const item of items) {
      if (item.kind !== "bundle") continue;
      if (item.status === "applied") continue;
      bundles.push(proposalBundleFromReviewItem(item));
    }
    bundles.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
    return bundles;
  }

  /** Save a pending proposal bundle through the canonical review store. */
  async saveProposalBundle(
    projectKey: string,
    proposal: ProposalBundle,
  ): Promise<MemoryResult<ProposalBundle>> {
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, async () => {
      const existing = await this.getRawLocked(projectKey, proposal.id);
      const proposalSignature = bundleSignature(
        proposal.projectKey,
        proposal.summary,
        proposal.operations,
      );
      if (existing !== undefined) {
        if (existing.signature !== proposalSignature) {
          return failure(
            "E_STALE",
            `Proposal bundle "${existing.id}" already exists with different content and cannot be overwritten. Change the summary or operations (including content) so it forms a different bundle.`,
          );
        }
        if (existing.status === "pending") {
          return { ok: true, value: proposalBundleFromReviewItem(existing) };
        }
        if (existing.status === "refused" || existing.status === "rejected") {
          return failure(
            "E_STALE",
            `Proposal bundle "${existing.id}" was previously refused and cannot be proposed again. Change the bundle summary or operations (including content) so it forms a different bundle.`,
          );
        }
        if (existing.status === "withdrawn") {
          return failure(
            "E_STALE",
            `Proposal bundle "${existing.id}" was withdrawn and cannot be proposed again. Change the summary, operations, or their content so it forms a different bundle.`,
          );
        }
        return failure(
          "E_STALE",
          `Proposal bundle "${existing.id}" was already applied and cannot be proposed again. Change the summary or operations (including content) so it forms a different bundle.`,
        );
      }
      const item = reviewItemFromBundle(proposal);
      await this.writeItem(projectKey, item);
      return { ok: true, value: proposalBundleFromReviewItem(item) };
    });
  }

  /** Remove a pending canonical item file created by a failed immediate apply. */
  async removePendingItem(projectKey: string, id: string): Promise<void> {
    if (!isSafeId(id)) return;
    await this.withProjectLock(projectKey, () => this.removeItemFile(projectKey, id));
  }

  /**
   * Finalize a committed bundle transaction during journal recovery: record the
   * confirmed decision when the item is still pending. Already-decided or absent
   * items are left untouched so recovery stays idempotent.
   */
  async finalizeCommittedBundle(projectKey: string, bundleId: string): Promise<void> {
    if (!isSafeId(bundleId)) return;
    await this.migrate(projectKey);
    await this.withProjectLock(projectKey, async () => {
      const existing = await this.getRawLocked(projectKey, bundleId);
      if (existing === undefined || existing.status !== "pending") return;
      const recorded = await this.recordDecision(projectKey, bundleId, {
        outcome: "confirmed",
        at: new Date().toISOString(),
        by: "user",
      });
      if (!recorded.ok) throw new Error(recorded.message);
    });
  }

  /**
   * Last-resort canonical write after a bundle's memory changes committed but
   * the decision audit write failed; keeps the item out of the pending pool.
   */
  async finalizeApplied(projectKey: string, id: string, at: string): Promise<void> {
    if (!isSafeId(id)) return;
    await this.migrate(projectKey);
    await this.withProjectLock(projectKey, async () => {
      const existing = await this.getRawLocked(projectKey, id);
      if (existing === undefined || existing.status !== "pending") return;
      const updated = this.withDecision(existing, {
        outcome: "confirmed",
        at,
        by: "user",
      });
      await this.commitDecisionLocked(projectKey, existing, updated);
    });
  }

  journalDir(projectKey: string): string {
    return join(this.dataDir, "transactions", encodeProjectKey(projectKey));
  }

  journalPath(projectKey: string, bundleId: string, transactionId: string): string {
    if (!isSafeId(bundleId)) {
      throw new Error(
        `Invalid bundle id "${bundleId}": use only letters, digits, dots, hyphens and underscores.`,
      );
    }
    if (!isSafeId(transactionId)) {
      throw new Error(
        `Invalid transaction id "${transactionId}": use only letters, digits, dots, hyphens and underscores.`,
      );
    }
    return join(this.journalDir(projectKey), `${bundleId}-${transactionId}.json`);
  }

  async writeJournal(journal: BundleJournal): Promise<string> {
    const path = this.journalPath(journal.projectKey, journal.bundleId, journal.transactionId);
    await atomicWrite(path, `${JSON.stringify(journal, null, 2)}\n`);
    return path;
  }

  async readJournal(_projectKey: string, path: string): Promise<BundleJournal> {
    return parseBundleJournal(await readFile(path, "utf8"), path);
  }

  async listJournalPaths(projectKey: string): Promise<string[]> {
    const dir = this.journalDir(projectKey);
    try {
      const names = await readdir(dir);
      return names
        .filter((name) => name.endsWith(".json"))
        .map((name) => join(dir, name))
        .sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async removeJournal(projectKey: string, transactionId: string, bundleId: string): Promise<void> {
    await rm(this.journalPath(projectKey, bundleId, transactionId), { force: true });
  }

  /** Serialize bundle transactions, recovery and journals for one project. */
  async withTransactionLock<T>(projectKey: string, task: () => Promise<T>): Promise<T> {
    await mkdir(this.rootDir(projectKey), { recursive: true });
    return withLock(join(this.rootDir(projectKey), "bundle-transaction.lock"), task);
  }

  /** Build a stable signature for a candidate-shaped proposal. */
  static candidateSignature(proposal: {
    readonly action: string;
    readonly scope: string;
    readonly domain?: string;
    readonly name: string;
  }): string {
    return [
      proposal.action,
      proposal.scope,
      proposal.domain ?? "",
      normalizeEntryNameKey(proposal.name),
    ].join("|");
  }
}

export function rejectionFingerprint(item: ReviewItem): string {
  return createHash("sha256")
    .update(`${item.projectKey}\n${item.signature}`)
    .digest("hex")
    .slice(0, 16);
}
