/**
 * Unit tests for the pending review module interface: one plain item shape,
 * lifecycle methods (reconcile, refresh, listItems, meta, summary, confirm,
 * reject) and action semantics across pending writes, bundles and review items,
 * driven with fake stores.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import type { BundleStore, ProposalBundle } from "../../src/bundle-store.js";
import type { DualMemConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import { PendingWrites, pendingCounts } from "../../src/pending.js";
import { PendingReviewService } from "../../src/pending-review.js";
import type { ProvisionalCandidate, ProvisionalStore } from "../../src/provisional-store.js";
import type { QuarantineStore } from "../../src/quarantine.js";
import type { ReviewItem, ReviewListing, ReviewStore } from "../../src/review-store.js";
import type { SnapshotService } from "../../src/snapshot.js";

const PROJECT_KEY = "project-a";
const CWD = process.cwd();

function ctx(): ExtensionContext {
  return { cwd: CWD } as unknown as ExtensionContext;
}

function makeBundle(id: string, overrides: Partial<ProposalBundle> = {}): ProposalBundle {
  return {
    version: 1,
    id,
    projectKey: PROJECT_KEY,
    summary: `summary ${id}`,
    reason: "bundle reason",
    status: "pending",
    source: "dream",
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    operations: [
      {
        action: "upsert",
        scope: "global",
        category: "gotcha",
        name: "rule-1",
        description: "rule description",
        content: "rule body",
        baseline: "absent",
      },
    ],
    ...overrides,
  };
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
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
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
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    ...overrides,
  } as ProvisionalCandidate;
}

function setup(
  overrides: {
    dataDir?: string;
    active?: readonly ProvisionalCandidate[];
    bundleListing?: () => Promise<{
      bundles: ProposalBundle[];
      invalid: Array<{ id: string; fileName: string; reason: string }>;
    }>;
    reviewListing?: ReviewListing;
    reviewListError?: Error;
    reviewLockError?: Error;
    recordResult?: Awaited<ReturnType<ReviewStore["recordDecision"]>>;
    provisionalGet?: ProvisionalCandidate | undefined;
    markRefusedResult?: ProvisionalCandidate | undefined;
    withPendingCandidate?: () => Promise<{
      readonly ok: true;
      readonly value: {
        readonly content: Array<{ type: "text"; text: string }>;
        readonly details: unknown;
        readonly isError?: boolean;
      };
    }>;
    counts?: { pending: number; refused: number };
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
  };
  const config = {
    dataDir:
      overrides.dataDir ?? `/tmp/pi-dual-mem-pending-review-${Math.random().toString(36).slice(2)}`,
    projectKey: PROJECT_KEY,
    projectAliases: [],
  } as unknown as DualMemConfig;
  const reviewStore = {
    listDetailed: vi.fn(async () => {
      if (overrides.reviewListError !== undefined) throw overrides.reviewListError;
      return reviewListing;
    }),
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
  const provisionalStore = {
    readActive: vi.fn(async () => ({ ok: true as const, candidates: [...active] })),
    counts: vi.fn(async () => overrides.counts ?? { pending: active.length, refused: 0 }),
    get: vi.fn(async () => overrides.provisionalGet),
    markRefused: vi.fn(async () => overrides.markRefusedResult ?? makeCandidate("refused")),
    withPendingCandidate: vi.fn(async () =>
      (
        overrides.withPendingCandidate ??
        (async () => ({
          ok: true as const,
          value: {
            content: [{ type: "text" as const, text: "shared executed" }],
            details: { ok: true },
          },
        }))
      )(),
    ),
  } as unknown as ProvisionalStore;
  const bundleStore = {
    listActiveDetailed: vi.fn(
      overrides.bundleListing ?? (async () => ({ bundles: [], invalid: [] })),
    ),
  } as unknown as BundleStore;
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
    provisionalStore,
    bundleStore,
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
    provisionalStore,
    bundleStore,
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
    createdAt: "2026-12-17T00:00:00.000Z",
    execute:
      execute ??
      (async () => ({ content: [{ type: "text", text: `saved ${id}` }], details: { ok: true } })),
    ...(onReject === undefined ? {} : { onReject }),
  };
}

describe("PendingReviewService", () => {
  it("reconciles the shared pool and exposes one plain pending-write item shape", async () => {
    const env = setup({ active: [makeCandidate("dream-1")] });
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
    const env = setup({
      bundleListing: async () => ({
        bundles: [
          makeBundle("bundle-1"),
          makeBundle("bundle-secret", {
            operations: [
              {
                action: "upsert",
                scope: "global",
                category: "gotcha",
                name: "secret",
                content: "api_key = supersecretvalue",
                baseline: "absent",
              },
            ],
          }),
        ],
        invalid: [{ id: "bundle-bad", fileName: "bundle-bad.json", reason: "Invalid JSON" }],
      }),
      reviewListing: {
        pending: [makeReviewItem("review-1")],
        history: [
          makeReviewItem("review-2", {
            kind: "bundle",
            status: "rejected",
            title: "Rejected bundle",
            decision: {
              outcome: "rejected",
              code: "not-worth",
              at: "2026-12-17T00:02:00.000Z",
              by: "user",
            },
          }),
        ],
        invalid: [],
      },
      counts: { pending: 0, refused: 2 },
      quarantineRecords: 3,
    });
    env.pendingWrites.add(localPending("local-1"));
    await env.module.refresh(ctx());
    const items = env.module.listItems();
    expect(items.map((item) => [item.id, item.kind, item.shape, item.state])).toEqual([
      ["review-1", "review-item", "single", "pending"],
      ["review-2", "review-item", "bundle", "rejected"],
      ["bundle-1", "bundle", "bundle", "pending"],
      ["bundle-secret", "bundle", "bundle", "quarantine"],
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
    expect(items[1]?.decision).toMatchObject({ outcome: "rejected", code: "not-worth" });
    expect(items[3]?.risks).toEqual(["quarantine"]);
    expect(items[3]?.quarantine).toContain("Quarantine rule secret-assignment");
    expect(items[3]?.quarantine).not.toContain("supersecretvalue");
    expect(items[4]?.unreadable).toBe(true);
    expect(items[4]?.stateDetail).toBe("bundle-bad.json: Invalid JSON");
    expect(env.module.meta()).toEqual({ provisionalRefused: 2, quarantine: 3 });
    expect(env.module.listItems("pending-write").map((item) => item.id)).toEqual(["local-1"]);
    expect(env.module.summary()).toEqual({ total: 3, shared: 2, local: 1 });
  });

  it("surfaces load failures in metadata and clears stale bundle and review rows", async () => {
    const env = setup({
      bundleListing: async () => ({
        bundles: [
          {
            ...makeBundle("bundle-throw"),
            get createdAt(): string {
              throw new Error("reload boom");
            },
          },
          {
            ...makeBundle("bundle-throw-2"),
            get createdAt(): string {
              throw new Error("reload boom");
            },
          },
        ],
        invalid: [],
      }),
    });
    await env.module.refresh(ctx());
    expect(env.module.listItems()).toEqual([]);
    expect(env.module.meta()?.loadError).toContain("reload boom");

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

    const rejected = setup({
      active: [makeCandidate("dream-reject")],
      markRefusedResult: makeCandidate("dream-reject", { status: "refused" }),
    });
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
    expect(rejected.provisionalStore.markRefused).toHaveBeenCalledWith(PROJECT_KEY, "dream-reject");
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

  it("rejects canonical review items under the review lock and marks a legacy candidate refused", async () => {
    const env = setup({
      reviewListing: {
        pending: [makeReviewItem("review-1")],
        history: [],
        invalid: [],
      },
      provisionalGet: makeCandidate("review-1"),
      markRefusedResult: makeCandidate("review-1", { status: "refused" }),
    });
    await env.module.refresh(ctx());
    const result = await env.module.reject("review-1", { code: "duplicate", note: "done" });
    expect(result).toEqual({
      ok: true,
      message: "Rejected review item review-1; nothing was written.",
    });
    expect(env.reviewStore.withProjectLock).toHaveBeenCalledWith(PROJECT_KEY, expect.any(Function));
    expect(env.provisionalStore.markRefused).toHaveBeenCalledWith(PROJECT_KEY, "review-1");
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
      },
      bundleListing: async () => ({
        bundles: [],
        invalid: [{ id: "bundle-bad", fileName: "bundle-bad.json", reason: "Invalid JSON" }],
      }),
    });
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

  it("reports a canonical single review item without an executable pending write", async () => {
    const env = setup({
      reviewListing: {
        pending: [makeReviewItem("canonical-1")],
        history: [],
        invalid: [],
      },
    });
    await env.module.refresh(ctx());
    expect(await env.module.confirm("canonical-1")).toEqual({
      ok: false,
      message: "Review item canonical-1 has no active pending write to apply; nothing was changed.",
    });
  });
});
