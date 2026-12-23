/**
 * Capture view and clear safety: strict reads, validated deletion, skipped
 * files, path containment and project dream-lock coordination.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CaptureRecord, CaptureStore } from "../../src/capture-store.js";

import { probeSymlinkCapability } from "../support/symlink-capability.js";

// Skip when the OS refuses symlink creation; probeSymlinkCapability().reason names the cause.
const symlinksUnsupported = !probeSymlinkCapability().supported;

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pi-dual-mem-capture-clean-")));
  roots.push(dataDir);
  return { dataDir, store: new CaptureStore(dataDir) };
}

function record(id: string, index: number, overrides: Partial<CaptureRecord> = {}): CaptureRecord {
  return {
    v: 1,
    id,
    projectKey: "project-key",
    root: "/repo",
    cwd: "/repo",
    sessionId: "session-1",
    createdAt: `2026-12-20T00:00:${String(index).padStart(2, "0")}.000Z`,
    kind: "tool",
    tool: { name: "read", outcome: "ok", path: `/repo/src/${id}.ts` },
    ...overrides,
  };
}

async function writeRecord(
  dir: string,
  value: CaptureRecord | string,
  name?: string,
): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, name ?? `${typeof value === "string" ? "bad" : value.id}.json`);
  await writeFile(file, typeof value === "string" ? value : JSON.stringify(value), "utf8");
  return file;
}

describe("capture store inspect and clear", () => {
  it("inspects bounded active records with archive counts", async () => {
    const { store } = await setup();
    const recordsDir = store.recordsDir("project-key");
    const archiveDir = store.archiveDir("project-key");
    for (let index = 0; index < 6; index += 1) {
      await writeRecord(recordsDir, record(`rec-0${index}`, index));
    }
    await writeRecord(archiveDir, record("arc-01", 1));
    await writeRecord(archiveDir, record("arc-02", 2));

    const result = await store.inspect("project-key", { window: 3 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.active).toBe(6);
    expect(result.archive).toBe(2);
    expect(result.outsideWindow).toBe(3);
    expect(result.window).toBe(3);
    expect(result.records.map((item) => item.id)).toEqual([
      "rec-00",
      "rec-01",
      "rec-02",
      "rec-03",
      "rec-04",
      "rec-05",
    ]);
  });

  it.skipIf(symlinksUnsupported)(
    "fails closed on corrupt, other-project and symlink capture records",
    async () => {
      const { dataDir, store } = await setup();
      const recordsDir = store.recordsDir("project-key");
      await writeRecord(recordsDir, "{not-json", "corrupt.json");
      expect(await store.inspect("project-key")).toMatchObject({
        ok: false,
        message: expect.stringContaining("corrupted"),
      });

      await rm(join(recordsDir, "corrupt.json"));
      await writeRecord(recordsDir, record("other", 1, { projectKey: "other-key" }));
      expect(await store.inspect("project-key")).toMatchObject({
        ok: false,
        message: expect.stringContaining("another project"),
      });

      await rm(join(recordsDir, "other.json"));
      const outside = join(dataDir, "outside.json");
      await writeFile(outside, JSON.stringify(record("linked", 1)), "utf8");
      await symlink(outside, join(recordsDir, "linked.json"), "file");
      expect(await store.inspect("project-key")).toMatchObject({
        ok: false,
        message: expect.stringContaining("not a regular file"),
      });
    },
  );

  it.skipIf(symlinksUnsupported)(
    "clears only validated active records and reports skipped files",
    async () => {
      const { dataDir, store } = await setup();
      const recordsDir = store.recordsDir("project-key");
      const archiveDir = store.archiveDir("project-key");
      await writeRecord(recordsDir, record("keep-active", 1));
      await writeRecord(recordsDir, "plain notes", "notes.txt");
      await writeRecord(recordsDir, "{bad", "bad.json");
      await writeRecord(recordsDir, record("other", 2, { projectKey: "other-key" }));
      const outside = join(dataDir, "outside.json");
      await writeFile(outside, JSON.stringify(record("outside", 3)), "utf8");
      await symlink(outside, join(recordsDir, "linked.json"), "file");
      await writeRecord(archiveDir, record("archived", 4));
      await writeRecord(archiveDir, "keep archive notes", "keep.txt");

      const result = await store.clear("project-key", { sessionId: "clear-session" });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.removed).toEqual(["keep-active.json"]);
      expect(result.removedArchive).toEqual([]);
      expect(result.skipped.map((item) => item.reason).sort()).toEqual(
        ["invalid-record", "non-json", "not-regular-file", "other-project"].sort(),
      );
      expect((await readdir(recordsDir)).sort()).toEqual(
        ["bad.json", "linked.json", "notes.txt", "other.json"].sort(),
      );
      expect((await readdir(archiveDir)).sort()).toEqual(["archived.json", "keep.txt"]);
      expect((await readdir(store.dirFor("project-key"))).sort()).toEqual(["archive", "records"]);
    },
  );

  it("clears archived records only when explicitly requested", async () => {
    const { store } = await setup();
    const recordsDir = store.recordsDir("project-key");
    const archiveDir = store.archiveDir("project-key");
    await writeRecord(recordsDir, record("active", 1));
    await writeRecord(archiveDir, record("archived", 2));
    await writeRecord(archiveDir, "keep", "keep.txt");

    const activeOnly = await store.clear("project-key", { sessionId: "clear-active" });
    expect(activeOnly.ok).toBe(true);
    if (!activeOnly.ok) return;
    expect(activeOnly.removed).toEqual(["active.json"]);
    expect(activeOnly.removedArchive).toEqual([]);
    expect(await readdir(archiveDir)).toEqual(["archived.json", "keep.txt"].sort());

    const withArchive = await store.clear("project-key", {
      archive: true,
      sessionId: "clear-archive",
    });
    expect(withArchive.ok).toBe(true);
    if (!withArchive.ok) return;
    expect(withArchive.removed).toEqual([]);
    expect(withArchive.removedArchive).toEqual(["archived.json"]);
    expect(withArchive.skipped).toEqual([
      { directory: "archive", name: "keep.txt", reason: "non-json" },
    ]);
    expect(await readdir(archiveDir)).toEqual(["keep.txt"]);
  });

  it("fails closed while the project dream lock is busy and releases its own lock", async () => {
    const { store } = await setup();
    const recordsDir = store.recordsDir("project-key");
    await writeRecord(recordsDir, record("active", 1));
    const held = await store.acquireDreamLock("project-key", "dream-session");
    expect(held.ok).toBe(true);
    if (!held.ok) return;
    try {
      const blocked = await store.clear("project-key", { sessionId: "clear-session" });
      expect(blocked).toMatchObject({
        ok: false,
        message: expect.stringContaining("Nothing was deleted"),
      });
      expect(await readdir(recordsDir)).toEqual(["active.json"]);
    } finally {
      await held.release();
    }

    const cleared = await store.clear("project-key", { sessionId: "clear-session" });
    expect(cleared).toMatchObject({ ok: true, removed: ["active.json"] });
    expect((await readdir(store.dirFor("project-key"))).sort()).toEqual(["records"]);
  });

  it("reports partial removal when the dream lock is lost mid-clear", async () => {
    const { store } = await setup();
    const recordsDir = store.recordsDir("project-key");
    await writeRecord(recordsDir, record("first", 1));
    await writeRecord(recordsDir, record("second", 2));
    let checks = 0;
    const release = vi.fn(async () => {});
    const acquire = vi.spyOn(store, "acquireDreamLock").mockResolvedValue({
      ok: true,
      verify: async () => {
        checks += 1;
        return checks <= 2;
      },
      release,
    });
    const result = await store.clear("project-key", { sessionId: "clear-session" });
    expect(result).toMatchObject({
      ok: false,
      removed: { active: 1, archive: 0 },
      message: expect.stringContaining("after removing 1 record(s)"),
    });
    expect(await readdir(recordsDir)).toEqual(["second.json"]);
    expect(release).toHaveBeenCalledTimes(1);
    acquire.mockRestore();
  });

  it("returns empty success without creating directories when no capture data exists", async () => {
    const { dataDir, store } = await setup();
    const result = await store.clear("project-key", { sessionId: "clear-session" });
    expect(result).toEqual({ ok: true, removed: [], removedArchive: [], skipped: [] });
    expect(await readdir(dataDir)).toEqual([]);
  });

  it.skipIf(symlinksUnsupported)(
    "rejects unsafe project keys and symlinked project directories",
    async () => {
      const { dataDir, store } = await setup();
      expect(await store.inspect("..")).toMatchObject({
        ok: false,
        message: expect.stringContaining("Refusing capture path"),
      });
      expect(await store.clear("", { sessionId: "clear-session" })).toMatchObject({
        ok: false,
        message: expect.stringContaining("Refusing capture path"),
      });

      const capturesRoot = join(dataDir, "captures");
      const outsideRoot = await mkdtemp(join(tmpdir(), "pi-dual-mem-capture-outside-"));
      roots.push(outsideRoot);
      await mkdir(capturesRoot, { recursive: true });
      const outsideRecord = join(outsideRoot, "escaped.json");
      await writeFile(outsideRecord, JSON.stringify(record("escaped", 1)), "utf8");
      await symlink(outsideRoot, join(capturesRoot, "project-key"), "dir");

      expect(await store.inspect("project-key")).toMatchObject({
        ok: false,
        message: expect.stringContaining("symbolic link"),
      });
      expect(await store.clear("project-key", { sessionId: "clear-session" })).toMatchObject({
        ok: false,
        message: expect.stringContaining("symbolic link"),
      });
      expect(await readdir(outsideRoot)).toEqual(["escaped.json"]);
    },
  );

  it("rejects malformed nested and optional capture fields without deleting them", async () => {
    const { store } = await setup();
    const recordsDir = store.recordsDir("project-key");
    const archiveDir = store.archiveDir("project-key");
    const malformed = [
      ["bad-tool-null", { ...record("bad-tool-null", 1), tool: null }],
      ["bad-tool-name", { ...record("bad-tool-name", 2), tool: { name: 7, outcome: "ok" } }],
      [
        "bad-tool-outcome",
        { ...record("bad-tool-outcome", 3), tool: { name: "read", outcome: "okay" } },
      ],
      [
        "bad-tool-path",
        {
          ...record("bad-tool-path", 4),
          tool: { name: "read", outcome: "ok", path: null },
        },
      ],
      ["bad-tool-missing", { ...record("bad-tool-missing", 5), tool: undefined }],
      ["bad-text", { ...record("bad-text", 6), kind: "user", text: 42 }],
      [
        "bad-thinking",
        {
          ...record("bad-thinking", 7),
          kind: "assistant",
          text: undefined,
          thinking: null,
        },
      ],
      ["bad-root", { ...record("bad-root", 8), root: null }],
      ["bad-cwd", { ...record("bad-cwd", 9), cwd: 99 }],
    ] as const;

    const archiveMalformed = await writeRecord(archiveDir, {
      ...record("bad-archive", 10),
      tool: { name: "read", outcome: "ok", path: 7 },
    } as unknown as CaptureRecord);
    expect(await store.inspect("project-key")).toMatchObject({
      ok: false,
      message: expect.stringContaining("Capture record is invalid"),
    });
    await rm(archiveMalformed);

    for (const [_id, value] of malformed) {
      const file = await writeRecord(recordsDir, value as unknown as CaptureRecord);
      expect(await store.inspect("project-key")).toMatchObject({
        ok: false,
        message: expect.stringContaining(`Capture record is invalid: ${file}`),
      });
      await rm(file);
    }

    const activeNames: string[] = [];
    for (const [id, value] of malformed) {
      await writeRecord(recordsDir, value as unknown as CaptureRecord);
      activeNames.push(`${id}.json`);
    }
    await writeRecord(archiveDir, {
      ...record("bad-archive", 10),
      tool: { name: "read", outcome: "ok", path: 7 },
    } as unknown as CaptureRecord);

    const cleared = await store.clear("project-key", {
      archive: true,
      sessionId: "clear-session",
    });
    expect(cleared).toMatchObject({ ok: true, removed: [], removedArchive: [] });
    if (!cleared.ok) return;
    expect(cleared.skipped).toHaveLength(activeNames.length + 1);
    expect(cleared.skipped).toEqual(
      expect.arrayContaining([
        ...activeNames.map((name) => ({
          directory: "records",
          name,
          reason: "invalid-record",
        })),
        { directory: "archive", name: "bad-archive.json", reason: "invalid-record" },
      ]),
    );
    expect((await readdir(recordsDir)).sort()).toEqual(activeNames.sort());
    expect(await readdir(archiveDir)).toEqual(["bad-archive.json"]);
  });

  it.skipIf(symlinksUnsupported)(
    "fails closed for symlinked captures, records and archive directories",
    async () => {
      const capturesCase = await setup();
      const capturesOutside = await mkdtemp(join(tmpdir(), "pi-dual-mem-capture-outside-"));
      roots.push(capturesOutside);
      await writeRecord(join(capturesOutside, "project-key", "records"), record("escaped", 1));
      await symlink(capturesOutside, join(capturesCase.dataDir, "captures"), "dir");
      expect(await capturesCase.store.inspect("project-key")).toMatchObject({
        ok: false,
        message: expect.stringContaining("captures root is a symbolic link"),
      });
      expect(
        await capturesCase.store.clear("project-key", { sessionId: "clear-session" }),
      ).toMatchObject({
        ok: false,
        message: expect.stringContaining("symbolic link"),
      });
      expect(await readdir(join(capturesOutside, "project-key", "records"))).toEqual([
        "escaped.json",
      ]);

      const recordsCase = await setup();
      const recordsOutside = await mkdtemp(join(tmpdir(), "pi-dual-mem-capture-outside-"));
      roots.push(recordsOutside);
      await writeRecord(recordsOutside, record("escaped-records", 1));
      await mkdir(recordsCase.store.dirFor("project-key"), { recursive: true });
      await symlink(recordsOutside, recordsCase.store.recordsDir("project-key"), "dir");
      expect(await recordsCase.store.inspect("project-key")).toMatchObject({
        ok: false,
        message: expect.stringContaining("records directory is a symbolic link"),
      });
      expect(
        await recordsCase.store.clear("project-key", { sessionId: "clear-session" }),
      ).toMatchObject({
        ok: false,
        message: expect.stringContaining("symbolic link"),
      });
      expect(await readdir(recordsOutside)).toEqual(["escaped-records.json"]);

      const archiveCase = await setup();
      await writeRecord(archiveCase.store.recordsDir("project-key"), record("active", 1));
      const archiveOutside = await mkdtemp(join(tmpdir(), "pi-dual-mem-capture-outside-"));
      roots.push(archiveOutside);
      await writeRecord(archiveOutside, record("archived", 2));
      await symlink(archiveOutside, archiveCase.store.archiveDir("project-key"), "dir");
      expect(await archiveCase.store.inspect("project-key")).toMatchObject({
        ok: false,
        message: expect.stringContaining("archive directory is a symbolic link"),
      });
      expect(
        await archiveCase.store.clear("project-key", {
          archive: true,
          sessionId: "clear-session",
        }),
      ).toMatchObject({ ok: false, message: expect.stringContaining("symbolic link") });
      expect(await readdir(archiveCase.store.recordsDir("project-key"))).toEqual(["active.json"]);
      expect(await readdir(archiveOutside)).toEqual(["archived.json"]);
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "fails closed for unreadable capture directories and record files",
    async () => {
      const { store } = await setup();
      const recordsDir = store.recordsDir("project-key");
      const archiveDir = store.archiveDir("project-key");
      const activeFile = await writeRecord(recordsDir, record("active", 1));
      await writeRecord(archiveDir, record("archived", 2));

      await chmod(recordsDir, 0o000);
      try {
        expect(await store.inspect("project-key")).toMatchObject({
          ok: false,
          message: expect.stringContaining("records directory is unreadable"),
        });
        expect(await store.clear("project-key", { sessionId: "clear-session" })).toMatchObject({
          ok: false,
          message: expect.stringContaining("readable"),
        });
      } finally {
        await chmod(recordsDir, 0o755);
      }
      expect(await readdir(recordsDir)).toEqual(["active.json"]);

      await chmod(activeFile, 0o000);
      try {
        expect(await store.inspect("project-key")).toMatchObject({
          ok: false,
          message: expect.stringContaining("Capture record is unreadable"),
        });
        expect(await store.clear("project-key", { sessionId: "clear-session" })).toMatchObject({
          ok: true,
          removed: [],
          removedArchive: [],
          skipped: [{ directory: "records", name: "active.json", reason: "unreadable" }],
        });
      } finally {
        await chmod(activeFile, 0o644);
      }
      expect(await readdir(recordsDir)).toEqual(["active.json"]);

      await chmod(archiveDir, 0o000);
      try {
        expect(await store.inspect("project-key")).toMatchObject({
          ok: false,
          message: expect.stringMatching(/unreadable.*archive/),
        });
        expect(
          await store.clear("project-key", { archive: true, sessionId: "clear-session" }),
        ).toMatchObject({ ok: false, message: expect.stringContaining("readable") });
      } finally {
        await chmod(archiveDir, 0o755);
      }
      expect(await readdir(recordsDir)).toEqual(["active.json"]);
      expect(await readdir(archiveDir)).toEqual(["archived.json"]);
    },
  );
});
