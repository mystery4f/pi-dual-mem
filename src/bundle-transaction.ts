/**
 * Atomic application of proposal bundles: baseline checks, whole-bundle
 * confirm/reject, snapshot rollback and crash recovery from transaction
 * journals.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  type BundleDirectorySnapshot,
  type BundleFileSnapshot,
  type BundleJournal,
  type BundleOperation,
  type BundleOperationAction,
  type BundleOperationInput,
  type BundleProposalInput,
  type BundleSnapshot,
  BundleStore,
  bundleId,
  domainFingerprint,
  entryFingerprint,
  isNormalizedAbsolutePath,
  isSafeBundleId,
  isSafeSnapshotRelativePath,
  normalizeBundleEntryName,
  type ProposalBundle,
} from "./bundle-store.js";
import { type ChangeLog, changeLogLockPath, changeOriginFor } from "./changes.js";
import {
  DOMAIN_NAME_PATTERN,
  loadConfig as loadDualMemConfig,
  projectConfigPath as projectConfigFile,
  RESERVED_DOMAIN_NAMES,
} from "./config.js";
import {
  activateProjectDomainUnlocked,
  addDomainDefinitionUnlocked,
  configLockPath,
  updateDomainDefinitionUnlocked,
} from "./config-writer.js";
import { findUnsafeContent } from "./content-safety.js";
import type { DomainStores } from "./domain-stores.js";
import type { EntryRecord } from "./entry-file.js";
import {
  type EntryStore,
  type EntryUpsertInput,
  normalizeEntryFields,
  renderEntryIndexBlock,
  sortEntryRecords,
} from "./entry-store.js";
import { atomicWrite } from "./file-lock.js";
import { isMemoryCategory } from "./memory.js";
import {
  describeMemoryAdmissionViolation,
  findMemoryAdmissionViolation,
  MEMORY_ADMISSION_PROPOSAL_GUIDANCE,
} from "./memory-admission.js";
import { QuarantineStore, scanTextForQuarantine } from "./quarantine.js";
import {
  isRejectionCode,
  type RejectionInput,
  type ReviewItem,
  ReviewStore,
} from "./review-store.js";
import {
  failure,
  type MemoryFailure,
  MemoryLockTimeoutError,
  type MemoryResult,
  MemoryUnavailableError,
  withLock,
} from "./store.js";

export interface BundleTransactionOptions {
  readonly ctx: ExtensionContext;
  readonly projectKey: string;
  /** Data directory the bundle store and change log live under. */
  readonly dataDir?: string;
  /** Reuse an existing bundle store instead of constructing one from dataDir. */
  readonly bundleStore?: BundleStore;
  /** User config file that holds shared-domain definitions. */
  readonly userConfigPath: string;
  /** Project config file that holds domain activation; default from ctx.cwd. */
  readonly projectConfigPath?: string;
  /** Quarantine store for unsafe proposal text; defaults to dataDir/quarantine. */
  readonly quarantine?: QuarantineStore;
  readonly domainStores: DomainStores;
  /** When present, every applied entry change is appended to this log. */
  readonly changeLog?: ChangeLog;
  readonly now?: () => Date;
  /** Called after a bundle changed configuration and the transaction committed. */
  readonly onConfigChanged?: () => void | Promise<void>;
}

export interface BundleRecoveryOptions {
  readonly projectKey: string;
  readonly dataDir?: string;
  readonly bundleStore?: BundleStore;
}

export interface BundleAppliedOperation {
  /** 1-based position in the bundle's execution order. */
  readonly index: number;
  readonly action: BundleOperationAction;
  readonly target: string;
  readonly result: string;
}

export interface BundleConfirmOutcome {
  readonly bundle: ProposalBundle;
  readonly transactionId: string;
  readonly applied: readonly BundleAppliedOperation[];
  readonly changeCount: number;
  readonly configChanged: boolean;
  readonly archived: boolean;
  readonly warnings: readonly string[];
}

export interface BundleRecoveryAction {
  readonly journalPath: string;
  readonly transactionId: string;
  readonly bundleId: string;
  readonly state: BundleJournal["state"];
  readonly resolution: "rolled-back" | "finalized";
}

export interface BundleRecoveryReport {
  readonly actions: readonly BundleRecoveryAction[];
}

interface SimulatedStore {
  readonly store: EntryStore;
  readonly initialUsage: number;
  readonly entries: Map<string, EntryRecord>;
}

interface SimulationResult {
  readonly operations: BundleOperation[];
  readonly storesByDir: Map<string, SimulatedStore>;
  readonly activeFallback: readonly string[];
}

class BundleApplyError extends Error {
  readonly failure: MemoryFailure;

