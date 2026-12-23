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
import { basename, dirname, join, relative } from "node:path";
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

const ADR_FILE_NUMBER = /^(\d{4})(?:-|\.)/;
const ADR_TITLE_NUMBER = /^#\s+ADR[-\s]?(\d{4})\b/m;
const H2_LINE = /^## /gm;

function displayPath(root, file) {
  return relative(root, file).replaceAll("\\", "/");
}

function adrNumber(file, text) {
  const fromName = ADR_FILE_NUMBER.exec(basename(file));
  if (fromName) return fromName[1];
  const fromTitle = ADR_TITLE_NUMBER.exec(text);
  return fromTitle ? fromTitle[1] : undefined;
}

export function findDuplicateAdrNumbers(root) {
  const adrDir = join(root, "docs", "adr");
  if (!existsSync(adrDir)) return [];
  const byNumber = new Map();
  for (const name of readdirSync(adrDir).sort()) {
    if (!name.endsWith(".md")) continue;
    const file = join(adrDir, name);
    const number = adrNumber(file, readFileSync(file, "utf8"));
    if (!number) continue;
    const files = byNumber.get(number) ?? [];
    files.push(displayPath(root, file));
    byNumber.set(number, files);
  }
  return [...byNumber]
    .filter(([, files]) => files.length > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([number, files]) => `ADR ${number}: ${files.join(", ")}`);
}

function countH2(file) {
  return (readFileSync(file, "utf8").match(H2_LINE) ?? []).length;
}

export function findHeadingMismatches(root) {
  const pairs = [];
  const docsDir = join(root, "docs");
  if (existsSync(docsDir)) {
    for (const name of readdirSync(docsDir).sort()) {
      if (!name.endsWith(".md") || name.endsWith(".zh-CN.md")) continue;
      const zhName = `${name.slice(0, -".md".length)}.zh-CN.md`;
      if (!existsSync(join(docsDir, zhName))) continue;
      pairs.push([join(docsDir, name), join(docsDir, zhName)]);
    }
  }
  const readme = join(root, "README.md");
  const readmeZh = join(root, "README.zh-CN.md");
  if (existsSync(readme) && existsSync(readmeZh)) pairs.push([readme, readmeZh]);

  const mismatches = [];
  for (const [en, zh] of pairs) {
    const enCount = countH2(en);
    const zhCount = countH2(zh);
    if (enCount !== zhCount)
      mismatches.push(
        `${displayPath(root, en)} has ${enCount} ## headings, ${displayPath(root, zh)} has ${zhCount}`,
      );
  }
  return mismatches;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = scopedFiles(root);
  const missing = findMissing(files, (path) => existsSync(join(root, path)));
  const duplicateAdrs = findDuplicateAdrNumbers(root);
  const headingMismatches = findHeadingMismatches(root);
  let failed = false;
  if (missing.length > 0) {
    console.error("Acceptance tables cite test files that do not exist:");
    for (const line of missing) console.error(`  ${line}`);
    failed = true;
  }
  if (duplicateAdrs.length > 0) {
    console.error("ADR numbers are repeated:");
    for (const line of duplicateAdrs) console.error(`  ${line}`);
    failed = true;
  }
  if (headingMismatches.length > 0) {
    console.error("Bilingual documents differ in their count of ## headings:");
    for (const line of headingMismatches) console.error(`  ${line}`);
    failed = true;
  }
  if (failed) process.exit(1);
  console.log(
    `Acceptance links checked: ${files.length} file(s); ADR numbers are unique and bilingual heading counts match.`,
  );
}
