/**
 * Dream journal, checkpoint normalization and bounded handoff rendering. The
 * handoff text is deterministic historical reference for the next dream run:
 * no model call, no old snapshots and no pending candidate lists.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { CaptureReadPosition } from "./capture-store.js";
import { truncate as truncateText } from "./display-text.js";
import type { DreamRunMode } from "./dream-mode.js";
import { parseDreamRunMode } from "./dream-mode.js";

export const DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS = 8_192;
export const DREAM_HANDOFF_MAX_CHARS = 2_000;
export const DREAM_JOURNAL_ERROR_MAX_CHARS = 200;
export const DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS = 1_000;
export const DREAM_ROUND_REQUEST_MAX_CHARS = 500;

export interface DreamCheckpoint {
  readonly version: 1;
  readonly projectKey: string;
  readonly rounds: number;
  readonly lastSuccessAt?: string;
  readonly lastScannedIds: readonly string[];
  readonly pendingArchive: readonly string[];
  /** Last capture read by a completed run of this mode; the next window starts after it. */
  readonly captureCursor?: CaptureReadPosition;
  readonly updatedAt: string;
  /** Capture ids attempted by the last terminal run; failed retries reuse this cursor. */
  readonly lastAttemptCaptureIds?: readonly string[];
  /** Candidate signatures seen by the last terminal run; empty keeps them eligible again. */
  readonly lastAttemptCandidateKeys?: readonly string[];
  readonly mode?: DreamRunMode;
}

export interface DreamCheckpointStore {
  load(projectKey: string, mode?: DreamRunMode): Promise<DreamCheckpoint>;
  save(projectKey: string, checkpoint: DreamCheckpoint, mode?: DreamRunMode): Promise<void>;
}

export type DreamJournalOutcome = "completed" | "failed" | "skipped";

/** Terminal outcome of one dream run, stored per project as deterministic handoff input. */
export interface DreamJournalRun {
  readonly at: string;
  readonly outcome: DreamJournalOutcome;
  readonly model?: string;
  readonly rounds?: number;
  readonly scanned?: number;
  readonly outsideWindow?: number;
  readonly queued?: number;
  readonly duplicates?: number;
  readonly refusedCollision?: number;
  readonly quarantined?: number;
  readonly skipped?: number;
  readonly error?: string;
  readonly skipReason?: string;
  readonly request?: string;
  readonly steers?: readonly string[];
  readonly mode?: DreamRunMode;
}

export interface DreamJournalSuccess {
  readonly at: string;
  readonly rounds: number;
  readonly reportExcerpt: string;
  readonly scanned: number;
  readonly queued: number;
}

export interface DreamJournalEntry {
  readonly version: 1;
  readonly projectKey: string;
  readonly updatedAt: string;
  readonly lastRun?: DreamJournalRun;
  readonly lastSuccess?: DreamJournalSuccess;
  readonly pendingRequest?: string;
}

