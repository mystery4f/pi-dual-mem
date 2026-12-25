/**
 * Shared dream project state and coalesced manual request files.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DreamManualRequestStore,
  DreamProjectStateStore,
  projectStateProgress,
} from "../../src/dream-state.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-state-"));
  roots.push(root);
  const dataDir = join(root, "data");
  return {
    dataDir,
    projectStore: new DreamProjectStateStore(dataDir),
    requestStore: new DreamManualRequestStore(dataDir),
  };
}

describe("dream project state", () => {
  it("stores active progress, preserves last across active writes, and clears active on finish", async () => {
    const { projectStore } = await setup();
    await projectStore.updateActive("project-a", {
      runId: "run-1",
      sessionId: "session-a",
      pid: 7,
      hostname: "host",
      startedAt: "2026-01-02T03:04:05.000Z",
      heartbeatAt: "2026-01-02T03:04:06.000Z",
      stage: "scanning",
      domains: ["git"],
      total: 3,
    });
    const active = await projectStore.load("project-a");
    expect(active?.active?.runId).toBe("run-1");
    expect(active?.active?.domains).toEqual(["git"]);

    await projectStore.finish("project-a", {
      outcome: "completed",
      finishedAt: "2026-01-02T03:04:07.000Z",
      domains: ["git"],
      queued: 1,
    });
    const finished = await projectStore.load("project-a");
    expect(finished?.active).toBeUndefined();
    expect(finished?.last?.outcome).toBe("completed");

    await projectStore.updateActive("project-a", {
      runId: "run-2",
      sessionId: "session-a",
      pid: 7,
      hostname: "host",
      startedAt: "2026-01-02T03:04:08.000Z",
      heartbeatAt: "2026-01-02T03:04:08.000Z",
    });
    const next = await projectStore.load("project-a");
    expect(next?.active?.runId).toBe("run-2");
    expect(next?.last?.outcome).toBe("completed");
  });

  it("finish only clears the matching active run and preserves a newer run", async () => {
    const { projectStore } = await setup();
    await projectStore.updateActive("project-a", {
      runId: "run-1",
      sessionId: "session-a",
      pid: 7,
      hostname: "host",
      startedAt: "2026-01-02T03:04:05.000Z",
      heartbeatAt: "2026-01-02T03:04:06.000Z",
    });
    const finished = await projectStore.finish(
      "project-a",
      { outcome: "completed", finishedAt: "2026-01-02T03:04:07.000Z" },
      "run-1",
    );
    expect(finished.active).toBeUndefined();
    expect(finished.last?.outcome).toBe("completed");

    await projectStore.updateActive("project-a", {
      runId: "run-2",
      sessionId: "session-b",
      pid: 8,
      hostname: "host",
      startedAt: "2026-01-02T03:04:08.000Z",
      heartbeatAt: "2026-01-02T03:04:09.000Z",
    });
    const guarded = await projectStore.finish(
      "project-a",
      { outcome: "failed", finishedAt: "2026-01-02T03:04:10.000Z" },
      "run-1",
    );
    expect(guarded.active?.runId).toBe("run-2");
    expect(guarded.last?.outcome).toBe("completed");
    expect((await projectStore.load("project-a"))?.active?.runId).toBe("run-2");
  });

  it("ignores corrupt state files without inventing active or last values", async () => {
    const { projectStore } = await setup();
    const path = projectStore.pathFor("project-a");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "not json", "utf8");
    expect(await projectStore.load("project-a")).toBeUndefined();
  });
  it("projects fresh active state as running metadata and counts", () => {
    const progress = projectStateProgress(
      {
        version: 1,
        projectKey: "project-a",
        active: {
          runId: "run-1",
          sessionId: "session-a",
          pid: 7,
          hostname: "host",
          startedAt: "2026-01-02T03:04:05.000Z",
          heartbeatAt: "2026-01-02T03:04:10.000Z",
          stage: "asking-model",
          model: "test/dream-1",
          project: "project-a",
          queued: 2,
        },
      },
      { now: Date.parse("2026-01-02T03:04:20.000Z"), ttlMs: 60_000 },
    );
    expect(progress).toEqual({
      outcome: "running",
      stage: "asking-model",
      model: "test/dream-1",
      project: "project-a",
      queued: 2,
    });
  });

  it("marks a stale active heartbeat as interrupted/unknown with its last counts", () => {
    const progress = projectStateProgress(
      {
        version: 1,
        projectKey: "project-a",
        active: {
          runId: "run-1",
          sessionId: "session-a",
          pid: 7,
          hostname: "host",
          startedAt: "2026-01-02T03:04:05.000Z",
          heartbeatAt: "2026-01-02T03:04:10.000Z",
          stage: "scanning",
          model: "test/dream-1",
        },
      },
      { now: Date.parse("2026-01-02T03:05:11.000Z"), ttlMs: 60_000 },
    );
    expect(progress).toMatchObject({
      outcome: "interrupted",
      finishedAt: "2026-01-02T03:04:10.000Z",
      stage: "scanning",
      model: "test/dream-1",
      project: "project-a",
      error: "Dream heartbeat expired; the outcome is unknown.",
    });
  });

  it("projects the last outcome when no active run exists", () => {
    expect(
      projectStateProgress({
        version: 1,
        projectKey: "project-a",
        last: {
          outcome: "failed",
          finishedAt: "2026-01-02T03:04:07.000Z",
          project: "project-a",
          error: "provider down",
          queued: 1,
        },
      }),
    ).toEqual({
      outcome: "failed",
      finishedAt: "2026-01-02T03:04:07.000Z",
      project: "project-a",
      error: "provider down",
      queued: 1,
    });
  });

  it("ignores removed pending snapshot fields in old stored state", async () => {
    const { projectStore } = await setup();
    const path = projectStore.pathFor("project-a");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        projectKey: "project-a",
        active: {
          runId: "run-1",
          sessionId: "session-a",
          pid: 7,
          hostname: "host",
          startedAt: "2026-01-02T03:04:05.000Z",
          heartbeatAt: "2026-01-02T03:04:10.000Z",
          stage: "asking-model",
          queued: 2,
          pending: 4,
          pendingShared: 3,
          pendingLocal: 1,
        },
      }),
      "utf8",
    );
    const state = await projectStore.load("project-a");
    const progress = projectStateProgress(state, {
      now: Date.parse("2026-01-02T03:04:20.000Z"),
      ttlMs: 60_000,
    });
    expect(progress).toEqual({
      outcome: "running",
      stage: "asking-model",
      project: "project-a",
      queued: 2,
    });
  });

  it("drops a malformed active record and falls back to a valid last record", async () => {
    const { projectStore } = await setup();
    const path = projectStore.pathFor("project-a");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        projectKey: "project-a",
        active: { runId: "broken" },
        last: { outcome: "cancelled", finishedAt: "2026-01-02T03:04:07.000Z" },
      }),
      "utf8",
    );
    const state = await projectStore.load("project-a");
    expect(state?.active).toBeUndefined();
    expect(projectStateProgress(state)).toMatchObject({
      outcome: "cancelled",
      project: "project-a",
    });
  });

  it("settles a stale active run into a persisted interrupted last record", async () => {
    const { projectStore } = await setup();
    await projectStore.updateActive("project-a", {
      runId: "run-1",
      sessionId: "session-a",
      pid: 7,
      hostname: "host",
      startedAt: "2026-01-02T03:04:05.000Z",
      heartbeatAt: "2026-01-02T03:04:10.000Z",
      stage: "scanning",
      model: "test/dream-1",
      project: "project-a",
      domains: ["git"],
      queued: 2,
      scanned: 4,
      total: 5,
    });
    const settled = await projectStore.settleStale("project-a", {
      now: Date.parse("2026-01-02T03:05:11.000Z"),
      ttlMs: 60_000,
    });
    expect(settled?.active).toBeUndefined();
    expect(settled?.last).toEqual({
      outcome: "interrupted",
      finishedAt: "2026-01-02T03:05:11.000Z",
      model: "test/dream-1",
      project: "project-a",
      domains: ["git"],
      scanned: 4,
      total: 5,
      queued: 2,
      error: "Dream heartbeat expired; the outcome is unknown.",
    });
    expect(await projectStore.load("project-a")).toEqual(settled);

    const again = await projectStore.settleStale("project-a", {
      now: Date.parse("2026-01-02T04:00:00.000Z"),
      ttlMs: 60_000,
    });
    expect(again).toEqual(settled);
  });

  it("keeps a fresh active run untouched and writes nothing", async () => {
    const { projectStore } = await setup();
    await projectStore.updateActive("project-a", {
      runId: "run-1",
      sessionId: "session-a",
      pid: 7,
      hostname: "host",
      startedAt: "2026-01-02T03:04:05.000Z",
      heartbeatAt: "2026-01-02T03:04:10.000Z",
    });
    const path = projectStore.pathFor("project-a");
    const before = await readFile(path, "utf8");
    const settled = await projectStore.settleStale("project-a", {
      now: Date.parse("2026-01-02T03:04:20.000Z"),
      ttlMs: 60_000,
    });
    expect(settled?.active?.runId).toBe("run-1");
    expect(await readFile(path, "utf8")).toBe(before);
  });

  it("returns an absent or active-less state untouched without writing", async () => {
    const { projectStore } = await setup();
    expect(await projectStore.settleStale("missing", { now: 0 })).toBeUndefined();
    await projectStore.finish("project-a", {
      outcome: "completed",
      finishedAt: "2026-01-02T03:04:07.000Z",
    });
    const path = projectStore.pathFor("project-a");
    const before = await readFile(path, "utf8");
    const state = await projectStore.settleStale("project-a", {
      now: Date.parse("2026-01-03T00:00:00.000Z"),
    });
    expect(state?.last?.outcome).toBe("completed");
    expect(await readFile(path, "utf8")).toBe(before);
  });

  it("honors the ttl override when deciding staleness and preserves a recorded error", async () => {
    const { projectStore } = await setup();
    await projectStore.updateActive("project-a", {
      runId: "run-1",
      sessionId: "session-a",
      pid: 7,
      hostname: "host",
      startedAt: "2026-01-02T03:04:05.000Z",
      heartbeatAt: "2026-01-02T03:04:10.000Z",
      error: "provider reset",
      reportPath: "/tmp/report.md",
    });
    const fresh = await projectStore.settleStale("project-a", {
      now: Date.parse("2026-01-02T03:06:30.000Z"),
      ttlMs: 300_000,
    });
    expect(fresh?.active?.runId).toBe("run-1");
    const settled = await projectStore.settleStale("project-a", {
      now: Date.parse("2026-01-02T03:06:30.000Z"),
      ttlMs: 60_000,
    });
    expect(settled?.last?.outcome).toBe("interrupted");
    expect(settled?.last?.error).toBe("provider reset");
    expect(settled?.last?.reportPath).toBe("/tmp/report.md");
  });
});

describe("dream manual request store", () => {
  it("coalesces concurrent requests into one and consumes it at most once", async () => {
    const { requestStore } = await setup();
    const results = await Promise.all([
      requestStore.enqueue({
        projectKey: "project-a",
        sessionId: "session-a",
        domains: ["git"],
      }),
      requestStore.enqueue({
        projectKey: "project-a",
        sessionId: "session-b",
        domains: ["typescript"],
      }),
      requestStore.enqueue({
        projectKey: "project-a",
        sessionId: "session-c",
        domains: ["git"],
      }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(
      await requestStore.enqueue({
        projectKey: "project-a",
        sessionId: "session-d",
      }),
    ).toBe(false);

    const firstTake = await requestStore.take("project-a");
    expect(firstTake?.projectKey).toBe("project-a");
    expect(firstTake?.domains).toBeDefined();
    expect(await requestStore.take("project-a")).toBeUndefined();
    expect(await requestStore.load("project-a")).toBeUndefined();

    expect(
      await requestStore.enqueue({
        projectKey: "project-a",
        sessionId: "session-e",
        domains: ["typescript"],
      }),
    ).toBe(true);
    const secondTake = await requestStore.take("project-a");
    expect(secondTake?.sessionId).toBe("session-e");
    expect(secondTake?.domains).toEqual(["typescript"]);
  });

  it("replaces an invalid request file when a new request arrives", async () => {
    const { requestStore } = await setup();
    const path = requestStore.pathFor("project-a");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{broken", "utf8");
    expect(
      await requestStore.enqueue({
        projectKey: "project-a",
        sessionId: "session-a",
      }),
    ).toBe(true);
    const request = await requestStore.take("project-a");
    expect(request?.sessionId).toBe("session-a");
  });

  it("round-trips a round request and accepts a legacy record without one", async () => {
    const { requestStore } = await setup();
    expect(
      await requestStore.enqueue({
        projectKey: "project-a",
        sessionId: "session-a",
        request: "review auth docs",
      }),
    ).toBe(true);
    const withRequest = await requestStore.take("project-a");
    expect(withRequest).toMatchObject({ version: 1, request: "review auth docs" });
    expect(withRequest?.previousError).toBeUndefined();

    expect(
      await requestStore.enqueue({
        projectKey: "project-a",
        sessionId: "session-b",
        previousError: "timeout",
      }),
    ).toBe(true);
    const legacy = await requestStore.take("project-a");
    expect(legacy?.version).toBe(1);
    expect(legacy?.previousError).toBe("timeout");
    expect(legacy?.request).toBeUndefined();
  });
});
