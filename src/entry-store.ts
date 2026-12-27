/**
 * One entry library: the `entries/` directory of a store (global, self or
 * shared domain). Reads every `entries/<slug>.md`, derives the index, and
 * writes single entry files under one lock per library (ADR-0016). Capacity is enforced per entry (name,
 * body, description), never per library.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_INDEX_CHAR_LIMIT } from "./config.js";
import { scanThreatFields } from "./content-safety.js";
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
import { errorCode } from "./errors.js";
import { atomicWrite } from "./file-lock.js";
import { isMemoryCategory, MEMORY_CATEGORIES, type MemoryCategory } from "./memory.js";
import { entryMatchesSubstring } from "./search.js";
import {
  type ConflictRecordCodec,
  type ConflictVerdict,
  isConflictCopyName,
  mergeConflictCopies,
  scanConflictCopies,
} from "./store/sync-conflict.js";
import { failure, type MemoryResult, MemoryUnavailableError, withLock } from "./store.js";
import { moveEntryToTrash } from "./trash.js";

export interface EntryStoreOptions {
  /** Absolute path of the `entries/` directory. */
  readonly dir: string;
  readonly bodyLimit: number;
  readonly descriptionLimit: number;
  /** Budget for the derived index; a write may not push it past this. */
  readonly indexLimit?: number;
}

/** Unresolved Syncthing conflict for one entry file: the bodies never auto-merge. */
export interface EntryConflict {
  /** Canonical entry file path. */
  readonly file: string;
  /** Conflict copy paths that stay untouched next to it. */
  readonly copies: readonly string[];
  readonly reason: string;
}

export interface EntryReadState {
  /** Entries in injection order: category order, then creation time, then name. */
  readonly entries: EntryRecord[];
  readonly invalid: InvalidEntryFile[];
  /** Unresolved Syncthing conflicts derived from disk on every read. */
  readonly conflicts: readonly EntryConflict[];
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
  /** Optional lifecycle fields; a normal write preserves the existing values when omitted. */
  readonly supersedes?: string;
  readonly validUntil?: string;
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

export interface NormalizedEntryFields {
  readonly name: string;
  readonly description: string | undefined;
  readonly body: string;
}

/** Limits that decide whether one entry write is valid and how its index line renders. */
export interface EntryWriteLimits {
  readonly bodyLimit: number;
  readonly descriptionLimit: number;
}

/** The canonical entry name stored in frontmatter and matched by writes. */
export function normalizeEntryName(name: string): string {
  return trimTrailingBreaks(foldSingleLine(name));
}

/** Canonical field normalization shared by entry writes and bundle dry runs. */
export function normalizeEntryFields(input: {
  readonly name: string;
  readonly description?: string;
  readonly body: string;
}): NormalizedEntryFields {
  return {
    name: normalizeEntryName(input.name),
    description: input.description === undefined ? undefined : foldSingleLine(input.description),
    body: input.body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim(),
  };
}

/**
 * One planned entry write: the action a live store would take, the record it
 * would store and the index usage before and after it. Planning never touches
 * disk, so a bundle dry run and the live write path decide from the same rules.
 */
export type EntryUpsertPlan<T extends EntryRecord = EntryRecord> =
  | {
      readonly action: "unchanged";
      readonly entry: T;
      readonly previous: T;
      readonly indexUsage: number;
      readonly projectedIndexUsage: number;
    }
  | {
      readonly action: "added";
      readonly entry: EntryRecord;
      readonly indexUsage: number;
      readonly projectedIndexUsage: number;
    }
  | {
      readonly action: "replaced";
      readonly entry: EntryRecord;
      readonly previous: T;
      readonly indexUsage: number;
      readonly projectedIndexUsage: number;
    };

/**
 * Validate one upsert payload with the exact checks the live store applies
 * before touching disk. Shared by direct writes, bundle dry runs and the
 * bundle preflight.
 */
export function validateEntryUpsertInput(
  input: EntryUpsertInput,
  limits: EntryWriteLimits,
): MemoryResult<void> {
  const normalized = normalizeEntryFields(input);
  const valid = validateNormalizedEntryUpsert(normalized, input.type, limits);
  if (!valid.ok) return valid;
  const [threat] = scanThreatFields([
    { field: "name", text: normalized.name },
    { field: "description", text: normalized.description },
    { field: "body", text: normalized.body },
  ]);
  if (threat !== undefined) {
    return failure(
      "E_UNSAFE_CONTENT",
      `Unsafe content [E_UNSAFE_CONTENT]: the entry ${threat.field} matches the safety rule "${threat.rule}" (${threat.excerpt}); remove or rewrite it and retry.`,
    );
  }
  return { ok: true, value: undefined };
}
/** Content hash of an entry: name, type, description, lifecycle fields and body, never timestamps. */
function entryContentHash(entry: EntryRecord): string {
  return createHash("sha256")
    .update(
      [
        entry.name,
        entry.type,
        entry.description ?? "",
        entry.supersedes ?? "",
        entry.validUntil ?? "",
        entry.body,
      ].join("\u0000"),
    )
    .digest("hex");
}

/**
 * Compare one Syncthing conflict copy with the canonical entry: identical
 * content deletes the copy, any body difference stays an explicit conflict.
 * Markdown bodies are never auto-merged.
 */
export function compareEntries(
  canonical: EntryRecord | undefined,
  copy: EntryRecord,
  _copyName: string,
): ConflictVerdict<EntryRecord> {
  if (canonical === undefined) return { kind: "merged", record: copy };
  if (entryContentHash(canonical) === entryContentHash(copy)) return { kind: "identical" };
  return { kind: "conflict", reason: "entry content differs" };
}

const entryConflictCodec: ConflictRecordCodec<EntryRecord> = {
  parse: (text) => {
    const parsed = parseEntryFile(text, "");
    return "entry" in parsed ? parsed.entry : undefined;
  },
  compare: compareEntries,
  serialize: (entry) => serializeEntryFile(entry),
};

async function readEntryFile(path: string): Promise<EntryRecord | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
  const parsed = parseEntryFile(raw, path);
  return "entry" in parsed ? parsed.entry : undefined;
}

