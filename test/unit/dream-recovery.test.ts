/**
 * Dream crash recovery: fail-closed pending archive recovery, atomic report
 * writes, surfaced checkpoint failures, and recovery-only no-model runs.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { resolveConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import type { DreamCheckpoint } from "../../src/dream-journal.js";
import {
  type DreamExecutor,
  type DreamProgress,
  type DreamRunOptions,
  runDream,
} from "../../src/dream-run.js";
import { readDreamRunRecords } from "../../src/dream-run-records.js";
import type { DreamRunInput } from "../../src/dream-validation.js";
import { PendingWrites } from "../../src/pending.js";
import { ReviewStore } from "../../src/review-store.js";
import { memoryDreamCheckpointStore, scriptedDreamExecutor } from "../support/dream-runtime.js";

const roots: string[] = [];
const PROJECT_KEY = "recovery-project";
const RECOVERY_SKIP_MESSAGE = "Dream recovery archived pending captures; no new captures to scan.";

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function recordText(id: string): string {
  return JSON.stringify({
    v: 1,
    id,
    projectKey: PROJECT_KEY,
    root: "/tmp/recovery-project",
    cwd: "/tmp/recovery-project",
    sessionId: "session-1",
    createdAt: "2026-12-18T00:00:00.000Z",
    kind: "user",
    text: `message ${id}`,
  });
}

async function addActive(captureStore: CaptureStore, id: string): Promise<void> {
  await mkdir(captureStore.recordsDir(PROJECT_KEY), { recursive: true });
  await writeFile(join(captureStore.recordsDir(PROJECT_KEY), `${id}.json`), recordText(id), "utf8");
}

function makeCheckpoint(overrides: Partial<DreamCheckpoint> = {}): DreamCheckpoint {
  return {
    version: 1,
    projectKey: PROJECT_KEY,
    rounds: 1,
    lastSuccessAt: "2026-12-18T00:00:00.000Z",
    lastScannedIds: [],
    pendingArchive: [],
    updatedAt: "2026-12-18T00:00:00.000Z",
    ...overrides,
  };
}

function makeExecutor(onCall?: () => void): DreamExecutor {
  return scriptedDreamExecutor(() => {
    onCall?.();
    return JSON.stringify({ report: "summary", candidates: [] });
  });
}

function makeCandidateExecutor(): DreamExecutor {
  return scriptedDreamExecutor(() =>
    JSON.stringify({
      report: "summary",
      candidates: [
        {
          action: "upsert",
          scope: "global",
          category: "convention",
          name: "report-candidate",
          description: "candidate that requires a report",
          content: "Keep the report candidate pending.",
          reason: "test",
        },
      ],
    }),
  );
}
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-recovery-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const captureStore = new CaptureStore(dataDir);
  const checkpointStore = memoryDreamCheckpointStore();
  const pendingWrites = new PendingWrites();
  const ctx = {
    cwd: root,
    sessionManager: { getSessionId: () => "session-1" },
    ui: { notify: vi.fn() },
  } as unknown as ExtensionContext;
  const domainStores = {
    resolveAll: async () => [],
    resolve: async () => ({ ok: true, value: { store: {} } }),
  } as unknown as DomainStores;
  const config = resolveConfig({ dataDir });
  const run = (overrides: Partial<DreamRunOptions> = {}) =>
    runDream(
      {
        domainStores,
        captureStore,
        checkpointStore,
        pendingWrites,
        executor: makeExecutor(),
        ...overrides,
      },
      {
        ctx,
        config,
        projectKey: PROJECT_KEY,
        projectRoot: root,
        modelLabel: "test/test",
        ...overrides,
      },
    );
  return { root, dataDir, captureStore, checkpointStore, pendingWrites, domainStores, config, run };
}

describe("dream crash recovery", () => {
  it("fails closed when pending archive recovery cannot move a record", async () => {
    const env = await setup();
    await env.checkpointStore.save(
      PROJECT_KEY,
      makeCheckpoint({ pendingArchive: ["missing-record"] }),
    );
    let providerCalls = 0;
    const notices: Array<{ message: string; type: string }> = [];
    const result = await env.run({
      executor: makeExecutor(() => {
        providerCalls += 1;
      }),
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(providerCalls).toBe(0);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Dream recovery could not archive 1 pending record(s)");
    expect(notices).toContainEqual({
      message:
        "[pi-dual-mem] Dream recovery could not archive 1 pending record(s); next run will retry.",
      type: "warning",
    });
    const saved = await env.checkpointStore.load(PROJECT_KEY);
    expect(saved.pendingArchive).toEqual(["missing-record"]);
    expect(
      await readdir(join(env.dataDir, "dreams"))
        .then((names) => names.filter((name) => name.endsWith(".md")))
        .catch(() => []),
    ).toEqual([]);
    const lock = await env.captureStore.acquireDreamLock(PROJECT_KEY, "other-session");
    expect(lock.ok).toBe(true);
    if (lock.ok) await lock.release();
  });

  it("surfaces a checkpoint save failure during pending archive recovery", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const localStore = memoryDreamCheckpointStore();
    await localStore.save(PROJECT_KEY, makeCheckpoint({ pendingArchive: ["rec-1"] }));
    const failingStore = {
      load: (projectKey: string) => localStore.load(projectKey),
      save: async () => {
        throw new Error("checkpoint write failed");
      },
    };
    const providerCalls = 0;
    await expect(
      env.run({
        checkpointStore: failingStore,
      }),
    ).rejects.toThrow("checkpoint write failed");
    expect(providerCalls).toBe(0);
    const lock = await env.captureStore.acquireDreamLock(PROJECT_KEY, "other-session");
    expect(lock.ok).toBe(true);
    if (lock.ok) await lock.release();
  });

  it("returns ok false and leaves captures active when the report cannot be written", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    await mkdir(env.dataDir, { recursive: true });
    await writeFile(join(env.dataDir, "dreams"), "blocking file", "utf8");
    const progress: DreamProgress[] = [];
    const notices: Array<{ message: string; type: string }> = [];
    const result = await env.run({
      executor: makeCandidateExecutor(),
      onProgress: (item) => progress.push(item),
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Dream report could not be written");
    expect(result.warnings.join("\n")).toContain("Dream report could not be written");
    expect(progress.at(-1)).toMatchObject({ outcome: "failed" });
    expect(notices).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("Dream report could not be written"),
        type: "warning",
      }),
    );
    await expect(
      stat(join(env.captureStore.recordsDir(PROJECT_KEY), "rec-1.json")),
    ).resolves.toBeDefined();
    const saved = await env.checkpointStore.load(PROJECT_KEY);
    expect(saved.rounds).toBe(0);
  });

  it("states how many candidates were queued when the report cannot be written", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    await mkdir(env.dataDir, { recursive: true });
    await writeFile(join(env.dataDir, "dreams"), "blocking file", "utf8");
    const notices: Array<{ message: string; type: string }> = [];
    const result = await env.run({
      executor: scriptedDreamExecutor(() =>
        JSON.stringify({
          report: "summary",
          candidates: [
            {
              action: "upsert",
              scope: "global",
              category: "convention",
              name: "queued-before-report-failure",
              description: "candidate queued before report write failed",
              content: "Keep this candidate pending.",
              reason: "test",
            },
          ],
        }),
      ),
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("1 proposal candidate(s) were already queued");
    expect(result.warnings.join("\n")).toContain("1 proposal candidate(s) were already queued");
    expect(notices).toContainEqual({
      message: expect.stringContaining("1 proposal candidate(s) were already queued"),
      type: "warning",
    });
  });

  it("writes the report through a temporary file and leaves no temporary file behind", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-report");
    const result = await env.run({ executor: makeCandidateExecutor() });
    expect(result.ok).toBe(true);
    expect(result.reportPath).toBeDefined();
    const entries = (await readdir(join(env.dataDir, "dreams"))).filter((name) =>
      name.endsWith(".md"),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toBe(basename(result.reportPath ?? ""));
    expect(entries.some((name) => name.includes(".tmp-"))).toBe(false);
  });

  it("records completed run stats without writing a report file when no candidates are produced", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-empty");
    const result = await env.run();
    expect(result.ok).toBe(true);
    expect(result.reportPath).toBeUndefined();
    expect(result.queued).toBe(0);
    const reportFiles = (await readdir(join(env.dataDir, "dreams")).catch(() => [])).filter(
      (name) => name.endsWith(".md"),
    );
    expect(reportFiles).toEqual([]);
    const records = await readDreamRunRecords(env.dataDir);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      outcome: "completed",
      candidatesProduced: 0,
      scanned: 1,
      consumed: 0,
    });
    expect(records[0]).not.toHaveProperty("reportPath");
  });

  it("completes pending archive recovery without calling the model when no active captures remain", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    await env.checkpointStore.save(
      PROJECT_KEY,
      makeCheckpoint({ rounds: 3, pendingArchive: ["rec-1"] }),
    );
    let providerCalls = 0;
    const progress: DreamProgress[] = [];
    const notices: Array<{ message: string; type: string }> = [];
    const result = await env.run({
      executor: makeExecutor(() => {
        providerCalls += 1;
      }),
      onProgress: (item) => progress.push(item),
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(providerCalls).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.warnings).toContain(RECOVERY_SKIP_MESSAGE);
    expect(progress.at(-1)).toMatchObject({ outcome: "completed", consumed: 0 });
    expect(notices).toContainEqual({
      message: `[pi-dual-mem] ${RECOVERY_SKIP_MESSAGE}`,
      type: "info",
    });
    const saved = await env.checkpointStore.load(PROJECT_KEY);
    expect(saved.pendingArchive).toEqual([]);
    expect(saved.rounds).toBe(3);
    await expect(
      stat(join(env.captureStore.recordsDir(PROJECT_KEY), "rec-1.json")),
    ).rejects.toThrow();
    await expect(
      stat(join(env.captureStore.archiveDir(PROJECT_KEY), "rec-1.json")),
    ).resolves.toBeDefined();
    expect(
      await readdir(join(env.dataDir, "dreams"))
        .then((names) => names.filter((name) => name.endsWith(".md")))
        .catch(() => []),
    ).toEqual([]);
  });

  it("continues scanning new active captures after pending archive recovery", async () => {
    const env = await setup();
    await addActive(env.captureStore, "old-1");
    await addActive(env.captureStore, "new-1");
    await env.checkpointStore.save(
      PROJECT_KEY,
      makeCheckpoint({ rounds: 3, pendingArchive: ["old-1"] }),
    );
    const inputs: DreamRunInput[] = [];
    const executor: DreamExecutor = {
      async run(input) {
        inputs.push(input);
        return { report: "recovered plus new", proposals: [] };
      },
    };
    const result = await env.run({ executor });
    expect(result.ok).toBe(true);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.window.map((record) => record.id)).toEqual(["new-1"]);
    expect(inputs[0]?.history.map((record) => record.id)).toEqual(
      expect.arrayContaining(["old-1", "new-1"]),
    );
    const saved = await env.checkpointStore.load(PROJECT_KEY);
    expect(saved.rounds).toBe(4);
    expect(saved.pendingArchive).toEqual([]);
  });

  it("surfaces a checkpoint save error and reads the same captures on the next run", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const localStore = memoryDreamCheckpointStore();
    const failingStore = {
      load: (projectKey: string) => localStore.load(projectKey),
      save: async () => {
        throw new Error("checkpoint write failed");
      },
    };
    await expect(env.run({ checkpointStore: failingStore })).rejects.toThrow(
      "checkpoint write failed",
    );
    const afterFailure = await localStore.load(PROJECT_KEY);
    expect(afterFailure.rounds).toBe(0);
    expect(afterFailure.captureCursor).toBeUndefined();
    expect(
      (await env.captureStore.readActive(PROJECT_KEY)).records.map((record) => record.id),
    ).toEqual(["rec-1"]);

    const seen: Array<{ mode?: string; ids: string[] }> = [];
    const executor = {
      async run(input: DreamRunInput) {
        seen.push({ mode: input.mode, ids: input.window.map((record) => record.id) });
        return { report: "summary", proposals: [] };
      },
    };
    const retried = await env.run({ checkpointStore: localStore, executor });
    expect(retried.ok).toBe(true);
    expect(seen).toEqual([{ mode: "full", ids: ["rec-1"] }]);
    const finalCheckpoint = await localStore.load(PROJECT_KEY);
    expect(finalCheckpoint.rounds).toBe(1);
    expect(finalCheckpoint.captureCursor).toEqual({
      id: "rec-1",
      createdAt: "2026-12-18T00:00:00.000Z",
    });
    expect(finalCheckpoint.pendingArchive).toEqual([]);
  });
  it("passes withdrawn proposal bundles to the run so duplicate signatures stay refused", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const reviewStore = new ReviewStore(env.dataDir);
    const saved = await reviewStore.saveProposalBundle(PROJECT_KEY, {
      version: 1,
      id: "withdrawn-bundle",
      projectKey: PROJECT_KEY,
      summary: "Documented gotcha",
      operations: [
        {
          action: "upsert",
          scope: "global",
          category: "gotcha",
          name: "documented-rule",
          content: "Documented rule body.",
          baseline: "absent",
        },
      ],
      status: "pending",
      source: "dream",
      createdAt: "2099-12-18T00:00:00.000Z",
      updatedAt: "2099-12-18T00:00:00.000Z",
    });
    expect(saved.ok).toBe(true);
    const withdrawn = await reviewStore.recordDecision(PROJECT_KEY, "withdrawn-bundle", {
      outcome: "withdrawn",
      at: "2026-12-18T00:10:00.000Z",
      by: "dream",
    });
    expect(withdrawn.ok).toBe(true);
    if (withdrawn.ok) expect(withdrawn.value.status).toBe("withdrawn");
    let seen: DreamRunInput | undefined;
    const executor: DreamExecutor = {
      async run(dreamInput) {
        seen = dreamInput;
        return { report: "summary", proposals: [] };
      },
    };
    await addActive(env.captureStore, "rec-bundle");
    const result = await env.run({ executor });
    expect(result.ok).toBe(true);
    expect(seen?.proposalBundles?.map((bundle) => [bundle.id, bundle.status])).toEqual([
      ["withdrawn-bundle", "withdrawn"],
    ]);
  });

  it("reports pending proposal bundles from a finished dream instead of no new candidates", async () => {
    const env = await setup();
    const notices: Array<{ message: string; type: string }> = [];
    const pendingBundle = {
      version: 1 as const,
      id: "pending-bundle-1",
      projectKey: PROJECT_KEY,
      summary: "Documented rule",
      operations: [
        {
          action: "upsert" as const,
          scope: "global" as const,
          category: "convention" as const,
          name: "finite-bundle",
          content: "Keep bundled proposals visible.",
          baseline: "test-baseline",
        },
      ],
      status: "pending" as const,
      source: "dream" as const,
      createdAt: "2099-12-18T00:00:00.000Z",
      updatedAt: "2099-12-18T00:00:00.000Z",
    };
    const executor: DreamExecutor = {
      async run() {
        return { report: "summary", proposals: [], proposalBundles: [pendingBundle] };
      },
    };
    await addActive(env.captureStore, "rec-pending-bundle");
    const result = await env.run({
      executor,
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(result.ok).toBe(true);
    expect(result.reportPath).toBeDefined();
    await expect(stat(result.reportPath ?? "")).resolves.toBeDefined();
    const reportNotice = notices.find((notice) => notice.message.includes("Dream report:"));
    expect(reportNotice?.message).toContain(
      "1 proposal bundle staged, review in /dual-mem pending",
    );
    expect(reportNotice?.message).not.toContain("no new candidates");
  });
});
