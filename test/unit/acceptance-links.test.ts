/**
 * Guards `scripts/check-acceptance-links.mjs`: the check may only fail on a citation that is
 * actually missing, and it must see the highest scope document plus each ADR.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findMissing, scopedFiles } from "../../scripts/check-acceptance-links.mjs";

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
});
