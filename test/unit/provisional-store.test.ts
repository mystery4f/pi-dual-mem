/**
 * Provisional candidate model, signature helpers, canonical candidate storage
 * through ReviewStore and read-only legacy provisional file readers.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeEntryNameKey } from "../../src/entry-name.js";
import {
  candidateSignature,
  countLegacyProvisional,
  listLegacyProvisionalDetailed,
  provisionalCandidateId,
  readLegacyProvisionalActive,
} from "../../src/provisional-store.js";
import { ReviewStore } from "../../src/review-store.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

const PROJECT_KEY = "project-key";

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-dual-mem-provisional-"));
  roots.push(dataDir);
  return { dataDir, store: new ReviewStore(dataDir) };
}

const proposal = {
  action: "upsert" as const,
  scope: "global" as const,
  category: "convention",
  name: "  Use   PNPM ",
  description: "use pnpm",
  content: "Use pnpm for installs.",
  reason: "repeated",
};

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

describe("provisional candidates", () => {
  it("normalizes signatures and keeps ids stable per project", () => {
    const normalized = normalizeEntryNameKey("  Use   PNPM ");
    expect(normalized).toBe("use pnpm");
    expect(candidateSignature(proposal)).toBe(
      candidateSignature({ ...proposal, name: "use pnpm" }),
    );
    expect(provisionalCandidateId("project-a", "sig")).toMatch(/^dream-[0-9a-f]{8}$/);
    expect(provisionalCandidateId("project-a", "sig")).toBe(
      provisionalCandidateId("project-a", "sig"),
    );
    expect(provisionalCandidateId("project-a", "sig")).not.toBe(
      provisionalCandidateId("project-b", "sig"),
    );
  });

  it("saves pending candidates canonically, preserves createdAt and maps decisions", async () => {
    const { store } = await setup();
    const saved = await store.saveCandidate(PROJECT_KEY, proposal, {
      total: 3,
      scanned: 3,
      outsideWindow: 0,
    });
    expect(saved.id).toMatch(/^dream-[0-9a-f]{8}$/);
    expect(saved.status).toBe("pending");
    expect(saved.source).toBe("dream");

    const updated = await store.saveCandidate(PROJECT_KEY, proposal);
    expect(updated.id).toBe(saved.id);
    expect(updated.createdAt).toBe(saved.createdAt);
    expect(updated.status).toBe("pending");
    expect((await store.listPending(PROJECT_KEY)).map((item) => item.id)).toEqual([saved.id]);

    const deleteProposal = {
      ...proposal,
      action: "delete" as const,
      scope: "domain" as const,
      domain: undefined,
      category: undefined,
      content: undefined,
      description: "gone",
      name: "old",
    };
    const refused = await store.saveCandidate(PROJECT_KEY, deleteProposal);
    const rejected = await store.recordDecision(PROJECT_KEY, refused.id, {
      outcome: "rejected",
      at: "2026-12-17T05:00:00.000Z",
      by: "user",
    });
    expect(rejected.ok).toBe(true);
    const resaved = await store.saveCandidate(PROJECT_KEY, deleteProposal);
    expect(resaved.status).toBe("refused");
    expect((await store.listCandidates(PROJECT_KEY)).map((item) => [item.id, item.status])).toEqual(
      [
        [saved.id, "pending"],
        [refused.id, "refused"],
      ],
    );
    expect(await store.candidateCounts(PROJECT_KEY)).toEqual({ pending: 1, refused: 1 });
    const confirmed = await store.recordDecision(PROJECT_KEY, saved.id, {
      outcome: "confirmed",
      at: "2026-12-17T06:00:00.000Z",
      by: "user",
    });
    expect(confirmed.ok).toBe(true);
    expect(await store.listCandidates(PROJECT_KEY)).toEqual([resaved]);
    expect(await store.listCandidates("other-project")).toEqual([]);
  });

  it("archives decided candidates out of the active pool", async () => {
    const { store } = await setup();
    const saved = await store.saveCandidate(PROJECT_KEY, proposal);
    const withdrawn = await store.withdrawPending(PROJECT_KEY, saved.id);
    expect(withdrawn.ok).toBe(true);
    expect(await store.listCandidates(PROJECT_KEY)).toEqual([]);
    const history = await store.listHistory(PROJECT_KEY);
    expect(history.map((item) => [item.id, item.status])).toEqual([[saved.id, "withdrawn"]]);
  });

  it("reads legacy active candidates and counts them read-only", async () => {
    const { dataDir } = await setup();
    const active = join(dataDir, "provisional", "project-key", "active");
    await mkdir(active, { recursive: true });
    await writeFile(
      join(active, "legacy-candidate-1.json"),
      JSON.stringify(legacyCandidate()),
      "utf8",
    );
    await writeFile(
      join(active, "legacy-refused.json"),
      JSON.stringify(legacyCandidate({ id: "legacy-refused", status: "refused" })),
      "utf8",
    );
    expect(await readLegacyProvisionalActive(dataDir, PROJECT_KEY)).toEqual({
      ok: true,
      candidates: expect.arrayContaining([
        expect.objectContaining({ id: "legacy-candidate-1", status: "pending" }),
        expect.objectContaining({ id: "legacy-refused", status: "refused" }),
      ]),
    });
    expect(await countLegacyProvisional(dataDir, PROJECT_KEY)).toEqual({
      pending: 1,
      refused: 1,
    });
    const listing = await listLegacyProvisionalDetailed(dataDir, PROJECT_KEY);
    expect(listing.invalid).toEqual([]);
    expect(listing.candidates).toHaveLength(2);
  });

  it("lists readable legacy candidates alongside unreadable and malformed files", async () => {
    const { dataDir } = await setup();
    const active = join(dataDir, "provisional", "project-key", "active");
    await mkdir(active, { recursive: true });
    expect(await listLegacyProvisionalDetailed(dataDir, PROJECT_KEY)).toEqual({
      candidates: [],
      invalid: [],
    });
    await writeFile(
      join(active, "legacy-candidate-1.json"),
      JSON.stringify(legacyCandidate()),
      "utf8",
    );
    await writeFile(join(active, "broken.json"), "{not json", "utf8");
    await writeFile(join(active, "partial.json"), JSON.stringify({ status: "pending" }), "utf8");
    const listing = await listLegacyProvisionalDetailed(dataDir, PROJECT_KEY);
    expect(listing.candidates.map((candidate) => candidate.id)).toEqual(["legacy-candidate-1"]);
    expect(listing.invalid).toEqual([
      { path: join(active, "broken.json"), reason: "Invalid JSON" },
    ]);
    await mkdir(join(active, "json-dir.json"));
    const withDirectory = await listLegacyProvisionalDetailed(dataDir, PROJECT_KEY);
    expect(withDirectory.invalid.map((entry) => entry.path)).toEqual([
      join(active, "broken.json"),
      join(active, "json-dir.json"),
    ]);
    expect((await readdir(active)).filter((name) => name.endsWith(".json")).length).toBeGreaterThan(
      0,
    );
  });

  it("reports an unreadable legacy active directory as failed reads", async () => {
    const { dataDir } = await setup();
    await mkdir(join(dataDir, "provisional"), { recursive: true });
    await writeFile(join(dataDir, "provisional", "project-key"), "not a directory", "utf8");
    expect(await readLegacyProvisionalActive(dataDir, PROJECT_KEY)).toEqual({ ok: false });
    expect(await listLegacyProvisionalDetailed(dataDir, PROJECT_KEY)).toMatchObject({
      candidates: [],
      invalid: [expect.objectContaining({ path: expect.any(String) })],
    });
    await expect(countLegacyProvisional(dataDir, PROJECT_KEY)).rejects.toThrow("unreadable");
  });
});
