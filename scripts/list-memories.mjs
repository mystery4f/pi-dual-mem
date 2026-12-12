#!/usr/bin/env node
/**
 * List pi-dual-mem stores without building the extension.
 *
 * Run from a clean checkout:
 *   node scripts/list-memories.mjs
 *
 * With PI_CODING_AGENT_DIR set, the script reads that profile; otherwise it
 * uses ~/.pi/agent. The pi-dual-mem.dataDir setting and ~ expansion are
 * matched to src/config.ts.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const agentDir = expandHome(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"));
const settings = readSettings(join(agentDir, "settings.json"));
const section = isRecord(settings?.["pi-dual-mem"]) ? settings["pi-dual-mem"] : {};
const dataDir = resolve(expandHome(section.dataDir ?? join(agentDir, "dual-mem")));

const stores = [{ label: "Global memory", path: join(dataDir, "global", "MEMORY.md") }];
const projectsDir = join(dataDir, "projects");
if (existsSync(projectsDir)) {
  for (const name of readdirSync(projectsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()) {
    stores.push({
      label: `Project memory (${name})`,
      path: join(projectsDir, name, "MEMORY.md"),
    });
  }
}

for (const store of stores) {
  printStore(store.label, store.path);
}

function printStore(label, filePath) {
  if (!existsSync(filePath)) {
    console.log(`${label}: ${filePath} (missing)`);
    return;
  }
  const lines = readFileSync(filePath, "utf8").replace(/\r\n?/g, "\n").split("\n");
  const entries = [];
  let invalid = 0;
  for (const line of lines) {
    if (line.trim() === "") continue;
    const match = /^- \[([^\]]+)\] (.*)$/.exec(line);
    if (match === null || (match[2] ?? "").trim() === "") {
      invalid += 1;
      continue;
    }
    entries.push({ category: match[1] ?? "", content: match[2] ?? "" });
  }
  console.log(
    `${label}: ${filePath} (${entries.length} entries${invalid > 0 ? `, ${invalid} invalid lines` : ""})`,
  );
  for (const entry of entries) {
    console.log(`  - [${entry.category}] ${entry.content}`);
  }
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

// The project key is not resolved for listing: every existing project store
// is printed, including stores created by other checkouts on this machine.
