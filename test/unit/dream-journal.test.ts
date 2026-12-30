/**
 * Dream journal handoff and terminal-outcome persistence: deterministic bounded handoff,
 * completed/failed/skipped updates, abort isolation, truncation and advisory save failures.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { resolveConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import {
  buildDreamHandoff,
  DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS,
  DREAM_HANDOFF_MAX_CHARS,
  DREAM_JOURNAL_ERROR_MAX_CHARS,
  DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS,
  type DreamCheckpoint,
  type DreamJournalEntry,
  dreamHandoffBudget,
  normalizeDreamJournal,
  truncateJournalText,
} from "../../src/dream-journal.js";
import { runDream } from "../../src/dream-run.js";
import { DreamExecutorError } from "../../src/dream-validation.js";
import { PendingWrites } from "../../src/pending.js";
import { WorkModeFeedbackStore } from "../../src/work-mode-feedback.js";
import { memoryDreamCheckpointStore, memoryDreamJournalStore } from "../support/dream-runtime.js";

const roots: string[] = [];
const PROJECT_KEY = "journal-project";

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function recordText(id: string): string {
  return JSON.stringify({
    v: 1,
    id,
    projectKey: PROJECT_KEY,
    root: "/tmp/journal-project",
    cwd: "/tmp/journal-project",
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

function makeCheckpoint(overrides: Partial<DreamCheckpoint> = {}): DreamCheckpoint {
  return {
    version: 1,
    projectKey: PROJECT_KEY,
    rounds: 0,
    lastScannedIds: [],
    pendingArchive: [],
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

function previousJournal(overrides: Partial<DreamJournalEntry> = {}): DreamJournalEntry {
  return {
    version: 1,
    projectKey: PROJECT_KEY,
    updatedAt: "2026-12-19T00:00:00.000Z",
    lastRun: {
      at: "2026-12-19T00:00:00.000Z",
      outcome: "completed",
      model: "old/model",
      rounds: 2,
      scanned: 4,
      queued: 1,
    },
    lastSuccess: {
      at: "2026-12-19T00:00:00.000Z",
      rounds: 2,
      reportExcerpt: "previous success",
      scanned: 4,
      queued: 1,
    },
    ...overrides,
  };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-journal-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const captureStore = new CaptureStore(dataDir);
  const checkpointStore = memoryDreamCheckpointStore();
  const journalStore = memoryDreamJournalStore();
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
  const run = (overrides: Partial<Parameters<typeof runDream>[0]> = {}) =>
    runDream({
      ctx,
      config,
      projectKey: PROJECT_KEY,
      projectRoot: root,
      domainStores,
      captureStore,
      checkpointStore,
      journalStore,
      pendingWrites,
      modelLabel: "test/model",
      ...overrides,
    });
  return {
    root,
    dataDir,
    captureStore,
    checkpointStore,
    journalStore,
    pendingWrites,
    config,
    run,
  };
}

describe("dream handoff builder", () => {
  it("builds a deterministic bounded handoff with clear historical-reference framing", () => {
    const journal: DreamJournalEntry = {
      version: 1,
      projectKey: PROJECT_KEY,
      updatedAt: "2026-12-20T01:00:00.000Z",
      lastRun: {
        at: "2026-12-20T01:00:00.000Z",
        outcome: "failed",
        model: "test/model",
        rounds: 3,
        scanned: 7,
        outsideWindow: 2,
        queued: 1,
        duplicates: 2,
        refusedCollision: 0,
        quarantined: 1,
        skipped: 1,
        error: "E".repeat(400),
      },
      lastSuccess: {
        at: "2026-12-19T23:00:00.000Z",
        rounds: 2,
        reportExcerpt: "R".repeat(1_500),
        scanned: 5,
        queued: 2,
      },
    };
    const checkpoint = makeCheckpoint({
      rounds: 3,
      lastSuccessAt: "2026-12-19T23:00:00.000Z",
      lastScannedIds: ["a", "b"],
      pendingArchive: ["c"],
    });
    const handoff = buildDreamHandoff(journal, { checkpoint });
    expect(handoff).toBeDefined();
    if (handoff === undefined) return;
    expect(handoff.length).toBeLessThanOrEqual(DREAM_HANDOFF_MAX_CHARS);
    expect(handoff).toContain("historical reference only");
    expect(handoff).toContain("current <run-header> and dream tool results");
    expect(handoff).toContain("authoritative");
    expect(handoff).toContain("outcome=failed");
    expect(handoff).toContain("outcome=failed; at=");
    expect(handoff).toContain(
      `Last run error: ${"E".repeat(DREAM_JOURNAL_ERROR_MAX_CHARS - 3)}...`,
    );
    expect(handoff).toContain("Last success:");
    expect(handoff).toContain("rounds=2");
    expect(handoff).toContain("Checkpoint: rounds=3");
    expect(handoff).toContain("lastScanned=2");
    expect(handoff).toContain("pendingArchive=1");
    expect(handoff).toContain("Previous report excerpt:");
    expect(handoff).not.toContain("Provisional candidates");
    expect(handoff).not.toContain("Memory libraries");
    expect(handoff.indexOf("Last run:")).toBeLessThan(handoff.indexOf("Last run error:"));
    expect(handoff.indexOf("Last run error:")).toBeLessThan(handoff.indexOf("Last success:"));
    expect(handoff.indexOf("Last success:")).toBeLessThan(handoff.indexOf("Checkpoint:"));
    expect(handoff.indexOf("Checkpoint:")).toBeLessThan(
      handoff.indexOf("Previous report excerpt:"),
    );
    expect(buildDreamHandoff(structuredClone(journal), { checkpoint })).toBe(handoff);
    expect(handoff).not.toContain("R".repeat(DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS + 1));
  });

  it("trims the report excerpt first and drops optional fields under a tight budget", () => {
    const journal = previousJournal({
      lastRun: {
        at: "2026-12-20T01:00:00.000Z",
        outcome: "completed",
        model: "test/model",
        rounds: 3,
        scanned: 7,
        queued: 2,
        error: "boom",
      },
    });
    const trimmed = buildDreamHandoff(journal, { maxChars: 400 });
    expect(trimmed).toBeDefined();
    if (trimmed === undefined) return;
    expect(trimmed.length).toBeLessThanOrEqual(400);
    expect(trimmed).toContain("Last run:");
    expect(trimmed).not.toContain("Previous report excerpt");
    const tighter = buildDreamHandoff(journal, { maxChars: 320 });
    expect(tighter === undefined || tighter.length <= 320).toBe(true);
    expect(buildDreamHandoff(journal, { maxChars: 100 })).toBeUndefined();
    expect(buildDreamHandoff(undefined)).toBeUndefined();
  });

  it("includes the last run request and omits it when absent", () => {
    const base = previousJournal();
    const lastRun = base.lastRun;
    if (lastRun === undefined) throw new Error("previous journal requires lastRun");
    const handoff = buildDreamHandoff({
      ...base,
      lastRun: { ...lastRun, request: "focus on auth" },
    });
    expect(handoff).toContain("Last run request: focus on auth");
    expect(handoff?.indexOf("Last run:")).toBeLessThan(handoff?.indexOf("Last run request:") ?? -1);
    expect(buildDreamHandoff(base)).not.toContain("Last run request:");
  });

  it("keeps the last run line when the request line alone exceeds the budget", () => {
    const base = previousJournal();
    const lastRun = base.lastRun;
    if (lastRun === undefined) throw new Error("previous journal requires lastRun");
    const handoff = buildDreamHandoff(
      { ...base, lastRun: { ...lastRun, request: "r".repeat(500) } },
      { maxChars: 340 },
    );
    expect(handoff).toBeDefined();
    expect(handoff).toContain("Last run:");
    expect(handoff).not.toContain("Last run request:");
  });

  it("normalizes malformed and oversized journal data deterministically", () => {
    expect(normalizeDreamJournal("not json", PROJECT_KEY)).toBeUndefined();
    expect(normalizeDreamJournal({ version: 2 }, PROJECT_KEY)).toBeUndefined();
    expect(
      normalizeDreamJournal(
        {
          version: 1,
          lastRun: { at: "2026-12-20T00:00:00.000Z", outcome: "completed" },
        },
        PROJECT_KEY,
      ),
    ).toBeUndefined();
    expect(
      normalizeDreamJournal(
        {
          version: 1,
          projectKey: 7,
          lastRun: { at: "2026-12-20T00:00:00.000Z", outcome: "completed" },
        },
        PROJECT_KEY,
      ),
    ).toBeUndefined();
    expect(
      normalizeDreamJournal(
        {
          version: 1,
          projectKey: PROJECT_KEY,
          updatedAt: "2026-12-20T00:00:00.000Z",
          lastRun: {
            at: "2026-12-20T00:00:00.000Z",
            outcome: "failed",
            error: "x".repeat(500),
            extra: "ignored",
          },
          lastSuccess: {
            at: "2026-12-20T00:00:00.000Z",
            rounds: 1,
            reportExcerpt: "y".repeat(3_000),
            scanned: 1,
            queued: 0,
          },
        },
        PROJECT_KEY,
      ),
    ).toEqual({
      version: 1,
      projectKey: PROJECT_KEY,
      updatedAt: "2026-12-20T00:00:00.000Z",
      lastRun: {
        at: "2026-12-20T00:00:00.000Z",
        outcome: "failed",
        error: `${"x".repeat(DREAM_JOURNAL_ERROR_MAX_CHARS - 3)}...`,
      },
      lastSuccess: {
        at: "2026-12-20T00:00:00.000Z",
        rounds: 1,
        reportExcerpt: `${"y".repeat(DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS - 3)}...`,
        scanned: 1,
        queued: 0,
      },
    });
    expect(truncateJournalText("abcdef", 4)).toBe("a...");
    expect(truncateJournalText("abc", 3)).toBe("abc");
    expect(truncateJournalText("abc", 0)).toBe("");
  });

  it("normalizes a stored round request and caps oversized text", () => {
    const base = previousJournal();
    const lastRun = base.lastRun;
    if (lastRun === undefined) throw new Error("previous journal requires lastRun");
    const normalized = normalizeDreamJournal(
      { ...base, lastRun: { ...lastRun, request: "x".repeat(600) } },
      PROJECT_KEY,
    );
    expect(normalized?.lastRun?.request).toBe(`${"x".repeat(497)}...`);
    expect(
      normalizeDreamJournal({ ...base, lastRun: { ...lastRun, request: 42 } }, PROJECT_KEY)?.lastRun
        ?.request,
    ).toBeUndefined();
  });

  it("computes the handoff budget from prompt length and context window", () => {
    expect(dreamHandoffBudget(10_000)).toBe(DREAM_HANDOFF_MAX_CHARS);
    expect(dreamHandoffBudget(10_000, 1)).toBe(0);
    expect(dreamHandoffBudget(100, 100 + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS + 123)).toBe(123);
    expect(dreamHandoffBudget(100, 100 + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS + 5_000)).toBe(
      DREAM_HANDOFF_MAX_CHARS,
    );
  });
});

describe("runDream journal updates", () => {
  it("writes lastRun and lastSuccess on completed runs", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    await env.journalStore.save(
      PROJECT_KEY,
      previousJournal({
        lastSuccess: {
          at: "2026-12-19T00:00:00.000Z",
          rounds: 2,
          reportExcerpt: "old report",
          scanned: 4,
          queued: 1,
        },
      }),
    );
    const longReport = "Z".repeat(1_500);
    const result = await env.run({
      executor: {
        async run() {
          return { report: longReport, proposals: [] };
        },
      },
    });
    expect(result.ok).toBe(true);
    const journal = await env.journalStore.load(PROJECT_KEY);
    expect(journal).toBeDefined();
    if (journal === undefined) return;
    expect(journal.version).toBe(1);
    expect(journal.projectKey).toBe(PROJECT_KEY);
    expect(journal.updatedAt).toBe(journal.lastRun?.at);
    expect(journal.lastRun).toMatchObject({
      outcome: "completed",
      model: "test/model",
      rounds: 1,
      scanned: 1,
      outsideWindow: 0,
      queued: 0,
      duplicates: 0,
      refusedCollision: 0,
      quarantined: 0,
      skipped: 0,
    });
    expect(journal.lastRun?.error).toBeUndefined();
    expect(journal.lastSuccess).toMatchObject({
      rounds: 1,
      scanned: 1,
      queued: 0,
    });
    expect(journal.lastSuccess?.at).toBe(journal.lastRun?.at);
    expect(journal.lastSuccess?.reportExcerpt.length).toBeLessThanOrEqual(
      DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS,
    );
    expect(journal.lastSuccess?.reportExcerpt.startsWith("ZZZ")).toBe(true);
    expect(journal.lastSuccess?.reportExcerpt.endsWith("...")).toBe(true);
  });

  it("records the round request on completed and failed runs and omits it when absent", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const failed = await env.run({
      request: "focus on auth",
      executor: {
        async run() {
          throw new Error("boom");
        },
      },
    });
    expect(failed.ok).toBe(false);
    const afterFailed = await env.journalStore.load(PROJECT_KEY);
    expect(afterFailed?.lastRun?.request).toBe("focus on auth");

    const completed = await env.run({
      request: "summarize captures",
      executor: {
        async run() {
          return { report: "done", proposals: [] };
        },
      },
    });
    expect(completed.ok).toBe(true);
    const afterCompleted = await env.journalStore.load(PROJECT_KEY);
    expect(afterCompleted?.lastRun?.request).toBe("summarize captures");

    await env.run({
      executor: {
        async run() {
          return { report: "done", proposals: [] };
        },
      },
    });
    const afterPlain = await env.journalStore.load(PROJECT_KEY);
    expect(afterPlain?.lastRun?.request).toBeUndefined();
  });

  it("records provider and validation failures without clearing the last success", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    await env.journalStore.save(PROJECT_KEY, previousJournal());
    const failed = await env.run({
      executor: {
        async run() {
          throw new Error(`provider broke: ${"F".repeat(400)}`);
        },
      },
    });
    expect(failed.ok).toBe(false);
    const afterFailed = await env.journalStore.load(PROJECT_KEY);
    expect(afterFailed?.lastRun?.outcome).toBe("failed");
    expect(afterFailed?.lastRun?.error).toContain("Dream failed: provider broke:");
    expect(afterFailed?.lastRun?.error?.length).toBeLessThanOrEqual(DREAM_JOURNAL_ERROR_MAX_CHARS);
    expect(afterFailed?.lastSuccess).toEqual(previousJournal().lastSuccess);

    await addActive(env.captureStore, "rec-2");
    const invalid = await env.run({
      executor: {
        async run() {
          throw new DreamExecutorError("validation", "invalid JSON");
        },
      },
    });
    expect(invalid.ok).toBe(false);
    const afterInvalid = await env.journalStore.load(PROJECT_KEY);
    expect(afterInvalid?.lastRun?.outcome).toBe("failed");
    expect(afterInvalid?.lastRun?.error).toContain("Dream failed: invalid JSON");
    expect(afterInvalid?.lastSuccess).toEqual(previousJournal().lastSuccess);
  });

  it("does not update the journal for an aborted dream", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const seeded = previousJournal();
    await env.journalStore.save(PROJECT_KEY, seeded);
    const abort = new Error("cancelled while waiting");
    abort.name = "AbortError";
    const result = await env.run({
      executor: {
        async run() {
          throw abort;
        },
      },
    });
    expect(result.cancelled).toBe(true);
    expect(await env.journalStore.load(PROJECT_KEY)).toEqual(seeded);
  });

  it("keeps a journal save failure advisory on completed and failed runs", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const notices: Array<{ message: string; type: string }> = [];
    const failingJournal = {
      load: async () => undefined,
      save: async () => {
        throw new Error("journal disk full");
      },
    };
    const completed = await env.run({
      journalStore: failingJournal,
      executor: {
        async run() {
          return { report: "done", proposals: [] };
        },
      },
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(completed.ok).toBe(true);
    expect(completed.reportPath).toBeUndefined();
    expect(completed.warnings.join("\n")).toContain("Dream journal could not be saved");
    expect(notices).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("Dream journal could not be saved"),
        type: "warning",
      }),
    );
    expect((await env.checkpointStore.load(PROJECT_KEY)).rounds).toBe(1);
    const reportFiles = (await readdir(join(env.dataDir, "dreams")).catch(() => [])).filter(
      (name) => name.endsWith(".md"),
    );
    expect(reportFiles).toEqual([]);

    await addActive(env.captureStore, "rec-2");
    const failed = await env.run({
      journalStore: failingJournal,
      executor: {
        async run() {
          throw new Error("model error");
        },
      },
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("Dream failed: model error");
  });

  it("completion without a journal store leaves checkpoint/report intact", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const result = await env.run({
      journalStore: undefined,
      executor: {
        async run() {
          return { report: "no journal", proposals: [] };
        },
      },
    });
    expect(result.ok).toBe(true);
    expect(await env.journalStore.load(PROJECT_KEY)).toBeUndefined();
    expect((await env.checkpointStore.load(PROJECT_KEY)).rounds).toBe(1);
  });
  it("keeps a journal save failure advisory on validation-failed runs", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const notices: Array<{ message: string; type: string }> = [];
    const failingJournal = {
      load: async () => undefined,
      save: async () => {
        throw new Error("journal disk full");
      },
    };
    const result = await env.run({
      journalStore: failingJournal,
      executor: {
        async run() {
          throw new DreamExecutorError("validation", "invalid JSON");
        },
      },
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Dream failed: invalid JSON");
    expect(result.warnings.join("\n")).toContain("Dream failed: invalid JSON");
    expect(result.warnings.join("\n")).toContain("Dream journal could not be saved");
    expect(notices).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("Dream journal could not be saved"),
        type: "warning",
      }),
    );
  });

  it("leaves the persisted journal byte-identical when a mid-run store operation fails", async () => {
    const rawJournal = new Map<string, string>([[PROJECT_KEY, JSON.stringify(previousJournal())]]);
    let saves = 0;
    const journalStore = {
      load: async (projectKey: string) => {
        const raw = rawJournal.get(projectKey);
        return raw === undefined ? undefined : normalizeDreamJournal(raw, projectKey);
      },
      save: async (projectKey: string, entry: DreamJournalEntry) => {
        saves += 1;
        rawJournal.set(projectKey, JSON.stringify(entry));
      },
    };
    const before = rawJournal.get(PROJECT_KEY);

    const checkpointEnv = await setup();
    await addActive(checkpointEnv.captureStore, "rec-1");
    const failingCheckpoint = {
      load: (projectKey: string) => checkpointEnv.checkpointStore.load(projectKey),
      save: async () => {
        throw new Error("checkpoint disk full");
      },
    };
    await expect(
      checkpointEnv.run({
        journalStore,
        checkpointStore: failingCheckpoint,
        executor: {
          async run() {
            return { report: "done", proposals: [] };
          },
        },
      }),
    ).rejects.toThrow("checkpoint disk full");
    expect(rawJournal.get(PROJECT_KEY)).toBe(before);
    expect(saves).toBe(0);

    const archiveEnv = await setup();
    await addActive(archiveEnv.captureStore, "rec-1");
    vi.spyOn(archiveEnv.captureStore, "archive").mockRejectedValue(new Error("archive disk full"));
    await expect(
      archiveEnv.run({
        journalStore,
        captureStore: archiveEnv.captureStore,
        executor: {
          async run() {
            return { report: "done", proposals: [] };
          },
        },
      }),
    ).rejects.toThrow("archive disk full");
    expect(rawJournal.get(PROJECT_KEY)).toBe(before);
    expect(saves).toBe(0);
  });

  it("records recovery-only completion without replacing the previous last success", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    await env.checkpointStore.save(
      PROJECT_KEY,
      makeCheckpoint({ rounds: 3, pendingArchive: ["rec-1"] }),
    );
    await env.journalStore.save(PROJECT_KEY, previousJournal());
    let modelCalls = 0;
    const result = await env.run({
      executor: {
        async run() {
          modelCalls += 1;
          return { report: "unexpected", proposals: [] };
        },
      },
    });
    expect(modelCalls).toBe(0);
    expect(result.ok).toBe(true);
    const journal = await env.journalStore.load(PROJECT_KEY);
    expect(journal?.lastRun?.outcome).toBe("completed");
    expect(journal?.lastRun?.rounds).toBe(3);
    expect(journal?.lastRun?.scanned).toBe(0);
    expect(journal?.lastSuccess).toEqual(previousJournal().lastSuccess);
  });
  it("appends one work-mode feedback record only for completed runs with complaints", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const feedbackStore = new WorkModeFeedbackStore(env.dataDir);
    const withComplaints = await env.run({
      feedbackStore,
      executor: {
        async run() {
          return {
            report: "done",
            proposals: [],
            workModeComplaints: ["tool results were truncated", "turn budget too tight"],
          };
        },
      },
    });
    expect(withComplaints.ok).toBe(true);
    const records = await feedbackStore.recent();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      version: 1,
      projectKey: PROJECT_KEY,
      model: "test/model",
      complaints: ["tool results were truncated", "turn budget too tight"],
    });
    expect(records[0]).not.toHaveProperty("reportPath");

    await addActive(env.captureStore, "rec-2");
    const withoutComplaints = await env.run({
      feedbackStore,
      executor: {
        async run() {
          return { report: "done again", proposals: [] };
        },
      },
    });
    expect(withoutComplaints.ok).toBe(true);
    expect(await feedbackStore.recent()).toHaveLength(1);

    await addActive(env.captureStore, "rec-3");
    const withReport = await env.run({
      feedbackStore,
      executor: {
        async run() {
          return {
            report: "done with report",
            proposals: [
              {
                action: "upsert" as const,
                scope: "global" as const,
                category: "convention" as const,
                name: "feedback-report-note",
                description: "candidate with a report",
                content: "Keep this feedback candidate pending.",
                reason: "test",
              },
            ],
            workModeComplaints: ["with report"],
          };
        },
      },
    });
    expect(withReport.ok).toBe(true);
    expect(withReport.reportPath).toBeDefined();
    const withReportRecords = await feedbackStore.recent();
    expect(withReportRecords).toHaveLength(2);
    expect(withReportRecords[0]).toMatchObject({
      reportPath: withReport.reportPath,
      complaints: ["with report"],
    });
  });

  it("keeps a work-mode feedback write failure advisory on completed runs", async () => {
    const env = await setup();
    await addActive(env.captureStore, "rec-1");
    const notices: Array<{ message: string; type: string }> = [];
    const failingStore = {
      path: "/tmp/unused/work-mode.jsonl",
      append: async () => {
        throw new Error("feedback disk full");
      },
      recent: async () => [],
    } as unknown as WorkModeFeedbackStore;
    const result = await env.run({
      feedbackStore: failingStore,
      executor: {
        async run() {
          return { report: "done", proposals: [], workModeComplaints: ["friction"] };
        },
      },
      onNotice: (message, type) => notices.push({ message, type }),
    });
    expect(result.ok).toBe(true);
    expect(result.reportPath).toBeUndefined();
    expect(result.warnings.join("\n")).toContain(
      "Work-mode feedback could not be saved: feedback disk full",
    );
    expect(notices).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("Work-mode feedback could not be saved"),
        type: "warning",
      }),
    );
  });
});
