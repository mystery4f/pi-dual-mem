/**
 * Dream model-call guard integration through runDream: an empty or already
 * attempted window makes zero model calls, a failed retry does not consume the
 * same window twice, and the daily cap skips with a run-record reason.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { resolveConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import { buildDreamPrompt } from "../../src/dream-prompt.js";
import { runDream } from "../../src/dream-run.js";
import { readDreamRunRecords } from "../../src/dream-run-records.js";
import { DreamExecutorError, type DreamRunInput } from "../../src/dream-validation.js";
import { PendingWrites } from "../../src/pending.js";
import { memoryDreamCheckpointStore } from "../support/dream-runtime.js";

const roots: string[] = [];
const PROJECT_KEY = "guard-project";
const NOW = new Date(2026, 11, 20, 12, 0, 0);

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function recordText(id: string): string {
  return JSON.stringify({
    v: 1,
    id,
    projectKey: PROJECT_KEY,
    root: "/tmp/guard-project",
    cwd: "/tmp/guard-project",
    sessionId: "session-1",
    createdAt: "2026-12-20T00:00:00.000Z",
    kind: "user",
    text: `message ${id}`,
  });
}

async function addActive(captureStore: CaptureStore, id: string): Promise<void> {
  await mkdir(captureStore.recordsDir(PROJECT_KEY), { recursive: true });
  await writeFile(join(captureStore.recordsDir(PROJECT_KEY), `${id}.json`), recordText(id), "utf8");
}

async function setup(options: { dailyCallLimit?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-guard-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const captureStore = new CaptureStore(dataDir);
  const checkpointStore = memoryDreamCheckpointStore();
  const ctx = {
    cwd: root,
    sessionManager: { getSessionId: () => "session-1" },
    ui: { notify: () => undefined },
  } as unknown as ExtensionContext;
  const domainStores = {
    resolveAll: async () => [],
    resolve: async () => ({ ok: true, value: { store: {} } }),
  } as unknown as DomainStores;
  const config = resolveConfig({
    dataDir,
    ...(options.dailyCallLimit === undefined
      ? {}
      : { dream: { dailyCallLimit: options.dailyCallLimit } }),
  });
  const run = (overrides: Partial<Parameters<typeof runDream>[0]> = {}) =>
    runDream({
      ctx,
      config,
      projectKey: PROJECT_KEY,
      projectRoot: root,
      domainStores,
      captureStore,
      checkpointStore,
      pendingWrites: new PendingWrites(),
      modelLabel: "test/model",
      now: () => NOW,
      ...overrides,
    });
  return { root, dataDir, captureStore, checkpointStore, run };
}

function countingExecutor(): {
  calls: () => number;
  executor: NonNullable<Parameters<typeof runDream>[0]["executor"]>;
} {
  let calls = 0;
  return {
    calls: () => calls,
    executor: {
      async run() {
        calls += 1;
        return { report: "done", proposals: [] };
      },
    },
  };
}

describe("dream model-call guard", () => {
  it("makes zero model calls and records a skipped run for an idle empty window", async () => {
    const env = await setup();
    const counter = countingExecutor();
    const result = await env.run({ executor: counter.executor });
    expect(counter.calls()).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.skipReason).toContain("empty");
    const records = await readDreamRunRecords(env.dataDir);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ outcome: "skipped", modelCalls: 0 });
    expect(records[0]?.reason).toContain("empty");
    expect(records[0]).not.toHaveProperty("reportPath");
    expect(result.reportPath).toBeUndefined();
    const reports = (await readdir(join(env.dataDir, "dreams")).catch(() => [])).filter((name) =>
      name.endsWith(".md"),
    );
    expect(reports).toEqual([]);
  });

  it("writes run stats without a report file when a completed run produces no candidates", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-empty");
    const result = await env.run({ executor: countingExecutor().executor });
    expect(result.ok).toBe(true);
    expect(result.reportPath).toBeUndefined();
    expect(result.queued).toBe(0);
    const records = await readDreamRunRecords(env.dataDir);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      outcome: "completed",
      candidatesProduced: 0,
      scanned: 1,
      consumed: 1,
    });
    expect(records[0]).not.toHaveProperty("reportPath");
    const reports = (await readdir(join(env.dataDir, "dreams")).catch(() => [])).filter((name) =>
      name.endsWith(".md"),
    );
    expect(reports).toEqual([]);
  });

  it("consumes the same window only once and skips a repeat run with no new input", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const first = countingExecutor();
    const firstResult = await env.run({ executor: first.executor });
    expect(first.calls()).toBe(1);
    expect(firstResult.ok).toBe(true);
    expect(firstResult.consumed).toBe(1);

    const second = countingExecutor();
    const secondResult = await env.run({ executor: second.executor });
    expect(second.calls()).toBe(0);
    expect(secondResult.ok).toBe(true);
    expect(secondResult.skipReason).toContain("empty");
    expect(secondResult.consumed).toBe(0);
    const archived = await env.captureStore.readHistory(PROJECT_KEY);
    expect(archived.records.filter((record) => record.id === "rec-1")).toHaveLength(1);
    const records = await readDreamRunRecords(env.dataDir);
    expect(records.map((record) => record.outcome).sort()).toEqual(["completed", "skipped"]);
  });

  it("does not double-consume a failed window; new captures let a later run consume once", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const failedResult = await env.run({
      executor: {
        async run() {
          throw new Error("provider 502");
        },
      },
    });
    expect(failedResult.ok).toBe(false);
    expect(failedResult.error).toContain("provider 502");

    const retry = countingExecutor();
    const retryResult = await env.run({ executor: retry.executor });
    expect(retry.calls()).toBe(0);
    expect(retryResult.ok).toBe(true);
    expect(retryResult.skipReason).toContain("no-new-input");
    const stillActive = await env.captureStore.readActive(PROJECT_KEY);
    expect(stillActive.records.some((record) => record.id === "rec-1")).toBe(true);

    await addActive(env.captureStore, "rec-2");
    const next = countingExecutor();
    const nextResult = await env.run({ executor: next.executor });
    expect(next.calls()).toBe(1);
    expect(nextResult.ok).toBe(true);
    expect(nextResult.consumed).toBe(2);
    const history = await env.captureStore.readHistory(PROJECT_KEY);
    expect(history.records.filter((record) => record.id === "rec-1")).toHaveLength(1);
    expect(history.records.filter((record) => record.id === "rec-2")).toHaveLength(1);
  });

  it("skips over the daily call limit with the reason in the run record", async () => {
    const env = await setup({ dailyCallLimit: 1 });
    await addActive(env.captureStore, "rec-1");
    const first = countingExecutor();
    const firstResult = await env.run({ executor: first.executor });
    expect(first.calls()).toBe(1);
    expect(firstResult.ok).toBe(true);

    await addActive(env.captureStore, "rec-2");
    const second = countingExecutor();
    const secondResult = await env.run({ executor: second.executor });
    expect(second.calls()).toBe(0);
    expect(secondResult.ok).toBe(true);
    expect(secondResult.skipReason).toContain("daily-call-limit");
    expect(secondResult.skipReason).toContain(
      "daily model call limit reached for this project (1/1)",
    );
    expect(secondResult.reportPath).toBeUndefined();
    const records = await readDreamRunRecords(env.dataDir);
    expect(records.filter((record) => record.outcome === "skipped")).toHaveLength(1);
    expect(records.find((record) => record.outcome === "skipped")?.reason).toContain(
      "daily-call-limit",
    );
    expect(records.find((record) => record.outcome === "skipped")).not.toHaveProperty("reportPath");
  });

  it("calls the model for an explicit round request even with no records", async () => {
    const env = await setup();
    const counter = countingExecutor();
    const result = await env.run({ executor: counter.executor, request: "write a note" });
    expect(counter.calls()).toBe(1);
    expect(result.ok).toBe(true);
  });
  it("keeps light mode, its report, checkpoint and daily budget separate from full", async () => {
    const env = await setup({ dailyCallLimit: 1 });
    await addActive(env.captureStore, "rec-full");
    const seenModes: string[] = [];
    const promptFor = (expectedMode: string) => ({
      async run(input: DreamRunInput) {
        seenModes.push(input.mode ?? "missing");
        expect(input.mode).toBe(expectedMode);
        expect(buildDreamPrompt(input)).toContain(`Mode: ${expectedMode}`);
        return {
          report: "done",
          proposals: [
            {
              action: "upsert" as const,
              scope: "global" as const,
              category: "convention" as const,
              name: `mode-${expectedMode}-note`,
              description: `Note recorded in ${expectedMode} mode`,
              content: `Keep the ${expectedMode} mode note.`,
              reason: "test",
            },
          ],
        };
      },
    });
    const full = await env.run({ executor: promptFor("full") });
    expect(full.ok).toBe(true);
    expect(full.reportPath).toBeDefined();
    expect(await readFile(full.reportPath ?? "", "utf8")).toContain("- Mode: full");

    await addActive(env.captureStore, "rec-light");
    const light = await env.run({ mode: "light", executor: promptFor("light") });
    expect(light.ok).toBe(true);
    expect(light.reportPath).toBeDefined();
    expect(await readFile(light.reportPath ?? "", "utf8")).toContain("- Mode: light");
    expect(seenModes).toEqual(["full", "light"]);

    const records = await readDreamRunRecords(env.dataDir);
    expect(records.map((record) => record.mode).sort()).toEqual(["full", "light"]);
    const fullCheckpoint = await env.checkpointStore.load(PROJECT_KEY, "full");
    const lightCheckpoint = await env.checkpointStore.load(PROJECT_KEY, "light");
    expect(fullCheckpoint.lastScannedIds).toContain("rec-full");
    expect(fullCheckpoint.lastScannedIds).not.toContain("rec-light");
    expect(lightCheckpoint.lastScannedIds).toContain("rec-light");
    expect(lightCheckpoint.mode).toBe("light");
  });

  it("persists executor cost on completed and failed run records", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-cost");
    const cost = { modelCalls: 3, toolCalls: 4, promptChars: 1_200, estimatedTokens: 300 };
    const completed = await env.run({
      executor: {
        async run() {
          return { report: "done", proposals: [], cost };
        },
      },
    });
    expect(completed.ok).toBe(true);
    let records = await readDreamRunRecords(env.dataDir);
    expect(records.find((record) => record.outcome === "completed")).toMatchObject({
      mode: "full",
      cost,
    });

    await addActive(env.captureStore, "rec-fail");
    const failed = await env.run({
      executor: {
        async run() {
          throw new DreamExecutorError("provider", "provider down", cost);
        },
      },
    });
    expect(failed.ok).toBe(false);
    records = await readDreamRunRecords(env.dataDir);
    expect(records.find((record) => record.outcome === "failed")).toMatchObject({ cost });
  });
});
