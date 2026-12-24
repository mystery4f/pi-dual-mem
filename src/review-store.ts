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
  type BundleOperation,
  type BundleOperationAction,
  bundleSignature,
  isProposalBundle,
  type ProposalBundle,
} from "./bundle-store.js";
import { oneLine as flattenOneLine } from "./display-text.js";
import { normalizeEntryNameKey } from "./entry-name.js";
import { atomicWrite } from "./file-lock.js";
import { isSyncConflictName } from "./host-file.js";
import type { MemoryCategory } from "./memory.js";
import { encodeProjectKey } from "./project-key.js";
import type { ProvisionalCandidate } from "./provisional-store.js";
import { candidateSignature } from "./provisional-store.js";
import { scanTextForQuarantine } from "./quarantine.js";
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

export type ReviewItemKind = "bundle" | "single";
export type ReviewStatus = "pending" | "applied" | "rejected" | "refused" | "withdrawn";
export type ReviewDecisionOutcome = "confirmed" | "rejected" | "refused" | "withdrawn";
export type ReviewDecisionActor = "user" | "policy" | "dream";
export type ReviewSourceKind = "dream" | "heuristic" | "model" | "legacy";

export interface ReviewDecision {
  readonly outcome: ReviewDecisionOutcome;
  readonly code?: RejectionCode;
  readonly note?: string;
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
}

export interface ReviewMigrationResult {
  readonly migrated: boolean;
  readonly pending: number;
  readonly history: number;
}

export interface ReviewListOptions {
  /**
   * Skip migration, legacy sync and locking so diagnostics can read canonical
   * files without writing. Invalid files are still reported in full.
   */
  readonly readOnly?: boolean;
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
    summary: oneLine(bundle.summary),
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
      value.decision.by !== "dream"
    )
      return false;
    if (outcome === "withdrawn" && value.decision.by !== "dream") return false;
    if (outcome !== "withdrawn" && value.decision.by === "dream") return false;
    if (typeof value.decision.at !== "string") return false;
    if (value.decision.code !== undefined && !isRejectionCode(value.decision.code)) return false;
    if (value.decision.note !== undefined && typeof value.decision.note !== "string") return false;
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
    if (!name.endsWith(".json") || isSyncConflictName(name)) continue;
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
}

export class ReviewStore {
  private dataDir: string;
  private lockWaitMs: number;
  private lockStaleMs: number;

  constructor(dataDir: string, options: ReviewStoreOptions = {}) {
    this.dataDir = dataDir;
    this.lockWaitMs = options.lockWaitMs ?? REVIEW_LOCK_WAIT_MS;
    this.lockStaleMs = options.lockStaleMs ?? REVIEW_LOCK_STALE_MS;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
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

  rootDir(projectKey: string): string {
    return join(this.dataDir, "reviews", encodeProjectKey(projectKey));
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

  /** Mirror legacy items that appeared or changed after the one-time migration. */
  private async syncLegacyLocked(projectKey: string): Promise<void> {
    const { snapshot } = await this.readLegacy(projectKey, { failOnInvalid: true });
    const pending = await this.readCanonicalDir(this.pendingDir(projectKey));
    const history = await this.readCanonicalDir(this.historyDir(projectKey));
    const known = new Map<string, ReviewItem>();
    for (const item of [...pending.items, ...history.items]) known.set(item.id, item);
    for (const item of [...snapshot.pending, ...snapshot.history]) {
      const existing = known.get(item.id);
      if (existing === undefined) {
        await this.writeItem(projectKey, item);
        known.set(item.id, item);
        continue;
      }
      if (existing.decision !== undefined || existing.status !== "pending") continue;
      if (item.status === "pending") continue;
      const updated: ReviewItem = {
        ...existing,
        status: item.status,
        updatedAt: item.updatedAt,
        revision: item.revision,
        ...(item.decision === undefined ? {} : { decision: item.decision }),
      };
      await this.removeItemFile(projectKey, existing.id);
      await this.writeItem(projectKey, updated);
      known.set(updated.id, updated);
    }
  }

  private async readListing(projectKey: string): Promise<ReviewListing> {
    const pending = await this.readCanonicalDir(this.pendingDir(projectKey));
    const history = await this.readCanonicalDir(this.historyDir(projectKey));
    return {
      pending: pending.items.sort(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
      ),
      history: history.items.sort(
        (left, right) =>
          (right.decision?.at ?? right.updatedAt).localeCompare(
            left.decision?.at ?? left.updatedAt,
          ) || left.id.localeCompare(right.id),
      ),
      invalid: [...pending.invalid, ...history.invalid],
    };
  }

  async listDetailed(projectKey: string, options: ReviewListOptions = {}): Promise<ReviewListing> {
    if (options.readOnly === true) return this.readListing(projectKey);
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, async () => {
      await this.syncLegacyLocked(projectKey);
      return this.readListing(projectKey);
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
    const pending = await this.readCanonicalDir(this.pendingDir(projectKey));
    const found = pending.items.find((item) => item.id === id);
    if (found !== undefined) return found;
    const history = await this.readCanonicalDir(this.historyDir(projectKey));
    return history.items.find((item) => item.id === id);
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
    } else if (decision.by === "dream") {
      return failure("E_INVALID", "The dream source can only record withdrawn decisions.");
    }
    if (decision.outcome !== "confirmed" && decision.code !== undefined) {
      if (!isRejectionCode(decision.code)) {
        return failure("E_INVALID", `Unknown rejection code "${String(decision.code)}".`);
      }
    }
    await this.migrate(projectKey);
    return this.withProjectLock(projectKey, async () => {
      const existing = await this.getRawLocked(projectKey, id);
      if (existing !== undefined) {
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
        await this.removeItemFile(projectKey, existing.id);
        await this.writeItem(projectKey, updated);
        return { ok: true, value: updated };
      }
      // The item may still live only in the legacy store (for example a bundle
      // rejected before the first canonical read).
      let legacySnapshot: LegacySnapshot;
      try {
        legacySnapshot = (await this.readLegacy(projectKey, { failOnInvalid: true })).snapshot;
      } catch (error) {
        if (error instanceof ReviewMigrationError) {
          return failure("E_MEMORY_UNAVAILABLE", error.message);
        }
        throw error;
      }
      const legacy = [...legacySnapshot.pending, ...legacySnapshot.history].find(
        (item) => item.id === id,
      );
      if (legacy === undefined) {
        return failure("E_NO_BUNDLE", `No review item "${id}" exists for this project.`);
      }
      if (legacy.decision !== undefined && legacy.status !== "pending") {
        if (legacy.decision.outcome === decision.outcome) {
          return { ok: true, value: legacy };
        }
        // A legacy refusal is auto-derived policy state; an explicit user
        // rejection may refine it once, but never overwrite another decision.
        if (
          !(
            decision.by === "user" &&
            decision.outcome === "rejected" &&
            legacy.status === "refused"
          )
        ) {
          return failure(
            "E_STALE",
            `Review item "${id}" already has decision "${legacy.decision.outcome}" and cannot be overwritten.`,
          );
        }
      }
      if (decision.outcome === "withdrawn" && legacy.source.kind !== "dream") {
        return failure(
          "E_INVALID",
          `Review item "${id}" is not a dream proposal and cannot be withdrawn.`,
        );
      }
      const { decision: _legacyDecision, ...base } = legacy;
      const updated = this.withDecision({ ...base, status: "pending" }, decision);
      await this.writeItem(projectKey, updated);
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
