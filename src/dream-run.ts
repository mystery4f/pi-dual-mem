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
import { clearApplyIntent, readApplyIntent, writeApplyIntent } from "./apply-intent.js";
import { BUILT_IN_DOMAINS } from "./builtin-domains.js";
import type { ProposalBundle } from "./bundle-store.js";
import { CaptureStore } from "./capture-store.js";
import type { ChangeLog } from "./changes.js";
import {
  DEFAULT_CANDIDATE_SUMMARY_WINDOW,
  DEFAULT_CAPTURE_WINDOW,
  DEFAULT_CURATE_MAX_PENDING,
  DEFAULT_DREAM_DAILY_CALL_LIMIT,
  type DualMemConfig,
} from "./config.js";
import type { DomainStores, MemoryLocation } from "./domain-stores.js";
import { admitDreamProposals } from "./dream-admission.js";
import { shouldCallModel } from "./dream-call-guard.js";
import type { DreamCheckpoint, DreamCheckpointStore, DreamJournalStore } from "./dream-journal.js";
import type { DreamRunMode } from "./dream-mode.js";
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
  buildSkippedDreamReportFile,
  createDreamRunRecorder,
  type DreamRunReport,
  publishDreamReport,
} from "./dream-run-recorder.js";
import {
  countDailyModelCalls,
  type DreamRunCost,
  readDreamRunRecords,
  writeDreamRunRecord,
  zeroDreamRunCost,
} from "./dream-run-records.js";
import type {
  DreamDeleteProposal,
  DreamExecutorResult,
  DreamExecutorStage,
  DreamLastRunSnapshot,
  DreamRunInput,
  DreamUpsertProposal,
} from "./dream-validation.js";
import { DreamExecutorError } from "./dream-validation.js";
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

export interface DreamProgressCounts {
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
}

/** Optional fields shared by live progress and the read-only view projection. */
export interface DreamProgressBase extends DreamProgressCounts {
  readonly model?: string;
  readonly project?: string;
  readonly error?: string;
  readonly reportPath?: string;
}

export interface DreamProgress extends DreamProgressBase {
  readonly outcome: DreamProgressOutcome;
  readonly finishedAt?: string;
  readonly stage?: DreamProgressStage;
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
  /** Clock used for report timestamps, run records and the daily call cap. */
  readonly now?: () => Date;
  /** Dream mode for this run; defaults to full. */
  readonly mode?: DreamRunMode;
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
  return Promise.all(
    Object.values(config.domainDefinitions).map(async (definition) => {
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
      return {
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
      };
    }),
  );
}

