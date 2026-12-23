/**
 * Durable proposal bundles: related pending memory operations applied as one
 * transaction, with baseline fingerprints, a journal and archive directories.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { MemoryCategory } from "./memory.js";
import { encodeProjectKey } from "./project-key.js";
import { failure, type MemoryResult, withLock } from "./store.js";

export type BundleOperationAction = "upsert" | "delete" | "create_domain" | "update_domain";
export type BundleEntryScope = "global" | "domain";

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

export type BundleJournalState = "prepared" | "committed" | "rolled-back";
export interface BundleJournal {
  readonly version: 1;
  readonly transactionId: string;
  readonly bundleId: string;
  readonly projectKey: string;
  readonly state: BundleJournalState;
  readonly startedAt: string;
  readonly snapshots: readonly BundleSnapshot[];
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

function assertSafeSegment(label: string, value: string): void {
  if (!isSafeBundleId(value)) {
    throw new Error(
      `Invalid ${label} "${value}": use only letters, digits, dots, hyphens and underscores.`,
    );
  }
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
  if (value.scope !== "global" && value.scope !== "domain") return false;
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

export interface BundleInvalidFile {
  readonly id: string;
  readonly fileName: string;
  readonly reason: string;
}

export interface BundleActiveListing {
  readonly bundles: ProposalBundle[];
  readonly invalid: BundleInvalidFile[];
}

export class BundleStore {
  private dataDir: string;

  dataRoot(): string {
    return this.dataDir;
  }

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  projectDir(projectKey: string): string {
    return join(this.dataDir, "provisional", encodeProjectKey(projectKey), "bundles");
  }

  activeDir(projectKey: string): string {
    return join(this.projectDir(projectKey), "active");
  }

  archiveDir(projectKey: string): string {
    return join(this.projectDir(projectKey), "archive");
  }

  activePath(projectKey: string, id: string): string {
    assertSafeSegment("bundle id", id);
    return join(this.activeDir(projectKey), `${id}.json`);
  }

  archivePath(projectKey: string, id: string): string {
    assertSafeSegment("bundle id", id);
    return join(this.archiveDir(projectKey), `${id}.json`);
  }

  lockPath(projectKey: string): string {
    return join(this.projectDir(projectKey), "bundles.lock");
  }

  journalDir(projectKey: string): string {
    return join(this.dataDir, "transactions", encodeProjectKey(projectKey));
  }

  journalPath(projectKey: string, bundleIdValue: string, transactionId: string): string {
    assertSafeSegment("bundle id", bundleIdValue);
    assertSafeSegment("transaction id", transactionId);
    return join(this.journalDir(projectKey), `${bundleIdValue}-${transactionId}.json`);
  }

  async save(projectKey: string, proposal: ProposalBundle): Promise<MemoryResult<ProposalBundle>> {
    return this.withTransactionLock(projectKey, async () => {
      const existing = await this.readActivePath(this.activePath(projectKey, proposal.id));
      if (existing !== undefined) {
        const existingSignature = bundleSignature(
          existing.projectKey,
          existing.summary,
          existing.operations,
        );
        const proposalSignature = bundleSignature(
          proposal.projectKey,
          proposal.summary,
          proposal.operations,
        );
        if (existingSignature !== proposalSignature) {
          return failure(
            "E_STALE",
            `Proposal bundle "${existing.id}" already exists with different content and cannot be overwritten. Change the summary or operations (including content) so it forms a different bundle.`,
          );
        }
        if (existing.status === "refused") {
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
        return { ok: true, value: existing };
      }
      const record: ProposalBundle = {
        ...proposal,
        version: 1,
        source: "dream",
        status: "pending",
        createdAt: proposal.createdAt,
      };
      await this.writeAtomic(
        this.activePath(projectKey, record.id),
        `${JSON.stringify(record, null, 2)}\n`,
      );
      return { ok: true, value: record };
    });
  }

  async get(projectKey: string, id: string): Promise<ProposalBundle | undefined> {
    return this.readActivePath(this.activePath(projectKey, id));
  }

  async listActive(projectKey: string): Promise<ProposalBundle[]> {
    const listing = await this.listActiveDetailed(projectKey);
    return listing.bundles;
  }

  /**
   * List readable active bundles alongside every `.json` file that could not be
   * read so callers can surface invalid files instead of hiding them.
   */
  async listActiveDetailed(projectKey: string): Promise<BundleActiveListing> {
    const dir = this.activeDir(projectKey);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { bundles: [], invalid: [] };
      }
      throw error;
    }
    const bundles: ProposalBundle[] = [];
    const invalid: BundleInvalidFile[] = [];
    for (const name of names.sort()) {
      if (!name.endsWith(".json")) continue;
      const fileName = name;
      const id = name.slice(0, -".json".length);
      const parsed = await this.readActiveFile(join(dir, name));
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
    return { bundles, invalid };
  }

  async listPending(projectKey: string): Promise<ProposalBundle[]> {
    const bundles = await this.listActive(projectKey);
    return bundles
      .filter((bundle) => bundle.status === "pending")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async markRefused(
    projectKey: string,
    id: string,
    now = new Date().toISOString(),
  ): Promise<ProposalBundle | undefined> {
    return this.withTransactionLock(projectKey, async () =>
      this.markRefusedLocked(projectKey, id, now),
    );
  }

  /** Refuse a pending bundle while the caller already holds the bundle lock. */
  async markRefusedLocked(
    projectKey: string,
    id: string,
    now = new Date().toISOString(),
  ): Promise<ProposalBundle | undefined> {
    const existing = await this.readActivePath(this.activePath(projectKey, id));
    if (existing === undefined || existing.status !== "pending") return undefined;
    const refused: ProposalBundle = { ...existing, status: "refused", updatedAt: now };
    await this.writeAtomic(
      this.activePath(projectKey, id),
      `${JSON.stringify(refused, null, 2)}\n`,
    );
    return refused;
  }

  async markWithdrawn(
    projectKey: string,
    id: string,
    now = new Date().toISOString(),
  ): Promise<ProposalBundle | undefined> {
    return this.withTransactionLock(projectKey, async () =>
      this.markWithdrawnLocked(projectKey, id, now),
    );
  }

  /** Withdraw a pending bundle while the caller already holds the bundle lock. */
  async markWithdrawnLocked(
    projectKey: string,
    id: string,
    now = new Date().toISOString(),
  ): Promise<ProposalBundle | undefined> {
    const existing = await this.readActivePath(this.activePath(projectKey, id));
    if (existing === undefined || existing.status !== "pending") return undefined;
    const withdrawn: ProposalBundle = { ...existing, status: "withdrawn", updatedAt: now };
    await this.writeAtomic(
      this.activePath(projectKey, id),
      `${JSON.stringify(withdrawn, null, 2)}\n`,
    );
    return withdrawn;
  }

  async archive(projectKey: string, id: string): Promise<boolean> {
    return this.withTransactionLock(projectKey, async () => {
      return this.archiveLocked(projectKey, id);
    });
  }

  /** Move an active bundle into archive without taking the bundle lock. */
  async archiveLocked(projectKey: string, id: string): Promise<boolean> {
    const active = this.activePath(projectKey, id);
    try {
      await readFile(active, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    await mkdir(this.archiveDir(projectKey), { recursive: true });
    await rename(active, this.archivePath(projectKey, id));
    return true;
  }

  async removeActive(projectKey: string, id: string): Promise<void> {
    await this.withTransactionLock(projectKey, async () => {
      await rm(this.activePath(projectKey, id), { force: true });
    });
  }

  async writeJournal(journal: BundleJournal): Promise<string> {
    const path = this.journalPath(journal.projectKey, journal.bundleId, journal.transactionId);
    await this.writeAtomic(path, `${JSON.stringify(journal, null, 2)}\n`);
    return path;
  }

  async readJournal(_projectKey: string, path: string): Promise<BundleJournal> {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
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
        parsed.state !== "committed" &&
        parsed.state !== "rolled-back") ||
      typeof parsed.startedAt !== "string" ||
      !Array.isArray(parsed.snapshots) ||
      !parsed.snapshots.every(isJournalSnapshot)
    ) {
      throw new Error(
        `Transaction journal ${path} is unreadable. Nothing was applied from it; inspect the file before retrying.`,
      );
    }
    return parsed as unknown as BundleJournal;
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

  async removeJournal(
    projectKey: string,
    transactionId: string,
    bundleIdValue: string,
  ): Promise<void> {
    await rm(this.journalPath(projectKey, bundleIdValue, transactionId), { force: true });
  }

  /** Run work while holding the project's bundle lock; transactions use the unlocked helpers inside. */
  async withTransactionLock<T>(projectKey: string, task: () => Promise<T>): Promise<T> {
    await mkdir(this.projectDir(projectKey), { recursive: true });
    return withLock(this.lockPath(projectKey), task);
  }

  private async readActivePath(path: string): Promise<ProposalBundle | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
      return isProposalBundle(parsed) ? parsed : undefined;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || error instanceof SyntaxError) return undefined;
      throw error;
    }
  }

  private async readActiveFile(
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

  private async writeAtomic(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, content, "utf8");
    await rename(temp, path);
  }
}