/** Read-only scan of entry conflict copies: identical copies are not conflicts. */
async function scanEntryConflicts(
  dir: string,
  invalid: InvalidEntryFile[],
): Promise<EntryConflict[]> {
  const groups = await scanConflictCopies(dir, ".md");
  const conflicts: EntryConflict[] = [];
  for (const group of groups) {
    const canonical = await readEntryFile(group.originalPath);
    const copies: string[] = [];
    let reason: string | undefined;
    for (const copy of group.copies) {
      const parsed = parseEntryFile(await readFile(copy.path, "utf8").catch(() => ""), copy.path);
      if ("invalid" in parsed) {
        invalid.push(parsed.invalid);
        continue;
      }
      const verdict = compareEntries(canonical, parsed.entry, copy.name);
      if (verdict.kind !== "conflict") continue;
      reason ??= verdict.reason;
      copies.push(copy.path);
    }
    if (copies.length === 0) continue;
    conflicts.push({
      file: group.originalPath,
      copies,
      reason: reason ?? "entry content differs",
    });
  }
  return conflicts;
}

export class EntryStore {
  readonly dir: string;
  readonly bodyLimit: number;
  readonly descriptionLimit: number;
  readonly indexLimit: number;

  constructor(options: EntryStoreOptions) {
    this.dir = options.dir;
    this.bodyLimit = options.bodyLimit;
    this.descriptionLimit = options.descriptionLimit;
    this.indexLimit = options.indexLimit ?? DEFAULT_INDEX_CHAR_LIMIT;
  }

  async read(): Promise<EntryReadState> {
    const { entries, invalid, conflicts } = await this.readAll();
    const sorted = sortEntryRecords(entries);
    return {
      entries: sorted,
      invalid,
      conflicts,
      indexUsage: renderEntryIndexBlock(sorted, this.descriptionLimit).length,
      path: this.dir,
    };
  }

  async upsert(input: EntryUpsertInput): Promise<MemoryResult<EntryUpsertOutcome>> {
    return withLock(`${this.dir}.lock`, () => this.upsertLocked(input));
  }

  /** Run work while holding this library's lock, for multi-operation transactions. */
  async withLibraryLock<T>(work: () => Promise<T>): Promise<T> {
    return withLock(`${this.dir}.lock`, work);
  }

  /**
   * Upsert without taking the library lock. The caller must hold withLibraryLock.
   * A transaction already checked final index capacity, so it may skip the
   * per-write check while applying ordered operations.
   */
  async upsertUnlocked(
    input: EntryUpsertInput,
    options: { readonly skipIndexLimitCheck?: boolean } = {},
  ): Promise<MemoryResult<EntryUpsertOutcome>> {
    return this.upsertLocked(input, options.skipIndexLimitCheck === true);
  }

