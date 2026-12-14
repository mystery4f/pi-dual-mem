/**
 * One `MEMORY.md` store: parse, capacity-check, back up, lock and atomically
 * replace. A store never rewrites lines it did not touch, so a hand-edited file
 * keeps its blank lines and any invalid lines the user is still fixing.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomBytes } from "node:crypto";
import { copyFile, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { EntryDateStore, entryDateKey } from "./dates.js";
import {
  foldToSingleLine,
  formatEntry,
  type InvalidMemoryLine,
  type MemoryCategory,
  type MemoryEntry,
  normalizeLineEndings,
  type ParsedMemory,
  parseMemory,
  stripBom,
} from "./memory.js";
export const ENTRY_CONTENT_LIMIT = 500;
export const LOCK_WAIT_MS = 2_000;
export const LOCK_STALE_MS = 10_000;

export type MemoryFailureCode =
  | "E_CAPACITY"
  | "E_AMBIGUOUS"
  | "E_NO_MATCH"
  | "E_INVALID"
  | "E_MEMORY_UNAVAILABLE"
  | "E_LOCK_TIMEOUT";

export interface MemoryFailure {
  readonly ok: false;
  readonly code: MemoryFailureCode;
  readonly message: string;
  /** 1-based numbered full candidate list, rendered as `1. - [category] content`. */
  readonly candidates?: string[];
  readonly usage?: number;
  readonly charLimit?: number;
}

export type MemoryResult<T> = { readonly ok: true; readonly value: T } | MemoryFailure;

export interface MemoryReadState {
  readonly entries: MemoryEntry[];
  readonly invalid: InvalidMemoryLine[];
  readonly usage: number;
  readonly charLimit: number;
  readonly path: string;
  readonly backupPath: string;
  readonly datesPath: string;
}

export interface UpsertInput {
  readonly category: MemoryCategory;
  readonly content: string;
  readonly replaces?: string;
  /** Internal move/import handoff; normal tool writes leave these undefined. */
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface UpsertOutcome {
  readonly action: "added" | "replaced" | "unchanged";
  readonly entry: Pick<MemoryEntry, "category" | "content">;
  readonly previous?: Pick<MemoryEntry, "category" | "content">;
  readonly usage: number;
  readonly charLimit: number;
}

export interface DeleteOutcome {
  readonly deleted: Pick<MemoryEntry, "category" | "content">;
  readonly usage: number;
  readonly charLimit: number;
}

export interface StoreOptions {
  readonly filePath: string;
  readonly charLimit: number;
}

export class MemoryStore {
  filePath: string;
  charLimit: number;
  backupPath: string;
  datesPath: string;
  private dateStore: EntryDateStore;

  constructor(options: StoreOptions) {
    this.filePath = options.filePath;
    this.charLimit = options.charLimit;
    this.backupPath = `${options.filePath}.bak`;
    this.datesPath = `${options.filePath}.dates.json`;
    this.dateStore = new EntryDateStore(options.filePath);
  }

  /** Re-point this store when settings are resolved after extension loading. */
  configure(filePath: string, charLimit: number): void {
    this.filePath = filePath;
    this.charLimit = charLimit;
    this.backupPath = `${filePath}.bak`;
    this.datesPath = `${filePath}.dates.json`;
    this.dateStore = new EntryDateStore(filePath);
  }

  async read(): Promise<MemoryReadState> {
    const text = await this.readText();
    const parsed = parseMemory(text);
    const dates = await this.dateStore.read();
    const entries = parsed.entries.map((entry) => {
      const stored = dates[entryDateKey(entry.category, entry.content)];
      return stored === undefined ? entry : { ...entry, ...stored };
    });
    return this.stateFromParsed(parsed, entries);
  }

  async upsert(input: UpsertInput): Promise<MemoryResult<UpsertOutcome>> {
    return withLock(`${this.filePath}.lock`, () => this.upsertLocked(input));
  }

