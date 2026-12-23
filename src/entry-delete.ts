/**
 * Shared entry deletion used by the `dual_mem_delete` tool and the
 * `/dual-mem memory` panel: remove the entry file, then clean provenance,
 * append a change-log record and drop the usage counter.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ChangeLog } from "./changes.js";
import { changeOriginFor } from "./changes.js";
import type { MemoryLocation } from "./domain-stores.js";
import type { EntryRecord } from "./entry-file.js";
import type { EntryStore } from "./entry-store.js";
import type { ProvenanceStore } from "./provenance.js";
import type { UsageTracker } from "./usage.js";

export interface DeleteEntryOptions {
  readonly store: EntryStore;
  readonly location: MemoryLocation;
  /** Exact entry name, or a distinctive substring when the name is unknown. */
  readonly needle: string;
  readonly changeLog?: ChangeLog;
  readonly provenance?: ProvenanceStore;
  readonly usage?: UsageTracker;
  readonly onChanged?: () => Promise<void> | void;
}

export type DeleteEntryOutcome =
  | {
      readonly ok: true;
      readonly message: string;
      readonly deleted: EntryRecord;
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly candidates?: readonly string[];
    };

export function describeLocation(location: MemoryLocation): string {
  return location === "profile"
    ? "profile memory"
    : location === "global"
      ? "global memory"
      : location === "self"
        ? "the self domain"
        : `domain ${location}`;
}

export async function deleteEntryFromStore(
  options: DeleteEntryOptions,
): Promise<DeleteEntryOutcome> {
  try {
    const result = await options.store.delete(options.needle);
    if (!result.ok) {
      return {
        ok: false,
        message: result.message,
        ...(result.candidates === undefined ? {} : { candidates: result.candidates }),
      };
    }
    const deleted = result.value.deleted;
    await options.provenance?.remove({ dir: options.store.dir, name: deleted.name });
    let logNote = "";
    if (options.changeLog !== undefined) {
      try {
        await options.changeLog.append({
          ...changeOriginFor(options.location),
          operation: "delete",
          oldContent: deleted.body,
          newContent: null,
          oldCategory: deleted.type,
          newCategory: null,
          name: deleted.name,
          oldDescription: deleted.description ?? null,
          newDescription: null,
          storePath: options.store.dir,
        });
      } catch {
        logNote = " The change log could not be written.";
      }
    }
    await options.usage?.deleteEntry(options.store.dir, deleted.name);
    const message = `Deleted from ${describeLocation(options.location)}: ${deleted.name}. This change takes effect in a new session or after compaction.${logNote}`;
    await options.onChanged?.();
    return { ok: true, message, deleted };
  } catch (error) {
    return { ok: false, message: `Unexpected error while deleting memory: ${String(error)}` };
  }
}
