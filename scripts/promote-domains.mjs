#!/usr/bin/env node
/**
 * One-shot promotion of project-self entries into shared domains (v3).
 *
 * A migration leaves every entry in the domain of the project that wrote it,
 * but many facts are really about a subject area that spans repositories. This
 * script scans every self domain, lists entries whose text mentions a defined
 * domain (hyphenated names also match their spaced form), and moves exactly
 * the one entry the user names with --approve. It never decides on its own:
 * without --approve it only prints candidates and changes nothing.
 *
 * Usage: node scripts/promote-domains.mjs [--data <dir>] [--approve <number>]
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

function expandHome(input) {
  if (input === "~") return homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) return join(homedir(), input.slice(2));
  return input;
}

function agentDir() {
  const configured = process.env.PI_CODING_AGENT_DIR ?? process.env.PI_AGENT_HOME;
  return resolve(expandHome(configured ?? join(homedir(), ".pi", "agent")));
}

async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

async function settingsSection() {
  const settings = await readJson(join(agentDir(), "settings.json"));
  const section =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? settings["pi-dual-mem"]
      : undefined;
  return section && typeof section === "object" ? section : {};
}

async function resolveDataDir(override) {
  if (override !== undefined) return resolve(expandHome(override));
  const section = await settingsSection();
  if (typeof section.dataDir === "string" && section.dataDir !== "") {
    return resolve(expandHome(section.dataDir));
  }
  return join(agentDir(), "dual-mem");
}

async function definedDomains() {
  const section = await settingsSection();
  const definitions =
    section.domainDefinitions && typeof section.domainDefinitions === "object"
      ? section.domainDefinitions
      : {};
  return Object.entries(definitions)
    .filter(([name, description]) => typeof name === "string" && typeof description === "string")
    .map(([name, description]) => ({ name, description }));
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function listEntryFiles(dir) {
  try {
    const children = await readdir(dir, { withFileTypes: true });
    return children
      .filter((child) => child.isFile() && child.name.endsWith(".md"))
      .map((child) => join(dir, child.name))
      .sort();
  } catch {
    return [];
  }
}

function parseEntryFile(raw) {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n")) return undefined;
  const end = text.indexOf("\n---", 4);
  if (end === -1) return undefined;
  const frontmatter = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\n+/, "");
  const fields = {};
  for (const line of frontmatter.split("\n")) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (match === null) continue;
    const value = match[2].trim();
    fields[match[1]] = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  }
  if (typeof fields.name !== "string" || fields.name === "") return undefined;
  if (typeof fields.type !== "string" || fields.type === "") return undefined;
  return { fields, body };
}

function slugForName(name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug === "" ? "entry" : slug;
}

function composeEntryFile(fields, body) {
  const lines = ["---", `name: ${fields.name}`];
  if (fields.description !== undefined && fields.description !== "") {
    lines.push(`description: ${fields.description}`);
  }
  lines.push(`type: ${fields.type}`);
  if (fields.created !== undefined) lines.push(`created: ${fields.created}`);
  if (fields.modified !== undefined) lines.push(`modified: ${fields.modified}`);
  lines.push("---", "", body);
  return lines.join("\n");
}

/** Domain keyword forms: the name itself and its hyphen-separated spaced form. */
function keywordsFor(domain) {
  const forms = new Set([domain.toLowerCase()]);
  forms.add(domain.toLowerCase().replace(/-/g, " "));
  for (const part of domain.toLowerCase().split("-")) {
    if (part.length >= 5) forms.add(part);
  }
  return [...forms].filter((form) => form !== "");
}

