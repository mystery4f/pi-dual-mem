/**
 * Shared entry write path: upsert and delete pipelines, canonical location
 * labels, capacity formatting and best-effort side-effect tolerance through
 * fake stores.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it, vi } from "vitest";
import type { ChangeInput } from "../../src/changes.js";
import type { EntryRecord } from "../../src/entry-file.js";
import type {
  EntryDeleteOutcome,
  EntryUpsertInput,
  EntryUpsertOutcome,
} from "../../src/entry-store.js";
import {
  deleteEntry,
  describeLocation,
  type EntryWriteStore,
  upsertEntry,
} from "../../src/entry-write.js";
import type { MemoryResult } from "../../src/store.js";

function entry(overrides: Partial<EntryRecord> = {}): EntryRecord {
  return {
    name: "use pnpm",
    description: "Use pnpm",
    type: "preference",
    body: "Use pnpm for installs.",
    createdAt: "2026-01-01T00:00:00.000Z",
    modifiedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storeWith(handlers: {
  readonly upsert?: (input: EntryUpsertInput) => Promise<MemoryResult<EntryUpsertOutcome>>;
  readonly delete?: (needle: string) => Promise<MemoryResult<EntryDeleteOutcome>>;
  readonly indexLimit?: number;
}): {
  readonly store: EntryWriteStore;
  readonly upsertInputs: EntryUpsertInput[];
  readonly deleteNeedles: string[];
} {
  const upsertInputs: EntryUpsertInput[] = [];
  const deleteNeedles: string[] = [];
  const store: EntryWriteStore = {
    dir: "/data/domains/self/entries",
    indexLimit: handlers.indexLimit ?? 12_000,
    upsert: async (input) => {
      upsertInputs.push(input);
      if (handlers.upsert === undefined) throw new Error("unexpected upsert");
      return handlers.upsert(input);
    },
    delete: async (needle) => {
      deleteNeedles.push(needle);
      if (handlers.delete === undefined) throw new Error("unexpected delete");
      return handlers.delete(needle);
    },
  };
  return { store, upsertInputs, deleteNeedles };
}

function fakeProvenance(): {
  readonly recorded: Array<{ dir: string; name: string; level: string; source: string }>;
  readonly removed: Array<{ dir: string; name: string }>;
  readonly provenance: {
    record(
      target: { dir: string; name: string },
      level: "manual",
      source: "upsert" | "confirm" | "curate-heuristic" | "curate-model" | "legacy",
    ): Promise<{ ok: true }>;
    remove(target: { dir: string; name: string }): Promise<{ ok: true }>;
  };
} {
  const recorded: Array<{ dir: string; name: string; level: string; source: string }> = [];
  const removed: Array<{ dir: string; name: string }> = [];
  return {
    recorded,
    removed,
    provenance: {
      record: async (target, level, source) => {
        recorded.push({ dir: target.dir, name: target.name, level, source });
        return { ok: true };
      },
      remove: async (target) => {
        removed.push({ dir: target.dir, name: target.name });
        return { ok: true };
      },
    },
  };
}

function fakeChangeLog(
  append: (input: ChangeInput) => Promise<unknown> = async () => ({ ok: true }),
): {
  readonly calls: ChangeInput[];
  readonly changeLog: { append(input: ChangeInput): Promise<unknown> };
} {
  const calls: ChangeInput[] = [];
  return {
    calls,
    changeLog: {
      append: async (input) => {
        calls.push(input);
        return append(input);
      },
    },
  };
}

function fakeUsage(): {
  readonly deleted: Array<[string, string]>;
  readonly usage: { deleteEntry(dir: string, name: string): Promise<void> };
} {
  const deleted: Array<[string, string]> = [];
  return {
    deleted,
    usage: {
      deleteEntry: async (dir, name) => {
        deleted.push([dir, name]);
      },
    },
  };
}

describe("describeLocation", () => {
  it("uses one canonical label for every location kind", () => {
    expect(describeLocation("profile")).toBe("profile");
    expect(describeLocation("global")).toBe("global");
    expect(describeLocation("self")).toBe("domain self");
    expect(describeLocation("pi-plugin")).toBe("domain pi-plugin");
  });
});

describe("upsertEntry", () => {
  it("saves a new entry with provenance, change log, capacity and refresh", async () => {
    const saved = entry();
    const { store, upsertInputs } = storeWith({
      upsert: async () => ({
        ok: true,
        value: { action: "added", entry: saved, indexUsage: 1_200, file: "/x/use-pnpm.md" },
      }),
    });
    const provenance = fakeProvenance();
    const log = fakeChangeLog();
    const onChanged = vi.fn(async () => undefined);
    const outcome = await upsertEntry(
      store,
      "self",
      { name: "use pnpm", description: "Use pnpm", category: "preference", content: saved.body },
      {
        provenance: provenance.provenance,
        changeLog: log.changeLog,
        source: "curate-heuristic",
        onChanged,
      },
    );
    expect(outcome).toMatchObject({
      ok: true,
      action: "added",
      indexUsage: 1_200,
      message:
        "Saved in domain self (preference). Index usage 1,200 / 12,000 characters (10%). This change takes effect in a new session or after compaction.",
    });
    expect(upsertInputs).toEqual([
      { name: "use pnpm", description: "Use pnpm", type: "preference", body: saved.body },
    ]);
    expect(provenance.recorded).toEqual([
      { dir: store.dir, name: "use pnpm", level: "manual", source: "curate-heuristic" },
    ]);
    expect(log.calls).toEqual([
      {
        scope: "domain",
        operation: "upsert",
        oldContent: null,
        newContent: saved.body,
        oldCategory: null,
        newCategory: "preference",
        name: "use pnpm",
        oldDescription: null,
        newDescription: "Use pnpm",
        storePath: store.dir,
      },
    ]);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("replaces an entry, quotes the old fields and includes near-full capacity hints", async () => {
    const previous = entry({ body: "Old body.", description: "Old description" });
    const saved = entry({ body: "New body." });
    const { store } = storeWith({
      upsert: async () => ({
        ok: true,
        value: { action: "replaced", entry: saved, previous, indexUsage: 10_800, file: "/x.md" },
      }),
    });
    const log = fakeChangeLog();
    const outcome = await upsertEntry(
      store,
      "global",
      { name: "use pnpm", description: "Use pnpm", category: "preference", content: "New body." },
      { changeLog: log.changeLog },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.message).toBe(
      "Updated in global (preference). Index usage 10,800 / 12,000 characters (90%, near full; /dual-mem audit lists candidates). This change takes effect in a new session or after compaction.",
    );
    expect(log.calls[0]).toMatchObject({
      scope: "global",
      operation: "upsert",
      oldContent: "Old body.",
      newContent: "New body.",
      oldCategory: "preference",
      newCategory: "preference",
      oldDescription: "Old description",
      newDescription: "Use pnpm",
    });
  });

  it("leaves the change log untouched when the write is unchanged", async () => {
    const saved = entry();
    const { store } = storeWith({
      upsert: async () => ({
        ok: true,
        value: { action: "unchanged", entry: saved, indexUsage: 24, file: "/x.md" },
      }),
    });
    const log = fakeChangeLog();
    const provenance = fakeProvenance();
    const outcome = await upsertEntry(
      store,
      "profile",
      { name: "use pnpm", category: "preference", content: saved.body },
      { provenance: provenance.provenance, changeLog: log.changeLog },
    );
    expect(outcome).toEqual({
      ok: true,
      action: "unchanged",
      entry: saved,
      indexUsage: 24,
      message:
        "Unchanged in profile (preference). Index usage 24 / 12,000 characters (0%). Already saved; no changes written.",
    });
    expect(log.calls).toEqual([]);
    expect(provenance.recorded).toHaveLength(1);
  });

  it("keeps the saved entry when the change log and refresh hook fail", async () => {
    const saved = entry();
    const { store } = storeWith({
      upsert: async () => ({
        ok: true,
        value: { action: "added", entry: saved, indexUsage: 24, file: "/x.md" },
      }),
    });
    const log = fakeChangeLog(async () => {
      throw new Error("disk full");
    });
    const outcome = await upsertEntry(
      store,
      "self",
      { name: "use pnpm", category: "preference", content: saved.body },
      {
        changeLog: log.changeLog,
        onChanged: () => {
          throw new Error("refresh failed");
        },
      },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.message).toBe(
      "Saved in domain self (preference). Index usage 24 / 12,000 characters (0%). This change takes effect in a new session or after compaction. The change log could not be written.",
    );
    expect(log.calls).toHaveLength(1);
  });

  it("returns the canonical failure with candidates and no side effects", async () => {
    const { store } = storeWith({
      upsert: async () => ({
        ok: false,
        code: "E_CAPACITY",
        message: "The index would reach 20 characters and pass its 10-character budget.",
        candidates: ["1. existing entry"],
      }),
    });
    const provenance = fakeProvenance();
    const log = fakeChangeLog();
    const onChanged = vi.fn(async () => undefined);
    const outcome = await upsertEntry(
      store,
      "self",
      { name: "use pnpm", category: "preference", content: "Use pnpm." },
      { provenance: provenance.provenance, changeLog: log.changeLog, onChanged },
    );
    expect(outcome).toEqual({
      ok: false,
      code: "E_CAPACITY",
      candidates: ["1. existing entry"],
      message:
        "Not saved in domain self (preference). The index would reach 20 characters and pass its 10-character budget.",
    });
    expect(provenance.recorded).toEqual([]);
    expect(log.calls).toEqual([]);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("wraps unexpected store errors without leaking the pipeline", async () => {
    const { store } = storeWith({
      upsert: async () => {
        throw new Error("boom");
      },
    });
    const outcome = await upsertEntry(store, "global", {
      name: "use pnpm",
      category: "preference",
      content: "Use pnpm.",
    });
    expect(outcome).toEqual({
      ok: false,
      message: "Unexpected error while saving memory: Error: boom",
    });
  });
});

describe("deleteEntry", () => {
  it("deletes an entry with provenance, change log, usage cleanup, capacity and refresh", async () => {
    const deleted = entry();
    const { store, deleteNeedles } = storeWith({
      delete: async () => ({
        ok: true,
        value: { deleted, indexUsage: 12_000 },
      }),
    });
    const provenance = fakeProvenance();
    const log = fakeChangeLog();
    const usage = fakeUsage();
    const onChanged = vi.fn(async () => undefined);
    const outcome = await deleteEntry(store, "global", "use pnpm", {
      provenance: provenance.provenance,
      changeLog: log.changeLog,
      usage: usage.usage,
      onChanged,
    });
    expect(deleteNeedles).toEqual(["use pnpm"]);
    expect(outcome).toEqual({
      ok: true,
      deleted,
      indexUsage: 12_000,
      message:
        "Deleted from global: use pnpm (moved to trash). Index usage 12,000 / 12,000 characters (100%, full; merge or delete entries first; /dual-mem audit lists candidates). This change takes effect in a new session or after compaction.",
    });
    expect(provenance.removed).toEqual([{ dir: store.dir, name: "use pnpm" }]);
    expect(log.calls).toEqual([
      {
        scope: "global",
        operation: "delete",
        oldContent: deleted.body,
        newContent: null,
        oldCategory: "preference",
        newCategory: null,
        name: "use pnpm",
        oldDescription: "Use pnpm",
        newDescription: null,
        storePath: store.dir,
      },
    ]);
    expect(usage.deleted).toEqual([[store.dir, "use pnpm"]]);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("tolerates change-log and refresh failures after deleting", async () => {
    const deleted = entry();
    const { store } = storeWith({
      delete: async () => ({ ok: true, value: { deleted, indexUsage: 10 } }),
    });
    const log = fakeChangeLog(async () => {
      throw new Error("read-only");
    });
    const outcome = await deleteEntry(store, "pi-plugin", "use pnpm", {
      changeLog: log.changeLog,
      onChanged: async () => {
        throw new Error("refresh failed");
      },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.message).toBe(
      "Deleted from domain pi-plugin: use pnpm (moved to trash). Index usage 10 / 12,000 characters (0%). This change takes effect in a new session or after compaction. The change log could not be written.",
    );
  });

  it("returns the canonical failure with candidates and no side effects", async () => {
    const { store } = storeWith({
      delete: async () => ({
        ok: false,
        code: "E_AMBIGUOUS",
        message: '"pnpm" matches 2 entries. The library is unchanged.',
        candidates: ["1. use pnpm always", "2. use pnpm in CI"],
      }),
    });
    const provenance = fakeProvenance();
    const log = fakeChangeLog();
    const usage = fakeUsage();
    const onChanged = vi.fn(async () => undefined);
    const outcome = await deleteEntry(store, "pi-plugin", "pnpm", {
      provenance: provenance.provenance,
      changeLog: log.changeLog,
      usage: usage.usage,
      onChanged,
    });
    expect(outcome).toEqual({
      ok: false,
      code: "E_AMBIGUOUS",
      candidates: ["1. use pnpm always", "2. use pnpm in CI"],
      message:
        'Not deleted from domain pi-plugin. "pnpm" matches 2 entries. The library is unchanged.',
    });
    expect(provenance.removed).toEqual([]);
    expect(log.calls).toEqual([]);
    expect(usage.deleted).toEqual([]);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("wraps unexpected store errors", async () => {
    const { store } = storeWith({
      delete: async () => {
        throw new Error("broken store");
      },
    });
    const outcome = await deleteEntry(store, "self", "use pnpm");
    expect(outcome).toEqual({
      ok: false,
      message: "Unexpected error while deleting memory: Error: broken store",
    });
  });
});