async function readDreamLibraries(
  ctx: ExtensionContext,
  options: DreamRunOptions,
): Promise<DreamLibrarySnapshot[]> {
  const signal = options.signal;
  throwIfDreamAborted(signal);
  const [resolved, provenanceState, usageSummary] = await Promise.all([
    options.domainStores.resolveAll(ctx),
    options.provenance === undefined
      ? Promise.resolve(undefined)
      : options.provenance.read().then((state): ProvenanceReadState => state),
    options.usage === undefined
      ? Promise.resolve({} as Readonly<Record<string, UsageEntry>>)
      : options.usage.read().then((state) => state.entries),
  ]);
  throwIfDreamAborted(signal);
  const keyFor =
    options.provenance === undefined
      ? undefined
      : (dir: string, name: string) => options.provenance?.keyFor(dir, name) ?? name;
  return Promise.all(
    resolved.map(async (library) => {
      throwIfDreamAborted(signal);
      const state = await library.store.read();
      throwIfDreamAborted(signal);
      const entries: DreamEntrySnapshot[] = state.entries.map((entry) => {
        const counts =
          usageSummary[usageKey(options.config.dataDir, library.store.dir, entry.name)];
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
      return {
        location: library.location,
        label: describeLocation(library.location),
        indexUsage: state.indexUsage,
        indexLimit: library.store.indexLimit,
        entries,
      };
    }),
  );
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
    if (
      candidate.action === "upsert" &&
      (candidate.category === undefined ||
        !isMemoryCategory(candidate.category) ||
        candidate.content === undefined)
    ) {
      const text = `Pending dream candidate ${candidateId} is invalid or stale.`;
      return {
        content: [{ type: "text", text }],
        details: { ok: false, id: candidateId, stale: true, message: text },
        isError: true,
      };
    }
    const dataDir = options.config.dataDir;
    const intentBase = { schema: 1 as const, id: candidateId, projectKey };
    const existingIntent = await readApplyIntent(dataDir, projectKey, candidateId);
    let skipApply = existingIntent?.state === "applied";
    if (existingIntent?.state === "applying") {
      const state = await resolved.value.store.read();
      const landed =
        candidate.action === "delete"
          ? !state.entries.some((entry) => entry.name === candidate.name.trim())
          : state.entries.some(
              (entry) =>
                entry.name === candidate.name.trim() &&
                entry.body === candidate.content &&
                entry.type === candidate.category &&
                (entry.description ?? "") === (candidate.description ?? ""),
            );
      if (landed) {
        skipApply = true;
        try {
          await writeApplyIntent(dataDir, projectKey, {
            ...intentBase,
            state: "applied",
            at: new Date().toISOString(),
          });
        } catch {
          // Keep the applying intent; the next retry re-verifies the landed change.
        }
      }
    }
    let result: PendingToolResult;
    if (skipApply) {
      result = {
        content: [{ type: "text", text: `Pending write ${candidateId} was already applied.` }],
        details: { ok: true, id: candidateId, applied: true },
      };
    } else {
      try {
        await writeApplyIntent(dataDir, projectKey, {
          ...intentBase,
          state: "applying",
          at: new Date().toISOString(),
        });
      } catch (error) {
        const text = `Pending write ${candidateId} was not applied because its apply intent could not be recorded: ${errorMessage(error)}`;
        return {
          content: [{ type: "text", text }],
          details: { ok: false, id: candidateId, message: text },
          isError: true,
        };
      }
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
        const category = candidate.category;
        const content = candidate.content;
        if (category === undefined || !isMemoryCategory(category) || content === undefined) {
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
            category,
            name: candidate.name,
            description: candidate.description,
            content,
            ...(candidate.reason === undefined ? {} : { reason: candidate.reason }),
          },
          options,
        );
      }
      if (result.isError === true) {
        try {
          await clearApplyIntent(dataDir, projectKey, candidateId);
        } catch {
          try {
            await writeApplyIntent(dataDir, projectKey, {
              ...intentBase,
              state: "failed",
              at: new Date().toISOString(),
            });
          } catch {
            // Best effort: the original failure is what the caller needs to see.
          }
        }
        return result;
      }
      try {
        await writeApplyIntent(dataDir, projectKey, {
          ...intentBase,
          state: "applied",
          at: new Date().toISOString(),
        });
      } catch {
        // The applying intent still exists; the next retry verifies whether the change landed.
      }
    }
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
    try {
      await clearApplyIntent(dataDir, projectKey, candidateId);
    } catch {
      // A stale intent for a resolved candidate is harmless.
    }
    return result;
  });
}

type DreamRecorder = Awaited<ReturnType<typeof createDreamRunRecorder>>;
type DreamSnapshot = Awaited<ReturnType<CaptureStore["scanSnapshot"]>>;

type DreamFailureStage = "recovery" | "executor" | "report";

interface DreamFailureCounts {
  readonly total?: number;
  readonly scanned?: number;
  readonly outsideWindow?: number;
  readonly queued?: number;
  readonly duplicates?: number;
  readonly refusedCollision?: number;
  readonly quarantined?: number;
  readonly skipped?: number;
}

interface DreamAttemptCursor {
  readonly captureIds: readonly string[];
  readonly candidateKeys: readonly string[];
}

