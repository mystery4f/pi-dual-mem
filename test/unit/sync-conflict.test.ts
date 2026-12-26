/**
 * Unit tests for the shared Syncthing conflict module: name parsing, directory
 * scanning, the generic merge protocol (identical / merged / conflict) and the
 * failure path that leaves both files untouched.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ConflictRecordCodec,
  type ConflictVerdict,
  isConflictCopyName,
  mergeConflictCopies,
  parseConflictName,
  sameRecord,
  scanConflictCopies,
  stableStringify,
} from "../../src/store/sync-conflict.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function makeDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-sync-conflict-"));
  roots.push(root);
  return root;
}

interface Sample {
  readonly id: string;
  readonly updatedAt: string;
  readonly status: string;
}

const sampleCodec: ConflictRecordCodec<Sample> = {
  parse: (text) => {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null) return undefined;
      const value = parsed as Record<string, unknown>;
      if (typeof value.id !== "string" || typeof value.updatedAt !== "string") return undefined;
      if (typeof value.status !== "string") return undefined;
      return { id: value.id, updatedAt: value.updatedAt, status: value.status };
    } catch {
      return undefined;
    }
  },
  compare: (canonical, copy): ConflictVerdict<Sample> => {
    if (canonical === undefined) return { kind: "merged", record: copy };
    if (sameRecord(canonical, copy)) return { kind: "identical" };
    if (canonical.status !== copy.status) return { kind: "conflict", reason: "status diverged" };
    return { kind: "merged", record: copy.updatedAt > canonical.updatedAt ? copy : canonical };
  },
  serialize: (record) => `${JSON.stringify(record, null, 2)}\n`,
};

describe("parseConflictName", () => {
  it("parses a Syncthing conflict copy name", () => {
    expect(parseConflictName("rev-2.sync-conflict-20261224-004145-ABCD123.json")).toEqual({
      originalName: "rev-2.json",
      at: "2026-12-24T00:41:45",
      host: "ABCD123",
    });
  });

  it("parses markdown copies and keeps dots in the original name", () => {
    expect(parseConflictName("rtk-lint.v2.sync-conflict-20260101-120000-my-host.md")).toEqual({
      originalName: "rtk-lint.v2.md",
      at: "2026-01-01T12:00:00",
      host: "my-host",
    });
  });

  it("marks only well-formed json and md copies as store conflict copies", () => {
    expect(isConflictCopyName("rev-2.sync-conflict-20261224-004145-ABCD123.json")).toBe(true);
    expect(isConflictCopyName("fact.sync-conflict-20261224-004145-ABCD123.md")).toBe(true);
    expect(isConflictCopyName("rev-2.json")).toBe(false);
    expect(isConflictCopyName("rev-2.sync-conflict-20261224-ABCD123.json")).toBe(false);
  });

  it("rejects ordinary files, other extensions and malformed markers", () => {
    expect(parseConflictName("rev-2.json")).toBeUndefined();
    expect(parseConflictName("changes-x.sync-conflict-20260101-120000-ABC.jsonl")).toBeUndefined();
    expect(parseConflictName("rev-2.sync-conflict-20261224-ABCD123.json")).toBeUndefined();
    expect(parseConflictName("rev-2.sync-conflict-20261224-004145-.json")).toBeUndefined();
  });
});

describe("scanConflictCopies", () => {
  it("groups copies by original file and filters by extension", async () => {
    const dir = await makeDir();
    await writeFile(join(dir, "a.json"), "{}", "utf8");
    await writeFile(join(dir, "a.sync-conflict-20261224-004145-H1.json"), "{}", "utf8");
    await writeFile(join(dir, "a.sync-conflict-20261225-004145-H2.json"), "{}", "utf8");
    await writeFile(join(dir, "b.sync-conflict-20261224-004145-H1.json"), "{}", "utf8");
    await writeFile(join(dir, "c.sync-conflict-20261224-004145-H1.md"), "x", "utf8");

    const groups = await scanConflictCopies(dir, ".json");
    expect(groups.map((group) => group.originalName)).toEqual(["a.json", "b.json"]);
    expect(groups[0]?.copies.map((copy) => copy.name)).toEqual([
      "a.sync-conflict-20261224-004145-H1.json",
      "a.sync-conflict-20261225-004145-H2.json",
    ]);
    expect(groups[1]?.originalPath).toBe(join(dir, "b.json"));
  });

  it("returns an empty scan for a missing directory", async () => {
    const dir = await makeDir();
    expect(await scanConflictCopies(join(dir, "absent"), ".json")).toEqual([]);
  });
});

describe("mergeConflictCopies", () => {
  it("deletes an identical copy", async () => {
    const dir = await makeDir();
    const record: Sample = { id: "a", updatedAt: "2026-12-24T00:00:00.000Z", status: "applied" };
    await writeFile(join(dir, "a.json"), `${JSON.stringify(record)}\n`, "utf8");
    await writeFile(
      join(dir, "a.sync-conflict-20261224-004145-H1.json"),
      `${JSON.stringify(record)}\n`,
      "utf8",
    );
    const report = await mergeConflictCopies(dir, ".json", sampleCodec);
    expect(report).toEqual({
      merged: ["a.sync-conflict-20261224-004145-H1.json"],
      conflicts: [],
      failed: [],
    });
    expect(await readdir(dir)).toEqual(["a.json"]);
  });

  it("writes the newer record to the canonical path and deletes the copy", async () => {
    const dir = await makeDir();
    await writeFile(
      join(dir, "a.json"),
      `${JSON.stringify({ id: "a", updatedAt: "2026-12-24T00:00:00.000Z", status: "applied" })}\n`,
      "utf8",
    );
    await writeFile(
      join(dir, "a.sync-conflict-20261224-004145-H1.json"),
      `${JSON.stringify({ id: "a", updatedAt: "2026-12-25T00:00:00.000Z", status: "applied" })}\n`,
      "utf8",
    );
    const report = await mergeConflictCopies(dir, ".json", sampleCodec);
    expect(report.merged).toEqual(["a.sync-conflict-20261224-004145-H1.json"]);
    expect(report.conflicts).toEqual([]);
    expect(JSON.parse(await readFile(join(dir, "a.json"), "utf8"))).toEqual({
      id: "a",
      updatedAt: "2026-12-25T00:00:00.000Z",
      status: "applied",
    });
    expect(await readdir(dir)).toEqual(["a.json"]);
  });

  it("leaves both files untouched for a diverging copy", async () => {
    const dir = await makeDir();
    await writeFile(
      join(dir, "a.json"),
      `${JSON.stringify({ id: "a", updatedAt: "2026-12-24T00:00:00.000Z", status: "applied" })}\n`,
      "utf8",
    );
    const copyName = "a.sync-conflict-20261224-004145-H1.json";
    await writeFile(
      join(dir, copyName),
      `${JSON.stringify({ id: "a", updatedAt: "2026-12-25T00:00:00.000Z", status: "rejected" })}\n`,
      "utf8",
    );
    const report = await mergeConflictCopies(dir, ".json", sampleCodec);
    expect(report.merged).toEqual([]);
    expect(report.failed).toEqual([]);
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0]?.copies.map((copy) => copy.name)).toEqual([copyName]);
    expect((await readdir(dir)).sort()).toEqual(["a.json", copyName]);
  });

  it("leaves an unreadable copy and the canonical file untouched and reports the failure", async () => {
    const dir = await makeDir();
    const canonical = `${JSON.stringify({ id: "a", updatedAt: "2026-12-24T00:00:00.000Z", status: "applied" })}\n`;
    await writeFile(join(dir, "a.json"), canonical, "utf8");
    const copyName = "a.sync-conflict-20261224-004145-H1.json";
    await writeFile(join(dir, copyName), "{bad json", "utf8");
    const report = await mergeConflictCopies(dir, ".json", sampleCodec);
    expect(report.merged).toEqual([]);
    expect(report.failed).toEqual([{ path: join(dir, copyName), reason: "Unreadable record" }]);
    expect(report.conflicts).toHaveLength(1);
    expect(await readFile(join(dir, "a.json"), "utf8")).toBe(canonical);
    expect((await readdir(dir)).sort()).toEqual(["a.json", copyName]);
  });

  it("restores a copy when the canonical file is missing", async () => {
    const dir = await makeDir();
    const copyName = "a.sync-conflict-20261224-004145-H1.json";
    await writeFile(
      join(dir, copyName),
      `${JSON.stringify({ id: "a", updatedAt: "2026-12-24T00:00:00.000Z", status: "pending" })}\n`,
      "utf8",
    );
    const report = await mergeConflictCopies(dir, ".json", sampleCodec);
    expect(report.merged).toEqual([copyName]);
    expect(await readdir(dir)).toEqual(["a.json"]);
  });
});

describe("stableStringify", () => {
  it("ignores key order and undefined values", () => {
    expect(stableStringify({ b: 1, a: 2, c: undefined })).toBe(stableStringify({ a: 2, b: 1 }));
    expect(sameRecord({ a: [1, { c: 3, b: 2 }] }, { a: [1, { b: 2, c: 3 }] })).toBe(true);
    expect(sameRecord({ a: 1 }, { a: 2 })).toBe(false);
  });
});
