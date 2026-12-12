/**
 * Move one uniquely matched entry between the global and project stores. The
 * target write is attempted first; if it fails, the source is untouched. A
 * successful target write is rolled back if removing the source fails.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { MemoryCategory, MemoryEntry } from "./memory.js";
import { formatEntry } from "./memory.js";
import { failure, type MemoryResult, type MemoryStore, numberedCandidates } from "./store.js";

export interface MoveOutcome {
  readonly entry: Pick<MemoryEntry, "category" | "content" | "createdAt" | "updatedAt">;
  readonly sourceUsage: number;
  readonly sourceCharLimit: number;
  readonly targetUsage: number;
  readonly targetCharLimit: number;
}

export async function moveEntry(
  sourceStore: MemoryStore,
  targetStore: MemoryStore,
  query: string,
): Promise<MemoryResult<MoveOutcome>> {
  const needle = query.trim();
  if (needle === "") return failure("E_INVALID", "The query must not be empty.");

  const [source, target] = await Promise.all([sourceStore.read(), targetStore.read()]);
  const matches = source.entries.filter((entry) => entry.content.includes(needle));
  if (matches.length === 0) {
    return {
      ...failure(
        "E_NO_MATCH",
        `No entry contains "${needle}". The source file is unchanged. Pick one of the candidates below.`,
      ),
      candidates: numberedCandidates(source.entries),
    };
  }
  if (matches.length > 1) {
    return {
      ...failure(
        "E_AMBIGUOUS",
        `"${needle}" matches ${matches.length} entries. The source file is unchanged. Use a more distinctive phrase from one candidate.`,
      ),
      candidates: numberedCandidates(matches),
    };
  }

  const sourceEntry = matches[0];
  if (sourceEntry === undefined) return failure("E_INVALID", "No entry contains the query.");
  if (
    target.entries.some(
      (entry) => entry.category === sourceEntry.category && entry.content === sourceEntry.content,
    )
  ) {
    return failure(
      "E_INVALID",
      `The target memory already contains "${sourceEntry.content}". Nothing was moved.`,
    );
  }

  const targetResult = await targetStore.upsert({
    category: sourceEntry.category as MemoryCategory,
    content: sourceEntry.content,
    createdAt: sourceEntry.createdAt,
    updatedAt: new Date().toISOString(),
  });
  if (!targetResult.ok) return targetResult;

  const sourceResult = await sourceStore.delete(needle);
  if (!sourceResult.ok) {
    const rollback = await targetStore.delete(sourceEntry.content);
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
        category: sourceEntry.category,
        content: sourceEntry.content,
        createdAt: sourceEntry.createdAt,
        updatedAt: sourceEntry.updatedAt,
      },
      sourceUsage: sourceResult.value.usage,
      sourceCharLimit: sourceResult.value.charLimit,
      targetUsage: targetResult.value.usage,
      targetCharLimit: targetResult.value.charLimit,
    },
  };
}

/** A convenience for tests and status output: format the moved entry. */
export function formatMoveEntry(entry: Pick<MemoryEntry, "category" | "content">): string {
  return formatEntry(entry);
}
