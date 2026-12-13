/**
 * Inverse of the append-only change log. Undo never rewrites history: a
 * successful undo appends its own "undo" record naming the change it reversed.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ChangeLog, ChangeRecord } from "./changes.js";
import { isMemoryCategory, type MemoryScope } from "./memory.js";
import { moveEntry } from "./move.js";
import type { MemoryFailureCode, MemoryStore } from "./store.js";

export interface UndoStores {
  readonly globalStore: MemoryStore;
  readonly resolveProjectStore: (ctx: ExtensionCommandContext) => Promise<MemoryStore | undefined>;
}

export interface UndoOutcome {
  readonly ok: boolean;
  readonly message: string;
  readonly code?: MemoryFailureCode;
}

export async function undoLastChange(
  changeLog: ChangeLog,
  stores: UndoStores,
  ctx: ExtensionCommandContext,
): Promise<UndoOutcome> {
  const records = await changeLog.read();
  const undone = new Set(
    records
      .filter((record) => record.operation === "undo" && record.undoneId !== undefined)
      .map((record) => record.undoneId as string),
  );
  const projectStore = await resolveStore("project", stores, ctx);
  const storePathFor = (scope: MemoryScope): string | undefined =>
    scope === "global" ? stores.globalStore.filePath : projectStore?.filePath;
  const candidates = [...records]
    .reverse()
    .filter(
      (record) =>
        record.operation !== "undo" &&
        !undone.has(record.id) &&
        belongsToThisWorkspace(record, storePathFor),
    );
  let target: ChangeRecord | undefined;
  let applied: UndoOutcome | undefined;
  let sourceStore: MemoryStore | undefined;
  for (const candidate of candidates) {
    const candidateStore = candidate.scope === "global" ? stores.globalStore : projectStore;
    if (candidateStore === undefined) {
      return { ok: false, message: `Project memory is unavailable for ${candidate.scope}.` };
    }
    const attempt = await reverse(changeLog, candidate, candidateStore, stores, ctx);
    if (attempt.ok) {
      target = candidate;
      applied = attempt;
      sourceStore = candidateStore;
      break;
    }
    // The entry this record touched is no longer where the record expects it,
    // for example after a move; keep looking at older records.
    if (attempt.code !== "E_NO_MATCH") return attempt;
  }
  if (target === undefined || applied === undefined || sourceStore === undefined) {
    return { ok: false, message: "No change is available to undo in this workspace." };
  }

  await changeLog.append({
    scope: target.scope,
    operation: "undo",
    oldContent: target.newContent,
    newContent: target.oldContent,
    oldCategory: target.newCategory,
    newCategory: target.oldCategory,
    ...(target.targetScope === undefined ? {} : { targetScope: target.targetScope }),
    storePath: sourceStore.filePath,
    ...(target.targetStorePath === undefined ? {} : { targetStorePath: target.storePath }),
    undoneId: target.id,
  });
  return {
    ok: true,
    message: `Undid ${target.operation} on ${target.scope}. ${applied.message}`,
  };
}

async function reverse(
  changeLog: ChangeLog,
  target: ChangeRecord,
  sourceStore: MemoryStore,
  stores: UndoStores,
  ctx: ExtensionCommandContext,
): Promise<UndoOutcome> {
  if (target.operation === "upsert") {
    if (target.oldContent === null) {
      if (target.newContent === null) return { ok: false, message: "The change has no content." };
      const result = await sourceStore.delete(target.newContent);
      return result.ok
        ? { ok: true, message: "The added entry was removed." }
        : { ok: false, message: result.message, code: result.code };
    }
    if (target.oldCategory === null || !isMemoryCategory(target.oldCategory)) {
      return { ok: false, message: "The old entry has no valid category." };
    }
    const result = await sourceStore.upsert({
      category: target.oldCategory,
      content: target.oldContent,
      replaces: target.newContent ?? undefined,
    });
    return result.ok
      ? { ok: true, message: "The previous entry was restored." }
      : { ok: false, message: result.message, code: result.code };
  }

  if (target.operation === "delete") {
    if (target.oldCategory === null || !isMemoryCategory(target.oldCategory)) {
      return { ok: false, message: "The deleted entry has no valid category." };
    }
    if (target.oldContent === null)
      return { ok: false, message: "The deleted entry has no content." };
    const result = await sourceStore.upsert({
      category: target.oldCategory,
      content: target.oldContent,
    });
    return result.ok
      ? { ok: true, message: "The deleted entry was restored." }
      : { ok: false, message: result.message, code: result.code };
  }

  if (target.operation === "move") {
    if (target.targetScope === undefined || target.newContent === null) {
      return { ok: false, message: "The move record is incomplete." };
    }
    const targetStore = await resolveStore(target.targetScope, stores, ctx);
    if (targetStore === undefined) {
      return { ok: false, message: `Project memory is unavailable for ${target.targetScope}.` };
    }
    const result = await moveEntry(targetStore, sourceStore, target.newContent);
    return result.ok
      ? { ok: true, message: `The entry was moved back to ${target.scope}.` }
      : { ok: false, message: result.message, code: result.code };
  }

  // This branch is unreachable for records accepted by ChangeLog, but keeping
  // it explicit makes a hand-edited log fail closed.
  void changeLog;
  return { ok: false, message: `Cannot undo operation "${target.operation}".` };
}

async function resolveStore(
  scope: MemoryScope,
  stores: UndoStores,
  ctx: ExtensionCommandContext,
): Promise<MemoryStore | undefined> {
  if (scope === "global") return stores.globalStore;
  try {
    return await stores.resolveProjectStore(ctx);
  } catch {
    return undefined;
  }
}

/**
 * A record without a store path predates workspace identity and stays eligible;
 * a record carrying one matches only the memory file it was written to. A move
 * also names its destination: a global-to-project move belongs to the
 * repository that holds the entry, not to every repository.
 */
function belongsToThisWorkspace(
  record: ChangeRecord,
  storePathFor: (scope: MemoryScope) => string | undefined,
): boolean {
  if (record.storePath === undefined) return true;
  if (record.storePath !== storePathFor(record.scope)) return false;
  if (record.targetScope === undefined || record.targetStorePath === undefined) return true;
  return record.targetStorePath === storePathFor(record.targetScope);
}
