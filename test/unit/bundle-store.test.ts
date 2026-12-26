/**
 * Unit tests for Syncthing conflict handling in the legacy proposal bundle
 * store: identical and same-outcome copies collapse into the canonical file,
 * diverging copies stay untouched as an explicit conflict.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  legacyBundleActiveDir,
  listLegacyActiveBundles,
  mergeLegacyBundleConflicts,
  type ProposalBundle,
} from "../../src/bundle-store.js";

const PROJECT_KEY = "bundle-conflict-project";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function makeDataDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-bundle-conflict-"));
  roots.push(root);
  return join(root, "data");
}

function makeBundle(overrides: Partial<ProposalBundle> = {}): ProposalBundle {
  return {
    version: 1,
    id: "bundle-1",
    projectKey: PROJECT_KEY,
    summary: "Consolidate notes",
    status: "pending",
    source: "dream",
    createdAt: "2026-12-23T12:00:00.000Z",
    updatedAt: "2026-12-23T12:00:00.000Z",
    operations: [
      {
        action: "upsert",
        scope: "global",
        category: "gotcha",
        name: "rule-1",
        description: "rule one",
        content: "body",
        baseline: "absent",
      },
    ],
    ...overrides,
  };
}

async function seed(
  dataDir: string,
  canonical: ProposalBundle,
  copy: ProposalBundle,
): Promise<{ dir: string; copyName: string }> {
  const dir = legacyBundleActiveDir(dataDir, PROJECT_KEY);
  await mkdir(dir, { recursive: true });
  const copyName = "bundle-1.sync-conflict-20261223-121000-ABCD123.json";
  await writeFile(join(dir, "bundle-1.json"), `${JSON.stringify(canonical, null, 2)}\n`, "utf8");
  await writeFile(join(dir, copyName), `${JSON.stringify(copy, null, 2)}\n`, "utf8");
  return { dir, copyName };
}

describe("legacy bundle sync conflict merge", () => {
  it("merges a same-outcome copy into the newer canonical record and deletes the copy", async () => {
    const dataDir = await makeDataDir();
    const { dir, copyName } = await seed(
      dataDir,
      makeBundle({ status: "pending" }),
      makeBundle({ status: "pending", updatedAt: "2026-12-23T12:10:00.000Z" }),
    );

    const report = await mergeLegacyBundleConflicts(dataDir, PROJECT_KEY);
    expect(report.merged).toEqual([copyName]);
    expect(report.conflicts).toEqual([]);
    expect(await readdir(dir)).toEqual(["bundle-1.json"]);
    const merged = JSON.parse(await readFile(join(dir, "bundle-1.json"), "utf8")) as ProposalBundle;
    expect(merged.updatedAt).toBe("2026-12-23T12:10:00.000Z");

    const listing = await listLegacyActiveBundles(dataDir, PROJECT_KEY);
    expect(listing.bundles.map((bundle) => bundle.id)).toEqual(["bundle-1"]);
    expect(listing.conflicts).toEqual([]);
    expect(listing.invalid).toEqual([]);
  });

  it("deletes an identical copy", async () => {
    const dataDir = await makeDataDir();
    const bundle = makeBundle();
    const { dir } = await seed(dataDir, bundle, bundle);
    const report = await mergeLegacyBundleConflicts(dataDir, PROJECT_KEY);
    expect(report.merged).toHaveLength(1);
    expect(await readdir(dir)).toEqual(["bundle-1.json"]);
  });

  it("keeps diverging outcomes untouched as a conflict", async () => {
    const dataDir = await makeDataDir();
    const { dir, copyName } = await seed(
      dataDir,
      makeBundle({ status: "pending" }),
      makeBundle({ status: "refused", updatedAt: "2026-12-23T12:10:00.000Z" }),
    );
    const canonicalBefore = await readFile(join(dir, "bundle-1.json"), "utf8");

    const report = await mergeLegacyBundleConflicts(dataDir, PROJECT_KEY);
    expect(report.merged).toEqual([]);
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0]).toMatchObject({ id: "bundle-1" });
    expect(report.conflicts[0]?.copies).toEqual([copyName]);
    expect((await readdir(dir)).sort()).toEqual(["bundle-1.json", copyName]);
    expect(await readFile(join(dir, "bundle-1.json"), "utf8")).toBe(canonicalBefore);

    const listing = await listLegacyActiveBundles(dataDir, PROJECT_KEY);
    expect(listing.conflicts).toHaveLength(1);
    expect(listing.conflicts[0]?.copies).toEqual([copyName]);
    expect(listing.bundles.map((bundle) => bundle.status)).toEqual(["pending"]);
  });
});