interface DreamRunSession {
  readonly options: DreamRunOptions;
  readonly mode: DreamRunMode;
  readonly ctx: ExtensionContext;
  readonly config: DualMemConfig;
  readonly signal: AbortSignal | undefined;
  readonly notify: (message: string, type: "info" | "warning") => void;
  readonly captureStore: CaptureStore;
  readonly captureWindow: number;
  readonly candidateSummaryWindow: number;
  readonly reviewStore: ReviewStore;
  progressRecord: DreamProgressRecord | undefined;
  snapshotUnreadable: number | undefined;
  runtime: DreamRunRuntime | undefined;
  recorder: DreamRecorder | undefined;
  checkpointStore: DreamCheckpointStore | undefined;
  checkpoint: DreamCheckpoint | undefined;
  snapshot: DreamSnapshot | undefined;
  attempt: DreamAttemptCursor | undefined;
  recoveredArchive: boolean;
  readonly reportProgress: (progress: DreamProgress) => void;
  readonly assertWritable: () => Promise<void>;
  close(): Promise<void>;
}

interface PreparedRun {
  readonly session?: DreamRunSession;
  readonly report?: DreamRunReport;
}

function requireRecorder(session: DreamRunSession): {
  readonly recorder: DreamRecorder;
  readonly checkpointStore: DreamCheckpointStore;
  readonly checkpoint: DreamCheckpoint;
} {
  const { recorder, checkpointStore, checkpoint } = session;
  if (recorder === undefined || checkpointStore === undefined || checkpoint === undefined) {
    throw new Error("Dream run was not prepared.");
  }
  return { recorder, checkpointStore, checkpoint };
}

function requirePrepared(session: DreamRunSession): {
  readonly recorder: DreamRecorder;
  readonly checkpointStore: DreamCheckpointStore;
  readonly checkpoint: DreamCheckpoint;
  readonly snapshot: DreamSnapshot;
} {
  const prepared = requireRecorder(session);
  const snapshot = session.snapshot;
  if (snapshot === undefined) throw new Error("Dream run snapshot is not prepared.");
  return { ...prepared, snapshot };
}

function candidateKeysFrom(
  candidates: readonly ProvisionalCandidate[],
  bundles: readonly ProposalBundle[],
): string[] {
  const keys = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.status !== "pending") continue;
    keys.add(`candidate:${candidateSignature(candidate)}`);
  }
  for (const bundle of bundles) {
    if (bundle.status !== "pending") continue;
    keys.add(`bundle:${bundle.id}`);
  }
  return [...keys].sort();
}

async function recordRunSafely(
  session: DreamRunSession,
  record: Parameters<typeof writeDreamRunRecord>[1],
  warnings?: string[],
): Promise<void> {
  try {
    await writeDreamRunRecord(session.config.dataDir, record);
  } catch (error) {
    const warning = `Dream run record could not be saved: ${errorMessage(error)}`;
    warnings?.push(warning);
    session.notify(`[pi-dual-mem] ${warning}`, "warning");
  }
}

