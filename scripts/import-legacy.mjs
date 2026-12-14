#!/usr/bin/env node
/**
 * One-shot migration from the two legacy memory plugins into pi-dual-mem files.
 *
 * Reads copies only; never writes to the source directories. Default is a dry
 * run. Pass --write to create entry files. The destination is the v3 entry-file
 * layout (`global/entries/` and `domains/self/<project>/entries/`), the same
 * format the extension writes, so a second run skips duplicates by type+body.
 *
 * Supported sources:
 *   @amaster.ai/pi-memory  MEMORY.md / USER.md, entries separated by §
 *   @yandy0725/pi-memory   <root>/git|local/<project>/*.md with YAML frontmatter
 *
 * --projects-only leaves the global store alone. --show <project> prints one
 * legacy project store in full. A legacy project is stored under the
 * directory the extension itself resolves for that project; the report names
 * that directory next to every project, and test/integration/legacy-import.test.ts
 * keeps this script's encoder equal to encodeProjectKey in src/project-key.ts.
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

const VALID_CATEGORIES = new Set([
  "preference",
  "architecture",
  "decision",
  "convention",
  "gotcha",
  "workflow",
]);
const YANDY_TYPE_CATEGORIES = new Map([
  ["user", "preference"],
  ["feedback", "preference"],
  ["project", "architecture"],
  ["reference", "architecture"],
]);
const DEFAULT_AMASTER_CATEGORY = "architecture";
let entryBodyLimit = 4_000;
const _LOCK_WAIT_MS = 2_000;
const _LOCK_STALE_MS = 10_000;

function usage() {
  return [
    "Usage: node scripts/import-legacy.mjs [options]",
    "",
    "Options:",
    "  --amaster <dir>             @amaster.ai/pi-memory directory (default: <agentDir>/memories)",
    "  --yandy <dir>               @yandy0725/pi-memory data root (default: platform data dir)",
    "  --to <dir>                  pi-dual-mem data directory (default: from pi-dual-mem config)",
    "  --amaster-category <name>   category for old MEMORY.md entries (default: architecture)",
    "  --write                     apply the imports (default: dry run)",
    "  --projects-only             import project stores only; the global store is left alone",
    "  --show <project>            print every entry of one legacy project store, then exit",
    "  --help                      show this help",
    "",
    `Categories: ${[...VALID_CATEGORIES].join(", ")}`,
  ].join("\n");
}

function parseArgs(argv) {
  const options = {
    write: false,
    help: false,
    projectsOnly: false,
    show: undefined,
    amasterDir: undefined,
    yandyDir: undefined,
    dataDir: undefined,
    amasterCategory: DEFAULT_AMASTER_CATEGORY,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--write") {
      options.write = true;
      continue;
    }
    if (argument === "--projects-only") {
      options.projectsOnly = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    const match = /^--([^=]+)(?:=(.*))?$/.exec(argument);
    if (!match) throw new Error(`Unknown argument: ${argument}`);
    const [, flag, inlineValue] = match;
    const value = inlineValue ?? argv[++index];
    if (value === undefined) throw new Error(`Missing value for --${flag}`);
    if (flag === "amaster") options.amasterDir = value;
    else if (flag === "yandy") options.yandyDir = value;
    else if (flag === "to") options.dataDir = value;
    else if (flag === "amaster-category") options.amasterCategory = value;
    else if (flag === "show") options.show = value;
    else throw new Error(`Unknown option: --${flag}`);
  }
  if (!VALID_CATEGORIES.has(options.amasterCategory)) {
    throw new Error(
      `Invalid --amaster-category "${options.amasterCategory}"; use one of: ${[...VALID_CATEGORIES].join(", ")}`,
    );
  }
  return options;
}

function expandHome(input) {
  if (input === "~") return homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) return join(homedir(), input.slice(2));
  return input;
}

function agentDir() {
  const configured = process.env.PI_CODING_AGENT_DIR ?? process.env.PI_AGENT_HOME;
  return resolve(expandHome(configured ?? join(homedir(), ".pi", "agent")));
}

function defaultYandyDir() {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    return join(localAppData, "simple-memory");
  }
  const xdgDataHome = process.env.XDG_DATA_HOME;
  const dataHome =
    xdgDataHome && isAbsolute(xdgDataHome) ? xdgDataHome : join(homedir(), ".local", "share");
  return join(dataHome, "simple-memory");
}

async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

async function resolveDestination(options) {
  if (options.dataDir) return resolve(expandHome(options.dataDir));
  const settings = await readJson(join(agentDir(), "settings.json"));
  const config =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? settings["pi-dual-mem"]
      : undefined;
  if (config && typeof config === "object" && typeof config.dataDir === "string") {
    return resolve(expandHome(config.dataDir));
  }
  return join(agentDir(), "dual-mem");
}

async function readLimits() {
  const settings = await readJson(join(agentDir(), "settings.json"));
  const config =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? settings["pi-dual-mem"]
      : undefined;
  const positiveInteger = (value, fallback) =>
    typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
  return {
    entryBodyLimit: positiveInteger(config?.entryBodyCharLimit, 4_000),
  };
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Read UTF-8 text, normalize CRLF/CR and strip a BOM; null means missing. */
async function readTextFile(filePath) {
  let buffer;
  try {
    buffer = await readFile(filePath);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return null;
    throw error;
  }
  const isUtf16 =
    (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) ||
    (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff);
  if (isUtf16) throw new Error(`UTF-16 file is not supported: ${filePath}`);
  return buffer
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

function foldToSingleLine(text) {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, " ").trim();
}

