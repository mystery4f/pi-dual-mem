/**
 * Unit tests for the canonical ReviewItem v2 store: persistence, immutable
 * decision audit, rejection feedback, signature conflicts and one-time
 * migration/compatibility from legacy provisional and bundle stores.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BundleOperation } from "../../src/bundle-store.js";
import { encodeProjectKey } from "../../src/project-key.js";
import {
  type ReviewItem,
  ReviewMigrationError,
  ReviewStore,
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

  it("fails closed when a legacy record becomes corrupt after migration", async () => {
    const dataDir = await makeDataDir();
    const base = join(dataDir, "provisional", encodeProjectKey(PROJECT_KEY));
    await mkdir(join(base, "active"), { recursive: true });
    await writeFile(
      join(base, "active", "legacy-candidate-1.json"),
      JSON.stringify(legacyCandidate()),
      "utf8",
    );
    const store = new ReviewStore(dataDir);
    await store.listDetailed(PROJECT_KEY);
    await writeFile(join(base, "active", "broken.json"), "{bad json", "utf8");
    await expect(store.listDetailed(PROJECT_KEY)).rejects.toBeInstanceOf(ReviewMigrationError);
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
    const store = new ReviewStore(dataDir);
    await store.listDetailed(PROJECT_KEY);
    await writeFile(join(base, "active", "broken.json"), "{bad json", "utf8");
    const result = await store.recordDecision(PROJECT_KEY, "new-item", {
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
});
