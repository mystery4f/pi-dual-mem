/**
 * Unit tests for the pending review module interface: one plain item shape,
 * lifecycle methods (reconcile, refresh, listItems, meta, summary, confirm,
 * reject) and action semantics across pending writes, bundles and review items,
 * driven with fake stores.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import type { DualMemConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import { PendingWrites, pendingCounts } from "../../src/pending.js";
import { PendingReviewService } from "../../src/pending-review.js";
import { encodeProjectKey } from "../../src/project-key.js";
import type { ProvisionalCandidate } from "../../src/provisional-store.js";
import type { QuarantineStore } from "../../src/quarantine.js";
import { type ReviewItem, type ReviewListing, ReviewStore } from "../../src/review-store.js";
import type { SnapshotService } from "../../src/snapshot.js";

const PROJECT_KEY = "project-a";
const CWD = process.cwd();

function ctx(): ExtensionContext {
  return { cwd: CWD } as unknown as ExtensionContext;
}

function makeReviewItem(id: string, overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    schema: 2,
    id,
    projectKey: PROJECT_KEY,
    kind: "single",
    revision: "r1",
    signature: `sig-${id}`,
    title: `Title ${id}`,
    summary: `Summary ${id}`,
    source: { kind: "dream" },
    createdAt: "2099-12-17T00:00:00.000Z",
    updatedAt: "2099-12-17T00:00:00.000Z",
    operations: [
      {
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "rule-a",
        description: "rule description",
        content: "rule body",
        baseline: "absent",
        diff: { added: 1, removed: 0, summary: "new content" },
      },
    ],
    status: "pending",
    ...overrides,
  };
}

function makeCandidate(
  id: string,
  overrides: Partial<ProvisionalCandidate> = {},
): ProvisionalCandidate {
  return {
    id,
    projectKey: PROJECT_KEY,
    action: "upsert",
    scope: "global",
    category: "convention",
    name: "shared-rule",
    description: "shared description",
    content: "shared body",
    reason: "shared reason",
    status: "pending",
    createdAt: "2099-12-17T00:00:00.000Z",
    updatedAt: "2099-12-17T00:00:00.000Z",
    ...overrides,
  } as ProvisionalCandidate;
}

function setup(
  overrides: {
    dataDir?: string;
    active?: readonly ProvisionalCandidate[];
    reviewListing?: ReviewListing;
    reviewListError?: Error;
    reviewLockError?: Error;
    recordResult?: Awaited<ReturnType<ReviewStore["recordDecision"]>>;
    quarantineRecords?: number;
    pendingWrites?: PendingWrites;
  } = {},
) {
  const pendingWrites = overrides.pendingWrites ?? new PendingWrites();
  let active = [...(overrides.active ?? [])];
  let reviewListing: ReviewListing = overrides.reviewListing ?? {
    pending: [],
    history: [],
    invalid: [],
    conflicts: [],
  };
  const config = {
    dataDir:
      overrides.dataDir ?? `/tmp/pi-dual-mem-pending-review-${Math.random().toString(36).slice(2)}`,
    projectKey: PROJECT_KEY,
    projectAliases: [],
  } as unknown as DualMemConfig;
  const reviewStore = {
    dataRoot: () => config.dataDir,
    listDetailed: vi.fn(async () => {
      if (overrides.reviewListError !== undefined) throw overrides.reviewListError;
      return reviewListing;
    }),
    listCandidates: vi.fn(async () => [...active]),
    lookup: vi.fn(async () => undefined),
    withProjectLock: vi.fn(async (_key: string, work: () => Promise<unknown>) => {
      if (overrides.reviewLockError !== undefined) throw overrides.reviewLockError;
      return work();
    }),
    recordDecision: vi.fn(
      async () =>
        overrides.recordResult ?? {
          ok: true as const,
          value: makeReviewItem("decision"),
        },
    ),
  } as unknown as ReviewStore;
  const quarantine = {
    list: vi.fn(async () => ({
      ok: true as const,
      records: Array.from({ length: overrides.quarantineRecords ?? 0 }, () => ({})),
    })),
  } as unknown as QuarantineStore;
  const onChanged = vi.fn(async () => {});
  const onProjectSelected = vi.fn();
  const onReconciled = vi.fn();
  const snapshots = { refresh: vi.fn(async () => {}) } as unknown as SnapshotService;
  const module = new PendingReviewService({
    pendingWrites,
    reviewStore,
    quarantine,
    domainStores: {} as DomainStores,
    snapshots,
    getConfig: () => config,
    userConfigPath: "/tmp/pi-dual-mem-user-config.json",
    executeProvisionalCandidate: async () => ({
      content: [{ type: "text", text: "shared executed" }],
      details: { ok: true },
    }),
    onChanged,
    onProjectSelected,
    onReconciled,
  });
  return {
    module,
    pendingWrites,
    dataDir: config.dataDir,
    reviewStore,
    quarantine,
    snapshots,
    onChanged,
    onProjectSelected,
    onReconciled,
    setActive(next: readonly ProvisionalCandidate[]) {
      active = [...next];
    },
    setReviewListing(next: ReviewListing) {
      reviewListing = next;
    },
  };
}

function localPending(
  id: string,
  execute?: () => Promise<{
    content: Array<{ type: "text"; text: string }>;
    details: unknown;
    isError?: boolean;
  }>,
  onReject?: () => Promise<void> | void,
) {
  return {
    id,
    origin: "local" as const,
    scope: "global" as const,
    operation: "upsert" as const,
    description: `upsert global (preference): ${id}`,
    source: "heuristic" as const,
    evidence: `evidence for ${id}`,
    provenance: "capture" as const,
    proposalOnly: true,
    createdAt: "2099-12-17T00:00:00.000Z",
    execute:
      execute ??
      (async () => ({ content: [{ type: "text", text: `saved ${id}` }], details: { ok: true } })),
    ...(onReject === undefined ? {} : { onReject }),
  };
}

describe("PendingReviewService", () => {
  it("reconciles the shared pool and exposes one plain pending-write item shape", async () => {
    const env = setup({ active: [makeCandidate("dream-1")] });
    const pendingDir = join(env.dataDir, "reviews", encodeProjectKey(PROJECT_KEY), "pending");
    await mkdir(pendingDir, { recursive: true });
    await writeFile(
      join(pendingDir, "dream-1.json"),
      JSON.stringify(makeReviewItem("dream-1")),
      "utf8",
    );
    env.pendingWrites.add(localPending("local-1"));
    await env.module.reconcile(ctx());
    const items = env.module.listItems();
    expect(items.map((item) => [item.id, item.kind, item.shape, item.state, item.origin])).toEqual([
      ["local-1", "pending-write", "single", "pending", "local"],
      ["dream-1", "pending-write", "single", "pending", "shared"],
    ]);
    const shared = items[1];
    expect(shared?.title).toContain("dream upsert global (convention): shared-rule");
    expect(shared?.sourceLabel).toBe("shared dream model proposal-only");
    expect(shared?.operations[0]).toMatchObject({ action: "upsert", scope: "global" });
    expect(shared?.evidence).toEqual({ recordIds: [], note: "shared reason" });
    expect(shared && "execute" in shared).toBe(false);
    expect(shared && "onReject" in shared).toBe(false);
    expect(env.module.listItems("pending-write").map((item) => item.id)).toEqual([
      "local-1",
      "dream-1",
    ]);
    expect(env.module.summary()).toEqual(pendingCounts(env.pendingWrites.list()));
    expect(env.onProjectSelected).toHaveBeenCalledWith(PROJECT_KEY);
    expect(env.onReconciled).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ ok: true, projectKey: PROJECT_KEY }),
    );
  });

  it("refreshes bundle, review and pending items into one list with metadata", async () => {
    const secretBundle = makeReviewItem("bundle-secret", {
      kind: "bundle",
      title: "Secret bundle",
      summary: "Secret bundle",
      operations: [
        {
          action: "upsert",
          scope: "global",
          category: "gotcha",
          name: "secret",
          description: "secret entry",
          content: "api_key = supersecretvalue",
          baseline: "absent",
          diff: { added: 1, removed: 0, summary: "new content" },
        },
      ],
    });
    const bundleOne = makeReviewItem("bundle-1", {
      kind: "bundle",
      title: "Bundle 1",
      summary: "Bundle 1",
    });
    const reviewOne = makeReviewItem("review-1");
    const reviewTwo = makeReviewItem("review-2", {
      kind: "bundle",
      status: "rejected",
      title: "Rejected bundle",
      decision: {
        outcome: "rejected",
        code: "not-worth",
        at: "2026-12-17T00:02:00.000Z",
        by: "user",
      },
    });
    const env = setup({
      reviewListing: {
        pending: [reviewOne, bundleOne, secretBundle],
        history: [reviewTwo],
        invalid: [],
        conflicts: [],
      },
      quarantineRecords: 3,
    });
    const encoded = encodeProjectKey(PROJECT_KEY);
    const pendingDir = join(env.dataDir, "reviews", encoded, "pending");
    await mkdir(pendingDir, { recursive: true });
    for (const item of [reviewOne, bundleOne, secretBundle]) {
      await writeFile(join(pendingDir, `${item.id}.json`), JSON.stringify(item), "utf8");
    }
    const legacyBase = join(env.dataDir, "provisional", encoded);
    await mkdir(join(legacyBase, "bundles", "active"), { recursive: true });
    await writeFile(join(legacyBase, "bundles", "active", "bundle-bad.json"), "{bad", "utf8");
    await mkdir(join(legacyBase, "active"), { recursive: true });
    for (const id of ["legacy-refused-1", "legacy-refused-2"]) {
      await writeFile(
        join(legacyBase, "active", `${id}.json`),
        JSON.stringify(makeCandidate(id, { status: "refused" })),
        "utf8",
      );
    }
    env.pendingWrites.add(localPending("local-1"));
    await env.module.refresh(ctx());
    const items = env.module.listItems();
    expect(items.map((item) => [item.id, item.kind, item.shape, item.state])).toEqual([
      ["review-1", "review-item", "single", "pending"],
      ["bundle-1", "review-item", "bundle", "pending"],
      ["bundle-secret", "review-item", "bundle", "quarantine"],
      ["review-2", "review-item", "bundle", "rejected"],
      ["bundle-bad", "bundle", "bundle", "invalid"],
      ["local-1", "pending-write", "single", "pending"],
    ]);
    const review = items[0];
    expect(review?.title).toBe("upsert global:rule-a");
    expect(review?.operations[0]).toMatchObject({
      action: "upsert",
      scope: "global",
      target: "global:rule-a",
      diffSummary: "+1 / -0",
    });
    expect(items[3]?.decision).toMatchObject({ outcome: "rejected", code: "not-worth" });
    expect(items[2]?.risks).toEqual(["quarantine"]);
    expect(items[2]?.quarantine).toContain("Quarantine rule secret-assignment");
    expect(items[2]?.quarantine).not.toContain("supersecretvalue");
    expect(items[4]?.unreadable).toBe(true);
    expect(items[4]?.stateDetail).toBe("bundle-bad.json: Invalid JSON");
    expect(env.module.meta()).toEqual({ provisionalRefused: 2, quarantine: 3 });
    expect(env.module.listItems("pending-write").map((item) => item.id)).toEqual(["local-1"]);
    expect(env.module.summary()).toEqual({ total: 4, shared: 3, local: 1 });
  });

  it("surfaces load failures in metadata and clears stale rows", async () => {
    const reviewError = setup({ reviewListError: new Error("reviews offline") });
    await reviewError.module.refresh(ctx());
    expect(reviewError.module.listItems()).toEqual([]);
    expect(reviewError.module.meta()?.loadError).toContain("reviews offline");
  });

  it("confirms a local pending write, restores failures and keeps closures hidden", async () => {
    const env = setup();
    const pending = env.pendingWrites.add(localPending("local-1"));
    await env.module.reconcile(ctx());
    const item = env.module.listItems()[0];
    expect(item && "execute" in item).toBe(false);
    const confirmed = await env.module.confirm("local-1");
    expect(confirmed).toEqual({ ok: true, message: "saved local-1" });
    expect(env.pendingWrites.has(pending.id)).toBe(false);
    expect(env.reviewStore.recordDecision).not.toHaveBeenCalled();
    expect(env.reviewStore.withProjectLock).not.toHaveBeenCalled();

    const failed = setup();
    failed.pendingWrites.add(
      localPending("local-2", async () => ({
        content: [{ type: "text", text: "index limit exceeded" }],
        details: { ok: false },
        isError: true,
      })),
    );
    await failed.module.reconcile(ctx());
    expect(await failed.module.confirm("local-2")).toEqual({
      ok: false,
      message: "index limit exceeded",
    });
    expect(failed.pendingWrites.has("local-2")).toBe(true);

    const thrown = setup();
    thrown.pendingWrites.add(
      localPending("local-3", async () => {
        throw new Error("disk full");
      }),
    );
    await thrown.module.reconcile(ctx());
    expect(await thrown.module.confirm("local-3")).toEqual({
      ok: false,
      message: "Pending write local-3 failed: disk full",
    });
    expect(thrown.pendingWrites.has("local-3")).toBe(true);
  });

  it("handles stale pending write results and rejected shared writes through the review lock", async () => {
    const stale = setup();
    stale.pendingWrites.add(
      localPending("local-stale", async () => ({
        content: [{ type: "text", text: "too old" }],
        details: { stale: true },
        isError: true,
      })),
    );
    await stale.module.reconcile(ctx());
    const staleResult = await stale.module.confirm("local-stale");
    expect(staleResult).toEqual({ ok: false, message: "too old" });
    expect(stale.pendingWrites.has("local-stale")).toBe(false);
    expect(stale.onChanged).toHaveBeenCalled();

    const shared = setup({ active: [makeCandidate("dream-shared")] });
    await shared.module.reconcile(ctx());
    const confirmed = await shared.module.confirm("dream-shared");
    expect(confirmed).toEqual({ ok: true, message: "shared executed" });
    expect(shared.reviewStore.withProjectLock).toHaveBeenCalledWith(
      PROJECT_KEY,
      expect.any(Function),
    );
    expect(shared.reviewStore.recordDecision).toHaveBeenCalledWith(
      PROJECT_KEY,
      "dream-shared",
      expect.objectContaining({ outcome: "confirmed", by: "user" }),
    );
    expect(shared.pendingWrites.has("dream-shared")).toBe(false);
  });

  it("reports a shared pending write removed by reconciliation as stale", async () => {
    const env = setup({ active: [makeCandidate("dream-gone")] });
    await env.module.reconcile(ctx());
    expect(env.pendingWrites.has("dream-gone")).toBe(true);
    env.setActive([]);
    const result = await env.module.confirm("dream-gone");
    expect(result).toEqual({
      ok: false,
      message: "Pending write dream-gone is stale: it was already confirmed or rejected.",
    });
    expect(env.onChanged).toHaveBeenCalled();
    expect(env.pendingWrites.has("dream-gone")).toBe(false);
  });

  it("rejects pending writes through the reject hook and restores hook failures", async () => {
    const env = setup();
    let hookCalled = false;
    env.pendingWrites.add(
      localPending("local-reject", undefined, async () => {
        hookCalled = true;
      }),
    );
    await env.module.reconcile(ctx());
    expect(await env.module.reject("local-reject", { code: "duplicate", note: " much " })).toEqual({
      ok: true,
      message: "Rejected pending write local-reject; nothing was written.",
    });
    expect(hookCalled).toBe(true);
    expect(env.pendingWrites.has("local-reject")).toBe(false);

    const failing = setup();
    failing.pendingWrites.add(
      localPending("local-fail", undefined, async () => {
        throw new Error("hook offline");
      }),
    );
    await failing.module.reconcile(ctx());
    expect(await failing.module.reject("local-fail")).toEqual({
      ok: false,
      message: "Pending write local-fail reject hook failed: hook offline",
    });
    expect(failing.pendingWrites.has("local-fail")).toBe(true);
  });

  it("wraps lock failures and records shared rejections inside the module", async () => {
    const locked = setup({
      active: [makeCandidate("dream-locked")],
      reviewLockError: new Error("review lock busy"),
    });
    await locked.module.reconcile(ctx());
    expect(await locked.module.confirm("dream-locked")).toEqual({
      ok: false,
      message:
        "Pending write dream-locked could not acquire the review lock; nothing was changed. review lock busy",
    });
    expect(locked.pendingWrites.has("dream-locked")).toBe(true);

    const rejected = setup({ active: [makeCandidate("dream-reject")] });
    await rejected.module.reconcile(ctx());
    expect(
      await rejected.module.reject("dream-reject", {
        code: "duplicate",
        note: " already covered ",
      }),
    ).toEqual({
      ok: true,
      message: "Rejected pending write dream-reject; nothing was written.",
    });
    expect(rejected.reviewStore.recordDecision).toHaveBeenCalledWith(
      PROJECT_KEY,
      "dream-reject",
      expect.objectContaining({
        outcome: "rejected",
        code: "duplicate",
        note: "already covered",
        by: "user",
      }),
    );
  });

  it("rejects canonical review items under the review lock", async () => {
    const env = setup({
      reviewListing: {
        pending: [makeReviewItem("review-1")],
        history: [],
        invalid: [],
        conflicts: [],
      },
    });
    await env.module.refresh(ctx());
    const result = await env.module.reject("review-1", { code: "duplicate", note: "done" });
    expect(result).toEqual({
      ok: true,
      message: "Rejected review item review-1; nothing was written.",
    });
    expect(env.reviewStore.withProjectLock).toHaveBeenCalledWith(PROJECT_KEY, expect.any(Function));
    expect(env.reviewStore.recordDecision).toHaveBeenCalledWith(
      PROJECT_KEY,
      "review-1",
      expect.objectContaining({
        outcome: "rejected",
        code: "duplicate",
        note: "done",
        by: "user",
      }),
    );
    expect(env.module.summary()).toBeDefined();
  });

  it("blocks actions on stale review and invalid bundle states with plain messages", async () => {
    const env = setup({
      reviewListing: {
        pending: [],
        history: [
          makeReviewItem("review-done", {
            status: "rejected",
            decision: { outcome: "rejected", at: "2026-12-17T00:02:00.000Z", by: "user" },
          }),
        ],
        invalid: [],
        conflicts: [],
      },
    });
    const encoded = encodeProjectKey(PROJECT_KEY);
    const activeDir = join(env.dataDir, "provisional", encoded, "bundles", "active");
    await mkdir(activeDir, { recursive: true });
    await writeFile(join(activeDir, "bundle-bad.json"), "{bad", "utf8");
    await env.module.refresh(ctx());
    expect(await env.module.confirm("review-done")).toEqual({
      ok: false,
      message: "Item review-done was already rejected; there is nothing to confirm.",
    });
    expect(await env.module.reject("bundle-bad")).toEqual({
      ok: false,
      message: "Bundle bundle-bad is invalid and cannot be rejected.",
    });
    expect(await env.module.confirm("bundle-bad")).toEqual({
      ok: false,
      message:
        "Bundle bundle-bad is invalid and cannot be confirmed; repair or remove the active bundle file.",
    });
  });

  it("blocks actions on an unreadable canonical pending file with plain messages", async () => {
    const env = setup();
    const pendingDir = join(env.dataDir, "reviews", encodeProjectKey(PROJECT_KEY), "pending");
    await mkdir(pendingDir, { recursive: true });
    await writeFile(join(pendingDir, "broken.json"), "{bad", "utf8");
    await env.module.refresh(ctx());
    expect(env.module.meta()?.loadError).toBeUndefined();
    expect(await env.module.confirm("broken")).toEqual({
      ok: false,
      message:
        "Bundle broken is invalid and cannot be confirmed; repair or remove the active bundle file.",
    });
    expect(await env.module.reject("broken")).toEqual({
      ok: false,
      message: "Bundle broken is invalid and cannot be rejected.",
    });
  });

  it("reports a canonical single review item without an executable pending write", async () => {
    const env = setup({
      reviewListing: {
        pending: [makeReviewItem("canonical-1")],
        history: [],
        invalid: [],
        conflicts: [],
      },
    });
    await env.module.refresh(ctx());
    expect(await env.module.confirm("canonical-1")).toEqual({
      ok: false,
      message: "Review item canonical-1 has no active pending write to apply; nothing was changed.",
    });
  });
});

describe("PendingReviewService sync conflicts", () => {
  it("shows a conflict row, counts it in the summary and resolves it from the panel", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-pending-conflict-"));
    const dataDir = join(root, "data");
    const reviewStore = new ReviewStore(dataDir);
    const historyDir = reviewStore.historyDir(PROJECT_KEY);
    await mkdir(historyDir, { recursive: true });
    const copyName = "rev-1.sync-conflict-20261224-004145-ABCD123.json";
    await writeFile(
      join(historyDir, "rev-1.json"),
      `${JSON.stringify(
        makeReviewItem("rev-1", {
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
        makeReviewItem("rev-1", {
          status: "rejected",
          updatedAt: "2026-12-23T12:25:00.000Z",
          decision: { outcome: "rejected", at: "2026-12-23T12:25:00.000Z", by: "user" },
        }),
        null,
        2,
      )}\n`,
      "utf8",
    );
    const config = {
      dataDir,
      projectKey: PROJECT_KEY,
      projectAliases: [],
    } as unknown as DualMemConfig;
    const module = new PendingReviewService({
      pendingWrites: new PendingWrites(),
      reviewStore,
      domainStores: {} as DomainStores,
      snapshots: { refresh: async () => undefined } as unknown as SnapshotService,
      getConfig: () => config,
      userConfigPath: join(root, "user-config.json"),
      executeProvisionalCandidate: async () => ({
        content: [{ type: "text", text: "shared executed" }],
        details: { ok: true },
      }),
    });
    try {
      await module.refresh(ctx());
      expect(module.meta()?.loadError).toBeUndefined();
      const items = module.listItems();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ id: "rev-1", state: "conflict" });
      expect(items[0]?.stateDetail).toContain(copyName);
      expect(module.summary()).toMatchObject({ total: 1, shared: 1 });

      const resolved = await module.confirm("rev-1");
      expect(resolved).toEqual({
        ok: true,
        message:
          "Resolved sync conflict rev-1: kept the canonical version and removed the other side.",
      });
      expect(await readdir(historyDir)).toEqual(["rev-1.json"]);
      await module.refresh(ctx());
      expect(module.listItems().filter((item) => item.state === "conflict")).toEqual([]);
      expect(module.meta()?.loadError).toBeUndefined();
      expect(module.summary().total).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the conflict copy when the user rejects the conflict row", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-pending-conflict-copy-"));
    const dataDir = join(root, "data");
    const reviewStore = new ReviewStore(dataDir);
    const pendingDir = reviewStore.pendingDir(PROJECT_KEY);
    await mkdir(pendingDir, { recursive: true });
    const copyName = "rev-1.sync-conflict-20261224-004145-ABCD123.json";
    await writeFile(
      join(pendingDir, "rev-1.json"),
      `${JSON.stringify(
        makeReviewItem("rev-1", {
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
        makeReviewItem("rev-1", {
          status: "rejected",
          updatedAt: "2026-12-23T12:25:00.000Z",
          decision: { outcome: "rejected", at: "2026-12-23T12:25:00.000Z", by: "user" },
        }),
        null,
        2,
      )}\n`,
      "utf8",
    );
    const config = {
      dataDir,
      projectKey: PROJECT_KEY,
      projectAliases: [],
    } as unknown as DualMemConfig;
    const module = new PendingReviewService({
      pendingWrites: new PendingWrites(),
      reviewStore,
      domainStores: {} as DomainStores,
      snapshots: { refresh: async () => undefined } as unknown as SnapshotService,
      getConfig: () => config,
      userConfigPath: join(root, "user-config.json"),
      executeProvisionalCandidate: async () => ({
        content: [{ type: "text", text: "shared executed" }],
        details: { ok: true },
      }),
    });
    try {
      await module.refresh(ctx());
      expect(module.meta()?.loadError).toBeUndefined();
      expect(module.listItems()[0]).toMatchObject({ id: "rev-1", state: "conflict" });
      const resolved = await module.reject("rev-1");
      expect(resolved.ok).toBe(true);
      expect(await readdir(pendingDir)).toEqual([]);
      const kept = JSON.parse(
        await readFile(join(reviewStore.historyDir(PROJECT_KEY), "rev-1.json"), "utf8"),
      ) as ReviewItem;
      expect(kept.status).toBe("rejected");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("PendingReviewService withdraw", () => {
  it("withdraws a pending dream review item without rejection feedback", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-pending-withdraw-"));
    const dataDir = join(root, "data");
    const reviewStore = new ReviewStore(dataDir);
    const now = new Date().toISOString();
    const saved = await reviewStore.savePending(
      PROJECT_KEY,
      makeReviewItem("dream-withdraw-panel", { createdAt: now, updatedAt: now }),
    );
    expect(saved.ok).toBe(true);
    const config = {
      dataDir,
      projectKey: PROJECT_KEY,
      projectAliases: [],
    } as unknown as DualMemConfig;
    const module = new PendingReviewService({
      pendingWrites: new PendingWrites(),
      reviewStore,
      domainStores: {} as DomainStores,
      snapshots: { refresh: async () => undefined } as unknown as SnapshotService,
      getConfig: () => config,
      userConfigPath: join(root, "user-config.json"),
      executeProvisionalCandidate: async () => ({
        content: [{ type: "text", text: "shared executed" }],
        details: { ok: true },
      }),
    });
    try {
      await module.refresh(ctx());
      expect(module.listItems()[0]).toMatchObject({ id: "dream-withdraw-panel", state: "pending" });
      const result = await module.withdraw("dream-withdraw-panel");
      expect(result).toEqual({
        ok: true,
        message: "Withdrew review item dream-withdraw-panel; nothing was written.",
      });
      expect(await reviewStore.lookup(PROJECT_KEY, "dream-withdraw-panel")).toMatchObject({
        status: "withdrawn",
        decision: { outcome: "withdrawn", by: "dream" },
      });
      expect(await reviewStore.recentRejections(PROJECT_KEY)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("discards a local pending write without running its reject hook", async () => {
    const pendingWrites = new PendingWrites();
    const onReject = vi.fn();
    pendingWrites.add(localPending("pending-1", undefined, onReject));
    const env = setup({ pendingWrites });
    await env.module.refresh(ctx());
    const result = await env.module.withdraw("pending-1");
    expect(result).toEqual({
      ok: true,
      message: "Withdrew pending write pending-1; nothing was written.",
    });
    expect(pendingWrites.list()).toEqual([]);
    expect(onReject).not.toHaveBeenCalled();
  });
});