  private async upsertLocked(input: UpsertInput): Promise<MemoryResult<UpsertOutcome>> {
    const content = foldToSingleLine(input.content).trim();
    if (content === "") return failure("E_INVALID", "Content must not be empty.");
    if (content.length > ENTRY_CONTENT_LIMIT) {
      return failure(
        "E_INVALID",
        `Content is ${content.length} characters; the limit is ${ENTRY_CONTENT_LIMIT} per entry. Split it into shorter entries.`,
      );
    }
    const replaces = input.replaces?.trim();
    if (input.replaces !== undefined && replaces === "") {
      return failure("E_INVALID", "The replaces value must not be empty.");
    }

    const text = await this.readText();
    const parsed = parseMemory(text);
    const lines = bodyLines(parsed.text);
    const now = new Date().toISOString();
    const dates = { ...(await this.dateStore.read()) };
    let action: UpsertOutcome["action"] = "added";
    let entry: Pick<MemoryEntry, "category" | "content"> = {
      category: input.category,
      content,
    };
    let previous: Pick<MemoryEntry, "category" | "content"> | undefined;
    let datesChanged = false;

    if (replaces !== undefined) {
      const matches = parsed.entries.filter((candidate) => candidate.content.includes(replaces));
      if (matches.length === 0) {
        return {
          ...failure(
            "E_NO_MATCH",
            `No entry contains "${replaces}". The file is unchanged. Pick one of the candidates below.`,
          ),
          candidates: numberedCandidates(parsed.entries),
        };
      }
      if (matches.length > 1) {
        return {
          ...failure(
            "E_AMBIGUOUS",
            `"${replaces}" matches ${matches.length} entries. The file is unchanged. Use a more distinctive phrase from one candidate.`,
          ),
          candidates: numberedCandidates(matches),
        };
      }
      const target = matches[0];
      if (target === undefined)
        return failure("E_INVALID", "No entry contains the replacement query.");
      previous = { category: target.category, content: target.content };
      lines[target.line - 1] = formatEntry({ category: input.category, content });
      action =
        target.category === input.category && target.content === content ? "unchanged" : "replaced";
      entry = { category: input.category, content };
      if (action !== "unchanged") {
        const oldKey = entryDateKey(target.category, target.content);
        const newKey = entryDateKey(input.category, content);
        const existing = dates[oldKey];
        if (oldKey !== newKey) delete dates[oldKey];
        dates[newKey] = {
          createdAt: input.createdAt ?? existing?.createdAt ?? now,
          updatedAt: input.updatedAt ?? now,
        };
        datesChanged = true;
      }
    } else {
      const duplicate = parsed.entries.find(
        (candidate) => candidate.category === input.category && candidate.content === content,
      );
      if (duplicate) {
        return {
          ok: true,
          value: {
            action: "unchanged",
            entry: { category: duplicate.category, content: duplicate.content },
            usage: parsed.text.length,
            charLimit: this.charLimit,
          },
        };
      }
      lines.push(formatEntry({ category: input.category, content }));
      dates[entryDateKey(input.category, content)] = {
        createdAt: input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      datesChanged = true;
    }

    const nextText = joinBodyLines(lines);
    const capacity = this.checkCapacity(nextText, parsed.text.length, parsed.entries);
    if (capacity) return capacity;
    if (action === "unchanged") {
      return {
        ok: true,
        value: { action, entry, previous, usage: nextText.length, charLimit: this.charLimit },
      };
    }
    await this.persistLocked(nextText);
    if (datesChanged) {
      try {
        await this.dateStore.write(dates);
      } catch {
        // Date metadata is best effort; the memory entry itself was saved.
      }
    }
    return {
      ok: true,
      value: { action, entry, previous, usage: nextText.length, charLimit: this.charLimit },
    };
  }

  async delete(query: string): Promise<MemoryResult<DeleteOutcome>> {
    return withLock(`${this.filePath}.lock`, () => this.deleteLocked(query));
  }

  private async deleteLocked(query: string): Promise<MemoryResult<DeleteOutcome>> {
    const needle = query.trim();
    if (needle === "") return failure("E_INVALID", "The query must not be empty.");
    const text = await this.readText();
    const parsed = parseMemory(text);
    const matches = parsed.entries.filter((candidate) => candidate.content.includes(needle));
    if (matches.length === 0) {
      return {
        ...failure(
          "E_NO_MATCH",
          `No entry contains "${needle}". The file is unchanged. Pick one of the candidates below.`,
        ),
        candidates: numberedCandidates(parsed.entries),
      };
    }
    if (matches.length > 1) {
      return {
        ...failure(
          "E_AMBIGUOUS",
          `"${needle}" matches ${matches.length} entries. The file is unchanged. Use a more distinctive phrase from one candidate.`,
        ),
        candidates: numberedCandidates(matches),
      };
    }
    const target = matches[0];
    if (target === undefined) return failure("E_INVALID", "No entry contains the query.");
    const lines = bodyLines(parsed.text);
    lines.splice(target.line - 1, 1);
    const nextText = joinBodyLines(lines);
    const dates = { ...(await this.dateStore.read()) };
    delete dates[entryDateKey(target.category, target.content)];
    await this.persistLocked(nextText);
    try {
      await this.dateStore.write(dates);
    } catch {
      // Date metadata is best effort; the memory entry itself was deleted.
    }
    return {
      ok: true,
      value: {
        deleted: { category: target.category, content: target.content },
        usage: nextText.length,
        charLimit: this.charLimit,
      },
    };
  }

  private stateFromParsed(parsed: ParsedMemory, entries: readonly MemoryEntry[]): MemoryReadState {
    return {
      entries: [...entries],
      invalid: parsed.invalid,
      usage: parsed.text.length,
      charLimit: this.charLimit,
      path: this.filePath,
      backupPath: this.backupPath,
      datesPath: this.datesPath,
    };
  }

  private checkCapacity(
    nextText: string,
    currentUsage: number,
    entries: readonly MemoryEntry[],
  ): MemoryFailure | undefined {
    if (nextText.length <= this.charLimit) return undefined;
    return {
      ...failure(
        "E_CAPACITY",
        `Memory not saved: this entry would use ${nextText.length} characters, over the ${this.charLimit}-character limit (currently ${currentUsage}). The memory file is unchanged.`,
      ),
      usage: nextText.length,
      charLimit: this.charLimit,
      candidates: numberedCandidates(entries),
    };
  }

  private async readText(): Promise<string> {
    let buffer: Buffer;
    try {
      buffer = await readFile(this.filePath);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return "";
      throw new MemoryUnavailableError(this.filePath, error);
    }
    if (isUtf16(buffer)) {
      throw new MemoryUnavailableError(
        this.filePath,
        undefined,
        `The memory file at ${this.filePath} is UTF-16 encoded. Convert it to UTF-8 without BOM, then try again.`,
      );
    }
    return normalizeLineEndings(stripBom(buffer.toString("utf8")));
  }

  private async persistLocked(text: string): Promise<void> {
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
    } catch (error) {
      throw new MemoryUnavailableError(this.filePath, error);
    }
    await this.backupExisting();
    const temporaryPath = `${this.filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temporaryPath, text, "utf8");
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw new MemoryUnavailableError(this.filePath, error);
    }
  }

  private async backupExisting(): Promise<void> {
    let existing = true;
    try {
      await stat(this.filePath);
    } catch (error) {
      if (errorCode(error) === "ENOENT") existing = false;
      else throw new MemoryUnavailableError(this.filePath, error);
    }
    if (!existing) return;
    try {
      await copyFile(this.filePath, this.backupPath);
    } catch (error) {
      throw new MemoryUnavailableError(
        this.filePath,
        error,
        `Could not create the backup at ${this.backupPath}; the memory file was not written.`,
      );
    }
  }
}

export class MemoryUnavailableError extends Error {
  readonly code = "E_MEMORY_UNAVAILABLE" as const;
  readonly path: string;

  constructor(path: string, cause?: unknown, message?: string) {
    super(
      message ??
        `E_MEMORY_UNAVAILABLE: cannot read or write the memory file at ${path}. Check that the directory exists and is writable.`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "MemoryUnavailableError";
    this.path = path;
  }
}

export class MemoryLockTimeoutError extends Error {
  readonly code = "E_LOCK_TIMEOUT" as const;

  constructor(path: string) {
    super(`Another session is writing the memory file at ${path}. Nothing was changed; try again.`);
    this.name = "MemoryLockTimeoutError";
  }
}

export function failure(code: MemoryFailureCode, message: string): MemoryFailure {
  return { ok: false, code, message };
}

export function numberedCandidates(entries: readonly MemoryEntry[]): string[] {
  return entries.map((entry, index) => `${index + 1}. ${formatEntry(entry)}`);
}

/** The file body split into lines, without the trailing empty line a final newline creates. */
function bodyLines(text: string): string[] {
  if (text === "") return [];
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  return body.split("\n");
}

function joinBodyLines(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

function isUtf16(buffer: Buffer): boolean {
  if (buffer.length < 2) return false;
  const first = buffer[0];
  const second = buffer[1];
  return (first === 0xff && second === 0xfe) || (first === 0xfe && second === 0xff);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

export async function withLock<T>(lockPath: string, work: () => Promise<T>): Promise<T> {
  try {
    await mkdir(dirname(lockPath), { recursive: true });
  } catch (error) {
    throw new MemoryUnavailableError(lockPath, error);
  }
  const lockPathOwned = lockPath;
  const deadline = Date.now() + LOCK_WAIT_MS;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  while (handle === undefined) {
    try {
      handle = await open(lockPath, "wx");
      await handle.writeFile(`${process.pid}\n${Date.now()}\n`, "utf8");
    } catch (error) {
      if (handle !== undefined) {
        await handle.close().catch(() => {});
        await rm(lockPath, { force: true }).catch(() => {});
        handle = undefined;
      }
      if (errorCode(error) !== "EEXIST") {
        throw new MemoryUnavailableError(lockPathOwned, error);
      }
      const lockStat = await stat(lockPath).catch(() => undefined);
      if (lockStat && Date.now() - lockStat.mtimeMs > LOCK_STALE_MS) {
        await rm(lockPath, { force: true }).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) throw new MemoryLockTimeoutError(lockPathOwned);
      await sleep(50);
    }
  }
  try {
    return await work();
  } finally {
    await handle.close().catch(() => {});
    await rm(lockPath, { force: true }).catch(() => {});
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
