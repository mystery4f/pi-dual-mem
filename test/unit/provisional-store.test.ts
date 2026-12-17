/**
 * Provisional candidate store: stable ids, pending/refused transitions,
 * archive movement and scan metadata.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  candidateSignature,
  normalizeCandidateName,
  ProvisionalStore,
  provisionalCandidateId,
} from "../../src/provisional-store.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-dual-mem-provisional-"));
  roots.push(dataDir);
  return { dataDir, store: new ProvisionalStore(dataDir) };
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

describe("provisional store", () => {
  it("normalizes signatures and keeps ids stable per project", () => {
    const normalized = normalizeCandidateName("  Use   PNPM ");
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

  it("saves pending candidates with scan metadata, marks refused, and archives confirmed ones", async () => {
    const { store } = await setup();
    const saved = await store.save("project-key", proposal, {
      total: 3,
      scanned: 3,
      outsideWindow: 0,
    });
    expect(saved.id).toMatch(/^dream-[0-9a-f]{8}$/);
    expect(saved.status).toBe("pending");
    expect(saved.source).toBe("dream");
    expect(saved.scan).toEqual({ total: 3, scanned: 3, outsideWindow: 0 });

    const updated = await store.save("project-key", proposal);
    expect(updated.id).toBe(saved.id);
    expect(updated.createdAt).toBe(saved.createdAt);
    expect(updated.status).toBe("pending");

    const refused = await store.save("project-key", {
      ...proposal,
      action: "delete",
      scope: "domain",
      domain: undefined,
      category: undefined,
      content: undefined,
      description: "gone",
      name: "old",
    });
    const marked = await store.markRefused("project-key", refused.id);
    expect(marked?.status).toBe("refused");
    const resaved = await store.save("project-key", {
      ...proposal,
      action: "delete",
      scope: "domain",
      domain: undefined,
      category: undefined,
      content: undefined,
      description: "gone",
      name: "old",
    });
    expect(resaved.status).toBe("refused");
    expect(await store.markRefused("project-key", "dream-missing")).toBeUndefined();

    expect(await store.archive("project-key", saved.id)).toBe(true);
    expect(await store.archive("project-key", saved.id)).toBe(false);
    expect(await store.get("project-key", saved.id)).toBeUndefined();
    const active = await store.listActive("project-key");
    expect(active.map((item) => item.id)).toEqual([marked?.id]);
    expect(await store.listActive("other-project")).toEqual([]);
    const activeFiles = await readdir(store.activeDir("project-key"));
    expect(activeFiles).toContain(`${marked?.id}.json`);
  });
});
