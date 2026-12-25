/**
 * Manual dream cycle runner: scan the current project's T0 capture buffer, read
 * every visible memory library, ask a configured executor for a report and
 * structured proposals, write the report to `<dataDir>/dreams/`, and persist
 * proposals in the project's provisional pool and the session pending queue.
 * Candidates are never written until the user confirms them.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BUILT_IN_DOMAINS } from "./builtin-domains.js";
import type { ProposalBundle } from "./bundle-store.js";
import { CaptureStore } from "./capture-store.js";
import type { ChangeLog } from "./changes.js";
import {
  DEFAULT_CANDIDATE_SUMMARY_WINDOW,
  DEFAULT_CAPTURE_WINDOW,
  DEFAULT_CURATE_MAX_PENDING,
  type DualMemConfig,
} from "./config.js";
import type { DomainStores, MemoryLocation } from "./domain-stores.js";
import { admitDreamProposals } from "./dream-admission.js";
import type { DreamCheckpoint, DreamCheckpointStore, DreamJournalStore } from "./dream-journal.js";
import { analyzeDreamInputs } from "./dream-nightly.js";
import {
  computeDeterministicFindings,
  type DreamDomainSnapshot,
  type DreamEntrySnapshot,
  type DreamLibrarySnapshot,
  formatDreamNotice,
  summarizeDreamReport,
} from "./dream-prompt.js";
import {
  buildDreamReportFile,
  buildDreamRunReport,
  createDreamRunRecorder,
  type DreamRunReport,
  publishDreamReport,
} from "./dream-run-recorder.js";
import type {
  DreamDeleteProposal,
  DreamExecutorResult,
  DreamExecutorStage,
  DreamLastRunSnapshot,
  DreamRunInput,
  DreamUpsertProposal,
} from "./dream-validation.js";
import { EntryStore } from "./entry-store.js";
import { deleteEntry, describeLocation, upsertEntry } from "./entry-write.js";
import { errorMessage } from "./errors.js";
import { isMemoryCategory } from "./memory.js";
import {
  formatPendingBacklogWarningForCount,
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
import { candidateSignature, type ProvisionalCandidate } from "./provisional-store.js";
import { QuarantineStore } from "./quarantine.js";
import {
  candidateFromReviewItem,
  type RejectionFeedback,
  type RejectionInput,
  ReviewMigrationError,
  ReviewStore,
} from "./review-store.js";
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

export const DREAM_PREVIOUS_ERROR_MAX_CHARS = 2_000;

function truncatePreviousError(error: string): string {
  if (error.length <= DREAM_PREVIOUS_ERROR_MAX_CHARS) return error;
  return `${error.slice(0, DREAM_PREVIOUS_ERROR_MAX_CHARS)}...`;
}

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
  readonly reviewStore?: ReviewStore;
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
export type { DreamRunReport } from "./dream-run-recorder.js";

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

async function performDreamUpsert(
  store: EntryStore,
  location: MemoryLocation,
  proposal: DreamUpsertProposal,
  options: DreamCandidateOptions,
): Promise<PendingToolResult> {
  const outcome = await upsertEntry(store, location, proposal, {
    ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
    ...(options.changeLog === undefined ? {} : { changeLog: options.changeLog }),
    source: "curate-model",
    onChanged: async () => {
      await options.onChanged?.(options.ctx);
    },
  });
  if (!outcome.ok) {
    return {
      content: [{ type: "text", text: outcome.message }],
      details: {
        ok: false,
        location,
        category: proposal.category,
        name: proposal.name,
        message: outcome.message,
        ...(outcome.candidates === undefined ? {} : { candidates: [...outcome.candidates] }),
      },
      isError: true,
    };
  }
  return {
    content: [{ type: "text", text: outcome.message }],
    details: {
      ok: true,
      location,
      category: proposal.category,
      name: outcome.entry.name,
      action: outcome.action,
      message: outcome.message,
      content: outcome.entry.body,
      usage: outcome.indexUsage,
    },
  };
}

async function performDreamDelete(
  store: EntryStore,
  location: MemoryLocation,
  proposal: DreamDeleteProposal,
  options: DreamCandidateOptions,
): Promise<PendingToolResult> {
  const outcome = await deleteEntry(store, location, proposal.name, {
    ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
    ...(options.changeLog === undefined ? {} : { changeLog: options.changeLog }),
    ...(options.usage === undefined ? {} : { usage: options.usage }),
    onChanged: async () => {
      await options.onChanged?.(options.ctx);
    },
  });
  if (!outcome.ok) {
    return {
      content: [{ type: "text", text: outcome.message }],
      details: {
        ok: false,
        location,
        name: proposal.name,
        message: outcome.message,
        ...(outcome.candidates === undefined ? {} : { candidates: [...outcome.candidates] }),
      },
      isError: true,
    };
  }
  return {
    content: [{ type: "text", text: outcome.message }],
    details: {
      ok: true,
      location,
      name: outcome.deleted.name,
      action: "deleted",
      message: outcome.message,
      usage: outcome.indexUsage,
    },
  };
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
        label: describeLocation(library.location),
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
      label: describeLocation(library.location),
      indexUsage: state.indexUsage,
      indexLimit: library.store.indexLimit,
      entries,
    });
  }
  return libraries;
}

export async function executeProvisionalCandidate(
  projectKey: string,
  candidateId: string,
  options: DreamCandidateOptions,
  reviewStore: ReviewStore,
): Promise<PendingToolResult> {
  const stale = (): PendingToolResult => {
    const text = `Pending dream candidate ${candidateId} is stale: it was already confirmed or rejected.`;
    return {
      content: [{ type: "text", text }],
      details: { ok: false, id: candidateId, stale: true, message: text },
      isError: true,
    };
  };
  return reviewStore.withProjectLock(projectKey, async () => {
    const item = await reviewStore.lookup(projectKey, candidateId);
    if (item === undefined || item.kind !== "single" || item.status !== "pending") {
      return stale();
    }
    const candidate = candidateFromReviewItem(item);
    if (candidate === undefined) return stale();
    const location: MemoryLocation =
      candidate.scope === "global"
        ? "global"
        : candidate.scope === "profile"
          ? "profile"
          : (candidate.domain ?? "self");
    const resolved = await options.domainStores.resolve(options.ctx, location);
    if (!resolved.ok) {
      const text = `Cannot resolve memory library ${describeLocation(location)}: ${resolved.message}`;
      return {
        content: [{ type: "text", text }],
        details: { ok: false, id: candidateId, message: text },
        isError: true,
      };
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
          content: [{ type: "text", text }],
          details: { ok: false, id: candidateId, stale: true, message: text },
          isError: true,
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
    if (result.isError === true) return result;
    const recorded = await reviewStore.recordDecision(projectKey, candidateId, {
      outcome: "confirmed",
      at: new Date().toISOString(),
      by: "user",
    });
    if (!recorded.ok) {
      const text = `Pending write ${candidateId} was applied, but recording its review decision failed: ${recorded.message}`;
      return {
        content: [{ type: "text", text }],
        details: { ok: false, id: candidateId, message: text },
        isError: true,
      };
    }
    return result;
  });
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
  const reviewStore = options.reviewStore ?? new ReviewStore(config.dataDir);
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
    return buildDreamRunReport({
      ok: false,
      ...(lock.contended === true ? { lockContention: true } : {}),
      warnings: [warning],
      error: warning,
    });
  }
  const heldLock = lock;
  const initialActiveSignatures = new Set(
    (await reviewStore.listCandidates(options.projectKey)).map(candidateSignature),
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
    const recorder = await createDreamRunRecorder({
      projectKey: options.projectKey,
      modelLabel: options.modelLabel,
      notify,
      ...(journalStore === undefined ? {} : { journalStore }),
      ...(options.request === undefined ? {} : { request: options.request }),
    });
    const roundRequest = recorder.roundRequest;
    if (checkpointStore === undefined) {
      throw new Error(
        "Dream requires an opened durable runtime or an explicit checkpoint store; the local checkpoint fallback was removed.",
      );
    }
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
        const journalWarning = await recorder.writeJournal({
          at: new Date().toISOString(),
          outcome: "failed",
          model: options.modelLabel,
          rounds: checkpoint.rounds,
          error: warning,
        });
        return buildDreamRunReport({
          ok: false,
          warnings: journalWarning === undefined ? [warning] : [warning, journalWarning],
          error: warning,
        });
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
      const journalWarning = await recorder.writeJournal({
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
      return buildDreamRunReport({
        ok: true,
        queued: 0,
        duplicates: 0,
        refusedCollision: 0,
        quarantined: 0,
        skipped: 0,
        totalCaptures: snapshot.total,
        scanned: 0,
        outsideWindow: snapshot.outsideWindow,
        consumed: 0,
        remaining: 0,
        unreadable: snapshot.unreadable,
        warnings: journalWarning === undefined ? [message] : [message, journalWarning],
      });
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
    const fingerprint = analyzeDreamInputs(
      libraries.map((library) => ({
        location: library.location,
        entries: library.entries.map((entry) => ({
          name: entry.name,
          description: entry.description,
          type: entry.category,
          body: entry.body,
        })),
      })),
      snapshot.records.map((record) => ({
        id: record.id,
        ...(record.text === undefined ? {} : { text: record.text }),
        ...(record.thinking === undefined ? {} : { thinking: record.thinking }),
        ...(record.tool === undefined
          ? {}
          : {
              tool: {
                name: record.tool.name,
                outcome: record.tool.outcome,
                ...(record.tool.path === undefined ? {} : { path: record.tool.path }),
                ...(record.tool.error === undefined ? {} : { error: record.tool.error }),
                ...(record.tool.target === undefined ? {} : { target: record.tool.target }),
              },
            }),
      })),
    ).fingerprint;
    const findings = computeDeterministicFindings(libraries);
    const activeDomains = resolveActiveDomains(config, options.sessionDomains);
    const definedDomains = Object.keys(config.domainDefinitions);
    const domainCatalog = await readDomainCatalog(config, activeDomains);
    const activeCandidates = await reviewStore.listCandidates(options.projectKey);
    const candidateSummaries: readonly ProvisionalCandidate[] = [...activeCandidates]
      .sort(
        (left, right) =>
          right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
      )
      .slice(0, candidateSummaryWindow);
    const candidates = activeCandidates;
    const proposalBundles: readonly ProposalBundle[] = await reviewStore
      .listProposalBundles(options.projectKey)
      .catch(() => []);
    let recentRejections: readonly RejectionFeedback[] = [];
    try {
      recentRejections = await reviewStore.recentRejections(options.projectKey);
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
      recorder.recordExecutorResult(result.steers);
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
      const journalWarning = await recorder.writeJournal({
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
      return buildDreamRunReport({
        ok: false,
        totalCaptures: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        unreadable: snapshot.unreadable,
        warnings: journalWarning === undefined ? [warning] : [warning, journalWarning],
        error: warning,
      });
    }

    await assertWritable();
    const baseNotes: string[] = [];
    if (options.previousError !== undefined) {
      baseNotes.push(
        `Previous scheduled dream failed: ${truncatePreviousError(options.previousError)}`,
      );
    }
    if (options.extraNotes !== undefined) baseNotes.push(...options.extraNotes);
    for (const bundle of result.proposalBundles ?? []) {
      if (bundle.status !== "pending") {
        baseNotes.push(
          `proposal bundle ${bundle.id} was not staged as pending (status ${bundle.status}): ${bundle.summary}`,
        );
        continue;
      }
      baseNotes.push(
        `proposal bundle ${bundle.id} staged as pending (${bundle.operations.length} operations): ${bundle.summary}`,
      );
    }
    const maxPending = config.curate?.maxPending ?? DEFAULT_CURATE_MAX_PENDING;
    reportProgress({
      outcome: "running",
      stage: "queuing",
      total: snapshot.total,
      scanned: snapshot.records.length,
      outsideWindow: snapshot.outsideWindow,
      queued: 0,
      duplicates: 0,
      refusedCollision: 0,
      quarantined: 0,
      skipped: 0,
    });
    await assertWritable();
    const admissionCandidates = await reviewStore.listCandidates(options.projectKey);
    const admission = await admitDreamProposals({
      projectKey: options.projectKey,
      proposals: result.proposals,
      activeCandidates: admissionCandidates,
      recentRejections,
      initialActiveSignatures,
      resolveLocation: (location) => options.domainStores.resolve(ctx, location),
      reviewStore,
      pendingWrites: options.pendingWrites,
      quarantine: options.quarantine ?? new QuarantineStore(config.dataDir),
      scan: {
        total: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
      },
      executeCandidate: (candidateId) =>
        executeProvisionalCandidate(options.projectKey, candidateId, options, reviewStore),
      rejectCandidate: async (candidateId: string, rejection?: RejectionInput) => {
        const item = await reviewStore.lookup(options.projectKey, candidateId);
        if (item === undefined || item.kind !== "single" || item.status !== "pending") {
          throw new PendingWriteStaleError(candidateId);
        }
        const note = rejection?.note?.trim();
        const recorded = await reviewStore.recordDecision(options.projectKey, candidateId, {
          outcome: "rejected",
          ...(rejection?.code === undefined ? {} : { code: rejection.code }),
          ...(note === undefined || note === "" ? {} : { note }),
          at: new Date().toISOString(),
          by: "user",
        });
        if (!recorded.ok) {
          if (recorded.code === "E_STALE" || recorded.code === "E_NO_BUNDLE") {
            throw new PendingWriteStaleError(candidateId);
          }
          throw new Error(recorded.message);
        }
        await options.onChanged?.(ctx).catch(() => undefined);
      },
      beforeWrite: assertWritable,
    });
    const notes = [...baseNotes, ...admission.notes];
    const warnings = [...admission.warnings];
    const { queued, duplicates, refusedCollision, quarantined, skipped } = admission;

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
    const reportText = buildDreamReportFile({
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
    await assertWritable();
    let reportPath: string;
    try {
      reportPath = await publishDreamReport({
        dataDir: config.dataDir,
        timestamp,
        reportText,
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      const warning = `Dream report could not be written; ${queued} proposal candidate(s) were already queued: ${errorMessage(error)}`;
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
      const journalWarning = await recorder.writeJournal({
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
      return buildDreamRunReport({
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
      });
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
      pendingBundles: (result.proposalBundles ?? []).filter((bundle) => bundle.status === "pending")
        .length,
      duplicates,
      refusedCollision,
      quarantined,
      skipped,
      steers: recorder.steers,
      workModeComplaints,
      reportSummary: summarizeDreamReport(result.report),
    });
    const journalWarning = await recorder.writeCompletedJournal({
      at: timestamp,
      rounds: checkpoint.rounds,
      scanned: snapshot.records.length,
      outsideWindow: snapshot.outsideWindow,
      queued,
      duplicates,
      refusedCollision,
      quarantined,
      skipped,
      report: result.report,
    });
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
    return buildDreamRunReport({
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
      fingerprint,
      warnings,
      ...(workModeComplaints.length === 0 ? {} : { workModeComplaints }),
    });
  } catch (error) {
    if (!isAbortError(error)) throw error;
    const warning = "Dream cancelled.";
    reportProgress({ outcome: "skipped", error: warning });
    notify(`[pi-dual-mem] ${warning}`, "info");
    return buildDreamRunReport({
      ok: false,
      cancelled: true,
      warnings: [warning],
      error: warning,
    });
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