async function failRun(
  session: DreamRunSession,
  stage: DreamFailureStage,
  message: string,
  counts: DreamFailureCounts = {},
  existingWarnings: string[] = [],
  cost: DreamRunCost = zeroDreamRunCost(),
): Promise<DreamRunReport> {
  const { recorder, checkpointStore, checkpoint } = requireRecorder(session);
  const warnings = existingWarnings;
  const at = (session.options.now?.() ?? new Date()).toISOString();
  warnings.push(message);
  const progress: DreamProgress =
    stage === "recovery"
      ? { outcome: "failed", error: message }
      : {
          outcome: "failed",
          ...(counts.total === undefined ? {} : { total: counts.total }),
          ...(counts.scanned === undefined ? {} : { scanned: counts.scanned }),
          ...(counts.outsideWindow === undefined ? {} : { outsideWindow: counts.outsideWindow }),
          ...(stage === "report"
            ? {
                queued: counts.queued ?? 0,
                duplicates: counts.duplicates ?? 0,
                refusedCollision: counts.refusedCollision ?? 0,
                quarantined: counts.quarantined ?? 0,
                skipped: counts.skipped ?? 0,
              }
            : {}),
          error: message,
        };
  session.reportProgress(progress);
  session.notify(`[pi-dual-mem] ${message}`, "warning");
  const journalCounts =
    stage === "recovery"
      ? {}
      : {
          scanned: counts.scanned ?? 0,
          outsideWindow: counts.outsideWindow ?? 0,
          queued: counts.queued ?? 0,
          duplicates: counts.duplicates ?? 0,
          refusedCollision: counts.refusedCollision ?? 0,
          quarantined: counts.quarantined ?? 0,
          skipped: counts.skipped ?? 0,
        };
  if (stage !== "recovery" && session.attempt !== undefined) {
    const nextCheckpoint: DreamCheckpoint = {
      ...checkpoint,
      version: 1,
      projectKey: session.options.projectKey,
      lastAttemptCaptureIds: session.attempt.captureIds,
      lastAttemptCandidateKeys: session.attempt.candidateKeys,
      mode: session.mode,
      updatedAt: at,
    };
    try {
      await checkpointStore.save(session.options.projectKey, nextCheckpoint, session.mode);
      session.checkpoint = nextCheckpoint;
    } catch (error) {
      warnings.push(`Dream checkpoint could not be saved after failure: ${errorMessage(error)}`);
    }
  }
  const journalWarning = await recorder.writeJournal({
    at,
    outcome: "failed",
    model: session.options.modelLabel,
    rounds: checkpoint.rounds,
    ...journalCounts,
    error: message,
  });
  if (journalWarning !== undefined) warnings.push(journalWarning);
  await recordRunSafely(
    session,
    {
      at,
      projectKey: session.options.projectKey,
      mode: session.mode,
      outcome: "failed",
      modelCalls: stage === "recovery" ? 0 : 1,
      cost,
      ...(stage === "recovery" ? {} : { model: session.options.modelLabel }),
      error: message,
      ...(counts.queued === undefined ? {} : { candidatesProduced: counts.queued }),
      ...(counts.scanned === undefined ? {} : { scanned: counts.scanned }),
    },
    warnings,
  );
  if (stage === "recovery") {
    return buildDreamRunReport({ ok: false, warnings, error: message, mode: session.mode });
  }
  return buildDreamRunReport({
    mode: session.mode,
    ok: false,
    ...(stage === "report"
      ? {
          queued: counts.queued ?? 0,
          quarantined: counts.quarantined ?? 0,
          skipped: counts.skipped ?? 0,
          duplicates: counts.duplicates ?? 0,
          refusedCollision: counts.refusedCollision ?? 0,
        }
      : {}),
    totalCaptures: counts.total,
    scanned: counts.scanned,
    outsideWindow: counts.outsideWindow,
    unreadable: session.snapshot?.unreadable ?? session.snapshotUnreadable,
    warnings,
    error: message,
  });
}