  constructor(memoryFailure: MemoryFailure) {
    super(memoryFailure.message);
    this.name = "BundleApplyError";
    this.failure = memoryFailure;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function storeFor(options: {
  readonly dataDir?: string;
  readonly bundleStore?: BundleStore;
}): BundleStore {
  if (options.bundleStore !== undefined) return options.bundleStore;
  if (options.dataDir === undefined) {
    throw new Error("A bundle transaction needs either bundleStore or dataDir.");
  }
  return new BundleStore(options.dataDir);
}

function mapException(error: unknown): MemoryFailure {
  if (error instanceof BundleApplyError) return error.failure;
  if (error instanceof MemoryLockTimeoutError) return failure("E_LOCK_TIMEOUT", error.message);
  if (error instanceof MemoryUnavailableError) {
    return failure("E_MEMORY_UNAVAILABLE", error.message);
  }
  return failure("E_MEMORY_UNAVAILABLE", errorText(error));
}

function entryLocation(op: {
  readonly scope: "global" | "domain" | "profile";
  readonly domain?: string;
}): string {
  if (op.scope === "global") return "global";
  if (op.scope === "profile") return "profile";
  const domain = (op.domain ?? "").trim();
  return domain === "" || domain === "self" ? "self" : domain;
}

function operationLabel(op: BundleOperation | BundleOperationInput, index: number): string {
  if (op.action === "create_domain" || op.action === "update_domain") {
    return `#${index + 1} ${op.action} "${op.name.trim()}"`;
  }
  const location = entryLocation(op);
  return `#${index + 1} ${op.action} ${location}:${normalizeBundleEntryName(op.name)}`;
}

function shortFingerprint(fingerprint: string): string {
  return fingerprint.length > 12 ? `${fingerprint.slice(0, 12)}…` : fingerprint;
}

function staleFailure(label: string, expected: string, current: string): MemoryFailure {
  return failure(
    "E_STALE",
    `Operation ${label} is stale: its baseline ${shortFingerprint(expected)} no longer matches the current state ${shortFingerprint(current)}. Nothing was applied. Regenerate the proposal bundle from the current memory and confirm it again.`,
  );
}

function validateSimDomainName(input: string): MemoryResult<string> {
  const name = input.trim();
  if (!DOMAIN_NAME_PATTERN.test(name)) {
    return failure(
      "E_INVALID",
      `Invalid domain name "${input}". Names start with a lowercase letter and contain only lowercase letters, digits and hyphens (max 64 characters).`,
    );
  }
  if ((RESERVED_DOMAIN_NAMES as readonly string[]).includes(name)) {
    return failure(
      "E_INVALID",
      `"${name}" is reserved: global is the shared library, self is each project's own domain and profile is the person profile library. Pick another name.`,
    );
  }
  return { ok: true, value: name };
}

function validateSimDomainDescription(input: string): MemoryResult<string> {
  const description = input.trim();
  if (description === "") {
    return failure(
      "E_INVALID",
      "The domain description must not be empty; one sentence on what belongs here.",
    );
  }
  const unsafe = findUnsafeContent("description", description);
  if (unsafe !== undefined) {
    return failure("E_INVALID", unsafe);
  }
  return { ok: true, value: description };
}

/**
 * Execution order: domain operations first, then deletes, then upserts,
 * keeping the caller's order inside each group.
 */
export function orderBundleOperations(
  operations: readonly BundleOperationInput[],
): BundleOperationInput[] {
  const domains: BundleOperationInput[] = [];
  const deletes: BundleOperationInput[] = [];
  const upserts: BundleOperationInput[] = [];
  for (const operation of operations) {
    if (operation.action === "create_domain" || operation.action === "update_domain") {
      domains.push(operation);
    } else if (operation.action === "delete") {
      deletes.push(operation);
    } else {
      upserts.push(operation);
    }
  }
  return [...domains, ...deletes, ...upserts];
}

async function scanProposalText(
  options: Pick<BundleTransactionOptions, "dataDir" | "quarantine">,
  label: string,
  text: string,
): Promise<MemoryFailure | undefined> {
  const finding = scanTextForQuarantine(text);
  if (finding === undefined) return undefined;
  const quarantine =
    options.quarantine ??
    (options.dataDir === undefined ? undefined : new QuarantineStore(options.dataDir));
  if (quarantine === undefined) {
    return failure(
      "E_QUARANTINED",
      `${label}: text matches quarantine rule "${finding.rule}" and cannot be proposed or applied, but no quarantine store is available to record it. Remove secret or prompt-like text and retry. Nothing was applied or staged.`,
    );
  }
  try {
    const stored = await quarantine.record({ source: "model", finding });
    if (!stored.ok) {
      return failure(
        "E_QUARANTINED",
        `${label}: text matches quarantine rule "${finding.rule}" and cannot be proposed or applied; recording the quarantine record also failed: ${stored.message}. Nothing was applied or staged.`,
      );
    }
    return failure(
      "E_QUARANTINED",
      `${label}: text was quarantined as ${stored.value.id} (${finding.rule}) and cannot be proposed or applied. Remove secret or prompt-like text and retry. Nothing was applied or staged.`,
    );
  } catch (error) {
    return failure(
      "E_QUARANTINED",
      `${label}: text matches quarantine rule "${finding.rule}" and cannot be proposed or applied; recording the quarantine record failed: ${errorText(error)}. Nothing was applied or staged.`,
    );
  }
}

function proposalOperationScanText(operation: BundleOperationInput): string {
  if (operation.action === "upsert") {
    return [
      operation.name,
      operation.description ?? "",
      operation.content,
      operation.reason ?? "",
    ].join("\n");
  }
  if (operation.action === "delete") {
    return [operation.name, operation.reason ?? ""].join("\n");
  }
  return [operation.name, operation.description, operation.reason ?? ""].join("\n");
}

function scanProposalOperation(
  options: Pick<BundleTransactionOptions, "dataDir" | "quarantine">,
  label: string,
  operation: BundleOperationInput,
): Promise<MemoryFailure | undefined> {
  return scanProposalText(options, `Operation ${label}`, proposalOperationScanText(operation));
}

async function scanProposalBundleFields(
  options: Pick<BundleTransactionOptions, "dataDir" | "quarantine">,
  summary: string,
  reason: string | undefined,
): Promise<MemoryFailure | undefined> {
  const summaryFailure = await scanProposalText(options, "Proposal summary", summary);
  if (summaryFailure !== undefined) return summaryFailure;
  if (reason === undefined || reason.trim() === "") return undefined;
  return scanProposalText(options, "Proposal reason", reason);
}

async function simulateBundle(
  options: Pick<
    BundleTransactionOptions,
    "ctx" | "userConfigPath" | "domainStores" | "dataDir" | "quarantine"
  >,
  mode: "propose" | "preflight",
  operations: readonly (BundleOperation | BundleOperationInput)[],
): Promise<MemoryResult<SimulationResult>> {
  const fresh = loadDualMemConfig({
    agentDir: dirname(options.userConfigPath),
    cwd: options.ctx.cwd,
  });
  const definitions = new Map<string, string>();
  for (const [name, definition] of Object.entries(fresh.domainDefinitions)) {
    definitions.set(name, definition.description ?? "");
  }
  const active = new Set<string>(fresh.activeDomains);
  const extras = operations
    .filter((operation) => operation.action === "create_domain")
    .map((operation) => operation.name.trim());
  const simStores = new Map<string, SimulatedStore>();
  const touchedStores = new Map<string, SimulatedStore>();
  const normalizedOperations: BundleOperation[] = [];

  const moveSourceLocations = new Map<string, Set<string>>();
  for (const operation of operations) {
    if (operation.action !== "delete") continue;
    const name = normalizeBundleEntryName(operation.name);
    const locations = moveSourceLocations.get(name) ?? new Set<string>();
    locations.add(entryLocation(operation));
    moveSourceLocations.set(name, locations);
  }
  const moveSourceEntries = new Map<string, EntryRecord>();
  const sourceStoreSnapshots = new Map<string, Map<string, EntryRecord>>();
  for (const operation of operations) {
    if (operation.action !== "delete") continue;
    const name = normalizeBundleEntryName(operation.name);
    if (name === "") continue;
    const location = entryLocation(operation);
    try {
      const resolved = await options.domainStores.resolveWithExtras(options.ctx, location, extras);
      if (!resolved.ok) continue;
      const store = resolved.value.store;
      let entries = sourceStoreSnapshots.get(store.dir);
      if (entries === undefined) {
        const state = await store.read();
        entries = new Map(state.entries.map((entry) => [entry.name, entry]));
        sourceStoreSnapshots.set(store.dir, entries);
      }
      const entry = entries.get(name);
      if (entry !== undefined) moveSourceEntries.set(`${location}\u0000${name}`, entry);
    } catch {}
  }

  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index] as BundleOperation | BundleOperationInput;
    const label = operationLabel(operation, index);
    const unsafeOperation = await scanProposalOperation(options, label, operation);
    if (unsafeOperation !== undefined) return unsafeOperation;
    const storedBaseline =
      "baseline" in operation && typeof operation.baseline === "string"
        ? operation.baseline
        : undefined;

    if (operation.action === "create_domain" || operation.action === "update_domain") {
      const nameResult = validateSimDomainName(operation.name);
      if (!nameResult.ok) {
        return failure(nameResult.code, `Operation ${label}: ${nameResult.message}`);
      }
      const descriptionResult = validateSimDomainDescription(operation.description);
      if (!descriptionResult.ok) {
        return failure(descriptionResult.code, `Operation ${label}: ${descriptionResult.message}`);
      }
      const name = nameResult.value;
      const description = descriptionResult.value;
      const currentDefinition = definitions.has(name)
        ? { description: definitions.get(name) }
        : undefined;
      const baseline = domainFingerprint(currentDefinition, active.has(name));
      if (mode === "preflight" && storedBaseline !== baseline) {
        return staleFailure(label, storedBaseline ?? "missing", baseline);
      }
      if (operation.action === "create_domain") {
        if (definitions.has(name) || active.has(name)) {
          return failure(
            "E_CONFLICT",
            `Operation ${label}: domain "${name}" is already defined or active. Nothing was applied.`,
          );
        }
        definitions.set(name, description);
        active.add(name);
      } else {
        if (!definitions.has(name)) {
          return failure(
            "E_CONFLICT",
            `Operation ${label}: domain "${name}" is not defined, so its description cannot be updated. Define it first with create_domain. Nothing was applied.`,
          );
        }
        definitions.set(name, description);
      }
      normalizedOperations.push({
        ...operation,
        name,
        description,
        baseline,
      } as BundleOperation);
      continue;
    }

    const entryDomain = (operation.domain ?? "").trim();
    if ((operation.scope === "global" || operation.scope === "profile") && entryDomain !== "") {
      return failure(
        "E_INVALID",
        `Operation ${label}: scope "${operation.scope}" must not name a domain. Omit domain or use scope "domain". Nothing was applied.`,
      );
    }
    if (operation.scope === "domain" && (entryDomain === "global" || entryDomain === "profile")) {
      return failure(
        "E_INVALID",
        `Operation ${label}: domain "${entryDomain}" is reserved for a built-in library and cannot be targeted. Nothing was applied.`,
      );
    }
    const location = entryLocation(operation);
    const resolved = await options.domainStores.resolveWithExtras(options.ctx, location, extras);
    if (!resolved.ok) {
      return failure(resolved.code, `Operation ${label}: ${resolved.message}`);
    }
    const store = resolved.value.store;
    let simulated = simStores.get(store.dir);
    if (simulated === undefined) {
      const state = await store.read();
      simulated = {
        store,
        initialUsage: state.indexUsage,
        entries: new Map(state.entries.map((entry) => [entry.name, entry])),
      };
      simStores.set(store.dir, simulated);
    }

    if (operation.action === "upsert") {
      if (!isMemoryCategory(operation.category)) {
        return failure(
          "E_INVALID",
          `Operation ${label}: unknown entry category "${String(operation.category)}". Nothing was applied.`,
        );
      }
      const rawInput: EntryUpsertInput = {
        name: operation.name,
        type: operation.category,
        body: operation.content,
        ...(operation.description === undefined ? {} : { description: operation.description }),
      };
      const valid = store.validateUpsertInput(rawInput);
      if (!valid.ok) {
        return failure(valid.code, `Operation ${label}: ${valid.message}`);
      }
      const normalizedName = normalizeBundleEntryName(operation.name);
      const sourceLocations = moveSourceLocations.get(normalizedName);
      const location = entryLocation(operation);
      let pureMove = false;
      if (sourceLocations !== undefined) {
        const targetFields = normalizeEntryFields({
          name: operation.name,
          ...(operation.description === undefined ? {} : { description: operation.description }),
          body: operation.content,
        });
        for (const sourceLocation of sourceLocations) {
          if (sourceLocation === location) continue;
          const sourceEntry = moveSourceEntries.get(`${sourceLocation}\u0000${normalizedName}`);
          if (sourceEntry === undefined) continue;
          const sourceFields = normalizeEntryFields({
            name: sourceEntry.name,
            ...(sourceEntry.description === undefined
              ? {}
              : { description: sourceEntry.description }),
            body: sourceEntry.body,
          });
          if (
            operation.category === sourceEntry.type &&
            targetFields.name === sourceFields.name &&
            (targetFields.description ?? "") === (sourceFields.description ?? "") &&
            targetFields.body === sourceFields.body
          ) {
            pureMove = true;
            break;
          }
        }
      }
      if (mode === "propose" && !pureMove) {
        const admission = findMemoryAdmissionViolation(operation, {
          existingName: simulated.entries.has(normalizedName),
        });
        if (admission !== undefined) {
          return failure(
            "E_INVALID",
            `Operation ${label}: ${describeMemoryAdmissionViolation(admission)}. ${MEMORY_ADMISSION_PROPOSAL_GUIDANCE} Nothing was applied or staged.`,
          );
        }
      }
      const normalized = normalizeEntryFields({
        name: operation.name,
        ...(operation.description === undefined ? {} : { description: operation.description }),
        body: operation.content,
      });
      const existing = simulated.entries.get(normalizedName);
      const baseline = entryFingerprint(existing);
      if (mode === "preflight" && storedBaseline !== baseline) {
        return staleFailure(label, storedBaseline ?? "missing", baseline);
      }
      const now = new Date(0).toISOString();
      const record: EntryRecord = {
        name: normalized.name,
        ...(normalized.description === undefined ? {} : { description: normalized.description }),
        type: operation.category,
        body: normalized.body,
        createdAt: existing?.createdAt ?? now,
        modifiedAt: existing?.modifiedAt ?? now,
      };
      simulated.entries.set(normalized.name, record);
      touchedStores.set(store.dir, simulated);
      normalizedOperations.push({
        ...operation,
        name: normalized.name,
        ...(operation.description === undefined ? {} : { description: normalized.description }),
        baseline,
      } as BundleOperation);
      continue;
    }

    const normalizedName = normalizeBundleEntryName(operation.name);
    if (normalizedName === "") {
      return failure(
        "E_INVALID",
        `Operation ${label}: the entry name must not be empty. Nothing was applied.`,
      );
    }
    const existing = simulated.entries.get(normalizedName);
    const baseline = entryFingerprint(existing);
    if (mode === "preflight" && storedBaseline !== baseline) {
      return staleFailure(label, storedBaseline ?? "missing", baseline);
    }
    if (existing === undefined) {
      return failure(
        "E_CONFLICT",
        `Operation ${label}: no entry named "${normalizedName}" exists in ${location}. Nothing was applied.`,
      );
    }
    simulated.entries.delete(normalizedName);
    touchedStores.set(store.dir, simulated);
    normalizedOperations.push({ ...operation, name: normalizedName, baseline } as BundleOperation);
  }

