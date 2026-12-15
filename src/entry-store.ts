/**
 * One entry library: the `entries/` directory of a store (global, self or
 * shared domain). Reads every `entries/<slug>.md`, derives the index, and
 * writes single entry files under one lock per library with a `.bak` next to
 * each file it rewrites (ADR-0016). Capacity is enforced per entry (name,
 * body, description), never per library.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { DEFAULT_INDEX_CHAR_LIMIT } from "./config.js";
import { findUnsafeContent } from "./content-safety.js";
import {
  DEFAULT_DESCRIPTION_LIMIT,
  ENTRY_NAME_LIMIT,
  type EntryRecord,
  type InvalidEntryFile,
  indexDetail,
  indexLine,
  parseEntryFile,
  serializeEntryFile,
  slugForName,
  trimTrailingBreaks,
} from "./entry-file.js";
import { isMemoryCategory, type MemoryCategory } from "./memory.js";
import { entryMatchesSubstring } from "./search.js";
import { failure, type MemoryResult, MemoryUnavailableError, withLock } from "./store.js";

export interface EntryStoreOptions {
  /** Absolute path of the `entries/` directory. */
  readonly dir: string;
  /**
   * Absolute directory for `<slug>.md.bak` copies. Backups stay out of the
   * data directory so it only holds current entries; default is the entry's
   * own directory (tests that do not care where the copy lands).
   */
  readonly backupDir?: string;
  readonly bodyLimit: number;
  readonly descriptionLimit: number;
  /** Budget for the derived index; a write may not push it past this. */
  readonly indexLimit?: number;
}

export interface EntryReadState {
  /** Entries in injection order: category order, then creation time, then name. */
  readonly entries: EntryRecord[];
  readonly invalid: InvalidEntryFile[];
  /** Total characters the derived index would inject. */
  readonly indexUsage: number;
  readonly path: string;
}

export interface EntryUpsertInput {
  readonly name: string;
  readonly description?: string;
  readonly type: MemoryCategory;
  readonly body: string;
  /** Move/import handoff; a normal write stamps both fields itself. */
  readonly createdAt?: string;
  readonly modifiedAt?: string;
}

export interface EntryUpsertOutcome {
  readonly action: "added" | "replaced" | "unchanged";
  readonly entry: EntryRecord;
  readonly previous?: EntryRecord;
  readonly indexUsage: number;
  readonly file: string;
}

export interface EntryDeleteOutcome {
  readonly deleted: EntryRecord;
  readonly indexUsage: number;
}

export class EntryStore {
  readonly dir: string;
  private readonly backupDir: string | undefined;
  private readonly bodyLimit: number;
  private readonly descriptionLimit: number;
  readonly indexLimit: number;

  constructor(options: EntryStoreOptions) {
    this.dir = options.dir;
    this.backupDir = options.backupDir;
    this.bodyLimit = options.bodyLimit;
    this.descriptionLimit = options.descriptionLimit;
    this.indexLimit = options.indexLimit ?? DEFAULT_INDEX_CHAR_LIMIT;
  }

  async read(): Promise<EntryReadState> {
    const { entries, invalid } = await this.readAll();
    const sorted = sortEntryRecords(entries);
    return {
      entries: sorted,
      invalid,
      indexUsage: renderEntryIndexBlock(sorted, this.descriptionLimit).length,
      path: this.dir,
    };
  }

  async upsert(input: EntryUpsertInput): Promise<MemoryResult<EntryUpsertOutcome>> {
    return withLock(`${this.dir}.lock`, () => this.upsertLocked(input));
  }

  async delete(query: string): Promise<MemoryResult<EntryDeleteOutcome>> {
    return withLock(`${this.dir}.lock`, () => this.deleteLocked(query));
  }