async function collectCandidates(dataDir, domains) {
  const selfRoot = join(dataDir, "domains", "self");
  const candidates = [];
  if (!(await isDirectory(selfRoot))) return candidates;
  for (const project of await readdir(selfRoot, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const entriesDir = join(selfRoot, project.name, "entries");
    for (const file of await listEntryFiles(entriesDir)) {
      const parsed = parseEntryFile(await readFile(file, "utf8"));
      if (parsed === undefined) continue;
      const haystack =
        `${parsed.fields.name}\n${parsed.fields.description ?? ""}\n${parsed.body}`.toLowerCase();
      for (const domain of domains) {
        const matched = keywordsFor(domain.name).find((keyword) => haystack.includes(keyword));
        if (matched === undefined) continue;
        candidates.push({
          projectKey: project.name,
          file,
          name: parsed.fields.name,
          fields: parsed.fields,
          body: parsed.body,
          domain: domain.name,
          matched,
        });
        break;
      }
    }
  }
  return candidates;
}

async function moveCandidate(candidate, dataDir) {
  const targetDir = join(dataDir, "domains", "shared", candidate.domain, "entries");
  await mkdir(targetDir, { recursive: true });
  let target = join(targetDir, `${slugForName(candidate.name)}.md`);
  const existing = await listEntryFiles(targetDir);
  const sameName = [];
  for (const file of existing) {
    const parsed = parseEntryFile(await readFile(file, "utf8"));
    if (parsed !== undefined && parsed.fields.name.toLowerCase() === candidate.name.toLowerCase()) {
      sameName.push(basename(file));
    }
  }
  if (sameName.length > 0) {
    throw new Error(
      `domain "${candidate.domain}" already holds an entry named "${candidate.name}" (${sameName.join(", ")}); nothing was moved`,
    );
  }
  if (existing.includes(target)) {
    let attempt = 1;
    while (existing.includes(target)) {
      target = join(targetDir, `${slugForName(candidate.name)}-${attempt}.md`);
      attempt += 1;
    }
  }
  const fields = { ...candidate.fields, modified: new Date().toISOString() };
  await writeFile(target, composeEntryFile(fields, candidate.body), "utf8");
  try {
    await rm(candidate.file);
  } catch (error) {
    await rm(target, { force: true });
    throw new Error(
      `could not remove the source entry (${error.message}); the target write was rolled back`,
    );
  }
  return target;
}

function usage() {
  return [
    "Usage: node scripts/promote-domains.mjs [options]",
    "",
    "Scans every project self domain and lists entries that mention a defined domain.",
    "The default is a dry run: nothing is written. --approve moves exactly one candidate.",
    "",
    "Options:",
    "  --data <dir>        pi-dual-mem data directory (default: from pi-dual-mem config)",
    "  --approve <number>  move the candidate with this number; run again to refresh numbers",
    "  --help              show this help",
  ].join("\n");
}

function parseArgs(argv) {
  const options = { dataDir: undefined, approve: undefined, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    if (argument === "--data") {
      options.dataDir = argv[index + 1];
      index += 1;
      continue;
    }
    if (argument === "--approve") {
      options.approve = Number.parseInt(argv[index + 1] ?? "", 10);
      index += 1;
      continue;
    }
    throw new Error(`unknown argument "${argument}"`);
  }
  return options;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage());
    return;
  }
  const dataDir = await resolveDataDir(options.dataDir);
  const domains = await definedDomains();
  console.log("pi-dual-mem domain promotion");
  console.log(`Data directory: ${dataDir}`);
  if (domains.length === 0) {
    console.log(
      "No shared domain is defined; add one with dual_mem_create_domain or /dual-mem domain new.",
    );
    return;
  }
  console.log(`Defined domains: ${domains.map((domain) => domain.name).join(", ")}`);
  const candidates = await collectCandidates(dataDir, domains);
  if (candidates.length === 0) {
    console.log("No self-domain entry mentions a defined domain.");
    return;
  }
  console.log("");
  console.log("Candidates (nothing was changed):");
  candidates.forEach((candidate, index) => {
    console.log(
      `  ${index + 1}. [${candidate.domain}] ${candidate.name} — matched "${candidate.matched}" in ${candidate.file}`,
    );
  });
  if (options.approve === undefined) {
    console.log("");
    console.log(
      "Approve one with --approve <number>; numbers change after every move, so list again first.",
    );
    return;
  }
  const candidate = candidates[options.approve - 1];
  if (candidate === undefined) {
    console.error(`No candidate ${options.approve}; there are ${candidates.length}.`);
    process.exitCode = 1;
    return;
  }
  try {
    const target = await moveCandidate(candidate, dataDir);
    console.log("");
    console.log(`Moved "${candidate.name}" to domain "${candidate.domain}": ${target}`);
    console.log(`Removed: ${candidate.file}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

await main();