  for (const simulated of touchedStores.values()) {
    const projected = renderEntryIndexBlock(
      sortEntryRecords([...simulated.entries.values()]),
      simulated.store.descriptionLimit,
    ).length;
    if (projected > simulated.store.indexLimit && projected > simulated.initialUsage) {
      return failure(
        "E_CAPACITY",
        `The bundle would grow the index at ${simulated.store.dir} to ${projected} characters, past its ${simulated.store.indexLimit}-character budget. Merge or delete entries first; nothing was applied.`,
      );
    }
  }

  return {
    ok: true,
    value: {
      operations: normalizedOperations,
      storesByDir: simStores,
      activeFallback: fresh.activeDomains,
    },
  };
}

/** Normalized operations returned by a dry-run proposal validation. */
export interface BundleProposalValidation {
  readonly operations: readonly BundleOperation[];
}

/** Validate and normalize a pending proposal without writing anything. */
export async function validateBundleProposal(
  options: Pick<
    BundleTransactionOptions,
    "ctx" | "userConfigPath" | "domainStores" | "dataDir" | "quarantine"
  >,
  input: BundleProposalInput,
): Promise<MemoryResult<BundleProposalValidation>> {
  const summary = input.summary.trim();
  if (summary === "") {
    return failure("E_INVALID", "A proposal bundle needs a non-empty summary.");
  }
  if (input.operations.length === 0) {
    return failure("E_INVALID", "A proposal bundle needs at least one operation.");
  }
  const unsafeFields = await scanProposalBundleFields(options, summary, input.reason);
  if (unsafeFields !== undefined) return unsafeFields;
  const ordered = orderBundleOperations(input.operations);
  const simulated = await simulateBundle(options, "propose", ordered);
  if (!simulated.ok) return simulated;
  return { ok: true, value: { operations: simulated.value.operations } };
}

