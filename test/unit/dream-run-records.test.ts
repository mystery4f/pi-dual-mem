/**
 * Dream run record files: atomic per-run JSON records, daily call counting and
 * the 7-day summary used by `/dual-mem dream-stats`.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  countDailyModelCalls,
  dreamRunRecordsDir,
  formatDreamStats,
  readDreamRunRecords,
  summarizeDreamRunRecords,
  writeDreamRunRecord,
} from "../../src/dream-run-records.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-run-records-"));
  roots.push(root);
  return join(root, "data");
}

describe("dream run records", () => {
  it("writes one JSON file per run and reads them back in time order", async () => {
    const dataDir = await tempDir();
    await writeDreamRunRecord(dataDir, {
      at: "2026-12-20T01:00:00.000Z",
      projectKey: "p",
      outcome: "completed",
      modelCalls: 1,
      model: "test/model",
      candidatesProduced: 2,
      scanned: 3,
      consumed: 3,
      reportPath: "/data/dreams/a.md",
    });
    await writeDreamRunRecord(dataDir, {
      at: "2026-12-19T01:00:00.000Z",
      projectKey: "p",
      outcome: "skipped",
      modelCalls: 0,
      reason: "daily-call-limit: cap reached",
    });
    const files = await readdir(dreamRunRecordsDir(dataDir));
    expect(files).toHaveLength(2);
    const records = await readDreamRunRecords(dataDir);
    expect(records.map((record) => record.outcome)).toEqual(["skipped", "completed"]);
    expect(records[1]).toMatchObject({
      version: 1,
      projectKey: "p",
      modelCalls: 1,
      model: "test/model",
      candidatesProduced: 2,
    });
  });

  it("ignores corrupt or foreign files and reads a missing directory as empty", async () => {
    const dataDir = await tempDir();
    expect(await readDreamRunRecords(dataDir)).toEqual([]);
    const dir = dreamRunRecordsDir(dataDir);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "notes.txt"), "ignored", "utf8");
    await writeFile(join(dir, "bad.json"), "{broken", "utf8");
    await writeFile(join(dir, "wrong.json"), JSON.stringify({ version: 2 }), "utf8");
    await writeDreamRunRecord(dataDir, {
      at: "2026-12-20T01:00:00.000Z",
      projectKey: "p",
      outcome: "failed",
      modelCalls: 1,
      model: "test/model",
      error: "boom",
    });
    const records = await readDreamRunRecords(dataDir);
    expect(records).toHaveLength(1);
    expect(records[0]?.outcome).toBe("failed");
  });

  it("counts model calls for one project on the local calendar day only", async () => {
    const dataDir = await tempDir();
    const now = new Date(2026, 11, 20, 12, 0, 0);
    const sameDayMorning = new Date(2026, 11, 20, 1, 0, 0).toISOString();
    const previousDay = new Date(2026, 11, 19, 23, 0, 0).toISOString();
    await writeDreamRunRecord(dataDir, {
      at: sameDayMorning,
      projectKey: "p",
      outcome: "completed",
      modelCalls: 1,
      model: "test/model",
    });
    await writeDreamRunRecord(dataDir, {
      at: sameDayMorning,
      projectKey: "p",
      outcome: "skipped",
      modelCalls: 0,
    });
    await writeDreamRunRecord(dataDir, {
      at: sameDayMorning,
      projectKey: "other",
      outcome: "completed",
      modelCalls: 1,
      model: "test/model",
    });
    await writeDreamRunRecord(dataDir, {
      at: previousDay,
      projectKey: "p",
      outcome: "failed",
      modelCalls: 1,
      model: "test/model",
    });
    const records = await readDreamRunRecords(dataDir);
    expect(countDailyModelCalls(records, "p", now)).toBe(1);
    expect(countDailyModelCalls(records, "other", now)).toBe(1);
  });

  it("summarizes the window and reconciles counts with the written files", async () => {
    const dataDir = await tempDir();
    const records = [
      {
        at: "2026-12-19T01:00:00.000Z",
        projectKey: "p",
        outcome: "completed" as const,
        modelCalls: 1,
        model: "test/model-a",
        candidatesProduced: 2,
      },
      {
        at: "2026-12-18T01:00:00.000Z",
        projectKey: "p",
        outcome: "failed" as const,
        modelCalls: 1,
        model: "test/model-b",
        error: "provider timeout",
      },
      {
        at: "2026-12-17T01:00:00.000Z",
        projectKey: "p",
        outcome: "skipped" as const,
        modelCalls: 0,
        reason: "no-new-input: none",
      },
      {
        at: "2026-12-01T01:00:00.000Z",
        projectKey: "p",
        outcome: "completed" as const,
        modelCalls: 1,
        model: "test/old",
        candidatesProduced: 5,
      },
    ];
    for (const record of records) await writeDreamRunRecord(dataDir, record);
    const files = (await readdir(dreamRunRecordsDir(dataDir))).filter((name) =>
      name.endsWith(".json"),
    );
    const loaded = await readDreamRunRecords(dataDir);
    expect(loaded).toHaveLength(files.length);
    const since = new Date("2026-12-13T01:00:00.000Z");
    const stats = summarizeDreamRunRecords(loaded, { since });
    expect(stats).toEqual({
      runs: 3,
      modelCalls: 2,
      failures: 1,
      skipped: 1,
      candidatesProduced: 2,
      models: ["test/model-a", "test/model-b"],
    });
    const text = formatDreamStats(stats, { days: 7, recordsDir: dreamRunRecordsDir(dataDir) });
    expect(text).toContain("- runs: 3");
    expect(text).toContain("- model calls: 2");
    expect(text).toContain("- failures: 1");
    expect(text).toContain("- skipped: 1");
    expect(text).toContain("- candidates produced: 2");
    expect(text).toContain("- models: test/model-a, test/model-b");
  });
});
