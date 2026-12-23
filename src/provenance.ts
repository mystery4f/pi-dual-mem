/**
 * Provenance sidecar for memory entries: `<dataDir>/provenance-<host>.json` (version 1)
 * stores trust level and source per store-relative entry key. A missing or
 * damaged sidecar fails closed (entries resolve to capture); mutations use the
 * shared file lock and atomic replacement and are best-effort at memory write
 * paths.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readFile } from "node:fs/promises";
import { relative, sep } from "node:path";
import { atomicWrite } from "./file-lock.js";
import { hostScopedPath, listHostScopedFiles } from "./host-file.js";
import { withLock } from "./store.js";

export const PROVENANCE_VERSION = 1;
export const PROVENANCE_LEVELS = ["manual", "model", "capture"] as const;
export const PROVENANCE_SOURCES = [
  "upsert",
  "confirm",
  "curate-heuristic",
  "curate-model",
  "legacy",
] as const;

export type ProvenanceLevel = (typeof PROVENANCE_LEVELS)[number];
export type ProvenanceSource = (typeof PROVENANCE_SOURCES)[number];

export interface ProvenanceRecord {
  readonly level: ProvenanceLevel;
  readonly source: ProvenanceSource;
  readonly createdAt: string;
}

export interface ProvenanceReadState {
  readonly path: string;
  readonly ok: boolean;
  readonly records: Readonly<Record<string, ProvenanceRecord>>;
  readonly message?: string;
}

export interface ProvenanceWriteResult {
  readonly ok: boolean;
  readonly message?: string;
}

export interface ProvenanceTarget {
  readonly dir: string;
  readonly name: string;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function isLevel(value: unknown): value is ProvenanceLevel {
  return typeof value === "string" && (PROVENANCE_LEVELS as readonly string[]).includes(value);
}

function isSource(value: unknown): value is ProvenanceSource {
  return typeof value === "string" && (PROVENANCE_SOURCES as readonly string[]).includes(value);
}

function parseRecord(value: unknown): ProvenanceRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (
    !isLevel(record.level) ||
    !isSource(record.source) ||
    typeof record.createdAt !== "string" ||
    record.createdAt === ""
  ) {
    return undefined;
  }
  return {
    level: record.level,
    source: record.source,
    createdAt: record.createdAt,
  };
}

function parseProvenance(text: string): Record<string, ProvenanceRecord> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const file = parsed as Record<string, unknown>;
  if (
    file.version !== PROVENANCE_VERSION ||
    typeof file.entries !== "object" ||
    file.entries === null
  ) {
    return undefined;
  }
  const entries: Record<string, ProvenanceRecord> = {};
  for (const [key, value] of Object.entries(file.entries as Record<string, unknown>)) {
    const record = parseRecord(value);
    if (record === undefined) return undefined;
    entries[key] = record;
  }
  return entries;
}

/**
 * Store-relative key: entry directory relative to `dataDir`, then the entry
 * name, joined with `/` on every platform.
 */
export function provenanceKey(dataDir: string, entriesDir: string, name: string): string {
  const rel = relative(dataDir, entriesDir).split(sep).join("/").replaceAll("\\", "/");
  return rel === "" ? name : `${rel}/${name}`;
}

/** Resolve one entry's sidecar record; missing or failed sidecars yield undefined. */
export function resolveProvenance(
  state: ProvenanceReadState,
  dataDir: string,
  entriesDir: string,
  name: string,
): ProvenanceRecord | undefined {
  if (!state.ok) return undefined;
  return state.records[provenanceKey(dataDir, entriesDir, name)];
}

/** Runtime trust level: an unknown or missing record is treated as capture. */
export function provenanceLevel(
  state: ProvenanceReadState,
  dataDir: string,
  entriesDir: string,
  name: string,
): ProvenanceLevel {
  return resolveProvenance(state, dataDir, entriesDir, name)?.level ?? "capture";
}

/** Level for one entry when a sidecar was loaded; undefined when provenance is not configured. */
export function effectiveProvenance(
  state: ProvenanceReadState | undefined,
  keyFor: ((entriesDir: string, name: string) => string) | undefined,
  entriesDir: string,
  name: string,
): ProvenanceLevel | undefined {
  if (state === undefined || keyFor === undefined) return undefined;
  if (!state.ok) return "capture";
  return state.records[keyFor(entriesDir, name)]?.level ?? "capture";
}

/** Display label for an entry's trust level. */
export function provenanceLabel(level: ProvenanceLevel): string {
  return `[${level}]`;
}

/** Count entries by effective provenance; missing sidecar counts all entries as capture. */
export function provenanceCounts(
  levels: readonly ProvenanceLevel[],
): Record<ProvenanceLevel, number> {
  const counts: Record<ProvenanceLevel, number> = { manual: 0, model: 0, capture: 0 };
  for (const level of levels) counts[level] += 1;
  return counts;
}

async function writeAtomic(path: string, entries: Record<string, ProvenanceRecord>): Promise<void> {
  const sorted = Object.fromEntries(
    Object.entries(entries).sort(([left], [right]) => left.localeCompare(right)),
  );
  const body = `${JSON.stringify({ version: PROVENANCE_VERSION, entries: sorted }, null, 2)}\n`;
  await atomicWrite(path, body);
}

