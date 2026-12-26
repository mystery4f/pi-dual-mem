/**
 * Unit tests for the canonical ReviewItem v2 store: persistence, immutable
 * decision audit, rejection feedback, signature conflicts and one-time
 * migration/compatibility from legacy provisional and bundle stores.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BundleOperation } from "../../src/bundle-store.js";
import { PendingQueue } from "../../src/pending-queue.js";
import { encodeProjectKey } from "../../src/project-key.js";
import type { ProvisionalCandidate } from "../../src/provisional-store.js";
import {
  type ReviewItem,
  ReviewMigrationError,
  ReviewStore,
  reviewItemFromCandidate,
  reviewOperationFromBundle,
} from "../../src/review-store.js";
import { MemoryLockTimeoutError } from "../../src/store.js";

const PROJECT_KEY = "review-store-project";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function makeDataDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-review-store-"));
  roots.push(root);
  return join(root, "data");
}

function operation(overrides: Partial<BundleOperation> = {}): BundleOperation {
  return {
    action: "upsert",
    scope: "global",
    category: "convention",
    name: "rule-a",
    description: "rule description",
    content: "SECRET_BODY_NEVER_IN_FEEDBACK",
    baseline: "absent",
    ...overrides,
  };
}

function makeItem(overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    schema: 2,
    id: "rev-1",
    projectKey: PROJECT_KEY,
    kind: "bundle",
    revision: "r1",
    signature: "sig-1",
    title: "Add rule",
    summary: "Add rule",
    source: { kind: "dream" },
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    operations: [reviewOperationFromBundle(operation())],
    status: "pending",
    ...overrides,
  };
}

function legacyCandidate(overrides: Record<string, unknown> = {}) {
  return {
    id: "legacy-candidate-1",
    projectKey: PROJECT_KEY,
    action: "upsert",
    scope: "global",
    category: "convention",
    name: "legacy-rule",
    description: "legacy description",
    content: "legacy body",
    status: "pending",
    source: "dream",
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

function legacyBundle(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    id: "legacy-bundle-1",
    projectKey: PROJECT_KEY,
    summary: "Legacy bundle",
    status: "pending",
    source: "dream",
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    operations: [operation({ name: "bundle-rule" })],
    ...overrides,
  };
}

describe("ReviewStore", () => {
  it("saves pending items, persists rejection reasons and never overwrites a decision", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const item = makeItem();
    const saved = await store.savePending(PROJECT_KEY, item);
    expect(saved.ok).toBe(true);
    expect((await store.listPending(PROJECT_KEY)).map((entry) => entry.id)).toEqual(["rev-1"]);

    const invalidCode = await store.recordDecision(PROJECT_KEY, "rev-1", {
      outcome: "rejected",
      code: "not-a-code" as never,
      at: "2026-12-17T01:00:00.000Z",
      by: "user",
    });
    expect(invalidCode.ok).toBe(false);
    expect(invalidCode.ok ? "" : invalidCode.code).toBe("E_INVALID");

    const rejected = await store.recordDecision(PROJECT_KEY, "rev-1", {
      outcome: "rejected",
      code: "wrong-scope",
      note: "belongs in self memory",
      at: "2026-12-17T01:00:00.000Z",
      by: "user",
    });
    expect(rejected.ok).toBe(true);
    if (!rejected.ok) return;
    expect(rejected.value.status).toBe("rejected");
    expect(rejected.value.decision).toMatchObject({
      outcome: "rejected",
      code: "wrong-scope",
      note: "belongs in self memory",
      by: "user",
    });
    expect(await store.listPending(PROJECT_KEY)).toEqual([]);
    expect((await store.listHistory(PROJECT_KEY)).map((entry) => entry.id)).toEqual(["rev-1"]);

    const overwritten = await store.recordDecision(PROJECT_KEY, "rev-1", {
      outcome: "confirmed",
      at: "2026-12-17T02:00:00.000Z",
      by: "user",
    });
    expect(overwritten.ok).toBe(false);
    if (!overwritten.ok) expect(overwritten.code).toBe("E_STALE");
    expect((await store.get(PROJECT_KEY, "rev-1"))?.decision?.outcome).toBe("rejected");
  });

  it("sanitizes rejection feedback and separates user rejections from policy refusals", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    await store.savePending(PROJECT_KEY, makeItem({ id: "user-rejected", signature: "sig-user" }));
    await store.savePending(
      PROJECT_KEY,
      makeItem({ id: "policy-refused", signature: "sig-policy" }),
    );

    await store.recordDecision(PROJECT_KEY, "user-rejected", {
      outcome: "rejected",
      code: "duplicate",
      note: "already covered; api_key = supersecret-token",
      at: "2026-12-17T03:00:00.000Z",
      by: "user",
    });
    await store.recordDecision(PROJECT_KEY, "policy-refused", {
      outcome: "refused",
      code: "unsafe",
      note: "safety scan refused",
      at: "2026-12-17T04:00:00.000Z",
      by: "policy",
    });

    const feedback = await store.recentRejections(PROJECT_KEY);
    expect(feedback.map((entry) => [entry.id, entry.outcome, entry.actor])).toEqual([
      ["policy-refused", "refused", "policy"],
      ["user-rejected", "rejected", "user"],
    ]);
    const user = feedback.find((entry) => entry.id === "user-rejected");
    expect(user).toMatchObject({
      signature: "sig-user",
      action: "upsert",
      target: "global:rule-a",
      domain: "global",
      code: "duplicate",
    });
    expect(user?.note).toBe("[redacted]");
    const serialized = JSON.stringify(feedback);
    expect(serialized).not.toContain("SECRET_BODY_NEVER_IN_FEEDBACK");
    expect(serialized).not.toContain("supersecret-token");
    expect(serialized).not.toContain("rule description");

    const limited = await store.recentRejections(PROJECT_KEY, 1);
    expect(limited).toHaveLength(1);
    expect(limited[0]?.id).toBe("policy-refused");
  });

  it("migrates legacy provisional and bundle stores once, preserving ids, statuses and operations", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await mkdir(join(base, "archive"), { recursive: true });
    await mkdir(join(base, "bundles", "active"), { recursive: true });
    await mkdir(join(base, "bundles", "archive"), { recursive: true });

    await writeFile(
      join(base, "active", "legacy-candidate-1.json"),
      JSON.stringify(legacyCandidate()),
      "utf8",
    );
    await writeFile(
      join(base, "active", "legacy-candidate-refused.json"),
      JSON.stringify(legacyCandidate({ id: "legacy-candidate-refused", status: "refused" })),
      "utf8",
    );
    await writeFile(
      join(base, "archive", "legacy-candidate-applied.json"),
      JSON.stringify(legacyCandidate({ id: "legacy-candidate-applied", status: "pending" })),
      "utf8",
    );
    await writeFile(
      join(base, "bundles", "active", "legacy-bundle-1.json"),
      JSON.stringify(legacyBundle()),
      "utf8",
    );
    await writeFile(
      join(base, "bundles", "active", "legacy-bundle-refused.json"),
      JSON.stringify(
        legacyBundle({ id: "legacy-bundle-refused", status: "refused", summary: "Refused" }),
      ),
      "utf8",
    );
    await writeFile(
      join(base, "bundles", "archive", "legacy-bundle-applied.json"),
      JSON.stringify(legacyBundle({ id: "legacy-bundle-applied", summary: "Applied" })),
      "utf8",
    );

    const store = new ReviewStore(dataDir);
    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.pending.map((item) => [item.id, item.status, item.kind])).toEqual([
      ["legacy-bundle-1", "pending", "bundle"],
      ["legacy-candidate-1", "pending", "single"],
    ]);
    expect(listing.history.map((item) => [item.id, item.status, item.decision?.outcome])).toEqual([
      ["legacy-bundle-applied", "applied", "confirmed"],
      ["legacy-bundle-refused", "refused", "refused"],
      ["legacy-candidate-applied", "applied", "confirmed"],
      ["legacy-candidate-refused", "refused", "refused"],
    ]);
    const migratedCandidate = listing.pending.find((item) => item.id === "legacy-candidate-1");
    expect(migratedCandidate?.operations[0]).toMatchObject({
      action: "upsert",
      scope: "global",
      name: "legacy-rule",
      content: "legacy body",
    });
    const migratedBundle = listing.pending.find((item) => item.id === "legacy-bundle-1");
    expect(migratedBundle?.operations).toHaveLength(1);
    expect(migratedBundle?.operations[0]?.name).toBe("bundle-rule");

    const second = await store.migrate(PROJECT_KEY);
    expect(second.migrated).toBe(false);
  });

  it("fails closed on migration errors, reports paths and leaves legacy files untouched", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    const active = join(base, "bundles", "active");
    await mkdir(active, { recursive: true });
    const brokenPath = join(active, "broken.json");
    await writeFile(brokenPath, "{bad json", "utf8");

    const store = new ReviewStore(dataDir);
    let failure: unknown;
    try {
      await store.listDetailed(PROJECT_KEY);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ReviewMigrationError);
    expect((failure as ReviewMigrationError).paths).toContain(brokenPath);
    expect((failure as ReviewMigrationError).message).toContain(brokenPath);
    expect(await readFile(brokenPath, "utf8")).toBe("{bad json");
    await expect(readFile(store.markerPath(PROJECT_KEY), "utf8")).rejects.toThrow();
  });

  it("re-enters the project lock in one async flow and serializes separate flows", async () => {
    const store = new ReviewStore(await makeDataDir());
    const order: string[] = [];
    let releaseOuter: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseOuter = resolve;
    });
    let signalOuter: () => void = () => undefined;
    const outerStarted = new Promise<void>((resolve) => {
      signalOuter = resolve;
    });
    const outer = store.withProjectLock(PROJECT_KEY, async () => {
      order.push("outer-start");
      await store.withProjectLock(PROJECT_KEY, async () => {
        order.push("inner");
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push("inner-end");
      });
      signalOuter();
      await gate;
      order.push("outer-end");
    });
    await outerStarted;
    const second = store.withProjectLock(PROJECT_KEY, async () => {
      order.push("second");
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(["outer-start", "inner", "inner-end"]);
    releaseOuter();
    await Promise.all([outer, second]);
    expect(order).toEqual(["outer-start", "inner", "inner-end", "outer-end", "second"]);
  });

  it("fails closed when migration finds a conflicting canonical item with the same id", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const saved = await store.savePending(
      PROJECT_KEY,
      makeItem({ id: "legacy-candidate-1", signature: "sig-canonical" }),
    );
    expect(saved.ok).toBe(true);
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    const legacyPath = join(base, "active", "legacy-candidate-1.json");
    await writeFile(legacyPath, JSON.stringify(legacyCandidate()), "utf8");
    await expect(store.migrate(PROJECT_KEY)).rejects.toBeInstanceOf(ReviewMigrationError);
    expect(await readFile(legacyPath, "utf8")).toContain("legacy-candidate-1");
  });

  it("ignores legacy files after the one-time migration", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await writeFile(
      join(base, "active", "legacy-candidate-1.json"),
      JSON.stringify(legacyCandidate()),
      "utf8",
    );
    const store = new ReviewStore(dataDir);
    const initial = await store.listDetailed(PROJECT_KEY);
    expect(initial.pending.map((item) => item.id)).toEqual(["legacy-candidate-1"]);
    await writeFile(join(base, "active", "broken.json"), "{bad json", "utf8");
    await writeFile(
      join(base, "active", "legacy-candidate-1.json"),
      JSON.stringify(legacyCandidate({ status: "refused" })),
      "utf8",
    );
    const second = await store.listDetailed(PROJECT_KEY);
    expect(second.pending.map((item) => item.id)).toEqual(["legacy-candidate-1"]);
    expect(second.invalid).toEqual([]);
  });

  it("merges identical Syncthing conflict copies and restores a copy with no canonical file", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const saved = await store.savePending(PROJECT_KEY, makeItem());
    expect(saved.ok).toBe(true);
    const historyDir = store.historyDir(PROJECT_KEY);
    await mkdir(historyDir, { recursive: true });
    const rejected = await store.recordDecision(PROJECT_KEY, "rev-1", {
      outcome: "rejected",
      at: "2026-12-17T05:00:00.000Z",
      by: "user",
    });
    expect(rejected.ok).toBe(true);
    const original = await readFile(join(historyDir, "rev-1.json"), "utf8");
    await writeFile(
      join(historyDir, "rev-1.sync-conflict-20261224-004143-ABCD123.json"),
      original,
      "utf8",
    );
    await writeFile(
      join(store.pendingDir(PROJECT_KEY), "rev-2.sync-conflict-20261224-004145-ABCD123.json"),
      JSON.stringify(makeItem({ id: "rev-2" })),
      "utf8",
    );

    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.invalid).toEqual([]);
    expect(listing.conflicts).toEqual([]);
    expect(listing.pending.map((item) => item.id)).toEqual(["rev-2"]);
    expect(listing.history.map((item) => item.id)).toEqual(["rev-1"]);
    expect((await readdir(historyDir)).filter((name) => name.includes(".sync-conflict-"))).toEqual(
      [],
    );
    expect(
      (await readdir(store.pendingDir(PROJECT_KEY))).filter((name) =>
        name.includes(".sync-conflict-"),
      ),
    ).toEqual([]);
  });
  it("times out waiting for a held review lock without removing the holder", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir, { lockWaitMs: 50, lockStaleMs: 60_000 });
    await mkdir(store.rootDir(PROJECT_KEY), { recursive: true });
    const lockPath = store.lockPath(PROJECT_KEY);
    await writeFile(lockPath, "held-by-another-process\n", "utf8");
    const started = Date.now();
    await expect(store.withProjectLock(PROJECT_KEY, async () => "ran")).rejects.toBeInstanceOf(
      MemoryLockTimeoutError,
    );
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await readFile(lockPath, "utf8")).toBe("held-by-another-process\n");
  });

  it("returns E_MEMORY_UNAVAILABLE when recordDecision cannot migrate corrupt legacy data", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await writeFile(
      join(base, "active", "legacy-candidate-1.json"),
      JSON.stringify(legacyCandidate()),
      "utf8",
    );
    await writeFile(join(base, "active", "broken.json"), "{bad json", "utf8");
    const store = new ReviewStore(dataDir);
    const result = await store.recordDecision(PROJECT_KEY, "legacy-candidate-1", {
      outcome: "confirmed",
      at: "2026-12-17T05:00:00.000Z",
      by: "user",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("E_MEMORY_UNAVAILABLE");
      expect(result.message).toContain("broken.json");
    }
  });

  it("migrates the same legacy id from active and archive without losing decisions", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await mkdir(join(base, "archive"), { recursive: true });
    await writeFile(
      join(base, "active", "dream-09aa1361.json"),
      JSON.stringify(
        legacyCandidate({
          id: "dream-09aa1361",
          status: "refused",
          createdAt: "2026-12-19T10:00:00.000Z",
          updatedAt: "2026-12-19T10:30:34.000Z",
        }),
      ),
      "utf8",
    );
    await writeFile(
      join(base, "archive", "dream-09aa1361.json"),
      JSON.stringify(
        legacyCandidate({
          id: "dream-09aa1361",
          status: "pending",
          createdAt: "2026-12-19T06:22:03.000Z",
          updatedAt: "2026-12-19T06:22:03.000Z",
        }),
      ),
      "utf8",
    );

    const store = new ReviewStore(dataDir);
    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.pending).toEqual([]);
    expect(
      listing.history.map((item) => ({
        id: item.id,
        legacyId: item.legacyId,
        status: item.status,
        outcome: item.decision?.outcome,
        at: item.decision?.at,
      })),
    ).toEqual([
      {
        id: "dream-09aa1361",
        legacyId: "dream-09aa1361",
        status: "refused",
        outcome: "refused",
        at: "2026-12-19T10:30:34.000Z",
      },
      {
        id: "dream-09aa1361-archive",
        legacyId: "dream-09aa1361",
        status: "applied",
        outcome: "confirmed",
        at: "2026-12-19T06:22:03.000Z",
      },
    ]);
    const second = await store.listDetailed(PROJECT_KEY);
    expect(second.history.map((item) => item.id)).toEqual(listing.history.map((item) => item.id));
    const archived = await readFile(
      join(store.historyDir(PROJECT_KEY), "dream-09aa1361-archive.json"),
      "utf8",
    );
    expect(archived).toContain(`"legacyId": "dream-09aa1361"`);
  });

  it("resumes a partial migration of previously written canonical files", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await mkdir(join(base, "archive"), { recursive: true });
    const activeCandidate = legacyCandidate({
      id: "dream-partial",
      status: "refused",
      createdAt: "2026-12-19T10:00:00.000Z",
      updatedAt: "2026-12-19T10:30:34.000Z",
    });
    await writeFile(
      join(base, "active", "dream-partial.json"),
      JSON.stringify(activeCandidate),
      "utf8",
    );
    await writeFile(
      join(base, "archive", "dream-partial.json"),
      JSON.stringify(
        legacyCandidate({
          id: "dream-partial",
          status: "pending",
          createdAt: "2026-12-19T06:22:03.000Z",
          updatedAt: "2026-12-19T06:22:03.000Z",
        }),
      ),
      "utf8",
    );
    await writeFile(
      join(base, "active", "legacy-candidate-1.json"),
      JSON.stringify(legacyCandidate()),
      "utf8",
    );

    const store = new ReviewStore(dataDir);
    const partial = reviewItemFromCandidate(activeCandidate as unknown as ProvisionalCandidate);
    await mkdir(store.historyDir(PROJECT_KEY), { recursive: true });
    const partialPath = join(store.historyDir(PROJECT_KEY), "dream-partial.json");
    const partialContent = `${JSON.stringify(partial, null, 2)}\n`;
    await writeFile(partialPath, partialContent, "utf8");

    const result = await store.migrate(PROJECT_KEY);
    expect(result).toEqual({ migrated: true, pending: 1, history: 2 });
    expect(await readFile(partialPath, "utf8")).toBe(partialContent);
    const ids = (await store.list(PROJECT_KEY)).map((item) => item.id).sort();
    expect(ids).toEqual(["dream-partial", "dream-partial-archive", "legacy-candidate-1"]);
    const marker = JSON.parse(await readFile(store.markerPath(PROJECT_KEY), "utf8")) as {
      pending: number;
      history: number;
    };
    expect(marker).toMatchObject({ pending: 1, history: 2 });
  });

  it("resumes the old failure shape with pending and refused canonical files", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await mkdir(join(base, "archive"), { recursive: true });
    const keepCandidate = legacyCandidate({
      id: "dream-keep",
      status: "pending",
      createdAt: "2026-12-19T09:00:00.000Z",
      updatedAt: "2026-12-19T09:00:00.000Z",
    });
    const activeRefused = legacyCandidate({
      id: "dream-09aa1361",
      status: "refused",
      createdAt: "2026-12-19T10:00:00.000Z",
      updatedAt: "2026-12-19T10:30:34.000Z",
    });
    await writeFile(join(base, "active", "dream-keep.json"), JSON.stringify(keepCandidate), "utf8");
    await writeFile(
      join(base, "active", "dream-09aa1361.json"),
      JSON.stringify(activeRefused),
      "utf8",
    );
    await writeFile(
      join(base, "archive", "dream-09aa1361.json"),
      JSON.stringify(
        legacyCandidate({
          id: "dream-09aa1361",
          status: "pending",
          createdAt: "2026-12-19T06:22:03.000Z",
          updatedAt: "2026-12-19T06:22:03.000Z",
        }),
      ),
      "utf8",
    );

    const store = new ReviewStore(dataDir);
    const keepItem = reviewItemFromCandidate(keepCandidate as unknown as ProvisionalCandidate);
    const refusedItem = reviewItemFromCandidate(activeRefused as unknown as ProvisionalCandidate);
    await mkdir(store.pendingDir(PROJECT_KEY), { recursive: true });
    await mkdir(store.historyDir(PROJECT_KEY), { recursive: true });
    const keepPath = join(store.pendingDir(PROJECT_KEY), "dream-keep.json");
    const refusedPath = join(store.historyDir(PROJECT_KEY), "dream-09aa1361.json");
    const keepContent = `${JSON.stringify(keepItem, null, 2)}\n`;
    const refusedContent = `${JSON.stringify(refusedItem, null, 2)}\n`;
    await writeFile(keepPath, keepContent, "utf8");
    await writeFile(refusedPath, refusedContent, "utf8");

    const result = await store.migrate(PROJECT_KEY);
    expect(result).toEqual({ migrated: true, pending: 1, history: 2 });
    expect(await readFile(keepPath, "utf8")).toBe(keepContent);
    expect(await readFile(refusedPath, "utf8")).toBe(refusedContent);
    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.pending.map((item) => [item.id, item.status])).toEqual([
      ["dream-keep", "pending"],
    ]);
    expect(listing.history.map((item) => [item.id, item.status])).toEqual([
      ["dream-09aa1361", "refused"],
      ["dream-09aa1361-archive", "applied"],
    ]);
    const marker = JSON.parse(await readFile(store.markerPath(PROJECT_KEY), "utf8")) as {
      pending: number;
      history: number;
    };
    expect(marker).toMatchObject({ pending: 1, history: 2 });
  });

  it("validates all legacy inputs against canonical state before writing anything", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const saved = await store.savePending(
      PROJECT_KEY,
      makeItem({ id: "z-conflict", signature: "sig-canonical" }),
    );
    expect(saved.ok).toBe(true);
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await writeFile(
      join(base, "active", "a-new.json"),
      JSON.stringify(legacyCandidate({ id: "a-new" })),
      "utf8",
    );
    await writeFile(
      join(base, "active", "z-conflict.json"),
      JSON.stringify(legacyCandidate({ id: "z-conflict" })),
      "utf8",
    );

    await expect(store.migrate(PROJECT_KEY)).rejects.toBeInstanceOf(ReviewMigrationError);
    await expect(
      readFile(join(store.pendingDir(PROJECT_KEY), "a-new.json"), "utf8"),
    ).rejects.toThrow();
    const existing = JSON.parse(
      await readFile(join(store.pendingDir(PROJECT_KEY), "z-conflict.json"), "utf8"),
    ) as { id: string };
    expect(existing.id).toBe("z-conflict");
    await expect(readFile(store.markerPath(PROJECT_KEY), "utf8")).rejects.toThrow();
  });

  it("does not re-mirror legacy changes after migration without duplicating collided ids", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await mkdir(join(base, "archive"), { recursive: true });
    const activePath = join(base, "active", "dream-sync.json");
    await writeFile(
      activePath,
      JSON.stringify(
        legacyCandidate({
          id: "dream-sync",
          status: "pending",
          createdAt: "2026-12-19T10:00:00.000Z",
          updatedAt: "2026-12-19T10:00:00.000Z",
        }),
      ),
      "utf8",
    );
    await writeFile(
      join(base, "archive", "dream-sync.json"),
      JSON.stringify(
        legacyCandidate({
          id: "dream-sync",
          status: "pending",
          createdAt: "2026-12-19T06:22:03.000Z",
          updatedAt: "2026-12-19T06:22:03.000Z",
        }),
      ),
      "utf8",
    );

    const store = new ReviewStore(dataDir);
    const first = await store.listDetailed(PROJECT_KEY);
    expect(first.pending.map((item) => item.id)).toEqual(["dream-sync"]);
    expect(first.history.map((item) => item.id)).toEqual(["dream-sync-archive"]);
    const marker = await readFile(store.markerPath(PROJECT_KEY), "utf8");
    const pendingPath = join(store.pendingDir(PROJECT_KEY), "dream-sync.json");
    const archivePath = join(store.historyDir(PROJECT_KEY), "dream-sync-archive.json");
    const pendingBefore = await readFile(pendingPath, "utf8");
    const archiveBefore = await readFile(archivePath, "utf8");

    const unchanged = await store.listDetailed(PROJECT_KEY);
    expect(unchanged.pending.map((item) => item.id)).toEqual(["dream-sync"]);
    expect(unchanged.history.map((item) => item.id)).toEqual(["dream-sync-archive"]);
    expect(await readFile(store.markerPath(PROJECT_KEY), "utf8")).toBe(marker);
    expect(await readFile(pendingPath, "utf8")).toBe(pendingBefore);
    expect(await readFile(archivePath, "utf8")).toBe(archiveBefore);

    await writeFile(
      activePath,
      JSON.stringify(
        legacyCandidate({
          id: "dream-sync",
          status: "refused",
          createdAt: "2026-12-19T10:00:00.000Z",
          updatedAt: "2026-12-19T11:00:00.000Z",
        }),
      ),
      "utf8",
    );
    const synced = await store.listDetailed(PROJECT_KEY);
    expect(synced.pending.map((item) => item.id)).toEqual(["dream-sync"]);
    expect(synced.history.map((item) => item.id)).toEqual(["dream-sync-archive"]);
    expect(await readFile(pendingPath, "utf8")).toBe(pendingBefore);
    expect(await readFile(archivePath, "utf8")).toBe(archiveBefore);
  });

  it("withdraws a dream pending item with an immutable withdrawn decision and no rejection feedback", async () => {
    const store = new ReviewStore(await makeDataDir());
    await store.savePending(
      PROJECT_KEY,
      makeItem({ id: "dream-withdraw", signature: "sig-withdraw" }),
    );

    const withdrawn = await store.withdrawPending(PROJECT_KEY, "dream-withdraw", {
      at: "2026-12-17T05:00:00.000Z",
      note: "documented in docs/adr/0062",
    });
    expect(withdrawn.ok).toBe(true);
    if (!withdrawn.ok) return;
    expect(withdrawn.value.status).toBe("withdrawn");
    expect(withdrawn.value.decision).toEqual({
      outcome: "withdrawn",
      note: "documented in docs/adr/0062",
      at: "2026-12-17T05:00:00.000Z",
      by: "dream",
    });
    expect(await store.listPending(PROJECT_KEY)).toEqual([]);
    expect((await store.listHistory(PROJECT_KEY)).map((item) => [item.id, item.status])).toEqual([
      ["dream-withdraw", "withdrawn"],
    ]);
    expect(await store.recentRejections(PROJECT_KEY)).toEqual([]);

    const second = await store.withdrawPending(PROJECT_KEY, "dream-withdraw");
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe("E_STALE");
    const rejectedAfter = await store.recordDecision(PROJECT_KEY, "dream-withdraw", {
      outcome: "rejected",
      at: "2026-12-17T06:00:00.000Z",
      by: "user",
    });
    expect(rejectedAfter.ok).toBe(false);
    if (!rejectedAfter.ok) expect(rejectedAfter.code).toBe("E_STALE");
  });

  it("limits withdrawal to dream-source pending items and keeps actors separated", async () => {
    const store = new ReviewStore(await makeDataDir());
    await store.savePending(
      PROJECT_KEY,
      makeItem({ id: "heuristic-pending", source: { kind: "heuristic" } }),
    );
    const foreign = await store.withdrawPending(PROJECT_KEY, "heuristic-pending");
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) {
      expect(foreign.code).toBe("E_INVALID");
      expect(foreign.message).toContain("dream");
    }
    const forced = await store.recordDecision(PROJECT_KEY, "heuristic-pending", {
      outcome: "withdrawn",
      at: "2026-12-17T05:00:00.000Z",
      by: "dream",
    });
    expect(forced.ok).toBe(false);
    if (!forced.ok) expect(forced.code).toBe("E_INVALID");
    expect((await store.get(PROJECT_KEY, "heuristic-pending"))?.status).toBe("pending");

    await store.savePending(PROJECT_KEY, makeItem({ id: "dream-actor", signature: "sig-actor" }));
    const wrongActor = await store.recordDecision(PROJECT_KEY, "dream-actor", {
      outcome: "withdrawn",
      at: "2026-12-17T05:00:00.000Z",
      by: "user",
    });
    expect(wrongActor.ok).toBe(false);
    if (!wrongActor.ok) expect(wrongActor.code).toBe("E_INVALID");
    const wrongDream = await store.recordDecision(PROJECT_KEY, "dream-actor", {
      outcome: "rejected",
      at: "2026-12-17T05:00:00.000Z",
      by: "dream",
    });
    expect(wrongDream.ok).toBe(false);
    if (!wrongDream.ok) expect(wrongDream.code).toBe("E_INVALID");
    expect((await store.get(PROJECT_KEY, "dream-actor"))?.status).toBe("pending");
  });

  it("lists invalid canonical files read-only without creating migration or lock files", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const pendingDir = store.pendingDir(PROJECT_KEY);
    await mkdir(pendingDir, { recursive: true });
    const brokenPath = join(pendingDir, "broken.json");
    await writeFile(brokenPath, "{not json", "utf8");
    const listing = await store.listDetailed(PROJECT_KEY, { readOnly: true });
    expect(listing.pending).toEqual([]);
    expect(listing.history).toEqual([]);
    expect(listing.invalid).toEqual([{ path: brokenPath, reason: "Invalid JSON" }]);
    await expect(access(store.markerPath(PROJECT_KEY))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(store.lockPath(PROJECT_KEY))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(brokenPath, "utf8")).toBe("{not json");
  });

  it("maps a legacy withdrawn proposal bundle into history during migration", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "bundles", "active"), { recursive: true });
    await writeFile(
      join(base, "bundles", "active", "legacy-withdrawn.json"),
      JSON.stringify(
        legacyBundle({
          id: "legacy-withdrawn",
          status: "withdrawn",
          updatedAt: "2026-12-17T07:00:00.000Z",
        }),
      ),
      "utf8",
    );
    const store = new ReviewStore(dataDir);
    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.pending).toEqual([]);
    expect(
      listing.history.map((item) => [
        item.id,
        item.status,
        item.decision?.outcome,
        item.decision?.by,
      ]),
    ).toEqual([["legacy-withdrawn", "withdrawn", "withdrawn", "dream"]]);
  });

  it("migrates legacy files once into canonical storage and reports canonical pending origins", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await mkdir(join(base, "archive"), { recursive: true });
    await mkdir(join(base, "bundles", "active"), { recursive: true });
    await mkdir(join(base, "bundles", "archive"), { recursive: true });
    const legacyCandidatePath = join(base, "active", "legacy-candidate-1.json");
    const legacyBundlePath = join(base, "bundles", "active", "legacy-bundle-1.json");
    const legacyArchivePath = join(base, "bundles", "archive", "legacy-bundle-applied.json");
    await writeFile(legacyCandidatePath, JSON.stringify(legacyCandidate()), "utf8");
    await writeFile(legacyBundlePath, JSON.stringify(legacyBundle()), "utf8");
    await writeFile(
      legacyArchivePath,
      JSON.stringify(legacyBundle({ id: "legacy-bundle-applied", summary: "Applied" })),
      "utf8",
    );

    const store = new ReviewStore(dataDir);
    const first = await store.migrate(PROJECT_KEY);
    expect(first).toEqual({ migrated: true, pending: 2, history: 1 });
    const pendingDir = store.pendingDir(PROJECT_KEY);
    const historyDir = store.historyDir(PROJECT_KEY);
    expect((await readdir(pendingDir)).sort()).toEqual([
      "legacy-bundle-1.json",
      "legacy-candidate-1.json",
    ]);
    expect((await readdir(historyDir)).sort()).toEqual(["legacy-bundle-applied.json"]);
    const marker = await readFile(store.markerPath(PROJECT_KEY), "utf8");
    const pendingCandidate = await readFile(join(pendingDir, "legacy-candidate-1.json"), "utf8");

    const second = await store.migrate(PROJECT_KEY);
    expect(second).toEqual({ migrated: false, pending: 0, history: 0 });
    expect(await readFile(store.markerPath(PROJECT_KEY), "utf8")).toBe(marker);
    expect(await readFile(join(pendingDir, "legacy-candidate-1.json"), "utf8")).toBe(
      pendingCandidate,
    );
    expect(await readFile(legacyCandidatePath, "utf8")).toContain("legacy-candidate-1");
    expect(await readFile(legacyBundlePath, "utf8")).toContain("legacy-bundle-1");
    expect(await readFile(legacyArchivePath, "utf8")).toContain("legacy-bundle-applied");

    const queue = await new PendingQueue({ dataDir }).read(PROJECT_KEY);
    expect(
      queue.items
        .filter((item) => item.status === "pending")
        .map((item) => [item.id, item.origin])
        .sort(),
    ).toEqual([
      ["legacy-bundle-1", "canonical"],
      ["legacy-candidate-1", "canonical"],
    ]);
    expect(queue.summary.byOrigin).toEqual({
      canonical: 2,
      "legacy-bundle": 0,
      "legacy-provisional": 0,
    });
  });
  it("keeps the decision durable when removing the pending file fails", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    await store.savePending(PROJECT_KEY, makeItem());
    const spy = vi
      .spyOn(
        store as unknown as {
          removeItemFile: (projectKey: string, id: string) => Promise<void>;
        },
        "removeItemFile",
      )
      .mockRejectedValueOnce(new Error("disk busy"));

    const decided = await store.recordDecision(PROJECT_KEY, "rev-1", {
      outcome: "rejected",
      at: "2026-12-17T01:00:00.000Z",
      by: "user",
    });
    expect(decided.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await readFile(join(store.historyDir(PROJECT_KEY), "rev-1.json"), "utf8")).toContain(
      '"outcome": "rejected"',
    );
    // The stale pending copy stayed behind but is hidden and then healed on the next locked read.
    expect(await readdir(store.pendingDir(PROJECT_KEY))).toEqual(["rev-1.json"]);
    const queue = await new PendingQueue({ dataDir, readLegacySources: false }).read(PROJECT_KEY);
    expect(queue.items).toEqual([]);
    expect(queue.summary.invalidFiles).toBe(0);
    const readOnly = await store.listDetailed(PROJECT_KEY, { readOnly: true });
    expect(readOnly.pending).toEqual([]);
    expect(readOnly.history.map((item) => item.id)).toEqual(["rev-1"]);
    expect(await readdir(store.pendingDir(PROJECT_KEY))).toEqual(["rev-1.json"]);
    const healed = await store.listDetailed(PROJECT_KEY);
    expect(healed.pending).toEqual([]);
    expect(await readdir(store.pendingDir(PROJECT_KEY))).toEqual([]);
    const again = await store.recordDecision(PROJECT_KEY, "rev-1", {
      outcome: "rejected",
      at: "2026-12-17T02:00:00.000Z",
      by: "user",
    });
    expect(again.ok).toBe(false);
    expect(again.ok ? "" : again.code).toBe("E_STALE");
  });

  it("writes the applied record to history before dropping the pending file", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    await store.savePending(PROJECT_KEY, makeItem());
    const spy = vi
      .spyOn(
        store as unknown as {
          removeItemFile: (projectKey: string, id: string) => Promise<void>;
        },
        "removeItemFile",
      )
      .mockRejectedValueOnce(new Error("disk busy"));

    await store.finalizeApplied(PROJECT_KEY, "rev-1", "2026-12-17T03:00:00.000Z");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await readFile(join(store.historyDir(PROJECT_KEY), "rev-1.json"), "utf8")).toContain(
      '"status": "applied"',
    );
    expect(await readdir(store.pendingDir(PROJECT_KEY))).toEqual(["rev-1.json"]);
    expect(await store.listPending(PROJECT_KEY)).toEqual([]);
    expect(await readdir(store.pendingDir(PROJECT_KEY))).toEqual([]);
    const history = await store.listHistory(PROJECT_KEY);
    expect(history.map((item) => [item.id, item.status])).toEqual([["rev-1", "applied"]]);
  });

  it("treats a pending copy as stale when history already holds the decision", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    await store.savePending(PROJECT_KEY, makeItem());
    const decided = await store.recordDecision(PROJECT_KEY, "rev-1", {
      outcome: "rejected",
      at: "2026-12-17T01:00:00.000Z",
      by: "user",
    });
    expect(decided.ok).toBe(true);
    await writeFile(
      join(store.pendingDir(PROJECT_KEY), "rev-1.json"),
      JSON.stringify(makeItem()),
      "utf8",
    );
    const queue = await new PendingQueue({ dataDir, readLegacySources: false }).read(PROJECT_KEY);
    expect(queue.items).toEqual([]);
    expect(queue.summary.invalidFiles).toBe(0);
    const readOnly = await store.listDetailed(PROJECT_KEY, { readOnly: true });
    expect(readOnly.pending).toEqual([]);
    expect(readOnly.history.map((item) => item.id)).toEqual(["rev-1"]);
    expect(await store.get(PROJECT_KEY, "rev-1")).toMatchObject({
      id: "rev-1",
      status: "rejected",
    });
    expect((await store.lookup(PROJECT_KEY, "rev-1"))?.status).toBe("rejected");
    expect(await store.listCandidates(PROJECT_KEY)).toEqual([]);
    expect((await store.listProposalBundles(PROJECT_KEY)).map((bundle) => bundle.id)).toEqual([
      "rev-1",
    ]);
  });

  it("treats a decided pending copy as stale regardless of the stored status", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    await store.savePending(PROJECT_KEY, makeItem());
    const decided = await store.recordDecision(PROJECT_KEY, "rev-1", {
      outcome: "rejected",
      at: "2026-12-17T01:00:00.000Z",
      by: "user",
    });
    expect(decided.ok).toBe(true);
    const decidedItem = await readFile(join(store.historyDir(PROJECT_KEY), "rev-1.json"), "utf8");
    // Simulate an old crash window that left a decided copy in the pending directory.
    await writeFile(join(store.pendingDir(PROJECT_KEY), "rev-1.json"), decidedItem, "utf8");
    const queue = await new PendingQueue({ dataDir, readLegacySources: false }).read(PROJECT_KEY);
    expect(queue.items).toEqual([]);
    expect(queue.summary.invalidFiles).toBe(0);
  });
});

describe("ReviewStore sync conflict merge", () => {
  const copyName = "rev-1.sync-conflict-20261224-004145-ABCD123.json";

  async function seedDecided(
    store: ReviewStore,
    canonical: Partial<ReviewItem>,
    copy: Partial<ReviewItem>,
  ): Promise<{ canonicalPath: string; copyPath: string }> {
    const historyDir = store.historyDir(PROJECT_KEY);
    await mkdir(historyDir, { recursive: true });
    const canonicalPath = join(historyDir, "rev-1.json");
    const copyPath = join(historyDir, copyName);
    await writeFile(canonicalPath, `${JSON.stringify(makeItem(canonical), null, 2)}\n`, "utf8");
    await writeFile(copyPath, `${JSON.stringify(makeItem(copy), null, 2)}\n`, "utf8");
    return { canonicalPath, copyPath };
  }

  it("merges same-outcome records into one canonical record and removes the copy", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const { canonicalPath, copyPath } = await seedDecided(
      store,
      {
        status: "refused",
        updatedAt: "2026-12-23T12:20:00.000Z",
        decision: {
          outcome: "refused",
          code: "unsafe",
          at: "2026-12-23T12:20:00.000Z",
          by: "policy",
        },
      },
      {
        status: "rejected",
        updatedAt: "2026-12-23T12:23:00.000Z",
        decision: {
          outcome: "rejected",
          code: "duplicate",
          at: "2026-12-23T12:23:00.000Z",
          by: "user",
        },
      },
    );

    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.invalid).toEqual([]);
    expect(listing.conflicts).toEqual([]);
    expect(listing.history.map((item) => item.id)).toEqual(["rev-1"]);
    expect(await readdir(store.historyDir(PROJECT_KEY))).toEqual(["rev-1.json"]);
    expect(await readFile(copyPath, "utf8").catch(() => undefined)).toBeUndefined();
    const merged = JSON.parse(await readFile(canonicalPath, "utf8")) as ReviewItem;
    expect(merged.status).toBe("rejected");
    expect(merged.updatedAt).toBe("2026-12-23T12:23:00.000Z");
    expect(merged.decision).toMatchObject({
      outcome: "rejected",
      code: "duplicate",
      by: "user",
      note: `merged ${copyName}`,
    });
  });

  it("merges identical decided records and removes the copy without touching the canonical file", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const decided: Partial<ReviewItem> = {
      status: "applied",
      updatedAt: "2026-12-23T12:23:00.000Z",
      decision: {
        outcome: "confirmed",
        at: "2026-12-23T12:23:00.000Z",
        by: "user",
      },
    };
    const { canonicalPath } = await seedDecided(store, decided, decided);
    const before = await readFile(canonicalPath, "utf8");

    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.conflicts).toEqual([]);
    expect(listing.invalid).toEqual([]);
    expect(await readdir(store.historyDir(PROJECT_KEY))).toEqual(["rev-1.json"]);
    expect(await readFile(canonicalPath, "utf8")).toBe(before);
  });

  it("keeps diverging outcomes untouched as a conflict state", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const { canonicalPath, copyPath } = await seedDecided(
      store,
      {
        status: "applied",
        updatedAt: "2026-12-23T12:23:00.000Z",
        decision: { outcome: "confirmed", at: "2026-12-23T12:23:00.000Z", by: "user" },
      },
      {
        status: "rejected",
        updatedAt: "2026-12-23T12:25:00.000Z",
        decision: { outcome: "rejected", at: "2026-12-23T12:25:00.000Z", by: "user" },
      },
    );
    const canonicalBefore = await readFile(canonicalPath, "utf8");
    const copyBefore = await readFile(copyPath, "utf8");

    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.invalid).toEqual([]);
    expect(listing.conflicts).toHaveLength(1);
    expect(listing.conflicts[0]).toMatchObject({
      id: "rev-1",
      directory: "history",
      canonicalPath,
      reason: "outcome diverged: confirmed vs declined",
    });
    expect(listing.conflicts[0]?.copies.map((copy) => copy.name)).toEqual([copyName]);
    expect(await readFile(canonicalPath, "utf8")).toBe(canonicalBefore);
    expect(await readFile(copyPath, "utf8")).toBe(copyBefore);
  });

  it("treats pending copies with different proposals as a conflict", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const pendingDir = store.pendingDir(PROJECT_KEY);
    await mkdir(pendingDir, { recursive: true });
    await writeFile(
      join(pendingDir, "rev-1.json"),
      `${JSON.stringify(makeItem({ signature: "sig-a" }), null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(pendingDir, copyName),
      `${JSON.stringify(makeItem({ signature: "sig-b" }), null, 2)}\n`,
      "utf8",
    );

    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.invalid).toEqual([]);
    expect(listing.conflicts[0]?.reason).toBe("proposal content differs");
    expect((await readdir(pendingDir)).sort()).toEqual(["rev-1.json", copyName]);
  });

  it("derives conflicts without writing on a read-only listing", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const { copyPath } = await seedDecided(
      store,
      {
        status: "applied",
        updatedAt: "2026-12-23T12:23:00.000Z",
        decision: { outcome: "confirmed", at: "2026-12-23T12:23:00.000Z", by: "user" },
      },
      {
        status: "rejected",
        updatedAt: "2026-12-23T12:25:00.000Z",
        decision: { outcome: "rejected", at: "2026-12-23T12:25:00.000Z", by: "user" },
      },
    );
    const readOnly = await store.listDetailed(PROJECT_KEY, { readOnly: true });
    expect(readOnly.conflicts).toHaveLength(1);
    expect(readOnly.invalid).toEqual([]);
    expect(await readFile(copyPath, "utf8")).toContain('"rejected"');

    const mergeable = await makeDataDir();
    const mergeableStore = new ReviewStore(mergeable);
    const decided: Partial<ReviewItem> = {
      status: "applied",
      updatedAt: "2026-12-23T12:23:00.000Z",
      decision: { outcome: "confirmed", at: "2026-12-23T12:23:00.000Z", by: "user" },
    };
    const seeded = await mergeableStore.historyDir(PROJECT_KEY);
    await mkdir(seeded, { recursive: true });
    await writeFile(
      join(seeded, "rev-1.json"),
      `${JSON.stringify(makeItem(decided), null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(seeded, copyName),
      `${JSON.stringify(makeItem(decided), null, 2)}\n`,
      "utf8",
    );
    const readOnlyMergeable = await mergeableStore.listDetailed(PROJECT_KEY, { readOnly: true });
    expect(readOnlyMergeable.conflicts).toEqual([]);
    expect(await readdir(seeded)).toHaveLength(2);
  });

  it("surfaces a failed merge through the invalid listing and leaves both files untouched", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const historyDir = store.historyDir(PROJECT_KEY);
    await mkdir(historyDir, { recursive: true });
    const canonical = `${JSON.stringify(makeItem({ status: "applied" }), null, 2)}\n`;
    await writeFile(join(historyDir, "rev-1.json"), canonical, "utf8");
    const copyPath = join(historyDir, copyName);
    await writeFile(copyPath, "{bad json", "utf8");

    const listing = await store.listDetailed(PROJECT_KEY);
    expect(listing.invalid).toEqual([{ path: copyPath, reason: "Invalid JSON" }]);
    expect(listing.conflicts).toEqual([]);
    expect(await readFile(join(historyDir, "rev-1.json"), "utf8")).toBe(canonical);
    expect(await readFile(copyPath, "utf8")).toBe("{bad json");
  });

  it("resolves a conflict by keeping either the canonical record or the newest copy", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const canonical: Partial<ReviewItem> = {
      status: "applied",
      updatedAt: "2026-12-23T12:23:00.000Z",
      decision: { outcome: "confirmed", at: "2026-12-23T12:23:00.000Z", by: "user" },
    };
    const copy: Partial<ReviewItem> = {
      status: "rejected",
      updatedAt: "2026-12-23T12:25:00.000Z",
      decision: { outcome: "rejected", at: "2026-12-23T12:25:00.000Z", by: "user" },
    };
    const { canonicalPath } = await seedDecided(store, canonical, copy);
    await store.listDetailed(PROJECT_KEY);

    const keptCopy = await store.resolveConflict(PROJECT_KEY, "rev-1", "copy");
    expect(keptCopy.ok).toBe(true);
    if (keptCopy.ok) expect(keptCopy.value.status).toBe("rejected");
    expect(await readdir(store.historyDir(PROJECT_KEY))).toEqual(["rev-1.json"]);
    const afterCopy = JSON.parse(await readFile(canonicalPath, "utf8")) as ReviewItem;
    expect(afterCopy.status).toBe("rejected");

    const secondDir = await makeDataDir();
    const secondStore = new ReviewStore(secondDir);
    const seeded = await seedDecided(secondStore, canonical, copy);
    await secondStore.listDetailed(PROJECT_KEY);
    const keptCanonical = await secondStore.resolveConflict(PROJECT_KEY, "rev-1", "canonical");
    expect(keptCanonical.ok).toBe(true);
    if (keptCanonical.ok) expect(keptCanonical.value.status).toBe("applied");
    expect(await readdir(secondStore.historyDir(PROJECT_KEY))).toEqual(["rev-1.json"]);
    const afterCanonical = JSON.parse(await readFile(seeded.canonicalPath, "utf8")) as ReviewItem;
    expect(afterCanonical.status).toBe("applied");

    const missing = await secondStore.resolveConflict(PROJECT_KEY, "rev-1", "copy");
    expect(missing.ok).toBe(false);
  });

  it("shows a conflict as its own pending queue row counted in the status summary", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const historyDir = store.historyDir(PROJECT_KEY);
    await mkdir(historyDir, { recursive: true });
    await writeFile(
      join(historyDir, "rev-1.json"),
      `${JSON.stringify(
        makeItem({
          status: "applied",
          updatedAt: "2026-12-23T12:23:00.000Z",
          decision: { outcome: "confirmed", at: "2026-12-23T12:23:00.000Z", by: "user" },
        }),
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(historyDir, copyName),
      `${JSON.stringify(
        makeItem({
          status: "rejected",
          updatedAt: "2026-12-23T12:25:00.000Z",
          decision: { outcome: "rejected", at: "2026-12-23T12:25:00.000Z", by: "user" },
        }),
        null,
        2,
      )}\n`,
      "utf8",
    );

    const queue = await new PendingQueue({ dataDir, readLegacySources: false }).read(PROJECT_KEY);
    expect(queue.summary.invalidFiles).toBe(0);
    expect(queue.summary.shared).toBe(1);
    expect(queue.summary.total).toBe(1);
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ id: "rev-1", status: "conflict", state: "conflict" });
    expect(queue.items[0]?.detail).toContain(copyName);
  });
  it("drops the history record when the kept copy is pending", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir);
    const historyDir = store.historyDir(PROJECT_KEY);
    const pendingDir = store.pendingDir(PROJECT_KEY);
    await mkdir(historyDir, { recursive: true });
    await mkdir(pendingDir, { recursive: true });
    await writeFile(
      join(historyDir, "rev-1.json"),
      `${JSON.stringify(
        makeItem({
          status: "applied",
          updatedAt: "2026-12-23T12:23:00.000Z",
          decision: { outcome: "confirmed", at: "2026-12-23T12:23:00.000Z", by: "user" },
        }),
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(pendingDir, copyName),
      `${JSON.stringify(
        makeItem({ status: "pending", updatedAt: "2026-12-23T12:25:00.000Z" }),
        null,
        2,
      )}\n`,
      "utf8",
    );
    const kept = await store.resolveConflict(PROJECT_KEY, "rev-1", "copy");
    expect(kept.ok).toBe(true);
    if (kept.ok) expect(kept.value.status).toBe("pending");
    expect(await readdir(historyDir)).toEqual([]);
    expect(await readdir(pendingDir)).toEqual(["rev-1.json"]);
  });
});
