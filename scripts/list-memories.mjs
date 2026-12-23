#!/usr/bin/env node
/**
 * List pi-dual-mem stores without building the extension.
 *
 * Run from a clean checkout:
 *   node scripts/list-memories.mjs
 *
 * With PI_CODING_AGENT_DIR set, the script reads that profile; otherwise it
 * uses ~/.pi/agent. The dataDir key in pi-dual-mem.json and ~ expansion are
 * matched to src/config.ts. v3 layout: one entry file per memory under
 * `<store>/entries/`; legacy MEMORY.md lines are reported, never parsed.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const agentDir = expandHome(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"));
const settings = readSettings(join(agentDir, "pi-dual-mem.json"));
const section = isRecord(settings) ? settings : {};
const dataDir = resolve(expandHome(section.dataDir ?? join(agentDir, "dual-mem")));
const stores = [
  { label: "Profile library", dir: join(dataDir, "profile", "entries") },
  { label: "Global memory", dir: join(dataDir, "global", "entries") },
];
for (const [label, base] of [
  ["Self domain", join(dataDir, "domains", "self")],
  ["Shared domain", join(dataDir, "domains", "shared")],
]) {
  if (!existsSync(base)) continue;
  const names = readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of names)
    stores.push({ label: `${label} (${name})`, dir: join(base, name, "entries") });
}
for (const store of stores) printStore(store.label, store.dir);
function printStore(label, entriesDir) {
  if (!existsSync(entriesDir)) {
    console.log(`${label}: ${entriesDir} (missing)`);
    return;
  }
  const files = readdirSync(entriesDir)
    .filter((name) => name.endsWith(".md") && !name.endsWith(".md.bak"))
    .sort();
  const entries = [];
  let invalid = 0;
  for (const name of files) {
    const parsed = parseEntry(readFileSync(join(entriesDir, name), "utf8"));
    if (parsed === undefined) invalid += 1;
    else entries.push(parsed);
  }
  console.log(
    `${label}: ${entriesDir} (${entries.length} entries${invalid > 0 ? `, ${invalid} invalid files` : ""})`,
  );
  for (const entry of entries)
    console.log(`  - [${entry.type}] ${entry.name} — ${entry.description}`);
}
/** Frontmatter `name`/`type`/`description` plus the first body line, or undefined. */
function parseEntry(text) {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n?/g, "\n"));
  if (match === null) return undefined;
  const fields = {};
  for (const line of (match[1] ?? "").split("\n")) {
    const pair = /^([a-zA-Z]+):\s?(.*)$/.exec(line);
    if (pair !== null) fields[pair[1] ?? ""] = pair[2] ?? "";
  }
  const name = fields.name;
  const type = fields.type;
  if (name === undefined || name === "" || type === undefined) return undefined;
  const body = (match[2] ?? "").trim();
  const described = typeof fields.description === "string" ? fields.description.trim() : "";
  const description = described !== "" ? described : (body.split("\n")[0] ?? "");
  return { name, type, description };
}
function readSettings(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return undefined;
  }
}
function expandHome(path) {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
