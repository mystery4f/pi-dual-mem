/**
 * Sidecar usage counters for memory entries. Counters live outside entry files
 * and snapshots in `<dataDir>/usage-<host>.json`, guarded by the shared file lock and
 * written with an atomic rename. Counter writes are best-effort: lock conflicts,
 * write failures and a damaged file never block memory reads or writes.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, relative, sep } from "node:path";
import { atomicWrite } from "./file-lock.js";
import { hostScopedPath, listHostScopedFiles } from "./host-file.js";
import { withLock } from "./store.js";

export interface UsageEntry {
  readonly injections: number;
  readonly reads: number;
  readonly lists: number;
  readonly lastUsedAt?: string;
}

export interface UsageSummary {
  readonly path: string;
  readonly entries: Readonly<Record<string, UsageEntry>>;
}

export type UsageSidecarStatus = "ok" | "damaged" | "unreadable";

export interface UsageSidecarInspection {
  readonly path: string;
  readonly status: UsageSidecarStatus;
  readonly error?: string;
}

export interface UsageInspection {
  readonly path: string;
  /** Host-scoped and legacy usage files in sorted path order. */
  readonly files: readonly UsageSidecarInspection[];
}

export interface UsageEntryTarget {
  readonly dir: string;
  readonly name: string;
}

export interface UsageTracker {
  recordInjections(targets: readonly UsageEntryTarget[]): Promise<void>;
  recordRead(dir: string, name: string): Promise<void>;
  recordLists(dir: string, names: readonly string[]): Promise<void>;
  deleteEntry(dir: string, name: string): Promise<void>;
  moveEntry(fromDir: string, toDir: string, name: string): Promise<void>;
}

const ZERO: UsageEntry = { injections: 0, reads: 0, lists: 0 };

function emptyUsage(): UsageEntry {
  return { ...ZERO };
}

