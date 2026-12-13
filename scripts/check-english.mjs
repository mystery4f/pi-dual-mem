#!/usr/bin/env node
/**
 * English gate: fails when a file under the given roots holds CJK text or full-width
 * punctuation. Reader-facing strings are English (AGENTS.md, "Language"); Chinese
 * reaches the repository only as test data, so `test/` is not among the default roots.
 *
 * Usage: node scripts/check-english.mjs [root ...]   default roots: src skills scripts
 * Exit codes: 0 clean, 1 violations listed, 2 a root is missing or cannot be read.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";

const DEFAULT_ROOTS = ["src", "skills", "scripts"];
const NON_ENGLISH = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/u;
const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".ico",
  ".webp",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".pdf",
  ".zip",
  ".gz",
]);
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);

async function collectFiles(root) {
  if ((await stat(root)).isFile()) return [root];
  const files = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name))
        files.push(...(await collectFiles(join(root, entry.name))));
    } else if (entry.isFile() && !BINARY_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      files.push(join(root, entry.name));
    }
  }
  return files;
}

/** `path:line: text` for every line that holds CJK text or full-width punctuation. */
async function findViolations(roots) {
  const violations = [];
  for (const root of roots) {
    for (const file of await collectFiles(root)) {
      const lines = (await readFile(file, "utf8")).split(/\r?\n/);
      lines.forEach((line, index) => {
        if (NON_ENGLISH.test(line)) violations.push(`${file}:${index + 1}: ${line.trim()}`);
      });
    }
  }
  return violations;
}

async function main() {
  const roots = process.argv.slice(2);
  const targets = roots.length > 0 ? roots : DEFAULT_ROOTS;
  const missing = [];
  for (const target of targets) {
    try {
      await stat(target);
    } catch {
      missing.push(target);
    }
  }
  if (missing.length > 0) {
    for (const target of missing) console.error(`Path not found: ${target}`);
    process.exitCode = 2;
    return;
  }

  const violations = await findViolations(targets);
  for (const violation of violations) console.log(violation);
  if (violations.length > 0) {
    console.log(
      `\n${violations.length} line(s) with CJK text or full-width punctuation. Reader-facing text must be English (AGENTS.md, "Language").`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`English check passed over ${targets.join(", ")}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