function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('\\"', '"');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed;
}

function parseFrontmatter(text) {
  if (!text.startsWith("---\n")) return { meta: {}, body: text };
  const closing = /\n---(?:\n|$)/.exec(text.slice(4));
  if (!closing) return { meta: {}, body: text };
  const end = 4 + closing.index;
  const meta = {};
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (match) meta[match[1]] = unquote(match[2]);
  }
  return { meta, body: text.slice(end + closing[0].length).trim() };
}

function makeEntry({ source, sourceLabel, scope, project, category, content, unclassified }) {
  const folded = foldToSingleLine(content);
  return {
    source,
    sourceLabel,
    scope,
    project,
    category,
    content: folded,
    unclassified,
    overLimit: folded.length > entryBodyLimit,
    overLimitReason:
      folded.length > entryBodyLimit
        ? `entry is ${folded.length} characters; limit is ${entryBodyLimit}`
        : undefined,
  };
}

async function collectAmaster(dir, category) {
  const report = { dir, files: [], errors: [] };
  const entries = [];
  if (!(await isDirectory(dir))) {
    report.errors.push(`Amaster directory not found: ${dir}`);
    return { entries, report };
  }
  for (const [fileName, fileCategory, unclassified] of [
    ["MEMORY.md", category, true],
    ["USER.md", "preference", false],
  ]) {
    const filePath = join(dir, fileName);
    const text = await readTextFile(filePath);
    if (text === null) {
      report.files.push({ fileName, count: 0, missing: true });
      continue;
    }
    const chunks = text.split(/\n§\n/);
    let count = 0;
    for (let index = 0; index < chunks.length; index += 1) {
      const content = chunks[index].trim();
      if (content.length === 0) continue;
      count += 1;
      entries.push(
        makeEntry({
          source: "amaster",
          sourceLabel: `amaster:${fileName} #${index + 1}`,
          scope: "global",
          project: undefined,
          category: fileCategory,
          content,
          unclassified,
        }),
      );
    }
    report.files.push({ fileName, count, missing: false });
  }
  return { entries, report };
}

async function findYandyProjects(root) {
  if (!(await isDirectory(root))) return [];
  if (await isFile(join(root, "MEMORY.md"))) {
    return [{ name: basename(root), dir: root, kind: undefined }];
  }
  const projects = [];
  for (const kind of ["git", "local"]) {
    const kindDir = join(root, kind);
    if (!(await isDirectory(kindDir))) continue;
    for (const child of await readdir(kindDir, { withFileTypes: true })) {
      if (!child.isDirectory()) continue;
      const projectDir = join(kindDir, child.name);
      if (await isFile(join(projectDir, "MEMORY.md"))) {
        projects.push({ name: child.name, dir: projectDir, kind });
      }
    }
  }
  if (projects.length > 0)
    return projects.sort((left, right) => left.name.localeCompare(right.name));
  for (const child of await readdir(root, { withFileTypes: true })) {
    if (!child.isDirectory()) continue;
    const projectDir = join(root, child.name);
    if (await isFile(join(projectDir, "MEMORY.md"))) {
      projects.push({ name: child.name, dir: projectDir, kind: undefined });
    }
  }
  return projects.sort((left, right) => left.name.localeCompare(right.name));
}

