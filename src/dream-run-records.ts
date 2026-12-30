/**
 * Dream run record files under `<dataDir>/dreams/runs/`: one JSON record per
 * terminal dream run. The daily call cap and `/dual-mem dream-stats` read the
 * same files, so the displayed numbers reconcile with the run directory.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DREAM_RUN_MODES, type DreamRunMode, parseDreamRunMode } from "./dream-mode.js";
import { atomicWrite } from "./file-lock.js";

export const DREAM_RUN_RECORD_VERSION = 1 as const;
export const DREAM_RUN_RECORDS_DIR = "runs";
export const DREAM_STATS_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1_000;

export type DreamRunRecordOutcome = "completed" | "failed" | "skipped";

/**
 * Measured work accumulated for one run across its attempts. `modelCalls`
 * sums assistant answers and `toolCalls` sums tool results read from the run's
 * own conversation entries after each attempt starts; `promptChars` and
 * `estimatedTokens` keep the largest prompt size seen across attempts. The
 * top-level record `modelCalls` keeps its daily-cap meaning (executor starts).
 * `estimatedTokens` applies the injection estimator to instructions plus prompt,
 * so it is a deterministic approximation, not a provider-reported token count.
 */
export interface DreamRunCost {
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly promptChars: number;
  readonly estimatedTokens: number;
}

export function zeroDreamRunCost(): DreamRunCost {
  return { modelCalls: 0, toolCalls: 0, promptChars: 0, estimatedTokens: 0 };
}

export interface DreamRunRecord {
  readonly version: 1;
  readonly at: string;
  readonly projectKey: string;
  readonly outcome: DreamRunRecordOutcome;
  /** Executor starts recorded for the daily call cap: 1 when the executor ran, 0 otherwise. */
  readonly modelCalls: number;
  /** Measured work inside this run; legacy records omit it. */
  readonly cost?: DreamRunCost;
  /** Model label used for the call; omitted when modelCalls is 0. */
  readonly model?: string;
  /** Skip reason when outcome is skipped. */
  readonly reason?: string;
  /** Error message when outcome is failed. */
  readonly error?: string;
  /** Candidates queued plus pending proposal bundles staged by this run. */
  readonly candidatesProduced?: number;
  readonly scanned?: number;
  readonly consumed?: number;
  /** Report file path; omitted when the run produced no candidates. */
  readonly reportPath?: string;
  readonly mode?: DreamRunMode;
}

export interface DreamModeRunStats {
  readonly runs: number;
  /** Non-skipped runs that carry a cost record. */
  readonly costRuns: number;
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly promptChars: number;
  readonly estimatedTokens: number;
}

export interface DreamRunStats {
  readonly runs: number;
  readonly modelCalls: number;
  readonly failures: number;
  readonly skipped: number;
  readonly candidatesProduced: number;
  readonly models: readonly string[];
  readonly modes: Readonly<Record<DreamRunMode, DreamModeRunStats>>;
}

export interface DreamStatsWindow {
  readonly days?: number;
  readonly since?: Date | string;
  readonly recordsDir?: string;
}

