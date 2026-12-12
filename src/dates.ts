/**
 * Entry timestamps live in a sidecar file next to each `MEMORY.md`. Keeping
 * them out of the memory file preserves the one-line entry format and keeps
 * the memory capacity limit focused on injected content.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface EntryDates {
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type EntryDateMap = Readonly<Record<string, EntryDates>>;

export class EntryDateStore {
  readonly filePath: string;

  constructor(memoryFilePath: string) {
    this.filePath = `${memoryFilePath}.dates.json`;
  }

  async read(): Promise<Record<string, EntryDates>> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch {
      // A missing, unreadable or damaged sidecar must never block memory reads.
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) return {};
      const result: Record<string, EntryDates> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (isEntryDates(value)) result[key] = value;
      }
      return result;
    } catch {
      // A damaged sidecar must not make the memory entries unreadable.
      return {};
    }
  }

  async write(dates: EntryDateMap): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(dates, null, 2)}\n`, "utf8");
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw error;
    }
  }
}

export function entryDateKey(category: string, content: string): string {
  return `${category}\u0000${content}`;
}

function isEntryDates(value: unknown): value is EntryDates {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { createdAt?: unknown }).createdAt === "string" &&
    typeof (value as { updatedAt?: unknown }).updatedAt === "string"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