  /** Delete one entry by exact name without taking the library lock. */
  async deleteExactUnlocked(name: string): Promise<MemoryResult<EntryDeleteOutcome>> {
    const targetName = name.trim();
    if (targetName === "") return failure("E_INVALID", "The entry name must not be empty.");
    await this.mergeConflictCopiesLocked();
    const { entries } = await this.readAll();
    const matches = entries.filter((candidate) => candidate.name === targetName);
    if (matches.length === 0) {
      return failure(
        "E_NO_MATCH",
        `No entry named "${targetName}" exists. The library is unchanged.`,
      );
    }
    if (matches.length > 1) {
      return failure(
        "E_AMBIGUOUS",
        `"${targetName}" matches ${matches.length} entry files. The library is unchanged.`,
      );
    }
    const target = matches[0];
    if (target === undefined) return failure("E_INVALID", "No entry matches the query.");
    try {
      await moveEntryToTrash(this.dir, target.file);
    } catch (error) {
      throw new MemoryUnavailableError(target.file, error);
    }
    const state = await this.read();
    return { ok: true, value: { deleted: target, indexUsage: state.indexUsage } };
  }

  async delete(query: string): Promise<MemoryResult<EntryDeleteOutcome>> {
    return withLock(`${this.dir}.lock`, () => this.deleteLocked(query));
  }

  /**
   * Stateless validation of an upsert payload: the same checks the store
   * applies before touching disk, usable by transaction preflight.
   */
  validateUpsertInput(input: EntryUpsertInput): MemoryResult<void> {
    return validateEntryUpsertInput(input, this);
  }

  /**
   * Snapshot this library into an in-memory candidate layer. The dry run
   * reuses this store's validation, matching and index rules; it never writes.
   */
  async beginDryRun(): Promise<EntryStoreDryRun> {
    return EntryStoreDryRun.begin(this);
  }

  private async upsertLocked(
    input: EntryUpsertInput,
    skipIndexLimitCheck = false,
  ): Promise<MemoryResult<EntryUpsertOutcome>> {
    await this.mergeConflictCopiesLocked();
    const { entries } = await this.readAll();
    const planned = planEntryUpsert(input, entries, this);
    if (!planned.ok) return planned;
    const plan = planned.value;
    if (plan.action === "unchanged") {
      return {
        ok: true,
        value: {
          action: "unchanged",
          entry: plan.entry,
          indexUsage: plan.indexUsage,
          file: plan.previous.file,
        },
      };
    }
    if (
      !skipIndexLimitCheck &&
      exceedsIndexBudget(plan.projectedIndexUsage, this.indexLimit, plan.indexUsage)
    ) {
      return failure(
        "E_CAPACITY",
        `The index would reach ${plan.projectedIndexUsage} characters and pass its ${this.indexLimit}-character budget. Merge or delete entries first; /dual-mem audit lists candidates.`,
      );
    }

    let file: string;
    if (plan.action === "replaced") {
      file = plan.previous.file;
    } else {
      file = await this.freeSlugPath(slugForName(plan.entry.name));
    }
    try {
      await mkdir(this.dir, { recursive: true });
      await atomicWrite(file, serializeEntryFile(plan.entry));
    } catch (error) {
      throw new MemoryUnavailableError(file, error);
    }
    const state = await this.read();
    return {
      ok: true,
      value: {
        action: plan.action,
        entry: plan.entry,
        previous: plan.action === "replaced" ? plan.previous : undefined,
        indexUsage: state.indexUsage,
        file,
      },
    };
  }

  private async deleteLocked(query: string): Promise<MemoryResult<EntryDeleteOutcome>> {
    const needle = query.trim();
    if (needle === "") return failure("E_INVALID", "The query must not be empty.");
    await this.mergeConflictCopiesLocked();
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
    try {
      await moveEntryToTrash(this.dir, target.file);
    } catch (error) {
      throw new MemoryUnavailableError(target.file, error);
    }
    const state = await this.read();
    return { ok: true, value: { deleted: target, indexUsage: state.indexUsage } };
  }

  /** Delete conflict copies whose entry content matches the canonical file. */
  private async mergeConflictCopiesLocked(): Promise<void> {
    await mergeConflictCopies(this.dir, ".md", entryConflictCodec).catch(() => undefined);
  }