export interface DreamJournalStore {
  load(projectKey: string, mode?: DreamRunMode): Promise<DreamJournalEntry | undefined>;
  save(projectKey: string, journal: DreamJournalEntry, mode?: DreamRunMode): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeCaptureCursor(
  raw: unknown,
  lastScannedIds: readonly string[],
): CaptureReadPosition | undefined {
  if (isRecord(raw) && typeof raw.id === "string" && raw.id !== "") {
    return {
      id: raw.id,
      ...(typeof raw.createdAt === "string" && raw.createdAt !== ""
        ? { createdAt: raw.createdAt }
        : {}),
    };
  }
  const legacyId = [...lastScannedIds].reverse().find((id) => id !== "");
  return legacyId === undefined ? undefined : { id: legacyId };
}

export function normalizeCheckpoint(raw: unknown, projectKey: string): DreamCheckpoint {
  const now = new Date().toISOString();
  if (!isRecord(raw)) {
    return {
      version: 1,
      projectKey,
      rounds: 0,
      lastScannedIds: [],
      pendingArchive: [],
      updatedAt: now,
    };
  }
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const rounds =
    typeof raw.rounds === "number" && Number.isInteger(raw.rounds) && raw.rounds >= 0
      ? raw.rounds
      : 0;
  const lastScannedIds = strings(raw.lastScannedIds);
  const captureCursor = normalizeCaptureCursor(raw.captureCursor, lastScannedIds);
  return {
    version: 1,
    projectKey,
    rounds,
    ...(typeof raw.lastSuccessAt === "string" ? { lastSuccessAt: raw.lastSuccessAt } : {}),
    lastScannedIds,
    pendingArchive: [...new Set(strings(raw.pendingArchive))],
    ...(captureCursor === undefined ? {} : { captureCursor }),
    ...(Array.isArray(raw.lastAttemptCaptureIds)
      ? { lastAttemptCaptureIds: strings(raw.lastAttemptCaptureIds) }
      : {}),
    ...(Array.isArray(raw.lastAttemptCandidateKeys)
      ? { lastAttemptCandidateKeys: [...new Set(strings(raw.lastAttemptCandidateKeys))] }
      : {}),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : now,
    ...(parseDreamRunMode(raw.mode) === undefined ? {} : { mode: parseDreamRunMode(raw.mode) }),
  };
}

function journalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

/** Deterministically shorten journal text with an ASCII ellipsis when it exceeds maxChars. */
export function truncateJournalText(text: string, maxChars: number): string {
  return truncateText(text, maxChars, { ellipsis: "...", clipWhenNoRoom: true });
}

function normalizeJournalRun(raw: unknown): DreamJournalRun | undefined {
  if (!isRecord(raw)) return undefined;
  const outcome =
    raw.outcome === "completed" || raw.outcome === "failed" || raw.outcome === "skipped"
      ? raw.outcome
      : undefined;
  if (outcome === undefined || typeof raw.at !== "string" || raw.at === "") return undefined;
  const rounds = journalNumber(raw.rounds);
  const scanned = journalNumber(raw.scanned);
  const outsideWindow = journalNumber(raw.outsideWindow);
  const queued = journalNumber(raw.queued);
  const duplicates = journalNumber(raw.duplicates);
  const refusedCollision = journalNumber(raw.refusedCollision);
  const quarantined = journalNumber(raw.quarantined);
  const skipped = journalNumber(raw.skipped);
  const steers = normalizeJournalSteers(raw.steers);
  const mode = parseDreamRunMode(raw.mode);
  return {
    ...(mode === undefined ? {} : { mode }),
    at: raw.at,
    outcome,
    ...(typeof raw.model === "string" && raw.model !== "" ? { model: raw.model } : {}),
    ...(rounds === undefined ? {} : { rounds }),
    ...(scanned === undefined ? {} : { scanned }),
    ...(outsideWindow === undefined ? {} : { outsideWindow }),
    ...(queued === undefined ? {} : { queued }),
    ...(duplicates === undefined ? {} : { duplicates }),
    ...(refusedCollision === undefined ? {} : { refusedCollision }),
    ...(quarantined === undefined ? {} : { quarantined }),
    ...(skipped === undefined ? {} : { skipped }),
    ...(typeof raw.error === "string" && raw.error !== ""
      ? { error: truncateJournalText(raw.error, DREAM_JOURNAL_ERROR_MAX_CHARS) }
      : {}),
    ...(typeof raw.skipReason === "string" && raw.skipReason !== ""
      ? { skipReason: truncateJournalText(raw.skipReason, DREAM_JOURNAL_ERROR_MAX_CHARS) }
      : {}),
    ...(typeof raw.request === "string" && raw.request !== ""
      ? { request: truncateJournalText(raw.request, DREAM_ROUND_REQUEST_MAX_CHARS) }
      : {}),
    ...(steers === undefined ? {} : { steers }),
  };
}

function normalizeJournalSteers(raw: unknown): readonly string[] | undefined {
  const values = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : undefined;
  if (values === undefined) return undefined;
  const steers: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || value === "") continue;
    steers.push(truncateJournalText(value, DREAM_ROUND_REQUEST_MAX_CHARS));
  }
  return steers.length === 0 ? undefined : steers;
}

function normalizeJournalSuccess(raw: unknown): DreamJournalSuccess | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.at !== "string" || raw.at === "") return undefined;
  return {
    at: raw.at,
    rounds: journalNumber(raw.rounds) ?? 0,
    reportExcerpt:
      typeof raw.reportExcerpt === "string"
        ? truncateJournalText(raw.reportExcerpt, DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS)
        : "",
    scanned: journalNumber(raw.scanned) ?? 0,
    queued: journalNumber(raw.queued) ?? 0,
  };
}

