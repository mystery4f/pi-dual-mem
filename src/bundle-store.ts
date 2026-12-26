/**
 * Proposal bundle model, signature and baseline fingerprint helpers, journal
 * snapshot shapes and read-only readers for the retired
 * `<dataDir>/provisional/<key>/bundles/active|archive` files. Bundle
 * transactions persist through the canonical ReviewStore; the legacy files are
 * only read by the one-time migration and by read-only surfaces before
 * migration.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { MemoryCategory } from "./memory.js";
import { encodeProjectKey } from "./project-key.js";
import {
  type ConflictRecordCodec,
  type ConflictVerdict,
  isConflictCopyName,
  mergeConflictCopies,
  sameRecord,
  scanConflictCopies,
} from "./store/sync-conflict.js";

export type BundleOperationAction = "upsert" | "delete" | "create_domain" | "update_domain";
export type BundleEntryScope = "global" | "domain" | "profile";

export interface BundleUpsertOperation {
  readonly action: "upsert";
  readonly scope: BundleEntryScope;
  readonly domain?: string;
  readonly category: MemoryCategory;
  readonly name: string;
  readonly description?: string;
  readonly content: string;
  readonly reason?: string;
  readonly baseline: string;
}

export interface BundleDeleteOperation {
  readonly action: "delete";
  readonly scope: BundleEntryScope;
  readonly domain?: string;
  readonly name: string;
  readonly reason?: string;
  readonly baseline: string;
}

export interface BundleCreateDomainOperation {
  readonly action: "create_domain";
  readonly name: string;
  readonly description: string;
  readonly reason?: string;
  readonly baseline: string;
}

export interface BundleUpdateDomainOperation {
  readonly action: "update_domain";
  readonly name: string;
  readonly description: string;
  readonly reason?: string;
  readonly baseline: string;
}

export type BundleOperation =
  | BundleUpsertOperation
  | BundleDeleteOperation
  | BundleCreateDomainOperation
  | BundleUpdateDomainOperation;

type WithoutBaseline<T> = T extends unknown ? Omit<T, "baseline"> : never;

export type BundleOperationInput = WithoutBaseline<BundleOperation>;

export interface BundleEvidence {
  readonly recordIds?: readonly string[];
  readonly note?: string;
}

export interface BundleProposalInput {
  readonly summary: string;
  readonly reason?: string;
  readonly operations: readonly BundleOperationInput[];
  readonly evidence?: BundleEvidence;
}

export type BundleStatus = "pending" | "refused" | "withdrawn";
export type BundleSource = "dream";

export interface ProposalBundle {
  readonly version: 1;
  readonly id: string;
  readonly projectKey: string;
  readonly summary: string;
  readonly reason?: string;
  readonly operations: readonly BundleOperation[];
  readonly status: BundleStatus;
  readonly source: BundleSource;
  readonly evidence?: BundleEvidence;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BundleFileSnapshot {
  readonly kind: "file";
  readonly path: string;
  readonly existed: boolean;
  readonly content?: string;
}

export interface BundleDirectoryFile {
  readonly path: string;
  readonly content: string;
}

export interface BundleDirectorySnapshot {
  readonly kind: "dir";
  readonly path: string;
  readonly existed?: boolean;
  readonly files: readonly BundleDirectoryFile[];
}

export type BundleSnapshot = BundleFileSnapshot | BundleDirectorySnapshot;

export type BundleJournalState = "prepared" | "rolling-back" | "committed" | "rolled-back";
export interface BundleJournal {
  readonly version: 1;
  readonly transactionId: string;
  readonly bundleId: string;
  readonly projectKey: string;
  readonly state: BundleJournalState;
  readonly startedAt: string;
  readonly snapshots: readonly BundleSnapshot[];
  readonly restoredSnapshots?: number;
}

export interface BundleInvalidFile {
  readonly id: string;
  readonly fileName: string;
  readonly reason: string;
}

/** Unresolved Syncthing conflict for one legacy active bundle file. */
export interface BundleConflict {
  readonly id: string;
  readonly canonicalPath: string;
  readonly copies: readonly string[];
  readonly reason: string;
}

export interface BundleActiveListing {
  readonly bundles: ProposalBundle[];
  readonly invalid: BundleInvalidFile[];
  readonly conflicts: BundleConflict[];
}

export function normalizeBundleEntryName(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, " ").trim();
}

