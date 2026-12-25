/**
 * Apply-intent recovery for provisional candidate confirmation.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyIntentPath, readApplyIntent, writeApplyIntent } from "../../src/apply-intent.js";
import { resolveConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import { type DreamCandidateOptions, executeProvisionalCandidate } from "../../src/dream-run.js";
import { EntryStore } from "../../src/entry-store.js";
import { ReviewStore } from "../../src/review-store.js";
import { createFakeContext } from "../support/fake-pi.js";

const roots: string[] = [];
const PROJECT_KEY = "apply-intent-project";

const proposal = {
  action: "upsert",
  scope: "global",
  category: "convention",
  name: "apply-intent-note",
  description: "apply intent candidate",
  content: "Use pnpm in this repository.",
  reason: "test",
} as const;

class FailingDecisionStore extends ReviewStore {
  failNext = true;

  override async recordDecision(
    projectKey: string,
    id: string,
    decision: Parameters<ReviewStore["recordDecision"]>[2],
  ): ReturnType<ReviewStore["recordDecision"]> {
    if (this.failNext) {
      this.failNext = false;
      return {
        ok: false,
        code: "E_MEMORY_UNAVAILABLE",
        message: "boom",
      } as unknown as Awaited<ReturnType<ReviewStore["recordDecision"]>>;
    }
    return super.recordDecision(projectKey, id, decision);
  }
}

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-apply-intent-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const config = resolveConfig({ dataDir });
  const store = new EntryStore({
    dir: join(dataDir, "global", "entries"),
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
  });
  const domainStores = {
    resolve: async () => ({ ok: true as const, value: { store } }),
  } as unknown as DomainStores;
  const ctx = createFakeContext({ cwd: root, sessionId: "apply-intent" });
  const options: DreamCandidateOptions = { ctx, config, domainStores };
  const reviewStore = new FailingDecisionStore(dataDir);
  return { dataDir, store, reviewStore, options };
}

describe("provisional candidate apply intent", () => {
  it("retries the review decision without applying the memory write again", async () => {
    const { dataDir, store, reviewStore, options } = await setup();
    const saved = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    const upsertSpy = vi.spyOn(store, "upsert");

    const first = await executeProvisionalCandidate(PROJECT_KEY, saved.id, options, reviewStore);
    expect(first.isError).toBe(true);
    expect(first.content[0]?.text).toContain(
      `Pending write ${saved.id} was applied, but recording its review decision failed: boom`,
    );
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect((await store.read()).entries).toHaveLength(1);
    expect((await reviewStore.lookup(PROJECT_KEY, saved.id))?.status).toBe("pending");
    expect((await readApplyIntent(dataDir, PROJECT_KEY, saved.id))?.state).toBe("applied");

    const retry = await executeProvisionalCandidate(PROJECT_KEY, saved.id, options, reviewStore);
    expect(retry.isError).not.toBe(true);
    expect(retry.content[0]?.text).toContain(`Pending write ${saved.id} was already applied.`);
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect((await store.read()).entries).toHaveLength(1);
    expect((await reviewStore.lookup(PROJECT_KEY, saved.id))?.status).toBe("applied");
    expect(await readApplyIntent(dataDir, PROJECT_KEY, saved.id)).toBeUndefined();
  });

  it("verifies a landed change when a retry finds an applying intent", async () => {
    const { dataDir, store, reviewStore, options } = await setup();
    const saved = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    reviewStore.failNext = false;
    const applied = await store.upsert({
      name: proposal.name,
      description: proposal.description,
      body: proposal.content,
      type: proposal.category,
    });
    expect(applied.ok).toBe(true);
    await writeApplyIntent(dataDir, PROJECT_KEY, {
      schema: 1,
      id: saved.id,
      projectKey: PROJECT_KEY,
      state: "applying",
      at: new Date().toISOString(),
    });
    const upsertSpy = vi.spyOn(store, "upsert");

    const result = await executeProvisionalCandidate(PROJECT_KEY, saved.id, options, reviewStore);
    expect(result.isError).not.toBe(true);
    expect(upsertSpy).not.toHaveBeenCalled();
    expect((await reviewStore.lookup(PROJECT_KEY, saved.id))?.status).toBe("applied");
    expect(await readApplyIntent(dataDir, PROJECT_KEY, saved.id)).toBeUndefined();
    expect(applyIntentPath(dataDir, PROJECT_KEY, saved.id)).toContain(saved.id);
  });

  it("clears the applying intent when the memory write itself fails", async () => {
    const { dataDir, store, reviewStore, options } = await setup();
    const saved = await reviewStore.saveCandidate(PROJECT_KEY, proposal);
    vi.spyOn(store, "upsert").mockResolvedValue({
      ok: false,
      code: "E_MEMORY_UNAVAILABLE",
      message: "write failed",
    });

    const result = await executeProvisionalCandidate(PROJECT_KEY, saved.id, options, reviewStore);
    expect(result.isError).toBe(true);
    expect((await store.read()).entries).toHaveLength(0);
    expect((await reviewStore.lookup(PROJECT_KEY, saved.id))?.status).toBe("pending");
    expect(await readApplyIntent(dataDir, PROJECT_KEY, saved.id)).toBeUndefined();
  });
});
