/**
 * The single entry write path: one upsert pipeline and one delete pipeline that
 * own store writes, provenance, change-log appends, usage cleanup, capacity
 * formatting, location labels and best-effort failure tolerance. Tool calls,
 * heuristic curation and dream confirmation all route through this module.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { formatIndexCapacity } from "./capacity.js";
import { type ChangeInput, changeOriginFor } from "./changes.js";
import type { MemoryLocation } from "./domain-stores.js";
import type { EntryRecord } from "./entry-file.js";
import type { EntryStore } from "./entry-store.js";
import type { MemoryCategory } from "./memory.js";
import type { ProvenanceLevel, ProvenanceSource, ProvenanceTarget } from "./provenance.js";
import type { MemoryFailure, MemoryFailureCode } from "./store.js";

/** Minimal store surface the entry write path needs. */
export type EntryWriteStore = Pick<EntryStore, "dir" | "indexLimit" | "upsert" | "delete">;

/** Minimal provenance surface; the real store never throws from these calls. */
export interface EntryWriteProvenance {
  record(
    target: ProvenanceTarget,
    level: ProvenanceLevel,
    source: ProvenanceSource,
  ): Promise<unknown>;
  remove(target: ProvenanceTarget): Promise<unknown>;
}

/** Minimal change-log surface; appends may fail and must not fail the write. */
export interface EntryWriteChangeLog {
  append(input: ChangeInput): Promise<unknown>;
}

/** Minimal usage surface; delete cleanup is best effort. */
export interface EntryWriteUsage {
  deleteEntry(dir: string, name: string): Promise<void>;
}

export interface EntryWriteOptions {
  readonly provenance?: EntryWriteProvenance;
  readonly changeLog?: EntryWriteChangeLog;
  /** Used by deleteEntry to drop the entry's sidecar counters. */
  readonly usage?: EntryWriteUsage;
  /** Called after a successful write; errors are swallowed. */
  readonly onChanged?: () => Promise<void> | void;
  /** Provenance source recorded for an upsert; defaults to "upsert". */
  readonly source?: ProvenanceSource;
}

export interface EntryWriteProposal {
  readonly name: string;
  readonly description?: string;
  readonly category: MemoryCategory;
  readonly content: string;
}

export interface EntryWriteFailure {
  readonly ok: false;
  readonly message: string;
  readonly code?: MemoryFailureCode;
  readonly candidates?: readonly string[];
}

export type UpsertEntryOutcome =
  | {
      readonly ok: true;
      readonly action: "added" | "replaced" | "unchanged";
      readonly entry: EntryRecord;
      readonly indexUsage: number;
      readonly message: string;
    }
  | EntryWriteFailure;

export type DeleteEntryOutcome =
  | {
      readonly ok: true;
      readonly deleted: EntryRecord;
      readonly indexUsage: number;
      readonly message: string;
    }
  | EntryWriteFailure;

const CHANGE_LOG_FAILURE_NOTE = " The change log could not be written.";

/** Human label for a memory location, shared by every write, delete and undo surface. */
export function describeLocation(location: MemoryLocation): string {
  if (location === "profile") return "profile";
  if (location === "global") return "global";
  if (location === "self") return "domain self";
  return `domain ${location}`;
}

/** Save or replace one entry and run the shared provenance and change-log side effects. */
export async function upsertEntry(
  store: EntryWriteStore,
  location: MemoryLocation,
  proposal: EntryWriteProposal,
  options: EntryWriteOptions = {},
): Promise<UpsertEntryOutcome> {
  try {
    const result = await store.upsert({
      name: proposal.name,
      description: proposal.description,
      type: proposal.category,
      body: proposal.content,
    });
    if (!result.ok) {
      return failureOutcome(
        `Not saved in ${describeLocation(location)} (${proposal.category}). ${result.message}`,
        result,
      );
    }
    await options.provenance?.record(
      { dir: store.dir, name: result.value.entry.name },
      "manual",
      options.source ?? "upsert",
    );
    const logNote = await appendUpsertChange(options, store, location, result.value);
    const actionWord =
      result.value.action === "unchanged"
        ? "Unchanged"
        : result.value.action === "added"
          ? "Saved"
          : "Updated";
    const suffix =
      result.value.action === "unchanged"
        ? "Already saved; no changes written."
        : "This change takes effect in a new session or after compaction.";
    const message = `${actionWord} in ${describeLocation(location)} (${proposal.category}). Index usage ${formatIndexCapacity(result.value.indexUsage, store.indexLimit)}. ${suffix}${logNote}`;
    await notifyChanged(options.onChanged);
    return {
      ok: true,
      action: result.value.action,
      entry: result.value.entry,
      indexUsage: result.value.indexUsage,
      message,
    };
  } catch (error) {
    return { ok: false, message: `Unexpected error while saving memory: ${String(error)}` };
  }
}