  private async readAll(): Promise<{
    entries: (EntryRecord & { file: string })[];
    invalid: InvalidEntryFile[];
    conflicts: EntryConflict[];
  }> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { entries: [], invalid: [], conflicts: [] };
      throw new MemoryUnavailableError(this.dir, error);
    }
    const entries: (EntryRecord & { file: string })[] = [];
    const invalid: InvalidEntryFile[] = [];
    for (const name of names.filter(
      (candidate) =>
        candidate.endsWith(".md") &&
        !candidate.endsWith(".md.bak") &&
        !isConflictCopyName(candidate),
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
    const conflicts = await scanEntryConflicts(this.dir, invalid);
    return { entries, invalid, conflicts };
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

/** Timestamp a dry run stamps on newly created or rewritten entries. */
const DRY_RUN_NOW = new Date(0).toISOString();

/**
 * In-memory candidate layer over one `EntryStore`. Validation, name matching,
 * unchanged detection and index projection all call the same functions as the
 * live store; a bundle dry run only records the planned records in memory.
 * The final index-budget check is bundle-scoped: a bundle may pass through an
 * over-budget intermediate state and must end within the budget.
 */
export class EntryStoreDryRun {
  readonly store: EntryStore;
  private entries: (EntryRecord & { readonly file?: string })[];
  private readonly initialUsage: number;
  private readonly invalid: readonly InvalidEntryFile[];
  private readonly conflicts: readonly EntryConflict[];

  private constructor(store: EntryStore, state: EntryReadState) {
    this.store = store;
    this.entries = [...state.entries];
    this.initialUsage = state.indexUsage;
    this.invalid = state.invalid;
    this.conflicts = state.conflicts;
  }

  static async begin(store: EntryStore): Promise<EntryStoreDryRun> {
    return new EntryStoreDryRun(store, await store.read());
  }

  get dir(): string {
    return this.store.dir;
  }

  /** Index usage of the library before the dry run started. */
  get initialIndexUsage(): number {
    return this.initialUsage;
  }

  /** Index usage of the current candidate state. */
  get indexUsage(): number {
    return renderEntryIndexBlock(this.entries, this.store.descriptionLimit).length;
  }

  read(): EntryReadState {
    const entries = sortEntryRecords(this.entries);
    return {
      entries,
      invalid: [...this.invalid],
      conflicts: [...this.conflicts],
      indexUsage: renderEntryIndexBlock(entries, this.store.descriptionLimit).length,
      path: this.dir,
    };
  }

  find(name: string): (EntryRecord & { readonly file?: string }) | undefined {
    return findEntryByName(this.entries, name);
  }

  has(name: string): boolean {
    return this.find(name) !== undefined;
  }

  /** Plan one upsert against the candidate state without changing it. */
  planUpsert(
    input: EntryUpsertInput,
  ): MemoryResult<EntryUpsertPlan<EntryRecord & { readonly file?: string }>> {
    return planEntryUpsert(input, this.entries, this.store, DRY_RUN_NOW);
  }

  /** Record one planned upsert in the candidate state. */
  applyUpsert(plan: EntryUpsertPlan<EntryRecord & { readonly file?: string }>): void {
    this.entries = [...this.entries.filter((entry) => entry.name !== plan.entry.name), plan.entry];
  }

  /** Delete one exactly named entry from the candidate state. */
  deleteExact(name: string): MemoryResult<EntryDeleteOutcome> {
    const targetName = name.trim();
    if (targetName === "") return failure("E_INVALID", "The entry name must not be empty.");
    const target = findEntryByName(this.entries, targetName);
    if (target === undefined) {
      return failure(
        "E_NO_MATCH",
        `No entry named "${targetName}" exists. The library is unchanged.`,
      );
    }
    this.entries = this.entries.filter((entry) => entry.name !== target.name);
    return { ok: true, value: { deleted: target, indexUsage: this.indexUsage } };
  }

  /**
   * Refuse a candidate state that grows this library's index past its budget.
   * Bundle application skips the per-write check and relies on this one.
   */
  checkIndexBudget(): MemoryResult<void> {
    const projected = this.indexUsage;
    if (exceedsIndexBudget(projected, this.store.indexLimit, this.initialUsage)) {
      return failure(
        "E_CAPACITY",
        `The bundle would grow the index at ${this.store.dir} to ${projected} characters, past its ${this.store.indexLimit}-character budget. Merge or delete entries first; nothing was applied.`,
      );
    }
    return { ok: true, value: undefined };
  }
}

function foldSingleLine(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, " ").trim();
}

/** Entries in injection order: category order first, then creation, then name. */
export function sortEntryRecords<T extends EntryRecord>(entries: readonly T[]): T[] {
  const order = new Map(MEMORY_CATEGORIES.map((category, index) => [category, index]));
  return [...entries].sort((left, right) => {
    const categoryOrder =
      (order.get(left.type) ?? MEMORY_CATEGORIES.length) -
      (order.get(right.type) ?? MEMORY_CATEGORIES.length);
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

/** Find one entry by its exact name; every write path matches names this way. */
export function findEntryByName<T extends EntryRecord>(
  entries: readonly T[],
  name: string,
): T | undefined {
  const targetName = name.trim();
  return entries.find((candidate) => candidate.name === targetName);
}

/**
 * Whether an index projection grows past its budget from the current usage.
 * Shrinking writes stay allowed while the index is already over budget.
 */
export function exceedsIndexBudget(
  projected: number,
  indexLimit: number,
  currentUsage: number,
): boolean {
  return projected > indexLimit && projected > currentUsage;
}

/**
 * Plan one entry upsert against a candidate list. The live store and its dry
 * run both call this function, so the action, replacement record, unchanged
 * detection and index projections cannot drift.
 */
export function planEntryUpsert<T extends EntryRecord>(
  input: EntryUpsertInput,
  entries: readonly T[],
  limits: EntryWriteLimits,
  now: string = new Date().toISOString(),
): MemoryResult<EntryUpsertPlan<T>> {
  const normalized = normalizeEntryFields(input);
  const valid = validateNormalizedEntryUpsert(normalized, input.type, limits);
  if (!valid.ok) return valid;
  const threats = scanThreatFields([
    { field: "name", text: normalized.name },
    { field: "description", text: normalized.description },
    { field: "body", text: normalized.body },
  ]);
  const firstThreat = threats[0];
  if (firstThreat !== undefined) {
    return failure(
      "E_UNSAFE_CONTENT",
      `Unsafe content [E_UNSAFE_CONTENT]: the entry ${firstThreat.field} matches the safety rule "${firstThreat.rule}" (${firstThreat.excerpt}); remove or rewrite it and retry.`,
    );
  }
  const { name, description, body } = normalized;
  const existing = findEntryByName(entries, name);
  const record: EntryRecord = {
    name,
    description,
    type: input.type,
    createdAt: input.createdAt ?? existing?.createdAt ?? now,
    modifiedAt: input.modifiedAt ?? now,
    ...((input.supersedes ?? existing?.supersedes) === undefined
      ? {}
      : { supersedes: (input.supersedes ?? existing?.supersedes) as string }),
    ...((input.validUntil ?? existing?.validUntil) === undefined
      ? {}
      : { validUntil: (input.validUntil ?? existing?.validUntil) as string }),
    body,
  };
  const indexUsage = renderEntryIndexBlock(
    sortEntryRecords(entries),
    limits.descriptionLimit,
  ).length;
  const unchanged =
    existing !== undefined &&
    existing.type === record.type &&
    existing.body === record.body &&
    existing.description === record.description &&
    existing.supersedes === record.supersedes &&
    existing.validUntil === record.validUntil;
  if (unchanged && existing !== undefined) {
    return {
      ok: true,
      value: {
        action: "unchanged",
        entry: existing,
        previous: existing,
        indexUsage,
        projectedIndexUsage: indexUsage,
      },
    };
  }
  const projectedIndexUsage = renderEntryIndexBlock(
    sortEntryRecords([...entries.filter((candidate) => candidate.name !== name), record]),
    limits.descriptionLimit,
  ).length;
  if (existing === undefined) {
    return {
      ok: true,
      value: { action: "added", entry: record, indexUsage, projectedIndexUsage },
    };
  }
  return {
    ok: true,
    value: {
      action: "replaced",
      entry: record,
      previous: existing,
      indexUsage,
      projectedIndexUsage,
    },
  };
}

function validateNormalizedEntryUpsert(
  normalized: NormalizedEntryFields,
  type: MemoryCategory,
  limits: EntryWriteLimits,
): MemoryResult<void> {
  const { name, description, body } = normalized;
  if (name === "") return failure("E_INVALID", "The entry name must not be empty.");
  if (name.length > ENTRY_NAME_LIMIT) {
    return failure(
      "E_INVALID",
      `The entry name is ${name.length} characters; the limit is ${ENTRY_NAME_LIMIT}. Shorten the name.`,
    );
  }
  if (body === "") return failure("E_INVALID", "The entry body must not be empty.");
  if (body.length > limits.bodyLimit) {
    return failure(
      "E_INVALID",
      `The entry body is ${body.length} characters; the limit is ${limits.bodyLimit}. Write the overflow into repository docs instead.`,
    );
  }
  if (description !== undefined && description === "") {
    return failure(
      "E_INVALID",
      "The description must not be empty; omit it to derive one from the body.",
    );
  }
  if (description !== undefined && description.length > limits.descriptionLimit) {
    return failure(
      "E_INVALID",
      `The description is ${description.length} characters; the limit is ${limits.descriptionLimit}.`,
    );
  }
  if (!isMemoryCategory(type)) {
    return failure("E_INVALID", `Unknown entry type "${type}".`);
  }
  return { ok: true, value: undefined };
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