/** Create a pending proposal bundle with baseline fingerprints captured now. */
export async function createBundleProposal(
  options: BundleTransactionOptions,
  input: BundleProposalInput,
): Promise<MemoryResult<ProposalBundle>> {
  const summary = input.summary.trim();
  if (summary === "") {
    return failure("E_INVALID", "A proposal bundle needs a non-empty summary.");
  }
  if (input.operations.length === 0) {
    return failure("E_INVALID", "A proposal bundle needs at least one operation.");
  }
  const unsafeFields = await scanProposalBundleFields(options, summary, input.reason);
  if (unsafeFields !== undefined) return unsafeFields;
  const ordered = orderBundleOperations(input.operations);
  const simulated = await simulateBundle(options, "propose", ordered);
  if (!simulated.ok) return simulated;
  const now = (options.now ?? (() => new Date()))().toISOString();
  const operations = simulated.value.operations;
  const proposal: ProposalBundle = {
    version: 1,
    id: bundleId(options.projectKey, summary, operations),
    projectKey: options.projectKey,
    summary,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
    operations,
    status: "pending",
    source: "dream",
    createdAt: now,
    updatedAt: now,
  };
  try {
    const store = storeFor(options);
    const saved = await store.save(options.projectKey, proposal);
    return saved;
  } catch (error) {
    return mapException(error);
  }
}

async function snapshotFile(path: string): Promise<BundleFileSnapshot> {
  const absolute = resolve(path);
  try {
    const content = await readFile(absolute, "utf8");
    return { kind: "file", path: absolute, existed: true, content };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { kind: "file", path: absolute, existed: false };
    throw error;
  }
}

async function snapshotDirectory(path: string): Promise<BundleDirectorySnapshot> {
  const absolute = resolve(path);
  const files: { readonly path: string; readonly content: string }[] = [];
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((left, right) =>
      left.name.localeCompare(right.name),
    );
    for (const entry of entries) {
      const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, relativePath);
      } else if (entry.isFile()) {
        files.push({ path: relativePath, content: await readFile(fullPath, "utf8") });
      }
    }
  };
  try {
    await walk(absolute, "");
    return { kind: "dir", path: absolute, existed: true, files };
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return { kind: "dir", path: absolute, existed: false, files: [] };
    }
    throw error;
  }
}

