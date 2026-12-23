/**
 * Append-only change history for memory writes. Each successful tool write
 * appends one JSON line; `/dual-mem undo` reads the latest un-undone line and
 * appends an undo record rather than editing history.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { hostScopedPath, listHostScopedFiles } from "./host-file.js";
import type { MemoryCategory, MemoryScope } from "./memory.js";
import { withLock } from "./store.js";

export type ChangeOperation = "upsert" | "delete" | "move" | "undo";

export interface ChangeRecord {
  readonly id: string;
  readonly timestamp: string;
  /** "global" or "domain"; "project" marks a record written before v3. */
  readonly scope: MemoryScope;
  /** The domain when scope is "domain": "self" is omitted, shared domains carry their name. */
  readonly domain?: string;
  readonly operation: ChangeOperation;
  readonly oldContent: string | null;
  readonly newContent: string | null;
  readonly oldCategory: MemoryCategory | null;
  readonly newCategory: MemoryCategory | null;
  /** The entry name the change touched; absent on records made before v3. */
  readonly name?: string;
  /** Entry description before and after the change; null when the entry was absent. */
  readonly oldDescription?: string | null;
  readonly newDescription?: string | null;
  /** Destination scope when operation is "move". */
  readonly targetScope?: MemoryScope;
  /** Destination domain when operation is "move" and the target is a domain. */
  readonly targetDomain?: string;
  /** Original change id when operation is "undo". */
  readonly undoneId?: string;
  /** The entry directory this change was written to; absent on records made before it existed. */
  readonly storePath?: string;
  /** The second entry directory when operation is "move". */
  readonly targetStorePath?: string;
}

export type ChangeInput = Omit<ChangeRecord, "id" | "timestamp">;

/** Change-log scope and optional domain for a source library. */
export function changeOriginFor(location: string): { scope: MemoryScope; domain?: string } {
  if (location === "profile") return { scope: "profile" };
  if (location === "global") return { scope: "global" };
  if (location === "self") return { scope: "domain" };
  return { scope: "domain", domain: location };
}

/** Change-log destination fields for a move target library. */
export function changeTargetFor(location: string): {
  targetScope: MemoryScope;
  targetDomain?: string;
} {
  if (location === "profile") return { targetScope: "profile" };
  if (location === "global") return { targetScope: "global" };
  if (location === "self") return { targetScope: "domain" };
  return { targetScope: "domain", targetDomain: location };
}

/** Lock file serializing appends and snapshot rollbacks for one change log. */
export function changeLogLockPath(filePath: string): string {
  return `${resolve(filePath)}.lock`;
}
export class ChangeLog {
  filePath: string;

  constructor(dataDir: string) {
    this.filePath = hostScopedPath(dataDir, "changes", ".jsonl");
  }

  /** Re-point the log after settings are resolved or refreshed. */
  configure(dataDir: string): void {
    this.filePath = hostScopedPath(dataDir, "changes", ".jsonl");
  }

  async append(input: ChangeInput): Promise<ChangeRecord> {
    return withLock(changeLogLockPath(this.filePath), () => this.appendUnlocked(input));
  }

  /** Append without taking the change-log lock; the caller must hold changeLogLockPath. */
  async appendUnlocked(input: ChangeInput): Promise<ChangeRecord> {
    const record: ChangeRecord = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      ...input,
    };
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(record)}\n`, "utf8");
    return record;
  }

  async read(): Promise<ChangeRecord[]> {
    const paths = await listHostScopedFiles(dirname(this.filePath), "changes", ".jsonl");
    const byId = new Map<string, ChangeRecord>();
    for (const path of paths) {
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      for (const line of text.split("\n")) {
        if (line.trim() === "") continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isChangeRecord(parsed) && !byId.has(parsed.id)) byId.set(parsed.id, parsed);
        } catch {
          // A partially written or hand-edited line must not block the rest.
        }
      }
    }
    return [...byId.values()].sort((left, right) => left.timestamp.localeCompare(right.timestamp));
  }

  async recent(limit: number): Promise<ChangeRecord[]> {
    const records = await this.read();
    return records.slice(Math.max(0, records.length - limit));
  }
}

export function isChangeRecord(value: unknown): value is ChangeRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<ChangeRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.timestamp === "string" &&
    (record.scope === "global" ||
      record.scope === "domain" ||
      record.scope === "profile" ||
      record.scope === "project") &&
    (record.domain === undefined || typeof record.domain === "string") &&
    (record.operation === "upsert" ||
      record.operation === "delete" ||
      record.operation === "move" ||
      record.operation === "undo") &&
    (record.oldContent === null || typeof record.oldContent === "string") &&
    (record.newContent === null || typeof record.newContent === "string") &&
    (record.oldCategory === null || typeof record.oldCategory === "string") &&
    (record.newCategory === null || typeof record.newCategory === "string") &&
    (record.targetScope === undefined ||
      record.targetScope === "global" ||
      record.targetScope === "profile" ||
      record.targetScope === "domain" ||
      record.targetScope === "project") &&
    (record.targetDomain === undefined || typeof record.targetDomain === "string") &&
    (record.storePath === undefined || typeof record.storePath === "string") &&
    (record.targetStorePath === undefined || typeof record.targetStorePath === "string")
  );
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}