/** Store-relative key: entry directory relative to `dataDir`, then the entry name. */
export function usageKey(dataDir: string, entriesDir: string, name: string): string {
  const rel = relative(dataDir, entriesDir).split(sep).join("/").replaceAll("\\", "/");
  return rel === "" ? name : `${rel}/${name}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeEntry(value: unknown): UsageEntry | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const injections = record.injections;
  const reads = record.reads;
  const lists = record.lists;
  if (
    typeof injections !== "number" ||
    !Number.isInteger(injections) ||
    injections < 0 ||
    typeof reads !== "number" ||
    !Number.isInteger(reads) ||
    reads < 0 ||
    typeof lists !== "number" ||
    !Number.isInteger(lists) ||
    lists < 0
  ) {
    return undefined;
  }
  if (record.lastUsedAt !== undefined && typeof record.lastUsedAt !== "string") {
    return undefined;
  }
  return {
    injections,
    reads,
    lists,
    ...(record.lastUsedAt === undefined ? {} : { lastUsedAt: record.lastUsedAt }),
  };
}

function parseUsage(text: string): Record<string, UsageEntry> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const file = parsed as Record<string, unknown>;
  if (file.version !== 1 || typeof file.entries !== "object" || file.entries === null)
    return undefined;
  const entries: Record<string, UsageEntry> = {};
  for (const [key, value] of Object.entries(file.entries as Record<string, unknown>)) {
    const entry = normalizeEntry(value);
    if (entry === undefined) return undefined;
    entries[key] = entry;
  }
  return entries;
}

/** Add one host's counts into the merged map: counters sum, `lastUsedAt` keeps the latest. */
function mergeUsage(
  target: Record<string, UsageEntry>,
  incoming: Record<string, UsageEntry>,
): void {
  for (const [key, entry] of Object.entries(incoming)) {
    const current = target[key];
    if (current === undefined) {
      target[key] = { ...entry };
      continue;
    }
    const lastUsedAt = [current.lastUsedAt, entry.lastUsedAt]
      .filter((value): value is string => value !== undefined)
      .sort()
      .at(-1);
    target[key] = {
      injections: current.injections + entry.injections,
      reads: current.reads + entry.reads,
      lists: current.lists + entry.lists,
      ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    };
  }
}

export class UsageStore implements UsageTracker {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  get path(): string {
    return hostScopedPath(this.dataDir, "usage", ".json");
  }

  keyFor(entriesDir: string, name: string): string {
    return usageKey(this.dataDir, entriesDir, name);
  }

  private async readLocalCounts(): Promise<Record<string, UsageEntry>> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch {
      return {};
    }
    return parseUsage(text) ?? {};
  }

  private async readMergedCounts(): Promise<Record<string, UsageEntry>> {
    const entries: Record<string, UsageEntry> = {};
    const paths = await listHostScopedFiles(this.dataDir, "usage", ".json");
    for (const path of paths) {
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch {
        continue;
      }
      const parsed = parseUsage(text);
      if (parsed === undefined) continue;
      mergeUsage(entries, parsed);
    }
    return entries;
  }

  private async writeCounts(entries: Record<string, UsageEntry>): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const body = `${JSON.stringify({ version: 1, entries }, null, 2)}\n`;
    await atomicWrite(this.path, body);
  }

  private async mutate(
    work: (entries: Record<string, UsageEntry>, now: string) => boolean,
  ): Promise<void> {
    try {
      await withLock(`${this.path}.lock`, async () => {
        const entries = await this.readLocalCounts();
        if (!work(entries, new Date().toISOString())) return;
        await this.writeCounts(entries);
      });
    } catch {
      // Usage counters are observational: never fail a memory operation for them.
    }
  }

  private uniqueTargets(targets: readonly UsageEntryTarget[]): UsageEntryTarget[] {
    const seen = new Set<string>();
    const unique: UsageEntryTarget[] = [];
    for (const target of targets) {
      const key = this.keyFor(target.dir, target.name);
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(target);
    }
    return unique;
  }

  async recordInjections(targets: readonly UsageEntryTarget[]): Promise<void> {
    const unique = this.uniqueTargets(targets);
    if (unique.length === 0) return;
    await this.mutate((entries, now) => {
      for (const target of unique) {
        const key = this.keyFor(target.dir, target.name);
        const current = entries[key] ?? emptyUsage();
        entries[key] = {
          injections: current.injections + 1,
          reads: current.reads,
          lists: current.lists,
          lastUsedAt: now,
        };
      }
      return true;
    });
  }

  async recordRead(dir: string, name: string): Promise<void> {
    await this.mutate((entries, now) => {
      const key = this.keyFor(dir, name);
      const current = entries[key] ?? emptyUsage();
      entries[key] = {
        injections: current.injections,
        reads: current.reads + 1,
        lists: current.lists,
        lastUsedAt: now,
      };
      return true;
    });
  }

  async recordLists(dir: string, names: readonly string[]): Promise<void> {
    const unique = [...new Set(names)];
    if (unique.length === 0) return;
    await this.mutate((entries, now) => {
      for (const name of unique) {
        const key = this.keyFor(dir, name);
        const current = entries[key] ?? emptyUsage();
        entries[key] = {
          injections: current.injections,
          reads: current.reads,
          lists: current.lists + 1,
          lastUsedAt: now,
        };
      }
      return true;
    });
  }

  async deleteEntry(dir: string, name: string): Promise<void> {
    await this.mutate((entries) => {
      const key = this.keyFor(dir, name);
      if (!(key in entries)) return false;
      delete entries[key];
      return true;
    });
  }

  async moveEntry(fromDir: string, toDir: string, name: string): Promise<void> {
    await this.mutate((entries) => {
      const from = this.keyFor(fromDir, name);
      const to = this.keyFor(toDir, name);
      const source = entries[from];
      if (from === to || source === undefined) return false;
      entries[to] = source;
      delete entries[from];
      return true;
    });
  }

  async read(): Promise<UsageSummary> {
    return { path: this.path, entries: await this.readMergedCounts() };
  }

  /**
   * Read-only inspection of every host-scoped usage file. Missing files are
   * skipped; unreadable and malformed files are reported instead of ignored
   * so diagnostics can surface them without writing.
   */
  async inspect(): Promise<UsageInspection> {
    const files: UsageSidecarInspection[] = [];
    for (const path of await listHostScopedFiles(this.dataDir, "usage", ".json")) {
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        files.push({ path, status: "unreadable", error: readErrorMessage(error) });
        continue;
      }
      let valid = false;
      try {
        const parsed: unknown = JSON.parse(text);
        valid = isRecord(parsed) && parsed.version === 1 && isRecord(parsed.entries);
      } catch {
        valid = false;
      }
      files.push({ path, status: valid ? "ok" : "damaged" });
    }
    return { path: this.path, files };
  }

  async reset(): Promise<void> {
    await withLock(`${this.path}.lock`, async () => {
      for (const file of await listHostScopedFiles(this.dataDir, "usage", ".json")) {
        await rm(file, { force: true });
      }
    });
  }
}