async function completeRecoveryRun(session: DreamRunSession): Promise<DreamRunReport> {
  const { recorder, checkpoint, snapshot } = requirePrepared(session);
  const message = "Dream recovery archived pending captures; no new captures to scan.";
  const at = (session.options.now?.() ?? new Date()).toISOString();
  const warnings: string[] = [message];
  session.reportProgress({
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
  session.notify(`[pi-dual-mem] ${message}`, "info");
  const journalWarning = await recorder.writeJournal({
    at,
    outcome: "completed",
    model: session.options.modelLabel,
    rounds: checkpoint.rounds,
    scanned: 0,
    outsideWindow: snapshot.outsideWindow,
    queued: 0,
    duplicates: 0,
    refusedCollision: 0,
    quarantined: 0,
    skipped: 0,
  });
  if (journalWarning !== undefined) warnings.push(journalWarning);
  await recordRunSafely(
    session,
    {
      at,
      projectKey: session.options.projectKey,
      mode: session.mode,
      outcome: "completed",
      modelCalls: 0,
      cost: zeroDreamRunCost(),
      scanned: 0,
      consumed: 0,
    },
    warnings,
  );
  return buildDreamRunReport({
    mode: session.mode,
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
    warnings,
  });
}

interface GuardSkipInput {
  readonly reason: string;
  readonly detail: string;
  readonly snapshot: DreamSnapshot;
}

async function skipGuardRun(
  session: DreamRunSession,
  input: GuardSkipInput,
): Promise<DreamRunReport> {
  const { recorder, checkpoint } = requireRecorder(session);
  const { options, config, signal, notify } = session;
  const timestamp = (options.now?.() ?? new Date()).toISOString();
  const scanned = input.snapshot.records.length;
  const warnings: string[] = [];
  session.reportProgress({
    outcome: "skipped",
    total: input.snapshot.total,
    scanned,
    outsideWindow: input.snapshot.outsideWindow,
  });
  const reasonText = `${input.reason}: ${input.detail}`;
  let reportPath: string | undefined;
  try {
    reportPath = await publishDreamReport({
      dataDir: config.dataDir,
      timestamp,
      reportText: buildSkippedDreamReportFile({
        timestamp,
        modelLabel: options.modelLabel,
        mode: session.mode,
        projectKey: options.projectKey,
        reason: reasonText,
      }),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    const warning = `Dream skipped report could not be written: ${errorMessage(error)}`;
    warnings.push(warning);
    notify(`[pi-dual-mem] ${warning}`, "warning");
  }
  const journalWarning = await recorder.writeJournal({
    at: timestamp,
    outcome: "skipped",
    rounds: checkpoint.rounds,
    scanned,
    outsideWindow: input.snapshot.outsideWindow,
    skipReason: reasonText,
  });
  if (journalWarning !== undefined) warnings.push(journalWarning);
  await recordRunSafely(
    session,
    {
      at: timestamp,
      projectKey: options.projectKey,
      mode: session.mode,
      outcome: "skipped",
      modelCalls: 0,
      cost: zeroDreamRunCost(),
      reason: reasonText,
      scanned,
      consumed: 0,
      ...(reportPath === undefined ? {} : { reportPath }),
    },
    warnings,
  );
  notify(
    `[pi-dual-mem] Dream report: ${reportPath ?? "(skipped)"} — skipped: ${reasonText}.`,
    "info",
  );
  return buildDreamRunReport({
    mode: session.mode,
    ok: true,
    ...(reportPath === undefined ? {} : { reportPath }),
    queued: 0,
    quarantined: 0,
    skipped: 0,
    totalCaptures: input.snapshot.total,
    scanned,
    outsideWindow: input.snapshot.outsideWindow,
    consumed: 0,
    remaining: input.snapshot.total,
    unreadable: input.snapshot.unreadable,
    skipReason: reasonText,
    warnings,
  });
}

async function prepareRun(options: DreamRunOptions): Promise<PreparedRun> {
  const { ctx, config } = options;
  const signal = options.signal;
  const notify =
    options.onNotice ??
    ((message: string, type: "info" | "warning") => ctx.ui.notify(message, type));
  const captureStore = options.captureStore ?? new CaptureStore(config.dataDir);
  const captureWindow = config.capture?.window ?? DEFAULT_CAPTURE_WINDOW;
  const candidateSummaryWindow =
    config.dream?.candidateSummaryWindow ?? DEFAULT_CANDIDATE_SUMMARY_WINDOW;
  const reviewStore =
    options.reviewStore ??
    new ReviewStore(config.dataDir, { expireDays: config.pending?.expireDays });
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
      report: buildDreamRunReport({
        ok: false,
        ...(lock.contended === true ? { lockContention: true } : {}),
        warnings: [warning],
        error: warning,
      }),
    };
  }
  const heldLock = lock;
  const assertLockHeld = async (): Promise<void> => {
    if (await heldLock.verify()) return;
    throw new Error("Dream lock was lost; another dream may be running for this project.");
  };
  let closed = false;
  const session: DreamRunSession = {
    options,
    ctx,
    mode: options.mode ?? "full",
    config,
    signal,
    notify,
    captureStore,
    captureWindow,
    candidateSummaryWindow,
    reviewStore,
    progressRecord: options.progressRecord,
    snapshotUnreadable: undefined,
    runtime: undefined,
    recorder: undefined,
    checkpointStore: options.checkpointStore,
    checkpoint: undefined,
    snapshot: undefined,
    attempt: undefined,
    recoveredArchive: false,
    reportProgress: (progress) => {
      // Recorded for the read-only viewer; never blocks or fails the run.
      void session.progressRecord?.record(progress).catch(() => undefined);
      options.onProgress?.({
        model: options.modelLabel,
        project: options.projectKey,
        ...(progress.unreadable === undefined && session.snapshotUnreadable !== undefined
          ? { unreadable: session.snapshotUnreadable }
          : {}),
        ...progress,
      });
    },
    assertWritable: async () => {
      await options.assertOwnership?.();
      await assertLockHeld();
      throwIfDreamAborted(signal);
    },
    close: async () => {
      if (closed) return;
      closed = true;
      if (session.runtime?.close !== undefined) {
        try {
          await session.runtime.close();
        } catch (error) {
          notify(`[pi-dual-mem] Dream runtime close failed: ${errorMessage(error)}`, "warning");
        }
      }
      await heldLock.release().catch(() => undefined);
    },
  };
  try {
    await session.assertWritable();
    const runtime = await options.openRuntime?.();
    session.runtime = runtime;
    if (runtime !== undefined) {
      if (runtime.checkpointStore !== undefined) session.checkpointStore = runtime.checkpointStore;
      if (runtime.journalStore !== undefined) journalStore = runtime.journalStore;
      if (runtime.progressRecord !== undefined) session.progressRecord = runtime.progressRecord;
    }
    const recorder = await createDreamRunRecorder({
      projectKey: options.projectKey,
      modelLabel: options.modelLabel,
      mode: session.mode,
      notify,
      ...(journalStore === undefined ? {} : { journalStore }),
      ...(options.request === undefined ? {} : { request: options.request }),
    });
    session.recorder = recorder;
    const checkpointStore = session.checkpointStore;
    if (checkpointStore === undefined) {
      throw new Error(
        "Dream requires an opened durable runtime or an explicit checkpoint store; the local checkpoint fallback was removed.",
      );
    }
    session.reportProgress({ outcome: "running", stage: "scanning" });
    let checkpoint = await checkpointStore.load(options.projectKey, session.mode);
    session.checkpoint = checkpoint;
    let recoveredArchive = false;
    if (checkpoint.pendingArchive.length > 0) {
      await session.assertWritable();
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
      session.checkpoint = checkpoint;
      await session.assertWritable();
      await checkpointStore.save(options.projectKey, checkpoint, session.mode);
      if (flushed.failed.length > 0) {
        const warning = `Dream recovery could not archive ${flushed.failed.length} pending record(s); next run will retry.`;
        return {
          session,
          report: await failRun(session, "recovery", warning),
        };
      }
      recoveredArchive = true;
    }
    throwIfDreamAborted(signal);
    session.recoveredArchive = recoveredArchive;
    return { session };
  } catch (error) {
    if (isAbortError(error)) {
      const warning = "Dream cancelled.";
      session.reportProgress({ outcome: "skipped", error: warning });
      session.notify(`[pi-dual-mem] ${warning}`, "info");
      return {
        session,
        report: buildDreamRunReport({
          ok: false,
          cancelled: true,
          warnings: [warning],
          error: warning,
        }),
      };
    }
    await session.close();
    throw error;
  }
}

export async function executeRun(session: DreamRunSession): Promise<DreamRunReport> {
  const { options, ctx, config, signal, notify } = session;
  const { recorder, checkpointStore, checkpoint: preparedCheckpoint } = requireRecorder(session);
  const roundRequest = recorder.roundRequest;
  let checkpoint = preparedCheckpoint;
  const captureStore = session.captureStore;
  const captureWindow = session.captureWindow;
  throwIfDreamAborted(signal);
  const initialActiveSignatures = new Set(
    (await session.reviewStore.listCandidates(options.projectKey)).map(candidateSignature),
  );
  throwIfDreamAborted(signal);
  const snapshot = await captureStore.scanSnapshot(options.projectKey, signal, captureWindow);
  session.snapshot = snapshot;
  session.snapshotUnreadable = snapshot.unreadable;
  throwIfDreamAborted(signal);
  if (session.recoveredArchive && snapshot.records.length === 0) {
    return completeRecoveryRun(session);
  }
  const candidateSummaryWindow = session.candidateSummaryWindow;
  const reviewStore = session.reviewStore;
  const reportProgress = session.reportProgress;
  const assertWritable = session.assertWritable;
  const nowDate = options.now?.() ?? new Date();
  const activeCandidates = await reviewStore.listCandidates(options.projectKey);
  const proposalBundles: readonly ProposalBundle[] = await reviewStore
    .listProposalBundles(options.projectKey)
    .catch(() => []);
  const candidateKeys = candidateKeysFrom(activeCandidates, proposalBundles);
  const windowCaptureIds = snapshot.records.map((record) => record.id);
  const attemptedCaptureIds = checkpoint.lastAttemptCaptureIds ?? checkpoint.lastScannedIds;
  const seenCandidateKeys =
    checkpoint.lastAttemptCandidateKeys ??
    (checkpoint.rounds > 0 || checkpoint.lastSuccessAt !== undefined ? candidateKeys : []);
  const runRecords = await readDreamRunRecords(config.dataDir);
  const modelCallsToday = countDailyModelCalls(
    runRecords,
    options.projectKey,
    nowDate,
    session.mode,
  );
  const dailyCallLimit = config.dream?.dailyCallLimit ?? DEFAULT_DREAM_DAILY_CALL_LIMIT;
  const libraries = await readDreamLibraries(ctx, options);
  throwIfDreamAborted(signal);
  const libraryEntryCount = libraries.reduce((sum, library) => sum + library.entries.length, 0);
  if (
    libraryEntryCount === 0 &&
    windowCaptureIds.length === 0 &&
    candidateKeys.length === 0 &&
    (roundRequest === undefined || roundRequest.trim() === "")
  ) {
    return skipGuardRun(session, {
      reason: "empty",
      detail: "no memory entries or pending captures to process",
      snapshot,
    });
  }
  const guardDecision = shouldCallModel({
    windowCaptureIds,
    candidateSignatures: candidateKeys,
    attemptedCaptureIds,
    seenCandidateSignatures: seenCandidateKeys,
    modelCallsToday,
    dailyCallLimit,
    ...(roundRequest === undefined ? {} : { request: roundRequest }),
  });
  if (!guardDecision.call) {
    return skipGuardRun(session, {
      reason: guardDecision.reason,
      detail: guardDecision.detail,
      snapshot,
    });
  }
  session.attempt = { captureIds: windowCaptureIds, candidateKeys };

  const history = await captureStore.readHistory(options.projectKey, signal);
  throwIfDreamAborted(signal);
  const activeCaptureIds = new Set(
    (await captureStore.readActive(options.projectKey, signal)).records.map((record) => record.id),
  );
  throwIfDreamAborted(signal);
  const quarantineState = await new QuarantineStore(config.dataDir).list();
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
  const findings = computeDeterministicFindings(libraries, new Date(), session.mode);
  const activeDomains = resolveActiveDomains(config, options.sessionDomains);
  const definedDomains = Object.keys(config.domainDefinitions);
  const domainCatalog = await readDomainCatalog(config, activeDomains);
  const candidateSummaries: readonly ProvisionalCandidate[] = [...activeCandidates]
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
    )
    .slice(0, candidateSummaryWindow);
  const candidates = activeCandidates;
  let recentRejections: readonly RejectionFeedback[] = [];
  try {
    recentRejections = await reviewStore.recentRejections(options.projectKey);
  } catch (error) {
    if (error instanceof ReviewMigrationError) throw error;
  }
  const windowIds = new Set(snapshot.records.map((record) => record.id));
  const input: DreamRunInput = {
    mode: session.mode,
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
  const executor = session.runtime?.executor ?? options.executor;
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
  let result: DreamExecutorResult;
  try {
    result = await executor.run(input, onStage, signal);
    recorder.recordExecutorResult(result.steers);
    throwIfDreamAborted(signal);
  } catch (error) {
    if (isAbortError(error)) throw error;
    return failRun(
      session,
      "executor",
      `Dream failed: ${errorMessage(error)}`,
      {
        total: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
      },
      [],
      error instanceof DreamExecutorError && error.cost !== undefined
        ? error.cost
        : zeroDreamRunCost(),
    );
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

  const timestamp = nowDate.toISOString();
  const scanIds = snapshot.records.map((record) => record.id);
  const finalCandidateKeys = candidateKeysFrom(
    await reviewStore.listCandidates(options.projectKey),
    await reviewStore.listProposalBundles(options.projectKey).catch(() => []),
  );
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
    mode: session.mode,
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
    return failRun(
      session,
      "report",
      warning,
      {
        total: snapshot.total,
        scanned: snapshot.records.length,
        outsideWindow: snapshot.outsideWindow,
        queued,
        duplicates,
        refusedCollision,
        quarantined,
        skipped,
      },
      warnings,
      result.cost ?? zeroDreamRunCost(),
    );
  }
  const nextCheckpoint: DreamCheckpoint = {
    ...checkpoint,
    version: 1,
    projectKey: options.projectKey,
    mode: session.mode,
    rounds: checkpoint.rounds + 1,
    lastSuccessAt: timestamp,
    lastScannedIds: scanIds,
    lastAttemptCaptureIds: scanIds,
    lastAttemptCandidateKeys: finalCandidateKeys,
    pendingArchive: [...new Set([...checkpoint.pendingArchive, ...scanIds])],
    updatedAt: timestamp,
  };
  await assertWritable();
  await checkpointStore.save(options.projectKey, nextCheckpoint, session.mode);
  await assertWritable();
  const archived = await captureStore.archive(options.projectKey, scanIds, signal);
  const consumed = archived.moved.length;
  const remaining = Math.max(0, snapshot.total - consumed);
  checkpoint = {
    ...nextCheckpoint,
    pendingArchive: archived.failed,
    updatedAt: timestamp,
  };
  session.checkpoint = checkpoint;
  await assertWritable();
  await checkpointStore.save(options.projectKey, checkpoint, session.mode);
  const pendingBundles = (result.proposalBundles ?? []).filter(
    (bundle) => bundle.status === "pending",
  ).length;
  const message = formatDreamNotice({
    reportPath,
    scanned: snapshot.records.length,
    consumed,
    remaining,
    unreadable: snapshot.unreadable,
    queued,
    pendingBundles,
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
  await recordRunSafely(
    session,
    {
      at: timestamp,
      projectKey: options.projectKey,
      mode: session.mode,
      outcome: "completed",
      modelCalls: 1,
      cost: result.cost ?? zeroDreamRunCost(),
      model: options.modelLabel,
      candidatesProduced: queued + pendingBundles,
      scanned: snapshot.records.length,
      consumed,
      reportPath,
    },
    warnings,
  );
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
    mode: session.mode,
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
}

function finalizeRun(session: DreamRunSession, error: unknown): DreamRunReport {
  if (!isAbortError(error)) throw error;
  const warning = "Dream cancelled.";
  session.reportProgress({ outcome: "skipped", error: warning });
  session.notify(`[pi-dual-mem] ${warning}`, "info");
  return buildDreamRunReport({
    mode: session.mode,
    ok: false,
    cancelled: true,
    warnings: [warning],
    error: warning,
  });
}

export async function runDream(options: DreamRunOptions): Promise<DreamRunReport> {
  const prepared = await prepareRun(options);
  if (prepared.session === undefined) {
    return (
      prepared.report ??
      buildDreamRunReport({ ok: false, warnings: [], error: "Dream run did not start." })
    );
  }
  const session = prepared.session;
  try {
    if (prepared.report !== undefined) return prepared.report;
    return await executeRun(session);
  } catch (error) {
    return finalizeRun(session, error);
  } finally {
    await session.close();
  }
}