function operationIdentity(operation: BundleOperationInput): string {
  const baseline = (operation as { readonly baseline?: unknown }).baseline;
  const baselineValue = typeof baseline === "string" ? baseline : "";
  if (operation.action === "create_domain" || operation.action === "update_domain") {
    return JSON.stringify([
      operation.action,
      operation.name.trim(),
      operation.description,
      operation.reason ?? "",
      baselineValue,
    ]);
  }
  const domain = operation.scope === "domain" ? (operation.domain ?? "self").trim() : "";
  const name = normalizeBundleEntryName(operation.name);
  if (operation.action === "upsert") {
    return JSON.stringify([
      "upsert",
      operation.scope,
      domain,
      operation.category,
      name,
      operation.description ?? "",
      operation.content,
      operation.reason ?? "",
      baselineValue,
    ]);
  }
  return JSON.stringify([
    "delete",
    operation.scope,
    domain,
    name,
    operation.reason ?? "",
    baselineValue,
  ]);
}

export function bundleSignature(
  projectKey: string,
  summary: string,
  operations: readonly BundleOperationInput[],
): string {
  const payload = [projectKey, summary.trim(), ...operations.map(operationIdentity)].join("\n");
  return createHash("sha256").update(payload).digest("hex");
}

export function bundleId(
  projectKey: string,
  summary: string,
  operations: readonly BundleOperationInput[],
): string {
  return `bundle-${bundleSignature(projectKey, summary, operations).slice(0, 8)}`;
}

export function entryFingerprint(
  entry:
    | {
        readonly name: string;
        readonly type: string;
        readonly description?: string;
        readonly body: string;
      }
    | undefined,
): string {
  if (entry === undefined) return "absent";
  const payload = ["entry", entry.name, entry.type, entry.description ?? "", entry.body].join(
    "\u0000",
  );
  return createHash("sha256").update(payload).digest("hex");
}

