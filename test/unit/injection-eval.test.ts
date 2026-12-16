/**
 * Injection evaluation harness (#28): session-frozen full index (A) versus
 * query-aware lexical top-5 excerpts (B) on a local real-prompt sample.
 *
 * The real sample is never committed: pass PI_DUAL_MEM_INJECTION_FIXTURE and
 * PI_DUAL_MEM_INJECTION_DATA_DIR when running through scripts/eval-injection.mjs.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_DESCRIPTION_LIMIT,
  defaultDescription,
  type EntryRecord,
  parseEntryFile,
} from "../../src/entry-file.js";
import { renderEntryIndexBlock } from "../../src/entry-store.js";
import { searchTerms } from "../../src/search.js";

interface FixtureQuery {
  id: string;
  category: "zh" | "en" | "no-shared" | "mixed" | string;
  prompt: string;
  expected: string[];
}

interface InjectionFixture {
  schema: number;
  privacy?: string;
  activeDomains?: string[];
  candidates?: Array<{ name: string }>;
  queries: FixtureQuery[];
}

interface LoadedEntry {
  entry: EntryRecord;
  library: "global" | string;
}

interface QueryRow {
  id: string;
  category: string;
  expected: string[];
  top: string[];
  hits: string[];
  recall: number | null;
  precision: number | null;
  chars: number;
  queryChars: number;
  frozenChars: number;
}

interface CategoryStats {
  queries: number;
  expectedQueries: number;
  recall: number | null;
  precision: number | null;
  avgChars: number;
  emptyHits: number;
}

interface EvalResult {
  queries: number;
  entries: number;
  frozenChars: number;
  frozenTokenEstimate: number;
  avgExcerptChars: number;
  avgExcerptTokenEstimate: number;
  charSavings: number;
  expectedEntries: number;
  recall: number;
  precision: number;
  zeroHitRatio: number;
  falsePositiveQueries: number;
  distinctInjectedBlocks: { frozen: number; excerpts: number };
  noSharedRecall: number | null;
  categories: Record<string, CategoryStats>;
  candidateLeak: number;
  rows: QueryRow[];
}

const WEIGHTS = { name: 3, description: 2, body: 1 } as const;
const MATCH_FIELDS = ["name", "description", "body"] as const;
const EXCERPT_LIMIT = 5;

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

async function loadEntries(dataDir: string, activeDomains: string[]): Promise<LoadedEntry[]> {
  const loaded: LoadedEntry[] = [];
  const roots: Array<{ library: string; dir: string }> = [
    { library: "global", dir: join(dataDir, "global", "entries") },
    ...activeDomains.map((domain) => ({
      library: domain,
      dir: join(dataDir, "domains", "shared", domain, "entries"),
    })),
  ];
  for (const root of roots) {
    let files: string[];
    try {
      files = await readdir(root.dir);
    } catch {
      continue;
    }
    for (const file of files.sort()) {
      if (!file.endsWith(".md")) continue;
      const path = join(root.dir, file);
      const parsed = parseEntryFile(await readFile(path, "utf8"), path);
      if ("entry" in parsed) loaded.push({ entry: parsed.entry, library: root.library });
    }
  }
  return loaded;
}

function preparedFields(
  entry: EntryRecord,
  descriptionLimit: number,
): { name: string; description: string; body: string } {
  const description = entry.description ?? defaultDescription(entry.body, descriptionLimit);
  return {
    name: entry.name.toLowerCase(),
    description: description.toLowerCase(),
    body: entry.body.toLowerCase(),
  };
}

function rankEntries(
  entries: LoadedEntry[],
  query: string,
  descriptionLimit: number,
): LoadedEntry[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [];
  const prepared = entries.map((item) => ({
    item,
    fields: preparedFields(item.entry, descriptionLimit),
  }));
  const idf = new Map<string, number>();
  for (const term of terms) {
    const df = prepared.filter((item) =>
      MATCH_FIELDS.some((field) => item.fields[field].includes(term)),
    ).length;
    idf.set(term, Math.log(1 + prepared.length / Math.max(1, df)));
  }
  const scored: Array<{ item: LoadedEntry; score: number; order: number }> = [];
  for (const [order, item] of prepared.entries()) {
    let score = 0;
    let matched = false;
    for (const field of MATCH_FIELDS) {
      for (const term of terms) {
        if (item.fields[field].includes(term)) {
          matched = true;
          score += WEIGHTS[field] * (idf.get(term) ?? 0);
        }
      }
    }
    if (matched) scored.push({ item: item.item, score, order });
  }
  scored.sort((left, right) => right.score - left.score || left.order - right.order);
  return scored.map((row) => row.item);
}

function average(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function evaluate(
  fixture: InjectionFixture,
  entries: LoadedEntry[],
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
  excerptLimit = EXCERPT_LIMIT,
): EvalResult {
  expect(fixture.schema).toBe(1);
  expect(fixture.queries.length).toBeGreaterThanOrEqual(20);
  expect(new Set(fixture.queries.map((query) => query.category))).toEqual(
    new Set(["zh", "en", "no-shared"]),
  );
  const globalEntries = entries.filter((item) => item.library === "global");
  const domainEntries = entries.filter((item) => item.library !== "global");
  const fullBlock = [globalEntries, domainEntries]
    .map((group) =>
      renderEntryIndexBlock(
        group.map((item) => item.entry),
        descriptionLimit,
      ),
    )
    .filter((block) => block !== "")
    .join("\n\n");
  const frozenChars = fullBlock.length;
  const allNames = new Set(entries.map((item) => item.entry.name));
  const candidateNames = new Set((fixture.candidates ?? []).map((candidate) => candidate.name));
  let candidateLeak = 0;

  const rows: QueryRow[] = [];
  const blockSignatures = new Set<string>();
  for (const query of fixture.queries) {
    for (const name of query.expected) {
      expect(allNames.has(name), `unknown expected entry "${name}" in ${query.id}`).toBe(true);
    }
    const ranked = rankEntries(entries, query.prompt, descriptionLimit);
    const top = ranked.slice(0, excerptLimit);
    const topNames = top.map((item) => item.entry.name);
    const excerpt = renderEntryIndexBlock(
      top.map((item) => item.entry),
      descriptionLimit,
    );
    blockSignatures.add(JSON.stringify(topNames));
    for (const name of topNames) if (candidateNames.has(name)) candidateLeak += 1;
    for (const item of entries) {
      if (!candidateNames.has(item.entry.name)) continue;
      if (fullBlock.includes(item.entry.name)) candidateLeak += 1;
    }
    const hits = query.expected.filter((name) => topNames.includes(name));
    rows.push({
      id: query.id,
      category: query.category,
      expected: query.expected,
      top: topNames,
      hits,
      recall: query.expected.length === 0 ? null : hits.length / query.expected.length,
      precision: query.expected.length === 0 ? null : hits.length / excerptLimit,
      chars: excerpt.length,
      queryChars: query.prompt.length,
      frozenChars,
    });
  }

  const expectedRows = rows.filter((row) => row.expected.length > 0);
  const totalExpected = expectedRows.reduce((sum, row) => sum + row.expected.length, 0);
  const totalHits = expectedRows.reduce((sum, row) => sum + row.hits.length, 0);
  const categories: Record<string, CategoryStats> = {};
  for (const category of new Set(rows.map((row) => row.category))) {
    const group = rows.filter((row) => row.category === category);
    const groupExpected = group.filter((row) => row.expected.length > 0);
    const groupChars = average(group.map((row) => row.chars));
    const groupHits = groupExpected.reduce((sum, row) => sum + row.hits.length, 0);
    const groupExpectedCount = groupExpected.reduce((sum, row) => sum + row.expected.length, 0);
    categories[category] = {
      queries: group.length,
      expectedQueries: groupExpected.length,
      recall: groupExpectedCount === 0 ? null : groupHits / groupExpectedCount,
      precision:
        groupExpected.length === 0
          ? null
          : groupExpected.reduce((sum, row) => sum + (row.precision ?? 0), 0) /
            groupExpected.length,
      avgChars: groupChars,
      emptyHits: group.filter((row) => row.expected.length === 0 && row.top.length > 0).length,
    };
  }
  const avgExcerptChars = average(rows.map((row) => row.chars));
  const noShared = categories["no-shared"];
  return {
    queries: rows.length,
    entries: entries.length,
    frozenChars,
    frozenTokenEstimate: frozenChars / 4,
    avgExcerptChars,
    avgExcerptTokenEstimate: avgExcerptChars / 4,
    charSavings: frozenChars === 0 ? 0 : 1 - avgExcerptChars / frozenChars,
    expectedEntries: totalExpected,
    recall: totalExpected === 0 ? 0 : totalHits / totalExpected,
    precision:
      expectedRows.length === 0
        ? 0
        : expectedRows.reduce((sum, row) => sum + (row.precision ?? 0), 0) / expectedRows.length,
    zeroHitRatio: rows.filter((row) => row.top.length === 0).length / rows.length,
    falsePositiveQueries: rows.filter((row) => row.expected.length === 0 && row.top.length > 0)
      .length,
    distinctInjectedBlocks: { frozen: 1, excerpts: blockSignatures.size },
    noSharedRecall: noShared?.recall ?? null,
    categories,
    candidateLeak,
    rows,
  };
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function seedEntry(dir: string, entry: EntryRecord): Promise<void> {
  const frontmatter = [
    "---",
    `name: ${entry.name}`,
    ...(entry.description === undefined ? [] : [`description: ${entry.description}`]),
    `type: ${entry.type}`,
    `created: ${entry.createdAt}`,
    `modified: ${entry.modifiedAt}`,
    "---",
    "",
    entry.body,
    "",
  ];
  const slug = Buffer.from(entry.name, "utf8").toString("hex").slice(0, 48);
  await writeFile(join(dir, `${slug}.md`), frontmatter.join("\n"));
}

describe("injection evaluation", () => {
  it("compares frozen full index with query-aware excerpts on synthetic data", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-injection-eval-"));
    roots.push(root);
    const globalDir = join(root, "data", "global", "entries");
    const sharedDir = join(root, "data", "domains", "shared", "pi-plugin", "entries");
    await Promise.all([
      mkdir(globalDir, { recursive: true }),
      mkdir(sharedDir, { recursive: true }),
    ]);
    const base = {
      type: "convention" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      modifiedAt: "2026-01-01T00:00:00.000Z",
      description: undefined,
    };
    await seedEntry(globalDir, {
      ...base,
      name: "改配置前先备份",
      body: "改任何配置文件之前先备份原文件。",
    });
    await seedEntry(globalDir, {
      ...base,
      name: "非必要不加参数",
      body: "命令和工具调用不要加无用参数。",
    });
    await seedEntry(sharedDir, {
      ...base,
      name: "禁用插件但保留安装",
      body: "禁用插件时把资源过滤数组置空。",
    });
    const entries = await loadEntries(join(root, "data"), ["pi-plugin"]);
    const queries: FixtureQuery[] = [
      { id: "q1", category: "zh", prompt: "配置文件先备份", expected: ["改配置前先备份"] },
      { id: "q2", category: "no-shared", prompt: "不要加参数", expected: ["非必要不加参数"] },
      { id: "q3", category: "zh", prompt: "关于壁纸的聊天", expected: [] },
      ...Array.from({ length: 17 }, (_, index) => ({
        id: `en-${index}`,
        category: "en",
        prompt: `unrelated English prompt ${index}`,
        expected: [],
      })),
    ];
    const result = evaluate({ schema: 1, activeDomains: ["pi-plugin"], queries }, entries);
    expect(result.entries).toBe(3);
    expect(result.recall).toBe(1);
    expect(result.avgExcerptChars).toBeLessThanOrEqual(result.frozenChars);
    expect(result.distinctInjectedBlocks.frozen).toBe(1);
    expect(result.candidateLeak).toBe(0);
  });

  it.skipIf(process.env["PI_DUAL_MEM_INJECTION_FIXTURE"] === undefined)(
    "evaluates the local real-prompt sample and writes JSON output",
    async () => {
      const fixturePath = expandHome(process.env["PI_DUAL_MEM_INJECTION_FIXTURE"] as string);
      const dataDir = expandHome(process.env["PI_DUAL_MEM_INJECTION_DATA_DIR"] as string);
      const fixture = JSON.parse(await readFile(resolve(fixturePath), "utf8")) as InjectionFixture;
      const entries = await loadEntries(resolve(dataDir), fixture.activeDomains ?? []);
      const result = evaluate(fixture, entries);
      const outputPath = process.env["PI_DUAL_MEM_INJECTION_OUTPUT"];
      if (outputPath !== undefined) {
        await writeFile(resolve(outputPath), `${JSON.stringify(result, null, 2)}\n`, "utf8");
      }
      if (outputPath === undefined) console.log(`[injection-eval] ${JSON.stringify(result)}`);
      expect(result.entries).toBeGreaterThan(0);
    },
  );
});
