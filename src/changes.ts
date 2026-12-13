/**
 * Append-only change history for memory writes. Each successful tool write
 * appends one JSON line; `/dual-mem undo` reads the latest un-undone line and
 * appends an undo record rather than editing history.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { MemoryCategory, MemoryScope } from "./memory.js";

export type ChangeOperation = "upsert" | "delete" | "move" | "undo";

export interface ChangeRecord {
  readonly id: string;
  readonly timestamp: string;
  readonly scope: MemoryScope;
  readonly operation: ChangeOperation;
  readonly oldContent: string | null;
  readonly newContent: string | null;
  readonly oldCategory: MemoryCategory | null;
  readonly newCategory: MemoryCategory | null;
  /** Destination scope when operation is "move". */
  readonly targetScope?: MemoryScope;
  /** Original change id when operation is "undo". */
  readonly undoneId?: string;
  /** The memory file this change was written to; absent on records made before it existed. */
  readonly storePath?: string;
  /** The second memory file when operation is "move". */
  readonly targetStorePath?: string;
}

export type ChangeInput = Omit<ChangeRecord, "id" | "timestamp">;

export class ChangeLog {
  filePath: string;

  constructor(dataDir: string) {
    this.filePath = join(dataDir, "changes.jsonl");
  }

  /** Re-point the log after settings are resolved or refreshed. */
  configure(dataDir: string): void {
    this.filePath = join(dataDir, "changes.jsonl");
  }

  async append(input: ChangeInput): Promise<ChangeRecord> {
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
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    const records: ChangeRecord[] = [];
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (isChangeRecord(parsed)) records.push(parsed);
      } catch {
        // A partially written or hand-edited line must not block the rest.
      }
    }
    return records;
  }

  async recent(limit: number): Promise<ChangeRecord[]> {
    const records = await this.read();
    return records.slice(Math.max(0, records.length - limit));
  }
}

function isChangeRecord(value: unknown): value is ChangeRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<ChangeRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.timestamp === "string" &&
    (record.scope === "global" || record.scope === "project") &&
    (record.operation === "upsert" ||
      record.operation === "delete" ||
      record.operation === "move" ||
      record.operation === "undo") &&
    (record.oldContent === null || typeof record.oldContent === "string") &&
    (record.newContent === null || typeof record.newContent === "string") &&
    (record.oldCategory === null || typeof record.oldCategory === "string") &&
    (record.newCategory === null || typeof record.newCategory === "string") &&
    (record.storePath === undefined || typeof record.storePath === "string") &&
    (record.targetStorePath === undefined || typeof record.targetStorePath === "string")
  );
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}
