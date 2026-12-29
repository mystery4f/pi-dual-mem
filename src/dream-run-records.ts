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
import { type DreamRunMode, parseDreamRunMode } from "./dream-mode.js";
import { atomicWrite } from "./file-lock.js";

export const DREAM_RUN_RECORD_VERSION = 1 as const;
export const DREAM_RUN_RECORDS_DIR = "runs";
export const DREAM_STATS_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1_000;

export type DreamRunRecordOutcome = "completed" | "failed" | "skipped";

export interface DreamRunRecord {
  readonly version: 1;
  readonly at: string;
  readonly projectKey: string;
  readonly outcome: DreamRunRecordOutcome;
  /** Model calls made by this run: 1 when the executor ran, 0 otherwise. */
  readonly modelCalls: number;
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
  readonly reportPath?: string;
  readonly mode?: DreamRunMode;
}

export interface DreamRunStats {
  readonly runs: number;
  readonly modelCalls: number;
  readonly failures: number;
  readonly skipped: number;
  readonly candidatesProduced: number;
  readonly models: readonly string[];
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
  }
  return {
    runs,
    modelCalls,
    failures,
    skipped,
    candidatesProduced,
    models: [...models].sort(),
  };
}

/** Format the read-only `/dual-mem dream-stats` report. */
export function formatDreamStats(stats: DreamRunStats, options: DreamStatsWindow = {}): string {
  const days = options.days ?? DREAM_STATS_DAYS;
  const lines = [
    `Dream stats (last ${days} days)`,
    `- runs: ${stats.runs}`,
    `- model calls: ${stats.modelCalls}`,
    `- failures: ${stats.failures}`,
    `- skipped: ${stats.skipped}`,
    `- candidates produced: ${stats.candidatesProduced}`,
    `- models: ${stats.models.length > 0 ? stats.models.join(", ") : "(none)"}`,
  ];
  if (options.recordsDir !== undefined) lines.push(`- run records: ${options.recordsDir}`);
  return lines.join("\n");
}

/** Start instant of the last `days` days ending at `now`. */
export function dreamStatsSince(now: Date, days = DREAM_STATS_DAYS): Date {
  return new Date(now.getTime() - days * DAY_MS);
}