/** Legacy names join the key's segments with `__` and escape unsafe characters as `_xx`. */
const LEGACY_ESCAPE = /_([0-9a-f]{2})/g;
/** Legacy stores cut a name over 120 bytes down to 100 bytes plus `__` and an 8-digit hash. */
const LEGACY_TRUNCATED = /__[0-9a-f]{8}$/;

/**
 * Where the extension keeps this legacy project's store. A legacy directory
 * name is the project key with separators doubled and unsafe characters
 * escaped, so the key is restored and encoded the way src/project-key.ts does
 * it. A name the key cannot be restored from yields a warning and no directory.
 */
function legacyProjectTarget(project) {
  if (project.kind === undefined) {
    return {
      dirName: project.name,
      warning: `Cannot tell whether ${project.name} is a git or a local project; it is stored under its legacy name`,
    };
  }
  if (LEGACY_TRUNCATED.test(project.name) && Buffer.byteLength(project.name, "utf8") > 100) {
    return {
      warning: `Cannot restore the project key of the truncated legacy name ${project.name}; migrate it from a pi session in that project`,
    };
  }
  const keyPath = project.name
    .split("__")
    .map((segment) =>
      segment.replace(LEGACY_ESCAPE, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))),
    )
    .join("/");
  return { dirName: encodeProjectKey(project.kind === "local" ? `local/${keyPath}` : keyPath) };
}

/** Mirrors encodeProjectKey in src/project-key.ts; the integration test keeps them equal. */
function encodeProjectKey(key, platform = process.platform) {
  let encoded = key.replace(/[\\/]/g, "__");
  encoded = Array.from(encoded, (char) =>
    char.charCodeAt(0) < 32 || '<>:"|?*'.includes(char) ? "_" : char,
  ).join("");
  encoded = encoded.replace(/[. ]+$/g, "");
  if (platform === "win32" && /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(encoded)) {
    encoded = `_${encoded}`;
  }
  if (encoded === "") encoded = "_";
  if (Buffer.byteLength(encoded, "utf8") > 200) {
    encoded = `${truncateUtf8(encoded, 191)}-${createHash("sha256").update(key).digest("hex").slice(0, 8)}`;
  }
  return encoded;
}

function truncateUtf8(value, maxBytes) {
  let bytes = 0;
  let result = "";
  for (const char of value) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (bytes + charBytes > maxBytes) break;
    result += char;
    bytes += charBytes;
  }
  return result;
}

/** Print every entry of one legacy project store in full, for reading. */
async function showProject(project) {
  console.log(`# ${project.name} (${project.dir})`);
  for (const child of await readdir(project.dir, { withFileTypes: true })) {
    if (!child.isFile() || !child.name.endsWith(".md") || child.name === "MEMORY.md") continue;
    const text = await readTextFile(join(project.dir, child.name));
    if (text === null) continue;
    const { meta, body } = parseFrontmatter(text);
    console.log("");
    console.log(`## ${child.name}`);
    console.log(
      `type=${meta.type ?? "?"} created=${meta.created ?? "?"} modified=${meta.modified ?? "?"}`,
    );
    if (meta.description) console.log(`description: ${meta.description}`);
    console.log(body);
  }
}

async function collectYandy(root) {
  const report = { dir: root, projects: [], errors: [] };
  const entries = [];
  if (!(await isDirectory(root))) {
    report.errors.push(`Yandy directory not found: ${root}`);
    return { entries, report };
  }
  const projects = await findYandyProjects(root);
  for (const project of projects) {
    const target = legacyProjectTarget(project);
    if (target.warning !== undefined) report.errors.push(target.warning);
    const record = { name: project.name, dir: project.dir, count: 0, dirName: target.dirName };
    report.projects.push(record);
    if (target.dirName === undefined) continue;
    let count = 0;
    for (const child of await readdir(project.dir, { withFileTypes: true })) {
      if (!child.isFile() || !child.name.endsWith(".md") || child.name === "MEMORY.md") continue;
      const filePath = join(project.dir, child.name);
      const text = await readTextFile(filePath);
      if (text === null) continue;
      const { meta, body } = parseFrontmatter(text);
      const name = typeof meta.name === "string" ? meta.name : "";
      const description = typeof meta.description === "string" ? meta.description : "";
      const type = typeof meta.type === "string" ? meta.type : "feedback";
      const content = body || description || name;
      if (!content) {
        report.errors.push(`Skipping ${filePath}: no body, description or name`);
        continue;
      }
      count += 1;
      entries.push(
        makeEntry({
          source: "yandy",
          sourceLabel: `yandy:${project.name}/${child.name}`,
          scope: "project",
          project: target.dirName,
          category: YANDY_TYPE_CATEGORIES.get(type),
          content,
          unclassified: !YANDY_TYPE_CATEGORIES.has(type),
        }),
      );
    }
    record.count = count;
  }
  return { entries, report };
}