export function domainFingerprint(
  definition: { readonly description?: string } | undefined,
  active: boolean,
): string {
  const payload = [
    "domain",
    definition === undefined ? "absent" : (definition.description ?? ""),
    active ? "1" : "0",
  ].join("\u0000");
  return createHash("sha256").update(payload).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a value is a single safe path segment for a bundle or transaction id. */
export function isSafeBundleId(value: string): boolean {
  return value.length > 0 && value.length <= 200 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

/** Whether a snapshot path is absolute and already normalized (no traversal segments). */
export function isNormalizedAbsolutePath(value: string): boolean {
  return isAbsolute(value) && resolve(value) === value;
}

/** Whether a directory snapshot's relative file path stays inside its snapshot directory. */
export function isSafeSnapshotRelativePath(value: string): boolean {
  if (value === "" || isAbsolute(value) || value.includes("\0")) return false;
  const segments = value.split(/[\\/]/);
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function isJournalSnapshot(value: unknown): value is BundleSnapshot {
  if (!isRecord(value)) return false;
  if (typeof value.path !== "string" || !isNormalizedAbsolutePath(value.path)) return false;
  if (value.kind === "file") {
    if (typeof value.existed !== "boolean") return false;
    return value.content === undefined || typeof value.content === "string";
  }
  if (value.kind === "dir") {
    if (value.existed !== undefined && typeof value.existed !== "boolean") return false;
    if (!Array.isArray(value.files)) return false;
    return value.files.every(
      (file) =>
        isRecord(file) &&
        typeof file.path === "string" &&
        isSafeSnapshotRelativePath(file.path) &&
        typeof file.content === "string",
    );
  }
  return false;
}

function isBundleOperation(value: unknown): value is BundleOperation {
  if (!isRecord(value) || typeof value.action !== "string") return false;
  if (typeof value.baseline !== "string") return false;
  if (value.action === "create_domain" || value.action === "update_domain") {
    return typeof value.name === "string" && typeof value.description === "string";
  }
  if (value.action !== "upsert" && value.action !== "delete") return false;
  if (value.scope !== "global" && value.scope !== "domain" && value.scope !== "profile")
    return false;
  if (value.scope === "domain" && value.domain !== undefined && typeof value.domain !== "string")
    return false;
  if (typeof value.name !== "string") return false;
  if (value.action === "upsert") {
    return (
      typeof value.content === "string" &&
      typeof value.category === "string" &&
      (value.description === undefined || typeof value.description === "string")
    );
  }
  return true;
}

export function isProposalBundle(value: unknown): value is ProposalBundle {
  if (!isRecord(value)) return false;
  return (
    value.version === 1 &&
    typeof value.id === "string" &&
    typeof value.projectKey === "string" &&
    typeof value.summary === "string" &&
    (value.status === "pending" || value.status === "refused" || value.status === "withdrawn") &&
    value.source === "dream" &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string" &&
    Array.isArray(value.operations) &&
    value.operations.every(isBundleOperation)
  );
}

/** Parse and validate a transaction journal file; fails with its path in the message. */
export function parseBundleJournal(text: string, path: string): BundleJournal {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(
      `Transaction journal ${path} is unreadable. Nothing was applied from it; inspect the file before retrying.`,
    );
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    typeof parsed.transactionId !== "string" ||
    !isSafeBundleId(parsed.transactionId) ||
    typeof parsed.bundleId !== "string" ||
    !isSafeBundleId(parsed.bundleId) ||
    typeof parsed.projectKey !== "string" ||
    parsed.projectKey === "" ||
    (parsed.state !== "prepared" &&
      parsed.state !== "rolling-back" &&
      parsed.state !== "committed" &&
      parsed.state !== "rolled-back") ||
    typeof parsed.startedAt !== "string" ||
    !Array.isArray(parsed.snapshots) ||
    !parsed.snapshots.every(isJournalSnapshot) ||
    (parsed.restoredSnapshots !== undefined &&
      (typeof parsed.restoredSnapshots !== "number" ||
        !Number.isInteger(parsed.restoredSnapshots) ||
        parsed.restoredSnapshots < 0 ||
        parsed.restoredSnapshots > parsed.snapshots.length))
  ) {
    throw new Error(
      `Transaction journal ${path} is unreadable. Nothing was applied from it; inspect the file before retrying.`,
    );
  }
  return parsed as unknown as BundleJournal;
}

/** Retired legacy bundle directory for one project. */
export function legacyBundleDir(dataDir: string, projectKey: string): string {
  return join(dataDir, "provisional", encodeProjectKey(projectKey), "bundles");
}

export function legacyBundleActiveDir(dataDir: string, projectKey: string): string {
  return join(legacyBundleDir(dataDir, projectKey), "active");
}

export function legacyBundleArchiveDir(dataDir: string, projectKey: string): string {
  return join(legacyBundleDir(dataDir, projectKey), "archive");
}

async function readLegacyActiveFile(
  path: string,
): Promise<{ ok: true; value: ProposalBundle } | { ok: false; reason: string } | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "Invalid JSON" };
  }
  if (!isProposalBundle(parsed)) {
    return { ok: false, reason: "Invalid proposal bundle shape" };
  }
  return { ok: true, value: parsed };
}

function bundleOutcomeClass(bundle: ProposalBundle): "pending" | "declined" | "withdrawn" {
  if (bundle.status === "refused") return "declined";
  if (bundle.status === "withdrawn") return "withdrawn";
  return "pending";
}

/**
 * Compare one Syncthing conflict copy with the canonical legacy bundle: equal
 * content is dropped, the same outcome with different metadata keeps the newer
 * `updatedAt` record, and diverging outcomes or operations are a conflict.
 */
export function compareProposalBundles(
  canonical: ProposalBundle | undefined,
  copy: ProposalBundle,
  _copyName: string,
): ConflictVerdict<ProposalBundle> {
  if (canonical === undefined) return { kind: "merged", record: copy };
  if (sameRecord(canonical, copy)) return { kind: "identical" };
  if (canonical.id !== copy.id) return { kind: "conflict", reason: "bundle id differs" };
  const canonicalOutcome = bundleOutcomeClass(canonical);
  const copyOutcome = bundleOutcomeClass(copy);
  if (canonicalOutcome !== copyOutcome) {
    return { kind: "conflict", reason: `outcome diverged: ${canonicalOutcome} vs ${copyOutcome}` };
  }
  const canonicalSignature = bundleSignature(
    canonical.projectKey,
    canonical.summary,
    canonical.operations,
  );
  const copySignature = bundleSignature(copy.projectKey, copy.summary, copy.operations);
  if (canonicalSignature !== copySignature) {
    return { kind: "conflict", reason: "proposal content differs" };
  }
  return { kind: "merged", record: copy.updatedAt > canonical.updatedAt ? copy : canonical };
}

