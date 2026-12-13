#!/usr/bin/env node
/**
 * Transcript scanner: shows what a recorded pi session sent as its system prompt. Prints
 * the entry-type counts and the last system entries with the section names each one set
 * and the ones it removed, so "the model never saw section X" is settled from the record
 * instead of from reading code.
 *
 * Usage: node scripts/scan-system.mjs <session.jsonl> [last=12]
 * Exit codes: 0 scanned, 1 usage error or unreadable file.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

const [file, lastArg] = process.argv.slice(2);
const last = Number(lastArg ?? 12);
if (!file || !Number.isInteger(last) || last < 1) {
  console.error("usage: node scripts/scan-system.mjs <session.jsonl> [last=12]");
  process.exit(1);
}

const types = new Map();
const rows = [];
let systemEntries = 0;

function stamp(value) {
  const date = new Date(
    typeof value === "number" || typeof value === "string" ? value : Number.NaN,
  );
  if (Number.isNaN(date.getTime())) return "?";
  const pad = (part) => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function preview(content) {
  if (typeof content === "string") return JSON.stringify(content.slice(0, 40));
  return Array.isArray(content) ? "array" : content === undefined ? "none" : typeof content;
}

try {
  const lines = createInterface({
    input: createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  let lineNo = 0;
  for await (const line of lines) {
    lineNo += 1;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const type = String(entry.type ?? "?");
    types.set(type, (types.get(type) ?? 0) + 1);
    const message = entry.message && typeof entry.message === "object" ? entry.message : undefined;
    const systemEntry =
      type === "system" ||
      type === "system_message" ||
      message?.role === "system" ||
      "sections" in entry ||
      (message !== undefined && "sections" in message);
    if (!systemEntry) continue;
    systemEntries += 1;
    const source = message ?? entry;
    const sections = source.sections && typeof source.sections === "object" ? source.sections : {};
    const set = [];
    const nulled = [];
    for (const [name, value] of Object.entries(sections)) {
      if (value === null) nulled.push(name);
      else if (value) set.push(name);
    }
    rows.push(
      `line=${lineNo} ts=${stamp(entry.timestamp ?? message?.timestamp)} type=${type} nsections=${Object.keys(sections).length} set=[${set.join(", ")}] nulled=[${nulled.join(", ")}] content=${preview(source.content)}`,
    );
    if (rows.length > last) rows.shift();
  }
} catch (error) {
  console.error(`scan-system: cannot read ${file}: ${error.message}`);
  process.exit(1);
}

console.log(`entry types: ${JSON.stringify(Object.fromEntries(types))}`);
console.log(`system entries: ${systemEntries}`);
for (const row of rows) console.log(row);
