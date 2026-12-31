/**
 * Deterministic interleavings between dream runs and candidate confirm/reject
 * operations for one project.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type CaptureReadPosition, CaptureStore } from "../../src/capture-store.js";
import { resolveConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import { executeProvisionalCandidate, runDream } from "../../src/dream-run.js";
import { EntryStore } from "../../src/entry-store.js";
import {
  PendingWriteStaleError,
  PendingWrites,
  pendingCounts,
  reconcileSharedPending,
} from "../../src/pending.js";
import { createSharedPendingWrite } from "../../src/pending-reconcile.js";
import { readPendingSummary } from "../../src/pending-review.js";
import type {
  ProvisionalCandidate,
  ProvisionalCandidateProposal,
} from "../../src/provisional-store.js";
import { ReviewStore } from "../../src/review-store.js";
import { memoryDreamCheckpointStore } from "../support/dream-runtime.js";
import { createFakeContext } from "../support/fake-pi.js";

const roots: string[] = [];
const PROJECT_KEY = "concurrency-project";

const proposal = {
  action: "upsert",
  scope: "global",
  category: "convention",
  name: "concurrency-note",
  description: "concurrency candidate",
  content: "Use pnpm in this repository.",
  reason: "test",
} as const;

const domainStores = {
  resolveAll: async () => [],
  resolve: async () => ({ ok: true, value: { store: {} } }),
} as unknown as DomainStores;

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-concurrency-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const captureStore = new CaptureStore(dataDir);
  const reviewStore = new ReviewStore(dataDir);
  const pendingWrites = new PendingWrites();
  const ctx = createFakeContext({ cwd: root, sessionId: "dream-concurrency" });
  return {
    root,
    dataDir,
    captureStore,
    reviewStore,
    pendingWrites,
    ctx,
    config: resolveConfig({ dataDir }),
  };
}

async function addActiveCapture(
  captureStore: CaptureStore,
  root: string,
  id: string,
): Promise<void> {
  await mkdir(captureStore.recordsDir(PROJECT_KEY), { recursive: true });
  await writeFile(
    join(captureStore.recordsDir(PROJECT_KEY), `${id}.json`),
    JSON.stringify({
      v: 1,
      id,
      projectKey: PROJECT_KEY,
      root,
      cwd: root,
      sessionId: "dream-concurrency",
      createdAt: "2026-12-19T00:00:00.000Z",
      kind: "user",
      text: `seed ${id}`,
    }),
    "utf8",
  );
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class GatedScanCaptureStore extends CaptureStore {
  readonly scanStarted: Promise<void>;
  private readonly gate: Promise<void>;
  private releaseGate!: () => void;
  private signalStarted!: () => void;

  constructor(dataDir: string) {
    super(dataDir);
    this.scanStarted = new Promise<void>((resolve) => {
      this.signalStarted = resolve;
    });
    this.gate = new Promise<void>((resolve) => {
      this.releaseGate = resolve;
    });
  }

  release(): void {
    this.releaseGate();
  }

  override async scanSnapshot(
    projectKey: string,
    signal?: AbortSignal,
    window?: number,
    after?: CaptureReadPosition,
  ) {
    this.signalStarted();
    await this.gate;
    return super.scanSnapshot(projectKey, signal, window, after);
  }
}

class RefusingSaveReviewStore extends ReviewStore {
  override async saveCandidate(
    projectKey: string,
    candidate: ProvisionalCandidateProposal,
    scan?: ProvisionalCandidate["scan"],
  ): Promise<ProvisionalCandidate> {
    const first = await super.saveCandidate(projectKey, candidate, scan);
    await super.recordDecision(projectKey, first.id, {
      outcome: "rejected",
      at: new Date().toISOString(),
      by: "user",
    });
    return super.saveCandidate(projectKey, candidate, scan);
  }
}

describe("dream concurrency", () => {
  it("skips a proposal confirmed while the model is waiting", async () => {
    const { root, captureStore, reviewStore, pendingWrites, ctx, config } = await setup();
    const saved = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    const entered = deferred();
    const gate = deferred();
    const dream = runDream(
      {
        domainStores,
        captureStore,
        reviewStore,
        pendingWrites,
        executor: {
          async run() {
            entered.resolve();
            await gate.promise;
            return { report: "Candidate.", proposals: [proposal] };
          },
        },
        checkpointStore: memoryDreamCheckpointStore(),
      },
      {
        ctx,
        config,
        projectKey: PROJECT_KEY,
        projectRoot: root,
        modelLabel: "test/test",
        onNotice: () => undefined,
      },
    );
    await entered.promise;
    const confirmed = await reviewStore.recordDecision(PROJECT_KEY, saved.id, {
      outcome: "confirmed",
      at: new Date().toISOString(),
      by: "user",
    });
    expect(confirmed.ok).toBe(true);
    gate.resolve();
    const report = await dream;

    expect(report.ok).toBe(true);
    expect(report.queued).toBe(0);
    expect(report.skipped).toBe(1);
    expect(await reviewStore.listCandidates(PROJECT_KEY)).toEqual([]);
    expect(pendingWrites.list()).toEqual([]);
  });

  it("counts a refused-collision when a candidate is rejected while the model is waiting", async () => {
    const { root, captureStore, reviewStore, pendingWrites, ctx, config } = await setup();
    const saved = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    const entered = deferred();
    const gate = deferred();
    const dream = runDream(
      {
        domainStores,
        captureStore,
        reviewStore,
        pendingWrites,
        executor: {
          async run() {
            entered.resolve();
            await gate.promise;
            return { report: "Candidate.", proposals: [proposal] };
          },
        },
        checkpointStore: memoryDreamCheckpointStore(),
      },
      {
        ctx,
        config,
        projectKey: PROJECT_KEY,
        projectRoot: root,
        modelLabel: "test/test",
        onNotice: () => undefined,
      },
    );
    await entered.promise;
    const refused = await reviewStore.recordDecision(PROJECT_KEY, saved.id, {
      outcome: "rejected",
      at: new Date().toISOString(),
      by: "user",
    });
    expect(refused.ok).toBe(true);
    gate.resolve();
    const report = await dream;

    expect(report.ok).toBe(true);
    expect(report.queued).toBe(0);
    expect(report.refusedCollision).toBe(1);
    expect((await reviewStore.listCandidates(PROJECT_KEY)).map((item) => item.status)).toEqual([
      "refused",
    ]);
    expect(pendingWrites.list()).toEqual([]);
  });

  it("skips a proposal confirmed while the capture scan is running", async () => {
    const { root, dataDir, reviewStore, pendingWrites, ctx, config } = await setup();
    const captureStore = new GatedScanCaptureStore(dataDir);
    await addActiveCapture(captureStore, root, "gated-scan-capture");
    const saved = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    const dream = runDream(
      {
        domainStores,
        captureStore,
        reviewStore,
        pendingWrites,
        executor: {
          async run() {
            return { report: "Candidate.", proposals: [proposal] };
          },
        },
        checkpointStore: memoryDreamCheckpointStore(),
      },
      {
        ctx,
        config,
        projectKey: PROJECT_KEY,
        projectRoot: root,
        modelLabel: "test/test",
        onNotice: () => undefined,
      },
    );
    await captureStore.scanStarted;
    const confirmed = await reviewStore.recordDecision(PROJECT_KEY, saved.id, {
      outcome: "confirmed",
      at: new Date().toISOString(),
      by: "user",
    });
    expect(confirmed.ok).toBe(true);
    captureStore.release();
    const report = await dream;

    expect(report.ok).toBe(true);
    expect(report.queued).toBe(0);
    expect(report.skipped).toBe(1);
    expect(await reviewStore.listCandidates(PROJECT_KEY)).toEqual([]);
    expect(pendingWrites.list()).toEqual([]);
  });

  it("does not queue a candidate that became refused before the save completed", async () => {
    const { root, dataDir, captureStore, pendingWrites, ctx, config } = await setup();
    const reviewStore = new RefusingSaveReviewStore(dataDir);
    await addActiveCapture(captureStore, root, "refusing-save-capture");
    const report = await runDream(
      {
        domainStores,
        captureStore,
        reviewStore,
        pendingWrites,
        executor: {
          async run() {
            return { report: "Candidate.", proposals: [proposal] };
          },
        },
        checkpointStore: memoryDreamCheckpointStore(),
      },
      {
        ctx,
        config,
        projectKey: PROJECT_KEY,
        projectRoot: root,
        modelLabel: "test/test",
        onNotice: () => undefined,
      },
    );

    expect(report.ok).toBe(true);
    expect(report.queued).toBe(0);
    expect(report.refusedCollision).toBe(1);
    expect((await reviewStore.listCandidates(PROJECT_KEY)).map((item) => item.status)).toEqual([
      "refused",
    ]);
    expect(pendingWrites.list()).toEqual([]);
  });
});

function makeSharedSession(args: {
  root: string;
  reviewStore: ReviewStore;
  pendingWrites: PendingWrites;
  ctx: ReturnType<typeof createFakeContext>;
  config: ReturnType<typeof resolveConfig>;
}) {
  let changed = 0;
  const store = new EntryStore({
    dir: join(args.root, "global", "entries"),
    bodyLimit: args.config.entryBodyCharLimit,
    descriptionLimit: args.config.descriptionCharLimit,
  });
  const clientStores = {
    resolve: async () => ({ ok: true as const, value: { store } }),
  } as unknown as DomainStores;
  const reconcile = () =>
    reconcileSharedPending(args.reviewStore, PROJECT_KEY, args.pendingWrites, (candidate) =>
      createSharedPendingWrite(candidate, {
        ctx: args.ctx,
        getConfig: () => args.config,
        domainStores: clientStores,
        onChanged: async () => {
          changed += 1;
        },
        reviewStore: args.reviewStore,
        executeProvisionalCandidate,
      }),
    );
  return { reconcile, changed: () => changed };
}

describe("multi-session pending reconciliation", () => {
  it("shares pending candidates across sessions and removes items handled elsewhere", async () => {
    const { root, reviewStore, config } = await setup();
    const first = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    const second = await reviewStore.saveCandidate(PROJECT_KEY, {
      ...proposal,
      name: "second-note",
      description: "second candidate",
    });
    const pendingA = new PendingWrites();
    const pendingB = new PendingWrites();
    const ctxA = createFakeContext({ cwd: root, sessionId: "session-a" });
    const ctxB = createFakeContext({ cwd: root, sessionId: "session-b" });
    const sessionA = makeSharedSession({
      root,
      reviewStore,
      pendingWrites: pendingA,
      ctx: ctxA,
      config,
    });
    const sessionB = makeSharedSession({
      root,
      reviewStore,
      pendingWrites: pendingB,
      ctx: ctxB,
      config,
    });

    expect(await sessionA.reconcile()).toBe(true);
    expect(await sessionB.reconcile()).toBe(true);
    expect(pendingA.list().map((item) => item.id)).toEqual([first.id, second.id]);
    expect(pendingB.list().map((item) => item.id)).toEqual([first.id, second.id]);
    expect(pendingB.list().every((item) => item.origin === "shared")).toBe(true);
    expect(pendingCounts(pendingA.list())).toEqual({ total: 2, shared: 2, local: 0 });

    pendingB.add({
      id: "local-note",
      origin: "local",
      scope: "global",
      operation: "upsert",
      description: "local only",
      execute: async () => ({ content: [], details: undefined }),
    });
    expect(await sessionB.reconcile()).toBe(true);
    expect(pendingCounts(pendingB.list())).toEqual({ total: 3, shared: 2, local: 1 });

    const confirmed = pendingA.list().find((item) => item.id === first.id);
    expect(confirmed).toBeDefined();
    expect(await confirmed?.execute()).toMatchObject({ details: { ok: true } });
    expect(await sessionB.reconcile()).toBe(true);
    expect(pendingB.list().map((item) => item.id)).toEqual([second.id, "local-note"]);
    expect(await readPendingSummary(config, PROJECT_KEY, pendingB)).toEqual({
      total: 2,
      shared: 1,
      local: 1,
    });

    const rejected = pendingA.take(second.id);
    expect(rejected).toBeDefined();
    await rejected?.onReject?.();
    expect(await sessionB.reconcile()).toBe(true);
    expect(pendingB.list().map((item) => item.id)).toEqual(["local-note"]);
    expect(await readPendingSummary(config, PROJECT_KEY, pendingB)).toEqual({
      total: 1,
      shared: 0,
      local: 1,
    });
    expect(
      (await reviewStore.listCandidates(PROJECT_KEY)).map((candidate) => candidate.status),
    ).toEqual(["refused"]);
  });

  it("reports stale confirm and reject actions without re-adding the shared item", async () => {
    const { root, reviewStore, config } = await setup();
    const first = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    const second = await reviewStore.saveCandidate(PROJECT_KEY, {
      ...proposal,
      name: "reject-me",
      description: "second candidate",
    });
    const pendingA = new PendingWrites();
    const pendingB = new PendingWrites();
    const sessionA = makeSharedSession({
      root,
      reviewStore,
      pendingWrites: pendingA,
      ctx: createFakeContext({ cwd: root, sessionId: "session-a" }),
      config,
    });
    const ctxB = createFakeContext({ cwd: root, sessionId: "session-b" });
    const sessionB = makeSharedSession({
      root,
      reviewStore,
      pendingWrites: pendingB,
      ctx: ctxB,
      config,
    });
    await sessionA.reconcile();
    await sessionB.reconcile();

    const confirmed = pendingA.list().find((item) => item.id === first.id);
    expect(await confirmed?.execute()).toMatchObject({ details: { ok: true } });
    const staleConfirm = pendingB.list().find((item) => item.id === first.id);
    const staleResult = await staleConfirm?.execute();
    expect(staleResult?.isError).toBe(true);
    expect(staleResult?.details).toMatchObject({ stale: true });
    expect(pendingB.list().some((item) => item.id === first.id)).toBe(true);

    const refused = pendingA.take(second.id);
    await refused?.onReject?.();
    const staleReject = pendingB.list().find((item) => item.id === second.id);
    await expect(staleReject?.onReject?.()).rejects.toBeInstanceOf(PendingWriteStaleError);
    expect(await sessionB.reconcile()).toBe(true);
    expect(pendingB.list()).toEqual([]);
  });

  it("only one concurrent confirm or reject wins and both sessions converge", async () => {
    const { root, reviewStore, config } = await setup();
    const saved = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    const pendingA = new PendingWrites();
    const pendingB = new PendingWrites();
    const sessionA = makeSharedSession({
      root,
      reviewStore,
      pendingWrites: pendingA,
      ctx: createFakeContext({ cwd: root, sessionId: "session-a" }),
      config,
    });
    const sessionB = makeSharedSession({
      root,
      reviewStore,
      pendingWrites: pendingB,
      ctx: createFakeContext({ cwd: root, sessionId: "session-b" }),
      config,
    });
    await sessionA.reconcile();
    await sessionB.reconcile();
    const confirmItem = pendingA.list().find((item) => item.id === saved.id);
    const rejectItem = pendingB.take(saved.id);
    expect(confirmItem).toBeDefined();
    expect(rejectItem).toBeDefined();

    const [confirmOutcome, rejectOutcome] = await Promise.allSettled([
      confirmItem?.execute() as Promise<{ isError?: boolean; details?: unknown }>,
      Promise.resolve(rejectItem?.onReject?.()),
    ]);
    const confirmWon =
      confirmOutcome.status === "fulfilled" && confirmOutcome.value.isError !== true;
    const rejectWon = rejectOutcome.status === "fulfilled";
    expect(Number(confirmWon) + Number(rejectWon)).toBe(1);
    if (!confirmWon) {
      expect(confirmOutcome.status).toBe("fulfilled");
      if (confirmOutcome.status === "fulfilled") {
        expect(confirmOutcome.value.details).toMatchObject({ stale: true });
      }
    }
    if (!rejectWon) {
      expect(rejectOutcome.status).toBe("rejected");
      if (rejectOutcome.status === "rejected") {
        expect(rejectOutcome.reason).toBeInstanceOf(PendingWriteStaleError);
      }
    }
    expect(await sessionA.reconcile()).toBe(true);
    expect(await sessionB.reconcile()).toBe(true);
    expect(pendingA.list()).toEqual([]);
    expect(pendingB.list()).toEqual([]);
    expect(await readPendingSummary(config, PROJECT_KEY, pendingA)).toEqual({
      total: 0,
      shared: 0,
      local: 0,
    });
  });

  it("keeps the shared view and merged counts when the authoritative pool read fails", async () => {
    const { root, reviewStore, config } = await setup();
    await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    const pendingWrites = new PendingWrites();
    pendingWrites.add({
      id: "local-note",
      origin: "local",
      scope: "global",
      operation: "upsert",
      description: "local only",
      execute: async () => ({ content: [], details: undefined }),
    });
    const session = makeSharedSession({
      root,
      reviewStore,
      pendingWrites,
      ctx: createFakeContext({ cwd: root, sessionId: "session-read-failure" }),
      config,
    });
    expect(await session.reconcile()).toBe(true);
    expect(pendingCounts(pendingWrites.list())).toEqual({ total: 2, shared: 1, local: 1 });

    const pendingDir = reviewStore.pendingDir(PROJECT_KEY);
    await rm(pendingDir, { recursive: true, force: true });
    await writeFile(pendingDir, "blocked", "utf8");

    expect(await session.reconcile()).toBe(false);
    expect(pendingCounts(pendingWrites.list())).toEqual({ total: 2, shared: 1, local: 1 });
    expect(await readPendingSummary(config, PROJECT_KEY, pendingWrites)).toEqual({
      total: 1,
      shared: 0,
      local: 1,
    });
  });
});
