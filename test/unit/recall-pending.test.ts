/**
 * Read-only pending proposal collection for recall: canonical queue plus legacy
 * bundle and provisional sources, deduplication, invalid accounting, cap and
 * the no-write/no-migration guarantee.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bundleSignature, type ProposalBundle } from "../../src/bundle-store.js";
import { loadConfig } from "../../src/config.js";
import { PendingWrites } from "../../src/pending.js";
import {
  RECALL_PENDING_DIR_CAP,
  readPendingSummary,
  readRecallPending,
} from "../../src/pending-review.js";
import { encodeProjectKey } from "../../src/project-key.js";
import { type ReviewItem, reviewOperationFromBundle } from "../../src/review-store.js";
import { seedUserConfig } from "../support/config.js";

const PROJECT_KEY = "recall-pending-project";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(): Promise<{ root: string; dataDir: string; projectDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-recall-pending-"));
  roots.push(root);
  const dataDir = join(root, "data");
  await seedUserConfig(root, {
    dataDir,
    project: { key: PROJECT_KEY },
  });
  return { root, dataDir, projectDir: join(dataDir, "reviews", encodeProjectKey(PROJECT_KEY)) };
}

function makeReviewItem(id: string, overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    schema: 2,
    id,
    projectKey: PROJECT_KEY,
    kind: "bundle",
    revision: "r1",
    signature: `sig-${id}`,
    title: "Add rule",
    summary: "Add rule summary",
    source: { kind: "dream" },
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    operations: [
      reviewOperationFromBundle({
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "rule-a",
        description: "rule description",
        content: "rule body",
        baseline: "absent",
      }),
    ],
    status: "pending",
    ...overrides,
  };
}

function makeBundle(id: string, overrides: Partial<ProposalBundle> = {}): ProposalBundle {
  return {
    version: 1,
    id,
    projectKey: PROJECT_KEY,
    summary: "Legacy bundle",
    reason: "merge",
    status: "pending",
    source: "dream",
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    operations: [
      {
        action: "upsert",
        scope: "global",
        category: "gotcha",
        name: "legacy-rule",
        description: "legacy rule",
        content: "legacy body",
        baseline: "absent",
      },
    ],
    ...overrides,
  };
}

function legacyCandidate(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    projectKey: PROJECT_KEY,
    action: "upsert",
    scope: "global",
    category: "convention",
    name: "legacy-candidate",
    description: "legacy candidate",
    content: "legacy body",
    status: "pending",
    source: "dream",
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

async function configFor(dataDir: string): Promise<ReturnType<typeof loadConfig>> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-recall-pending-cfg-"));
  roots.push(root);
  const { agentDir } = await seedUserConfig(root, { dataDir, project: { key: PROJECT_KEY } });
  return loadConfig({ agentDir, cwd: root, readOnly: true });
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2), "utf8");
}

async function snapshotTree(dir: string): Promise<string[]> {
  const entries: string[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    let names: string[] = [];
    try {
      names = (await readdir(current)).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const next = join(current, name);
      const rel = prefix.length === 0 ? name : `${prefix}/${name}`;
      let isDir = false;
      try {
        const info = await readdir(next);
        isDir = info.length >= 0;
      } catch {
        isDir = false;
      }
      if (isDir) await walk(next, rel);
      else entries.push(rel);
    }
  }
  await walk(dir, "");
  return entries;
}

describe("recall pending collection", () => {
  it("reads canonical pending items and counts invalid ones separately", async () => {
    const { dataDir, projectDir } = await setup();
    const pending = join(projectDir, "pending");
    await writeJson(join(pending, "rev-1.json"), makeReviewItem("rev-1"));
    await writeJson(join(pending, "rev-2.json"), makeReviewItem("rev-2", { status: "applied" }));
    await writeJson(join(pending, "wrong-name.json"), makeReviewItem("rev-3"));
    await writeJson(join(pending, "rev-4.json"), makeReviewItem("rev-4", { projectKey: "other" }));
    await writeJson(join(pending, "rev-5.json"), makeReviewItem("rev-5", { id: "../bad" }));
    await writeFile(join(pending, "rev-6.json"), "{not json", "utf8");
    await writeFile(join(pending, "notes.txt"), "ignored", "utf8");

    const result = await readRecallPending(await configFor(dataDir), PROJECT_KEY);
    expect(result.proposals.map((item) => item.id)).toEqual(["rev-1"]);
    expect(result.proposals[0]?.source).toBe("canonical");
    expect(result.proposals[0]?.operations[0]).toMatchObject({
      action: "upsert",
      name: "rule-a",
      description: "rule description",
      content: "rule body",
    });
    expect(result.invalidFiles).toBe(5);
    expect(result.skippedFiles).toBe(0);
  });

  it("reads pending legacy bundles and candidates but skips refused ones", async () => {
    const { dataDir } = await setup();
    const encoded = encodeProjectKey(PROJECT_KEY);
    await writeJson(
      join(dataDir, "provisional", encoded, "bundles", "active", "bundle-1.json"),
      makeBundle("bundle-1"),
    );
    await writeJson(
      join(dataDir, "provisional", encoded, "bundles", "active", "bundle-refused.json"),
      makeBundle("bundle-refused", { status: "refused" }),
    );
    await writeJson(
      join(dataDir, "provisional", encoded, "active", "candidate-1.json"),
      legacyCandidate("candidate-1"),
    );
    await writeJson(
      join(dataDir, "provisional", encoded, "active", "candidate-refused.json"),
      legacyCandidate("candidate-refused", { status: "refused" }),
    );

    const result = await readRecallPending(await configFor(dataDir), PROJECT_KEY);
    expect(result.proposals.map((item) => [item.id, item.source])).toEqual([
      ["bundle-1", "legacy-bundle"],
      ["candidate-1", "legacy-provisional"],
    ]);
    expect(result.invalidFiles).toBe(0);
  });

  it("deduplicates canonical-first by id and by signature", async () => {
    const { dataDir, projectDir } = await setup();
    const encoded = encodeProjectKey(PROJECT_KEY);
    await writeJson(join(projectDir, "pending", "rev-1.json"), makeReviewItem("rev-1"));
    // Legacy bundle with the same id as the canonical item.
    await writeJson(
      join(dataDir, "provisional", encoded, "bundles", "active", "rev-1.json"),
      makeBundle("rev-1", { summary: "legacy copy" }),
    );
    // Legacy bundle whose natural signature matches canonical rev-9.
    const legacyOps = makeBundle("legacy-sig").operations;
    const legacySig = bundleSignature(PROJECT_KEY, "Legacy bundle", legacyOps);
    await writeJson(
      join(projectDir, "pending", "rev-9.json"),
      makeReviewItem("rev-9", { signature: legacySig }),
    );
    await writeJson(
      join(dataDir, "provisional", encoded, "bundles", "active", "legacy-sig.json"),
      makeBundle("legacy-sig"),
    );

    const result = await readRecallPending(await configFor(dataDir), PROJECT_KEY);
    expect(result.proposals.map((item) => [item.id, item.source])).toEqual([
      ["rev-1", "canonical"],
      ["rev-9", "canonical"],
    ]);
  });

  it("returns empty result on ENOENT and never creates review state", async () => {
    const { dataDir } = await setup();
    const config = await configFor(dataDir);
    const before = await snapshotTree(dataDir);
    const result = await readRecallPending(config, PROJECT_KEY);
    expect(result).toEqual({ proposals: [], invalidFiles: 0, skippedFiles: 0 });
    const after = await snapshotTree(dataDir);
    expect(after).toEqual(before);
    expect(after.some((entry) => entry.includes("migrated-v2") || entry.endsWith(".lock"))).toBe(
      false,
    );
  });

  it("does not write or migrate when canonical and legacy pending files exist", async () => {
    const { dataDir, projectDir } = await setup();
    const encoded = encodeProjectKey(PROJECT_KEY);
    await writeJson(join(projectDir, "pending", "rev-1.json"), makeReviewItem("rev-1"));
    await writeJson(
      join(dataDir, "provisional", encoded, "bundles", "active", "bundle-1.json"),
      makeBundle("bundle-1"),
    );
    await writeJson(
      join(dataDir, "provisional", encoded, "active", "candidate-1.json"),
      legacyCandidate("candidate-1"),
    );
    const before = await snapshotTree(dataDir);
    const result = await readRecallPending(await configFor(dataDir), PROJECT_KEY);
    expect(result.proposals.length).toBe(3);
    const after = await snapshotTree(dataDir);
    expect(after).toEqual(before);
    expect(after.some((entry) => entry.includes("migrated-v2") || entry.endsWith(".lock"))).toBe(
      false,
    );
  });

  it("supports at most RECALL_PENDING_DIR_CAP canonical files and reports the rest", async () => {
    const { dataDir, projectDir } = await setup();
    const pending = join(projectDir, "pending");
    await mkdir(pending, { recursive: true });
    const total = RECALL_PENDING_DIR_CAP + 3;
    await Promise.all(
      Array.from({ length: total }, (_, index) => {
        const id = `rev-${String(index).padStart(3, "0")}`;
        return writeJson(join(pending, `${id}.json`), makeReviewItem(id));
      }),
    );
    const result = await readRecallPending(await configFor(dataDir), PROJECT_KEY);
    expect(result.proposals).toHaveLength(RECALL_PENDING_DIR_CAP);
    expect(result.skippedFiles).toBe(3);
    expect(result.invalidFiles).toBe(0);
  });

  it("reads the pending queue and summary without taking a lock or writing files", async () => {
    const { dataDir, projectDir } = await setup();
    const config = await configFor(dataDir);
    const snapshot = async (dir: string) =>
      (await readdir(dir, { recursive: true }).catch(() => [])).map(String).sort();
    const pendingBefore = await snapshot(projectDir);
    const dataBefore = await snapshot(dataDir);
    await readRecallPending(config, PROJECT_KEY);
    await readPendingSummary(config, PROJECT_KEY, undefined);
    expect(await snapshot(projectDir)).toEqual(pendingBefore);
    expect(await snapshot(dataDir)).toEqual(dataBefore);
  });
  it("summarizes canonical, legacy bundle, legacy provisional and deduped local pending", async () => {
    const { dataDir, projectDir } = await setup();
    const encoded = encodeProjectKey(PROJECT_KEY);
    await writeJson(join(projectDir, "pending", "rev-1.json"), makeReviewItem("rev-1"));
    await writeJson(
      join(dataDir, "provisional", encoded, "bundles", "active", "bundle-1.json"),
      makeBundle("bundle-1"),
    );
    await writeJson(
      join(dataDir, "provisional", encoded, "active", "candidate-1.json"),
      legacyCandidate("candidate-1"),
    );
    const queue = new PendingWrites();
    const addPending = (id: string, origin: "shared" | "local") =>
      queue.add({
        id,
        origin,
        scope: "global",
        operation: "upsert",
        description: id,
        execute: async () => ({ content: [], details: undefined }),
      });
    addPending("local-1", "local");
    addPending("rev-1", "local");
    addPending("local-1", "local");
    addPending("shared-only", "shared");

    expect(await readPendingSummary(await configFor(dataDir), PROJECT_KEY, queue)).toEqual({
      total: 4,
      shared: 3,
      local: 1,
    });
  });

  it("falls back to queue counts when config or project key is missing", async () => {
    const queue = new PendingWrites();
    const addPending = (id: string, origin: "shared" | "local") =>
      queue.add({
        id,
        origin,
        scope: "global",
        operation: "upsert",
        description: id,
        execute: async () => ({ content: [], details: undefined }),
      });
    addPending("shared-1", "shared");
    addPending("local-1", "local");
    expect(await readPendingSummary(undefined, PROJECT_KEY, queue)).toEqual({
      total: 2,
      shared: 1,
      local: 1,
    });
    expect(await readPendingSummary(await configFor("/missing"), undefined, queue)).toEqual({
      total: 2,
      shared: 1,
      local: 1,
    });
    expect(await readPendingSummary(undefined, undefined, undefined)).toEqual({
      total: 0,
      shared: 0,
      local: 0,
    });
  });
});