function assertSafeSnapshot(snapshot: BundleSnapshot): void {
  if (!isNormalizedAbsolutePath(snapshot.path)) {
    throw new Error(`Refusing to restore snapshot with unsafe path "${snapshot.path}".`);
  }
  if (snapshot.kind !== "dir") return;
  const base = resolve(snapshot.path);
  for (const file of snapshot.files) {
    if (!isSafeSnapshotRelativePath(file.path)) {
      throw new Error(
        `Refusing to restore snapshot file "${file.path}" from ${snapshot.path}: path escapes its snapshot directory.`,
      );
    }
    const target = resolve(base, file.path);
    const relativeTarget = relative(base, target);
    if (relativeTarget === "" || relativeTarget.startsWith("..") || isAbsolute(relativeTarget)) {
      throw new Error(
        `Refusing to restore snapshot file "${file.path}" from ${snapshot.path}: path escapes its snapshot directory.`,
      );
    }
  }
}

async function restoreSnapshots(snapshots: readonly BundleSnapshot[]): Promise<void> {
  for (const snapshot of snapshots) {
    assertSafeSnapshot(snapshot);
    if (snapshot.kind === "file") {
      if (snapshot.existed) {
        await mkdir(dirname(snapshot.path), { recursive: true });
        await atomicWrite(snapshot.path, snapshot.content ?? "");
      } else {
        await rm(snapshot.path, { force: true });
      }
      continue;
    }
    await rm(snapshot.path, { recursive: true, force: true });
    if (snapshot.existed === false) continue;
    await mkdir(snapshot.path, { recursive: true });
    for (const file of snapshot.files) {
      const target = join(snapshot.path, file.path);
      await mkdir(dirname(target), { recursive: true });
      await atomicWrite(target, file.content);
    }
  }
}

async function withResourceLocks<T>(
  lockPaths: readonly string[],
  work: () => Promise<T>,
): Promise<T> {
  const ordered = [...new Set(lockPaths.map((path) => resolve(path)))].sort();
  const run = (index: number): Promise<T> => {
    const lockPath = ordered[index];
    if (lockPath === undefined) return work();
    return withLock(lockPath, () => run(index + 1));
  };
  return run(0);
}

function recoveryLockPaths(snapshots: readonly BundleSnapshot[]): string[] {
  const lockPaths = new Set<string>();
  for (const snapshot of snapshots) {
    if (snapshot.kind === "file") {
      const base = snapshot.path.endsWith(".bak") ? snapshot.path.slice(0, -4) : snapshot.path;
      lockPaths.add(`${base}.lock`);
      continue;
    }
    if (basename(snapshot.path) === "active" || basename(snapshot.path) === "archive") continue;
    lockPaths.add(`${snapshot.path}.lock`);
  }
  return [...lockPaths];
}

function transactionResourceLockPaths(
  options: BundleTransactionOptions,
  stores: readonly EntryStore[],
): string[] {
  const projectConfigPath = resolve(
    options.projectConfigPath ?? projectConfigFile(options.ctx.cwd),
  );
  const lockPaths = new Set<string>();
  for (const store of stores) lockPaths.add(`${resolve(store.dir)}.lock`);
  lockPaths.add(configLockPath(resolve(options.userConfigPath)));
  lockPaths.add(configLockPath(projectConfigPath));
  if (options.changeLog !== undefined) {
    lockPaths.add(changeLogLockPath(options.changeLog.filePath));
  }
  return [...lockPaths];
}

async function recoverUnlocked(
  options: BundleRecoveryOptions,
  store: BundleStore,
): Promise<MemoryResult<BundleRecoveryReport>> {
  const actions: BundleRecoveryAction[] = [];
  const journalPaths = await store.listJournalPaths(options.projectKey);
  for (const journalPath of journalPaths) {
    let journal: BundleJournal;
    try {
      journal = await store.readJournal(options.projectKey, journalPath);
    } catch (error) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `Transaction journal ${journalPath} is unreadable (${errorText(error)}). Nothing was applied from it; inspect the file before retrying.`,
      );
    }
    try {
      if (journal.state === "prepared") {
        const rolledBackJournal: BundleJournal = { ...journal, state: "rolled-back" };
        await withResourceLocks(recoveryLockPaths(journal.snapshots), async () => {
          await restoreSnapshots(journal.snapshots);
          await store.writeJournal(rolledBackJournal);
          await store.removeJournal(journal.projectKey, journal.transactionId, journal.bundleId);
        });
        actions.push({
          journalPath,
          transactionId: journal.transactionId,
          bundleId: journal.bundleId,
          state: journal.state,
          resolution: "rolled-back",
        });
        continue;
      }
      if (journal.state === "rolled-back") {
        await store.removeJournal(journal.projectKey, journal.transactionId, journal.bundleId);
        actions.push({
          journalPath,
          transactionId: journal.transactionId,
          bundleId: journal.bundleId,
          state: journal.state,
          resolution: "rolled-back",
        });
        continue;
      }
      await store.archiveLocked(journal.projectKey, journal.bundleId);
      await store.removeJournal(journal.projectKey, journal.transactionId, journal.bundleId);
      actions.push({
        journalPath,
        transactionId: journal.transactionId,
        bundleId: journal.bundleId,
        state: journal.state,
        resolution: "finalized",
      });
    } catch (error) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `Recovering transaction journal ${journalPath} failed (${errorText(error)}). The journal was kept; inspect the files before retrying.`,
      );
    }
  }
  return { ok: true, value: { actions } };
}

/** Recover any prepared, rolled-back or committed journal left by an interrupted transaction. */
export async function recoverBundleTransactions(
  options: BundleRecoveryOptions,
): Promise<MemoryResult<BundleRecoveryReport>> {
  try {
    const store = storeFor(options);
    return await store.withTransactionLock(options.projectKey, () =>
      recoverUnlocked(options, store),
    );
  } catch (error) {
    return mapException(error);
  }
}