/** Sentence breaks used by this memory style, written as escapes (check:english gate). */
const SENTENCE_BREAKS = "\u3002\uff01\uff1f\uff1b\uff1a\u2014!?;";

/** First sentence of a fact, truncated for the entry name (v3 entry-name limit 120). */
function firstSentence(text, limit = 120) {
  const compact = text.replace(/\s+/g, " ").trim();
  let breakAt = -1;
  for (let index = 0; index < compact.length; index += 1) {
    const char = compact[index];
    if (char !== undefined && SENTENCE_BREAKS.includes(char)) {
      breakAt = index;
      break;
    }
  }
  const sentence = breakAt === -1 ? compact : compact.slice(0, breakAt + 1);
  if (sentence.length <= limit) return sentence;
  return `${sentence.slice(0, limit - 1).trimEnd()}\u2026`;
}

function slugForName(name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug === "" ? "entry" : slug;
}

/** v3 layout: global entries and each project's own domain live in `entries/` directories. */
function targetDirFor(entry, dataDir) {
  if (entry.scope === "global") return join(dataDir, "global", "entries");
  const projectName = basename(entry.project ?? "");
  if (!projectName || projectName === "." || projectName === "..") {
    throw new Error(`Unsafe project name: ${entry.project}`);
  }
  return join(dataDir, "domains", "self", projectName, "entries");
}

function parseEntryFile(raw) {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n")) return undefined;
  const end = text.indexOf("\n---", 4);
  if (end === -1) return undefined;
  const fields = {};
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (match === null) continue;
    const value = match[2].trim();
    fields[match[1]] = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  }
  if (typeof fields.name !== "string" || fields.name === "") return undefined;
  if (typeof fields.type !== "string" || fields.type === "") return undefined;
  return { fields, body: text.slice(end + 4).replace(/^\n+/, "") };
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

function composeEntryFile({ name, type, body }) {
  return `${["---", `name: ${name}`, `type: ${type}`, "---", "", body].join("\n")}\n`;
}

function entryKey(type, body) {
  return `${type}\u0000${body}`;
}

/** Write one entry file, suffixing the slug until the name is free; never overwrites. */
async function writeEntryFile(dir, name, type, body) {
  await mkdir(dir, { recursive: true });
  const base = slugForName(name);
  let file = join(dir, `${base}.md`);
  let attempt = 1;
  for (;;) {
    try {
      await writeFile(file, composeEntryFile({ name, type, body }), {
        encoding: "utf8",
        flag: "wx",
      });
      return file;
    } catch (error) {
      if (!error || typeof error !== "object" || error.code !== "EEXIST") throw error;
      file = join(dir, `${base}-${attempt}.md`);
      attempt += 1;
    }
  }
}

