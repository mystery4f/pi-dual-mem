/**
 * Dream run recorder: owns the project journal merge and writes (carried and
 * round requests, placed and unplaced steers, report excerpt), the single
 * report result shape for failure and success paths, report file rendering and
 * atomic report publishing.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import {
  DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS,
  DREAM_ROUND_REQUEST_MAX_CHARS,
  type DreamJournalRun,
  type DreamJournalStore,
  type DreamJournalSuccess,
  normalizeDreamJournal,
  truncateJournalText,
} from "./dream-journal.js";
import {
  type DreamDeterministicFindings,
  type DreamLibrarySnapshot,
  type DreamSteerOutcome,
  renderDreamFindings,
} from "./dream-prompt.js";
import { errorMessage } from "./errors.js";
import { atomicWrite } from "./file-lock.js";
import type { PendingSummary } from "./pending.js";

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
  readonly fingerprint?: string;
  readonly workModeComplaints?: readonly string[];
}

export interface DreamRunReportInput {
  readonly ok: boolean;
  readonly cancelled?: boolean;
  readonly lockContention?: boolean;
  readonly reportPath?: string;
  readonly queued?: number;
  readonly quarantined?: number;
  readonly skipped?: number;
  readonly duplicates?: number;
  readonly refusedCollision?: number;
  readonly totalCaptures?: number;
  readonly scanned?: number;
  readonly outsideWindow?: number;
  readonly consumed?: number;
  readonly remaining?: number;
  readonly unreadable?: number;
  readonly warnings?: readonly string[];
  readonly error?: string;
  readonly fingerprint?: string;
  readonly workModeComplaints?: readonly string[];
}

/** Build every run result through one shape so failure and success paths cannot drift. */
export function buildDreamRunReport(input: DreamRunReportInput): DreamRunReport {
  return {
    ok: input.ok,
    ...(input.cancelled === undefined ? {} : { cancelled: input.cancelled }),
    ...(input.lockContention === undefined ? {} : { lockContention: input.lockContention }),
    ...(input.reportPath === undefined ? {} : { reportPath: input.reportPath }),
    queued: input.queued ?? 0,
    quarantined: input.quarantined ?? 0,
    skipped: input.skipped ?? 0,
    ...(input.duplicates === undefined ? {} : { duplicates: input.duplicates }),
    ...(input.refusedCollision === undefined ? {} : { refusedCollision: input.refusedCollision }),
    ...(input.totalCaptures === undefined ? {} : { totalCaptures: input.totalCaptures }),
    ...(input.scanned === undefined ? {} : { scanned: input.scanned }),
    ...(input.outsideWindow === undefined ? {} : { outsideWindow: input.outsideWindow }),
    ...(input.consumed === undefined ? {} : { consumed: input.consumed }),
    ...(input.remaining === undefined ? {} : { remaining: input.remaining }),
    ...(input.unreadable === undefined ? {} : { unreadable: input.unreadable }),
    warnings: input.warnings ?? [],
    ...(input.error === undefined ? {} : { error: input.error }),
    ...(input.fingerprint === undefined ? {} : { fingerprint: input.fingerprint }),
    ...(input.workModeComplaints === undefined
      ? {}
      : { workModeComplaints: input.workModeComplaints }),
  };
}

export interface DreamReportFileInput {
  readonly timestamp: string;
  readonly modelLabel: string;
  readonly projectKey: string;
  readonly t0Summary: string;
  readonly candidateSummary: string;
  readonly pendingSummary: PendingSummary;
  readonly maxPending: number;
  readonly backlogWarning?: string;
  readonly libraries: readonly DreamLibrarySnapshot[];
  readonly findings: DreamDeterministicFindings;
  readonly report: string;
  readonly notes: readonly string[];
  readonly workModeComplaints?: readonly string[];
}

