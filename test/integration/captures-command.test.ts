/**
 * `/dual-mem captures` through the extension command seam: read-only bounded
 * view, confirmed active/archive clear, path/lock fail-closed behavior and
 * isolation from other memory stores.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

interface SeedRecord {
  id: string;
  projectKey?: string;
  createdAt: string;
  kind?: "user" | "tool" | "assistant";
  text?: string;
  tool?: {
    name: string;
    outcome: "ok" | "failed";
    path?: string;
    error?: string;
  };
}

async function setup(
  config: Record<string, unknown> = {},
  options: { createDataDir?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-captures-cmd-"));
  roots.push(root);
  const dataDir = join(root, "data");
  if (options.createDataDir !== false) await mkdir(dataDir, { recursive: true });
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    project: { key: "local" },
    ...config,
  });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root, dataDir, agentDir, fake };
}

interface RegisteredCommand {
  handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  getArgumentCompletions(prefix: string): Array<{ value: string; label?: string }> | null;
}

function commandOf(fake: ReturnType<typeof createFakePi>): RegisteredCommand {
  return fake.commands.get("dual-mem") as RegisteredCommand;
}

async function runCommand(
  fake: ReturnType<typeof createFakePi>,
  args: string,
  ctx: ReturnType<typeof createFakeContext>,
): Promise<{ message: string; type?: "info" | "warning" | "error" }> {
  await commandOf(fake).handler(args, ctx as unknown as ExtensionCommandContext);
  return ctx.testUi.notifications.at(-1) ?? { message: "" };
}

async function seedCapture(
  dataDir: string,
  projectKey: string,
  record: SeedRecord,
  directory: "records" | "archive" = "records",
): Promise<string> {
  const dir = join(dataDir, "captures", projectKey, directory);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${record.id}.json`);
  const { id, projectKey: recordKey = projectKey, createdAt, kind = "tool", text, tool } = record;
  await writeFile(
    file,
    JSON.stringify({
      v: 1,
      id,
      projectKey: recordKey,
      root: "/repo",
      cwd: "/repo",
      sessionId: "capture-session",
      createdAt,
      kind,
      ...(text === undefined ? {} : { text }),
      ...(tool === undefined ? {} : { tool }),
    }),
    "utf8",
  );
  return file;
}

function captureAt(id: string, index: number, overrides: Partial<SeedRecord> = {}): SeedRecord {
  return {
    id,
    createdAt: `2026-12-20T00:00:${String(index).padStart(2, "0")}.000Z`,
    kind: "tool",
    tool: { name: "read", outcome: "ok", path: `/repo/src/${id}.ts` },
    ...overrides,
  };
}

async function snapshotTree(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.set(`${path}/`, "dir");
        await walk(path);
      } else if (entry.isFile()) files.set(path, (await readFile(path)).toString("base64"));
    }
  };
  await walk(root);
  return files;
}

describe("/dual-mem captures", () => {
  it("shows a redacted bounded read-only view without writes or provider calls", async () => {
    const markerPath = join(
      tmpdir(),
      `pi-dual-mem-captures-semantic-${Date.now()}-${Math.random()}`,
    );
    roots.push(markerPath);
    const script = `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'called')`;
    const { root, dataDir, fake } = await setup({
      debug: { enabled: true },
      capture: { window: 3 },
      semantic: { provider: { command: process.execPath, args: ["-e", script] } },
    });
    await mkdir(join(dataDir, "global", "entries"), { recursive: true });
    await writeFile(join(dataDir, "global", "entries", "keep.md"), "keep", "utf8");
    await seedCapture(
      dataDir,
      "local",
      captureAt("rec-00", 0, {
        kind: "tool",
        tool: { name: "read", outcome: "ok", path: "/repo/src/a.ts" },
      }),
    );
    await seedCapture(
      dataDir,
      "local",
      captureAt("rec-01", 1, {
        kind: "user",
        text: "deploy password=supersecretvalue",
      }),
    );
    await seedCapture(
      dataDir,
      "local",
      captureAt("rec-02", 2, {
        kind: "tool",
        tool: { name: "bash", outcome: "failed", error: "boom token=supersecretvalue" },
      }),
    );
    await seedCapture(dataDir, "local", captureAt("rec-03", 3));
    await seedCapture(dataDir, "local", captureAt("rec-04", 4));
    await seedCapture(dataDir, "local", captureAt("arc-01", 5), "archive");
    const before = await snapshotTree(root);
    const ctx = createFakeContext({ cwd: root });

    const notification = await runCommand(fake, "captures", ctx);

    expect(notification.type).toBe("info");
    expect(notification.message).toContain("pi-dual-mem captures (read-only; nothing was changed)");
    expect(notification.message).toContain(
      "Active records: 5 (window: latest 3, outside window: 2)",
    );
    expect(notification.message).toContain("Archive records: 1");
    expect(notification.message).toContain(
      "Recent active records (showing 5 of 5, oldest to newest):",
    );
    expect(
      notification.message
        .split("\n")
        .filter((line) => line.includes("[backlog outside 3-record window]")),
    ).toHaveLength(2);
    expect(
      notification.message.split("\n").filter((line) => line.includes("[within window]")),
    ).toHaveLength(3);
    expect(notification.message).toContain("tool read (ok) - path /repo/src/rec-03.ts");
    expect(notification.message).toContain("[REDACTED]");
    expect(notification.message).not.toContain("supersecretvalue");
    expect(await snapshotTree(root)).toEqual(before);
    expect(
      await access(markerPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(
      await access(join(dataDir, "debug.log")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  it("bounds the listed records to the most recent 20", async () => {
    const { root, dataDir, fake } = await setup();
    for (let index = 0; index < 23; index += 1) {
      await seedCapture(
        dataDir,
        "local",
        captureAt(`rec-${String(index).padStart(2, "0")}`, index),
      );
    }
    const ctx = createFakeContext({ cwd: root });

    const notification = await runCommand(fake, "captures", ctx);

    expect(notification.type).toBe("info");
    expect(notification.message).toContain(
      "Active records: 23 (window: latest 120, outside window: 0)",
    );
    expect(notification.message).toContain(
      "Recent active records (showing 20 of 23, oldest to newest):",
    );
    expect(notification.message).not.toContain("rec-02.json");
    expect(notification.message).toContain("rec-03");
    expect(notification.message).toContain("rec-22");
  });

  it("requires confirmation and leaves records untouched on cancel or noninteractive clear", async () => {
    const { root, dataDir, fake } = await setup();
    await seedCapture(dataDir, "local", captureAt("active-01", 1));
    await seedCapture(dataDir, "local", captureAt("archived-01", 2), "archive");
    const before = await snapshotTree(root);

    const cancelledCtx = createFakeContext({ cwd: root, confirmResponses: [] });
    const cancelled = await runCommand(fake, "captures clear", cancelledCtx);
    expect(cancelled).toEqual({
      message: "Capture clear cancelled; nothing was deleted.",
      type: "info",
    });
    expect(cancelledCtx.testUi.confirmPrompts).toEqual([
      {
        title: "Clear capture records?",
        message: expect.stringContaining("Delete active capture records for project local"),
      },
    ]);
    expect(cancelledCtx.testUi.confirmPrompts[0]?.message).toContain("will be kept");
    expect(await snapshotTree(root)).toEqual(before);

    const noninteractiveCtx = createFakeContext({ cwd: root, hasUI: false });
    const noninteractive = await runCommand(fake, "captures clear archive", noninteractiveCtx);
    expect(noninteractive.type).toBe("warning");
    expect(noninteractive.message).toContain("requires interactive confirmation");
    expect(noninteractiveCtx.testUi.confirmPrompts).toEqual([]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("clears active records only after confirmation and preserves the archive", async () => {
    const { root, dataDir, fake } = await setup();
    await seedCapture(dataDir, "local", captureAt("active-01", 1));
    await seedCapture(dataDir, "local", captureAt("archived-01", 2), "archive");
    const ctx = createFakeContext({ cwd: root, confirmResponses: [true] });

    const notification = await runCommand(fake, "captures clear", ctx);

    expect(notification.type).toBe("info");
    expect(notification.message).toContain("Removed active capture records: 1");
    expect(notification.message).toContain("Archive records: kept (not requested)");
    expect(notification.message).toContain("Skipped files: none");
    expect(ctx.testUi.confirmPrompts).toHaveLength(1);
    expect(await readdir(join(dataDir, "captures", "local", "records"))).toEqual([]);
    expect(await readdir(join(dataDir, "captures", "local", "archive"))).toEqual([
      "archived-01.json",
    ]);
    expect((await readdir(join(dataDir, "captures", "local"))).sort()).toEqual([
      "archive",
      "records",
    ]);
  });

  it("clears archive only with the archive flag and preserves skipped and unrelated data", async () => {
    const { root, dataDir, fake } = await setup();
    const localRecords = join(dataDir, "captures", "local", "records");
    const localArchive = join(dataDir, "captures", "local", "archive");
    await seedCapture(dataDir, "local", captureAt("active-01", 1));
    await seedCapture(dataDir, "local", captureAt("archived-01", 2), "archive");
    await writeFile(join(localRecords, "notes.txt"), "keep notes", "utf8");
    await writeFile(join(localArchive, "keep.txt"), "keep archive notes", "utf8");
    const otherRecord = await seedCapture(
      dataDir,
      "other",
      captureAt("other-01", 3, { projectKey: "other" }),
    );
    await mkdir(join(dataDir, "global", "entries"), { recursive: true });
    const globalEntry = join(dataDir, "global", "entries", "keep.md");
    await writeFile(globalEntry, "global memory untouched", "utf8");
    const otherBefore = await readFile(otherRecord, "utf8");
    const ctx = createFakeContext({ cwd: root, confirmResponses: [true] });

    const notification = await runCommand(fake, "captures clear archive", ctx);

    expect(notification.type).toBe("info");
    expect(notification.message).toContain("Removed active capture records: 1");
    expect(notification.message).toContain("Removed archived capture records: 1");
    expect(notification.message).toContain("Skipped files: 2");
    expect(notification.message).toContain("- records/notes.txt: non-json");
    expect(notification.message).toContain("- archive/keep.txt: non-json");
    expect(ctx.testUi.confirmPrompts[0]?.message).toContain("Also delete archived capture records");
    expect(await readdir(localRecords)).toEqual(["notes.txt"]);
    expect(await readdir(localArchive)).toEqual(["keep.txt"]);
    expect(await readFile(otherRecord, "utf8")).toBe(otherBefore);
    expect(await readFile(globalEntry, "utf8")).toBe("global memory untouched");
  });

  it("fails closed while the project dream lock is busy and succeeds after release", async () => {
    const { root, dataDir, fake } = await setup();
    const filed = await seedCapture(dataDir, "local", captureAt("active-01", 1));
    const { CaptureStore } = await import("../../src/capture-store.js");
    const lockStore = new CaptureStore(dataDir);
    const held = await lockStore.acquireDreamLock("local", "dream-session");
    expect(held.ok).toBe(true);
    if (!held.ok) return;
    try {
      const blockedCtx = createFakeContext({ cwd: root, confirmResponses: [true] });
      const blocked = await runCommand(fake, "captures clear", blockedCtx);
      expect(blocked.type).toBe("error");
      expect(blocked.message).toContain("Capture clear failed");
      expect(blocked.message).toContain("Nothing was deleted");
      expect(await readFile(filed, "utf8")).toContain("active-01");
    } finally {
      await held.release();
    }

    const clearedCtx = createFakeContext({ cwd: root, confirmResponses: [true] });
    const cleared = await runCommand(fake, "captures clear", clearedCtx);
    expect(cleared.type).toBe("info");
    expect(cleared.message).toContain("Removed active capture records: 1");
    expect(await readdir(join(dataDir, "captures", "local", "records"))).toEqual([]);
  });

  it("fails closed with actionable errors for missing data and corrupt records", async () => {
    const missing = await setup({ debug: { enabled: true } }, { createDataDir: false });
    const missingBefore = await snapshotTree(missing.root);
    const listCtx = createFakeContext({ cwd: missing.root });
    const list = await runCommand(missing.fake, "captures", listCtx);
    expect(list.type).toBe("error");
    expect(list.message).toContain("Memory data directory was not found");
    expect(list.message).toContain("dataDir");
    expect(list.message).toContain("Nothing was changed.");
    expect(await snapshotTree(missing.root)).toEqual(missingBefore);

    const clearCtx = createFakeContext({ cwd: missing.root, confirmResponses: [true] });
    const clear = await runCommand(missing.fake, "captures clear", clearCtx);
    expect(clear.type).toBe("error");
    expect(clear.message).toContain("Memory data directory was not found");
    expect(clear.message).toContain("Nothing was deleted.");
    expect(
      await access(missing.dataDir).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    const corrupt = await setup({ debug: { enabled: true } });
    const recordsDir = join(corrupt.dataDir, "captures", "local", "records");
    await mkdir(recordsDir, { recursive: true });
    await writeFile(join(recordsDir, "bad.json"), "{not-json", "utf8");
    const corruptBefore = await snapshotTree(corrupt.root);
    const corruptCtx = createFakeContext({ cwd: corrupt.root });
    const corruptResult = await runCommand(corrupt.fake, "captures", corruptCtx);
    expect(corruptResult.type).toBe("error");
    expect(corruptResult.message).toContain("Capture record is corrupted");
    expect(corruptResult.message).toContain("Nothing was changed.");
    expect(await snapshotTree(corrupt.root)).toEqual(corruptBefore);
  });

  it("fails closed on malformed nested records and clear preserves them", async () => {
    const { root, dataDir, fake } = await setup({ debug: { enabled: true } });
    const recordsDir = join(dataDir, "captures", "local", "records");
    await mkdir(recordsDir, { recursive: true });
    const file = join(recordsDir, "bad-tool.json");
    const raw = JSON.stringify({
      v: 1,
      id: "bad-tool",
      projectKey: "local",
      root: "/repo",
      cwd: "/repo",
      sessionId: "capture-session",
      createdAt: "2026-12-20T00:00:00.000Z",
      kind: "tool",
      tool: null,
    });
    await writeFile(file, raw, "utf8");
    const before = await snapshotTree(root);

    const viewed = await runCommand(fake, "captures", createFakeContext({ cwd: root }));
    expect(viewed.type).toBe("error");
    expect(viewed.message).toContain("Capture record is invalid");
    expect(viewed.message).toContain("Nothing was changed.");
    expect(await snapshotTree(root)).toEqual(before);

    const clearedCtx = createFakeContext({ cwd: root, confirmResponses: [true] });
    const cleared = await runCommand(fake, "captures clear", clearedCtx);
    expect(cleared.type).toBe("info");
    expect(cleared.message).toContain("Removed active capture records: 0");
    expect(cleared.message).toContain("Skipped files: 1");
    expect(cleared.message).toContain("- records/bad-tool.json: invalid-record");
    expect(await readFile(file, "utf8")).toBe(raw);
  });
  it("prints usage for invalid arguments and completes captures subcommands", async () => {
    const { root, dataDir, fake } = await setup();
    await seedCapture(dataDir, "local", captureAt("active-01", 1));
    const before = await snapshotTree(root);

    const invalidCtx = createFakeContext({ cwd: root, confirmResponses: [true] });
    const invalid = await runCommand(fake, "captures clear extra", invalidCtx);
    expect(invalid).toEqual({
      message: "Usage: /dual-mem captures | /dual-mem captures clear [archive]",
      type: "info",
    });
    expect(invalidCtx.testUi.confirmPrompts).toEqual([]);
    expect(await snapshotTree(root)).toEqual(before);

    const unknown = await runCommand(fake, "captures bogus", createFakeContext({ cwd: root }));
    expect(unknown.message).toBe("Usage: /dual-mem captures | /dual-mem captures clear [archive]");

    expect(
      (commandOf(fake).getArgumentCompletions("cap") ?? []).map((item) => item.value),
    ).toContain("captures");
    expect(
      (commandOf(fake).getArgumentCompletions("captures ") ?? []).map((item) => item.value),
    ).toEqual(["clear"]);
    expect(
      (commandOf(fake).getArgumentCompletions("captures clear ") ?? []).map((item) => item.value),
    ).toEqual(["archive"]);
  });
});