/** Delete one entry and run the shared provenance, change-log and usage side effects. */
export async function deleteEntry(
  store: EntryWriteStore,
  location: MemoryLocation,
  needle: string,
  options: EntryWriteOptions = {},
): Promise<DeleteEntryOutcome> {
  try {
    const result = await store.delete(needle);
    if (!result.ok) {
      return failureOutcome(
        `Not deleted from ${describeLocation(location)}. ${result.message}`,
        result,
      );
    }
    const deleted = result.value.deleted;
    await options.provenance?.remove({ dir: store.dir, name: deleted.name });
    const logNote = await appendDeleteChange(options, store, location, deleted);
    await options.usage?.deleteEntry(store.dir, deleted.name);
    const message = `Deleted from ${describeLocation(location)}: ${deleted.name} (moved to trash). Index usage ${formatIndexCapacity(result.value.indexUsage, store.indexLimit)}. This change takes effect in a new session or after compaction.${logNote}`;
    await notifyChanged(options.onChanged);
    return {
      ok: true,
      deleted,
      indexUsage: result.value.indexUsage,
      message,
    };
  } catch (error) {
    return { ok: false, message: `Unexpected error while deleting memory: ${String(error)}` };
  }
}

function failureOutcome(message: string, result: MemoryFailure): EntryWriteFailure {
  return {
    ok: false,
    message,
    code: result.code,
    ...(result.candidates === undefined ? {} : { candidates: [...result.candidates] }),
  };
}

async function appendUpsertChange(
  options: EntryWriteOptions,
  store: EntryWriteStore,
  location: MemoryLocation,
  result: {
    readonly action: "added" | "replaced" | "unchanged";
    readonly entry: EntryRecord;
    readonly previous?: EntryRecord;
  },
): Promise<string> {
  if (result.action === "unchanged" || options.changeLog === undefined) return "";
  try {
    await options.changeLog.append({
      ...changeOriginFor(location),
      operation: "upsert",
      oldContent: result.previous?.body ?? null,
      newContent: result.entry.body,
      oldCategory: result.previous?.type ?? null,
      newCategory: result.entry.type,
      name: result.entry.name,
      oldDescription: result.previous?.description ?? null,
      newDescription: result.entry.description ?? null,
      storePath: store.dir,
    });
    return "";
  } catch {
    return CHANGE_LOG_FAILURE_NOTE;
  }
}

async function appendDeleteChange(
  options: EntryWriteOptions,
  store: EntryWriteStore,
  location: MemoryLocation,
  deleted: EntryRecord,
): Promise<string> {
  if (options.changeLog === undefined) return "";
  try {
    await options.changeLog.append({
      ...changeOriginFor(location),
      operation: "delete",
      oldContent: deleted.body,
      newContent: null,
      oldCategory: deleted.type,
      newCategory: null,
      name: deleted.name,
      oldDescription: deleted.description ?? null,
      newDescription: null,
      storePath: store.dir,
    });
    return "";
  } catch {
    return CHANGE_LOG_FAILURE_NOTE;
  }
}

async function notifyChanged(onChanged: EntryWriteOptions["onChanged"]): Promise<void> {
  try {
    await onChanged?.();
  } catch {
    // A status refresh hook must never turn a completed write into a failure.
  }
}
