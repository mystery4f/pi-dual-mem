#!/usr/bin/env node
// Stages selected hunks of one file, by pattern, without an interactive prompt.
//
// Why this exists: splitting a change into reviewable commits means staging part of a file,
// and `git add -p` needs a human at a keyboard. The hook in .githooks runs every gate against
// the staged tree, so a split has to be exact — a pattern that quietly matches the wrong hunk
// produces a commit that does not build, and the gate says so.
//
// Usage:
//   node scripts/stage-hunks.mjs <path> <regex> [--list]
//
// The regex is tested against the whole hunk, header line included, so `@@ -162,2` selects by
// position and `E_CAPACITY` selects by content. `--list` prints the hunks and what matched,
// staging nothing.

import { execFileSync } from "node:child_process";

const [path, pattern, ...flags] = process.argv.slice(2);
if (!path || !pattern) {
  console.error("usage: node scripts/stage-hunks.mjs <path> <regex> [--list]");
  process.exit(1);
}

const git = (args, options = {}) => execFileSync("git", args, { encoding: "utf8", ...options });

const diff = git(["diff", "-U1", "--", path]);
if (!diff.trim()) {
  console.error(`no unstaged changes in ${path}`);
  process.exit(1);
}

const start = diff.indexOf("\n@@ ");
const header = start === -1 ? diff : diff.slice(0, start + 1);
const hunks = diff.slice(start + 1).match(/^@@ [\s\S]*?(?=^@@ |(?![\s\S]))/gm) ?? [];

const matcher = new RegExp(pattern);
const selected = hunks.filter((hunk) => matcher.test(hunk));
if (selected.length === 0) {
  console.error(`pattern "${pattern}" matched none of ${hunks.length} hunks in ${path}`);
  process.exit(1);
}

hunks.forEach((hunk, index) => {
  const label = hunk.slice(0, hunk.indexOf("\n"));
  console.error(
    `${matcher.test(hunk) ? "stage" : "keep "} ${String(index + 1).padStart(2)} ${label}`,
  );
});
console.error(`${path}: ${selected.length}/${hunks.length} hunks`);

if (flags.includes("--list")) process.exit(0);

git(["apply", "--cached", "--recount", "-"], { input: header + selected.join("") });