  private async upsertLocked(input: EntryUpsertInput): Promise<MemoryResult<EntryUpsertOutcome>> {
    const name = trimTrailingBreaks(foldSingleLine(input.name));
    const description =
      input.description === undefined ? undefined : foldSingleLine(input.description);
    const body = input.body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (name === "") return failure("E_INVALID", "The entry name must not be empty.");
    if (name.length > ENTRY_NAME_LIMIT) {
      return failure(
        "E_INVALID",
        `The entry name is ${name.length} characters; the limit is ${ENTRY_NAME_LIMIT}. Shorten the name.`,
      );
    }
    if (body === "") return failure("E_INVALID", "The entry body must not be empty.");
    if (body.length > this.bodyLimit) {
      return failure(
        "E_INVALID",
        `The entry body is ${body.length} characters; the limit is ${this.bodyLimit}. Write the overflow into repository docs instead.`,
      );
    }
    if (description !== undefined && description === "") {
      return failure(
        "E_INVALID",
        "The description must not be empty; omit it to derive one from the body.",
      );
    }
    if (description !== undefined && description.length > this.descriptionLimit) {
      return failure(
        "E_INVALID",
        `The description is ${description.length} characters; the limit is ${this.descriptionLimit}.`,
      );
    }
    const unsafeFields: readonly (readonly [string, string | undefined])[] = [
      ["name", name],
      ["description", description],
      ["body", body],
    ];
    for (const [field, text] of unsafeFields) {
      if (text === undefined) continue;
      const unsafe = findUnsafeContent(field, text);
      if (unsafe !== undefined) return failure("E_INVALID", unsafe);
    }
    if (!isMemoryCategory(input.type)) {
      return failure("E_INVALID", `Unknown entry type "${input.type}".`);
    }

    const { entries } = await this.readAll();
    const existing = entries.find((candidate) => candidate.name === name);
    const now = new Date().toISOString();
    const record: EntryRecord = {
      name,
      description,
      type: input.type,
      createdAt: input.createdAt ?? existing?.createdAt ?? now,
      modifiedAt: input.modifiedAt ?? now,
      body,
    };

    const unchanged =
      existing !== undefined &&
      existing.type === record.type &&
      existing.body === record.body &&
      existing.description === record.description;
    if (unchanged && existing) {
      const state = await this.read();
      return {
        ok: true,
        value: {
          action: "unchanged",
          entry: existing,
          indexUsage: state.indexUsage,
          file: existing.file,
        },
      };
    }

    const projected = renderEntryIndexBlock(
      sortEntryRecords([...entries.filter((candidate) => candidate.name !== name), record]),
      this.descriptionLimit,
    ).length;
    const current = renderEntryIndexBlock(sortEntryRecords(entries), this.descriptionLimit).length;
    if (projected > this.indexLimit && projected > current) {
      return failure(
        "E_CAPACITY",
        `The index would reach ${projected} characters and pass its ${this.indexLimit}-character budget. Merge or delete entries first; /dual-mem audit lists candidates.`,
      );
    }

    let file: string;
    if (existing) {
      file = existing.file;
      await backupFile(file, this.backupDir);
    } else {
      file = await this.freeSlugPath(slugForName(name));
    }
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(file, serializeEntryFile(record), "utf8");
    } catch (error) {
      throw new MemoryUnavailableError(file, error);
    }
    const state = await this.read();
    return {
      ok: true,
      value: {
        action: existing ? "replaced" : "added",
        entry: record,
        previous: existing,
        indexUsage: state.indexUsage,
        file,
      },
    };
  }

  private async deleteLocked(query: string): Promise<MemoryResult<EntryDeleteOutcome>> {
    const needle = query.trim();
    if (needle === "") return failure("E_INVALID", "The query must not be empty.");
    const { entries } = await this.readAll();
    const exact = entries.filter((candidate) => candidate.name === needle);
    const matches =
      exact.length > 0
        ? exact
        : entries.filter((candidate) => entryMatchesSubstring(candidate, needle));
    if (matches.length === 0) {
      return {
        ...failure("E_NO_MATCH", `No entry matches "${needle}". The library is unchanged.`),
        candidates: entries.map(
          (entry, index) => `${index + 1}. ${indexLine(entry, this.descriptionLimit)}`,
        ),
      };
    }
    if (matches.length > 1) {
      return {
        ...failure(
          "E_AMBIGUOUS",
          `"${needle}" matches ${matches.length} entries. The library is unchanged. Use the exact entry name.`,
        ),
        candidates: matches.map(
          (entry, index) => `${index + 1}. ${indexLine(entry, this.descriptionLimit)}`,
        ),
      };
    }
    const target = matches[0];
    if (!target) return failure("E_INVALID", "No entry matches the query.");
    await backupFile(target.file, this.backupDir);
    try {
      await rm(target.file, { force: true });
    } catch (error) {
      throw new MemoryUnavailableError(target.file, error);
    }
    const state = await this.read();
    return { ok: true, value: { deleted: target, indexUsage: state.indexUsage } };
  }

  private async readAll(): Promise<{
    entries: (EntryRecord & { file: string })[];
    invalid: InvalidEntryFile[];
  }> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { entries: [], invalid: [] };
      throw new MemoryUnavailableError(this.dir, error);
    }
    const entries: (EntryRecord & { file: string })[] = [];
    const invalid: InvalidEntryFile[] = [];
    for (const name of names.filter(
      (candidate) => candidate.endsWith(".md") && !candidate.endsWith(".md.bak"),
    )) {
      const file = join(this.dir, name);
      let raw: string;
      try {
        raw = await readFile(file, "utf8");
      } catch (error) {
        throw new MemoryUnavailableError(file, error);
      }
      const parsed = parseEntryFile(raw, file);
      if ("invalid" in parsed) {
        invalid.push(parsed.invalid);
        continue;
      }
      entries.push({ ...parsed.entry, file });
    }
    return { entries, invalid };
  }

  /** `slug.md`, or `slug-2.md`, `-3.md`, ... when the slug is already taken. */
  private async freeSlugPath(slug: string): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      const candidate = attempt === 1 ? `${slug}.md` : `${slug}-${attempt}.md`;
      const file = join(this.dir, candidate);
      const taken = await stat(file).then(
        () => true,
        (error: unknown) => errorCode(error) !== "ENOENT",
      );
      if (!taken) return file;
    }
  }
}

