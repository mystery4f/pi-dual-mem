/**
 * Guards `scripts/check-acceptance-links.mjs`: the check may only fail on a citation that is
 * actually missing, and it must see the highest scope document plus each ADR.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findDuplicateAdrNumbers,
  findGluedTableRows,
  findHeadingMismatches,
  findMissing,
  scopedFiles,
} from "../../scripts/check-acceptance-links.mjs";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "acceptance-"));
  roots.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

describe("acceptance link check", () => {
  it("reports a cited test file that does not exist", () => {
    const root = fixture({
      "docs/scope-v3.md": "| 行为 | `test/unit/missing.test.ts` |",
      "test/unit/present.test.ts": "",
    });
    expect(findMissing(scopedFiles(root), (path) => path === "test/unit/present.test.ts")).toEqual([
      `${join(root, "docs/scope-v3.md")} → test/unit/missing.test.ts`,
    ]);
  });

  it("checks the highest scope document and every ADR, leaving older scopes alone", () => {
    const root = fixture({
      "docs/scope-v2.md": "`test/unit/gone.test.ts`",
      "docs/scope-v10.md": "`test/unit/here.test.ts`",
      "docs/adr/0016-x.md": "`test/unit/here.test.ts`",
    });
    expect(scopedFiles(root).map((path) => relative(root, path).replaceAll("\\", "/"))).toEqual([
      "docs/scope-v10.md",
      "docs/adr/0016-x.md",
    ]);
    expect(findMissing(scopedFiles(root), (path) => path === "test/unit/here.test.ts")).toEqual([]);
  });
  it("reports a repeated ADR number and accepts unique numbers", () => {
    const root = fixture({
      "docs/adr/0049-first.md": "# ADR-0049 — First\n",
      "docs/adr/0049-second.md": "# ADR-0049 — Second\n",
      "docs/adr/0050-only.md": "# ADR-0050 — Only\n",
    });
    expect(findDuplicateAdrNumbers(root)).toEqual([
      "ADR 0049: docs/adr/0049-first.md, docs/adr/0049-second.md",
    ]);
    const unique = fixture({
      "docs/adr/0049-first.md": "# ADR-0049 — First\n",
      "docs/adr/0050-second.md": "# ADR-0050 — Second\n",
    });
    expect(findDuplicateAdrNumbers(unique)).toEqual([]);
    const titleOnly = fixture({
      "docs/adr/0049-first.md": "# ADR-0049 — First\n",
      "docs/adr/notes.md": "# ADR-0049 — Title number\n",
    });
    expect(findDuplicateAdrNumbers(titleOnly)).toEqual([
      "ADR 0049: docs/adr/0049-first.md, docs/adr/notes.md",
    ]);
  });

  it("reports bilingual pairs whose ## heading counts differ", () => {
    const root = fixture({
      "docs/guide.md": "# Guide\n## One\n## Two\n",
      "docs/guide.zh-CN.md": "# 指南\n## 一\n",
      "docs/ok.md": "# OK\n## One\n",
      "docs/ok.zh-CN.md": "# 好\n## 一\n",
      "README.md": "# Readme\n## A\n",
      "README.zh-CN.md": "# 说明\n",
    });
    expect(findHeadingMismatches(root)).toEqual([
      "docs/guide.md has 2 ## headings, docs/guide.zh-CN.md has 1",
      "README.md has 1 ## headings, README.zh-CN.md has 0",
    ]);
    const balanced = fixture({
      "docs/guide.md": "# Guide\n## One\n",
      "docs/guide.zh-CN.md": "# 指南\n## 一\n",
      "README.md": "# Readme\n## A\n",
      "README.zh-CN.md": "# 说明\n## 甲\n",
    });
    expect(findHeadingMismatches(balanced)).toEqual([]);
  });
  it("reports a table row glued to prose and accepts a clean table", () => {
    const broken = fixture({
      "docs/usage.md": [
        "| Command | Purpose |",
        "| --- | --- |",
        "| `/dual-mem dream-view` | Print a transcript. |",
        "",
        "Inside the viewer, keys scroll.",
        "| `/dual-mem dream-stats` | Read the summary. |",
        "",
      ].join("\n"),
      "docs/usage.zh-CN.md": "| 命令 | 用途 |\n| --- | --- |\n| 一 | 二 |\n\n段落\n| 三 | 四 |\n",
      "README.md": "| A | B |\n| --- | --- |\n| 1 | 2 |\nProse.\n| 3 | 4 |\n",
      "docs/sub/page.md": "| A | B |\n| --- | --- |\nProse.\n| 1 | 2 |\n",
    });
    expect(findGluedTableRows(broken)).toEqual([
      "README.md:5: | 3 | 4 |",
      "docs/sub/page.md:4: | 1 | 2 |",
      "docs/usage.md:6: | `/dual-mem dream-stats` | Read the summary. |",
      "docs/usage.zh-CN.md:6: | 三 | 四 |",
    ]);
    const clean = fixture({
      "docs/clean.md": "| 命令 | 用途 |\n| --- | --- |\n| 一 | 二 |\n\n段落。\n",
      "README.md": "| A | B |\n| --- | --- |\n| 1 | 2 |\n",
      "docs/fenced.md": "```markdown\n| A | B |\n| --- | --- |\nProse.\n| 1 | 2 |\n```\n",
    });
    expect(findGluedTableRows(clean)).toEqual([]);
  });
});