async function planImports(entries, dataDir, write) {
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.category || entry.overLimit) continue;
    const dir = targetDirFor(entry, dataDir);
    const group = groups.get(dir) ?? { dir, scope: entry.scope, entries: [] };
    group.entries.push(entry);
    groups.set(dir, group);
  }
  const targetReports = [];
  let imported = 0;
  let duplicates = 0;
  for (const group of groups.values()) {
    const existingKeys = new Set();
    const existingFiles = await listEntryFiles(group.dir);
    for (const file of existingFiles) {
      const parsed = parseEntryFile(await readFile(file, "utf8"));
      if (parsed !== undefined) existingKeys.add(entryKey(parsed.fields.type, parsed.body.trim()));
    }
    const accepted = [];
    for (const entry of group.entries) {
      const key = entryKey(entry.category, entry.content.trim());
      if (existingKeys.has(key)) {
        duplicates += 1;
        continue;
      }
      accepted.push(entry);
      existingKeys.add(key);
      imported += 1;
    }
    if (write) {
      for (const entry of accepted) {
        await writeEntryFile(
          group.dir,
          firstSentence(entry.content),
          entry.category,
          entry.content,
        );
      }
    }
    targetReports.push({
      dir: group.dir,
      scope: group.scope,
      imported: accepted.length,
      duplicateCount: group.entries.length - accepted.length,
      existingCount: existingFiles.length,
    });
  }
  return { targetReports, imported, duplicates };
}
function printEntry(entry) {
  const preview = entry.content.length > 100 ? `${entry.content.slice(0, 100)}...` : entry.content;
  console.log(`  - ${entry.sourceLabel}: ${preview}`);
}

function printReport({ entries, amasterReport, yandyReport }, result, options, destination) {
  console.log("pi-dual-mem legacy import");
  console.log(
    options.write
      ? "Mode: WRITE - changes written to disk"
      : "Mode: DRY RUN - no files written (pass --write to apply)",
  );
  console.log(`Destination: ${destination}`);
  console.log("");
  console.log("Sources:");
  console.log(
    `  Amaster: ${amasterReport.skipped ? "skipped (--projects-only)" : amasterReport.dir}`,
  );
  for (const file of amasterReport.files) {
    console.log(`    ${file.fileName}: ${file.missing ? "missing" : `${file.count} entries`}`);
  }
  console.log(`  Yandy: ${yandyReport.dir}`);
  for (const project of yandyReport.projects) {
    console.log(
      `    ${project.name}: ${project.count} entries${project.dirName === undefined ? "" : ` -> domains/self/${project.dirName}`}`,
    );
  }
  console.log("");
  console.log(`Entries found: ${entries.length}`);
  console.log(options.write ? `Imported: ${result.imported}` : `Would import: ${result.imported}`);
  console.log(`Duplicates skipped: ${result.duplicates}`);
  console.log("");
  console.log("Targets:");
  for (const target of result.targetReports) {
    console.log(
      `  - ${target.dir}: ${target.imported} imported, ${target.duplicateCount} duplicates (existing ${target.existingCount} entry files)`,
    );
  }
  if (result.targetReports.length === 0) console.log("  (none)");
  console.log("");
  const unclassified = entries.filter((entry) => entry.unclassified);
  console.log(`Unclassified entries: ${unclassified.length}`);
  for (const entry of unclassified) printEntry(entry);
  if (unclassified.length === 0) console.log("  (none)");
  console.log("");
  const overLimit = entries.filter((entry) => entry.overLimit);
  console.log(`Over limit entries: ${overLimit.length}`);
  for (const entry of overLimit) {
    console.log(`  - ${entry.sourceLabel}: ${entry.overLimitReason}`);
  }
  if (overLimit.length === 0) console.log("  (none)");
  const errors = [...amasterReport.errors, ...yandyReport.errors];
  if (errors.length > 0) {
    console.log("");
    console.log("Warnings:");
    for (const error of errors) console.log(`  - ${error}`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  const destination = await resolveDestination(options);
  const amasterDir = resolve(expandHome(options.amasterDir ?? join(agentDir(), "memories")));
  const yandyDir = resolve(expandHome(options.yandyDir ?? defaultYandyDir()));
  const amaster = options.projectsOnly
    ? { entries: [], report: { dir: amasterDir, files: [], errors: [], skipped: true } }
    : await collectAmaster(amasterDir, options.amasterCategory);
  const yandy = await collectYandy(yandyDir);
  if (options.show !== undefined) {
    const project = yandy.report.projects.find((item) => item.name === options.show);
    if (project === undefined) {
      throw new Error(`No legacy project named "${options.show}" under ${yandyDir}`);
    }
    await showProject(project);
    return;
  }
  const entries = [...amaster.entries, ...yandy.entries];
  entryBodyLimit = (await readLimits()).entryBodyLimit;
  const result = await planImports(entries, destination, options.write);
  printReport(
    { entries, amasterReport: amaster.report, yandyReport: yandy.report },
    result,
    options,
    destination,
  );
}

try {
  await main();
} catch (error) {
  console.error(`import-legacy: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
