#!/usr/bin/env node
// Fails when a current spec cites a test file that does not exist.
//
// Why this exists: docs/scope-v3.md's acceptance table points each behaviour at the test that
// proves it, and four of those pointers went stale when tests were renamed or moved — the table
// still said `test/unit/store.test.ts` after the store was split, so a reader checking coverage
// chased a file that had not existed for weeks. A pointer nobody verifies is worse than none.
//
// Scope: the highest `docs/scope-v<N>.md` plus every `docs/adr/*.md`. Earlier scope documents
// are frozen history and are left alone.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TEST_PATH = /\btest\/[A-Za-z0-9_./-]+\.ts\b/g;

export function scopedFiles(root) {
  const docs = join(root, "docs");
  const scopes = readdirSync(docs)
    .map((name) => /^scope-v(\d+)\.md$/.exec(name))
    .filter(Boolean)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  const files = scopes.length > 0 ? [join(docs, scopes[0][0])] : [];
  const adrDir = join(docs, "adr");
  if (existsSync(adrDir)) {
    for (const name of readdirSync(adrDir))
      if (name.endsWith(".md")) files.push(join(adrDir, name));
  }
  return files;
}

export function findMissing(files, exists = existsSync) {
  const missing = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const [path] of text.matchAll(TEST_PATH)) {
      if (!exists(path)) missing.push(`${file} → ${path}`);
    }
  }
  return missing;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = scopedFiles(root);
  const missing = findMissing(files, (path) => existsSync(join(root, path)));
  if (missing.length > 0) {
    console.error("Acceptance tables cite test files that do not exist:");
    for (const line of missing) console.error(`  ${line}`);
    process.exit(1);
  }
  console.log(`Acceptance links checked: ${files.length} file(s), every cited test exists.`);
}