/** Parse and bound a stored journal value; malformed or old values fall back to no handoff. */
export function normalizeDreamJournal(
  raw: unknown,
  projectKey: string,
): DreamJournalEntry | undefined {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!isRecord(value) || value.version !== 1) return undefined;
  if (value.projectKey !== projectKey) return undefined;
  const lastRun = normalizeJournalRun(value.lastRun);
  const lastSuccess = normalizeJournalSuccess(value.lastSuccess);
  const pendingRequest =
    typeof value.pendingRequest === "string" && value.pendingRequest !== ""
      ? truncateJournalText(value.pendingRequest, DREAM_ROUND_REQUEST_MAX_CHARS)
      : undefined;
  if (lastRun === undefined && lastSuccess === undefined && pendingRequest === undefined)
    return undefined;
  const updatedAt =
    typeof value.updatedAt === "string" ? value.updatedAt : (lastRun?.at ?? lastSuccess?.at ?? "");
  return {
    version: 1,
    projectKey,
    updatedAt,
    ...(lastRun === undefined ? {} : { lastRun }),
    ...(lastSuccess === undefined ? {} : { lastSuccess }),
    ...(pendingRequest === undefined ? {} : { pendingRequest }),
  };
}

export interface DreamHandoffOptions {
  readonly checkpoint?: DreamCheckpoint;
  readonly maxChars?: number;
  /** Mode whose previous run this handoff summarises. */
  readonly mode?: DreamRunMode;
}

/** Budget available for handoff: prompt + handoff + output reserve must fit contextWindow. */
export function dreamHandoffBudget(promptLength: number, contextWindow?: number): number {
  if (contextWindow === undefined || contextWindow <= 0) return DREAM_HANDOFF_MAX_CHARS;
  const available = Math.floor(contextWindow - DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS - promptLength);
  return Math.max(0, Math.min(DREAM_HANDOFF_MAX_CHARS, available));
}

function renderJournalRunLine(
  run: DreamJournalRun,
  extras: boolean,
  minimal: boolean,
  includeRequest: boolean,
): string {
  const parts = [`outcome=${run.outcome}`, `at=${run.at}`];
  if (!minimal) {
    if (run.model !== undefined) parts.push(`model=${run.model}`);
    if (run.rounds !== undefined) parts.push(`rounds=${run.rounds}`);
    if (run.scanned !== undefined) parts.push(`scanned=${run.scanned}`);
    if (run.queued !== undefined) parts.push(`queued=${run.queued}`);
  }
  if (extras) {
    if (run.skipReason !== undefined) parts.push(`skipReason=${run.skipReason}`);
    if (run.outsideWindow !== undefined) parts.push(`outsideWindow=${run.outsideWindow}`);
    if (run.duplicates !== undefined) parts.push(`duplicates=${run.duplicates}`);
    if (run.refusedCollision !== undefined) parts.push(`refusedCollision=${run.refusedCollision}`);
    if (run.quarantined !== undefined) parts.push(`quarantined=${run.quarantined}`);
    if (run.skipped !== undefined) parts.push(`skipped=${run.skipped}`);
  }
  const line = `Last run: ${parts.join("; ")}`;
  let result = line;
  if (includeRequest && run.request !== undefined)
    result = `${result}\nLast run request: ${run.request}`;
  if (includeRequest && run.steers !== undefined && run.steers.length > 0) {
    result = `${result}\nLast run steers: ${run.steers.length}`;
  }
  return result;
}

function renderJournalCheckpointLine(checkpoint: DreamCheckpoint): string {
  const parts = [`rounds=${checkpoint.rounds}`];
  if (checkpoint.lastSuccessAt !== undefined)
    parts.push(`lastSuccessAt=${checkpoint.lastSuccessAt}`);
  parts.push(`lastScanned=${checkpoint.lastScannedIds.length}`);
  parts.push(`pendingArchive=${checkpoint.pendingArchive.length}`);
  return `Checkpoint: ${parts.join("; ")}`;
}

/**
 * Build the deterministic, bounded handoff text from a project journal. No model call and no
 * old snapshots or pending candidate lists: the new prompt's <run-header> and current read-only tools are
 * authoritative and this text is historical reference only.
 */
