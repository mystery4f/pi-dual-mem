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
import type { WritePolicyConfig } from "./config.js";
import {
  loadConfig as loadDualMemConfig,
  projectConfigPath as projectConfigFile,
} from "./config.js";
import {
  activateProjectDomainUnlocked,
  addDomainDefinitionUnlocked,
  configLockPath,
  updateDomainDefinitionUnlocked,
  validateDomainFields,
} from "./config-writer.js";
import type { DomainStores } from "./domain-stores.js";
import type { EntryRecord } from "./entry-file.js";
import { normalizeEntryNameKey } from "./entry-name.js";
import { profileTargetIssue } from "./entry-rules.js";
import {
  type EntryStore,
  type EntryStoreDryRun,
  type EntryUpsertInput,
  normalizeEntryFields,
} from "./entry-store.js";
import { errorCode, errorText } from "./errors.js";
import { atomicWrite } from "./file-lock.js";
import { isProfileDocumentName } from "./library-descriptions.js";
import { isMemoryCategory } from "./memory.js";
import {
  describeMemoryAdmissionViolation,
  findMemoryAdmissionViolation,
  MEMORY_ADMISSION_PROPOSAL_GUIDANCE,
} from "./memory-admission.js";
import { writePolicyFor } from "./policy.js";
import {
  findProfileDocumentIssues,
  formatProfileDocumentIssues,
} from "./profile-document-checks.js";
import type { ProvenanceStore } from "./provenance.js";
import { QuarantineStore, scanTextForQuarantine } from "./quarantine.js";
import {
  isRejectionCode,
  proposalBundleFromReviewItem,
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

function findEntryLoose(entries: readonly EntryRecord[], name: string): EntryRecord | undefined {
  const exact = entries.find((entry) => entry.name === name);
  if (exact !== undefined) return exact;
  const key = normalizeEntryNameKey(name);
  if (key === "") return undefined;
  const matches = entries.filter((entry) => normalizeEntryNameKey(entry.name) === key);
  return matches.length === 1 ? matches[0] : undefined;
}
export interface BundleTransactionOptions {
  readonly ctx: ExtensionContext;
  readonly projectKey: string;
  /** Data directory the canonical review store and change log live under. */
  readonly dataDir?: string;
  /** Reuse an existing canonical review store instead of constructing one from dataDir. */
  readonly reviewStore?: ReviewStore;
  /** User config file that holds shared-domain definitions. */
  readonly userConfigPath: string;
  /** Project config file that holds domain activation; default from ctx.cwd. */
  readonly projectConfigPath?: string;
  /** Quarantine store for unsafe proposal text; defaults to dataDir/quarantine. */
  readonly quarantine?: QuarantineStore;
  readonly domainStores: DomainStores;
  /** When present, every applied entry change is appended to this log. */
  readonly changeLog?: ChangeLog;
  /** When present, applied upserts are attributed to the user and deleted entries lose their record. */
  readonly provenance?: ProvenanceStore;
  /** Write policy to enforce before applying entry operations; off refuses the whole bundle. */
  readonly writePolicy?: WritePolicyConfig;
  readonly now?: () => Date;
  /** Called after a bundle changed configuration and the transaction committed. */
  readonly onConfigChanged?: () => void | Promise<void>;
  /** Extra roots journal snapshots may be restored from; transaction roots are derived when omitted. */
  readonly allowedSnapshotRoots?: readonly string[];
}

export interface BundleRecoveryOptions {
  readonly projectKey: string;
  readonly dataDir?: string;
  readonly reviewStore?: ReviewStore;
  /** Roots journal snapshots may be restored from; validation is skipped when omitted. */
  readonly allowedSnapshotRoots?: readonly string[];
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

interface SimulationResult {
  readonly operations: BundleOperation[];
  readonly storesByDir: Map<string, EntryStoreDryRun>;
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

function reviewStoreFor(options: {
  readonly dataDir?: string;
  readonly reviewStore?: ReviewStore;
}): ReviewStore {
  if (options.reviewStore !== undefined) return options.reviewStore;
  if (options.dataDir === undefined) {
    throw new Error("A bundle transaction needs either reviewStore or dataDir.");
  }
  return new ReviewStore(options.dataDir);
}

/** Bundle status word shown in legacy-compatible messages. */
function bundleStatusWord(status: ReviewItem["status"]): string {
  if (status === "rejected" || status === "refused") return "refused";
  return status;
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

interface BundleEntryTarget {
  readonly location: string;
  readonly store: EntryStore;
}

type BundleEntryOperation = Extract<BundleOperation, { action: "upsert" | "delete" }>;
type BundleEntryOperationInput = Extract<BundleOperationInput, { action: "upsert" | "delete" }>;

/** Resolve one entry operation to the library that owns its scope. */
async function resolveBundleEntryTarget(
  options: Pick<BundleTransactionOptions, "ctx" | "domainStores">,
  operation: BundleEntryOperation | BundleEntryOperationInput,
  extras: readonly string[],
): Promise<MemoryResult<BundleEntryTarget>> {
  const location = entryLocation(operation);
  const resolved = await options.domainStores.resolveWithExtras(options.ctx, location, extras);
  if (!resolved.ok) return resolved;
  return { ok: true, value: { location, store: resolved.value.store } };
}

/** Resolve every entry library one bundle touches, for its resource locks. */
async function resolveBundleEntryStores(
  options: Pick<BundleTransactionOptions, "ctx" | "domainStores">,
  operations: readonly (BundleOperation | BundleOperationInput)[],
  extras: readonly string[],
): Promise<MemoryResult<Map<string, EntryStore>>> {
  const stores = new Map<string, EntryStore>();
  for (const operation of operations) {
    if (operation.action !== "upsert" && operation.action !== "delete") continue;
    const target = await resolveBundleEntryTarget(options, operation, extras);
    if (!target.ok) return target;
    stores.set(target.value.store.dir, target.value.store);
  }
  return { ok: true, value: stores };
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

/** Reserved-library wording the bundle path has always used in its refusals. */
const BUNDLE_RESERVED_LIBRARIES =
  "global is the shared library, self is each project's own domain and profile is the person profile library";

/**
 * Compare one stored baseline against the current fingerprint. Proposal mode
 * records baselines only; preflight mode refuses a mismatch before any write.
 */
function baselineMismatch(
  mode: "propose" | "preflight",
  label: string,
  storedBaseline: string | undefined,
  current: string,
): MemoryFailure | undefined {
  if (mode !== "preflight" || storedBaseline === current) return undefined;
  return staleFailure(label, storedBaseline ?? "missing", current);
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
      `${label}: text was quarantined as ${stored.value.id} (${finding.rule}) and cannot be proposed or applied.${finding.matched === undefined ? "" : ` Matched fragment: "${finding.matched}".`} Remove secret or prompt-like text and retry. Nothing was applied or staged.`,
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
  const dryRuns = new Map<string, EntryStoreDryRun>();
  const touchedDryRuns = new Map<string, EntryStoreDryRun>();
  const normalizedOperations: BundleOperation[] = [];

  const moveSourceLocations = new Map<string, Set<string>>();
  for (const operation of operations) {
    if (operation.action !== "delete") continue;
    const name = normalizeEntryNameKey(operation.name);
    const locations = moveSourceLocations.get(name) ?? new Set<string>();
    locations.add(entryLocation(operation));
    moveSourceLocations.set(name, locations);
  }
  const moveSourceEntries = new Map<string, EntryRecord>();
  const sourceStoreSnapshots = new Map<string, Map<string, EntryRecord>>();
  const initialStoreEntries = new Map<string, readonly string[]>();
  for (const operation of operations) {
    if (operation.action !== "delete") continue;
    const key = normalizeEntryNameKey(operation.name);
    if (key === "") continue;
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
      const entry = findEntryLoose([...entries.values()], operation.name);
      if (entry !== undefined) {
        for (const entryKey of new Set([key, normalizeEntryNameKey(entry.name)])) {
          const locations = moveSourceLocations.get(entryKey) ?? new Set<string>();
          locations.add(location);
          moveSourceLocations.set(entryKey, locations);
          moveSourceEntries.set(`${location}\u0000${entryKey}`, entry);
        }
      }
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
      const fields = validateDomainFields(operation.name, operation.description, {
        reservedLibraries: BUNDLE_RESERVED_LIBRARIES,
        checkDescriptionSafety: true,
      });
      if (!fields.ok) {
        return failure(fields.code, `Operation ${label}: ${fields.message}`);
      }
      const { name, description } = fields.value;
      const currentDefinition = definitions.has(name)
        ? { description: definitions.get(name) }
        : undefined;
      const baseline = domainFingerprint(currentDefinition, active.has(name));
      const stale = baselineMismatch(mode, label, storedBaseline, baseline);
      if (stale !== undefined) return stale;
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
    const target = await resolveBundleEntryTarget(options, operation, extras);
    if (!target.ok) {
      return failure(target.code, `Operation ${label}: ${target.message}`);
    }
    const store = target.value.store;
    let simulated = dryRuns.get(store.dir);
    if (simulated === undefined) {
      simulated = await store.beginDryRun();
      dryRuns.set(store.dir, simulated);
      initialStoreEntries.set(
        store.dir,
        simulated.read().entries.map((entry) => entry.name),
      );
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
      const planned = simulated.planUpsert(rawInput);
      if (!planned.ok) {
        return failure(planned.code, `Operation ${label}: ${planned.message}`);
      }
      const plan = planned.value;
      if (location === "profile") {
        const profileError = profileTargetIssue(
          operation.name,
          initialStoreEntries.get(store.dir) ?? [],
        );
        if (profileError !== undefined) {
          return failure("E_INVALID", `Operation ${label}: ${profileError}. Nothing was applied.`);
        }
      }
      if (location === "profile" && isProfileDocumentName(operation.name)) {
        const styleIssues = findProfileDocumentIssues({
          body: operation.content,
          ...(operation.description === undefined ? {} : { description: operation.description }),
        });
        if (styleIssues.length > 0) {
          return failure(
            "E_INVALID",
            `Operation ${label}: profile document style refused: ${formatProfileDocumentIssues(styleIssues)}. Nothing was applied.`,
          );
        }
      }
      const sourceLocations = moveSourceLocations.get(normalizeEntryNameKey(operation.name));
      let pureMove = false;
      if (sourceLocations !== undefined) {
        const targetFields = normalizeEntryFields({
          name: operation.name,
          ...(operation.description === undefined ? {} : { description: operation.description }),
          body: operation.content,
        });
        for (const sourceLocation of sourceLocations) {
          if (sourceLocation === location) continue;
          const sourceEntry = moveSourceEntries.get(
            `${sourceLocation}\u0000${normalizeEntryNameKey(operation.name)}`,
          );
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
          existingName: plan.action !== "added",
        });
        if (admission !== undefined) {
          return failure(
            "E_INVALID",
            `Operation ${label}: ${describeMemoryAdmissionViolation(admission)}. ${MEMORY_ADMISSION_PROPOSAL_GUIDANCE} Nothing was applied or staged.`,
          );
        }
      }
      const previous = plan.action === "added" ? undefined : plan.previous;
      const baseline = entryFingerprint(previous);
      const stale = baselineMismatch(mode, label, storedBaseline, baseline);
      if (stale !== undefined) return stale;
      simulated.applyUpsert(plan);
      touchedDryRuns.set(store.dir, simulated);
      normalizedOperations.push({
        ...operation,
        name: plan.entry.name,
        ...(operation.description === undefined ? {} : { description: plan.entry.description }),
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
    const existing = findEntryLoose(simulated.read().entries, normalizedName);
    const resolvedName = existing?.name ?? normalizedName;
    const baseline = entryFingerprint(existing);
    const stale = baselineMismatch(mode, label, storedBaseline, baseline);
    if (stale !== undefined) return stale;
    const deleted = simulated.deleteExact(resolvedName);
    if (!deleted.ok) {
      return failure(
        "E_CONFLICT",
        `Operation ${label}: no entry named "${normalizedName}" exists in ${location}. If this entry came from an earlier run-start snapshot, it has since been removed: drop this operation and re-validate the remaining bundle. Nothing was applied.`,
      );
    }
    touchedDryRuns.set(store.dir, simulated);
    normalizedOperations.push({ ...operation, name: resolvedName, baseline } as BundleOperation);
  }

  for (const simulated of touchedDryRuns.values()) {
    const budget = simulated.checkIndexBudget();
    if (!budget.ok) return budget;
  }

  return {
    ok: true,
    value: {
      operations: normalizedOperations,
      storesByDir: dryRuns,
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
  preparedOperations?: readonly BundleOperation[],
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
  let operations: readonly BundleOperation[];
  if (preparedOperations !== undefined) {
    operations = preparedOperations;
  } else {
    const simulated = await simulateBundle(options, "propose", ordered);
    if (!simulated.ok) return simulated;
    operations = simulated.value.operations;
  }
  const now = (options.now ?? (() => new Date()))().toISOString();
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
    const reviewStore = reviewStoreFor(options);
    return await reviewStore.saveProposalBundle(options.projectKey, proposal);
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

function isWithinAllowedRoot(target: string, roots: readonly string[]): boolean {
  const absolute = resolve(target);
  return roots.some((root) => {
    const rel = relative(resolve(root), absolute);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
}

function assertSafeSnapshot(snapshot: BundleSnapshot, allowedRoots?: readonly string[]): void {
  if (!isNormalizedAbsolutePath(snapshot.path)) {
    throw new Error(`Refusing to restore snapshot with unsafe path "${snapshot.path}".`);
  }
  if (
    allowedRoots !== undefined &&
    allowedRoots.length > 0 &&
    !isWithinAllowedRoot(snapshot.path, allowedRoots)
  ) {
    throw new Error(
      `Refusing to restore snapshot with path "${snapshot.path}" outside the allowed roots.`,
    );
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

function validateJournalSnapshots(journal: BundleJournal, allowedRoots?: readonly string[]): void {
  for (const snapshot of journal.snapshots) assertSafeSnapshot(snapshot, allowedRoots);
}

function transactionSnapshotRoots(options: BundleTransactionOptions): string[] {
  const projectConfigPath = resolve(
    options.projectConfigPath ?? projectConfigFile(options.ctx.cwd),
  );
  const roots = new Set<string>([
    resolve(options.userConfigPath),
    projectConfigPath,
    resolve(dirname(resolve(options.userConfigPath))),
    resolve(dirname(projectConfigPath)),
  ]);
  if (options.dataDir !== undefined) roots.add(resolve(options.dataDir));
  if (options.changeLog !== undefined) roots.add(resolve(options.changeLog.filePath));
  for (const extra of options.allowedSnapshotRoots ?? []) roots.add(resolve(extra));
  return [...roots];
}

function recoveryOptionsFor(options: BundleTransactionOptions): BundleRecoveryOptions {
  return {
    projectKey: options.projectKey,
    ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
    ...(options.reviewStore === undefined ? {} : { reviewStore: options.reviewStore }),
    allowedSnapshotRoots: options.allowedSnapshotRoots ?? transactionSnapshotRoots(options),
  };
}

async function restoreSnapshot(
  snapshot: BundleSnapshot,
  allowedRoots?: readonly string[],
): Promise<void> {
  assertSafeSnapshot(snapshot, allowedRoots);
  if (snapshot.kind === "file") {
    if (snapshot.existed) {
      await mkdir(dirname(snapshot.path), { recursive: true });
      await atomicWrite(snapshot.path, snapshot.content ?? "");
    } else {
      await rm(snapshot.path, { force: true });
    }
    return;
  }
  await rm(snapshot.path, { recursive: true, force: true });
  if (snapshot.existed === false) return;
  await mkdir(snapshot.path, { recursive: true });
  for (const file of snapshot.files) {
    const target = join(snapshot.path, file.path);
    await mkdir(dirname(target), { recursive: true });
    await atomicWrite(target, file.content);
  }
}

async function rollbackJournal(
  store: ReviewStore,
  journal: BundleJournal,
  allowedRoots?: readonly string[],
): Promise<void> {
  let progress: BundleJournal =
    journal.state === "rolling-back"
      ? { ...journal, restoredSnapshots: journal.restoredSnapshots ?? 0 }
      : { ...journal, state: "rolling-back", restoredSnapshots: 0 };
  if (journal.state !== "rolling-back") await store.writeJournal(progress);
  for (let index = progress.restoredSnapshots ?? 0; index < progress.snapshots.length; index += 1) {
    const snapshot = progress.snapshots[index];
    if (snapshot === undefined) continue;
    await restoreSnapshot(snapshot, allowedRoots);
    progress = { ...progress, restoredSnapshots: index + 1 };
    await store.writeJournal(progress);
  }
  await store.writeJournal({ ...progress, state: "rolled-back" });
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
  store: ReviewStore,
): Promise<MemoryResult<BundleRecoveryReport>> {
  const actions: BundleRecoveryAction[] = [];
  const allowedRoots = options.allowedSnapshotRoots;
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
      validateJournalSnapshots(journal, allowedRoots);
    } catch (error) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `Transaction journal ${journalPath} is invalid (${errorText(error)}). The journal was kept; inspect the file before retrying.`,
      );
    }
    try {
      if (journal.state === "prepared" || journal.state === "rolling-back") {
        await withResourceLocks(recoveryLockPaths(journal.snapshots), async () => {
          await rollbackJournal(store, journal, allowedRoots);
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
      await store.finalizeCommittedBundle(journal.projectKey, journal.bundleId);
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
    const store = reviewStoreFor(options);
    return await store.withTransactionLock(options.projectKey, () =>
      recoverUnlocked(options, store),
    );
  } catch (error) {
    return mapException(error);
  }
}

async function applyBundle(
  options: BundleTransactionOptions,
  store: ReviewStore,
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
  if (options.provenance !== undefined) {
    filePaths.add(resolve(options.provenance.path));
  }
  for (const path of [...filePaths].sort()) {
    snapshots.push(await snapshotFile(path));
  }
  const directoryPaths = new Set<string>([
    ...[...simulation.storesByDir.keys()].map((path) => resolve(path)),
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

      const target = await resolveBundleEntryTarget(options, operation, extras);
      if (!target.ok) throw new BundleApplyError(target);
      const { location, store: targetStore } = target.value;
      if (
        options.writePolicy !== undefined &&
        writePolicyFor(options.writePolicy, location) === "off"
      ) {
        throw new BundleApplyError(
          failure(
            "E_INVALID",
            `Memory writes are disabled for library "${location}" (writePolicy=off).`,
          ),
        );
      }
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
        if (options.provenance !== undefined) {
          await options.provenance.record(
            { dir: targetStore.dir, name: outcome.entry.name },
            "manual",
            "confirm",
          );
        }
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
      if (options.provenance !== undefined) {
        await options.provenance.remove({ dir: targetStore.dir, name: deleted.name });
      }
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
        `The bundle "${bundle.id}" was committed, but finishing its commit failed (${errorText(error)}). The journal at ${journalPath ?? "(removed)"} will finish the cleanup during recovery.`,
      );
    }
    const mapped = failWithOperation(currentIndex, currentOperation, error);
    if (journalPath === undefined) return mapped;
    try {
      await rollbackJournal(store, preparedJournal, transactionSnapshotRoots(options));
      await store.removeJournal(options.projectKey, transactionId, bundle.id);
      journalPath = undefined;
      return failure(
        mapped.code,
        `${mapped.message} The bundle was rolled back; nothing was changed.`,
      );
    } catch (rollbackError) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `The bundle failed (${mapped.message}) and rollback also failed (${errorText(rollbackError)}). The journal at ${journalPath} was kept; run recovery before retrying.`,
      );
    }
  }
}

/** Confirm and atomically apply every operation in a pending proposal bundle. */
async function recordBundleDecision(
  store: ReviewStore,
  projectKey: string,
  bundleIdValue: string,
  transactionId: string,
  applied: BundleConfirmOutcome,
  at: string,
  failureLabel: string,
  ignoreJournalError: boolean,
  decisionFailureIsFatal: boolean,
): Promise<MemoryResult<BundleConfirmOutcome>> {
  const recorded = await store.recordDecision(projectKey, bundleIdValue, {
    outcome: "confirmed",
    at,
    by: "user",
  });
  if (!recorded.ok) {
    let finalized = false;
    try {
      await store.finalizeApplied(projectKey, bundleIdValue, at);
      finalized = true;
    } catch {
      finalized = false;
    }
    if (finalized) {
      await store.removeJournal(projectKey, transactionId, bundleIdValue).catch(() => undefined);
      if (!decisionFailureIsFatal) return { ok: true, value: applied };
    }
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `${failureLabel} recording its review decision failed: ${recorded.message}`,
    );
  }
  try {
    await store.removeJournal(projectKey, transactionId, bundleIdValue);
  } catch (error) {
    if (!ignoreJournalError) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `${failureLabel} removing its transaction journal failed: ${errorText(error)}`,
      );
    }
  }
  return { ok: true, value: applied };
}

export async function confirmBundle(
  options: BundleTransactionOptions,
  id: string,
): Promise<MemoryResult<BundleConfirmOutcome>> {
  try {
    if (!isSafeBundleId(id)) {
      return failure("E_INVALID", `Invalid proposal bundle id "${id}".`);
    }
    const store = reviewStoreFor(options);
    await store.migrate(options.projectKey);
    const outcome = await store.withTransactionLock(options.projectKey, async () => {
      const recovery = await recoverUnlocked(recoveryOptionsFor(options), store);
      if (!recovery.ok) return recovery;
      return store.withProjectLock(options.projectKey, async () => {
        const item = await store.lookup(options.projectKey, id);
        if (item === undefined || item.kind !== "bundle" || item.status === "applied") {
          return failure(
            "E_NO_BUNDLE",
            `No active proposal bundle "${id}" exists for this project. It may already have been confirmed and archived.`,
          );
        }
        if (item.status !== "pending" || item.decision !== undefined) {
          return failure(
            "E_STALE",
            `Proposal bundle "${id}" is already ${bundleStatusWord(item.status)} and cannot be confirmed again.`,
          );
        }
        const bundle = proposalBundleFromReviewItem(item);
        const extras = bundle.operations
          .filter((operation) => operation.action === "create_domain")
          .map((operation) => operation.name.trim());
        const stores = await resolveBundleEntryStores(options, bundle.operations, extras);
        if (!stores.ok) {
          return failure(
            stores.code,
            `Cannot prepare proposal bundle "${bundle.id}": ${stores.message}`,
          );
        }
        return withResourceLocks(
          transactionResourceLockPaths(options, [...stores.value.values()]),
          async () => {
            const simulated = await simulateBundle(options, "preflight", bundle.operations);
            if (!simulated.ok) return simulated;
            const applied = await applyBundle(options, store, bundle, simulated.value);
            if (!applied.ok) return applied;
            const at = (options.now ?? (() => new Date()))().toISOString();
            return await recordBundleDecision(
              store,
              options.projectKey,
              id,
              applied.value.transactionId,
              applied.value,
              at,
              `The bundle "${id}" was applied, but`,
              false,
              true,
            );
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
  preparedOperations?: readonly BundleOperation[],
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
    const store = reviewStoreFor(options);
    await store.migrate(options.projectKey);
    return await store.withTransactionLock(options.projectKey, async () => {
      const recovery = await recoverUnlocked(recoveryOptionsFor(options), store);
      if (!recovery.ok) return recovery;
      return store.withProjectLock(options.projectKey, async () => {
        let operations: readonly BundleOperation[];
        if (preparedOperations !== undefined) {
          operations = preparedOperations;
        } else {
          const simulated = await simulateBundle(options, "propose", ordered);
          if (!simulated.ok) return simulated;
          operations = simulated.value.operations;
        }
        const now = (options.now ?? (() => new Date()))().toISOString();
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
        const stores = await resolveBundleEntryStores(options, operations, extras);
        if (!stores.ok) {
          return failure(
            stores.code,
            `Cannot apply proposal bundle "${bundle.id}": ${stores.message}`,
          );
        }
        return withResourceLocks(
          transactionResourceLockPaths(options, [...stores.value.values()]),
          async () => {
            const preflight = await simulateBundle(options, "preflight", operations);
            if (!preflight.ok) return preflight;
            const saved = await store.saveProposalBundle(options.projectKey, bundle);
            if (!saved.ok) return saved;
            const applied = await applyBundle(options, store, bundle, preflight.value);
            if (!applied.ok) {
              await store.removePendingItem(options.projectKey, bundle.id).catch(() => undefined);
              return applied;
            }
            const recorded = await recordBundleDecision(
              store,
              options.projectKey,
              bundle.id,
              applied.value.transactionId,
              applied.value,
              now,
              `The profile bundle "${bundle.id}" was applied, but`,
              true,
              false,
            );
            if (!recorded.ok) return recorded;
            return { ok: true as const, value: bundle };
          },
        );
      });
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
    const store = reviewStoreFor(options);
    await store.migrate(options.projectKey);
    const outcome: MemoryResult<ProposalBundle> = await store.withTransactionLock(
      options.projectKey,
      async () => {
        const recovery = await recoverUnlocked(recoveryOptionsFor(options), store);
        if (!recovery.ok) return recovery;
        return store.withProjectLock(options.projectKey, async () => {
          const item = await store.lookup(options.projectKey, id);
          if (item === undefined || item.kind !== "bundle" || item.status === "applied") {
            return failure(
              "E_NO_BUNDLE",
              `No active proposal bundle "${id}" exists for this project.`,
            );
          }
          if (item.status !== "pending" || item.decision !== undefined) {
            return failure(
              "E_STALE",
              `Proposal bundle "${id}" is already ${bundleStatusWord(item.status)}.`,
            );
          }
          const now = (options.now ?? (() => new Date()))().toISOString();
          const note = rejection?.note?.trim();
          const recorded = await store.recordDecision(options.projectKey, id, {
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
          return { ok: true, value: proposalBundleFromReviewItem(recorded.value) };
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
    const store = reviewStoreFor(options);
    await store.migrate(options.projectKey);
    const note = withdrawOptions.reason?.trim();
    const outcome: MemoryResult<ReviewItem> = await store.withTransactionLock(
      options.projectKey,
      async () => {
        const recovery = await recoverUnlocked(recoveryOptionsFor(options), store);
        if (!recovery.ok) return recovery;
        return store.withProjectLock(options.projectKey, async () => {
          const item = await store.lookup(options.projectKey, id);
          if (item === undefined) {
            return failure(
              "E_NO_BUNDLE",
              `No active proposal bundle "${id}" exists for this project.`,
            );
          }
          if (item.source.kind !== "dream") {
            return failure(
              "E_INVALID",
              `Review item "${id}" is not a dream proposal and cannot be withdrawn.`,
            );
          }
          if (item.status !== "pending" || item.decision !== undefined) {
            if (item.status === "withdrawn") {
              return failure(
                "E_STALE",
                `Proposal bundle "${id}" is already withdrawn and cannot be withdrawn.`,
              );
            }
            if (item.decision !== undefined) {
              return failure(
                "E_STALE",
                `Review item "${id}" already has decision "${item.decision.outcome}" and cannot be withdrawn.`,
              );
            }
            return failure(
              "E_STALE",
              `Proposal bundle "${id}" is already ${bundleStatusWord(item.status)} and cannot be withdrawn.${item.status === "applied" ? " Propose a new update bundle to supersede it." : ""}`,
            );
          }
          const now = (options.now ?? (() => new Date()))().toISOString();
          return store.withdrawPending(options.projectKey, id, {
            at: now,
            ...(note === undefined || note === "" ? {} : { note }),
          });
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
