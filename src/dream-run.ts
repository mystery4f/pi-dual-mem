/**
 * Manual dream cycle runner: scan the current project's T0 capture buffer, read
 * every visible memory library, ask a configured executor for a report and
 * structured proposals, write the report to `<dataDir>/dreams/`, and persist
 * proposals in the project's provisional pool and the session pending queue.
 * Candidates are never written until the user confirms them.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BUILT_IN_DOMAINS } from "./builtin-domains.js";
import { BundleStore, type ProposalBundle } from "./bundle-store.js";
import { CaptureStore } from "./capture-store.js";
import { type ChangeLog, changeOriginFor } from "./changes.js";
import {
  DEFAULT_CANDIDATE_SUMMARY_WINDOW,
  DEFAULT_CAPTURE_WINDOW,
  DEFAULT_CURATE_MAX_PENDING,
  type DualMemConfig,
} from "./config.js";
import { findUnsafeContent } from "./content-safety.js";
import type { DomainStores, MemoryLocation } from "./domain-stores.js";
import {
  DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS,
  DREAM_ROUND_REQUEST_MAX_CHARS,
  type DreamCheckpoint,
  type DreamCheckpointStore,
  type DreamJournalRun,
  type DreamJournalStore,
  type DreamJournalSuccess,
  normalizeDreamJournal,
  truncateJournalText,
} from "./dream-journal.js";
import {
  computeDeterministicFindings,
  type DreamDeterministicFindings,
  type DreamDomainSnapshot,
  type DreamEntrySnapshot,
  type DreamLibrarySnapshot,
  type DreamSteerOutcome,
  formatDreamNotice,
  renderDreamFindings,
  summarizeDreamReport,
} from "./dream-prompt.js";
import type {
  DreamDeleteProposal,
  DreamExecutorResult,
  DreamExecutorStage,
  DreamLastRunSnapshot,
  DreamProposal,
  DreamRunInput,
  DreamUpsertProposal,
} from "./dream-validation.js";
import { EntryStore } from "./entry-store.js";
import { isMemoryCategory } from "./memory.js";
import {
  formatPendingBacklogWarningForCount,
  type PendingSummary,
  type PendingToolResult,
  PendingWriteStaleError,
  type PendingWrites,
} from "./pending.js";
import { readPendingSummary } from "./pending-review.js";
import {
  effectiveProvenance,
  type ProvenanceReadState,
  type ProvenanceStore,
} from "./provenance.js";
import {
  candidateSignature,
  type ProvisionalCandidate,
  type ProvisionalCandidateProposal,
  ProvisionalStore,
} from "./provisional-store.js";
import { QuarantineStore, scanTextForQuarantine } from "./quarantine.js";
import { type RejectionFeedback, ReviewMigrationError, ReviewStore } from "./review-store.js";
import { resolveActiveDomains } from "./session-domains.js";
import { type UsageEntry, type UsageStore, usageKey } from "./usage.js";
import { WorkModeFeedbackStore } from "./work-mode-feedback.js";

export const DREAM_MAX_WORK_MODE_COMPLAINTS = 5;
export const DREAM_MAX_WORK_MODE_COMPLAINT_CHARS = 300;

/** Progress recorded by the running dream so another surface can show it. */
export interface DreamProgressRecord {
  record(progress: DreamProgress): Promise<void>;
}

export type DreamProgressStage = "scanning" | "asking-model" | "validating" | "queuing" | "saving";

export type DreamProgressOutcome =
  | "running"
  | "completed"
  | "skipped"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface DreamProgress {
  readonly outcome: DreamProgressOutcome;
  readonly finishedAt?: string;
  readonly stage?: DreamProgressStage;
  readonly model?: string;
  readonly project?: string;
  readonly total?: number;
  readonly scanned?: number;
  readonly outsideWindow?: number;
  readonly unreadable?: number;
  readonly consumed?: number;
  readonly remaining?: number;
  readonly queued?: number;
  readonly duplicates?: number;
  readonly quarantined?: number;
  readonly skipped?: number;
  readonly refusedCollision?: number;
  readonly attempt?: number;
  readonly attempts?: number;
  readonly error?: string;
  readonly reportPath?: string;
}

export interface DreamExecutor {
  run(
    input: DreamRunInput,
    onStage?: (stage: DreamExecutorStage) => void,
    signal?: AbortSignal,
  ): Promise<DreamExecutorResult>;
}

export interface DreamRunRuntime {
  readonly executor: DreamExecutor;
  readonly checkpointStore?: DreamCheckpointStore;
  readonly progressRecord?: DreamProgressRecord;
  readonly journalStore?: DreamJournalStore;
  /** Append operator input to the live run; rejects with ConversationIdle when idle. */
  steer?(text: string): Promise<void>;
  /** Start a clean conversation without a handoff; false when the project has none yet. */
  resetConversation?(): Promise<boolean>;
  close?(): Promise<void>;
}

export interface DreamRunOptions {
  readonly ctx: ExtensionContext;
  readonly config: DualMemConfig;
  readonly sessionDomains?: readonly string[];
  readonly projectKey: string;
  readonly projectRoot: string;
  /** Pi agent directory whose user instruction files are searchable docs. */
  readonly agentDir?: string;
  readonly domainStores: DomainStores;
  readonly captureStore?: CaptureStore;
  readonly provisionalStore?: ProvisionalStore;
  readonly checkpointStore?: DreamCheckpointStore;
  readonly executor?: DreamExecutor;
  readonly contextWindow?: number;
  /** Last finished dream state loaded before this run starts. */
  readonly lastDream?: DreamLastRunSnapshot;
  readonly pendingWrites: PendingWrites;
  readonly changeLog?: ChangeLog;
  readonly provenance?: ProvenanceStore;
  readonly quarantine?: QuarantineStore;
  readonly usage?: UsageStore;
  readonly modelLabel: string;
  readonly previousError?: string;
  readonly request?: string;
  readonly extraNotes?: readonly string[];
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
  readonly onNotice?: (message: string, type: "info" | "warning") => void;
  readonly onProgress?: (progress: DreamProgress) => void;
  /** Persist progress for a read-only observer (the durable runtime document). */
  readonly progressRecord?: DreamProgressRecord;
  /** Per-project dream journal used to build the next run's bounded handoff. */
  readonly journalStore?: DreamJournalStore;
  /** Open writable executor/runtime only after the dream lock and ownership check succeed. */
  readonly openRuntime?: () => Promise<DreamRunRuntime>;
  /** Verify the caller still owns the project dream coordinator before each write. */
  readonly assertOwnership?: () => Promise<void>;
  readonly signal?: AbortSignal;
  /** Cross-project work-mode feedback ledger; defaults to `<dataDir>/feedback/work-mode.jsonl`. */
  readonly feedbackStore?: WorkModeFeedbackStore;
}

