/**
 * Provisional candidate store: stable ids, pending/refused transitions,
 * archive movement and scan metadata.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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

  it("serializes concurrent confirm and reject so only one wins", async () => {
    const { store } = await setup();
    const saved = await store.save("project-key", proposal);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let handlerCalls = 0;
    const confirm = store.withPendingCandidate("project-key", saved.id, async () => {
      handlerCalls += 1;
      markStarted();
      await gate;
      return { value: "confirmed", archive: true };
    });
    await started;
    const reject = store.markRefused("project-key", saved.id);
    release();
    const [confirmResult, rejectResult] = await Promise.all([confirm, reject]);

    expect(confirmResult).toEqual({ ok: true, value: "confirmed" });
    expect(rejectResult).toBeUndefined();
    expect(handlerCalls).toBe(1);
    expect(await store.get("project-key", saved.id)).toBeUndefined();
    expect(await readdir(store.archiveDir("project-key"))).toContain(`${saved.id}.json`);
    expect(await store.markRefused("project-key", saved.id)).toBeUndefined();
  });

  it("rejects a second concurrent confirm as stale without running it twice", async () => {
    const { store } = await setup();
    const saved = await store.save("project-key", proposal);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    let handlerCalls = 0;
    const first = store.withPendingCandidate("project-key", saved.id, async () => {
      handlerCalls += 1;
      firstStarted();
      await gate;
      return { value: "first", archive: true };
    });
    await started;
    const second = store.withPendingCandidate("project-key", saved.id, async () => {
      handlerCalls += 1;
      return { value: "second", archive: true };
    });
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult).toEqual({ ok: true, value: "first" });
    expect(secondResult).toEqual({ ok: false, stale: true });
    expect(handlerCalls).toBe(1);
  });

  it("lists readable candidates alongside unreadable and malformed files", async () => {
    const { store } = await setup();
    expect(await store.listDetailed("project-key")).toEqual({ candidates: [], invalid: [] });
    const saved = await store.save("project-key", proposal);
    const dir = store.activeDir("project-key");
    await writeFile(join(dir, "broken.json"), "{not json", "utf8");
    await writeFile(join(dir, "partial.json"), JSON.stringify({ status: "pending" }), "utf8");
    const listing = await store.listDetailed("project-key");
    expect(listing.candidates.map((candidate) => candidate.id)).toEqual([saved.id]);
    expect(listing.invalid).toEqual([{ path: join(dir, "broken.json"), reason: "Invalid JSON" }]);
    await mkdir(join(dir, "json-dir.json"));
    const withDirectory = await store.listDetailed("project-key");
    expect(withDirectory.invalid.map((entry) => entry.path)).toEqual([
      join(dir, "broken.json"),
      join(dir, "json-dir.json"),
    ]);
  });

  it("treats a repeated refusal as stale and keeps the original refused verdict", async () => {
    const { store } = await setup();
    const saved = await store.save("project-key", proposal);
    const first = await store.markRefused("project-key", saved.id);
    expect(first?.status).toBe("refused");
    expect(await store.markRefused("project-key", saved.id)).toBeUndefined();
    expect((await store.get("project-key", saved.id))?.status).toBe("refused");
  });
});
