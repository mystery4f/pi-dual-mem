/**
 * Read-only doctor health check: OK/WARN/FAIL findings, paths, next steps and
 * proof that running it never writes to the data directory.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { ChangeLog } from "../../src/changes.js";
import { loadConfig, resolveConfig } from "../../src/config.js";
import { displayMemoryPath } from "../../src/display-path.js";
import { formatDoctorReport, runDoctor } from "../../src/doctor.js";
import { DreamCoordinatorStore } from "../../src/dream-coordinator.js";
import { NightlyScheduleStore } from "../../src/dream-nightly.js";
import { SessionEndDreamStateStore } from "../../src/dream-session-end.js";
import { DreamManualRequestStore, DreamProjectStateStore } from "../../src/dream-state.js";
import { PendingWrites } from "../../src/pending.js";
import { encodeProjectKey } from "../../src/project-key.js";
import { ProvenanceStore } from "../../src/provenance.js";
import { QuarantineStore } from "../../src/quarantine.js";
import { ReviewStore } from "../../src/review-store.js";
import { UsageStore } from "../../src/usage.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(userConfig: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-doctor-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const config = resolveConfig({ dataDir, ...userConfig });
  const projectKey = "project-a";
  const reviewStore = new ReviewStore(dataDir);
  const options = {
    config,
    projectKey,
    changeLog: new ChangeLog(dataDir),
    usage: new UsageStore(dataDir),
    provenance: new ProvenanceStore(dataDir),
    quarantine: new QuarantineStore(dataDir),
    pendingWrites: new PendingWrites(),
    reviewStore,
    captureStore: new CaptureStore(dataDir),
    coordinatorStore: new DreamCoordinatorStore(dataDir),
    projectStateStore: new DreamProjectStateStore(dataDir),
    manualRequestStore: new DreamManualRequestStore(dataDir),
    scheduleStore: new NightlyScheduleStore(dataDir),
    sessionEndStore: new SessionEndDreamStateStore(dataDir),
  };
  return { root, dataDir, projectKey, options, reviewStore };
}

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

async function snapshotData(dataDir: string): Promise<Map<string, string>> {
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
  await walk(dataDir);
  return files;
}

describe("runDoctor", () => {
  it("reports a healthy workspace with OK findings for every check", async () => {
    const { options } = await setup();
    const report = await runDoctor(options);
    expect(report.ok).toBe(true);
    expect(report.counts.fail).toBe(0);
    expect(report.counts.warn).toBe(0);
    expect(report.counts.ok).toBeGreaterThan(0);
    const checks = new Set(report.findings.map((finding) => finding.check));
    for (const check of [
      "config",
      "entries",
      "sidecars",
      "change-log",
      "reviews",
      "bundles",
      "journal",
      "coordinator",
      "dream-state",
      "schedule",
      "checkpoint",
      "capture",
    ]) {
      expect(checks.has(check)).toBe(true);
    }
    expect(report.findings.every((finding) => finding.status === "OK")).toBe(true);
    const text = formatDoctorReport(report);
    expect(text).toContain("pi-dual-mem doctor (read-only, nothing was changed)");
    expect(text).toContain("summary: ");
    expect(text).toContain("0 WARN, 0 FAIL");
  });

  it("checks the injection report: WARN at 80%, FAIL over cap", async () => {
    const { options } = await setup();
    const injectionReport = (chars: number) => ({
      guidance: { chars: 1900, entries: 0, truncated: false, dropped: 0 },
      profile: { chars: 0, entries: 0, truncated: false, dropped: 0 },
      global: { chars: 0, entries: 0, truncated: false, dropped: 0 },
      domains: { chars: Math.max(0, chars - 1900), entries: 1, truncated: false, dropped: 0 },
      totalChars: chars,
      capChars: 4000,
      overCapBy: Math.max(0, chars - 4000),
      estimatedTokens: Math.ceil(chars / 4),
    });
    const warn = await runDoctor({ ...options, injectionReport: injectionReport(3600) });
    const warnFinding = warn.findings.find((finding) => finding.check === "injection");
    expect(warnFinding?.status).toBe("WARN");
    expect(warnFinding?.message).toContain("injection: 3600/4000");
    const fail = await runDoctor({ ...options, injectionReport: injectionReport(4500) });
    const failFinding = fail.findings.find((finding) => finding.check === "injection");
    expect(failFinding?.status).toBe("FAIL");
    expect(failFinding?.next).toContain("limits.injection");
  });

  it("reports WARN findings with paths and next-step commands", async () => {
    const { dataDir, options, reviewStore, projectKey } = await setup({
      dream: { model: "bad" },
    });
    await write(join(dataDir, "usage.json"), "{not json");
    await write(join(dataDir, "changes.jsonl"), "not json\n");
    await write(join(reviewStore.pendingDir(projectKey), "broken.json"), "{oops");

    const report = await runDoctor(options);
    expect(report.ok).toBe(true);
    expect(report.counts.warn).toBeGreaterThanOrEqual(4);
    const byCheck = new Map(report.findings.map((finding) => [finding.check, finding]));
    expect(byCheck.get("config")?.status).toBe("WARN");
    expect(byCheck.get("config")?.next).toBe("/dual-mem config-fill");
    expect(byCheck.get("sidecars")?.status).toBe("WARN");
    expect(byCheck.get("sidecars")?.next).toBe("/dual-mem status reset");
    expect(byCheck.get("change-log")?.status).toBe("WARN");
    expect(byCheck.get("change-log")?.next).toBe("/dual-mem log");
    expect(byCheck.get("reviews")?.status).toBe("WARN");
    expect(byCheck.get("reviews")?.next).toBe("/dual-mem pending");
    for (const finding of report.findings) {
      if (finding.status !== "OK") {
        expect(finding.next).toBeDefined();
      }
    }
    const text = formatDoctorReport(report);
    expect(text).toContain("next: /dual-mem pending");
    expect(text).toContain("path: ");
  });

  it("reports FAIL findings for invalid entries and unreadable journals", async () => {
    const { dataDir, options, reviewStore, projectKey } = await setup();
    await write(join(dataDir, "global", "entries", "broken.md"), "not frontmatter\n");
    await write(join(reviewStore.journalDir(projectKey), "tx-1.json"), "not json");

    const report = await runDoctor(options);
    expect(report.ok).toBe(false);
    expect(report.counts.fail).toBeGreaterThanOrEqual(2);
    const entries = report.findings.find((finding) => finding.check === "entries");
    expect(entries?.status).toBe("FAIL");
    expect(entries?.next).toBe("/dual-mem audit");
    const journal = report.findings.find((finding) => finding.check === "journal");
    expect(journal?.status).toBe("FAIL");
    expect(journal?.next).toBe("/dual-mem pending");
    const text = formatDoctorReport(report);
    expect(text).toMatch(/FAIL\s+entries/);
  });

  it("reports damaged and unreadable shapes from store inspection seams", async () => {
    const { dataDir, options, projectKey } = await setup();
    const usagePath = join(dataDir, "usage-host.json");
    const quarantineDir = join(dataDir, "quarantine");
    const damagedQuarantine = join(quarantineDir, "q-1.json");
    const coordinatorPath = join(dataDir, "dreams", "coordinator", "project-a.json");
    const pendingDir = join(dataDir, "reviews", encodeProjectKey(projectKey), "pending");
    const brokenReview = join(pendingDir, "broken.json");
    const activeDir = join(dataDir, "provisional", encodeProjectKey(projectKey), "active");
    const brokenProvisional = join(activeDir, "broken.json");
    await write(brokenProvisional, "{oops");
    const report = await runDoctor({
      ...options,
      usage: {
        path: usagePath,
        inspect: async () => ({
          path: usagePath,
          files: [
            { path: `${usagePath}.damaged`, status: "damaged" as const },
            { path: `${usagePath}.unreadable`, status: "unreadable" as const, error: "EACCES" },
          ],
        }),
      } as unknown as UsageStore,
      quarantine: {
        dir: quarantineDir,
        inspect: async () => ({
          ok: true as const,
          dir: quarantineDir,
          damaged: [damagedQuarantine],
        }),
      } as unknown as QuarantineStore,
      coordinatorStore: {
        pathFor: () => coordinatorPath,
        inspectLease: async () => ({ status: "damaged" as const, path: coordinatorPath }),
      } as unknown as DreamCoordinatorStore,
      reviewStore: {
        pendingDir: () => pendingDir,
        historyDir: () => join(dataDir, "reviews", encodeProjectKey(projectKey), "history"),
        journalDir: () => join(dataDir, "transactions", encodeProjectKey(projectKey)),
        listJournalPaths: async () => [],
        listDetailed: async () => ({
          pending: [],
          history: [],
          invalid: [{ path: brokenReview, reason: "Invalid JSON" }],
          conflicts: [],
        }),
      } as unknown as ReviewStore,
    });
    const sidecars = report.findings.filter((finding) => finding.check === "sidecars");
    expect(sidecars.map((finding) => [finding.status, finding.message])).toEqual([
      ["WARN", "usage sidecar is damaged"],
      ["WARN", "cannot read usage sidecar: EACCES"],
      ["WARN", "1 damaged quarantine record(s)"],
    ]);
    expect(sidecars[1]?.path).toBe(displayMemoryPath(`${usagePath}.unreadable`));
    expect(sidecars[2]?.path).toBe(displayMemoryPath(damagedQuarantine));
    const coordinator = report.findings.find((finding) => finding.check === "coordinator");
    expect(coordinator).toMatchObject({
      status: "WARN",
      message: "coordinator lease is damaged",
      path: displayMemoryPath(coordinatorPath),
      next: "/dual-mem dream-nightly",
    });
    const reviews = report.findings.filter((finding) => finding.check === "reviews");
    expect(reviews).toEqual([
      {
        check: "reviews",
        status: "WARN",
        message: "2 unreadable review or provisional file(s)",
        path: displayMemoryPath(brokenReview),
        next: "/dual-mem pending",
      },
    ]);
  });

  it("reports unreadable coordinator and quarantine failures from fake stores", async () => {
    const { dataDir, options, projectKey } = await setup();
    const coordinatorPath = join(dataDir, "dreams", "coordinator", "project-a.json");
    const quarantineDir = join(dataDir, "quarantine");
    const report = await runDoctor({
      ...options,
      quarantine: {
        dir: quarantineDir,
        inspect: async () => ({
          ok: false as const,
          dir: quarantineDir,
          message: "Cannot read quarantine directory at quarantine: EACCES",
        }),
      } as unknown as QuarantineStore,
      coordinatorStore: {
        pathFor: () => coordinatorPath,
        inspectLease: async () => ({
          status: "unreadable" as const,
          path: coordinatorPath,
          error: "EACCES",
        }),
      } as unknown as DreamCoordinatorStore,
      reviewStore: {
        pendingDir: () => join(dataDir, "reviews", encodeProjectKey(projectKey), "pending"),
        historyDir: () => join(dataDir, "reviews", encodeProjectKey(projectKey), "history"),
        journalDir: () => join(dataDir, "transactions", encodeProjectKey(projectKey)),
        listJournalPaths: async () => [],
        listDetailed: async () => ({ pending: [], history: [], invalid: [], conflicts: [] }),
      } as unknown as ReviewStore,
    });
    const sidecars = report.findings.find((finding) => finding.check === "sidecars");
    expect(sidecars).toMatchObject({
      status: "WARN",
      message: "Cannot read quarantine directory at quarantine: EACCES",
      path: displayMemoryPath(quarantineDir),
    });
    const coordinator = report.findings.find((finding) => finding.check === "coordinator");
    expect(coordinator).toMatchObject({
      status: "WARN",
      message: "coordinator lease is unreadable: EACCES",
      path: displayMemoryPath(coordinatorPath),
    });
  });

  it("never writes to the data directory", async () => {
    const { dataDir, options, reviewStore, projectKey } = await setup();
    await write(join(dataDir, "usage.json"), "{not json");
    await write(join(dataDir, "global", "entries", "broken.md"), "not frontmatter\n");
    await write(join(reviewStore.pendingDir(projectKey), "broken.json"), "{oops");
    await write(join(reviewStore.journalDir(projectKey), "tx-1.json"), "not json");
    const before = await snapshotData(dataDir);

    await runDoctor(options);

    const after = await snapshotData(dataDir);
    expect(after).toEqual(before);
  });

  it("lists unresolved Syncthing conflicts without writing", async () => {
    const { dataDir, options, reviewStore, projectKey } = await setup();
    const historyDir = reviewStore.historyDir(projectKey);
    const reviewItem = (status: string, outcome: string, updatedAt: string) =>
      JSON.stringify(
        {
          schema: 2,
          id: "rev-1",
          projectKey,
          kind: "bundle",
          revision: `${updatedAt}:${status}`,
          signature: "sig-1",
          title: "Add rule",
          summary: "Add rule",
          source: { kind: "dream" },
          createdAt: "2026-12-23T12:00:00.000Z",
          updatedAt,
          operations: [],
          status,
          decision: { outcome, at: updatedAt, by: "user" },
        },
        null,
        2,
      );
    await write(
      join(historyDir, "rev-1.json"),
      reviewItem("applied", "confirmed", "2026-12-23T12:23:00.000Z"),
    );
    await write(
      join(historyDir, "rev-1.sync-conflict-20261224-004145-ABCD123.json"),
      reviewItem("rejected", "rejected", "2026-12-23T12:25:00.000Z"),
    );
    const entryText = "---\nname: fact\ntype: gotcha\n---\nbody\n";
    await write(join(dataDir, "global", "entries", "fact.md"), entryText);
    await write(
      join(dataDir, "global", "entries", "fact.sync-conflict-20261224-004145-ABCD123.md"),
      entryText.replace("body", "other body"),
    );
    const before = await snapshotData(dataDir);

    const report = await runDoctor(options);

    expect(await snapshotData(dataDir)).toEqual(before);
    const reviews = report.findings.filter((finding) => finding.check === "reviews");
    expect(reviews).toContainEqual({
      check: "reviews",
      status: "WARN",
      message: "1 unresolved Syncthing conflict(s)",
      path: displayMemoryPath(join(historyDir, "rev-1.json")),
      next: "/dual-mem conflicts",
    });
    const entries = report.findings.filter((finding) => finding.check === "entries");
    expect(entries).toContainEqual({
      check: "entries",
      status: "WARN",
      message: "global: 1 unresolved Syncthing conflict(s); entry bodies are never merged",
      path: displayMemoryPath(join(dataDir, "global", "entries")),
      next: "/dual-mem conflicts",
    });
  });

  it("bounds the number of findings per check", async () => {
    const { dataDir, options } = await setup();
    for (let index = 0; index < 10; index += 1) {
      await write(join(dataDir, "global", "entries", `broken-${index}.md`), "not frontmatter\n");
    }
    const report = await runDoctor(options);
    const entries = report.findings.filter((finding) => finding.check === "entries");
    expect(entries.length).toBeLessThanOrEqual(4);
    expect(report.findings.length).toBeLessThanOrEqual(41);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports unreadable user and project config files instead of OK",
    async () => {
      const base = await setup();
      const agentDir = join(base.root, "config-agent");
      const userConfigPath = join(agentDir, "pi-dual-mem.json");
      await mkdir(userConfigPath, { recursive: true });
      const userLoaded = loadConfig({ agentDir });
      const userReport = await runDoctor({
        ...base.options,
        config: { ...base.options.config, warnings: userLoaded.warnings },
        userConfigPath,
        projectConfigPath: undefined,
      });
      const userConfig = userReport.findings.find((finding) => finding.check === "config");
      expect(userConfig?.status).toBe("WARN");
      expect(userConfig?.path).toBe(userConfigPath);

      const projectRoot = join(base.root, "config-project");
      const projectConfigPath = join(projectRoot, ".pi", "pi-dual-mem.json");
      await mkdir(projectConfigPath, { recursive: true });
      const projectLoaded = loadConfig({ agentDir, cwd: projectRoot });
      const projectReport = await runDoctor({
        ...base.options,
        config: { ...base.options.config, warnings: projectLoaded.warnings },
        userConfigPath: join(agentDir, "missing.json"),
        projectConfigPath,
      });
      const projectConfig = projectReport.findings.find((finding) => finding.check === "config");
      expect(projectConfig?.status).toBe("WARN");
      expect(projectConfig?.path).toBe(projectConfigPath);
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports an unreadable durable checkpoint directory",
    async () => {
      const { dataDir, options, projectKey } = await setup();
      const dir = join(dataDir, "dream-durable", encodeProjectKey(projectKey));
      await mkdir(dir, { recursive: true });
      await chmod(dir, 0o000);
      try {
        const report = await runDoctor(options);
        const checkpoint = report.findings.find((finding) => finding.check === "checkpoint");
        expect(checkpoint?.status).toBe("WARN");
        expect(checkpoint?.path).toBe(dir);
      } finally {
        await chmod(dir, 0o755);
      }
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports unreadable capture record and archive directories",
    async () => {
      const { options, projectKey } = await setup();
      const recordsDir = options.captureStore.recordsDir(projectKey);
      const archiveDir = options.captureStore.archiveDir(projectKey);
      await mkdir(recordsDir, { recursive: true });
      await mkdir(archiveDir, { recursive: true });
      await chmod(recordsDir, 0o000);
      await chmod(archiveDir, 0o000);
      try {
        const report = await runDoctor(options);
        const capture = report.findings.filter((finding) => finding.check === "capture");
        expect(capture.length).toBeGreaterThanOrEqual(2);
        expect(capture.every((finding) => finding.status === "WARN")).toBe(true);
        expect(capture.some((finding) => finding.path === recordsDir)).toBe(true);
        expect(capture.some((finding) => finding.path === archiveDir)).toBe(true);
      } finally {
        await chmod(recordsDir, 0o755);
        await chmod(archiveDir, 0o755);
      }
    },
  );

  it("redacts secrets from config warnings and stored errors", async () => {
    const { root, dataDir, options, projectKey } = await setup();
    const secret = "sk-1234567890abcdefghijklmnop";
    const bearer = "abcdefghijklmnopqrstuvwx";
    const projectRoot = join(root, "secret-project");
    const projectConfigPath = join(projectRoot, ".pi", "pi-dual-mem.json");
    await write(projectConfigPath, JSON.stringify({ domains: `api_key=${secret}` }));
    const agentDir = join(root, "secret-agent");
    await mkdir(agentDir, { recursive: true });
    const loaded = loadConfig({ agentDir, cwd: projectRoot });
    const statePath = options.projectStateStore.pathFor(projectKey);
    await write(
      statePath,
      JSON.stringify({
        version: 1,
        projectKey,
        last: {
          outcome: "failed",
          finishedAt: new Date().toISOString(),
          error: `api_key=${secret} Bearer ${bearer}`,
        },
      }),
    );
    const report = await runDoctor({
      ...options,
      config: { ...options.config, dataDir, warnings: loaded.warnings },
      userConfigPath: undefined,
      projectConfigPath,
    });
    const text = formatDoctorReport(report);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(bearer);
    expect(text).toContain("[REDACTED]");
    expect(report.findings.some((finding) => finding.message.includes("[REDACTED]"))).toBe(true);
  });

  it("flags schema-corrupt dream state and legacy memory layout", async () => {
    const { dataDir, options, projectKey } = await setup();
    await write(
      options.projectStateStore.pathFor(projectKey),
      JSON.stringify({ version: 2, projectKey }),
    );
    const encoded = encodeProjectKey(projectKey);
    await mkdir(join(dataDir, "projects", encoded), { recursive: true });
    const report = await runDoctor(options);
    const dreamState = report.findings.find((finding) => finding.check === "dream-state");
    expect(dreamState?.status).toBe("WARN");
    const entries = report.findings.filter((finding) => finding.check === "entries");
    expect(entries.some((finding) => finding.status === "WARN")).toBe(true);
    expect(entries.some((finding) => finding.status === "OK")).toBe(false);
  });
});
