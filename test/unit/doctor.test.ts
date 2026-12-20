/**
 * Read-only doctor health check: OK/WARN/FAIL findings, paths, next steps and
 * proof that running it never writes to the data directory.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BundleStore } from "../../src/bundle-store.js";
import { CaptureStore } from "../../src/capture-store.js";
import { ChangeLog } from "../../src/changes.js";
import { resolveConfig } from "../../src/config.js";
import { formatDoctorReport, runDoctor } from "../../src/doctor.js";
import { DreamCoordinatorStore } from "../../src/dream-coordinator.js";
import { NightlyScheduleStore } from "../../src/dream-nightly.js";
import { SessionEndDreamStateStore } from "../../src/dream-session-end.js";
import { DreamManualRequestStore, DreamProjectStateStore } from "../../src/dream-state.js";
import { PendingWrites } from "../../src/pending.js";
import { ProvenanceStore } from "../../src/provenance.js";
import { ProvisionalStore } from "../../src/provisional-store.js";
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
  const bundleStore = new BundleStore(dataDir);
  const options = {
    config,
    projectKey,
    changeLog: new ChangeLog(dataDir),
    usage: new UsageStore(dataDir),
    provenance: new ProvenanceStore(dataDir),
    quarantine: new QuarantineStore(dataDir),
    pendingWrites: new PendingWrites(),
    reviewStore,
    provisionalStore: new ProvisionalStore(dataDir),
    bundleStore,
    captureStore: new CaptureStore(dataDir),
    coordinatorStore: new DreamCoordinatorStore(dataDir),
    projectStateStore: new DreamProjectStateStore(dataDir),
    manualRequestStore: new DreamManualRequestStore(dataDir),
    scheduleStore: new NightlyScheduleStore(dataDir),
    sessionEndStore: new SessionEndDreamStateStore(dataDir),
  };
  return { root, dataDir, projectKey, options, reviewStore, bundleStore };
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
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.set(path, (await readFile(path)).toString("base64"));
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
    const { dataDir, options, bundleStore, projectKey } = await setup();
    await write(join(dataDir, "global", "entries", "broken.md"), "not frontmatter\n");
    await write(join(bundleStore.journalDir(projectKey), "tx-1.json"), "not json");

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

  it("never writes to the data directory", async () => {
    const { dataDir, options, reviewStore, bundleStore, projectKey } = await setup();
    await write(join(dataDir, "usage.json"), "{not json");
    await write(join(dataDir, "global", "entries", "broken.md"), "not frontmatter\n");
    await write(join(reviewStore.pendingDir(projectKey), "broken.json"), "{oops");
    await write(join(bundleStore.journalDir(projectKey), "tx-1.json"), "not json");
    const before = await snapshotData(dataDir);

    await runDoctor(options);

    const after = await snapshotData(dataDir);
    expect(after).toEqual(before);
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
});
