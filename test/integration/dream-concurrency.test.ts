/**
 * Deterministic interleavings between dream runs and candidate confirm/reject
 * operations for one project.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { resolveConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import { runDream } from "../../src/dream.js";
import { PendingWrites } from "../../src/pending.js";
import {
  type ProvisionalCandidate,
  type ProvisionalCandidateProposal,
  ProvisionalStore,
} from "../../src/provisional-store.js";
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
  const provisionalStore = new ProvisionalStore(dataDir);
  const pendingWrites = new PendingWrites();
  const ctx = createFakeContext({ cwd: root, sessionId: "dream-concurrency" });
  return {
    root,
    dataDir,
    captureStore,
    provisionalStore,
    pendingWrites,
    ctx,
    config: resolveConfig({ dataDir }),
  };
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

  override async scanSnapshot(projectKey: string, signal?: AbortSignal) {
    this.signalStarted();
    await this.gate;
    return super.scanSnapshot(projectKey, signal);
  }
}

class RefusingSaveProvisionalStore extends ProvisionalStore {
  override async save(
    projectKey: string,
    candidate: ProvisionalCandidateProposal,
    scan?: ProvisionalCandidate["scan"],
  ): Promise<ProvisionalCandidate> {
    const first = await super.save(projectKey, candidate, scan);
    await super.markRefused(projectKey, first.id);
    return super.save(projectKey, candidate, scan);
  }
}

describe("dream concurrency", () => {
  it("skips a proposal confirmed while the model is waiting", async () => {
    const { root, captureStore, provisionalStore, pendingWrites, ctx, config } = await setup();
    const saved = await provisionalStore.save(PROJECT_KEY, proposal);
    const entered = deferred();
    const gate = deferred();
    const dream = runDream({
      ctx,
      config,
      projectKey: PROJECT_KEY,
      projectRoot: root,
      domainStores,
      captureStore,
      provisionalStore,
      pendingWrites,
      executor: {
        async run() {
          entered.resolve();
          await gate.promise;
          return { report: "Candidate.", proposals: [proposal] };
        },
      },
      provider: { complete: async () => "{}" },
      modelLabel: "test/test",
      onNotice: () => undefined,
    });
    await entered.promise;
    const confirmed = await provisionalStore.withPendingCandidate(
      PROJECT_KEY,
      saved.id,
      async () => ({ value: "confirmed", archive: true }),
    );
    expect(confirmed).toEqual({ ok: true, value: "confirmed" });
    gate.resolve();
    const report = await dream;

    expect(report.ok).toBe(true);
    expect(report.queued).toBe(0);
    expect(report.skipped).toBe(1);
    expect(await provisionalStore.listActive(PROJECT_KEY)).toEqual([]);
    expect(pendingWrites.list()).toEqual([]);
  });

  it("counts a refused-collision when a candidate is rejected while the model is waiting", async () => {
    const { root, captureStore, provisionalStore, pendingWrites, ctx, config } = await setup();
    const saved = await provisionalStore.save(PROJECT_KEY, proposal);
    const entered = deferred();
    const gate = deferred();
    const dream = runDream({
      ctx,
      config,
      projectKey: PROJECT_KEY,
      projectRoot: root,
      domainStores,
      captureStore,
      provisionalStore,
      pendingWrites,
      executor: {
        async run() {
          entered.resolve();
          await gate.promise;
          return { report: "Candidate.", proposals: [proposal] };
        },
      },
      provider: { complete: async () => "{}" },
      modelLabel: "test/test",
      onNotice: () => undefined,
    });
    await entered.promise;
    const refused = await provisionalStore.markRefused(PROJECT_KEY, saved.id);
    expect(refused?.status).toBe("refused");
    gate.resolve();
    const report = await dream;

    expect(report.ok).toBe(true);
    expect(report.queued).toBe(0);
    expect(report.refusedCollision).toBe(1);
    expect((await provisionalStore.listActive(PROJECT_KEY)).map((item) => item.status)).toEqual([
      "refused",
    ]);
    expect(pendingWrites.list()).toEqual([]);
  });

  it("skips a proposal confirmed while the capture scan is running", async () => {
    const { root, dataDir, provisionalStore, pendingWrites, ctx, config } = await setup();
    const captureStore = new GatedScanCaptureStore(dataDir);
    const saved = await provisionalStore.save(PROJECT_KEY, proposal);
    const dream = runDream({
      ctx,
      config,
      projectKey: PROJECT_KEY,
      projectRoot: root,
      domainStores,
      captureStore,
      provisionalStore,
      pendingWrites,
      executor: {
        async run() {
          return { report: "Candidate.", proposals: [proposal] };
        },
      },
      provider: { complete: async () => "{}" },
      modelLabel: "test/test",
      onNotice: () => undefined,
    });
    await captureStore.scanStarted;
    const confirmed = await provisionalStore.withPendingCandidate(
      PROJECT_KEY,
      saved.id,
      async () => ({ value: "confirmed", archive: true }),
    );
    expect(confirmed).toEqual({ ok: true, value: "confirmed" });
    captureStore.release();
    const report = await dream;

    expect(report.ok).toBe(true);
    expect(report.queued).toBe(0);
    expect(report.skipped).toBe(1);
    expect(await provisionalStore.listActive(PROJECT_KEY)).toEqual([]);
    expect(pendingWrites.list()).toEqual([]);
  });

  it("does not queue a candidate that became refused before the save completed", async () => {
    const { root, dataDir, captureStore, pendingWrites, ctx, config } = await setup();
    const provisionalStore = new RefusingSaveProvisionalStore(dataDir);
    const report = await runDream({
      ctx,
      config,
      projectKey: PROJECT_KEY,
      projectRoot: root,
      domainStores,
      captureStore,
      provisionalStore,
      pendingWrites,
      executor: {
        async run() {
          return { report: "Candidate.", proposals: [proposal] };
        },
      },
      provider: { complete: async () => "{}" },
      modelLabel: "test/test",
      onNotice: () => undefined,
    });

    expect(report.ok).toBe(true);
    expect(report.queued).toBe(0);
    expect(report.refusedCollision).toBe(1);
    expect((await provisionalStore.listActive(PROJECT_KEY)).map((item) => item.status)).toEqual([
      "refused",
    ]);
    expect(pendingWrites.list()).toEqual([]);
  });
});