const proposalBundleCodec: ConflictRecordCodec<ProposalBundle> = {
  parse: (text) => {
    try {
      const parsed: unknown = JSON.parse(text);
      return isProposalBundle(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  },
  compare: compareProposalBundles,
  serialize: (bundle) => `${JSON.stringify(bundle, null, 2)}\n`,
};

/**
 * Merge Syncthing conflict copies of legacy active bundle files: identical or
 * same-outcome copies collapse into the canonical file, diverging copies stay
 * as an explicit conflict. The caller must hold the review project lock.
 */
export async function mergeLegacyBundleConflicts(
  dataDir: string,
  projectKey: string,
): Promise<{ readonly merged: readonly string[]; readonly conflicts: readonly BundleConflict[] }> {
  const report = await mergeConflictCopies(
    legacyBundleActiveDir(dataDir, projectKey),
    ".json",
    proposalBundleCodec,
  );
  return {
    merged: report.merged,
    conflicts: report.conflicts.map((group) => ({
      id: group.originalName.replace(/\.json$/, ""),
      canonicalPath: group.originalPath,
      copies: group.copies.map((copy) => copy.name),
      reason: "conflict copy diverges from the canonical bundle",
    })),
  };
}

/**
 * Read-only listing of legacy active bundle files with invalid-file reporting.
 * A missing directory is an empty listing; other directory read errors throw.
 */
export async function listLegacyActiveBundles(
  dataDir: string,
  projectKey: string,
): Promise<BundleActiveListing> {
  const dir = legacyBundleActiveDir(dataDir, projectKey);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { bundles: [], invalid: [], conflicts: [] };
    }
    throw error;
  }
  const bundles: ProposalBundle[] = [];
  const invalid: BundleInvalidFile[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json") || isConflictCopyName(name)) continue;
    const fileName = name;
    const id = name.slice(0, -".json".length);
    const parsed = await readLegacyActiveFile(join(dir, name));
    if (parsed === undefined) continue;
    if (!parsed.ok) {
      invalid.push({ id, fileName, reason: parsed.reason });
      continue;
    }
    const bundle = parsed.value;
    if (!isSafeBundleId(bundle.id)) {
      invalid.push({ id, fileName, reason: "Unsafe bundle id" });
      continue;
    }
    if (bundle.id !== id) {
      invalid.push({ id, fileName, reason: "Bundle file name does not match bundle id" });
      continue;
    }
    if (bundle.projectKey !== projectKey) {
      invalid.push({ id, fileName, reason: "Bundle belongs to a different project" });
      continue;
    }
    bundles.push(bundle);
  }
  const conflicts: BundleConflict[] = [];
  for (const group of await scanConflictCopies(dir, ".json")) {
    const canonical = await readLegacyActiveFile(group.originalPath);
    const canonicalBundle = canonical?.ok === true ? canonical.value : undefined;
    const copies: string[] = [];
    let reason: string | undefined;
    for (const copy of group.copies) {
      const parsed = await readLegacyActiveFile(copy.path);
      if (parsed === undefined) continue;
      if (!parsed.ok) {
        reason ??= `unreadable conflict copy ${copy.name}: ${parsed.reason}`;
        copies.push(copy.name);
        continue;
      }
      const verdict = compareProposalBundles(canonicalBundle, parsed.value, copy.name);
      if (verdict.kind !== "conflict") continue;
      reason ??= verdict.reason;
      copies.push(copy.name);
    }
    if (copies.length === 0) continue;
    conflicts.push({
      id: group.originalName.replace(/\.json$/, ""),
      canonicalPath: group.originalPath,
      copies,
      reason: reason ?? "conflict copy diverges from the canonical bundle",
    });
  }
  return { bundles, invalid, conflicts };
}

/** Read one legacy active bundle file, used by read-only legacy surfaces. */
export async function readLegacyActiveBundle(
  dataDir: string,
  projectKey: string,
  id: string,
): Promise<ProposalBundle | undefined> {
  if (!isSafeBundleId(id)) return undefined;
  const parsed = await readLegacyActiveFile(
    join(legacyBundleActiveDir(dataDir, projectKey), `${id}.json`),
  );
  return parsed?.ok === true ? parsed.value : undefined;
}
