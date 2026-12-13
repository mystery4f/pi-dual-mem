/**
 * Transcript scanner: counts entry types, lists the last system entries with the sections
 * they set and removed, and fails on a file it cannot read.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const scriptPath = join(repoRoot, "scripts", "scan-system.mjs");
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function run(args: string[]): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [scriptPath, ...args], { cwd: repoRoot, encoding: "utf8" });
}

describe("transcript scanner", () => {
  it("counts entry types and lists the last system entries with set and removed sections", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-scan-"));
    roots.push(root);
    const file = join(root, "session.jsonl");
    const lines = [
      JSON.stringify({ type: "session", timestamp: "2026-12-13T10:00:00Z" }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-13T10:00:01Z",
        sections: { preamble: "x", tools: "y", "dual-mem-guidance": "rules", old: null },
      }),
      "not json",
      JSON.stringify({
        type: "message",
        message: { role: "system", content: "hello world", timestamp: "2026-12-13T10:00:02Z" },
      }),
      JSON.stringify({
        type: "custom",
        customType: "pi-dual-mem:snapshot",
        sections: { rules: "r", tools: null },
      }),
    ];
    await writeFile(file, `${lines.join("\n")}\n`, "utf8");

    const result = run([file, "2"]);

    expect(result.status).toBe(0);
    expect(String(result.stdout).trimEnd().split("\n")).toEqual([
      'entry types: {"session":1,"message":2,"custom":1}',
      "system entries: 3",
      expect.stringMatching(
        /^line=4 ts=\S+ \S+ type=message nsections=0 set=\[\] nulled=\[\] content="hello world"$/,
      ),
      expect.stringMatching(
        /^line=5 ts=\? type=custom nsections=2 set=\[rules\] nulled=\[tools\] content=none$/,
      ),
    ]);
  });

  it("fails without a file and on a file it cannot read", () => {
    expect(run([]).status).toBe(1);
    expect(run([join(repoRoot, "no-such-session.jsonl")]).status).toBe(1);
  });
});