export class ProvenanceStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  get path(): string {
    return hostScopedPath(this.dataDir, "provenance", ".json");
  }

  keyFor(entriesDir: string, name: string): string {
    return provenanceKey(this.dataDir, entriesDir, name);
  }

  /** Read every host's sidecar and merge it; missing or damaged files fail closed. */
  async read(): Promise<ProvenanceReadState> {
    const files = await listHostScopedFiles(this.dataDir, "provenance", ".json");
    if (files.length === 0) {
      return {
        path: this.path,
        ok: false,
        records: {},
        message: `Provenance sidecar is missing at ${this.path}.`,
      };
    }
    const merged: Record<string, ProvenanceRecord> = {};
    for (const file of files) {
      let text: string;
      try {
        text = await readFile(file, "utf8");
      } catch (error) {
        const message =
          errorCode(error) === "ENOENT"
            ? `Provenance sidecar is missing at ${file}.`
            : `Cannot read the provenance sidecar at ${file}: ${error instanceof Error ? error.message : String(error)}`;
        return { path: this.path, ok: false, records: {}, message };
      }
      const records = parseProvenance(text);
      if (records === undefined) {
        return {
          path: this.path,
          ok: false,
          records: {},
          message: `Provenance sidecar is damaged at ${file}.`,
        };
      }
      for (const [key, record] of Object.entries(records)) {
        const current = merged[key];
        if (current === undefined || record.createdAt >= current.createdAt) merged[key] = record;
      }
    }
    if (Object.keys(merged).length === 0) {
      return {
        path: this.path,
        ok: false,
        records: {},
        message: `Provenance sidecar at ${this.path} contains no records.`,
      };
    }
    return { path: this.path, ok: true, records: merged };
  }

  private async loadForWrite(): Promise<
    | { readonly ok: true; readonly entries: Record<string, ProvenanceRecord> }
    | { readonly ok: false; readonly message: string }
  > {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { ok: true, entries: {} };
      return {
        ok: false,
        message: `Cannot read the provenance sidecar at ${this.path}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const entries = parseProvenance(text);
    if (entries === undefined) {
      return {
        ok: false,
        message: `Provenance sidecar is damaged at ${this.path}; reset it explicitly.`,
      };
    }
    return { ok: true, entries };
  }

  private async mutate(
    work: (entries: Record<string, ProvenanceRecord>, now: string) => boolean,
  ): Promise<ProvenanceWriteResult> {
    try {
      return await withLock(`${this.path}.lock`, async () => {
        const loaded = await this.loadForWrite();
        if (!loaded.ok) return loaded;
        const changed = work(loaded.entries, new Date().toISOString());
        if (!changed) return { ok: true };
        await writeAtomic(this.path, loaded.entries);
        return { ok: true };
      });
    } catch (error) {
      return {
        ok: false,
        message: `Cannot write the provenance sidecar at ${this.path}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /** Record one entry's level and source; never throws. */
  async record(
    target: ProvenanceTarget,
    level: ProvenanceLevel,
    source: ProvenanceSource,
  ): Promise<ProvenanceWriteResult> {
    return this.mutate((entries, now) => {
      const key = this.keyFor(target.dir, target.name);
      entries[key] = { level, source, createdAt: now };
      return true;
    });
  }

  /** Remove one entry's attribution; never throws. */
  async remove(target: ProvenanceTarget): Promise<ProvenanceWriteResult> {
    return this.mutate((entries) => {
      const key = this.keyFor(target.dir, target.name);
      if (!(key in entries)) return false;
      delete entries[key];
      return true;
    });
  }

  /** Move attribution with an entry, preserving level/source/createdAt; never throws. */
  async move(from: ProvenanceTarget, to: ProvenanceTarget): Promise<ProvenanceWriteResult> {
    const fromKey = this.keyFor(from.dir, from.name);
    const toKey = this.keyFor(to.dir, to.name);
    if (fromKey === toKey) return { ok: true };
    return this.mutate((entries) => {
      const source = entries[fromKey];
      let changed = false;
      if (source !== undefined) {
        entries[toKey] = source;
        changed = true;
      } else if (toKey in entries) {
        // The source has no known attribution: never leave a stale trusted record at the target.
        delete entries[toKey];
        changed = true;
      }
      if (fromKey in entries) {
        delete entries[fromKey];
        changed = true;
      }
      return changed;
    });
  }

  /** Rebuild the sidecar from entries as `manual` / `legacy`; repairs missing or damaged files. */
  async reset(targets: readonly ProvenanceTarget[]): Promise<ProvenanceWriteResult> {
    const now = new Date().toISOString();
    const entries: Record<string, ProvenanceRecord> = {};
    for (const target of targets) {
      entries[this.keyFor(target.dir, target.name)] = {
        level: "manual",
        source: "legacy",
        createdAt: now,
      };
    }
    try {
      await withLock(`${this.path}.lock`, async () => {
        await writeAtomic(this.path, entries);
      });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: `Cannot write the provenance sidecar at ${this.path}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}