export interface DreamCandidateOptions {
  readonly ctx: ExtensionContext;
  readonly config: DualMemConfig;
  readonly domainStores: DomainStores;
  readonly changeLog?: ChangeLog;
  readonly provenance?: ProvenanceStore;
  readonly usage?: UsageStore;
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
}
export interface DreamRunReport {
  readonly ok: boolean;
  readonly cancelled?: boolean;
  readonly lockContention?: boolean;
  readonly reportPath?: string;
  readonly queued: number;
  readonly quarantined: number;
  readonly skipped: number;
  readonly duplicates?: number;
  readonly refusedCollision?: number;
  readonly totalCaptures?: number;
  readonly scanned?: number;
  readonly outsideWindow?: number;
  readonly consumed?: number;
  readonly remaining?: number;
  readonly unreadable?: number;
  readonly warnings: readonly string[];
  readonly error?: string;
  readonly workModeComplaints?: readonly string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortError(): Error {
  const error = new Error("Dream cancelled.");
  error.name = "AbortError";
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function throwIfDreamAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function libraryLabel(location: MemoryLocation): string {
  return location;
}

function locationLabel(location: MemoryLocation): string {
  return location === "global" || location === "self" || location === "profile"
    ? location
    : `domain ${location}`;
}

function proposalLocation(proposal: DreamProposal): MemoryLocation {
  if (proposal.scope === "global") return "global";
  if (proposal.scope === "profile") return "profile";
  return proposal.domain ?? "self";
}

function proposalDescription(proposal: DreamProposal, location: MemoryLocation): string {
  const label = locationLabel(location);
  if (proposal.action === "upsert") {
    return `dream upsert ${label} (${proposal.category}): ${proposal.name}`;
  }
  return `dream delete ${label}: ${proposal.name}`;
}

async function performDreamUpsert(
  store: EntryStore,
  location: MemoryLocation,
  proposal: DreamUpsertProposal,
  options: DreamCandidateOptions,
): Promise<PendingToolResult> {
  const label = locationLabel(location);
  try {
    const result = await store.upsert({
      name: proposal.name,
      description: proposal.description,
      type: proposal.category,
      body: proposal.content,
    });
    if (!result.ok) {
      const text = `Not saved in ${label} (${proposal.category}). ${result.message}`;
      return {
        content: [{ type: "text", text }],
        details: {
          ok: false,
          location,
          category: proposal.category,
          name: proposal.name,
          message: result.message,
        },
        isError: true,
      };
    }
    await options.provenance?.record(
      { dir: store.dir, name: result.value.entry.name },
      "manual",
      "curate-model",
    );
    let logNote = "";
    if (result.value.action !== "unchanged" && options.changeLog !== undefined) {
      try {
        await options.changeLog.append({
          ...changeOriginFor(location),
          operation: "upsert",
          oldContent: result.value.previous?.body ?? null,
          newContent: result.value.entry.body,
          oldCategory: result.value.previous?.type ?? null,
          newCategory: result.value.entry.type,
          name: result.value.entry.name,
          oldDescription: result.value.previous?.description ?? null,
          newDescription: result.value.entry.description ?? null,
          storePath: store.dir,
        });
      } catch {
        logNote = " The change log could not be written.";
      }
    }
    const actionWord =
      result.value.action === "unchanged"
        ? "Unchanged"
        : result.value.action === "added"
          ? "Saved"
          : "Updated";
    const message = `${actionWord} in ${label} (${proposal.category}). Index usage ${result.value.indexUsage} / ${store.indexLimit} characters. This change takes effect in a new session or after compaction.${logNote}`;
    await options.onChanged?.(options.ctx).catch(() => {});
    return {
      content: [{ type: "text", text: message }],
      details: {
        ok: true,
        location,
        category: proposal.category,
        name: result.value.entry.name,
        action: result.value.action,
        message,
        content: result.value.entry.body,
        usage: result.value.indexUsage,
      },
    };
  } catch (error) {
    const message = `Unexpected error while saving memory: ${String(error)}`;
    return {
      content: [{ type: "text", text: message }],
      details: { ok: false, location, category: proposal.category, name: proposal.name, message },
      isError: true,
    };
  }
}

async function performDreamDelete(
  store: EntryStore,
  location: MemoryLocation,
  proposal: DreamDeleteProposal,
  options: DreamCandidateOptions,
): Promise<PendingToolResult> {
  const label = locationLabel(location);
  try {
    const result = await store.delete(proposal.name);
    if (!result.ok) {
      const text = `Not deleted from ${label}. ${result.message}`;
      return {
        content: [{ type: "text", text }],
        details: { ok: false, location, name: proposal.name, message: result.message },
        isError: true,
      };
    }
    const deleted = result.value.deleted;
    await options.provenance?.remove({ dir: store.dir, name: deleted.name });
    let logNote = "";
    if (options.changeLog !== undefined) {
      try {
        await options.changeLog.append({
          ...changeOriginFor(location),
          operation: "delete",
          oldContent: deleted.body,
          newContent: null,
          oldCategory: deleted.type,
          newCategory: null,
          name: deleted.name,
          oldDescription: deleted.description ?? null,
          newDescription: null,
          storePath: store.dir,
        });
      } catch {
        logNote = " The change log could not be written.";
      }
    }
    await options.usage?.deleteEntry(store.dir, deleted.name);
    const message = `Deleted from ${label}: ${deleted.name}. Index usage ${result.value.indexUsage} / ${store.indexLimit} characters. This change takes effect in a new session or after compaction.${logNote}`;
    await options.onChanged?.(options.ctx).catch(() => {});
    return {
      content: [{ type: "text", text: message }],
      details: {
        ok: true,
        location,
        name: deleted.name,
        action: "deleted",
        message,
        usage: result.value.indexUsage,
      },
    };
  } catch (error) {
    const message = `Unexpected error while deleting memory: ${String(error)}`;
    return {
      content: [{ type: "text", text: message }],
      details: { ok: false, location, name: proposal.name, message },
      isError: true,
    };
  }
}

/** Read every defined shared domain, active or not, with its counts, budget and detector state. */
export async function readDomainCatalog(
  config: DualMemConfig,
  activeDomains: readonly string[],
): Promise<DreamDomainSnapshot[]> {
  const builtInNames = new Set(BUILT_IN_DOMAINS.map((domain) => domain.name));
  const detectedByName = new Map(config.detectedDomains.map((domain) => [domain.name, domain]));
  const catalog: DreamDomainSnapshot[] = [];
  for (const definition of Object.values(config.domainDefinitions)) {
    const name = definition.name;
    const detected = detectedByName.get(name);
    const rule = config.domainDetectors[name];
    const configuredDetector =
      rule === undefined
        ? undefined
        : [
            ...(rule.os === undefined ? [] : [`os=${rule.os.join("|")}`]),
            ...(rule.hostname === undefined ? [] : [`hostname=${rule.hostname.join("|")}`]),
          ].join(" ");
    const store = new EntryStore({
      dir: join(config.dataDir, "domains", "shared", name, "entries"),
      bodyLimit: config.entryBodyCharLimit,
      descriptionLimit: config.descriptionCharLimit,
      indexLimit: config.indexCharLimit,
    });
    let entries = 0;
    let indexUsage = 0;
    let error: string | undefined;
    try {
      const state = await store.read();
      entries = state.entries.length;
      indexUsage = state.indexUsage;
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const description = definition.description ?? detected?.description;
    catalog.push({
      name,
      ...(description === undefined ? {} : { description }),
      active: activeDomains.includes(name),
      default: config.defaultDomains.includes(name),
      builtIn: builtInNames.has(name),
      ...(detected === undefined ? {} : { detected: true, detectedReason: detected.reason }),
      ...(configuredDetector === undefined || configuredDetector === ""
        ? {}
        : { configuredDetector }),
      entries,
      indexUsage,
      indexLimit: store.indexLimit,
      ...(error === undefined ? {} : { error }),
    });
  }
  return catalog;
}

async function readDreamLibraries(
  ctx: ExtensionContext,
  options: DreamRunOptions,
): Promise<DreamLibrarySnapshot[]> {
  const signal = options.signal;
  throwIfDreamAborted(signal);
  const resolved = await options.domainStores.resolveAll(ctx);
  const provenanceState: ProvenanceReadState | undefined =
    options.provenance === undefined ? undefined : await options.provenance.read();
  const usageSummary: Readonly<Record<string, UsageEntry>> =
    options.usage === undefined ? {} : (await options.usage.read()).entries;
  const keyFor =
    options.provenance === undefined
      ? undefined
      : (dir: string, name: string) => options.provenance?.keyFor(dir, name) ?? name;
  const libraries: DreamLibrarySnapshot[] = [];
  for (const library of resolved) {
    throwIfDreamAborted(signal);
    const state = await library.store.read();
    throwIfDreamAborted(signal);
    const entries: DreamEntrySnapshot[] = state.entries.map((entry) => {
      const counts = usageSummary[usageKey(options.config.dataDir, library.store.dir, entry.name)];
      const provenance =
        effectiveProvenance(provenanceState, keyFor, library.store.dir, entry.name) ?? "capture";
      return {
        location: library.location,
        label: libraryLabel(library.location),
        name: entry.name,
        description: entry.description ?? "",
        category: entry.type,
        body: entry.body,
        provenance,
        injections: counts?.injections ?? 0,
        reads: counts?.reads ?? 0,
        lists: counts?.lists ?? 0,
        ...(counts?.lastUsedAt === undefined ? {} : { lastUsedAt: counts.lastUsedAt }),
        ...(entry.createdAt === undefined ? {} : { createdAt: entry.createdAt }),
        ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
      };
    });
    libraries.push({
      location: library.location,
      label: libraryLabel(library.location),
      indexUsage: state.indexUsage,
      indexLimit: library.store.indexLimit,
      entries,
    });
  }
  return libraries;
}

function buildReportFile(input: {
  timestamp: string;
  modelLabel: string;
  projectKey: string;
  t0Summary: string;
  candidateSummary: string;
  pendingSummary: PendingSummary;
  maxPending: number;
  backlogWarning?: string;
  libraries: readonly DreamLibrarySnapshot[];
  findings: DreamDeterministicFindings;
  report: string;
  notes: readonly string[];
  workModeComplaints?: readonly string[];
}): string {
  const lines: string[] = [];
  lines.push(`# Dream report — ${input.timestamp}`);
  lines.push("");
  lines.push(`- Generated: ${input.timestamp}`);
  lines.push(`- Model: ${input.modelLabel}`);
  lines.push(`- Project: ${input.projectKey}`);
  lines.push(`- t0: ${input.t0Summary}`);
  lines.push(`- candidates: ${input.candidateSummary}`);
  lines.push(
    `- pending: ${input.pendingSummary.total} / ${input.maxPending} (shared ${input.pendingSummary.shared} · local ${input.pendingSummary.local})`,
  );
  if (input.backlogWarning !== undefined) lines.push(`- warning: ${input.backlogWarning}`);
  lines.push(
    `- Libraries scanned: ${input.libraries.map((library) => `${library.label} (${library.entries.length} entries)`).join(", ") || "(none)"}`,
  );
  lines.push("");
  lines.push("## Deterministic findings");
  lines.push("");
  const findingLines = renderDreamFindings(input.findings);
  lines.push(...(findingLines.length > 0 ? findingLines : ["- (none)"]));
  lines.push("");
  lines.push("## Model report");
  lines.push("");
  lines.push(input.report);
  lines.push("");
  if (input.workModeComplaints !== undefined && input.workModeComplaints.length > 0) {
    lines.push("## Work mode complaints");
    lines.push("");
    for (const complaint of input.workModeComplaints) lines.push(`- ${complaint}`);
    lines.push("");
  }
  lines.push("## Candidates");
  lines.push("");
  lines.push(...(input.notes.length > 0 ? input.notes.map((note) => `- ${note}`) : ["- (none)"]));
  lines.push("");
  lines.push("Candidates are proposals only; review them in /dual-mem pending.");
  lines.push(
    "Merges are not atomic across entries: a merged upsert and its delete candidates confirm separately.",
  );
  lines.push("");
  return lines.join("\n");
}

export async function executeProvisionalCandidate(
  projectKey: string,
  candidateId: string,
  options: DreamCandidateOptions,
  provisionalStore: ProvisionalStore,
): Promise<PendingToolResult> {
  const outcome = await provisionalStore.withPendingCandidate<PendingToolResult>(
    projectKey,
    candidateId,
    async (candidate) => {
      const location: MemoryLocation =
        candidate.scope === "global"
          ? "global"
          : candidate.scope === "profile"
            ? "profile"
            : (candidate.domain ?? "self");
      const resolved = await options.domainStores.resolve(options.ctx, location);
      if (!resolved.ok) {
        const text = `Cannot resolve memory library ${locationLabel(location)}: ${resolved.message}`;
        return {
          value: {
            content: [{ type: "text", text }],
            details: { ok: false, id: candidateId, message: text },
            isError: true,
          },
          archive: false,
        } satisfies { value: PendingToolResult; archive: boolean };
      }
      let result: PendingToolResult;
      if (candidate.action === "delete") {
        result = await performDreamDelete(
          resolved.value.store,
          location,
          {
            action: "delete",
            scope: candidate.scope,
            ...(candidate.domain === undefined ? {} : { domain: candidate.domain }),
            name: candidate.name,
            ...(candidate.reason === undefined ? {} : { reason: candidate.reason }),
          },
          options,
        );
      } else {
        if (
          candidate.category === undefined ||
          !isMemoryCategory(candidate.category) ||
          candidate.content === undefined
        ) {
          const text = `Pending dream candidate ${candidateId} is invalid or stale.`;
          return {
            value: {
              content: [{ type: "text", text }],
              details: { ok: false, id: candidateId, stale: true, message: text },
              isError: true,
            },
            archive: false,
          };
        }
        result = await performDreamUpsert(
          resolved.value.store,
          location,
          {
            action: "upsert",
            scope: candidate.scope,
            ...(candidate.domain === undefined ? {} : { domain: candidate.domain }),
            category: candidate.category,
            name: candidate.name,
            description: candidate.description,
            content: candidate.content,
            ...(candidate.reason === undefined ? {} : { reason: candidate.reason }),
          },
          options,
        );
      }
      return { value: result, archive: result.isError !== true };
    },
  );
  if (!outcome.ok) {
    const text = `Pending dream candidate ${candidateId} is stale: it was already confirmed or rejected.`;
    return {
      content: [{ type: "text", text }],
      details: { ok: false, id: candidateId, stale: true, message: text },
      isError: true,
    };
  }
  return outcome.value;
}

export async function runDream(options: DreamRunOptions): Promise<DreamRunReport> {
  const { ctx, config } = options;
  const signal = options.signal;
  const notify =
    options.onNotice ??
    ((message: string, type: "info" | "warning") => ctx.ui.notify(message, type));
  let snapshotUnreadable: number | undefined;
  let progressRecord = options.progressRecord;
  const reportProgress = (progress: DreamProgress): void => {
    // Recorded for the read-only viewer; never blocks or fails the run.
    void progressRecord?.record(progress).catch(() => undefined);
    options.onProgress?.({
      model: options.modelLabel,
      project: options.projectKey,
      ...(progress.unreadable === undefined && snapshotUnreadable !== undefined
        ? { unreadable: snapshotUnreadable }
        : {}),
      ...progress,
    });
  };
  const captureStore = options.captureStore ?? new CaptureStore(config.dataDir);
  const captureWindow = config.capture?.window ?? DEFAULT_CAPTURE_WINDOW;
  const candidateSummaryWindow =
    config.dream?.candidateSummaryWindow ?? DEFAULT_CANDIDATE_SUMMARY_WINDOW;
  const provisionalStore = options.provisionalStore ?? new ProvisionalStore(config.dataDir);
  let checkpointStore = options.checkpointStore;
  let journalStore = options.journalStore;
  let sessionId = "unknown-session";
  try {
    sessionId = ctx.sessionManager.getSessionId();
  } catch {
    sessionId = "unknown-session";
  }
  const lock = await captureStore.acquireDreamLock(options.projectKey, sessionId);
  if (!lock.ok) {
    const warning = lock.message;
    // Lock contention is not a skipped run: another session owns the project
    // lock, so leave the shared active state untouched for readers to show.
    notify(`[pi-dual-mem] ${warning}`, "info");
    return {
      ...emptyDreamReport(warning),
      ...(lock.contended === true ? { lockContention: true } : {}),
    };
  }
  const heldLock = lock;
  const initialActiveSignatures = new Set(
    (await provisionalStore.listActive(options.projectKey)).map(candidateSignature),
  );
  const assertLockHeld = async (): Promise<void> => {
    if (await heldLock.verify()) return;
    throw new Error("Dream lock was lost; another dream may be running for this project.");
  };
  const assertWritable = async (): Promise<void> => {
    await options.assertOwnership?.();
    await assertLockHeld();
    throwIfDreamAborted(signal);
  };
  let runtime: DreamRunRuntime | undefined;
  try {
    await assertWritable();
    runtime = await options.openRuntime?.();
    if (runtime !== undefined) {
      if (runtime.checkpointStore !== undefined) checkpointStore = runtime.checkpointStore;
      if (runtime.journalStore !== undefined) journalStore = runtime.journalStore;
      if (runtime.progressRecord !== undefined) progressRecord = runtime.progressRecord;
    }
    const existingJournalEntry =
      journalStore === undefined
        ? undefined
        : await journalStore.load(options.projectKey).catch(() => undefined);
    const normalizedJournalEntry =
      existingJournalEntry === undefined
        ? undefined
        : normalizeDreamJournal(existingJournalEntry, options.projectKey);
    const carriedRequest =
      options.request === undefined ? normalizedJournalEntry?.pendingRequest : undefined;
    const roundRequest = options.request ?? carriedRequest;
    let consumedCarriedRequest = false;
    let runSteers: readonly DreamSteerOutcome[] = [];
    if (checkpointStore === undefined) {
      throw new Error(
        "Dream requires an opened durable runtime or an explicit checkpoint store; the local checkpoint fallback was removed.",
      );
    }

    const writeJournal = async (
      run: DreamJournalRun,
      success?: DreamJournalSuccess,
    ): Promise<string | undefined> => {
      if (journalStore === undefined) return undefined;
      const placedSteers = runSteers.filter((steer) => steer.placed).map((steer) => steer.text);
      const unplacedSteers = runSteers.filter((steer) => !steer.placed).map((steer) => steer.text);
      const recordedRun: DreamJournalRun = {
        ...run,
        ...(roundRequest === undefined ? {} : { request: roundRequest }),
        ...(run.steers === undefined && placedSteers.length > 0 ? { steers: placedSteers } : {}),
      };
      try {
        const existing = await journalStore.load(options.projectKey).catch(() => undefined);
        const normalizedExisting =
          existing === undefined ? undefined : normalizeDreamJournal(existing, options.projectKey);
        const pendingParts: string[] = [];
        if (normalizedExisting?.pendingRequest !== undefined && !consumedCarriedRequest) {
          pendingParts.push(normalizedExisting.pendingRequest);
        }
        pendingParts.push(...unplacedSteers);
        const pendingRequest =
          pendingParts.length === 0
            ? undefined
            : truncateJournalText(pendingParts.join("\n"), DREAM_ROUND_REQUEST_MAX_CHARS);
        const entry = normalizeDreamJournal(
          {
            version: 1,
            projectKey: options.projectKey,
            updatedAt: run.at,
            lastRun: recordedRun,
            lastSuccess: success ?? normalizedExisting?.lastSuccess,
            ...(pendingRequest === undefined ? {} : { pendingRequest }),
          },
          options.projectKey,
        );
        if (entry === undefined) throw new Error("journal entry is invalid");
        await journalStore.save(options.projectKey, entry);
        return undefined;
      } catch (error) {
        const warning = `Dream journal could not be saved: ${errorMessage(error)}`;
        notify(`[pi-dual-mem] ${warning}`, "warning");
        return warning;
      }
    };
    reportProgress({ outcome: "running", stage: "scanning" });
    let checkpoint = await checkpointStore.load(options.projectKey);
    let recoveredArchive = false;
    if (checkpoint.pendingArchive.length > 0) {
      await assertWritable();
      const flushed = await captureStore.archive(
        options.projectKey,
        checkpoint.pendingArchive,
        signal,
      );
      checkpoint = {
        ...checkpoint,
        pendingArchive: flushed.failed,
        updatedAt: new Date().toISOString(),
      };
      await assertWritable();
      await checkpointStore.save(options.projectKey, checkpoint);
      if (flushed.failed.length > 0) {
        const warning = `Dream recovery could not archive ${flushed.failed.length} pending record(s); next run will retry.`;
        reportProgress({ outcome: "failed", error: warning });
        notify(`[pi-dual-mem] ${warning}`, "warning");
        const journalWarning = await writeJournal({
          at: new Date().toISOString(),
          outcome: "failed",
          model: options.modelLabel,
          rounds: checkpoint.rounds,
          error: warning,
        });
        const report = emptyDreamReport(warning);
        return journalWarning === undefined
          ? report
          : { ...report, warnings: [...report.warnings, journalWarning] };
      }
      recoveredArchive = true;
    }
    throwIfDreamAborted(signal);
    const snapshot = await captureStore.scanSnapshot(options.projectKey, signal, captureWindow);
    snapshotUnreadable = snapshot.unreadable;
    throwIfDreamAborted(signal);
    if (recoveredArchive && snapshot.records.length === 0) {
      const message = "Dream recovery archived pending captures; no new captures to scan.";
      reportProgress({
        outcome: "completed",
        total: snapshot.total,
        scanned: 0,
        outsideWindow: snapshot.outsideWindow,
        consumed: 0,
        remaining: 0,
        queued: 0,
        duplicates: 0,
        refusedCollision: 0,
        quarantined: 0,
        skipped: 0,
      });
      notify(`[pi-dual-mem] ${message}`, "info");
      const journalWarning = await writeJournal({
        at: new Date().toISOString(),
        outcome: "completed",
        model: options.modelLabel,
        rounds: checkpoint.rounds,
        scanned: 0,
        outsideWindow: snapshot.outsideWindow,
        queued: 0,
        duplicates: 0,
        refusedCollision: 0,
        quarantined: 0,
        skipped: 0,
      });
      return {
        ok: true,
        queued: 0,
        quarantined: 0,
        skipped: 0,
        duplicates: 0,
        refusedCollision: 0,
        totalCaptures: snapshot.total,
        scanned: 0,
        outsideWindow: snapshot.outsideWindow,
        consumed: 0,
        remaining: 0,
        unreadable: snapshot.unreadable,
        warnings: journalWarning === undefined ? [message] : [message, journalWarning],
      };
    }
    const history = await captureStore.readHistory(options.projectKey, signal);
    throwIfDreamAborted(signal);
    const activeCaptureIds = new Set(
      (await captureStore.readActive(options.projectKey, signal)).records.map(
        (record) => record.id,
      ),
    );
    throwIfDreamAborted(signal);
    const quarantineState = await new QuarantineStore(config.dataDir).list();
    const libraries = await readDreamLibraries(ctx, options);
    throwIfDreamAborted(signal);
    const findings = computeDeterministicFindings(libraries);
    const activeDomains = resolveActiveDomains(config, options.sessionDomains);
    const definedDomains = Object.keys(config.domainDefinitions);
    const domainCatalog = await readDomainCatalog(config, activeDomains);
    const candidateSummaries = await provisionalStore.summaries(
      options.projectKey,
      candidateSummaryWindow,
    );
    const candidates = await provisionalStore.listActive(options.projectKey);
    const proposalBundles: readonly ProposalBundle[] = await new BundleStore(config.dataDir)
      .listActive(options.projectKey)
      .catch(() => []);
    let recentRejections: readonly RejectionFeedback[] = [];
    try {
      recentRejections = await new ReviewStore(config.dataDir).recentRejections(options.projectKey);
    } catch (error) {
      if (error instanceof ReviewMigrationError) throw error;
    }
    const windowIds = new Set(snapshot.records.map((record) => record.id));
    const input: DreamRunInput = {
      projectKey: options.projectKey,
      projectRoot: options.projectRoot,
      ...(options.agentDir === undefined ? {} : { agentDir: options.agentDir }),
      ...(roundRequest === undefined ? {} : { request: roundRequest }),
      history: history.records,
      window: snapshot.records,
      windowIds,
      total: snapshot.total,
      outsideWindow: snapshot.outsideWindow,
      unreadable: snapshot.unreadable,
      libraries,
      findings,
      activeDomains,
      definedDomains,
      candidateSummaries,
      domainCatalog,
      candidates,
      proposalBundles,
      recentRejections,
      ...(quarantineState.ok ? { quarantine: quarantineState.records } : {}),
      activeCaptureIds,
      indexCharLimit: config.indexCharLimit,
      injectionCharLimit: config.injectionCharLimit,
      checkpoint,
      descriptionLimit: config.descriptionCharLimit,
      bodyLimit: config.entryBodyCharLimit,
      captureWindow,
      ...(options.contextWindow === undefined ? {} : { contextWindow: options.contextWindow }),
      ...(options.lastDream === undefined ? {} : { lastDream: options.lastDream }),
    };
    const executor = runtime?.executor ?? options.executor;
    if (executor === undefined) {
      throw new Error(
        "Dream requires an opened durable runtime executor; the in-process local fallback was removed.",
      );
    }
    throwIfDreamAborted(signal);
    reportProgress({
      outcome: "running",
      stage: "asking-model",
      total: snapshot.total,
      scanned: snapshot.records.length,
      outsideWindow: snapshot.outsideWindow,
    });
    let result: DreamExecutorResult;
    const onStage = (stage: DreamExecutorStage): void => {
      if (stage !== "validation") return;
      reportProgress({
        outcome: "running",
        stage: "validating",
        total: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
      });
    };
    try {
      result = await executor.run(input, onStage, signal);
      runSteers = result.steers ?? [];
      if (options.request === undefined && carriedRequest !== undefined)
        consumedCarriedRequest = true;
      throwIfDreamAborted(signal);
    } catch (error) {
      if (isAbortError(error)) throw error;
      const message = errorMessage(error);
      const warning = `Dream failed: ${message}`;
      reportProgress({
        outcome: "failed",
        total: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        error: warning,
      });
      notify(`[pi-dual-mem] ${warning}`, "warning");
      const journalWarning = await writeJournal({
        at: new Date().toISOString(),
        outcome: "failed",
        model: options.modelLabel,
        rounds: checkpoint.rounds,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        queued: 0,
        duplicates: 0,
        refusedCollision: 0,
        quarantined: 0,
        skipped: 0,
        error: warning,
      });
      return {
        ok: false,
        queued: 0,
        quarantined: 0,
        skipped: 0,
        totalCaptures: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        unreadable: snapshot.unreadable,
        warnings: journalWarning === undefined ? [warning] : [warning, journalWarning],
        error: warning,
      };
    }

    await assertWritable();
    const notes: string[] = [];
    if (options.previousError !== undefined) {
      notes.push(`Previous scheduled dream failed: ${options.previousError}`);
    }
    if (options.extraNotes !== undefined) notes.push(...options.extraNotes);
    for (const bundle of result.proposalBundles ?? []) {
      if (bundle.status !== "pending") {
        notes.push(
          `proposal bundle ${bundle.id} was not staged as pending (status ${bundle.status}): ${bundle.summary}`,
        );
        continue;
      }
      notes.push(
        `proposal bundle ${bundle.id} staged as pending (${bundle.operations.length} operations): ${bundle.summary}`,
      );
    }
    const warnings: string[] = [];
    let queued = 0;
    let quarantined = 0;
    let skipped = 0;
    let duplicates = 0;
    let refusedCollision = 0;
    const maxPending = config.curate?.maxPending ?? DEFAULT_CURATE_MAX_PENDING;
    reportProgress({
      outcome: "running",
      stage: "queuing",
      total: snapshot.total,
      scanned: snapshot.records.length,
      outsideWindow: snapshot.outsideWindow,
      queued,
      duplicates,
      refusedCollision,
      quarantined,
      skipped,
    });
    await assertWritable();
    const activeCandidates = await provisionalStore.listActive(options.projectKey);
    const activeBySignature = new Map<string, ProvisionalCandidate>();
    for (const candidate of activeCandidates) {
      activeBySignature.set(candidateSignature(candidate), candidate);
    }
    const recentRejectedBySignature = new Map<string, RejectionFeedback>();
    for (const rejection of recentRejections) {
      recentRejectedBySignature.set(rejection.signature, rejection);
    }
    const seenKeys = new Set<string>();
    for (const [index, proposal] of result.proposals.entries()) {
      await assertWritable();
      const label = `candidate ${index + 1}`;
      const location = proposalLocation(proposal);
      const description = proposalDescription(proposal, location);
      const signature = candidateSignature({
        action: proposal.action,
        scope: proposal.scope,
        ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
        name: proposal.name,
      });
      if (seenKeys.has(signature)) {
        duplicates += 1;
        notes.push(
          label +
            " duplicate: same signature appeared earlier in this response (" +
            description +
            ")",
        );
        continue;
      }
      seenKeys.add(signature);
      const priorRejection = recentRejectedBySignature.get(signature);
      if (priorRejection !== undefined) {
        refusedCollision += 1;
        notes.push(
          `${label} ${priorRejection.outcome === "refused" ? "refused-collision" : "rejected-collision"}: ${description} matches ${priorRejection.outcome} ${priorRejection.id}`,
        );
        continue;
      }
      const scanText =
        proposal.action === "upsert"
          ? [proposal.name, proposal.description, proposal.content, proposal.reason ?? ""].join(
              "\n",
            )
          : [proposal.name, proposal.reason ?? ""].join("\n");
      const finding = scanTextForQuarantine(scanText);
      if (finding !== undefined) {
        const quarantine = options.quarantine ?? new QuarantineStore(config.dataDir);
        await assertWritable();
        const stored = await quarantine.record({ source: "model", finding });
        quarantined += 1;
        if (stored.ok) {
          notes.push(`${label} quarantined as ${stored.value.id} (${finding.rule})`);
        } else {
          notes.push(
            `${label} rejected (${finding.rule}); quarantine write failed: ${stored.message}`,
          );
        }
        warnings.push(`${label} quarantined (${finding.rule})`);
        continue;
      }
      if (proposal.action === "upsert") {
        const unsafe =
          findUnsafeContent("name", proposal.name) ??
          findUnsafeContent("description", proposal.description) ??
          findUnsafeContent("content", proposal.content);
        if (unsafe !== undefined) {
          skipped += 1;
          const message = `${label} skipped: ${unsafe}`;
          warnings.push(message);
          notes.push(message);
          continue;
        }
      }
      const existing = activeBySignature.get(signature);
      if (existing?.status === "refused") {
        refusedCollision += 1;
        notes.push(`${label} refused-collision: ${description} matches refused ${existing.id}`);
        continue;
      }
      if (existing?.status === "pending") {
        duplicates += 1;
        notes.push(`${label} duplicate: already pending as ${existing.id} (${description})`);
        continue;
      }
      if (existing === undefined && initialActiveSignatures.has(signature)) {
        skipped += 1;
        notes.push(
          `${label} skipped: candidate was resolved during this dream run (${description})`,
        );
        continue;
      }
      const resolved = await options.domainStores.resolve(ctx, location);
      if (!resolved.ok) {
        skipped += 1;
        notes.push(`${label} skipped: ${resolved.message}`);
        continue;
      }
      const proposalRecord: ProvisionalCandidateProposal =
        proposal.action === "upsert"
          ? {
              action: "upsert",
              scope: proposal.scope,
              ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
              category: proposal.category,
              name: proposal.name,
              description: proposal.description,
              content: proposal.content,
              ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
            }
          : {
              action: "delete",
              scope: proposal.scope,
              ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
              name: proposal.name,
              description,
              ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
            };
      let saved: ProvisionalCandidate;
      try {
        await assertWritable();
        saved = await provisionalStore.save(options.projectKey, proposalRecord, {
          total: snapshot.total,
          scanned: snapshot.records.length,
          outsideWindow: snapshot.outsideWindow,
        });
      } catch (error) {
        skipped += 1;
        const warning = `${label} skipped: provisional candidate could not be saved: ${errorMessage(error)}`;
        warnings.push(warning);
        notes.push(warning);
        continue;
      }
      if (saved.status === "refused") {
        refusedCollision += 1;
        notes.push(`${label} refused-collision: ${description} matches refused ${saved.id}`);
        continue;
      }
      options.pendingWrites.add({
        id: saved.id,
        createdAt: saved.createdAt,
        scope: proposal.scope,
        operation: proposal.action,
        origin: "shared",
        description,
        source: "dream",
        ...(proposal.reason === undefined ? {} : { evidence: proposal.reason }),
        provenance: "model",
        proposalOnly: true,
        execute: () =>
          executeProvisionalCandidate(options.projectKey, saved.id, options, provisionalStore),
        onReject: async () => {
          const refused = await provisionalStore.markRefused(options.projectKey, saved.id);
          if (refused === undefined) throw new PendingWriteStaleError(saved.id);
          await options.onChanged?.(ctx).catch(() => undefined);
        },
      });
      queued += 1;
      notes.push(`${label} queued as ${saved.id}: ${description}`);
    }

    const timestamp = new Date().toISOString();
    const scanIds = snapshot.records.map((record) => record.id);
    const expectedConsumed = scanIds.length;
    const expectedRemaining = Math.max(0, snapshot.total - expectedConsumed);
    reportProgress({
      outcome: "running",
      stage: "saving",
      total: snapshot.total,
      scanned: snapshot.records.length,
      outsideWindow: snapshot.outsideWindow,
      consumed: expectedConsumed,
      remaining: expectedRemaining,
      queued,
      duplicates,
      refusedCollision,
      quarantined,
      skipped,
    });
    const t0Summary =
      "total=" +
      snapshot.total +
      " · scanned=" +
      snapshot.records.length +
      " · outsideWindow=" +
      snapshot.outsideWindow +
      " · consumed=" +
      expectedConsumed +
      " · remaining=" +
      expectedRemaining +
      " · unreadable=" +
      snapshot.unreadable;
    const candidateSummary =
      "queued=" +
      queued +
      " · duplicates=" +
      duplicates +
      " · refusedCollision=" +
      refusedCollision +
      " · quarantined=" +
      quarantined +
      " · skipped=" +
      skipped;
    const pendingSummary = await readPendingSummary(
      config,
      options.projectKey,
      options.pendingWrites,
    );
    const backlogWarning = formatPendingBacklogWarningForCount(pendingSummary.total, maxPending);
    if (backlogWarning !== undefined) warnings.push(backlogWarning);
    const workModeComplaints = result.workModeComplaints ?? [];
    const reportText = buildReportFile({
      timestamp,
      modelLabel: options.modelLabel,
      projectKey: options.projectKey,
      t0Summary,
      candidateSummary,
      pendingSummary,
      maxPending,
      ...(backlogWarning === undefined ? {} : { backlogWarning }),
      libraries,
      findings,
      report: result.report,
      workModeComplaints,
      notes,
    });
    const reportDir = join(config.dataDir, "dreams");
    const reportPath = join(reportDir, `${timestamp.replace(/[:.]/g, "-")}.md`);
    await assertWritable();
    try {
      await mkdir(reportDir, { recursive: true });
      const tempPath = `${reportPath}.tmp-${process.pid}-${Date.now()}`;
      try {
        throwIfDreamAborted(signal);
        await writeFile(tempPath, reportText, "utf8");
        throwIfDreamAborted(signal);
        await rename(tempPath, reportPath);
      } catch (error) {
        await rm(tempPath, { force: true }).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      if (isAbortError(error)) throw error;
      const warning = `Dream report could not be written: ${errorMessage(error)}`;
      reportProgress({
        outcome: "failed",
        total: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        queued,
        duplicates,
        refusedCollision,
        quarantined,
        skipped,
        error: warning,
      });
      warnings.push(warning);
      notify(`[pi-dual-mem] ${warning}`, "warning");
      const journalWarning = await writeJournal({
        at: new Date().toISOString(),
        outcome: "failed",
        model: options.modelLabel,
        rounds: checkpoint.rounds,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        queued,
        duplicates,
        refusedCollision,
        quarantined,
        skipped,
        error: warning,
      });
      if (journalWarning !== undefined) warnings.push(journalWarning);
      return {
        ok: false,
        queued,
        quarantined,
        skipped,
        duplicates,
        refusedCollision,
        totalCaptures: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        unreadable: snapshot.unreadable,
        warnings,
        error: warning,
      };
    }
    const nextCheckpoint: DreamCheckpoint = {
      ...checkpoint,
      version: 1,
      projectKey: options.projectKey,
      rounds: checkpoint.rounds + 1,
      lastSuccessAt: timestamp,
      lastScannedIds: scanIds,
      pendingArchive: [...new Set([...checkpoint.pendingArchive, ...scanIds])],
      updatedAt: timestamp,
    };
    await assertWritable();
    await checkpointStore.save(options.projectKey, nextCheckpoint);
    await assertWritable();
    const archived = await captureStore.archive(options.projectKey, scanIds, signal);
    const consumed = archived.moved.length;
    const remaining = Math.max(0, snapshot.total - consumed);
    checkpoint = {
      ...nextCheckpoint,
      pendingArchive: archived.failed,
      updatedAt: new Date().toISOString(),
    };
    await assertWritable();
    await checkpointStore.save(options.projectKey, checkpoint);
    const message = formatDreamNotice({
      reportPath,
      scanned: snapshot.records.length,
      consumed,
      remaining,
      unreadable: snapshot.unreadable,
      queued,
      duplicates,
      refusedCollision,
      quarantined,
      skipped,
      steers: runSteers,
      workModeComplaints,
      reportSummary: summarizeDreamReport(result.report),
    });
    const journalWarning = await writeJournal(
      {
        at: timestamp,
        outcome: "completed",
        model: options.modelLabel,
        rounds: checkpoint.rounds,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        queued,
        duplicates,
        refusedCollision,
        quarantined,
        skipped,
      },
      {
        at: timestamp,
        rounds: checkpoint.rounds,
        reportExcerpt: truncateJournalText(
          result.report.trim(),
          DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS,
        ),
        scanned: snapshot.records.length,
        queued,
      },
    );
    if (journalWarning !== undefined) warnings.push(journalWarning);
    if (workModeComplaints.length > 0) {
      try {
        const feedbackStore = options.feedbackStore ?? new WorkModeFeedbackStore(config.dataDir);
        await feedbackStore.append({
          version: 1,
          at: timestamp,
          projectKey: options.projectKey,
          model: options.modelLabel,
          reportPath,
          complaints: workModeComplaints,
        });
      } catch (error) {
        const feedbackWarning = `Work-mode feedback could not be saved: ${errorMessage(error)}`;
        warnings.push(feedbackWarning);
        notify(`[pi-dual-mem] ${feedbackWarning}`, "warning");
      }
    }
    reportProgress({
      outcome: "completed",
      reportPath,
      total: snapshot.total,
      scanned: snapshot.records.length,
      outsideWindow: snapshot.outsideWindow,
      consumed,
      remaining,
      queued,
      duplicates,
      refusedCollision,
      quarantined,
      skipped,
    });
    notify(message, quarantined > 0 ? "warning" : "info");
    return {
      ok: true,
      reportPath,
      queued,
      quarantined,
      skipped,
      duplicates,
      refusedCollision,
      totalCaptures: snapshot.total,
      scanned: snapshot.records.length,
      outsideWindow: snapshot.outsideWindow,
      consumed,
      remaining,
      unreadable: snapshot.unreadable,
      warnings,
      ...(workModeComplaints.length === 0 ? {} : { workModeComplaints }),
    };
  } catch (error) {
    if (!isAbortError(error)) throw error;
    const warning = "Dream cancelled.";
    reportProgress({ outcome: "skipped", error: warning });
    notify(`[pi-dual-mem] ${warning}`, "info");
    return { ...emptyDreamReport(warning), cancelled: true };
  } finally {
    if (runtime?.close !== undefined) {
      try {
        await runtime.close();
      } catch (error) {
        notify(`[pi-dual-mem] Dream runtime close failed: ${errorMessage(error)}`, "warning");
      }
    }
    await lock.release().catch(() => undefined);
  }
}

function emptyDreamReport(warning: string): DreamRunReport {
  return {
    ok: false,
    queued: 0,
    quarantined: 0,
    skipped: 0,
    warnings: [warning],
    error: warning,
  };
}