async function applyBundle(
  options: BundleTransactionOptions,
  store: BundleStore,
  bundle: ProposalBundle,
  simulation: SimulationResult,
): Promise<MemoryResult<BundleConfirmOutcome>> {
  const projectConfigPath = resolve(
    options.projectConfigPath ?? projectConfigFile(options.ctx.cwd),
  );
  const userConfigPath = resolve(options.userConfigPath);
  const transactionId = randomUUID();
  const startedAt = (options.now ?? (() => new Date()))().toISOString();
  const snapshots: BundleSnapshot[] = [];
  const filePaths = new Set<string>([
    userConfigPath,
    `${userConfigPath}.bak`,
    projectConfigPath,
    `${projectConfigPath}.bak`,
  ]);
  if (options.changeLog !== undefined) {
    filePaths.add(resolve(options.changeLog.filePath));
  }
  for (const path of [...filePaths].sort()) {
    snapshots.push(await snapshotFile(path));
  }
  const directoryPaths = new Set<string>([
    ...[...simulation.storesByDir.keys()].map((path) => resolve(path)),
    resolve(store.activeDir(options.projectKey)),
    resolve(store.archiveDir(options.projectKey)),
  ]);
  for (const path of [...directoryPaths].sort()) {
    snapshots.push(await snapshotDirectory(path));
  }

  const preparedJournal: BundleJournal = {
    version: 1,
    transactionId,
    bundleId: bundle.id,
    projectKey: options.projectKey,
    state: "prepared",
    startedAt,
    snapshots,
  };
  const applied: BundleAppliedOperation[] = [];
  const warnings: string[] = [];
  let configChanged = false;
  let changeCount = 0;
  let journalPath: string | undefined;
  let committed = false;
  let currentIndex = 0;
  let currentOperation: BundleOperation | undefined;

  const failWithOperation = (
    index: number,
    operation: BundleOperation | undefined,
    error: unknown,
  ): MemoryFailure => {
    const base = error instanceof BundleApplyError ? error.failure : mapException(error);
    if (operation === undefined) return base;
    return failure(base.code, `Operation ${operationLabel(operation, index)}: ${base.message}`);
  };

  try {
    journalPath = await store.writeJournal(preparedJournal);
    const extras = simulation.operations
      .filter((operation) => operation.action === "create_domain")
      .map((operation) => operation.name.trim());

    for (let index = 0; index < simulation.operations.length; index += 1) {
      currentIndex = index;
      const operation = simulation.operations[index] as BundleOperation;
      currentOperation = operation;
      if (operation.action === "create_domain") {
        const added = await addDomainDefinitionUnlocked({
          name: operation.name,
          description: operation.description,
          configPath: userConfigPath,
        });
        if (!added.ok) throw new BundleApplyError(added);
        configChanged = true;
        const activated = await activateProjectDomainUnlocked({
          name: added.value.name,
          configPath: projectConfigPath,
          activeFallback: simulation.activeFallback,
        });
        if (!activated.ok) throw new BundleApplyError(activated);
        applied.push({
          index: index + 1,
          action: operation.action,
          target: added.value.name,
          result: "created",
        });
        continue;
      }
      if (operation.action === "update_domain") {
        const updated = await updateDomainDefinitionUnlocked({
          name: operation.name,
          description: operation.description,
          configPath: userConfigPath,
        });
        if (!updated.ok) throw new BundleApplyError(updated);
        configChanged = true;
        applied.push({
          index: index + 1,
          action: operation.action,
          target: updated.value.name,
          result: "updated",
        });
        continue;
      }

      const location = entryLocation(operation);
      const resolved = await options.domainStores.resolveWithExtras(options.ctx, location, extras);
      if (!resolved.ok) throw new BundleApplyError(resolved);
      const targetStore = resolved.value.store;
      if (operation.action === "upsert") {
        const input: EntryUpsertInput = {
          name: operation.name,
          type: operation.category,
          body: operation.content,
          ...(operation.description === undefined ? {} : { description: operation.description }),
        };
        const result = await targetStore.upsertUnlocked(input, { skipIndexLimitCheck: true });
        if (!result.ok) throw new BundleApplyError(result);
        const outcome = result.value;
        if (outcome.action !== "unchanged" && options.changeLog !== undefined) {
          await options.changeLog.appendUnlocked({
            ...changeOriginFor(location),
            operation: "upsert",
            oldContent: outcome.previous?.body ?? null,
            newContent: outcome.entry.body,
            oldCategory: outcome.previous?.type ?? null,
            newCategory: outcome.entry.type,
            name: outcome.entry.name,
            oldDescription: outcome.previous?.description ?? null,
            newDescription: outcome.entry.description ?? null,
            storePath: targetStore.dir,
          });
          changeCount += 1;
        }
        applied.push({
          index: index + 1,
          action: operation.action,
          target: `${location}:${outcome.entry.name}`,
          result: outcome.action,
        });
        continue;
      }

      const result = await targetStore.deleteExactUnlocked(operation.name);
      if (!result.ok) throw new BundleApplyError(result);
      const deleted = result.value.deleted;
      if (options.changeLog !== undefined) {
        await options.changeLog.appendUnlocked({
          ...changeOriginFor(location),
          operation: "delete",
          oldContent: deleted.body,
          newContent: null,
          oldCategory: deleted.type,
          newCategory: null,
          name: deleted.name,
          oldDescription: deleted.description ?? null,
          newDescription: null,
          storePath: targetStore.dir,
        });
        changeCount += 1;
      }
      applied.push({
        index: index + 1,
        action: operation.action,
        target: `${location}:${deleted.name}`,
        result: "deleted",
      });
    }

    const committedJournal: BundleJournal = { ...preparedJournal, state: "committed" };
    await store.writeJournal(committedJournal);
    committed = true;
    const archived = await store.archiveLocked(options.projectKey, bundle.id);
    if (!archived) {
      throw new Error(`Proposal bundle "${bundle.id}" disappeared from the active directory.`);
    }
    await store.removeJournal(options.projectKey, transactionId, bundle.id);
    journalPath = undefined;
    if (configChanged && options.onConfigChanged !== undefined) {
      try {
        await options.onConfigChanged();
      } catch (error) {
        warnings.push(
          `The bundle was applied, but refreshing the running configuration failed: ${errorText(error)}`,
        );
      }
    }
    return {
      ok: true,
      value: {
        bundle,
        transactionId,
        applied,
        changeCount,
        configChanged,
        archived: true,
        warnings,
      },
    };
  } catch (error) {
    if (committed) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `The bundle "${bundle.id}" was committed, but finishing its archive failed (${errorText(error)}). The journal at ${journalPath ?? "(removed)"} will finish the cleanup during recovery.`,
      );
    }
    const mapped = failWithOperation(currentIndex, currentOperation, error);
    if (journalPath === undefined) return mapped;
    try {
      await restoreSnapshots(snapshots);
      const rolledBackJournal: BundleJournal = { ...preparedJournal, state: "rolled-back" };
      await store.writeJournal(rolledBackJournal);
      await store.removeJournal(options.projectKey, transactionId, bundle.id);
      journalPath = undefined;
      return failure(
        mapped.code,
        `${mapped.message} The bundle was rolled back; nothing was changed.`,
      );
    } catch (rollbackError) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `The bundle failed (${mapped.message}) and rollback also failed (${errorText(rollbackError)}). The journal at ${journalPath} records the rollback state; run recovery before retrying.`,
      );
    }
  }
}

