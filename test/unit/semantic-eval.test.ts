/**
 * Fresh semantic-retrieval holdout evaluation (#21): lexical-only path vs
 * optional semantic provider + lexical merge.
 *
 * The fixture is authored for this eval and never used for tuning; its
 * semantic tags were generated once by free-mini (group/free-mini, low).
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

interface FixtureEntry {
  name: string;
  type: string;
  description: string;
  body: string;
  tags: string[];
}
interface FixtureQuery {
  id: string;
  kind: "zh" | "en" | "no-shared" | "mixed";
  query: string;
  expected: string[];
  tags: string[];
}
interface Fixture {
  generatedBy: string;
  tagVocabulary: string[];
  entries: FixtureEntry[];
  queries: FixtureQuery[];
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function createHarness(settings: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-semantic-eval-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...settings });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root, dataDir, fake };
}

async function seedFixtureEntries(dataDir: string, fixture: Fixture): Promise<void> {
  const dir = join(dataDir, "global", "entries");
  await mkdir(dir, { recursive: true });
  for (const [index, entry] of fixture.entries.entries()) {
    const slug = entry.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const day = String(index + 1).padStart(2, "0");
    await writeFile(
      join(dir, `${slug}.md`),
      `---\nname: ${entry.name}\ndescription: ${entry.description}\ntype: ${entry.type}\ncreated: 2026-01-${day}T00:00:00.000Z\nmodified: 2026-01-${day}T00:00:00.000Z\n---\n\n${entry.body}\n`,
      "utf8",
    );
  }
}

async function topNames(
  harness: Awaited<ReturnType<typeof createHarness>>,
  query: string,
): Promise<{ names: string[]; warning?: string; lexicalMatched: number }> {
  const tool = harness.fake.tools.get("dual_mem_list_memories");
  const result = await tool?.execute(
    `eval-${query}`,
    { query, scope: "global", sort: "relevance", limit: 5 },
    undefined,
    undefined,
    createFakeContext({ cwd: harness.root }),
  );
  const details = result?.details as {
    warning?: string;
    libraries: Array<{ matchedEntries: number; entries: Array<{ name: string }> }>;
  };
  return {
    names: details.libraries[0]?.entries.map((entry) => entry.name) ?? [],
    ...(details.warning === undefined ? {} : { warning: details.warning }),
    lexicalMatched: details.libraries[0]?.matchedEntries ?? 0,
  };
}

describe("semantic retrieval fresh holdout", () => {
  it("beats lexical-only recall on no-shared-word and mixed queries", async () => {
    const cwd = process.cwd();
    const fixturePath = resolve(cwd, "eval/retrieval/semantic-holdout.json");
    const providerPath = resolve(cwd, "eval/retrieval/tag-provider.mjs");
    const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as Fixture;
    expect(fixture.queries.length).toBeGreaterThanOrEqual(15);
    const kinds = new Set(fixture.queries.map((query) => query.kind));
    expect(kinds).toEqual(new Set(["zh", "en", "no-shared", "mixed"]));

    const lexical = await createHarness();
    await seedFixtureEntries(lexical.dataDir, fixture);
    const semantic = await createHarness({
      semantic: {
        provider: {
          command: process.execPath,
          args: [providerPath, fixturePath],
        },
      },
    });
    await seedFixtureEntries(semantic.dataDir, fixture);

    const rows: Array<Record<string, unknown>> = [];
    let lexicalRecall = 0;
    let semanticRecall = 0;
    let lexicalPrecision = 0;
    let semanticPrecision = 0;
    let lexicalNoShared = 0;
    let semanticNoShared = 0;
    let noSharedCount = 0;
    let lexicalHits = 0;
    let semanticHits = 0;

    for (const item of fixture.queries) {
      const expected = new Set(item.expected);
      const lexicalResult = await topNames(lexical, item.query);
      const semanticResult = await topNames(semantic, item.query);
      expect(lexicalResult.warning).toBeUndefined();
      expect(semanticResult.warning).toBeUndefined();
      const lexicalFound = lexicalResult.names.filter((name) => expected.has(name)).length;
      const semanticFound = semanticResult.names.filter((name) => expected.has(name)).length;
      lexicalHits += lexicalFound;
      semanticHits += semanticFound;
      lexicalRecall += lexicalFound / expected.size;
      semanticRecall += semanticFound / expected.size;
      lexicalPrecision += lexicalFound / 5;
      semanticPrecision += semanticFound / 5;
      if (item.kind === "no-shared") {
        noSharedCount += 1;
        lexicalNoShared += lexicalFound / expected.size;
        semanticNoShared += semanticFound / expected.size;
      }
      rows.push({
        id: item.id,
        kind: item.kind,
        lexical: lexicalResult.names,
        semantic: semanticResult.names,
        lexicalMatched: lexicalResult.lexicalMatched,
        semanticMatched: semanticResult.lexicalMatched,
      });
    }

    const count = fixture.queries.length;
    const metrics = {
      queries: count,
      lexicalRecallAt5: lexicalRecall / count,
      semanticRecallAt5: semanticRecall / count,
      lexicalPrecisionAt5: lexicalPrecision / count,
      semanticPrecisionAt5: semanticPrecision / count,
      lexicalNoSharedRecall: lexicalNoShared / Math.max(noSharedCount, 1),
      semanticNoSharedRecall: semanticNoShared / Math.max(noSharedCount, 1),
      lexicalHits,
      semanticHits,
      perQuery: rows,
    };
    console.log(`[semantic-eval] ${JSON.stringify(metrics)}`);
    expect(metrics.lexicalNoSharedRecall).toBe(0);
    expect(metrics.semanticRecallAt5).toBeGreaterThan(metrics.lexicalRecallAt5);
    expect(metrics.semanticNoSharedRecall).toBeGreaterThan(0);
  });

  it("falls back to lexical results when the provider fails", async () => {
    const cwd = process.cwd();
    const fixture = JSON.parse(
      await readFile(resolve(cwd, "eval/retrieval/semantic-holdout.json"), "utf8"),
    ) as Fixture;
    const lexical = await createHarness();
    await seedFixtureEntries(lexical.dataDir, fixture);
    const failing = await createHarness({
      semantic: {
        provider: {
          command: process.execPath,
          args: [resolve(cwd, "eval/retrieval/missing-provider.mjs")],
        },
      },
    });
    await seedFixtureEntries(failing.dataDir, fixture);
    for (const item of fixture.queries) {
      const lexicalResult = await topNames(lexical, item.query);
      const failingResult = await topNames(failing, item.query);
      expect(failingResult.warning).toBeDefined();
      expect(failingResult.names).toEqual(lexicalResult.names);
    }
  });
});