function foldSingleLine(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, " ").trim();
}

/** Entries in injection order: category order first, then creation, then name. */
export function sortEntryRecords<T extends EntryRecord>(entries: readonly T[]): T[] {
  const order = new Map(
    (["preference", "architecture", "decision", "convention", "gotcha", "workflow"] as const).map(
      (category, index) => [category, index],
    ),
  );
  return [...entries].sort((left, right) => {
    const categoryOrder = (order.get(left.type) ?? 6) - (order.get(right.type) ?? 6);
    if (categoryOrder !== 0) return categoryOrder;
    const created = compare(left.createdAt ?? "", right.createdAt ?? "");
    if (created !== 0) return created;
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  });
}

/**
 * The index block injection sends: entries grouped under a `type:` heading,
 * one group per category in the fixed order, a blank line between groups so a
 * markdown renderer keeps each heading out of the preceding list. This string
 * is also the index char budget, so injected size and the limit cannot drift.
 */
export function renderEntryIndexBlock(
  entries: readonly EntryRecord[],
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
): string {
  const groups = new Map<string, string[]>();
  for (const entry of sortEntryRecords(entries)) {
    const lines = groups.get(entry.type) ?? [];
    lines.push(`- ${indexDetail(entry, descriptionLimit)}`);
    groups.set(entry.type, lines);
  }
  return [...groups].map(([type, lines]) => [`${type}:`, ...lines].join("\n")).join("\n\n");
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The backup tree that mirrors a data directory: `<dataDir>-bak`. Backups are
 * kept out of `dataDir` so the store a person browses holds current entries only.
 */
export function backupRootFor(dataDir: string): string {
  return `${dataDir}-bak`;
}

async function backupFile(file: string, backupDir: string | undefined): Promise<void> {
  try {
    await stat(file);
  } catch {
    return; // Nothing to back up yet.
  }
  const target = backupDir === undefined ? `${file}.bak` : join(backupDir, `${basename(file)}.bak`);
  try {
    if (backupDir !== undefined) await mkdir(backupDir, { recursive: true });
    await copyFile(file, target);
  } catch (error) {
    throw new MemoryUnavailableError(file, error);
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}
