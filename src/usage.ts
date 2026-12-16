/**
 * Sidecar usage counters for memory entries. Counters live outside entry files
 * and snapshots in `<dataDir>/usage.json`, guarded by the shared file lock and
 * written with an atomic rename. Counter writes are best-effort: lock conflicts,
 * write failures and a damaged file never block memory reads or writes.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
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

export class UsageStore implements UsageTracker {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  get path(): string {
    return join(this.dataDir, "usage.json");
  }

  keyFor(entriesDir: string, name: string): string {
    return usageKey(this.dataDir, entriesDir, name);
  }

  private async readCounts(): Promise<Record<string, UsageEntry>> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch {
      return {};
    }
    return parseUsage(text) ?? {};
  }

  private async writeCounts(entries: Record<string, UsageEntry>): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const body = `${JSON.stringify({ version: 1, entries }, null, 2)}\n`;
    const temp = `${this.path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await writeFile(temp, body, "utf8");
      await rename(temp, this.path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  private async mutate(
    work: (entries: Record<string, UsageEntry>, now: string) => boolean,
  ): Promise<void> {
    try {
      await withLock(`${this.path}.lock`, async () => {
        const entries = await this.readCounts();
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
    return { path: this.path, entries: await this.readCounts() };
  }

  async reset(): Promise<void> {
    await withLock(`${this.path}.lock`, async () => {
      await rm(this.path, { force: true });
    });
  }
}
