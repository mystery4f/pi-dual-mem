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
      modes: {
        full: {
          runs: 3,
          costRuns: 0,
          modelCalls: 0,
          toolCalls: 0,
          promptChars: 0,
          estimatedTokens: 0,
        },
        light: {
          runs: 0,
          costRuns: 0,
          modelCalls: 0,
          toolCalls: 0,
          promptChars: 0,
          estimatedTokens: 0,
        },
      },
    });
    const text = formatDreamStats(stats, { days: 7, recordsDir: dreamRunRecordsDir(dataDir) });
    expect(text).toContain("- runs: 3");
    expect(text).toContain("- executor starts: 2");
    expect(text).toContain("- failures: 1");
    expect(text).toContain("- skipped: 1");
    expect(text).toContain("- candidates produced: 2");
    expect(text).toContain("- models: test/model-a, test/model-b");
    expect(text).toContain("By mode:");
    expect(text).toContain("- full: runs 3 · no cost records");
    expect(text).toContain("- light: runs 0 · no cost records");
  });
  it("averages cost per mode and excludes legacy or skipped runs", async () => {
    const dataDir = await tempDir();
    const legacy = {
      at: "2026-12-19T05:00:00.000Z",
      projectKey: "p",
      outcome: "completed" as const,
      modelCalls: 1,
      model: "test/model",
    };
    await writeDreamRunRecord(dataDir, legacy);
    await writeDreamRunRecord(dataDir, {
      ...legacy,
      at: "2026-12-19T04:00:00.000Z",
      mode: "full",
      cost: { modelCalls: 4, toolCalls: 3, promptChars: 10_000, estimatedTokens: 2_500 },
    });
    await writeDreamRunRecord(dataDir, {
      ...legacy,
      at: "2026-12-19T03:00:00.000Z",
      mode: "full",
      outcome: "failed",
      cost: { modelCalls: 2, toolCalls: 1, promptChars: 2_000, estimatedTokens: 500 },
    });
    await writeDreamRunRecord(dataDir, {
      ...legacy,
      at: "2026-12-19T02:00:00.000Z",
      mode: "full",
      outcome: "skipped",
      cost: { modelCalls: 9, toolCalls: 9, promptChars: 9_000, estimatedTokens: 9_000 },
    });
    await writeDreamRunRecord(dataDir, {
      ...legacy,
      at: "2026-12-19T01:00:00.000Z",
      mode: "light",
      cost: { modelCalls: 6, toolCalls: 0, promptChars: 4_000, estimatedTokens: 1_000 },
    });
    const stats = summarizeDreamRunRecords(await readDreamRunRecords(dataDir));
    expect(stats.modes.full).toEqual({
      runs: 4,
      costRuns: 2,
      modelCalls: 6,
      toolCalls: 4,
      promptChars: 12_000,
      estimatedTokens: 3_000,
    });
    expect(stats.modes.light).toEqual({
      runs: 1,
      costRuns: 1,
      modelCalls: 6,
      toolCalls: 0,
      promptChars: 4_000,
      estimatedTokens: 1_000,
    });
    const text = formatDreamStats(stats, { days: 7, recordsDir: dreamRunRecordsDir(dataDir) });
    expect(text).toContain(
      "- full: runs 4 (2 with cost) · avg model calls 3 · avg tool calls 2 · avg prompt chars 6000 · avg estimated tokens 1500",
    );
    expect(text).toContain(
      "- light: runs 1 · avg model calls 6 · avg tool calls 0 · avg prompt chars 4000 · avg estimated tokens 1000",
    );
  });
});
