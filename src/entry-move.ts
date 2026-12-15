/**
 * Move one uniquely matched entry between two entry libraries. The target
 * write is attempted first; if it fails, the source is untouched. A successful
 * target write is rolled back if removing the source fails. Creation time is
 * carried over; the modified time is stamped fresh.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { EntryRecord } from "./entry-file.js";
import type { EntryStore, EntryUpsertInput } from "./entry-store.js";
import { entryMatchesSubstring } from "./search.js";
import { failure, type MemoryResult } from "./store.js";
export interface EntryMoveOutcome {
  readonly entry: Pick<EntryRecord, "name" | "type" | "body" | "description" | "createdAt">;
  readonly sourceIndexUsage: number;
  readonly targetIndexUsage: number;
}

export async function moveEntryBetween(
  sourceStore: EntryStore,
  targetStore: EntryStore,
  needle: string,
): Promise<MemoryResult<EntryMoveOutcome>> {
  const query = needle.trim();
  if (query === "") return failure("E_INVALID", "The query must not be empty.");

  const [source, target] = await Promise.all([sourceStore.read(), targetStore.read()]);
  const exact = source.entries.filter((entry) => entry.name === query);
  const matches =
    exact.length > 0
      ? exact
      : source.entries.filter((entry) => entryMatchesSubstring(entry, query));
  if (matches.length === 0) {
    return {
      ...failure(
        "E_NO_MATCH",
        `No entry matches "${query}". The source library is unchanged. Pick one of the candidates below.`,
      ),
      candidates: source.entries.map(
        (entry, index) =>
          `${index + 1}. ${entry.name} — ${entry.description ?? entry.body.slice(0, 80)}`,
      ),
    };
  }
  if (matches.length > 1) {
    return {
      ...failure(
        "E_AMBIGUOUS",
        `"${query}" matches ${matches.length} entries. The source library is unchanged. Use the exact entry name.`,
      ),
      candidates: matches.map(
        (entry, index) =>
          `${index + 1}. ${entry.name} — ${entry.description ?? entry.body.slice(0, 80)}`,
      ),
    };
  }

  const sourceEntry = matches[0];
  if (sourceEntry === undefined) return failure("E_INVALID", "No entry matches the query.");
  const duplicate = target.entries.some((entry) => entry.name === sourceEntry.name);
  if (duplicate) {
    return failure(
      "E_INVALID",
      `The target library already has an entry named "${sourceEntry.name}". Nothing was moved.`,
    );
  }

  const input: EntryUpsertInput = {
    name: sourceEntry.name,
    ...(sourceEntry.description === undefined ? {} : { description: sourceEntry.description }),
    type: sourceEntry.type,
    body: sourceEntry.body,
    createdAt: sourceEntry.createdAt,
    modifiedAt: new Date().toISOString(),
  };
  const targetResult = await targetStore.upsert(input);
  if (!targetResult.ok) return targetResult;

  const sourceResult = await sourceStore.delete(query);
  if (!sourceResult.ok) {
    const rollback = await targetStore.delete(sourceEntry.name);
    const suffix = rollback.ok
      ? " The target write was rolled back."
      : ` The target write could not be rolled back: ${rollback.message}`;
    return {
      ...failure("E_INVALID", `The entry could not be removed from the source.${suffix}`),
      candidates: sourceResult.candidates,
    };
  }

  return {
    ok: true,
    value: {
      entry: {
        name: sourceEntry.name,
        type: sourceEntry.type,
        body: sourceEntry.body,
        description: sourceEntry.description,
        createdAt: sourceEntry.createdAt,
      },
      sourceIndexUsage: sourceResult.value.indexUsage,
      targetIndexUsage: targetResult.value.indexUsage,
    },
  };
}
