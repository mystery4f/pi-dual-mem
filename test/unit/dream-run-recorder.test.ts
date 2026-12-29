/**
 * Direct unit coverage for the dream run recorder: one report result shape,
 * report file rendering, atomic report publishing with abort checks, and the
 * journal merge rules for carried requests, steers, excerpts and advisory save
 * failures.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS,
  DREAM_ROUND_REQUEST_MAX_CHARS,
  type DreamJournalEntry,
} from "../../src/dream-journal.js";
import type { DreamLibrarySnapshot } from "../../src/dream-prompt.js";
import {
  buildDreamReportFile,
  buildDreamRunReport,
  createDreamRunRecorder,
  publishDreamReport,
} from "../../src/dream-run-recorder.js";

const PROJECT_KEY = "recorder-project";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function memoryJournalStore(seed?: DreamJournalEntry) {
  const entries = new Map<string, DreamJournalEntry>();
  if (seed !== undefined) entries.set(PROJECT_KEY, structuredClone(seed));
  return {
    entries,
    async load(projectKey: string): Promise<DreamJournalEntry | undefined> {
      const entry = entries.get(projectKey);
      return entry === undefined ? undefined : structuredClone(entry);
    },
    async save(projectKey: string, entry: DreamJournalEntry): Promise<void> {
      entries.set(projectKey, structuredClone(entry));
    },
  };
}

function library(): DreamLibrarySnapshot {
  return {
    location: "self",
    label: "self",
    indexUsage: 10,
    indexLimit: 4000,
    entries: [
      {
        location: "self",
        label: "self",
        name: "pnpm",
        description: "use pnpm",
        category: "convention",
        body: "Use pnpm for installs.",
        provenance: "manual",
        injections: 1,
        reads: 0,
        lists: 0,
      },
    ],
  };
}

describe("dream run report shape", () => {
  it("defaults failure counters and omits undefined optional fields", () => {
    const report = buildDreamRunReport({ ok: false, warnings: ["broken"], error: "broken" });
    expect(report).toStrictEqual({
      ok: false,
      queued: 0,
      quarantined: 0,
      skipped: 0,
      warnings: ["broken"],
      error: "broken",
    });
    expect("cancelled" in report).toBe(false);
    expect("lockContention" in report).toBe(false);
    expect("duplicates" in report).toBe(false);
    expect("reportPath" in report).toBe(false);
  });

  it("carries every success field and keeps work-mode complaints optional", () => {
    const report = buildDreamRunReport({
      ok: true,
      reportPath: "/data/dreams/r.md",
      queued: 2,
      quarantined: 1,
      skipped: 3,
      duplicates: 4,
      refusedCollision: 5,
      totalCaptures: 6,
      scanned: 7,
      outsideWindow: 8,
      consumed: 9,
      remaining: 10,
      unreadable: 11,
      warnings: ["w"],
      workModeComplaints: ["friction"],
    });
    expect(report).toStrictEqual({
      ok: true,
      reportPath: "/data/dreams/r.md",
      queued: 2,
      quarantined: 1,
      skipped: 3,
      duplicates: 4,
      refusedCollision: 5,
      totalCaptures: 6,
      scanned: 7,
      outsideWindow: 8,
      consumed: 9,
      remaining: 10,
      unreadable: 11,
      warnings: ["w"],
      workModeComplaints: ["friction"],
    });
    const plain = buildDreamRunReport({ ok: true, warnings: [] });
    expect("workModeComplaints" in plain).toBe(false);
  });

  it("supports the cancelled and lock-contention flags on the same shape", () => {
    expect(
      buildDreamRunReport({ ok: false, cancelled: true, warnings: ["c"], error: "c" }),
    ).toStrictEqual({
      ok: false,
      cancelled: true,
      queued: 0,
      quarantined: 0,
      skipped: 0,
      warnings: ["c"],
      error: "c",
    });
    expect(
      buildDreamRunReport({ ok: false, lockContention: true, warnings: ["l"], error: "l" }),
    ).toStrictEqual({
      ok: false,
      lockContention: true,
      queued: 0,
      quarantined: 0,
      skipped: 0,
      warnings: ["l"],
      error: "l",
    });
  });
});

describe("dream report file rendering", () => {
  it("renders the report sections, notes and optional complaint block in order", () => {
    const text = buildDreamReportFile({
      timestamp: "2026-12-24T01:02:03.456Z",
      modelLabel: "test/model",
      projectKey: PROJECT_KEY,
      t0Summary: "total=1 · scanned=1 · outsideWindow=0 · consumed=1 · remaining=0 · unreadable=0",
      candidateSummary: "queued=1 · duplicates=0 · refusedCollision=0 · quarantined=0 · skipped=0",
      pendingSummary: { total: 2, shared: 1, local: 1 },
      maxPending: 10,
      backlogWarning: "pending dream backlog",
      libraries: [library()],
      findings: {
        duplicates: ['duplicate name "pnpm" in self: pnpm'],
        nearDuplicates: [],
        neverUsed: [],
        stale: [],
        overBudget: [],
      },
      report: "Model summary.",
      notes: ["candidate 1 queued as dream-00000001: dream upsert global (convention): pnpm"],
      workModeComplaints: ["tool results were truncated"],
    });
    expect(text.startsWith("# Dream report — 2026-12-24T01:02:03.456Z\n")).toBe(true);
    expect(text).toContain("- Generated: 2026-12-24T01:02:03.456Z");
    expect(text).toContain("- Model: test/model");
    expect(text).toContain(`- Project: ${PROJECT_KEY}`);
    expect(text).toContain("- pending: 2 / 10 (shared 1 · local 1)");
    expect(text).toContain("- warning: pending dream backlog");
    expect(text).toContain("- Libraries scanned: self (1 entries)");
    expect(text).toContain("## Deterministic findings");
    expect(text).toContain('- duplicate: duplicate name "pnpm" in self: pnpm');
    expect(text).toContain("## Model report");
    expect(text).toContain("Model summary.");
    expect(text).toContain("## Work mode complaints");
    expect(text).toContain("- tool results were truncated");
    expect(text).toContain("## Candidates");
    expect(text).toContain(
      "- candidate 1 queued as dream-00000001: dream upsert global (convention): pnpm",
    );
    expect(text).toContain("Candidates are proposals only; review them in /dual-mem pending.");
    expect(text).toContain(
      "Operations in one proposal bundle are confirmed or rejected together, including a merge's upsert and deletes.",
    );
    const findingsIndex = text.indexOf("## Deterministic findings");
    const reportIndex = text.indexOf("## Model report");
    const complaintsIndex = text.indexOf("## Work mode complaints");
    const candidatesIndex = text.indexOf("## Candidates");
    expect(findingsIndex).toBeLessThan(reportIndex);
    expect(reportIndex).toBeLessThan(complaintsIndex);
    expect(complaintsIndex).toBeLessThan(candidatesIndex);
  });

  it("omits whole-library findings from a light report file", () => {
    const text = buildDreamReportFile({
      timestamp: "2026-12-24T01:02:03.456Z",
      modelLabel: "test/model",
      projectKey: PROJECT_KEY,
      mode: "light",
      t0Summary: "t0",
      candidateSummary: "candidates",
      pendingSummary: { total: 0, shared: 0, local: 0 },
      maxPending: 10,
      libraries: [library()],
      findings: {
        duplicates: ['duplicate name "pnpm" in self: pnpm'],
        nearDuplicates: ["similar entries (similarity 0.91): self: a; self: b"],
        neverUsed: ["self: unused (injections=0, reads=0, lists=0)"],
        stale: ["self: stale (lastUsedAt=2026-10-01T00:00:00.000Z)"],
        overBudget: ["global: index 3600/4000 characters (90%)"],
      },
      report: "Only light findings.",
      notes: [],
    });
    expect(text).toContain("- Mode: light");
    expect(text).toContain("## Deterministic findings");
    expect(text).toContain("- similar: similar entries (similarity 0.91): self: a; self: b");
    expect(text).not.toContain("- duplicate:");
    expect(text).not.toContain("- never used:");
    expect(text).not.toContain("- stale:");
    expect(text).not.toContain("- index near or over budget:");
  });

  it("renders empty findings and notes placeholders and omits complaints when absent", () => {
    const text = buildDreamReportFile({
      timestamp: "2026-12-24T01:02:03.456Z",
      modelLabel: "test/model",
      projectKey: PROJECT_KEY,
      t0Summary: "t0",
      candidateSummary: "candidates",
      pendingSummary: { total: 0, shared: 0, local: 0 },
      maxPending: 10,
      libraries: [],
      findings: { duplicates: [], nearDuplicates: [], neverUsed: [], stale: [], overBudget: [] },
      report: "Only report.",
      notes: [],
    });
    expect(text).toContain("- Libraries scanned: (none)");
    expect(text).toContain("## Deterministic findings\n\n- (none)\n");
    expect(text).toContain("## Candidates\n\n- (none)\n");
    expect(text).not.toContain("## Work mode complaints");
    expect(text).not.toContain("- warning:");
  });
});

describe("dream report publishing", () => {
  it("writes the report atomically and returns the timestamped path", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-recorder-"));
    roots.push(root);
    const reportPath = await publishDreamReport({
      dataDir: root,
      timestamp: "2026-12-24T01:02:03.456Z",
      reportText: "report body\n",
    });
    expect(basename(reportPath)).toBe("2026-12-24T01-02-03-456Z.md");
    expect(await readFile(reportPath, "utf8")).toBe("report body\n");
    const names = await readdir(join(root, "dreams"));
    expect(names).toEqual(["2026-12-24T01-02-03-456Z.md"]);
  });

  it("throws AbortError before writing when the signal is already aborted", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-recorder-"));
    roots.push(root);
    const controller = new AbortController();
    controller.abort();
    await expect(
      publishDreamReport({
        dataDir: root,
        timestamp: "2026-12-24T01:02:03.456Z",
        reportText: "never written",
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError", message: "Dream cancelled." });
    await expect(readdir(join(root, "dreams"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("surfaces a publish failure when the dreams path is blocked", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-recorder-"));
    roots.push(root);
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "dreams"), "blocking file", "utf8");
    await expect(
      publishDreamReport({
        dataDir: root,
        timestamp: "2026-12-24T01:02:03.456Z",
        reportText: "report",
      }),
    ).rejects.toBeInstanceOf(Error);
  });
});

describe("dream journal recorder", () => {
  it("returns no round request and skips writes when no journal store is configured", async () => {
    const recorder = await createDreamRunRecorder({
      projectKey: PROJECT_KEY,
      modelLabel: "test/model",
      notify: vi.fn(),
    });
    expect(recorder.roundRequest).toBeUndefined();
    recorder.recordExecutorResult([{ text: "note", placed: true }]);
    expect(recorder.steers).toEqual([{ text: "note", placed: true }]);
    expect(
      await recorder.writeJournal({
        at: "2026-12-24T01:00:00.000Z",
        outcome: "failed",
        model: "test/model",
        error: "boom",
      }),
    ).toBeUndefined();
    expect(
      await recorder.writeCompletedJournal({
        at: "2026-12-24T01:00:00.000Z",
        rounds: 1,
        scanned: 1,
        outsideWindow: 0,
        queued: 1,
        duplicates: 0,
        refusedCollision: 0,
        quarantined: 0,
        skipped: 0,
        report: "done",
      }),
    ).toBeUndefined();
  });

  it("carries a pending request into the round, records placed steers and carries unplaced ones", async () => {
    const store = memoryJournalStore({
      version: 1,
      projectKey: PROJECT_KEY,
      updatedAt: "2026-12-23T00:00:00.000Z",
      pendingRequest: "carried focus",
    });
    const notify = vi.fn();
    const recorder = await createDreamRunRecorder({
      projectKey: PROJECT_KEY,
      modelLabel: "test/model",
      notify,
      journalStore: store,
    });
    expect(recorder.roundRequest).toBe("carried focus");
    recorder.recordExecutorResult([
      { text: "placed note", placed: true },
      { text: "late note", placed: false },
    ]);
    expect(recorder.steers).toEqual([
      { text: "placed note", placed: true },
      { text: "late note", placed: false },
    ]);
    const warning = await recorder.writeCompletedJournal({
      at: "2026-12-24T01:00:00.000Z",
      rounds: 2,
      scanned: 3,
      outsideWindow: 1,
      queued: 1,
      duplicates: 0,
      refusedCollision: 0,
      quarantined: 0,
      skipped: 0,
      report: "  model report  ",
    });
    expect(warning).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
    const journal = await store.load(PROJECT_KEY);
    expect(journal).toEqual({
      version: 1,
      projectKey: PROJECT_KEY,
      updatedAt: "2026-12-24T01:00:00.000Z",
      lastRun: {
        at: "2026-12-24T01:00:00.000Z",
        outcome: "completed",
        mode: "full",
        model: "test/model",
        rounds: 2,
        scanned: 3,
        outsideWindow: 1,
        queued: 1,
        duplicates: 0,
        refusedCollision: 0,
        quarantined: 0,
        skipped: 0,
        request: "carried focus",
        steers: ["placed note"],
      },
      lastSuccess: {
        at: "2026-12-24T01:00:00.000Z",
        rounds: 2,
        reportExcerpt: "model report",
        scanned: 3,
        queued: 1,
      },
      pendingRequest: "late note",
    });
  });

  it("prefers a manual request and keeps the carried request alongside unplaced steers", async () => {
    const store = memoryJournalStore({
      version: 1,
      projectKey: PROJECT_KEY,
      updatedAt: "2026-12-23T00:00:00.000Z",
      pendingRequest: "carried focus",
    });
    const recorder = await createDreamRunRecorder({
      projectKey: PROJECT_KEY,
      modelLabel: "test/model",
      notify: vi.fn(),
      journalStore: store,
      request: "manual focus",
    });
    expect(recorder.roundRequest).toBe("manual focus");
    recorder.recordExecutorResult([{ text: "late note", placed: false }]);
    await recorder.writeCompletedJournal({
      at: "2026-12-24T01:00:00.000Z",
      rounds: 1,
      scanned: 1,
      outsideWindow: 0,
      queued: 0,
      duplicates: 0,
      refusedCollision: 0,
      quarantined: 0,
      skipped: 0,
      report: "done",
    });
    const journal = await store.load(PROJECT_KEY);
    expect(journal?.pendingRequest).toBe("carried focus\nlate note");
    expect(journal?.lastRun?.request).toBe("manual focus");
    expect(journal?.lastRun?.steers).toBeUndefined();
  });

  it("keeps the carried pending request and previous success when a run fails before the executor result", async () => {
    const previousSuccess = {
      at: "2026-12-23T00:00:00.000Z",
      rounds: 2,
      reportExcerpt: "previous success",
      scanned: 4,
      queued: 1,
    };
    const store = memoryJournalStore({
      version: 1,
      projectKey: PROJECT_KEY,
      updatedAt: "2026-12-23T00:00:00.000Z",
      lastRun: {
        at: "2026-12-23T00:00:00.000Z",
        outcome: "completed",
        model: "old/model",
      },
      lastSuccess: previousSuccess,
      pendingRequest: "carried focus",
    });
    const recorder = await createDreamRunRecorder({
      projectKey: PROJECT_KEY,
      modelLabel: "test/model",
      notify: vi.fn(),
      journalStore: store,
    });
    await recorder.writeJournal({
      at: "2026-12-24T01:00:00.000Z",
      outcome: "failed",
      model: "test/model",
      rounds: 3,
      scanned: 2,
      outsideWindow: 0,
      queued: 0,
      duplicates: 0,
      refusedCollision: 0,
      quarantined: 0,
      skipped: 0,
      error: "Dream failed: boom",
    });
    const journal = await store.load(PROJECT_KEY);
    expect(journal?.pendingRequest).toBe("carried focus");
    expect(journal?.lastSuccess).toEqual(previousSuccess);
    expect(journal?.lastRun).toMatchObject({
      outcome: "failed",
      request: "carried focus",
      error: "Dream failed: boom",
    });
    expect(journal?.lastRun?.steers).toBeUndefined();
  });

  it("truncates the report excerpt and joined pending request to their limits", async () => {
    const store = memoryJournalStore({
      version: 1,
      projectKey: PROJECT_KEY,
      updatedAt: "2026-12-23T00:00:00.000Z",
      pendingRequest: "a".repeat(DREAM_ROUND_REQUEST_MAX_CHARS),
    });
    const recorder = await createDreamRunRecorder({
      projectKey: PROJECT_KEY,
      modelLabel: "test/model",
      notify: vi.fn(),
      journalStore: store,
      request: "manual focus",
    });
    recorder.recordExecutorResult([{ text: "b", placed: false }]);
    await recorder.writeCompletedJournal({
      at: "2026-12-24T01:00:00.000Z",
      rounds: 1,
      scanned: 1,
      outsideWindow: 0,
      queued: 0,
      duplicates: 0,
      refusedCollision: 0,
      quarantined: 0,
      skipped: 0,
      report: "Z".repeat(1_500),
    });
    const journal = await store.load(PROJECT_KEY);
    expect(journal?.pendingRequest?.length).toBe(DREAM_ROUND_REQUEST_MAX_CHARS);
    expect(journal?.pendingRequest?.endsWith("...")).toBe(true);
    expect(journal?.lastSuccess?.reportExcerpt.length).toBeLessThanOrEqual(
      DREAM_JOURNAL_REPORT_EXCERPT_MAX_CHARS,
    );
    expect(journal?.lastSuccess?.reportExcerpt.startsWith("ZZZ")).toBe(true);
    expect(journal?.lastSuccess?.reportExcerpt.endsWith("...")).toBe(true);
  });

  it("returns a warning and notifies when the journal cannot be saved", async () => {
    const notify = vi.fn();
    const failing = {
      load: async () => undefined,
      save: async () => {
        throw new Error("journal disk full");
      },
    };
    const recorder = await createDreamRunRecorder({
      projectKey: PROJECT_KEY,
      modelLabel: "test/model",
      notify,
      journalStore: failing,
    });
    const warning = await recorder.writeJournal({
      at: "2026-12-24T01:00:00.000Z",
      outcome: "failed",
      model: "test/model",
      error: "boom",
    });
    expect(warning).toBe("Dream journal could not be saved: journal disk full");
    expect(notify).toHaveBeenCalledWith(
      "[pi-dual-mem] Dream journal could not be saved: journal disk full",
      "warning",
    );
  });

  it("ignores a journal load failure at creation and uses no carried request", async () => {
    const store = {
      load: async () => {
        throw new Error("unreadable");
      },
      save: async () => undefined,
    };
    const recorder = await createDreamRunRecorder({
      projectKey: PROJECT_KEY,
      modelLabel: "test/model",
      notify: vi.fn(),
      journalStore: store,
    });
    expect(recorder.roundRequest).toBeUndefined();
  });
});
