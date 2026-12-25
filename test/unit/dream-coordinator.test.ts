/**
 * Project-level dream coordinator lease lifecycle: atomic acquire, heartbeat,
 * TTL takeover, token-safe release, and coordinator promotion/loss.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DreamCoordinator, DreamCoordinatorStore } from "../../src/dream-coordinator.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-coordinator-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const store = new DreamCoordinatorStore(dataDir);
  let nowMs = Date.parse("2026-01-02T03:04:05.000Z");
  const now = () => new Date(nowMs);
  return {
    dataDir,
    store,
    now,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out waiting for coordinator state");
}

describe("dream coordinator lease", () => {
  it("acquires atomically, refreshes heartbeat, rejects concurrent holders, and releases", async () => {
    const { store, now, advance } = await setup();
    const first = await store.acquire({
      projectKey: "project-a",
      sessionId: "session-a",
      pid: 101,
      hostname: "host-a",
      now,
      ttlMs: 1000,
      heartbeatMs: 100,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.message);
    expect(first.handle.lease).toMatchObject({
      version: 1,
      projectKey: "project-a",
      sessionId: "session-a",
      pid: 101,
      hostname: "host-a",
    });

    const second = await store.acquire({
      projectKey: "project-a",
      sessionId: "session-b",
      now,
      ttlMs: 1000,
    });
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error("second acquire unexpectedly succeeded");
    expect(second.holder?.token).toBe(first.handle.lease.token);

    advance(500);
    expect(await first.handle.heartbeat()).toBe(true);
    const refreshed = await store.load("project-a");
    expect(refreshed?.token).toBe(first.handle.lease.token);
    expect(refreshed?.heartbeatAt).toBe(now().toISOString());
    expect(await first.handle.verify()).toBe(true);

    await first.handle.release();
    expect(await store.load("project-a")).toBeUndefined();

    const third = await store.acquire({
      projectKey: "project-a",
      sessionId: "session-c",
      now,
      ttlMs: 1000,
    });
    expect(third.ok).toBe(true);
    if (!third.ok) throw new Error(third.message);
    await first.handle.release();
    const afterOldRelease = await store.load("project-a");
    expect(afterOldRelease?.token).toBe(third.handle.lease.token);
    await third.handle.release();
  });

  it("takes over after TTL expiry without letting the old handle overwrite or release the new lease", async () => {
    const { store, now, advance } = await setup();
    const first = await store.acquire({
      projectKey: "project-a",
      sessionId: "session-a",
      now,
      ttlMs: 100,
      heartbeatMs: 25,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.message);

    advance(101);
    const second = await store.acquire({
      projectKey: "project-a",
      sessionId: "session-b",
      now,
      ttlMs: 100,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error(second.message);
    expect(second.handle.lease.token).not.toBe(first.handle.lease.token);

    expect(await first.handle.heartbeat()).toBe(false);
    expect(await first.handle.verify()).toBe(false);
    await first.handle.release();

    const current = await store.load("project-a");
    expect(current?.token).toBe(second.handle.lease.token);
    expect(await second.handle.verify()).toBe(true);
    await second.handle.release();
  });

  it("promotes a waiting coordinator after release and notices lease loss", async () => {
    const { store, now, advance } = await setup();
    const events: string[] = [];
    const first = new DreamCoordinator({
      store,
      projectKey: "project-a",
      sessionId: "session-a",
      now,
      ttlMs: 500,
      heartbeatMs: 10,
      retryMs: 10,
      onBecomeLeader: () => {
        events.push("first:leader");
      },
      onLeadershipEnded: (reason) => events.push(`first:${reason}`),
    });
    const second = new DreamCoordinator({
      store,
      projectKey: "project-a",
      sessionId: "session-b",
      now,
      ttlMs: 500,
      heartbeatMs: 10,
      retryMs: 10,
      onBecomeLeader: () => {
        events.push("second:leader");
      },
      onLeadershipEnded: (reason) => events.push(`second:${reason}`),
    });

    expect(await first.start()).toBe(true);
    expect(await second.start()).toBe(false);
    expect(events).toEqual(["first:leader"]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(second.isLeader()).toBe(false);

    await first.stop();
    expect(first.isLeader()).toBe(false);
    expect(events).toContain("first:stopped");
    await waitFor(() => second.isLeader());
    expect(events).toContain("second:leader");

    await second.stop();
    const lease = await store.load("project-a");
    expect(lease).toBeUndefined();

    const crashed = new DreamCoordinator({
      store,
      projectKey: "project-b",
      sessionId: "crashed",
      now,
      ttlMs: 100,
      heartbeatMs: 10_000,
      retryMs: 10,
      onLeadershipEnded: (reason) => events.push(`crashed:${reason}`),
    });
    expect(await crashed.start()).toBe(true);
    advance(101);
    const takeover = new DreamCoordinator({
      store,
      projectKey: "project-b",
      sessionId: "takeover",
      now,
      ttlMs: 100,
      heartbeatMs: 10_000,
      retryMs: 10,
    });
    expect(await takeover.start()).toBe(true);
    expect(await crashed.verify()).toBe(false);
    expect(events).toContain("crashed:lost");
    await crashed.stop();
    await takeover.stop();
  });

  it("keeps leadership when the onHeartbeat callback throws", async () => {
    const { store, now } = await setup();
    const events: string[] = [];
    let beats = 0;
    const coordinator = new DreamCoordinator({
      store,
      projectKey: "project-a",
      sessionId: "session-a",
      now,
      ttlMs: 500,
      heartbeatMs: 10,
      retryMs: 10,
      onHeartbeat: () => {
        beats += 1;
        throw new Error("heartbeat callback failed");
      },
      onLeadershipEnded: (reason) => events.push(reason),
    });
    expect(await coordinator.start()).toBe(true);
    await waitFor(() => beats >= 2);
    expect(coordinator.isLeader()).toBe(true);
    expect(events).toEqual([]);
    expect(await coordinator.verify()).toBe(true);
    await coordinator.stop();
    expect(events).toEqual(["stopped"]);
  });

  it("inspects missing, damaged, unreadable and active lease files without rewriting them", async () => {
    const { store, now } = await setup();
    const missing = await store.inspectLease("project-a");
    expect(missing).toEqual({ status: "missing", path: store.pathFor("project-a") });

    const acquired = await store.acquire({
      projectKey: "project-a",
      sessionId: "a",
      now,
      ttlMs: 1000,
    });
    expect(acquired.ok).toBe(true);
    const rawBefore = await readFile(store.pathFor("project-a"), "utf8");
    const active = await store.inspectLease("project-a");
    expect(active.status).toBe("ok");
    if (active.status === "ok") expect(active.lease.sessionId).toBe("a");
    expect(await readFile(store.pathFor("project-a"), "utf8")).toBe(rawBefore);

    const damagedPath = store.pathFor("project-b");
    await mkdir(join(damagedPath, ".."), { recursive: true });
    await writeFile(damagedPath, JSON.stringify({ version: 1, projectKey: "project-b" }), "utf8");
    expect(await store.inspectLease("project-b")).toEqual({ status: "damaged", path: damagedPath });

    const unreadablePath = store.pathFor("project-c");
    await mkdir(unreadablePath, { recursive: true });
    const unreadable = await store.inspectLease("project-c");
    expect(unreadable.status).toBe("unreadable");
    if (unreadable.status === "unreadable") {
      expect(unreadable.path).toBe(unreadablePath);
      expect(unreadable.error.length).toBeGreaterThan(0);
    }
    if (acquired.ok) await acquired.handle.release();
  });

  it("retries transient lease-lock mkdir errors without losing the lease", async () => {
    const { dataDir, now } = await setup();
    let failNext = false;
    const lockMkdir = async (path: string) => {
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      }
      await mkdir(path);
    };
    const store = new DreamCoordinatorStore(dataDir, { lockMkdir });
    const first = await store.acquire({
      projectKey: "project-a",
      sessionId: "session-a",
      now,
      ttlMs: 1000,
      heartbeatMs: 100,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.message);

    failNext = true;
    expect(await first.handle.heartbeat()).toBe(true);
    expect(await first.handle.verify()).toBe(true);
    await first.handle.release();
  });
});
