/**
 * Guards `scripts/check-stale-commands.mjs`: removed subcommands are rejected in active
 * surfaces while frozen history keeps its original wording.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findViolations, scopedFiles } from "../../scripts/check-stale-commands.mjs";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "stale-commands-"));
  roots.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

describe("stale command check", () => {
  it("reports removed subcommands in active sources and fixtures", () => {
    const root = fixture({
      "src/hint.ts": 'notify("Run /dual-mem confirm <id>")',
      "eval/curation/replay.json": '{ "type": "command", "args": "confirm pending-1" }',
    });
    const violations = findViolations(scopedFiles(root));
    expect(violations).toHaveLength(2);
    expect(
      violations.some(
        (line) =>
          line.includes(join("eval", "curation", "replay.json")) &&
          line.includes("confirm pending-1"),
      ),
    ).toBe(true);
    expect(
      violations.some(
        (line) => line.includes(join("src", "hint.ts")) && line.includes("/dual-mem confirm"),
      ),
    ).toBe(true);
  });

  it("skips frozen history but checks the highest scope document", () => {
    const root = fixture({
      "docs/adr/0009-write-safety.md": "/dual-mem confirm <id>",
      "docs/scope-v2.md": "/dual-mem reject <id>",
      "docs/tools-v1.md": "/dual-mem confirm <id>",
      "docs/scope-v10.md": "/dual-mem confirm <id>",
    });
    const violations = findViolations(scopedFiles(root));
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(join("docs", "scope-v10.md"));
  });

  it("flags removed dream-run citations while allowing the runtime module path", () => {
    const root = fixture({
      "skills/hint.md": "Run `/dual-mem dream-run` to start a dream.",
      "src/consumer.ts": 'import { runDream } from "./dream-run.js";',
    });
    const violations = findViolations(scopedFiles(root));
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(join("skills", "hint.md"));
    expect(violations[0]).toContain("dream-run");
  });
});