export function buildDreamReportFile(input: DreamReportFileInput): string {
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

function abortError(): Error {
  const error = new Error("Dream cancelled.");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export interface DreamReportPublishInput {
  readonly dataDir: string;
  readonly timestamp: string;
  readonly reportText: string;
  readonly signal?: AbortSignal;
}

/** Publish one report file through atomicWrite with an abort check on both sides. */
export async function publishDreamReport(input: DreamReportPublishInput): Promise<string> {
  const reportDir = join(input.dataDir, "dreams");
  const reportPath = join(reportDir, `${input.timestamp.replace(/[:.]/g, "-")}.md`);
  throwIfAborted(input.signal);
  await atomicWrite(reportPath, input.reportText);
  throwIfAborted(input.signal);
  return reportPath;
}

export interface DreamRunRecorderOptions {
  readonly projectKey: string;
  readonly modelLabel: string;
  readonly notify: (message: string, type: "info" | "warning") => void;
  readonly journalStore?: DreamJournalStore;
  readonly request?: string;
}

export interface DreamCompletedJournalInput {
  readonly at: string;
  readonly rounds: number;
  readonly scanned: number;
  readonly outsideWindow: number;
  readonly queued: number;
  readonly duplicates: number;
  readonly refusedCollision: number;
  readonly quarantined: number;
  readonly skipped: number;
  readonly report: string;
}

export interface DreamRunRecorder {
  /** Manual request, else the pending request carried from the previous journal. */
  readonly roundRequest: string | undefined;
  /** Operator steers admitted during the executor call. */
  readonly steers: readonly DreamSteerOutcome[];
  recordExecutorResult(steers?: readonly DreamSteerOutcome[]): void;
  writeJournal(run: DreamJournalRun, success?: DreamJournalSuccess): Promise<string | undefined>;
  writeCompletedJournal(input: DreamCompletedJournalInput): Promise<string | undefined>;
}

/**
 * Create the journal writer for one dream run. It loads the existing journal
 * once to resolve the carried request, then merges each terminal write with the
 * latest stored entry so pending requests and unplaced steers survive a run.
 */
export async function createDreamRunRecorder(
  options: DreamRunRecorderOptions,
): Promise<DreamRunRecorder> {
  const { projectKey, modelLabel, notify, journalStore, request } = options;
  const existingJournalEntry =
    journalStore === undefined
      ? undefined
      : await journalStore.load(projectKey).catch(() => undefined);
  const normalizedJournalEntry =
    existingJournalEntry === undefined
      ? undefined
      : normalizeDreamJournal(existingJournalEntry, projectKey);
  const carriedRequest = request === undefined ? normalizedJournalEntry?.pendingRequest : undefined;
  const roundRequest = request ?? carriedRequest;
  let consumedCarriedRequest = false;
  let runSteers: readonly DreamSteerOutcome[] = [];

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
      const existing = await journalStore.load(projectKey).catch(() => undefined);
      const normalizedExisting =
        existing === undefined ? undefined : normalizeDreamJournal(existing, projectKey);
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
          projectKey,
          updatedAt: run.at,
          lastRun: recordedRun,
          lastSuccess: success ?? normalizedExisting?.lastSuccess,
          ...(pendingRequest === undefined ? {} : { pendingRequest }),
        },
        projectKey,
      );
      if (entry === undefined) throw new Error("journal entry is invalid");
      await journalStore.save(projectKey, entry);
      return undefined;
    } catch (error) {
      const warning = `Dream journal could not be saved: ${errorMessage(error)}`;
      notify(`[pi-dual-mem] ${warning}`, "warning");
      return warning;
    }
  };

  const writeCompletedJournal = (input: DreamCompletedJournalInput): Promise<string | undefined> =>
    writeJournal(
      {
        at: input.at,
        outcome: "completed",
        model: modelLabel,
        rounds: input.rounds,
        scanned: input.scanned,
        outsideWindow: input.outsideWindow,
        queued: input.queued,
        duplicates: input.duplicates,
        refusedCollision: input.refusedCollision,
        quarantined: input.quarantined,
        skipped: input.skipped,
      },
      {
        at: input.at,
        rounds: input.rounds,
        reportExcerpt: truncateJournalText(
          input.report.trim(),
          DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS,
        ),
        scanned: input.scanned,
        queued: input.queued,
      },
    );

  return {
    get roundRequest(): string | undefined {
      return roundRequest;
    },
    get steers(): readonly DreamSteerOutcome[] {
      return runSteers;
    },
    recordExecutorResult(steers?: readonly DreamSteerOutcome[]): void {
      runSteers = steers ?? [];
      if (request === undefined && carriedRequest !== undefined) consumedCarriedRequest = true;
    },
    writeJournal,
    writeCompletedJournal,
  };
}
