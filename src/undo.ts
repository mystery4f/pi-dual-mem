/**
 * `/dual-mem undo` reverses the latest change made in the current workspace by
 * appending a compensating record. Records carry the entry directory they were
 * written to, so a change made in another repository is neither picked nor
 * allowed to block this workspace's undo.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ChangeLog, ChangeRecord } from "./changes.js";
import type { DomainStores, MemoryLocation } from "./domain-stores.js";
import { moveEntryBetween } from "./entry-move.js";
import type { EntryStore } from "./entry-store.js";
import { isMemoryCategory } from "./memory.js";
import type { ProvenanceStore } from "./provenance.js";
import type { MemoryFailureCode } from "./store.js";

export interface UndoOutcome {
  readonly ok: boolean;
  readonly message: string;
  readonly code?: MemoryFailureCode;
}

export interface UndoStores {
  readonly domainStores: DomainStores;
  readonly provenance?: ProvenanceStore;
}

/** The store location a change record names ("global", "self", or a shared domain). */
export function recordLocation(record: {
  readonly scope: string;
  readonly domain?: string;
  readonly targetScope?: string;
  readonly targetDomain?: string;
}): MemoryLocation {
  if (record.scope === "global") return "global";
  if (record.scope === "profile") return "profile";
  if (record.scope === "project") return "self";
  return record.domain ?? "self";
}

function targetLocation(record: ChangeRecord): MemoryLocation | undefined {
  if (record.targetScope === undefined) return undefined;
  if (record.targetScope === "profile") return "profile";
  if (record.targetScope === "global") return "global";
  if (record.targetScope === "project") return "self";
  return record.targetDomain ?? "self";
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
  const resolved = new Map<MemoryLocation, string>();
  const storePathFor = async (location: MemoryLocation): Promise<string | undefined> => {
    const cached = resolved.get(location);
    if (cached !== undefined) return cached;
    const lookup = await stores.domainStores.resolve(ctx, location);
    if (!lookup.ok) return undefined;
    resolved.set(location, lookup.value.store.dir);
    return lookup.value.store.dir;
  };
  const candidates: ChangeRecord[] = [];
  for (const record of [...records].reverse()) {
    if (record.operation === "undo" || undone.has(record.id)) continue;
    if (!(await belongsToThisWorkspace(record, storePathFor))) continue;
    candidates.push(record);
  }
  for (const candidate of candidates) {
    const source = await stores.domainStores.resolve(ctx, recordLocation(candidate));
    if (!source.ok) {
      return { ok: false, message: source.message };
    }
    const attempt = await reverse(candidate, source.value.store, stores, ctx);
    if (!attempt.ok) {
      // The entry this record touched is no longer where the record expects it,
      // for example after another move; keep looking at older records.
      if (attempt.code !== "E_NO_MATCH") return attempt;
      continue;
    }
    await changeLog.append({
      scope: candidate.scope,
      ...(candidate.domain === undefined ? {} : { domain: candidate.domain }),
      operation: "undo",
      oldContent: candidate.newContent,
      newContent: candidate.oldContent,
      oldCategory: candidate.newCategory,
      newCategory: candidate.oldCategory,
      ...(candidate.name === undefined ? {} : { name: candidate.name }),
      ...(candidate.targetScope === undefined ? {} : { targetScope: candidate.targetScope }),
      ...(candidate.targetDomain === undefined ? {} : { targetDomain: candidate.targetDomain }),
      storePath: source.value.store.dir,
      ...(candidate.targetStorePath === undefined
        ? {}
        : { targetStorePath: candidate.targetStorePath }),
      undoneId: candidate.id,
    });
    return {
      ok: true,
      message: `Undid ${candidate.operation} on ${describeLocation(recordLocation(candidate))}. ${attempt.message}`,
    };
  }
  return { ok: false, message: "No change is available to undo in this workspace." };
}

async function reverse(
  record: ChangeRecord,
  sourceStore: EntryStore,
  stores: UndoStores,
  ctx: ExtensionCommandContext,
): Promise<UndoOutcome> {
  if (record.name === undefined) {
    return { ok: false, message: "The record predates named entries.", code: "E_NO_MATCH" };
  }
  if (record.operation === "upsert") {
    if (record.oldContent === null) {
      const deleted = await sourceStore.delete(record.name);
      if (!deleted.ok) return { ok: false, message: deleted.message, code: deleted.code };
      await stores.provenance?.remove({ dir: sourceStore.dir, name: record.name });
      return { ok: true, message: "The added entry was removed." };
    }
    if (record.oldCategory === null || !isMemoryCategory(record.oldCategory)) {
      return { ok: false, message: "The old entry has no valid category." };
    }
    const restored = await sourceStore.upsert({
      name: record.name,
      type: record.oldCategory,
      body: record.oldContent,
      ...(record.oldDescription === undefined || record.oldDescription === null
        ? {}
        : { description: record.oldDescription }),
    });
    if (!restored.ok) return { ok: false, message: restored.message, code: restored.code };
    await stores.provenance?.record(
      { dir: sourceStore.dir, name: record.name },
      "manual",
      "legacy",
    );
    return { ok: true, message: "The previous entry was restored." };
  }

  if (record.operation === "delete") {
    if (record.oldCategory === null || !isMemoryCategory(record.oldCategory)) {
      return { ok: false, message: "The deleted entry has no valid category." };
    }
    if (record.oldContent === null) {
      return { ok: false, message: "The deleted entry has no content." };
    }
    const restored = await sourceStore.upsert({
      name: record.name,
      type: record.oldCategory,
      body: record.oldContent,
      ...(record.oldDescription === undefined || record.oldDescription === null
        ? {}
        : { description: record.oldDescription }),
    });
    if (!restored.ok) return { ok: false, message: restored.message, code: restored.code };
    await stores.provenance?.record(
      { dir: sourceStore.dir, name: record.name },
      "manual",
      "legacy",
    );
    return { ok: true, message: "The deleted entry was restored." };
  }

  if (record.operation === "move") {
    const target = targetLocation(record);
    if (target === undefined) return { ok: false, message: "The move record is incomplete." };
    const targetResolved = await stores.domainStores.resolve(ctx, target);
    if (!targetResolved.ok) {
      return { ok: false, message: targetResolved.message };
    }
    const moved = await moveEntryBetween(targetResolved.value.store, sourceStore, record.name);
    if (!moved.ok) return { ok: false, message: moved.message, code: moved.code };
    await stores.provenance?.move(
      { dir: targetResolved.value.store.dir, name: record.name },
      { dir: sourceStore.dir, name: record.name },
    );
    return {
      ok: true,
      message: `The entry was moved back to ${describeLocation(recordLocation(record))}.`,
    };
  }

  // This branch is unreachable for records accepted by ChangeLog, but keeping
  // it explicit makes a hand-edited log fail closed.
  return { ok: false, message: `Cannot undo operation "${record.operation}".` };
}

async function belongsToThisWorkspace(
  record: ChangeRecord,
  storePathFor: (location: MemoryLocation) => Promise<string | undefined>,
): Promise<boolean> {
  if (record.storePath === undefined) return false;
  if (record.storePath !== (await storePathFor(recordLocation(record)))) return false;
  const target = targetLocation(record);
  if (target === undefined || record.targetStorePath === undefined) return true;
  return record.targetStorePath === (await storePathFor(target));
}

function describeLocation(location: MemoryLocation): string {
  if (location === "profile") return "profile";
  if (location === "global") return "global";
  if (location === "self") return "domain self";
  return `domain ${location}`;
}