export function dreamRunRecordsDir(dataDir: string): string {
  return join(dataDir, "dreams", DREAM_RUN_RECORDS_DIR);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRecord(value: unknown): DreamRunRecord | undefined {
  if (!isRecord(value) || value.version !== DREAM_RUN_RECORD_VERSION) return undefined;
  if (typeof value.at !== "string" || value.at === "") return undefined;
  if (typeof value.projectKey !== "string" || value.projectKey === "") return undefined;
  if (value.outcome !== "completed" && value.outcome !== "failed" && value.outcome !== "skipped")
    return undefined;
  const modelCalls = value.modelCalls ?? 0;
  if (typeof modelCalls !== "number" || !Number.isInteger(modelCalls) || modelCalls < 0)
    return undefined;
  const optionalString = (key: string): string | undefined => {
    const raw = value[key];
    return typeof raw === "string" && raw !== "" ? raw : undefined;
  };
  const optionalNumber = (key: string): number | undefined => {
    const raw = value[key];
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
      ? Math.trunc(raw)
      : undefined;
  };
  const parseCost = (): DreamRunCost | undefined => {
    if (!isRecord(value.cost)) return undefined;
    const costField = (key: keyof DreamRunCost): number => {
      const raw = value.cost;
      if (!isRecord(raw)) return 0;
      const parsed = raw[key];
      return typeof parsed === "number" && Number.isFinite(parsed) && parsed >= 0
        ? Math.trunc(parsed)
        : 0;
    };
    return {
      modelCalls: costField("modelCalls"),
      toolCalls: costField("toolCalls"),
      promptChars: costField("promptChars"),
      estimatedTokens: costField("estimatedTokens"),
    };
  };
  const cost = parseCost();
  const model = optionalString("model");
  const reason = optionalString("reason");
  const error = optionalString("error");
  const candidatesProduced = optionalNumber("candidatesProduced");
  const scanned = optionalNumber("scanned");
  const consumed = optionalNumber("consumed");
  const reportPath = optionalString("reportPath");
  const mode = parseDreamRunMode(value.mode);
  return {
    version: DREAM_RUN_RECORD_VERSION,
    at: value.at,
    projectKey: value.projectKey,
    outcome: value.outcome,
    modelCalls,
    ...(cost === undefined ? {} : { cost }),
    ...(model === undefined ? {} : { model }),
    ...(reason === undefined ? {} : { reason }),
    ...(error === undefined ? {} : { error }),
    ...(candidatesProduced === undefined ? {} : { candidatesProduced }),
    ...(scanned === undefined ? {} : { scanned }),
    ...(consumed === undefined ? {} : { consumed }),
    ...(reportPath === undefined ? {} : { reportPath }),
    ...(mode === undefined ? {} : { mode }),
  };
}

/** Write one run record atomically; the filename carries its UTC timestamp and a short suffix. */
export async function writeDreamRunRecord(
  dataDir: string,
  record: Omit<DreamRunRecord, "version">,
): Promise<string> {
  const safeAt = record.at.replace(/[:.]/g, "-").replace(/[^A-Za-z0-9T_-]/g, "_") || "run";
  const path = join(dreamRunRecordsDir(dataDir), `${safeAt}-${randomUUID().slice(0, 8)}.json`);
  const full: DreamRunRecord = { version: DREAM_RUN_RECORD_VERSION, ...record };
  await atomicWrite(path, `${JSON.stringify(full, null, 2)}\n`);
  return path;
}

/** Read every valid run record file; missing directory reads as empty and bad files are ignored. */
export async function readDreamRunRecords(dataDir: string): Promise<DreamRunRecord[]> {
  const dir = dreamRunRecordsDir(dataDir);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const records: DreamRunRecord[] = [];
  for (const name of entries.sort()) {
    if (!name.endsWith(".json")) continue;
    let raw: string;
    try {
      raw = await readFile(join(dir, name), "utf8");
    } catch {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const record = parseRecord(parsed);
    if (record !== undefined) records.push(record);
  }
  records.sort((left, right) => left.at.localeCompare(right.at));
  return records;
}

/** Local calendar day key used for the per-project daily cap. */
export function localDayKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Model calls already made for one project on the local day of `now`. */
export function countDailyModelCalls(
  records: readonly DreamRunRecord[],
  projectKey: string,
  now: Date,
  mode: DreamRunMode = "full",
): number {
  const today = localDayKey(now);
  let calls = 0;
  for (const record of records) {
    if (record.projectKey !== projectKey) continue;
    if ((record.mode ?? "full") !== mode) continue;
    const at = Date.parse(record.at);
    if (!Number.isFinite(at)) continue;
    if (localDayKey(new Date(at)) !== today) continue;
    calls += record.modelCalls;
  }
  return calls;
}

function emptyModeStats(): {
  runs: number;
  costRuns: number;
  modelCalls: number;
  toolCalls: number;
  promptChars: number;
  estimatedTokens: number;
} {
  return { runs: 0, costRuns: 0, modelCalls: 0, toolCalls: 0, promptChars: 0, estimatedTokens: 0 };
}

/** Aggregate run records inside the time window; totals reconcile one-to-one with files. */
export function summarizeDreamRunRecords(
  records: readonly DreamRunRecord[],
  options: DreamStatsWindow = {},
): DreamRunStats {
  const sinceMs =
    options.since instanceof Date
      ? options.since.getTime()
      : options.since === undefined
        ? undefined
        : Date.parse(options.since);
  let runs = 0;
  let modelCalls = 0;
  let failures = 0;
  let skipped = 0;
  let candidatesProduced = 0;
  const models = new Set<string>();
  const modes: Record<DreamRunMode, ReturnType<typeof emptyModeStats>> = {
    full: emptyModeStats(),
    light: emptyModeStats(),
  };
  for (const record of records) {
    const at = Date.parse(record.at);
    if (sinceMs !== undefined && Number.isFinite(sinceMs)) {
      if (!Number.isFinite(at) || at < sinceMs) continue;
    }
    runs += 1;
    modelCalls += record.modelCalls;
    if (record.outcome === "failed") failures += 1;
    if (record.outcome === "skipped") skipped += 1;
    candidatesProduced += record.candidatesProduced ?? 0;
    if (record.modelCalls > 0 && record.model !== undefined) models.add(record.model);
    const modeStats = modes[record.mode ?? "full"];
    modeStats.runs += 1;
    if (record.outcome !== "skipped" && record.cost !== undefined) {
      modeStats.costRuns += 1;
      modeStats.modelCalls += record.cost.modelCalls;
      modeStats.toolCalls += record.cost.toolCalls;
      modeStats.promptChars += record.cost.promptChars;
      modeStats.estimatedTokens += record.cost.estimatedTokens;
    }
  }
  return {
    runs,
    modelCalls,
    failures,
    skipped,
    candidatesProduced,
    models: [...models].sort(),
    modes,
  };
}

/** Format the read-only `/dual-mem dream-stats` report. */
export function formatDreamStats(stats: DreamRunStats, options: DreamStatsWindow = {}): string {
  const days = options.days ?? DREAM_STATS_DAYS;
  const lines = [
    `Dream stats (last ${days} days)`,
    `- runs: ${stats.runs}`,
    `- executor starts: ${stats.modelCalls}`,
    `- failures: ${stats.failures}`,
    `- skipped: ${stats.skipped}`,
    `- candidates produced: ${stats.candidatesProduced}`,
    `- models: ${stats.models.length > 0 ? stats.models.join(", ") : "(none)"}`,
  ];
  lines.push("By mode:");
  for (const mode of DREAM_RUN_MODES) {
    const modeStats = stats.modes[mode];
    if (modeStats.costRuns === 0) {
      lines.push(`- ${mode}: runs ${modeStats.runs} · no cost records`);
      continue;
    }
    const average = (value: number): number => Math.round(value / modeStats.costRuns);
    const partial =
      modeStats.costRuns === modeStats.runs ? "" : ` (${modeStats.costRuns} with cost)`;
    lines.push(
      `- ${mode}: runs ${modeStats.runs}${partial} · avg model calls ${average(modeStats.modelCalls)} · avg tool calls ${average(modeStats.toolCalls)} · avg prompt chars ${average(modeStats.promptChars)} · avg estimated tokens ${average(modeStats.estimatedTokens)}`,
    );
  }
  if (options.recordsDir !== undefined) lines.push(`- run records: ${options.recordsDir}`);
  return lines.join("\n");
}

/** Start instant of the last `days` days ending at `now`. */
export function dreamStatsSince(now: Date, days = DREAM_STATS_DAYS): Date {
  return new Date(now.getTime() - days * DAY_MS);
}