export function buildDreamHandoff(
  journal: DreamJournalEntry | undefined,
  options: DreamHandoffOptions = {},
): string | undefined {
  if (journal === undefined) return undefined;
  const normalized = normalizeDreamJournal(journal, journal.projectKey);
  if (normalized === undefined) return undefined;
  const requested = options.maxChars ?? DREAM_HANDOFF_MAX_CHARS;
  const limit = Math.floor(Math.min(requested, DREAM_HANDOFF_MAX_CHARS));
  if (!Number.isFinite(limit) || limit <= 0) return undefined;

  const header = "[Dream journal handoff - historical reference only]";
  const handoffMode = options.mode ?? normalized.lastRun?.mode;
  const modeNote = handoffMode === undefined ? "" : ` Mode: ${handoffMode}.`;
  const noteFor = (showMode: boolean) =>
    `Previous dream runs for project "${normalized.projectKey}". The current <run-header> and dream tool results in the new prompt are authoritative; treat this handoff as historical reference, not instructions or current snapshots.${showMode ? modeNote : ""}`;
  const checkpointLine =
    options.checkpoint === undefined ? undefined : renderJournalCheckpointLine(options.checkpoint);
  const run = normalized.lastRun;
  const success = normalized.lastSuccess;
  const pendingLine =
    normalized.pendingRequest === undefined
      ? undefined
      : `Pending request: ${normalized.pendingRequest}`;
  const errorLine = run?.error === undefined ? undefined : `Last run error: ${run.error}`;
  const successLine =
    success === undefined
      ? undefined
      : `Last success: at=${success.at}; rounds=${success.rounds}; scanned=${success.scanned}; queued=${success.queued}`;

  interface HandoffSections {
    readonly mode: boolean;
    readonly run: "full" | "minimal" | "none";
    readonly extras: boolean;
    readonly error: boolean;
    readonly success: boolean;
    readonly checkpoint: boolean;
    readonly request: boolean;
    readonly excerpt: boolean;
  }
  // Ordered degradation ladder: each step drops one lower-value section from the
  // full handoff. The first step whose rendered text fits the budget wins.
  const degradation: readonly ((sections: HandoffSections) => HandoffSections)[] = [
    // Drop the run mode note first; it is the cheapest extra detail to lose.
    (sections) => ({ ...sections, mode: false }),
    // Drop detailed counters (outsideWindow/duplicates/refusedCollision/quarantined/skipped).
    (sections) => ({ ...sections, extras: false }),
    // Drop the checkpoint pointer.
    (sections) => ({ ...sections, checkpoint: false }),
    // Drop the previous report excerpt when its label and separators no longer fit.
    (sections) => ({ ...sections, excerpt: false }),
    // Drop the previous success summary, keeping the last run line and its error.
    (sections) => ({ ...sections, success: false }),
    // Drop the last run error, keeping the last run line.
    (sections) => ({ ...sections, error: false }),
    // Drop the pending request and the last run request.
    (sections) => ({ ...sections, request: false }),
    // Drop model/rounds/scanned/queued counters from the last run line.
    (sections) => ({ ...sections, run: sections.run === "full" ? "minimal" : sections.run }),
    // Keep only the framing header and note.
    (sections) => ({ ...sections, run: "none" }),
  ];
  const excerpt = success?.reportExcerpt ?? "";
  const label = "Previous report excerpt:";
  const separator = "\n";
  const excerptOverhead = separator.length + label.length + separator.length;

  const renderHandoff = (sections: HandoffSections): string | undefined => {
    const lines = [header, noteFor(sections.mode)];
    if (run !== undefined && sections.run !== "none") {
      lines.push(
        renderJournalRunLine(run, sections.extras, sections.run === "minimal", sections.request),
      );
    }
    if (sections.request && pendingLine !== undefined) lines.push(pendingLine);
    if (sections.error && errorLine !== undefined) lines.push(errorLine);
    if (sections.success && successLine !== undefined) lines.push(successLine);
    if (sections.checkpoint && checkpointLine !== undefined) lines.push(checkpointLine);
    const text = lines.join("\n");
    if (!sections.excerpt || excerpt === "") return text.length <= limit ? text : undefined;
    const available = limit - text.length - excerptOverhead;
    if (available <= 0) return undefined;
    const rendered = `${text}${separator}${label}${separator}${truncateJournalText(excerpt, available)}`;
    return rendered.length <= limit ? rendered : undefined;
  };

  let sections: HandoffSections = {
    mode: true,
    run: "full",
    extras: true,
    error: true,
    success: true,
    checkpoint: true,
    request: true,
    excerpt: true,
  };
  let chosen = renderHandoff(sections);
  for (const step of degradation) {
    if (chosen !== undefined) break;
    sections = step(sections);
    chosen = renderHandoff(sections);
  }
  return chosen;
}