/** Confirm and atomically apply every operation in a pending proposal bundle. */
export async function confirmBundle(
  options: BundleTransactionOptions,
  id: string,
): Promise<MemoryResult<BundleConfirmOutcome>> {
  try {
    if (!isSafeBundleId(id)) {
      return failure("E_INVALID", `Invalid proposal bundle id "${id}".`);
    }
    const store = storeFor(options);
    const reviewStore = new ReviewStore(options.dataDir ?? store.dataRoot());
    const outcome = await store.withTransactionLock(options.projectKey, async () => {
      const recovery = await recoverUnlocked(options, store);
      if (!recovery.ok) return recovery;
      // Hold the review lock across the legacy mutation and the canonical decision
      // write so syncLegacyLocked cannot interleave and overwrite the audit record.
      return reviewStore.withProjectLock(options.projectKey, async () => {
        const bundle = await store.get(options.projectKey, id);
        if (bundle === undefined) {
          return failure(
            "E_NO_BUNDLE",
            `No active proposal bundle "${id}" exists for this project. It may already have been confirmed and archived.`,
          );
        }
        if (bundle.status !== "pending") {
          return failure(
            "E_STALE",
            `Proposal bundle "${id}" is already ${bundle.status} and cannot be confirmed again.`,
          );
        }
        const existingReview = await reviewStore.get(options.projectKey, id);
        if (
          existingReview !== undefined &&
          (existingReview.decision !== undefined || existingReview.status !== "pending")
        ) {
          return failure(
            "E_STALE",
            `Review item "${id}" already has decision "${existingReview.decision?.outcome ?? existingReview.status}" and cannot be confirmed again.`,
          );
        }
        const extras = bundle.operations
          .filter((operation) => operation.action === "create_domain")
          .map((operation) => operation.name.trim());
        const stores = new Map<string, EntryStore>();
        for (const operation of bundle.operations) {
          if (operation.action !== "upsert" && operation.action !== "delete") continue;
          const location = entryLocation(operation);
          const resolved = await options.domainStores.resolveWithExtras(
            options.ctx,
            location,
            extras,
          );
          if (!resolved.ok) {
            return failure(
              resolved.code,
              `Cannot prepare proposal bundle "${bundle.id}": ${resolved.message}`,
            );
          }
          stores.set(resolved.value.store.dir, resolved.value.store);
        }
        return withResourceLocks(
          transactionResourceLockPaths(options, [...stores.values()]),
          async () => {
            const simulated = await simulateBundle(options, "preflight", bundle.operations);
            if (!simulated.ok) return simulated;
            const applied = await applyBundle(options, store, bundle, simulated.value);
            if (!applied.ok) return applied;
            const recorded = await reviewStore.recordDecision(options.projectKey, id, {
              outcome: "confirmed",
              at: (options.now ?? (() => new Date()))().toISOString(),
              by: "user",
            });
            if (!recorded.ok) {
              return failure(
                "E_MEMORY_UNAVAILABLE",
                `The bundle "${id}" was applied, but recording its review decision failed: ${recorded.message}`,
              );
            }
            return applied;
          },
        );
      });
    });
    if (!outcome.ok) return outcome;
    return outcome;
  } catch (error) {
    return mapException(error);
  }
}

/**
 * Validate and apply a proposal bundle immediately without staging it for review.
 * Reserved for the profile persona document bundle (ADR-0070).
 */
