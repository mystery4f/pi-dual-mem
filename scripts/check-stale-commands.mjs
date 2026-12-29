#!/usr/bin/env node
// Fails when active source, skills, docs, or eval fixtures cite removed shell
// subcommands (`confirm`/`reject`) or the removed bare pre-nightly command.
//
// Why this exists: the subcommands were removed in favor of the `/dual-mem pending`
// panel, but old citations lingered in user-facing hints, docs and replay fixtures.
// A replay fixture failed at runtime; strings and documentation had no mechanical guard.
//
// Scope: active files. ADRs, older scope documents, v1 tool notes, and historical
// review/handoff/plan notes are frozen records and keep their original wording; the
// highest scope document remains checked as the current specification.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const FORBIDDEN = [
  /(?:^|[^A-Za-z0-9_-])dual-mem\s+(?:confirm|reject)\b/,
  /\b(?:confirm|reject)\s+pending-\d+\b/,
  /(?:^|[^A-Za-z0-9_-])dream-[r]un(?![-_\w]|(?:\.test)?\.[cm]?[jt]s\b)/,
];
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".mts",
  ".mjs",
  ".js",
  ".json",
  ".jsonl",
  ".md",
  ".yml",
  ".yaml",
]);
const ACTIVE_ROOTS = [
  "src",
  "skills",
  "scripts",
  "docs",
  "eval",
  "README.md",
  "README.zh-CN.md",
  "GLOSSARY.md",
  "AGENTS.md",
];
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".llm-wiki",
  ".pi",
  ".tmp",
  ".vitest",
  "test",
  "dist",
  "coverage",
]);
const HISTORICAL_DOC = [
  /^docs\/adr\//,
  /^docs\/tools-v\d+\.md$/,
  /^docs\/(?:review-|handoff-|plan-).*\.md$/,
];
const SCOPE_FILE = /^scope-v(\d+(?:\.\d+)?)\.md$/;

function normalize(path) {
  return path.split(sep).join("/");
}

function compareVersions(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function currentScopeFile(root) {
  const docs = join(root, "docs");
  if (!existsSync(docs)) return undefined;
  let current;
  let currentVersion;
  for (const name of readdirSync(docs)) {
    const match = SCOPE_FILE.exec(name);
    if (match === null) continue;
    if (currentVersion === undefined || compareVersions(match[1], currentVersion) > 0) {
      current = `docs/${name}`;
      currentVersion = match[1];
    }
  }
  return current;
}

function isHistoricalDoc(relPath, currentScope) {
  if (HISTORICAL_DOC.some((pattern) => pattern.test(relPath))) return true;
  if (relPath.startsWith("docs/") && SCOPE_FILE.test(relPath.slice("docs/".length))) {
    return relPath !== currentScope;
  }
  return false;
}

function collectFiles(root, path, currentScope, files) {
  const stats = statSync(path);
  if (stats.isDirectory()) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.isDirectory() && SKIPPED_DIRECTORIES.has(entry.name)) continue;
      collectFiles(root, join(path, entry.name), currentScope, files);
    }
    return;
  }
  if (!stats.isFile()) return;
  const relPath = normalize(relative(root, path));
  if (isHistoricalDoc(relPath, currentScope)) return;
  if (!TEXT_EXTENSIONS.has(extname(path).toLowerCase())) return;
  files.push(path);
}

export function scopedFiles(root) {
  const files = [];
  const currentScope = currentScopeFile(root);
  for (const entry of ACTIVE_ROOTS) {
    const path = join(root, entry);
    if (existsSync(path)) collectFiles(root, path, currentScope, files);
  }
  return files.sort();
}

export function findViolations(files, read = (path) => readFileSync(path, "utf8")) {
  const violations = [];
  for (const file of files) {
    const lines = read(file).split(/\r?\n/);
    lines.forEach((line, index) => {
      if (FORBIDDEN.some((pattern) => pattern.test(line))) {
        violations.push(`${file}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = scopedFiles(root);
  const violations = findViolations(files);
  if (violations.length > 0) {
    console.error("Active files cite removed confirm/reject shell subcommands:");
    for (const violation of violations) console.error(`  ${violation}`);
    process.exit(1);
  }
  console.log(`Stale command check passed over ${files.length} file(s).`);
}