export async function applyBundleImmediately(
  options: BundleTransactionOptions,
  input: BundleProposalInput,
): Promise<MemoryResult<ProposalBundle>> {
  try {
    const summary = input.summary.trim();
    if (summary === "") {
      return failure("E_INVALID", "A proposal bundle needs a non-empty summary.");
    }
    if (input.operations.length === 0) {
      return failure("E_INVALID", "A proposal bundle needs at least one operation.");
    }
    const unsafeFields = await scanProposalBundleFields(options, summary, input.reason);
    if (unsafeFields !== undefined) return unsafeFields;
    const ordered = orderBundleOperations(input.operations);
    const store = storeFor(options);
    return await store.withTransactionLock(options.projectKey, async () => {
      const recovery = await recoverUnlocked(options, store);
      if (!recovery.ok) return recovery;
      const simulated = await simulateBundle(options, "propose", ordered);
      if (!simulated.ok) return simulated;
      const now = (options.now ?? (() => new Date()))().toISOString();
      const operations = simulated.value.operations;
      const bundle: ProposalBundle = {
        version: 1,
        id: bundleId(options.projectKey, summary, operations),
        projectKey: options.projectKey,
        summary,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
        operations,
        status: "pending",
        source: "dream",
        createdAt: now,
        updatedAt: now,
      };
      const extras = operations
        .filter((operation) => operation.action === "create_domain")
        .map((operation) => operation.name.trim());
      const stores = new Map<string, EntryStore>();
      for (const operation of operations) {
        if (operation.action !== "upsert" && operation.action !== "delete") continue;
        const location = entryLocation(operation);
        const resolved = await options.domainStores.resolveWithExtras(
          options.ctx,
          location,
          extras,
        );
        if (!resolved.ok) {
          return failure(
            resolved.code,
            `Cannot apply proposal bundle "${bundle.id}": ${resolved.message}`,
          );
        }
        stores.set(resolved.value.store.dir, resolved.value.store);
      }
      return withResourceLocks(
        transactionResourceLockPaths(options, [...stores.values()]),
        async () => {
          const preflight = await simulateBundle(options, "preflight", operations);
          if (!preflight.ok) return preflight;
          const saved = await store.saveLocked(options.projectKey, bundle);
          if (!saved.ok) return saved;
          const applied = await applyBundle(options, store, bundle, preflight.value);
          if (!applied.ok) {
            await store.removeActive(options.projectKey, bundle.id).catch(() => undefined);
            return applied;
          }
          return { ok: true as const, value: bundle };
        },
      );
    });
  } catch (error) {
    return mapException(error);
  }
}
/** Refuse a whole pending proposal bundle; nothing in memory is changed. */
export async function rejectBundle(
  options: BundleTransactionOptions,
  id: string,
  rejection?: RejectionInput,
): Promise<MemoryResult<ProposalBundle>> {
  try {
    if (!isSafeBundleId(id)) {
      return failure("E_INVALID", `Invalid proposal bundle id "${id}".`);
    }
    if (rejection?.code !== undefined && !isRejectionCode(rejection.code)) {
      return failure("E_INVALID", `Unknown rejection code "${String(rejection.code)}".`);
    }
    const store = storeFor(options);
    const reviewStore = new ReviewStore(options.dataDir ?? store.dataRoot());
    const outcome: MemoryResult<ProposalBundle> = await store.withTransactionLock(
      options.projectKey,
      async () => {
        const recovery = await recoverUnlocked(options, store);
        if (!recovery.ok) return recovery;
        // Serialize the legacy refusal and the canonical audit decision under the
        // same review lock so a concurrent sync cannot derive a policy refusal first.
        return reviewStore.withProjectLock(options.projectKey, async () => {
          const existing = await store.get(options.projectKey, id);
          if (existing === undefined) {
            return failure(
              "E_NO_BUNDLE",
              `No active proposal bundle "${id}" exists for this project.`,
            );
          }
          if (existing.status !== "pending") {
            return failure("E_STALE", `Proposal bundle "${id}" is already ${existing.status}.`);
          }
          const existingReview = await reviewStore.get(options.projectKey, id);
          if (
            existingReview !== undefined &&
            (existingReview.decision !== undefined || existingReview.status !== "pending")
          ) {
            return failure(
              "E_STALE",
              `Review item "${id}" already has decision "${existingReview.decision?.outcome ?? existingReview.status}" and cannot be rejected again.`,
            );
          }
          const now = (options.now ?? (() => new Date()))().toISOString();
          const refused = await store.markRefusedLocked(options.projectKey, id, now);
          if (refused === undefined) {
            return failure(
              "E_NO_BUNDLE",
              `No active proposal bundle "${id}" exists for this project.`,
            );
          }
          const note = rejection?.note?.trim();
          const recorded = await reviewStore.recordDecision(options.projectKey, id, {
            outcome: "rejected",
            ...(rejection?.code === undefined ? {} : { code: rejection.code }),
            ...(note === undefined || note === "" ? {} : { note }),
            at: now,
            by: "user",
          });
          if (!recorded.ok) {
            return failure(
              "E_MEMORY_UNAVAILABLE",
              `The bundle "${id}" was refused, but recording its review decision failed: ${recorded.message}`,
            );
          }
          return { ok: true, value: refused };
        });
      },
    );
    if (!outcome.ok) return outcome;
    return outcome;
  } catch (error) {
    return mapException(error);
  }
}

/**
 * Withdraw a whole pending proposal bundle or canonical dream review item without
 * applying anything. Serializes with confirm/reject on the bundle and review locks;
 * only pending dream-source items can be withdrawn.
 */
export async function withdrawBundle(
  options: BundleTransactionOptions,
  id: string,
  withdrawOptions: { readonly reason?: string } = {},
): Promise<MemoryResult<ReviewItem>> {
  try {
    if (!isSafeBundleId(id)) {
      return failure("E_INVALID", `Invalid proposal bundle id "${id}".`);
    }
    const store = storeFor(options);
    const reviewStore = new ReviewStore(options.dataDir ?? store.dataRoot());
    const note = withdrawOptions.reason?.trim();
    const outcome: MemoryResult<ReviewItem> = await store.withTransactionLock(
      options.projectKey,
      async () => {
        const recovery = await recoverUnlocked(options, store);
        if (!recovery.ok) return recovery;
        return reviewStore.withProjectLock(options.projectKey, async () => {
          const existingReview = await reviewStore.get(options.projectKey, id);
          const bundle = await store.get(options.projectKey, id);
          const now = (options.now ?? (() => new Date()))().toISOString();
          const withdrawal = (): Promise<MemoryResult<ReviewItem>> =>
            reviewStore.withdrawPending(options.projectKey, id, {
              at: now,
              ...(note === undefined || note === "" ? {} : { note }),
            });
          const rejectUnavailableReview = (
            review: ReviewItem,
          ): MemoryResult<ReviewItem> | undefined => {
            if (review.source.kind !== "dream") {
              return failure(
                "E_INVALID",
                `Review item "${id}" is not a dream proposal and cannot be withdrawn.`,
              );
            }
            if (review.decision !== undefined || review.status !== "pending") {
              return failure(
                "E_STALE",
                `Review item "${id}" already has decision "${review.decision?.outcome ?? review.status}" and cannot be withdrawn.`,
              );
            }
            return undefined;
          };
          if (bundle === undefined) {
            if (existingReview === undefined) {
              return failure(
                "E_NO_BUNDLE",
                `No active proposal bundle "${id}" exists for this project.`,
              );
            }
            const unavailable = rejectUnavailableReview(existingReview);
            if (unavailable !== undefined) return unavailable;
            return withdrawal();
          }
          if (bundle.status !== "pending") {
            return failure(
              "E_STALE",
              `Proposal bundle "${id}" is already ${bundle.status} and cannot be withdrawn.`,
            );
          }
          if (existingReview !== undefined) {
            const unavailable = rejectUnavailableReview(existingReview);
            if (unavailable !== undefined) return unavailable;
          }
          const withdrawn = await store.markWithdrawnLocked(options.projectKey, id, now);
          if (withdrawn === undefined) {
            return failure(
              "E_NO_BUNDLE",
              `No active proposal bundle "${id}" exists for this project.`,
            );
          }
          const recorded = await withdrawal();
          if (!recorded.ok) {
            return failure(
              "E_MEMORY_UNAVAILABLE",
              `The bundle "${id}" was withdrawn, but recording its review decision failed: ${recorded.message}`,
            );
          }
          return recorded;
        });
      },
    );
    if (!outcome.ok) return outcome;
    return outcome;
  } catch (error) {
    return mapException(error);
  }
}

// Type-only re-export guard: keep the ProposalBundle import used in signatures.
export type { BundleOperation, BundleOperationAction, BundleProposalInput, ProposalBundle };
